import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type UIEvent } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  apiGet,
  apiPost,
  cancelDataDirChange,
  changeDataDir,
  formatSize,
  getDataDirStatus,
  getNetworkAcceleration,
  refreshNetworkAcceleration,
  saveNetworkAcceleration,
  saveNetworkProxy,
  testNetworkProxy,
  saveRecycleRetention,
  saveWorkshopData,
  checkWorkshopUpdates,
  saveWorkshopDataSource,
  saveWorkshopDns,
  saveWorkshopTranslate,
  deleteGameDirHistory,
  type AppConfig,
  type DataDirStatus,
  type GameDirHistoryEntry,
  type GameModDir,
  type GameModDirKey,
  type NetworkAccelerationMode,
  type NetworkAccelerationStatus,
  type NetworkProxyTestResult,
  type WorkshopDataSource,
  type WorkshopDnsMode,
  type WorkshopTranslateLanguage,
  type WorkshopTranslateProvider,
  type WorkshopUpdateCheckResult,
} from "../api";
import { Icon } from "./Icon";
import { GlassButton } from "./GlassButton";
import { GameDirHistoryDialog } from "./GameDirHistoryDialog";
import { MaintenanceCard } from "./MaintenanceCard";
import { ConfirmDialog, Panel, Switch } from "./ui";
import { cx } from "../lib/cx";
import { openFolder } from "../lib/openFolder";
import {
  useUiPrefs,
  BACKGROUND_BLUR_DEFAULT,
  BACKGROUND_BLUR_MAX,
  BACKGROUND_BLUR_MIN,
  BACKGROUND_DIM_DEFAULT,
  BACKGROUND_DIM_MAX,
  BACKGROUND_DIM_MIN,
  GLASS_LEVEL_DEFAULT,
  GLASS_LEVEL_MAX,
  GLASS_LEVEL_MIN,
} from "../lib/uiPrefs";
import { useTheme } from "../theme/ThemeProvider";
import { APP_VERSION } from "../lib/appMeta";
import { useBackgroundMedia, type BackgroundMedia } from "../lib/backgroundMedia";

/** 背景文件支持的扩展名，与 Rust 端白名单保持一致 */
const BACKGROUND_IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif", "bmp"];
const BACKGROUND_HTML_EXTENSIONS = ["html", "htm"];

/** 两套背景槽位：开启「分开设置」时才分别展示 */
const BACKGROUND_SLOTS: { mode: "light" | "dark"; label: string; hint: string }[] = [
  { mode: "light", label: "浅色模式背景", hint: "浅色主题下生效" },
  { mode: "dark", label: "深色模式背景", hint: "深色主题下生效" },
];

/** 从绝对路径取文件名，兼容 Windows 与 POSIX 分隔符 */
function fileNameOf(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/** 游戏目录卡片里三个派生 Mod 目录的展示文案 */
const GAME_MOD_DIR_META: Record<GameModDirKey, { label: string; hint: string; dot: string }> = {
  root: { label: "启用", hint: "游戏加载", dot: "var(--accent)" },
  disabled: { label: "已禁用", hint: "保留但不加载", dot: "var(--text-faint)" },
  workshop: { label: "创意工坊", hint: "只读", dot: "var(--violet)" },
};

/** 用与输入路径一致的分隔符拼接子目录，避免 Windows 路径混用斜杠 */
function joinFsPath(base: string, child: string): string {
  const trimmed = base.replace(/[\\/]+$/, "");
  return trimmed + (trimmed.includes("\\") ? "\\" : "/") + child;
}

/** 把绝对路径压缩成相对游戏根目录的短路径；无法匹配时保留原路径 */
function relativeToGameRoot(path: string, gameDir: string | null): string {
  if (!gameDir) return path;
  const normalize = (value: string) => value.replace(/\//g, "\\").replace(/\\+$/, "");
  const target = normalize(path);
  const base = normalize(gameDir);
  if (target.toLowerCase() === base.toLowerCase()) return "";
  if (target.toLowerCase().startsWith(base.toLowerCase() + "\\")) {
    return target.slice(base.length + 1);
  }
  return path;
}

/** 旧版只返回 addonDir 时，从标准目录结构反推游戏根目录 */
function deriveGameRootFromAddons(addonDir: string | null | undefined): string | null {
  if (!addonDir) return null;
  const match = addonDir.replace(/[\\/]+$/, "").match(/^(.*)[\\/]left4dead2[\\/]addons$/i);
  return match ? match[1] : null;
}

/** 后端未返回 modDirs 时的兼容展示：addons 根、disabled、workshop */
function deriveModDirs(addonDir: string): GameModDir[] {
  return [
    { key: "root", path: addonDir },
    { key: "disabled", path: joinFsPath(addonDir, "disabled") },
    { key: "workshop", path: joinFsPath(addonDir, "workshop") },
  ];
}

/** 标题栏玻璃层完全显现所需的滚动距离（px）：滚过这一段后毛玻璃达到最浓 */
const HEADER_GLASS_RANGE = 28;

/** 过渡区向下延伸的高度（px）：壁纸在这里由完全不透明渐隐到 0 */
const HEADER_FADE_HEIGHT = 40;

interface Props {
  config: AppConfig;
  /** 保存普通设置：由 App 合并字段并关闭设置页 */
  onSaved: (patch: Partial<AppConfig>) => void;
  /** 网络加速等就地设置：只合并字段，不关闭设置页 */
  onConfigChange: (patch: Partial<AppConfig>) => void;
  onNotify: (msg: string) => void;
  /** 页面标题区：渲染在滚动容器内部并 sticky 吸顶，内容从它下方滑过时被过渡层遮住 */
  header?: ReactNode;
  /** 从关于页返回时恢复设置页的滚动位置；0 表示回到顶部 */
  initialScrollTop?: number;
  /** 跳转到关于页 */
  onOpenAbout: () => void;
}

/** 过渡区要铺的壁纸几何：与 BackgroundLayer 的绘制矩形一一对应 */
interface BackdropSlice {
  url: string;
  /** 壁纸相对吸顶条左上角的偏移与尺寸（已含虚化外扩） */
  left: number;
  top: number;
  width: number;
  height: number;
  /** 主题色遮罩的盒子：必须等于画布尺寸，渐变才会算出和背景一样的颜色 */
  dimLeft: number;
  dimTop: number;
  dimWidth: number;
  dimHeight: number;
  /** 过渡区总高（吸顶条 + 渐隐带），mask 用它定位硬边分界 */
  bandHeight: number;
  /** 叠在壁纸上的主题色遮罩浓度（0-1），与 BackgroundLayer 的遮罩保持一致 */
  dim: number;
  /** 背景虚化半径（px） */
  blur: number;
}

/**
 * 计算壁纸在视口中的绘制矩形，让过渡区能截到与背景完全重合的像素。
 *
 * <p>BackgroundLayer 的结构是：外层绝对定位铺满画布 → 内层按虚化半径向外扩一圈 →
 * 图片 object-cover 居中裁切，再在画布上叠一层渐变遮罩。这里按同一套规则反推，
 * 几何必须与 BackgroundLayer 同步：画布尺寸、2×blur 外扩、object-cover 的缩放与居中偏移、
 * 以及遮罩的渐变盒子（渐变按盒子计算，盒子一变颜色就变）。
 *
 * @param canvas 画布（.app-canvas）元素
 * @param media 当前背景媒体，尺寸未知时返回 null
 * @param blur 背景虚化半径（px）
 */
function computeBackdropSlice(
  canvas: HTMLElement,
  media: BackgroundMedia,
  blur: number,
): BackdropSlice | null {
  if (media.kind !== "image" || !media.url || !media.naturalWidth || !media.naturalHeight) {
    return null;
  }
  const canvasRect = canvas.getBoundingClientRect();
  const boxWidth = canvasRect.width + blur * 4;
  const boxHeight = canvasRect.height + blur * 4;
  // object-cover：按较大的一边缩放，超出部分居中裁掉
  const scale = Math.max(boxWidth / media.naturalWidth, boxHeight / media.naturalHeight);
  const width = media.naturalWidth * scale;
  const height = media.naturalHeight * scale;
  // 外扩后的盒子左上角在画布左上角外侧 blur*2 处；object-cover 再在盒子内居中
  const boxLeft = canvasRect.left - blur * 2;
  const boxTop = canvasRect.top - blur * 2;
  return {
    url: media.url,
    left: boxLeft + (boxWidth - width) / 2,
    top: boxTop + (boxHeight - height) / 2,
    width,
    height,
    dimLeft: canvasRect.left,
    dimTop: canvasRect.top,
    dimWidth: canvasRect.width,
    dimHeight: canvasRect.height,
    bandHeight: 0,
    dim: 0,
    blur,
  };
}

/** 数据目录模式的中文标签 */
const MODE_LABEL: Record<DataDirStatus["mode"], string> = {
  default: "默认位置",
  portable: "便携模式",
  custom: "自定义目录",
  legacy: "旧版目录",
};

/** 工坊 DNS 的固定服务器展示文案；custom 由用户输入补全 */
const WORKSHOP_DNS_SERVER: Record<WorkshopDnsMode, string> = {
  system: "跟随 Windows 当前 DNS",
  dnspod: "119.29.29.29",
  alidns: "223.5.5.5",
  custom: "自定义地址",
};

/** 工坊翻译目标语言；auto 只作为源语言，不出现在目标语言下拉框 */
const TRANSLATE_TARGET_LANGUAGES: { value: WorkshopTranslateLanguage; label: string }[] = [
  { value: "zh-Hans", label: "简体中文" },
  { value: "en", label: "英语" },
  { value: "ja", label: "日语" },
  { value: "ko", label: "韩语" },
  { value: "ru", label: "俄语" },
  { value: "fr", label: "法语" },
  { value: "de", label: "德语" },
  { value: "es", label: "西班牙语" },
];

/** 工坊翻译源语言：自动检测放第一项，其余与目标语言相同 */
const TRANSLATE_SOURCE_LANGUAGES: { value: WorkshopTranslateLanguage; label: string }[] = [
  { value: "auto", label: "自动检测（推荐）" },
  ...TRANSLATE_TARGET_LANGUAGES,
];

export function SettingsCard({
  config,
  onSaved,
  onConfigChange,
  onNotify,
  header,
  initialScrollTop = 0,
  onOpenAbout,
}: Props) {
  const [prefs, setPrefs] = useUiPrefs();
  const { themes } = useTheme();
  const lightThemes = themes.filter((theme) => theme.mode === "light");
  const darkThemes = themes.filter((theme) => theme.mode === "dark");
  // 后端返回的 gameDir 是权威值；旧后端只返回 addonDir 时反推一次，保证升级过渡期也能展示
  const gameDir = config.gameDir?.trim() || deriveGameRootFromAddons(config.addonDir);
  const modDirs =
    config.modDirs && config.modDirs.length > 0
      ? config.modDirs
      : config.addonDir
        ? deriveModDirs(config.addonDir)
        : [];
  // 旧配置可能只有自定义 addons 目录，没有可反推的游戏根目录；此时仍允许打开当前 Mod 目录
  const primaryDir = gameDir ?? config.addonDir;
  // 游戏目录历史弹窗：切换历史目录时留在设置页，方便立即看到新的 Mod 目录
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyBusyPath, setHistoryBusyPath] = useState<string | null>(null);
  const [historyBusyAction, setHistoryBusyAction] = useState<"use" | "delete" | null>(null);
  const historyBusyRef = useRef<string | null>(null);
  const gameDirHistory: GameDirHistoryEntry[] = config.gameDirHistory ?? [];
  // 滚动容器与标题栏过渡进度：0 = 完全透明，1 = 过渡层完全显现
  const scrollRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const [glassProgress, setGlassProgress] = useState(0);
  // 背景媒体：设置壁纸时过渡区直接铺壁纸本身，否则回落到毛玻璃
  const backgroundMedia = useBackgroundMedia();
  const [backdrop, setBackdrop] = useState<BackdropSlice | null>(null);
  // 数据目录：进入设置页时读取一次，切换只能登记请求、重启后生效
  const [dataDir, setDataDir] = useState<DataDirStatus | null>(null);
  const [dataDirBusy, setDataDirBusy] = useState(false);
  const [resetConfirm, setResetConfirm] = useState(false);
  // 回收站保留天数：0 表示永不自动清理
  const [retentionDays, setRetentionDays] = useState<number>(
    config.recycleRetentionDays ?? 0,
  );
  const [retentionBusy, setRetentionBusy] = useState(false);

  // 工坊数据源：后端按这个值在工厂里选择实现，切换后下一次请求立即生效
  const [workshopSource, setWorkshopSource] = useState<WorkshopDataSource>(
    config.workshopDataSource ?? "laoyutang",
  );
  const [workshopSourceBusy, setWorkshopSourceBusy] = useState(false);

  // 工坊 DNS：只影响工坊列表、详情和链接解析，保存后下一次请求生效
  const [workshopDnsMode, setWorkshopDnsMode] = useState<WorkshopDnsMode>(
    config.workshopDnsMode ?? "system",
  );
  const [workshopDnsCustom, setWorkshopDnsCustom] = useState(
    config.workshopDnsCustomAddress ?? "",
  );
  const [workshopDnsBusy, setWorkshopDnsBusy] = useState(false);

  // 工坊数据：信息存储写 .meta，更新检测依赖 .meta；检测只标记不自动下载
  const [workshopMetaEnabled, setWorkshopMetaEnabled] = useState(
    config.workshopMetaEnabled ?? true,
  );
  const [workshopUpdateCheckEnabled, setWorkshopUpdateCheckEnabled] = useState(
    config.workshopUpdateCheckEnabled ?? false,
  );
  const [workshopLastCheck, setWorkshopLastCheck] = useState<number | null>(
    config.workshopLastUpdateCheck ?? null,
  );
  const [workshopDataBusy, setWorkshopDataBusy] = useState(false);
  const [workshopCheckBusy, setWorkshopCheckBusy] = useState(false);

  // 工坊翻译：目标语言可配置，源语言默认自动检测；自定义 AI 的 Key 只保存不回显
  const [translateEnabled, setTranslateEnabled] = useState(
    config.workshopTranslateEnabled ?? true,
  );
  const [translateProvider, setTranslateProvider] = useState<WorkshopTranslateProvider>(
    config.workshopTranslateProvider ?? "microsoft",
  );
  const [translateSourceLang, setTranslateSourceLang] = useState<WorkshopTranslateLanguage>(
    config.workshopTranslateSourceLang ?? "auto",
  );
  const [translateTargetLang, setTranslateTargetLang] = useState<WorkshopTranslateLanguage>(
    config.workshopTranslateTargetLang ?? "zh-Hans",
  );
  const [translateCustomBaseUrl, setTranslateCustomBaseUrl] = useState(
    config.workshopTranslateCustomBaseUrl ?? "",
  );
  const [translateCustomModelId, setTranslateCustomModelId] = useState(
    config.workshopTranslateCustomModelId ?? "",
  );
  const [translateCustomApiKey, setTranslateCustomApiKey] = useState("");
  const [translateCustomApiKeySet, setTranslateCustomApiKeySet] = useState(
    config.workshopTranslateCustomApiKeySet ?? false,
  );
  const [translateBusy, setTranslateBusy] = useState(false);

  // 网络模块 / 网络加速子模块：后端持有当前优选 IP，前端只做展示与触发；测速中轮询状态
  const [network, setNetwork] = useState<NetworkAccelerationStatus | null>(null);
  const [networkBusy, setNetworkBusy] = useState(false);
  const [networkMode, setNetworkMode] = useState<NetworkAccelerationMode>(
    config.workshopIpMode ?? "auto",
  );
  const [manualIp, setManualIp] = useState(config.workshopFixedIp ?? "");

  // 网络代理：本机 VPN 的 HTTP 代理，保存后所有非回环出站请求立即生效
  const [proxyEnabled, setProxyEnabled] = useState(config.networkProxyEnabled ?? false);
  const [proxyHost, setProxyHost] = useState(config.networkProxyHost ?? "127.0.0.1");
  const [proxyPort, setProxyPort] = useState(String(config.networkProxyPort ?? 7890));
  const [proxyBusy, setProxyBusy] = useState(false);
  const [proxyTesting, setProxyTesting] = useState(false);
  const [proxyTest, setProxyTest] = useState<NetworkProxyTestResult | null>(null);

  useEffect(() => {
    let alive = true;
    getNetworkAcceleration()
      .then((status) => {
        if (!alive) return;
        setNetwork(status);
        setNetworkMode(status.mode);
        setManualIp(status.fixedIp ?? "");
      })
      .catch(() => {
        // 后端未就绪时静默：卡片显示占位，不影响其他设置
      });
    return () => {
      alive = false;
    };
  }, []);

  // 测速是后台任务：selecting 为 true 时轮询；启动早期可能还没置 selecting，
  // 只要自动模式、已开启、没有当前 IP 且没有错误，也用有限轮询兜底，避免界面一直停在“等待优选”。
  const networkAccelerationEnabled = network?.enabled ?? config.workshopIpEnabled;
  const waitingAutoSelection = Boolean(
    networkAccelerationEnabled
      && network?.mode === "auto"
      && !proxyEnabled
      && !network?.currentIp
      && !network?.lastError,
  );
  useEffect(() => {
    if (proxyEnabled || (!network?.selecting && !waitingAutoSelection)) return;
    let alive = true;
    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      if (attempts > 30) {
        window.clearInterval(timer);
        return;
      }
      getNetworkAcceleration()
        .then((status) => {
          if (!alive) return;
          setNetwork(status);
          setNetworkMode(status.mode);
        })
        .catch(() => {
          /* 单次轮询失败不打断，下一轮继续 */
        });
    }, 1200);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [network?.selecting, waitingAutoSelection, proxyEnabled]);

  useEffect(() => {
    setWorkshopSource(config.workshopDataSource ?? "laoyutang");
  }, [config.workshopDataSource]);

  useEffect(() => {
    setWorkshopDnsMode(config.workshopDnsMode ?? "system");
    setWorkshopDnsCustom(config.workshopDnsCustomAddress ?? "");
  }, [config.workshopDnsMode, config.workshopDnsCustomAddress]);

  useEffect(() => {
    setProxyEnabled(config.networkProxyEnabled ?? false);
    setProxyHost(config.networkProxyHost ?? "127.0.0.1");
    setProxyPort(String(config.networkProxyPort ?? 7890));
  }, [config.networkProxyEnabled, config.networkProxyHost, config.networkProxyPort]);

  useEffect(() => {
    setWorkshopMetaEnabled(config.workshopMetaEnabled ?? true);
    setWorkshopUpdateCheckEnabled(config.workshopUpdateCheckEnabled ?? false);
    setWorkshopLastCheck(config.workshopLastUpdateCheck ?? null);
  }, [
    config.workshopMetaEnabled,
    config.workshopUpdateCheckEnabled,
    config.workshopLastUpdateCheck,
  ]);

  useEffect(() => {
    setTranslateEnabled(config.workshopTranslateEnabled ?? true);
    setTranslateProvider(config.workshopTranslateProvider ?? "microsoft");
    setTranslateSourceLang(config.workshopTranslateSourceLang ?? "auto");
    setTranslateTargetLang(config.workshopTranslateTargetLang ?? "zh-Hans");
    setTranslateCustomBaseUrl(config.workshopTranslateCustomBaseUrl ?? "");
    setTranslateCustomModelId(config.workshopTranslateCustomModelId ?? "");
    setTranslateCustomApiKeySet(config.workshopTranslateCustomApiKeySet ?? false);
  }, [
    config.workshopTranslateEnabled,
    config.workshopTranslateProvider,
    config.workshopTranslateSourceLang,
    config.workshopTranslateTargetLang,
    config.workshopTranslateCustomBaseUrl,
    config.workshopTranslateCustomModelId,
    config.workshopTranslateCustomApiKeySet,
  ]);

  useEffect(() => {
    let alive = true;
    getDataDirStatus()
      .then((status) => {
        if (alive) setDataDir(status);
      })
      .catch(() => {
        // 后端未就绪时静默：卡片显示占位，不影响其他设置
      });
    return () => {
      alive = false;
    };
  }, []);

  /**
   * 滚动进度 -> 标题栏过渡层透明度。
   *
   * <p>只在进度变化时才写 state，值本身是 0~1 的连续量，所以滚动过程中每次都会触发一次渲染；
   * 过渡层只画一张壁纸和一层遮罩，滚动仍然跟手。
   */
  const syncGlassProgress = useCallback((top: number) => {
    const next = Math.min(1, Math.max(0, top / HEADER_GLASS_RANGE));
    setGlassProgress((prev) => (Math.abs(prev - next) < 0.005 ? prev : next));
  }, []);

  /** 首次挂载时同步一次：从关于页返回时恢复滚动位置，标题栏也要直接是对应状态 */
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    if (initialScrollTop > 0) {
      scroller.scrollTop = initialScrollTop;
    }
    syncGlassProgress(scroller.scrollTop);
  }, [initialScrollTop, syncGlassProgress]);

  function handleScroll(event: UIEvent<HTMLDivElement>) {
    syncGlassProgress(event.currentTarget.scrollTop);
  }

  /**
   * 量出吸顶条在视口中的位置，换算出要截取的壁纸矩形。
   *
   * <p>吸顶条是 sticky 的，位置恒等于容器顶边，所以只需要量一次；
   * 窗口尺寸或背景设置变化时重新量。
   */
  const measureBackdrop = useCallback(() => {
    const header = headerRef.current;
    const canvas = header?.closest<HTMLElement>(".app-canvas");
    if (!header || !canvas || !backgroundMedia) {
      setBackdrop(null);
      return;
    }
    const slice = computeBackdropSlice(canvas, backgroundMedia, prefs.backgroundBlur);
    if (!slice) {
      setBackdrop(null);
      return;
    }
    const rect = header.getBoundingClientRect();
    setBackdrop({
      ...slice,
      // 换算成相对吸顶条左上角的偏移，之后用 position:absolute 摆在带子里
      left: slice.left - rect.left,
      top: slice.top - rect.top,
      dimLeft: slice.dimLeft - rect.left,
      dimTop: slice.dimTop - rect.top,
      bandHeight: rect.height + HEADER_FADE_HEIGHT,
      dim: prefs.backgroundDim / 100,
    });
  }, [backgroundMedia, prefs.backgroundBlur, prefs.backgroundDim]);

  useLayoutEffect(() => {
    measureBackdrop();
    if (!headerRef.current) return;
    const observer = new ResizeObserver(() => measureBackdrop());
    observer.observe(headerRef.current);
    // 画布尺寸变化（窗口缩放）会让 object-cover 的裁切位置偏移，必须重算
    const canvas = headerRef.current.closest<HTMLElement>(".app-canvas");
    if (canvas) observer.observe(canvas);
    return () => observer.disconnect();
  }, [measureBackdrop]);

  async function refreshDataDir() {
    try {
      setDataDir(await getDataDirStatus());
    } catch {
      /* 刷新失败保留旧数据 */
    }
  }

  /** 在资源管理器中打开目录：游戏目录与数据目录共用，失败原因直接提示 */
  async function openLocation(path: string | null | undefined, label: string) {
    if (!path) {
      onNotify(`尚未设置${label}`);
      return;
    }
    try {
      await openFolder(path);
    } catch (e) {
      onNotify(`打开${label}失败：` + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** 选择新的数据目录：只登记请求，提示用户重启 */
  async function chooseDataDir() {
    if (!("__TAURI_INTERNALS__" in window)) {
      onNotify("当前在浏览器页面中，请用桌面应用切换数据目录");
      return;
    }
    if (dataDir?.portable) {
      onNotify("便携模式下数据目录跟随程序目录，不能修改");
      return;
    }
    const picked = await open({
      directory: true,
      multiple: false,
      title: "选择数据目录（SQLite、快照、回收站与日志都会迁移到这里）",
    });
    if (!picked || typeof picked !== "string") return;
    setDataDirBusy(true);
    try {
      await changeDataDir(picked);
      await refreshDataDir();
      onNotify("已登记新的数据目录，重启应用后自动迁移");
    } catch (e) {
      onNotify("切换失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setDataDirBusy(false);
    }
  }

  /** 恢复默认目录：同样需要重启后生效 */
  async function resetDataDir() {
    setDataDirBusy(true);
    try {
      await changeDataDir("");
      await refreshDataDir();
      setResetConfirm(false);
      onNotify("已登记恢复默认目录，重启应用后自动迁移");
    } catch (e) {
      onNotify("恢复默认失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setDataDirBusy(false);
    }
  }

  async function cancelDataDir() {
    setDataDirBusy(true);
    try {
      await cancelDataDirChange();
      await refreshDataDir();
      onNotify("已取消数据目录切换");
    } catch (e) {
      onNotify("取消失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setDataDirBusy(false);
    }
  }

  /** 保存回收站保留天数：0 表示永不自动清理 */
  async function saveRetention(days: number) {
    setRetentionBusy(true);
    try {
      await saveRecycleRetention(days);
      setRetentionDays(days);
      onNotify(days > 0 ? `回收站将保留 ${days} 天` : "已关闭回收站自动清理");
    } catch (e) {
      onNotify("保存失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setRetentionBusy(false);
    }
  }

  /** 切换工坊数据源：保存成功后只合并配置，不关闭设置页 */
  async function changeWorkshopSource(next: WorkshopDataSource) {
    if (next === workshopSource || workshopSourceBusy) return;
    setWorkshopSourceBusy(true);
    try {
      await saveWorkshopDataSource(next);
      setWorkshopSource(next);
      onConfigChange({ workshopDataSource: next });
      onNotify(
        next === "zhrradiant"
          ? "已切换到 ZHR 镜像；它的图片自带加速，不再套用本工具优选 IP"
          : "已切换到老唐镜像",
      );
    } catch (e) {
      onNotify("切换工坊数据源失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setWorkshopSourceBusy(false);
    }
  }

  /** 保存工坊 DNS：自定义模式先做非空检查，地址格式由后端统一校验 */
  async function saveWorkshopDnsSetting() {
    const custom = workshopDnsCustom.trim();
    if (workshopDnsMode === "custom" && !custom) {
      onNotify("请输入自定义 DNS 地址");
      return;
    }
    setWorkshopDnsBusy(true);
    try {
      await saveWorkshopDns(workshopDnsMode, custom);
      onConfigChange({
        workshopDnsMode,
        workshopDnsCustomAddress: custom,
      });
      const label =
        workshopDnsMode === "system"
          ? "系统 DNS"
          : workshopDnsMode === "custom"
            ? custom
            : WORKSHOP_DNS_SERVER[workshopDnsMode];
      onNotify(`工坊 DNS 已切换为 ${label}，下一次工坊请求立即生效`);
    } catch (e) {
      onNotify("保存工坊 DNS 失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setWorkshopDnsBusy(false);
    }
  }

  /** 保存工坊数据开关；关闭信息存储时必须同时关闭更新检测，后端会拒绝冲突组合 */
  async function applyWorkshopData(
    metaEnabled: boolean,
    updateCheckEnabled: boolean,
    successText: string,
  ) {
    if (workshopDataBusy) return;
    setWorkshopDataBusy(true);
    try {
      await saveWorkshopData(metaEnabled, updateCheckEnabled);
      setWorkshopMetaEnabled(metaEnabled);
      setWorkshopUpdateCheckEnabled(updateCheckEnabled);
      onConfigChange({
        workshopMetaEnabled: metaEnabled,
        workshopUpdateCheckEnabled: updateCheckEnabled,
      });
      onNotify(successText);
    } catch (e) {
      onNotify("保存工坊数据设置失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setWorkshopDataBusy(false);
    }
  }

  function toggleWorkshopMeta(next: boolean) {
    void applyWorkshopData(
      next,
      next ? workshopUpdateCheckEnabled : false,
      next
        ? "已开启工坊信息存储，之后下载的工坊 Mod 会写入 .meta"
        : "已关闭工坊信息存储；已有 .meta 不会删除，重新开启后可继续使用",
    );
  }

  function toggleWorkshopUpdateCheck(next: boolean) {
    if (next && !workshopMetaEnabled) {
      onNotify("请先开启工坊信息存储");
      return;
    }
    void applyWorkshopData(
      workshopMetaEnabled,
      next,
      next ? "已开启 Mod 更新检测，后台会立即检查一次" : "已关闭 Mod 更新检测",
    );
  }

  /**
   * 保存工坊翻译设置。
   *
   * <p>所有控件共用一次保存：patch 只覆盖本次变化的字段，其余沿用当前输入框的值。
   * 自定义 AI 的 Key 留空表示保留原值；首次填写时才会发送到后端。
   */
  async function applyWorkshopTranslate(
    patch: Partial<{
      enabled: boolean;
      provider: WorkshopTranslateProvider;
      sourceLang: WorkshopTranslateLanguage;
      targetLang: WorkshopTranslateLanguage;
      customBaseUrl: string;
      customModelId: string;
      customApiKey: string;
    }>,
    successText: string,
  ) {
    if (translateBusy) return;
    const payload = {
      enabled: patch.enabled ?? translateEnabled,
      provider: patch.provider ?? translateProvider,
      sourceLang: patch.sourceLang ?? translateSourceLang,
      targetLang: patch.targetLang ?? translateTargetLang,
      customBaseUrl: (patch.customBaseUrl ?? translateCustomBaseUrl).trim(),
      customModelId: (patch.customModelId ?? translateCustomModelId).trim(),
      customApiKey: (patch.customApiKey ?? translateCustomApiKey).trim(),
    };

    setTranslateBusy(true);
    try {
      await saveWorkshopTranslate(payload);
      setTranslateEnabled(payload.enabled);
      setTranslateProvider(payload.provider);
      setTranslateSourceLang(payload.sourceLang);
      setTranslateTargetLang(payload.targetLang);
      setTranslateCustomBaseUrl(payload.customBaseUrl);
      setTranslateCustomModelId(payload.customModelId);
      if (payload.customApiKey) {
        setTranslateCustomApiKey("");
        setTranslateCustomApiKeySet(true);
      }
      onConfigChange({
        workshopTranslateEnabled: payload.enabled,
        workshopTranslateProvider: payload.provider,
        workshopTranslateSourceLang: payload.sourceLang,
        workshopTranslateTargetLang: payload.targetLang,
        workshopTranslateCustomBaseUrl: payload.customBaseUrl,
        workshopTranslateCustomModelId: payload.customModelId,
        ...(payload.customApiKey ? { workshopTranslateCustomApiKeySet: true } : {}),
      });
      onNotify(successText);
    } catch (e) {
      onNotify("保存工坊翻译设置失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setTranslateBusy(false);
    }
  }

  function toggleWorkshopTranslate(next: boolean) {
    void applyWorkshopTranslate(
      { enabled: next },
      next
        ? "已开启工坊翻译，打开工坊详情会自动翻译标题与描述"
        : "已关闭工坊翻译，工坊详情恢复显示原文",
    );
  }

  function changeTranslateProvider(next: WorkshopTranslateProvider) {
    const label =
      next === "microsoft" ? "微软翻译" : next === "yandex" ? "Yandex 翻译" : "自定义 AI";
    void applyWorkshopTranslate(
      { provider: next },
      `已切换到 ${label}${next === "custom" ? "，请填写接口参数" : ""}`,
    );
  }

  function changeTranslateSourceLang(next: WorkshopTranslateLanguage) {
    void applyWorkshopTranslate(
      { sourceLang: next },
      next === "auto" ? "源语言已改为自动检测" : "源语言已固定，保存后下次翻译生效",
    );
  }

  function changeTranslateTargetLang(next: WorkshopTranslateLanguage) {
    void applyWorkshopTranslate({ targetLang: next }, "翻译目标语言已更新");
  }

  function saveTranslateCustomSettings() {
    void applyWorkshopTranslate({}, "自定义 AI 翻译设置已保存");
  }

  /** 手动触发一次更新检测；只标记有更新的 Mod，不自动下载 */
  async function runWorkshopUpdateCheck() {
    if (workshopCheckBusy || !workshopMetaEnabled || !workshopUpdateCheckEnabled) return;
    setWorkshopCheckBusy(true);
    try {
      const result: WorkshopUpdateCheckResult = await checkWorkshopUpdates();
      if (result.checkedAtMillis) {
        setWorkshopLastCheck(result.checkedAtMillis);
        onConfigChange({ workshopLastUpdateCheck: result.checkedAtMillis });
      }
      if (!result.checked) {
        onNotify(result.message || "更新检测未执行");
        return;
      }
      if (result.checkedCount === 0) {
        onNotify(result.message || "没有可检测的工坊 Mod");
        return;
      }
      if (result.updateCount > 0) {
        onNotify(`检测完成：${result.checkedCount} 个 Mod 中有 ${result.updateCount} 个可更新`);
      } else {
        onNotify(`检测完成：${result.checkedCount} 个 Mod 均为最新版本`);
      }
    } catch (e) {
      onNotify("更新检测失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setWorkshopCheckBusy(false);
    }
  }

  /** 读取并校验代理输入；不合法时返回 null，由调用方决定是否提示 */
  function readProxyInput(): { host: string; port: number } | null {
    const host = proxyHost.trim();
    if (!host || host.includes("://") || /[\/\\\s]/.test(host)) {
      return null;
    }
    const port = Number(proxyPort.trim());
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return null;
    }
    return { host, port };
  }

  /** 校验代理输入并给出具体提示 */
  function validatedProxyInput(): { host: string; port: number } | null {
    const host = proxyHost.trim();
    if (!host || host.includes("://") || /[\/\\\s]/.test(host)) {
      onNotify("代理主机只填 IP 或域名，不要带 http:// 或路径");
      return null;
    }
    const port = Number(proxyPort.trim());
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      onNotify("代理端口必须是 1-65535 之间的整数");
      return null;
    }
    return { host, port };
  }

  /** 保存代理设置：成功后同步本地状态与 AppConfig，不关闭设置页 */
  async function applyProxy(enabled: boolean, values?: { host: string; port: number }) {
    if (proxyBusy || proxyTesting) return;
    const target = values ?? validatedProxyInput();
    if (!target) return;
    setProxyBusy(true);
    try {
      const status = await saveNetworkProxy({ enabled, ...target });
      setProxyEnabled(status.enabled);
      setProxyHost(status.host);
      setProxyPort(String(status.port));
      setProxyTest(null);
      onConfigChange({
        networkProxyEnabled: status.enabled,
        networkProxyHost: status.host,
        networkProxyPort: status.port,
      });
      onNotify(status.enabled ? `已开启网络代理 ${status.host}:${status.port}` : "已关闭网络代理");
    } catch (e) {
      onNotify("保存网络代理失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setProxyBusy(false);
    }
  }

  /** 开关代理：关闭时即使输入框暂时不完整，也回退到已保存值完成关闭 */
  function toggleProxy(next: boolean) {
    if (proxyBusy || proxyTesting) return;
    if (next) {
      void applyProxy(true);
      return;
    }
    const parsed = readProxyInput();
    void applyProxy(false, parsed ?? {
      host: config.networkProxyHost ?? "127.0.0.1",
      port: config.networkProxyPort ?? 7890,
    });
  }

  /** 测试当前输入框里的代理，不修改已保存设置 */
  async function testProxy() {
    if (proxyBusy || proxyTesting) return;
    const target = validatedProxyInput();
    if (!target) return;
    setProxyTesting(true);
    setProxyTest(null);
    try {
      const result = await testNetworkProxy(target);
      setProxyTest(result);
      onNotify(result.message);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setProxyTest({ ok: false, latencyMs: null, message });
      onNotify("代理测试失败：" + message);
    } finally {
      setProxyTesting(false);
    }
  }

  /** 网络加速统一保存：成功后同步本地状态与 AppConfig，不关闭设置页 */
  async function applyNetwork(
    payload: { enabled: boolean; mode: NetworkAccelerationMode; fixedIp?: string | null },
    successText: string,
  ) {
    setNetworkBusy(true);
    try {
      const status = await saveNetworkAcceleration(payload);
      setNetwork(status);
      setNetworkMode(status.mode);
      setManualIp(status.fixedIp ?? "");
      onConfigChange({
        workshopIpEnabled: status.enabled,
        workshopIpMode: status.mode,
        workshopFixedIp: status.fixedIp,
      });
      onNotify(successText);
    } catch (e) {
      onNotify("保存网络加速失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setNetworkBusy(false);
    }
  }

  /** 开启/关闭优选 IP；手动模式必须先有 IP，否则后端会拒绝 */
  function toggleNetwork(next: boolean) {
    if (next && networkMode === "manual" && !manualIp.trim()) {
      onNotify("手动模式需要先选择或填写一个 IP");
      return;
    }
    void applyNetwork(
      { enabled: next, mode: networkMode, fixedIp: networkMode === "manual" ? manualIp.trim() : null },
      next ? "已开启优选 IP 加速" : "已关闭优选 IP 加速",
    );
  }

  /** 切换自动/手动：自动模式立即重新测速；手动模式等用户点「应用」才落盘 */
  function changeNetworkMode(next: NetworkAccelerationMode) {
    setNetworkMode(next);
    if (next === "auto") {
      if (network?.enabled) {
        void applyNetwork({ enabled: true, mode: "auto", fixedIp: null }, "已切换为自动优选");
      }
      return;
    }
    if (network?.enabled && !manualIp.trim()) {
      onNotify("手动模式需要先选择或填写一个 IP，再点「应用」");
    }
  }

  /** 应用手动 IP：先做 IPv4 形式校验，后端还会再校验一次 */
  function applyManualIp() {
    const ip = manualIp.trim();
    if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip)) {
      onNotify("请输入正确的 IPv4 地址");
      return;
    }
    void applyNetwork({ enabled: true, mode: "manual", fixedIp: ip }, `已固定到 ${ip}`);
  }

  /** 重新测速：只允许自动模式且已开启 */
  async function refreshNetwork() {
    setNetworkBusy(true);
    try {
      const status = await refreshNetworkAcceleration();
      setNetwork(status);
      onNotify("已开始重新测速，稍后自动更新");
    } catch (e) {
      onNotify("重新测速失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setNetworkBusy(false);
    }
  }

  /** 选择背景文件：图片与 HTML 走同一个选择框，按扩展名决定背景类型 */
  async function chooseBackground(mode: "light" | "dark") {
    if (!("__TAURI_INTERNALS__" in window)) {
      onNotify("当前在浏览器页面中，请用桌面应用设置背景");
      return;
    }
    try {
      const picked = await open({
        multiple: false,
        title: mode === "dark" ? "选择深色模式背景（图片或 HTML）" : "选择浅色模式背景（图片或 HTML）",
        filters: [
          { name: "背景文件", extensions: [...BACKGROUND_IMAGE_EXTENSIONS, ...BACKGROUND_HTML_EXTENSIONS] },
          { name: "图片", extensions: BACKGROUND_IMAGE_EXTENSIONS },
          { name: "网页", extensions: BACKGROUND_HTML_EXTENSIONS },
        ],
      });
      if (!picked || typeof picked !== "string") return;
      const ext = picked.split(".").pop()?.toLowerCase() ?? "";
      const kind = BACKGROUND_HTML_EXTENSIONS.includes(ext) ? "html" : "image";
      const label = mode === "dark" ? "深色模式" : prefs.backgroundSplit ? "浅色模式" : "统一";
      setPrefs(
        mode === "dark"
          ? { backgroundDarkKind: kind, backgroundDarkPath: picked }
          : { backgroundLightKind: kind, backgroundLightPath: picked },
      );
      onNotify(`已应用${label}${kind === "html" ? " HTML" : "图片"}背景`);
    } catch (e) {
      onNotify("选择背景失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** 只清除指定模式的背景，另一套保持不动 */
  function clearBackground(mode: "light" | "dark") {
    setPrefs(
      mode === "dark"
        ? { backgroundDarkKind: "none", backgroundDarkPath: "" }
        : { backgroundLightKind: "none", backgroundLightPath: "" },
    );
    if (mode === "dark") onNotify("已清除深色模式背景");
    else onNotify(prefs.backgroundSplit ? "已清除浅色模式背景" : "已清除背景");
  }

  /** 使用历史记录切换游戏目录：留在设置页，切换成功后刷新目录展示 */
  async function useHistoryDir(path: string) {
    // 同步占位，避免双击绕过按钮禁用状态提交两次
    if (historyBusyRef.current) return;
    historyBusyRef.current = path;
    setHistoryBusyPath(path);
    setHistoryBusyAction("use");
    try {
      const next = await apiPost<AppConfig>("/api/v1/toolConfig/gameDir", { path });
      onConfigChange({
        gameDir: next.gameDir,
        addonDir: next.addonDir,
        modDirs: next.modDirs,
        gameDirHistory: next.gameDirHistory ?? [],
      });
      setHistoryOpen(false);
      onNotify("已切换游戏目录");
    } catch (e) {
      onNotify("切换失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      historyBusyRef.current = null;
      setHistoryBusyPath(null);
      setHistoryBusyAction(null);
    }
  }

  /** 删除一条非当前游戏目录的历史记录；弹窗保持打开，列表即时更新 */
  async function deleteHistoryDir(path: string) {
    if (historyBusyRef.current) return;
    historyBusyRef.current = path;
    setHistoryBusyPath(path);
    setHistoryBusyAction("delete");
    try {
      const next = await deleteGameDirHistory(path);
      onConfigChange({ gameDirHistory: next.gameDirHistory ?? [] });
      onNotify("已删除历史记录");
    } catch (e) {
      onNotify("删除失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      historyBusyRef.current = null;
      setHistoryBusyPath(null);
      setHistoryBusyAction(null);
    }
  }

  async function chooseDir() {
    if (!("__TAURI_INTERNALS__" in window)) {
      onNotify("当前在浏览器页面中。请用 pnpm tauri dev 启动，并在弹出的原生窗口里操作");
      return;
    }
    onNotify("正在打开游戏目录选择框…");
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: "选择 Left 4 Dead 2 游戏根目录（包含 left4dead2 文件夹）",
      });
      if (picked === null) {
        onNotify("已取消");
        return;
      }
      const next = await apiPost<AppConfig>("/api/v1/toolConfig/gameDir", { path: picked });
      onSaved({
        gameDir: next.gameDir,
        addonDir: next.addonDir,
        modDirs: next.modDirs,
        gameDirHistory: next.gameDirHistory ?? [],
      });
      onNotify("已保存游戏目录");
    } catch (e) {
      onNotify("出错：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  return (
    /*
     * -mt-3.5 + 多出的 14px 高度：让滚动容器顶到标题栏下沿。
     * 否则标题栏与吸顶玻璃之间会留出一条 14px 的背景缝，壁纸下特别明显。
     */
    <div
      ref={scrollRef}
      data-settings-scroll
      onScroll={handleScroll}
      className="-mt-3.5 h-[calc(100%+0.875rem)] overflow-y-auto"
    >
      {/*
        吸顶标题栏：过渡层是绝对定位的独立一层，透明度由滚动进度驱动。
        透明时内容直接滑到标题下方，滚过 HEADER_GLASS_RANGE 后过渡层完全显现。
      */}
      {header && (
        <div ref={headerRef} className="sticky top-0 z-20">
          {backdrop ? (
            /*
             * 设了图片壁纸：把壁纸在吸顶位置的像素原样铺过来，吸顶条看上去就是「背景本身」。
             * 向下多延伸 HEADER_FADE_HEIGHT 并用 mask 渐隐到 0，内容滑入时是淡入壁纸，没有灰带。
             */
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 top-0 overflow-hidden"
              style={{
                height: backdrop.bandHeight,
                opacity: glassProgress,
                // 硬边只到吸顶条底边，往下是渐隐带
                maskImage: `linear-gradient(to bottom, #000 0, #000 calc(100% - ${HEADER_FADE_HEIGHT}px), transparent 100%)`,
                WebkitMaskImage: `linear-gradient(to bottom, #000 0, #000 calc(100% - ${HEADER_FADE_HEIGHT}px), transparent 100%)`,
              }}
            >
              <img
                src={backdrop.url}
                alt=""
                className="absolute max-w-none"
                style={{
                  left: backdrop.left,
                  top: backdrop.top,
                  width: backdrop.width,
                  height: backdrop.height,
                  filter: backdrop.blur > 0 ? `blur(${backdrop.blur}px)` : undefined,
                }}
              />
              {/* 主题色遮罩：盒子与画布一致，渐变才算得出和背景相同的颜色 */}
              <div
                className="absolute max-w-none"
                style={{
                  left: backdrop.dimLeft,
                  top: backdrop.dimTop,
                  width: backdrop.dimWidth,
                  height: backdrop.dimHeight,
                  background:
                    "linear-gradient(152deg, var(--bg-a) 0%, var(--bg-b) 46%, var(--bg-c) 100%)",
                  opacity: backdrop.dim,
                }}
              />
            </div>
          ) : (
            /*
             * 未设壁纸（或 HTML 壁纸，截不到像素）：回落到毛玻璃。
             * 向下多延伸一段并用 mask 渐隐到 0，模糊区是连续衰减的一条带子，没有硬边。
             */
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 top-0 bottom-[-24px]"
              style={{
                opacity: glassProgress,
                // 浓度与 .titlebar 对齐（默认 72%），标题栏与吸顶条连成同一片玻璃，顶部不出现接缝
                background:
                  "color-mix(in srgb, var(--shell-bg) calc(var(--glass-level) * 0.72), transparent)",
                backdropFilter: "blur(var(--blur-lg)) var(--vibrancy)",
                WebkitBackdropFilter: "blur(var(--blur-lg)) var(--vibrancy)",
                maskImage:
                  "linear-gradient(to bottom, #000 0, #000 calc(100% - 24px), transparent 100%)",
                WebkitMaskImage:
                  "linear-gradient(to bottom, #000 0, #000 calc(100% - 24px), transparent 100%)",
              }}
            />
          )}
          <div className="relative px-1 pt-3.5 pb-3.5">{header}</div>
        </div>
      )}

      <div className="mx-auto flex w-full max-w-[680px] flex-col gap-3.5 pt-4 pb-4">
        <Panel padded className="gap-5 p-6">
          <div className="flex items-start gap-3">
            <span className="tile h-10 w-10 text-[var(--accent)]">
              <Icon name="folder" size={19} />
            </span>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-ink">游戏目录</h2>
              <p className="mt-1 text-[12px] leading-relaxed text-dim">
                选择 Left 4 Dead 2 游戏根目录（包含
                <code className="mx-1 rounded-[5px] border border-line bg-[var(--inset)] px-1.5 py-0.5 font-mono text-[11px] text-ink">
                  left4dead2
                </code>
                文件夹），工具会自动定位其中的
                <code className="mx-1 rounded-[5px] border border-line bg-[var(--inset)] px-1.5 py-0.5 font-mono text-[11px] text-ink">
                  .../left4dead2/addons
                </code>
                作为 Mod 根目录。
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-semibold tracking-[0.06em] text-dim uppercase">游戏根目录</span>
            <div className="flex items-center gap-2 rounded-[10px] border border-line bg-[var(--inset)] px-3 py-2.5">
              <Icon name="folder" size={14} className="shrink-0 text-faint" />
              <span
                className={
                  "min-w-0 flex-1 truncate font-mono text-[11.5px] " +
                  (gameDir ? "text-ink" : "text-faint")
                }
                title={gameDir ?? ""}
              >
                {gameDir ?? (config.addonDir ? "尚未绑定游戏根目录" : "尚未设置")}
              </span>
            </div>
            {!gameDir && config.addonDir && (
              <p className="text-[10.5px] leading-relaxed text-faint">
                当前沿用旧版 addons 目录；重新选择游戏根目录后会切换为
                <code className="mx-1 rounded-[4px] border border-line bg-[var(--inset)] px-1 py-0.5 font-mono text-[10px] text-dim">
                  left4dead2/addons
                </code>
                。
              </p>
            )}
          </div>

          <div className="flex items-center justify-between gap-2">
            <GlassButton
              variant="glass"
              onClick={() => setHistoryOpen(true)}
              title="查看最近选择过的游戏根目录"
              aria-haspopup="dialog"
              aria-expanded={historyOpen}
            >
              <Icon name="clock" size={14} />
              历史记录
              {gameDirHistory.length > 0 && (
                <span className="ml-0.5 rounded-full border border-line bg-[var(--card-bg-soft)] px-1.5 py-[1px] text-[10px] leading-none text-dim">
                  {gameDirHistory.length}
                </span>
              )}
            </GlassButton>
            <div className="flex items-center gap-2">
              <GlassButton
                variant="glass"
                onClick={() => void openLocation(primaryDir, gameDir ? "游戏目录" : "当前 Mod 目录")}
                disabled={!primaryDir}
                title={primaryDir ? `在资源管理器中打开 ${primaryDir}` : "尚未设置游戏目录"}
              >
                <Icon name="external" size={14} />
                打开位置
              </GlassButton>
              <GlassButton variant="primary" onClick={chooseDir}>
                <Icon name="folder" size={14} />
                选择游戏目录
              </GlassButton>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[11px] font-semibold tracking-[0.06em] text-dim uppercase">
                Mod 目录
              </span>
              <span className="text-[10.5px] text-faint">
                {gameDir ? "相对游戏根目录" : "根据当前目录自动定位"}
              </span>
            </div>
            <div className="overflow-hidden rounded-[10px] border border-line bg-[var(--inset)]">
              {modDirs.length > 0 ? (
                modDirs.map((dir, index) => {
                  const meta = GAME_MOD_DIR_META[dir.key];
                  return (
                    <div
                      key={dir.key}
                      className={
                        "flex min-w-0 items-center gap-2.5 px-3 py-2.5 " +
                        (index > 0 ? "border-t border-line" : "")
                      }
                    >
                      <span
                        aria-hidden
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ background: meta.dot }}
                      />
                      <span className="w-[52px] shrink-0 text-[11px] font-medium text-dim">
                        {meta.label}
                      </span>
                      <span
                        className="min-w-0 flex-1 truncate font-mono text-[11px] text-ink"
                        title={dir.path}
                      >
                        {relativeToGameRoot(dir.path, gameDir)}
                      </span>
                      <span className="shrink-0 text-[10px] text-faint">{meta.hint}</span>
                      <button
                        type="button"
                        className="grid h-6 w-6 shrink-0 place-items-center rounded-[var(--radius-sm)] text-faint transition-colors hover:bg-[var(--card-bg-soft)] hover:text-ink focus-visible:shadow-[var(--glow)] focus-visible:outline-none"
                        onClick={() => void openLocation(dir.path, `${meta.label}目录`)}
                        title={`打开 ${dir.path}`}
                        aria-label={`打开${meta.label}目录`}
                      >
                        <Icon name="external" size={12} />
                      </button>
                    </div>
                  );
                })
              ) : (
                <div className="px-3 py-3 text-[11.5px] text-faint">
                  选择游戏根目录后自动生成 Mod 目录
                </div>
              )}
            </div>
          </div>

          <p className="note">
            {!gameDir && config.addonDir
              ? "当前沿用旧版 addons 目录。重新选择游戏根目录后，工具会固定读取 "
              : "游戏目录仅保存在本地。工具固定读取 "}
            <code className="mx-1 rounded-[5px] border border-line bg-[var(--inset)] px-1.5 py-0.5 font-mono text-[11px] text-ink">
              ...\left4dead2\addons
            </code>
            并扫描其根目录、disabled 子目录与 workshop 子目录；创意工坊目录下的 Mod 只读，需要先转移到根目录才能启停。
          </p>
        </Panel>

        {historyOpen && (
          <GameDirHistoryDialog
            entries={gameDirHistory}
            currentPath={gameDir}
            busyPath={historyBusyPath}
            busyAction={historyBusyAction}
            onClose={() => setHistoryOpen(false)}
            onUse={(path) => void useHistoryDir(path)}
            onDelete={(path) => void deleteHistoryDir(path)}
            onOpen={(path) => void openLocation(path, "游戏目录")}
          />
        )}

        {/* 数据目录：SQLite、快照、回收站、日志统一存放，可切到其他盘 */}
        <Panel padded className="gap-4 p-6">
          <div className="flex items-start gap-3">
            <span className="tile h-10 w-10 text-[var(--violet)]">
              <Icon name="database" size={19} />
            </span>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-ink">数据目录</h2>
              <p className="mt-1 text-[12px] leading-relaxed text-dim">
                数据库、快照、回收站与日志都存放在这里。换到其他盘可避免占满系统盘；
                切换后需要重启应用，启动时会自动迁移现有数据。
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-semibold tracking-[0.06em] text-dim uppercase">
              当前目录
            </span>
            <div className="flex items-center gap-2 rounded-[10px] border border-line bg-[var(--inset)] px-3 py-2.5">
              <Icon name="folder" size={14} className="shrink-0 text-faint" />
              <span
                className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-ink"
                title={dataDir?.dataDir ?? ""}
              >
                {dataDir?.dataDir ?? "读取中…"}
              </span>
              {dataDir && (
                <span className="shrink-0 rounded-[5px] border border-line px-1.5 py-0.5 text-[10px] text-faint">
                  {MODE_LABEL[dataDir.mode]}
                </span>
              )}
            </div>
            {dataDir && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pl-0.5 text-[11px] text-faint">
                <span>数据库 {formatSize(dataDir.databaseBytes)}</span>
                <span>快照 {formatSize(dataDir.snapshotBytes)}</span>
                <span>回收站 {formatSize(dataDir.recycleBytes)}</span>
              </div>
            )}
          </div>

          {dataDir?.warning && (
            <p className="rounded-[10px] border border-[color-mix(in_srgb,var(--danger)_28%,transparent)] bg-[color-mix(in_srgb,var(--danger)_9%,transparent)] px-3 py-2 text-[11px] leading-relaxed text-[var(--danger)]">
              {dataDir.warning}
            </p>
          )}

          {dataDir?.pendingDir && (
            <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-[color-mix(in_srgb,var(--warn)_32%,transparent)] bg-[color-mix(in_srgb,var(--warn)_10%,transparent)] px-3 py-2">
              <Icon name="clock" size={13} className="shrink-0 text-[var(--warn)]" />
              <span className="min-w-0 flex-1 text-[11px] leading-relaxed text-dim">
                下次启动将迁移到
                <code className="mx-1 break-all font-mono text-[11px] text-ink">
                  {dataDir.pendingDir}
                </code>
              </span>
              <GlassButton
                size="sm"
                variant="ghost"
                onClick={cancelDataDir}
                disabled={dataDirBusy}
              >
                取消切换
              </GlassButton>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <GlassButton
              variant="glass"
              onClick={() => void openLocation(dataDir?.dataDir, "数据目录")}
              disabled={!dataDir}
              title={dataDir ? `在资源管理器中打开 ${dataDir.dataDir}` : "正在读取数据目录"}
            >
              <Icon name="external" size={14} />
              打开位置
            </GlassButton>
            <GlassButton
              variant="glass"
              onClick={() => setResetConfirm(true)}
              disabled={dataDirBusy || !dataDir || dataDir.portable || dataDir.mode === "default"}
              title="恢复为系统默认目录"
            >
              恢复默认
            </GlassButton>
            <GlassButton
              variant="primary"
              onClick={chooseDataDir}
              disabled={dataDirBusy || !dataDir || dataDir.portable}
            >
              <Icon name="folder" size={14} />
              选择目录
            </GlassButton>
          </div>

          <p className="note">
            {dataDir?.portable
              ? `便携模式：程序目录下检测到 data 文件夹，数据固定跟随程序位置，不可在此修改。`
              : `切换只登记请求，重启后由启动引导迁移；迁移只复制数据库、快照、回收站与备份，日志重新生成。默认目录：${dataDir?.defaultDir ?? "—"}`}
          </p>

          {/* 清理冗余数据：放在目录操作按钮与说明之后，作为独立的维护区块，避免混在「切换目录」流程里 */}
          <div className="border-t border-line pt-4">
            <MaintenanceCard onNotify={onNotify} onCleaned={() => void refreshDataDir()} />
          </div>
        </Panel>

        {/* 回收站：保留天数默认关闭，避免误删；清理在打开回收站时执行 */}
        <Panel padded className="gap-4 p-6">
          <div className="flex items-start gap-3">
            <span className="tile h-10 w-10 text-[var(--warn)]">
              <Icon name="trash" size={19} />
            </span>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-ink">回收站</h2>
              <p className="mt-1 text-[12px] leading-relaxed text-dim">
                删除的 Mod 与快照会先移入回收站，可随时恢复；只有彻底删除才会释放磁盘。
                自动清理默认关闭，开启后只在打开回收站时检查过期条目。
              </p>
            </div>
          </div>

          <ChoiceRow
            title="自动清理"
            desc="按条目移入回收站的时间计算保留期，过期条目会被永久删除。"
            value={retentionDays > 0 ? "on" : "off"}
            options={[
              { value: "off", label: "关闭", hint: "永不自动清理" },
              { value: "on", label: "开启", hint: "保留指定天数" },
            ]}
            onChange={(next) => {
              if (retentionBusy) return;
              void saveRetention(next === "on" ? (retentionDays > 0 ? retentionDays : 30) : 0);
            }}
          />

          {retentionDays > 0 && (
            <div className="flex items-center gap-3 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3">
              <span className="min-w-0 flex-1">
                <span className="block text-[12.5px] font-semibold text-ink">保留天数</span>
                <span className="mt-0.5 block text-[11px] leading-relaxed text-faint">
                  默认 30 天；设为 0 或关闭开关即不自动清理。
                </span>
              </span>
              <input
                type="number"
                min={1}
                max={3650}
                className="field w-[96px] shrink-0 text-right"
                value={retentionDays}
                disabled={retentionBusy}
                onChange={(event) => setRetentionDays(Number(event.currentTarget.value) || 0)}
                onBlur={() => {
                  const next = Math.max(1, Math.min(3650, retentionDays));
                  if (next !== retentionDays || next > 0) void saveRetention(next);
                }}
                aria-label="回收站保留天数"
              />
            </div>
          )}
        </Panel>

        {/* 下载管理：删除行为等下载模块的偏好，独立于界面设置 */}
        <Panel padded className="gap-4 p-6">
          <div className="flex items-start gap-3">
            <span className="tile h-10 w-10 text-[var(--accent)]">
              <Icon name="downloads" size={19} />
            </span>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-ink">下载管理</h2>
              <p className="mt-1 text-[12px] leading-relaxed text-dim">
                下载任务的删除行为，偏好保存在本地，切换页面与重启后仍生效。
              </p>
            </div>
          </div>

          <ToggleRow
            title="删除文件时同时删除记录"
            desc="在下载管理中删除文件时，「同时删除这条下载记录」的勾选默认状态。关闭时默认只删文件、保留记录并标记为「文件已删除」。"
            checked={prefs.deleteDownloadRecord}
            onChange={(next) => {
              setPrefs({ deleteDownloadRecord: next });
              onNotify(next ? "删除文件时将默认同时删除记录" : "删除文件时将默认保留记录");
            }}
          />
        </Panel>

        {/* 工坊：创意工坊相关设置的入口，数据源是其中一个子模块 */}
        <Panel padded className="gap-4 p-6">
          <div className="flex items-start gap-3">
            <span className="tile h-10 w-10 text-[var(--violet)]">
              <Icon name="layers" size={19} />
            </span>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-ink">工坊</h2>
              <p className="mt-1 text-[12px] leading-relaxed text-dim">
                集中管理创意工坊相关的访问与本地数据设置；当前包含数据源选择、工坊信息存储、Mod 更新检测与工坊翻译。
              </p>
            </div>
          </div>

          <div className="glass-soft flex flex-col gap-4 p-4">
            <div className="flex items-start gap-2.5">
              <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-[7px] border border-line bg-[var(--card-bg-soft)] text-[var(--violet)]">
                <Icon name="server" size={13} />
              </span>
              <div className="min-w-0">
                <h3 className="text-[13px] font-semibold text-ink">数据源</h3>
                <p className="mt-0.5 text-[11.5px] leading-relaxed text-dim">
                  选择工坊列表、链接解析和详情使用的数据源。切换后下一次请求立即生效，不需要重启。
                </p>
              </div>
            </div>

            <ChoiceRow
              title="当前来源"
              desc="老唐镜像走 Steam 兼容接口；ZHR 镜像索引范围较小，作为备用来源。"
              value={workshopSource}
              options={[
                { value: "laoyutang", label: "老唐镜像", hint: "Steam 兼容接口，图片仍走本工具加速" },
                { value: "zhrradiant", label: "ZHR 镜像", hint: "备用来源，图片自带加速" },
              ]}
              onChange={(next) => void changeWorkshopSource(next)}
            />

            <p className="text-[10.5px] leading-relaxed text-faint">
              ZHR 的预览图已经由该站点加速，本工具不会再套用优选 IP；工坊文件下载仍使用网络加速设置。
              两个来源的索引总量与排序口径不同，切换后列表内容可能变化。
            </p>
          </div>

          <div className="glass-soft flex flex-col gap-4 p-4">
            <div className="flex items-start gap-2.5">
              <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-[7px] border border-line bg-[var(--card-bg-soft)] text-[var(--violet)]">
                <Icon name="database" size={13} />
              </span>
              <div className="min-w-0">
                <h3 className="text-[13px] font-semibold text-ink">工坊数据</h3>
                <p className="mt-0.5 text-[11.5px] leading-relaxed text-dim">
                  下载工坊 Mod 时在 VPK 旁保存 .meta 元数据；更新检测依赖这些记录比较版本，只提示、不自动覆盖文件。
                </p>
              </div>
            </div>

            <ToggleRow
              title="开启工坊信息存储"
              desc="下载或移动工坊 Mod 时写入同名 .meta，保存工坊 ID、标题、作者、描述、下载时间与远端更新时间。"
              checked={workshopMetaEnabled}
              disabled={workshopDataBusy}
              onChange={toggleWorkshopMeta}
            />

            <ToggleRow
              title="开启 Mod 更新检测"
              desc="按 24 小时周期检查带 .meta 的工坊 Mod；关闭信息存储时不可用，已存在的 .meta 不会被删除。"
              checked={workshopUpdateCheckEnabled}
              disabled={workshopDataBusy || !workshopMetaEnabled}
              onChange={toggleWorkshopUpdateCheck}
            />

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3">
              <div className="min-w-0">
                <p className="text-[10.5px] font-semibold tracking-[0.08em] text-faint uppercase">
                  上次检查
                </p>
                <p className="mt-1 text-[12.5px] font-semibold text-ink">
                  {workshopLastCheck ? new Date(workshopLastCheck).toLocaleString() : "尚未检查"}
                </p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-faint">
                  开启检测后启动时若距上次超过 24 小时会自动检查；也可以手动立即检查一次。
                </p>
              </div>
              <GlassButton
                size="sm"
                variant="glass"
                disabled={
                  workshopCheckBusy || workshopDataBusy || !workshopMetaEnabled || !workshopUpdateCheckEnabled
                }
                onClick={() => void runWorkshopUpdateCheck()}
              >
                <Icon name="refresh" size={14} />
                {workshopCheckBusy ? "检查中" : "立即检查"}
              </GlassButton>
            </div>
          </div>

          {/* 工坊翻译：目标语言可配置，源语言默认自动检测；打开详情时自动翻译，失败保留原文 */}
          <div className="glass-soft flex flex-col gap-4 p-4">
            <div className="flex items-start gap-2.5">
              <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-[7px] border border-line bg-[var(--card-bg-soft)] text-[var(--violet)]">
                <Icon name="globe" size={13} />
              </span>
              <div className="min-w-0">
                <h3 className="text-[13px] font-semibold text-ink">工坊翻译</h3>
                <p className="mt-0.5 text-[11.5px] leading-relaxed text-dim">
                  打开工坊详情时自动翻译标题与描述。翻译失败会保留原文，不影响详情浏览与下载。
                </p>
              </div>
            </div>

            <ToggleRow
              title="打开工坊 Mod 时自动翻译"
              desc="开启后无需手动点按钮；详情先显示原文，译文返回后替换标题与描述。"
              checked={translateEnabled}
              disabled={translateBusy}
              onChange={toggleWorkshopTranslate}
            />

            <ChoiceRow
              title="翻译服务"
              desc="微软与 Yandex 使用公开接口，不需要 API Key；自定义 AI 需要填写 OpenAI 兼容接口参数。"
              value={translateProvider}
              options={[
                { value: "microsoft", label: "微软", hint: "默认，免配置" },
                { value: "yandex", label: "Yandex", hint: "免配置，支持自动检测源语言" },
                { value: "custom", label: "自定义 AI", hint: "OpenAI 兼容接口" },
              ]}
              onChange={(next) => void changeTranslateProvider(next)}
            />

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3">
                <label className="text-[10.5px] font-semibold tracking-[0.08em] text-faint uppercase" htmlFor="workshop-translate-source">
                  源语言
                </label>
                <select
                  id="workshop-translate-source"
                  className="field"
                  value={translateSourceLang}
                  disabled={translateBusy}
                  onChange={(event) =>
                    void changeTranslateSourceLang(event.currentTarget.value as WorkshopTranslateLanguage)
                  }
                >
                  {TRANSLATE_SOURCE_LANGUAGES.map((language) => (
                    <option key={language.value} value={language.value}>
                      {language.label}
                    </option>
                  ))}
                </select>
                <p className="text-[10.5px] leading-relaxed text-faint">
                  自动检测由翻译服务判断；也可以固定源语言，避免短标题被误判。
                </p>
              </div>

              <div className="flex flex-col gap-1.5 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3">
                <label className="text-[10.5px] font-semibold tracking-[0.08em] text-faint uppercase" htmlFor="workshop-translate-target">
                  目标语言
                </label>
                <select
                  id="workshop-translate-target"
                  className="field"
                  value={translateTargetLang}
                  disabled={translateBusy}
                  onChange={(event) =>
                    void changeTranslateTargetLang(event.currentTarget.value as WorkshopTranslateLanguage)
                  }
                >
                  {TRANSLATE_TARGET_LANGUAGES.map((language) => (
                    <option key={language.value} value={language.value}>
                      {language.label}
                    </option>
                  ))}
                </select>
                <p className="text-[10.5px] leading-relaxed text-faint">
                  例如源语言选英语、目标语言选简体中文，就是常见的英文 Mod 转中文；检测到原文已经是目标语言时会直接显示原文。
                </p>
              </div>
            </div>

            {translateProvider === "custom" && (
              <div className="flex flex-col gap-3 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3">
                <div className="flex flex-col gap-1.5">
                  <label className="text-[10.5px] font-semibold tracking-[0.08em] text-faint uppercase" htmlFor="workshop-translate-baseurl">
                    Base URL
                  </label>
                  <input
                    id="workshop-translate-baseurl"
                    className="field font-mono"
                    value={translateCustomBaseUrl}
                    disabled={translateBusy}
                    onChange={(event) => setTranslateCustomBaseUrl(event.currentTarget.value)}
                    placeholder="例如 https://api.openai.com/v1"
                    spellCheck={false}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-[10.5px] font-semibold tracking-[0.08em] text-faint uppercase" htmlFor="workshop-translate-apikey">
                    API Key
                  </label>
                  <input
                    id="workshop-translate-apikey"
                    type="password"
                    className="field font-mono"
                    value={translateCustomApiKey}
                    disabled={translateBusy}
                    onChange={(event) => setTranslateCustomApiKey(event.currentTarget.value)}
                    placeholder={translateCustomApiKeySet ? "已设置，留空表示不修改" : "sk-..."}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-[10.5px] font-semibold tracking-[0.08em] text-faint uppercase" htmlFor="workshop-translate-model">
                    模型 ID
                  </label>
                  <input
                    id="workshop-translate-model"
                    className="field font-mono"
                    value={translateCustomModelId}
                    disabled={translateBusy}
                    onChange={(event) => setTranslateCustomModelId(event.currentTarget.value)}
                    placeholder="例如 gpt-4o-mini"
                    spellCheck={false}
                  />
                </div>
                <p className="text-[10.5px] leading-relaxed text-faint">
                  调用 OpenAI 兼容的 /chat/completions；API Key 只保存在本机 SQLite，不会回传到设置页。
                </p>
                {translateEnabled && (!translateCustomBaseUrl.trim() || !translateCustomModelId.trim() || (!translateCustomApiKeySet && !translateCustomApiKey.trim())) && (
                  <p className="text-[10.5px] leading-relaxed text-[var(--warn)]">
                    参数尚未填完整；此时打开工坊详情会翻译失败并显示原文。
                  </p>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="min-w-0 text-[11px] leading-relaxed text-faint">
                当前：
                <span className="ml-1 font-mono text-[11px] text-dim">
                  {translateEnabled ? "自动翻译已开启" : "自动翻译已关闭"}
                  {" · "}
                  {translateSourceLang === "auto" ? "自动检测" : TRANSLATE_SOURCE_LANGUAGES.find((item) => item.value === translateSourceLang)?.label}
                  {" → "}
                  {TRANSLATE_TARGET_LANGUAGES.find((item) => item.value === translateTargetLang)?.label}
                </span>
              </p>
              <GlassButton
                size="sm"
                variant="glass"
                disabled={translateBusy}
                onClick={saveTranslateCustomSettings}
              >
                <Icon name="check" size={14} />
                {translateBusy ? "保存中" : "保存翻译设置"}
              </GlassButton>
            </div>
          </div>
        </Panel>

        {/* 网络：本工具所有网络访问能力的入口，网络加速是其中一个子模块 */}
        <Panel padded className="gap-4 p-6">
          <div className="flex items-start gap-3">
            <span className="tile h-10 w-10 text-[var(--info)]">
              <Icon name="globe" size={19} />
            </span>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-ink">网络</h2>
              <p className="mt-1 text-[12px] leading-relaxed text-dim">
                集中管理本工具用到的网络访问能力；当前包含网络代理、Steam 工坊 CDN 优选与工坊 DNS 解析。
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-3">
            {/* 网络代理：本地 VPN 的 HTTP 代理，优先于优选 IP 与工坊 DNS */}
            <div className="glass-soft flex flex-col gap-4 p-4">
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-[7px] border border-line bg-[var(--card-bg-soft)] text-[var(--info)]">
                  <Icon name="shield" size={13} />
                </span>
                <div className="min-w-0">
                  <h3 className="text-[13px] font-semibold text-ink">网络代理</h3>
                  <p className="mt-0.5 text-[11.5px] leading-relaxed text-dim">
                    让软件更新、工坊列表与详情、工坊图片和 Mod 下载走本地 VPN 的 HTTP 代理。
                    只改本工具主要功能的出站请求，不修改 Windows 系统代理。
                  </p>
                </div>
              </div>

              <ToggleRow
                title="启用 HTTP 代理"
                desc="开关即保存；开启后更新、工坊与下载请求先发到下面的代理，本机回环地址自动直连。"
                checked={proxyEnabled}
                onChange={toggleProxy}
              />

              <div className="grid gap-3 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3 sm:grid-cols-[minmax(0,1fr)_120px]">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <label className="text-[10.5px] font-semibold tracking-[0.08em] text-faint uppercase" htmlFor="network-proxy-host">
                    代理主机
                  </label>
                  <input
                    id="network-proxy-host"
                    className="field font-mono"
                    value={proxyHost}
                    disabled={proxyBusy || proxyTesting}
                    onChange={(event) => {
                      setProxyHost(event.currentTarget.value);
                      setProxyTest(null);
                    }}
                    placeholder="127.0.0.1"
                    aria-label="代理主机"
                    spellCheck={false}
                  />
                </div>
                <div className="flex min-w-0 flex-col gap-1.5">
                  <label className="text-[10.5px] font-semibold tracking-[0.08em] text-faint uppercase" htmlFor="network-proxy-port">
                    端口
                  </label>
                  <input
                    id="network-proxy-port"
                    className="field font-mono"
                    value={proxyPort}
                    disabled={proxyBusy || proxyTesting}
                    onChange={(event) => {
                      setProxyPort(event.currentTarget.value);
                      setProxyTest(null);
                    }}
                    placeholder="7890"
                    aria-label="代理端口"
                    inputMode="numeric"
                    spellCheck={false}
                  />
                </div>
                <p className="text-[10.5px] leading-relaxed text-faint sm:col-span-2">
                  请填 VPN 客户端里的 HTTP 代理端口：Clash 常见 7890，v2rayN 常见 10809。
                  只支持 HTTP 代理，不支持 SOCKS5 和用户名密码认证。
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="min-w-0 text-[11px] leading-relaxed text-faint">
                  当前保存：
                  <span className="ml-1 font-mono text-[11px] text-dim">
                    {config.networkProxyEnabled
                      ? `${config.networkProxyHost ?? "127.0.0.1"}:${config.networkProxyPort ?? 7890}`
                      : "未开启"}
                  </span>
                </p>
                <div className="flex items-center gap-2">
                  <GlassButton
                    size="sm"
                    variant="glass"
                    disabled={proxyBusy || proxyTesting}
                    onClick={() => void testProxy()}
                  >
                    <Icon name="shield" size={14} />
                    {proxyTesting ? "测试中" : "测试连接"}
                  </GlassButton>
                  <GlassButton
                    size="sm"
                    variant="primary"
                    disabled={proxyBusy || proxyTesting}
                    onClick={() => void applyProxy(proxyEnabled)}
                  >
                    {proxyBusy ? "保存中…" : "保存代理"}
                  </GlassButton>
                </div>
              </div>

              {proxyTest && (
                <div className={proxyTest.ok ? "note note-accent" : "note note-warn"}>
                  {proxyTest.message}
                  {proxyTest.latencyMs != null ? ` · ${proxyTest.latencyMs} ms` : ""}
                </div>
              )}

              <p className="text-[10.5px] leading-relaxed text-faint">
                代理开启时不再使用优选 IP 和工坊自定义 DNS，目标域名交由代理解析；关闭代理后原有设置自动恢复。
                “测试连接”会访问 api.github.com 验证代理连通性，不会保存设置；保存后下一次请求立即生效，已打开的页面不会自动刷新。
              </p>
            </div>

            <div className="glass-soft flex flex-col gap-4 p-4">
              <div className="flex items-start gap-2.5">
                <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-[7px] border border-line bg-[var(--card-bg-soft)] text-[var(--info)]">
                  <Icon name="refresh" size={13} />
                </span>
                <div className="min-w-0">
                  <h3 className="text-[13px] font-semibold text-ink">网络加速</h3>
                  <p className="mt-0.5 text-[11.5px] leading-relaxed text-dim">
                    为 Steam 创意工坊的图片和文件下载优选 CDN 边缘 IP，只改写连接目标，不改域名、证书与系统代理。
                  </p>
                </div>
              </div>

          <ToggleRow
            title="开启优选 IP 加速"
            desc="关闭时全部走系统 DNS 直连；开启后只对 cdn.steamusercontent.com 与 images.steamusercontent.com 生效。"
            checked={network?.enabled ?? config.workshopIpEnabled ?? false}
            onChange={toggleNetwork}
          />

          <div className="rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[10.5px] font-semibold tracking-[0.08em] text-faint uppercase">
                  当前优选 IP
                </p>
                <p className="mt-1 break-all font-mono text-[13px] font-semibold text-ink">
                  {!networkAccelerationEnabled
                    ? "未开启"
                    : proxyEnabled
                      ? "代理开启时暂停"
                      : network?.selecting || waitingAutoSelection
                        ? "正在测速优选…"
                        : network?.currentIp ?? "等待优选"}
                </p>
                <p className="mt-0.5 text-[11px] text-faint">
                  {!networkAccelerationEnabled
                    ? "开启后自动从 IP 池测速选择延迟与速度最优的节点"
                    : proxyEnabled
                      ? "关闭网络代理后自动恢复优选"
                      : network?.currentCategory ?? "开启后自动从 IP 池测速选择延迟与速度最优的节点"}
                </p>
              </div>
              {networkAccelerationEnabled && networkMode === "auto" && !proxyEnabled && (
                <GlassButton
                  size="sm"
                  variant="glass"
                  disabled={networkBusy || network?.selecting}
                  onClick={() => void refreshNetwork()}
                >
                  <Icon name="refresh" size={14} />
                  {network?.selecting ? "测速中" : "重新测速"}
                </GlassButton>
              )}
            </div>
          </div>

          <ChoiceRow
            title="优选方式"
            desc="自动模式会并行测延迟和下载速度；手动模式固定使用指定 IP，不再自动测速。"
            value={networkMode}
            options={[
              { value: "auto", label: "自动优选", hint: "拉取 IP 池并测速，选择最快节点" },
              { value: "manual", label: "手动固定", hint: "固定使用指定 IP" },
            ]}
            onChange={changeNetworkMode}
          />

          {networkMode === "manual" && (
            <div className="flex flex-col gap-3 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3">
              <p className="text-[12px] leading-relaxed text-faint">
                可以从测速结果里选一个，也可以直接填写 IPv4 地址。
              </p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <select
                  className="field min-w-0 flex-1"
                  value={network?.candidates.some((item) => item.ip === manualIp) ? manualIp : ""}
                  onChange={(event) => setManualIp(event.currentTarget.value)}
                  aria-label="选择候选 IP"
                >
                  <option value="">选择测速候选…</option>
                  {(network?.candidates ?? []).map((item) => (
                    <option key={item.ip} value={item.ip}>
                      {item.ip} · {item.category}
                      {item.latencyMs != null ? ` · ${item.latencyMs} ms` : ""}
                    </option>
                  ))}
                </select>
                <input
                  className="field min-w-0 flex-1 font-mono"
                  value={manualIp}
                  onChange={(event) => setManualIp(event.currentTarget.value)}
                  placeholder="例如 23.59.72.59"
                  aria-label="手动填写 IP"
                  spellCheck={false}
                />
                <GlassButton
                  size="sm"
                  variant="primary"
                  disabled={networkBusy}
                  onClick={applyManualIp}
                >
                  应用
                </GlassButton>
              </div>
              {network?.candidates.length ? (
                <p className="text-[10.5px] leading-relaxed text-faint">
                  候选来自第三方 IP 池，延迟与速度会随网络环境变化；失效时切回自动优选或重新测速。
                </p>
              ) : null}
            </div>
          )}

          {!proxyEnabled && network?.lastError && <div className="note note-danger">{network.lastError}</div>}

          <p className="text-[10.5px] leading-relaxed text-faint">
            网络加速只作用于本工具的工坊图片与文件下载，不影响 Steam 客户端、游戏下载、浏览器或普通直链。
            代理开启期间优选 IP 自动暂停，关闭代理后恢复。
          </p>
            </div>

          {/* 工坊 DNS：只影响工坊 API 域名解析，与上面的 CDN 优选 IP 是两层能力 */}
          <div className="glass-soft flex flex-col gap-4 p-4">
            <div className="flex items-start gap-2.5">
              <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-[7px] border border-line bg-[var(--card-bg-soft)] text-[var(--info)]">
                <Icon name="search" size={13} />
              </span>
              <div className="min-w-0">
                <h3 className="text-[13px] font-semibold text-ink">工坊 DNS</h3>
                <p className="mt-0.5 text-[11.5px] leading-relaxed text-dim">
                  为工坊列表、详情和链接解析选择 DNS；对当前选中的工坊数据源生效，不修改 Windows 系统 DNS。
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3">
              <div className="min-w-0">
                <p className="text-[12.5px] font-semibold text-ink">DNS 服务器</p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-faint">
                  工坊页面打不开、列表或详情加载失败时，可以换一个公共 DNS 试试。
                </p>
              </div>
              <select
                className="field w-full min-w-0 sm:w-[230px]"
                value={workshopDnsMode}
                disabled={workshopDnsBusy}
                onChange={(event) => setWorkshopDnsMode(event.currentTarget.value as WorkshopDnsMode)}
                aria-label="工坊 DNS 模式"
              >
                <option value="system">系统 DNS（跟随 Windows）</option>
                <option value="dnspod">腾讯 DNS · 119.29.29.29</option>
                <option value="alidns">阿里 DNS · 223.5.5.5</option>
                <option value="custom">自定义 DNS</option>
              </select>
            </div>

            {workshopDnsMode === "custom" && (
              <div className="flex flex-col gap-2 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3">
                <label className="text-[10.5px] font-semibold tracking-[0.08em] text-faint uppercase" htmlFor="workshop-dns-custom">
                  自定义 DNS 地址
                </label>
                <input
                  id="workshop-dns-custom"
                  className="field font-mono"
                  value={workshopDnsCustom}
                  disabled={workshopDnsBusy}
                  onChange={(event) => setWorkshopDnsCustom(event.currentTarget.value)}
                  placeholder="例如 119.29.29.29 或 2400:3200::1"
                  aria-label="自定义工坊 DNS 地址"
                  spellCheck={false}
                />
                <p className="text-[10.5px] leading-relaxed text-faint">
                  只接受单个 IPv4 或 IPv6 地址，不要填写域名、端口或协议前缀。
                </p>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="min-w-0 text-[11px] leading-relaxed text-faint">
                当前保存：
                <span className="ml-1 font-mono text-[11px] text-dim">
                  {config.workshopDnsMode === "custom" && !config.workshopDnsCustomAddress
                    ? "未填写"
                    : config.workshopDnsMode === "custom"
                      ? config.workshopDnsCustomAddress
                      : WORKSHOP_DNS_SERVER[config.workshopDnsMode ?? "system"]}
                </span>
              </p>
              <GlassButton
                size="sm"
                variant="primary"
                disabled={workshopDnsBusy}
                onClick={() => void saveWorkshopDnsSetting()}
              >
                {workshopDnsBusy ? "保存中…" : "保存 DNS"}
              </GlassButton>
            </div>

            <p className="text-[10.5px] leading-relaxed text-faint">
              保存后下一次工坊请求立即生效，已打开的页面不会自动刷新；所选 DNS 不可用时不会自动切换。
              图片加载和 Mod 文件下载仍使用上面的网络加速设置。
            </p>
          </div>
          </div>
        </Panel>

        {/* 界面设置：只影响前端显示，不写后端配置 */}
        <Panel padded className="gap-4 p-6">
          <div className="flex items-start gap-3">
            <span className="tile h-10 w-10 text-[var(--info)]">
              <Icon name="palette" size={19} />
            </span>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-ink">界面</h2>
              <p className="mt-1 text-[12px] leading-relaxed text-dim">
                调整列表的显示方式，偏好保存在本地，切换页面与重启后仍生效。
              </p>
            </div>
          </div>

          <ToggleRow
            title="显示勾选框"
            desc="在 Mod 库与回收站列表左侧显示勾选框列，用于批量操作。关闭后列表更紧凑，仍可用鼠标拖拽框选、Shift 连选多个数据行。"
            checked={prefs.showSelection}
            onChange={(next) => {
              setPrefs({ showSelection: next });
              onNotify(next ? "已显示勾选框" : "已隐藏勾选框，仍可框选批量操作");
            }}
          />

          <ToggleRow
            title="跟随系统深浅色"
            desc="开启后根据系统的浅色 / 深色模式，在白天使用浅色主题、夜晚使用深色主题。"
            checked={prefs.followSystem}
            onChange={(next) => {
              setPrefs({ followSystem: next });
              onNotify(next ? "已跟随系统深浅色" : "已停止跟随系统");
            }}
          />

          {prefs.followSystem && (
            <div className="rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3">
              <p className="text-[12.5px] font-medium text-ink">跟随使用的主题</p>
              <p className="mt-0.5 text-[11.5px] leading-relaxed text-faint">
                分别指定系统浅色、深色模式下套用的主题。
              </p>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <label className="flex min-w-0 flex-col gap-1.5">
                  <span className="text-[10.5px] font-semibold tracking-[0.08em] text-faint uppercase">
                    浅色模式
                  </span>
                  <select
                    className="field"
                    value={
                      lightThemes.some((theme) => theme.id === prefs.lightTheme)
                        ? prefs.lightTheme
                        : (lightThemes[0]?.id ?? "")
                    }
                    onChange={(event) => setPrefs({ lightTheme: event.currentTarget.value })}
                  >
                    {lightThemes.map((theme) => (
                      <option key={theme.id} value={theme.id}>
                        {theme.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex min-w-0 flex-col gap-1.5">
                  <span className="text-[10.5px] font-semibold tracking-[0.08em] text-faint uppercase">
                    深色模式
                  </span>
                  <select
                    className="field"
                    value={
                      darkThemes.some((theme) => theme.id === prefs.darkTheme)
                        ? prefs.darkTheme
                        : (darkThemes[0]?.id ?? "")
                    }
                    onChange={(event) => setPrefs({ darkTheme: event.currentTarget.value })}
                  >
                    {darkThemes.map((theme) => (
                      <option key={theme.id} value={theme.id}>
                        {theme.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>
          )}

          <ChoiceRow
            title="动画效果"
            desc="控制页面切换、弹窗和工坊封面的动效。选择「始终开启」可让不同电脑表现一致；如果不适应动效，可改为跟随系统或关闭。"
            value={prefs.motionMode}
            options={[
              { value: "on", label: "始终开启", hint: "跨设备一致，推荐" },
              { value: "system", label: "跟随系统", hint: "尊重系统减少动态效果设置" },
              { value: "off", label: "关闭", hint: "不播放页面与弹窗动效" },
            ]}
            onChange={(next) => {
              setPrefs({ motionMode: next });
              onNotify(
                next === "on"
                  ? "已始终开启动画"
                  : next === "off"
                    ? "已关闭动画"
                    : "已跟随系统动画设置",
              );
            }}
          />

          <ChoiceRow
            title="导航栏位置"
            desc="左侧竖排适合宽屏，顶部横排能为列表腾出更多横向空间。"
            value={prefs.navPosition}
            options={[
              { value: "left", label: "左侧竖排", hint: "侧边栏" },
              { value: "top", label: "顶部横排", hint: "顶栏" },
            ]}
            onChange={(next) => {
              setPrefs({ navPosition: next });
              onNotify(next === "top" ? "导航已移到顶部" : "导航已移到左侧");
            }}
          />

          <SliderRow
            title="毛玻璃浓度"
            desc="统一调整卡片、浮层与下拉的玻璃底色浓度。越低越通透，越高越接近实色。"
            value={prefs.glassLevel}
            min={GLASS_LEVEL_MIN}
            max={GLASS_LEVEL_MAX}
            step={5}
            suffix="%"
            defaultValue={GLASS_LEVEL_DEFAULT}
            onChange={(next) => setPrefs({ glassLevel: next })}
          />

          {/* 软件背景：可统一设置一张，也可按浅色 / 深色分别设置；
              图片按 cover 铺满，HTML 放在沙箱 iframe 里渲染 */}
          <div className="flex flex-col gap-3 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3">
            <div className="flex items-start gap-4">
              <div className="min-w-0 flex-1">
                <p className="text-[12.5px] font-semibold text-ink">软件背景</p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-faint">
                  用本地图片或 HTML 文件铺满整个窗口。HTML 建议把样式与脚本内联，外部相对路径的资源不会加载；脚本在沙箱中运行，无法访问应用数据。
                </p>
              </div>
              <Switch
                checked={prefs.backgroundSplit}
                onChange={(next) => {
                  setPrefs({ backgroundSplit: next });
                  onNotify(next ? "已改为分别设置浅色 / 深色背景" : "已改为统一使用一张背景");
                }}
                label="分开设置"
                title="分开设置浅色与深色模式背景"
              />
            </div>

            {(() => {
              // 不分开设置时只显示一行，复用浅色槽位作为「统一背景」
              const slots = prefs.backgroundSplit
                ? BACKGROUND_SLOTS
                : [
                    { mode: "light" as const, label: "统一背景", hint: "浅色与深色模式共用" },
                  ];
              return slots.map((slot) => {
                const kind = slot.mode === "dark" ? prefs.backgroundDarkKind : prefs.backgroundLightKind;
                const path = slot.mode === "dark" ? prefs.backgroundDarkPath : prefs.backgroundLightPath;
                const applied = kind !== "none" && path !== "";
                return (
                  <div key={slot.mode} className="flex flex-col gap-2">
                    <div className="flex items-center gap-2">
                      <Icon
                        name={slot.mode === "dark" ? "eyeOff" : "eye"}
                        size={13}
                        className="shrink-0 text-faint"
                      />
                      <span className="text-[11.5px] font-medium text-dim">{slot.label}</span>
                      <span className="text-[10.5px] text-faint">{slot.hint}</span>
                      <span className="ml-auto flex items-center gap-2">
                        {applied && (
                          <GlassButton size="sm" variant="ghost" onClick={() => clearBackground(slot.mode)}>
                            清除
                          </GlassButton>
                        )}
                        <GlassButton size="sm" variant="glass" onClick={() => chooseBackground(slot.mode)}>
                          <Icon name="image" size={13} />
                          选择文件
                        </GlassButton>
                      </span>
                    </div>

                    {applied ? (
                      <div className="flex items-center gap-2 rounded-[10px] border border-line bg-[var(--inset)] px-3 py-2.5">
                        <Icon name="image" size={14} className="shrink-0 text-[var(--accent)]" />
                        <span className="shrink-0 rounded-[5px] border border-line px-1.5 py-0.5 text-[10px] text-dim">
                          {kind === "html" ? "HTML" : "图片"}
                        </span>
                        <span
                          className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-ink"
                          title={path}
                        >
                          {fileNameOf(path)}
                        </span>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 rounded-[10px] border border-dashed border-line-strong bg-[var(--inset)] px-3 py-2.5">
                        <Icon name="image" size={14} className="shrink-0 text-faint" />
                        <span className="text-[11.5px] text-faint">
                          未设置，使用主题渐变背景；支持 png / jpg / webp / gif / bmp / html
                        </span>
                      </div>
                    )}
                  </div>
                );
              });
            })()}

            {(prefs.backgroundLightKind !== "none" ||
              (prefs.backgroundSplit && prefs.backgroundDarkKind !== "none")) && (
              <>
                <SliderRow
                  bare
                  title="背景虚化"
                  desc="对背景图片或网页做模糊处理，数值越大越柔和，也更容易看清前景文字。"
                  value={prefs.backgroundBlur}
                  min={BACKGROUND_BLUR_MIN}
                  max={BACKGROUND_BLUR_MAX}
                  step={2}
                  suffix="px"
                  defaultValue={BACKGROUND_BLUR_DEFAULT}
                  onChange={(next) => setPrefs({ backgroundBlur: next })}
                />
                <SliderRow
                  bare
                  title="背景遮罩"
                  desc="在背景上叠加一层主题色。浓度越高背景越淡、文字越清晰；0% 时完全露出背景。"
                  value={prefs.backgroundDim}
                  min={BACKGROUND_DIM_MIN}
                  max={BACKGROUND_DIM_MAX}
                  step={5}
                  suffix="%"
                  defaultValue={BACKGROUND_DIM_DEFAULT}
                  onChange={(next) => setPrefs({ backgroundDim: next })}
                />
              </>
            )}
          </div>
        </Panel>

        {/* 关于：只做入口，详情在独立的关于页 */}
        <Panel padded className="gap-4 p-6">
          <div className="flex items-start gap-3">
            <span className="tile h-10 w-10 text-[var(--accent)]">
              <Icon name="info" size={19} />
            </span>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-ink">关于</h2>
              <p className="mt-1 text-[12px] leading-relaxed text-dim">
                查看版本信息、开源协议与仓库入口，也可以在这里检查更新。
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3">
            <span className="min-w-0">
              <span className="block text-[12.5px] font-semibold text-ink">版本与项目说明</span>
              <span className="mt-0.5 block font-mono text-[11px] text-faint">v{APP_VERSION}</span>
            </span>
            <GlassButton size="sm" variant="glass" onClick={onOpenAbout} className="shrink-0">
              打开关于
              <Icon name="chevron" size={13} />
            </GlassButton>
          </div>
        </Panel>
      </div>

      {resetConfirm && dataDir && (
        <ConfirmDialog
          title="恢复默认数据目录"
          message={
            <>
              重启后会把当前数据迁移回默认目录
              <code className="mx-1 break-all font-mono text-[11px] text-ink">
                {dataDir.defaultDir}
              </code>
              ，并切换为该目录。
            </>
          }
          details={[
            "迁移会复制数据库、快照、回收站与备份",
            "旧目录中的数据不会被删除，确认无误后可手动清理",
            "需要重启应用后才会生效",
          ]}
          confirmText="登记切换"
          tone="primary"
          icon="database"
          busy={dataDirBusy}
          onCancel={() => setResetConfirm(false)}
          onConfirm={() => void resetDataDir()}
        />
      )}
    </div>
  );
}

/** 设置项开关：整行可点，右侧是玻璃质感开关 */
function ToggleRow({
  title,
  desc,
  checked,
  onChange,
  disabled = false,
}: {
  title: string;
  desc: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      className={cx(
        "flex items-start gap-4 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3 text-left transition-colors",
        disabled ? "cursor-not-allowed opacity-50" : "hover:bg-[var(--card-bg)]",
      )}
      onClick={() => {
        if (!disabled) onChange(!checked);
      }}
      role="switch"
      aria-checked={checked}
      aria-disabled={disabled}
      disabled={disabled}
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[12.5px] font-semibold text-ink">{title}</span>
        <span className="mt-0.5 block text-[11px] leading-relaxed text-faint">{desc}</span>
      </span>
      <span
        className={cx(
          "relative mt-0.5 h-[22px] w-[38px] shrink-0 rounded-full border transition-colors",
          checked
            ? "border-[color-mix(in_srgb,var(--accent)_60%,transparent)] bg-[var(--accent)]"
            : "border-line-strong bg-[var(--inset)]",
        )}
      >
        <span
          className={cx(
            "absolute top-1/2 h-[16px] w-[16px] -translate-y-1/2 rounded-full transition-all",
            checked
              ? "left-[19px] bg-[var(--accent-contrast)] shadow-[0_1px_3px_rgba(0,0,0,0.28)]"
              : "left-[2px] bg-[var(--text-faint)]",
          )}
        />
      </span>
    </button>
  );
}

/** 设置项单选：两个及以上互斥选项时用分段控件表达 */
function ChoiceRow<T extends string>({
  title,
  desc,
  value,
  options,
  onChange,
}: {
  title: string;
  desc: string;
  value: T;
  options: { value: T; label: string; hint?: string }[];
  onChange: (next: T) => void;
}) {
  return (
    <div className="flex items-start gap-4 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-[12.5px] font-semibold text-ink">{title}</p>
        <p className="mt-0.5 text-[11px] leading-relaxed text-faint">{desc}</p>
      </div>
      <div
        className="flex shrink-0 items-center gap-0.5 rounded-[10px] border border-line bg-[var(--inset)] p-0.5"
        role="radiogroup"
        aria-label={title}
      >
        {options.map((option) => {
          const active = option.value === value;
          return (
            <button
              key={option.value}
              role="radio"
              aria-checked={active}
              className={cx(
                "rounded-[8px] px-3 py-1.5 text-[11.5px] font-medium transition-colors",
                active
                  ? "bg-[var(--card-bg)] text-ink shadow-[var(--shadow-sm)]"
                  : "text-dim hover:text-ink",
              )}
              onClick={() => onChange(option.value)}
              title={option.hint}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 滑块设置项：范围参数（如毛玻璃浓度）用滑块表达，右侧实时显示数值。
 *
 * <p>拖动过程只更新状态不弹提示，避免 Toast 刷屏；松手后由调用方落盘。
 */
function SliderRow({
  title,
  desc,
  value,
  min,
  max,
  step,
  suffix = "",
  defaultValue,
  bare = false,
  onChange,
}: {
  title: string;
  desc: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  defaultValue: number;
  /** 嵌在其它设置卡片里时不再画自己的边框与底色 */
  bare?: boolean;
  onChange: (next: number) => void;
}) {
  const percent = ((value - min) / (max - min)) * 100;
  return (
    <div
      className={cx(
        "flex flex-col gap-2",
        bare
          ? "pt-1"
          : "rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3",
      )}
    >
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <p className="text-[12.5px] font-semibold text-ink">{title}</p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-faint">{desc}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="font-mono text-[13px] font-semibold text-[var(--accent)]">
            {value}
            {suffix}
          </span>
          <button
            type="button"
            className="rounded-[6px] border border-line px-1.5 py-0.5 text-[10.5px] text-faint transition-colors hover:border-[color-mix(in_srgb,var(--accent)_45%,transparent)] hover:text-[var(--accent)]"
            onClick={() => onChange(defaultValue)}
            title={`恢复默认（${defaultValue}${suffix}）`}
          >
            默认
          </button>
        </div>
      </div>

      {/* 进度条用主题渐变填充，滑块本体保持原生以保留键盘与无障碍能力 */}
      <div className="relative">
        <div className="pointer-events-none absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 overflow-hidden rounded-full bg-[var(--inset)]">
          <div
            className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-75"
            style={{ width: `${Math.max(2, percent)}%` }}
          />
        </div>
        <input
          type="range"
          className="range-glass relative w-full"
          min={min}
          max={max}
          step={step}
          value={value}
          aria-label={title}
          onChange={(event) => onChange(Number(event.currentTarget.value))}
        />
      </div>
    </div>
  );
}

// 保留命名导出以便测试或复用；页面初始化加载配置由 App 负责
export async function loadConfig(): Promise<AppConfig> {
  return apiGet<AppConfig>("/api/v1/toolConfig");
}