import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { getCurrentWebview, type DragDropEvent } from "@tauri-apps/api/webview";
import type { Event } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { apiGet, apiPost, deleteGameDirHistory, importMods, type AppConfig } from "./api";
import { SettingsCard } from "./components/SettingsCard";
import { GameDirHistoryDialog } from "./components/GameDirHistoryDialog";
import { GameDirQuickSwitch } from "./components/GameDirQuickSwitch";
import { ModList } from "./components/ModList";
import { VpkContentPanel } from "./components/VpkContentPanel";
import { LaunchPanel } from "./components/LaunchPanel";
import { SnapshotPanel } from "./components/SnapshotPanel";
import { ServerPanel } from "./components/ServerPanel";
import { ConflictPanel } from "./components/ConflictPanel";
import { RecyclePanel } from "./components/RecyclePanel";
import { WorkshopPanel } from "./components/WorkshopPanel";
import { DownloadPanel } from "./components/DownloadPanel";
import { ToolboxPanel } from "./components/ToolboxPanel";
import { AgentPanel } from "./components/AgentPanel";
import { ModelConfigPanel } from "./components/ModelConfigPanel";
import { AboutPanel } from "./components/AboutPanel";
import { ThemePanel } from "./components/ThemePanel";
import { Toast, type ToastPayload } from "./components/Toast";
import { ConfirmDialog } from "./components/ui";
import { BackgroundLayer } from "./components/BackgroundLayer";
import { Sidebar, TopNav, type SidebarSection, type NewerUpdate, type NavOrigin } from "./components/Sidebar";
import { UpdateDialog } from "./components/UpdateDialog";
import { TitleBar, ResizeHandles } from "./components/TitleBar";
import { Icon, type IconName } from "./components/Icon";
import { useUiPrefs } from "./lib/uiPrefs";
import { prefersReducedMotion } from "./lib/motion";
import { useDownloadActivity } from "./lib/useDownloadActivity";
import { APP_VERSION } from "./lib/appMeta";
import { syncStartupCheck } from "./lib/updateCheck";
import { openFolder } from "./lib/openFolder";
import { cx } from "./lib/cx";

type View =
  | "launch"
  | "mods"
  | "snapshots"
  | "servers"
  | "workshop"
  | "downloads"
  | "conflicts"
  | "recycle"
  | "tools"
  | "agent"
  | "model-config"
  | "about";

/** 设置页内的二级页面状态：打开/关闭期间两页都保持挂载，避免快照导致玻璃文字重影 */
type AboutPhase = "closed" | "opening" | "open" | "closing";

/** VPK 浏览页与关于页同样是真实 DOM 的横向滑动层 */
type VpkPhase = "closed" | "opening" | "open" | "closing";

interface VpkPageState {
  fileName: string;
  title?: string;
}

const TABS: { id: View; label: string; caption: string; icon: IconName }[] = [
  { id: "launch", label: "启动游戏", caption: "从游戏目录启动 L4D2", icon: "power" },
  { id: "mods", label: "Mod 库", caption: "浏览、筛选与启停", icon: "grid" },
  { id: "snapshots", label: "快照", caption: "保存与还原配置", icon: "layers" },
  { id: "servers", label: "服务器", caption: "收藏与最近连接", icon: "server" },
  { id: "workshop", label: "工坊", caption: "浏览与解析内容", icon: "storefront" },
  { id: "downloads", label: "下载管理", caption: "统一管理下载任务", icon: "downloads" },
  { id: "conflicts", label: "冲突", caption: "检测重复资源", icon: "alert" },
  { id: "recycle", label: "回收站", caption: "恢复或彻底删除", icon: "trash" },
  { id: "tools", label: "工具箱", caption: "VPK 与诊断工具", icon: "wrench" },
  { id: "agent", label: "AI 助手", caption: "智能体对话", icon: "sparkle" },
  { id: "model-config", label: "模型供应商", caption: "管理 URL、Key 与模型 ID", icon: "database" },
];

/**
 * Mod 库是默认页，也是唯一一个首屏会铺 170+ 行表格的页面，单独保留挂载。
 * 菜单首项已改成“启动游戏”，这里必须按 id 查找，不能再依赖 TABS[0]。
 */
const MODS_TAB = TABS.find((tab) => tab.id === "mods") ?? TABS[0];

/** 菜单页里需要“首次访问后常驻”的页面；设置/关于仍走自己的栈 */
const CACHED_VIEWS: View[] = TABS.map((tab) => tab.id).filter(
  (id) => id !== "mods",
);

/**
 * ModList 内部有 170+ 行表格。它只需要在目录、刷新版本或启动状态变化时重算，
 * 页面切换 / toast / 主题等 App 重渲染不应重新创建整棵行树。
 * 回调（通知、打开工坊）语义稳定，不参与比较，避免每次父级渲染都触发大列表重排。
 */
const StableModList = memo(ModList, (prev, next) =>
  prev.addonDir === next.addonDir &&
  prev.refreshKey === next.refreshKey &&
  prev.booting === next.booting &&
  prev.active === next.active,
);

/**
 * 启动页只依赖配置对象与通知入口；onOpenSettings 只调用稳定的 setter，
 * 不读取渲染期状态，因此不需要参与比较。
 */
const StableLaunchPanel = memo(
  LaunchPanel,
  (prev, next) =>
    prev.config === next.config &&
    prev.onNotify === next.onNotify &&
    prev.onConfigChanged === next.onConfigChanged,
);

/**
 * 其余页面同样要避免 App 的 toast、下载进度、主题等更新把隐藏页整体重渲染。
 * 回调只做 setter / 稳定导航，不参与比较；真正影响页面内容的是工坊的 focusId、
 * 数据源和翻译开关。
 */
const StableSnapshotPanel = memo(
  SnapshotPanel,
  (prev, next) => prev.onNotify === next.onNotify && prev.active === next.active,
);
const StableServerPanel = memo(
  ServerPanel,
  (prev, next) => prev.onNotify === next.onNotify && prev.active === next.active,
);
const StableWorkshopPanel = memo(
  WorkshopPanel,
  (prev, next) =>
    prev.onNotify === next.onNotify &&
    prev.focusId === next.focusId &&
    prev.dataSource === next.dataSource &&
    prev.translateEnabled === next.translateEnabled &&
    prev.active === next.active,
);
const StableDownloadPanel = memo(
  DownloadPanel,
  (prev, next) => prev.onNotify === next.onNotify && prev.active === next.active,
);
const StableConflictPanel = memo(
  ConflictPanel,
  (prev, next) => prev.onNotify === next.onNotify && prev.active === next.active,
);
const StableRecyclePanel = memo(
  RecyclePanel,
  (prev, next) => prev.onNotify === next.onNotify && prev.active === next.active,
);
const StableToolboxPanel = memo(
  ToolboxPanel,
  (prev, next) => prev.onNotify === next.onNotify,
);
const StableAgentPanel = memo(
  AgentPanel,
  (prev, next) =>
    prev.onNotify === next.onNotify &&
    prev.active === next.active &&
    prev.onConfigRefresh === next.onConfigRefresh &&
    prev.onOpenModelConfig === next.onOpenModelConfig,
);
const StableModelConfigPanel = memo(
  ModelConfigPanel,
  (prev, next) => prev.onNotify === next.onNotify && prev.active === next.active,
);

/** 「关于」不进导航栏，只从设置页进入，但标题区仍需要它的标题文案 */
const ABOUT_TAB: { id: View; label: string; caption: string; icon: IconName } = {
  id: "about",
  label: "关于",
  caption: "版本信息与项目说明",
  icon: "info",
};

/** 侧栏分组：游戏入口单独成组，其余仍按内容管理 / 诊断工具分簇 */
const GAME_VIEWS: View[] = ["launch", "mods"];
const RESOURCE_VIEWS: View[] = ["snapshots", "servers", "workshop", "downloads"];
const MAINTAIN_VIEWS: View[] = ["conflicts", "recycle", "tools"];
const AI_VIEWS: View[] = ["agent", "model-config"];
const SECTIONS: SidebarSection[] = [
  { title: "游戏", items: TABS.filter((tab) => GAME_VIEWS.includes(tab.id)) },
  { title: "资源", items: TABS.filter((tab) => RESOURCE_VIEWS.includes(tab.id)) },
  { title: "维护", items: TABS.filter((tab) => MAINTAIN_VIEWS.includes(tab.id)) },
  { title: "智能", items: TABS.filter((tab) => AI_VIEWS.includes(tab.id)) },
];
function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  // ref 保存最新 config：拖拽监听只注册一次（空依赖），回调里不能直接读 state（会闭包过期）
  const configRef = useRef<AppConfig | null>(null);
  configRef.current = config;
  // 顶栏快捷切换目录是异步操作，用 ref 同步占位，避免连点重复提交
  const headerDirBusyRef = useRef(false);
  // 顶栏下拉里的“全部历史”复用设置页的历史弹窗，操作状态单独维护
  const [quickHistoryOpen, setQuickHistoryOpen] = useState(false);
  const [quickHistoryBusyPath, setQuickHistoryBusyPath] = useState<string | null>(null);
  const [quickHistoryBusyAction, setQuickHistoryBusyAction] = useState<"use" | "delete" | null>(null);
  const quickHistoryBusyRef = useRef<string | null>(null);
  // 后端是否仍在启动：true 时首屏先渲染骨架/缓存，且禁用需要后端的操作
  const [booting, setBooting] = useState(true);
  // 提示用对象而不是字符串：同样的文案连续触发时 id 变化，动画能重播
  const [toast, setToast] = useState<ToastPayload | null>(null);
  const toastIdRef = useRef(0);

  /** 统一提示入口：各面板的 onNotify 都指向这里 */
  const notify = useCallback((text: string) => {
    if (!text) {
      setToast(null);
      return;
    }
    toastIdRef.current += 1;
    setToast({ id: toastIdRef.current, text });
  }, []);
  // 智能体配置面板里跳转「模型配置」的稳定回调：最新实现每次渲染写入 ref
  const openModelConfigRef = useRef<() => void>(() => {});
  const openModelConfig = useCallback(() => openModelConfigRef.current(), []);
  const dismissToast = useCallback(() => setToast(null), []);
  const [showSettings, setShowSettings] = useState(false);
  const [showTheme, setShowTheme] = useState(false);
  const [view, setView] = useState<View>("mods");
  // 首次访问后常驻的菜单页；默认只有 Mod 库，其余页面真正进入过才挂载
  const [visitedPages, setVisitedPages] = useState<View[]>([]);
  // 从菜单点击切页时的展开尺寸；null 表示程序性跳转，仍走普通 page-enter
  const [navOrigin, setNavOrigin] = useState<{ width: number; height: number } | null>(null);
  // 设置页内的关于页：两页都保持挂载，只让关于层做左右位移
  const [aboutPhase, setAboutPhase] = useState<AboutPhase>("closed");
  const [aboutSlide, setAboutSlide] = useState(false);
  const [aboutCoverInstant, setAboutCoverInstant] = useState(false);
  // VPK 浏览页：独立整页层，从右侧推入，返回时向右推出
  const [vpkPage, setVpkPage] = useState<VpkPageState | null>(null);
  const [vpkPhase, setVpkPhase] = useState<VpkPhase>("closed");
  const [vpkSlide, setVpkSlide] = useState(false);
  const [vpkDirty, setVpkDirty] = useState(false);
  const [vpkConfirmOpen, setVpkConfirmOpen] = useState(false);
  const vpkAfterCloseRef = useRef<(() => void) | null>(null);
  const pageViewportRef = useRef<HTMLDivElement | null>(null);
  const aboutTimerRef = useRef<number | null>(null);
  const aboutRafRef = useRef<number | null>(null);
  const vpkTimerRef = useRef<number | null>(null);
  const vpkRafRef = useRef<number | null>(null);
  // 从 Mod 列表跳转工坊时携带的工坊 ID；工坊面板消费后清空
  const [workshopFocus, setWorkshopFocus] = useState<string | null>(null);
  // 发现的新版本：非空时展示更新弹窗（应用内下载 + 安装）
  const [pendingUpdate, setPendingUpdate] = useState<NewerUpdate | null>(null);
  const [dragging, setDragging] = useState(false);
  // 自增触发 ModList 重新拉取列表（导入/其他操作完成后用）
  const [refreshKey, setRefreshKey] = useState(0);
  // 导航栏位置由界面设置决定
  const [prefs] = useUiPrefs();
  const navTop = prefs.navPosition === "top";
  // 侧栏「下载管理」：数字角标 + 底部总体进度条，任意页面实时更新
  const downloadActivity = useDownloadActivity();
  const sections = useMemo<SidebarSection[]>(
    () =>
      SECTIONS.map((section) => ({
        ...section,
        items: section.items.map((item) =>
          item.id === "downloads" && downloadActivity.activeCount > 0
            ? {
                ...item,
                badge: downloadActivity.activeCount,
                progress: downloadActivity.progress,
              }
            : item,
        ),
      })),
    [downloadActivity],
  );

  // 毛玻璃浓度：写到 <html> 的 CSS 变量上，所有玻璃材质按比例缩放底色
  useEffect(() => {
    document.documentElement.style.setProperty("--glass-level", `${prefs.glassLevel}%`);
  }, [prefs.glassLevel]);

  // 兜底：任何路径把 view 切到菜单页，都记住它，保证切走时不会卸载
  useEffect(() => {
    if (!CACHED_VIEWS.includes(view)) return;
    setVisitedPages((prev) =>
      prev.includes(view) ? prev : [...prev, view],
    );
  }, [view]);

  // 组件卸载时清掉关于页/VPK 页的动画定时器
  useEffect(() => {
    return () => {
      if (aboutTimerRef.current !== null) window.clearTimeout(aboutTimerRef.current);
      if (aboutRafRef.current !== null) window.cancelAnimationFrame(aboutRafRef.current);
      if (vpkTimerRef.current !== null) window.clearTimeout(vpkTimerRef.current);
      if (vpkRafRef.current !== null) window.cancelAnimationFrame(vpkRafRef.current);
    };
  }, []);

  // 打包版由 Tauri 拉起后端，启动需要几秒。这里用 300ms 轮询尽快接上，
  // 等待期间页面已经渲染完整框架和缓存数据，不再显示空白等待页。
  useEffect(() => {
    let cancelled = false;
    let attempts = 0;
    const MAX_ATTEMPTS = 150; // 300ms × 150 ≈ 45s

    async function connect() {
      try {
        const next = await apiGet<AppConfig>("/api/v1/toolConfig");
        if (!cancelled) {
          setConfig(next);
          setBooting(false);
        }
      } catch {
        if (cancelled) return;
        attempts += 1;
        if (attempts < MAX_ATTEMPTS) {
          window.setTimeout(connect, 300);
        } else {
          setBooting(false);
          setToast({
            id: -1,
            text: "无法连接 Java 后端(127.0.0.1:8091)，请检查 Java 环境或日志",
          });
        }
      }
    }

    connect();
    return () => {
      cancelled = true;
    };
  }, []);

  // 启动后同步后端已经跑完的版本检查：后端在线程池里查 GitHub，
  // 前台只轮询结果，不在 WebView 里直连 GitHub（部分网络环境下会长时间卡住）
  useEffect(() => {
    let cancelled = false;
    void syncStartupCheck(APP_VERSION, (result) => {
      if (cancelled) return;
      if (result.status === "newer") {
        notify(`发现新版本 ${result.latest}（当前 ${result.current}）`);
        // 启动检查到新版本时直接弹更新窗，用户可一键下载安装
        setPendingUpdate(result);
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 监听原生拖拽：enter/over 显示遮罩，drop 拿绝对路径交给 Java 导入
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let unlisten: (() => void) | null = null;
    let disposed = false;
    getCurrentWebview()
      .onDragDropEvent((event: Event<DragDropEvent>) => {
        if (event.payload.type === "enter" || event.payload.type === "over") {
          setDragging(true);
        } else if (event.payload.type === "leave") {
          setDragging(false);
        } else if (event.payload.type === "drop") {
          setDragging(false);
          doImport(event.payload.paths);
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });
    // React 18 StrictMode 双挂载时正确解绑监听
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function doImport(paths: string[]) {
    if (!configRef.current?.addonDir) {
      notify("请先设置游戏目录再导入");
      return;
    }
    notify(`正在导入 ${paths.length} 个文件…`);
    try {
      const results = await importMods(paths);
      const imported = results.filter((r) => r.status === "imported").length;
      const skipped = results.filter((r) => r.status === "skipped").length;
      const failed = results.filter((r) => r.status === "failed").length;
      notify(`导入完成：成功 ${imported}，跳过 ${skipped}，失败 ${failed}`);
      setRefreshKey((k) => k + 1);
    } catch (e) {
      notify("导入出错：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  async function pickAndImport() {
    if (!("__TAURI_INTERNALS__" in window)) {
      notify("当前在浏览器页面中，文件选择不可用");
      return;
    }
    const picked = await open({
      multiple: true,
      title: "选择要导入的文件（.vpk / .zip）",
      filters: [{ name: "Mod 文件", extensions: ["vpk", "zip"] }],
    });
    if (picked === null) return;
    doImport(Array.isArray(picked) ? picked : [picked]);
  }

  function handleSaved(patch: Partial<AppConfig>) {
    // 目录切换后，各页面的列表/快照都对应旧目录，不能继续沿用常驻实例
    if (
      (patch.addonDir !== undefined && patch.addonDir !== config?.addonDir) ||
      (patch.gameDir !== undefined && patch.gameDir !== config?.gameDir)
    ) {
      setVisitedPages([]);
    }
    setConfig((prev) => (prev ? { ...prev, ...patch } : prev));
    resetAboutState();
    setNavOrigin(null);
    setShowSettings(false);
  }

  /** 设置页内的局部配置变更（如网络加速）：只合并字段，不关闭设置页 */
  function handleConfigChange(patch: Partial<AppConfig>) {
    // 从历史记录切换游戏目录时也留在设置页，但各页面的列表缓存必须失效
    if (
      (patch.addonDir !== undefined && patch.addonDir !== config?.addonDir) ||
      (patch.gameDir !== undefined && patch.gameDir !== config?.gameDir)
    ) {
      setVisitedPages([]);
    }
    setConfig((prev) => (prev ? { ...prev, ...patch } : prev));
  }

  /**
   * 重新拉取整份本地工具配置。
   *
   * <p>AI 助手会通过 MCP 工具直接写后端配置（saveGameDir / updateConfig 等），
   * 前端内存里的 config 只有手动切换时才会更新，所以每轮对话结束后调用这里同步。
   * 目录发生变化时与手动切换走同样的清理逻辑：清空已访问页缓存并刷新 Mod 库。
   */
  const reloadConfig = useCallback(async () => {
    try {
      const next = await apiGet<AppConfig>("/api/v1/toolConfig");
      if (!next) return;
      const prev = configRef.current;
      const dirChanged =
        prev === null ||
        (next.gameDir ?? "") !== (prev.gameDir ?? "") ||
        (next.addonDir ?? "") !== (prev.addonDir ?? "");
      setConfig(next);
      if (dirChanged && prev !== null) {
        setVisitedPages([]);
        setRefreshKey((k) => k + 1);
      }
    } catch {
      // 静默失败：不打断对话，下一次手动操作仍会正常刷新配置
    }
  }, []);

  /**
   * 页面标题右侧的游戏目录下拉选择。
   *
   * <p>与设置页历史弹窗共用同一个 gameDir 保存接口；成功后只做局部配置更新，
   * 不关闭当前页面，也不强制跳设置。目录变化会让已访问页面缓存失效，回到
   * Mod 库/工坊等页面时会按新 addons 路径重新取数。
   */
  async function selectGameDirFromHeader(path: string): Promise<boolean> {
    if (headerDirBusyRef.current) return false;
    headerDirBusyRef.current = true;
    try {
      const next = await apiPost<AppConfig>("/api/v1/toolConfig/gameDir", { path });
      handleConfigChange({
        gameDir: next.gameDir,
        addonDir: next.addonDir,
        modDirs: next.modDirs,
        gameDirHistory: next.gameDirHistory ?? [],
      });
      notify("已切换游戏目录");
      return true;
    } catch (e) {
      notify("切换失败：" + (e instanceof Error ? e.message : String(e)));
      return false;
    } finally {
      headerDirBusyRef.current = false;
    }
  }

  /** 顶栏“全部历史”弹窗里使用某条记录，成功后关闭弹窗 */
  async function useQuickHistoryDir(path: string) {
    if (quickHistoryBusyRef.current) return;
    quickHistoryBusyRef.current = path;
    setQuickHistoryBusyPath(path);
    setQuickHistoryBusyAction("use");
    try {
      if (await selectGameDirFromHeader(path)) setQuickHistoryOpen(false);
    } finally {
      quickHistoryBusyRef.current = null;
      setQuickHistoryBusyPath(null);
      setQuickHistoryBusyAction(null);
    }
  }

  /** 顶栏“全部历史”弹窗里删除一条非当前记录；弹窗保持打开 */
  async function deleteQuickHistoryDir(path: string) {
    if (quickHistoryBusyRef.current) return;
    quickHistoryBusyRef.current = path;
    setQuickHistoryBusyPath(path);
    setQuickHistoryBusyAction("delete");
    try {
      const next = await deleteGameDirHistory(path);
      handleConfigChange({ gameDirHistory: next.gameDirHistory ?? [] });
      notify("已删除历史记录");
    } catch (e) {
      notify("删除失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      quickHistoryBusyRef.current = null;
      setQuickHistoryBusyPath(null);
      setQuickHistoryBusyAction(null);
    }
  }

  /** 顶栏“全部历史”弹窗里打开对应游戏目录 */
  async function openQuickHistoryDir(path: string) {
    try {
      await openFolder(path);
    } catch (e) {
      notify("打开失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** 清理关于页过渡的定时器，快速返回或离开设置时不会被上一段动画拖住 */
  function clearAboutTimers() {
    if (aboutTimerRef.current !== null) {
      window.clearTimeout(aboutTimerRef.current);
      aboutTimerRef.current = null;
    }
    if (aboutRafRef.current !== null) {
      window.cancelAnimationFrame(aboutRafRef.current);
      aboutRafRef.current = null;
    }
  }

  function resetAboutState() {
    clearAboutTimers();
    setAboutPhase("closed");
    setAboutSlide(false);
    setAboutCoverInstant(false);
  }

  function clearVpkTimers() {
    if (vpkTimerRef.current !== null) {
      window.clearTimeout(vpkTimerRef.current);
      vpkTimerRef.current = null;
    }
    if (vpkRafRef.current !== null) {
      window.cancelAnimationFrame(vpkRafRef.current);
      vpkRafRef.current = null;
    }
  }

  /**
   * 打开 VPK 浏览页：Mod 库仍留在原位，VPK 层从右侧滑入。
   *
   * <p>与设置→关于一致，使用真实 DOM 而不是视图快照。VPK 页面内部有长文件树、
   * 输入框和编辑器，快照会切断焦点并让玻璃卡片在移动时出现文字重影。
   */
  function openVpkPage(fileName: string, title?: string) {
    clearVpkTimers();
    vpkAfterCloseRef.current = null;
    setVpkDirty(false);
    setVpkConfirmOpen(false);
    // 浏览页始终属于 Mod 库，返回按钮和底层列表保持同一语义
    setShowSettings(false);
    setView("mods");
    setVpkPage({ fileName, title: title?.trim() || undefined });
    setVpkPhase("opening");
    setVpkSlide(false);

    if (prefersReducedMotion()) {
      setVpkSlide(true);
      setVpkPhase("open");
      return;
    }

    // 先让 translateX(100%) 完成首次绘制，再切到 0，transition 才会真正发生
    vpkRafRef.current = window.requestAnimationFrame(() => {
      vpkRafRef.current = window.requestAnimationFrame(() => {
        setVpkSlide(true);
        vpkTimerRef.current = window.setTimeout(() => {
          setVpkPhase("open");
          vpkTimerRef.current = null;
        }, 360);
      });
    });
  }

  function finishCloseVpkPage() {
    clearVpkTimers();
    const after = vpkAfterCloseRef.current;
    vpkAfterCloseRef.current = null;
    setVpkPage(null);
    setVpkDirty(false);
    setVpkConfirmOpen(false);
    setVpkPhase("closed");
    after?.();
  }

  /** 返回 Mod 库：VPK 层向右滑出，底层列表始终没有卸载 */
  function beginCloseVpkPage() {
    clearVpkTimers();
    setVpkConfirmOpen(false);
    setVpkPhase("closing");
    setVpkSlide(false);

    if (prefersReducedMotion()) {
      finishCloseVpkPage();
      return;
    }

    vpkTimerRef.current = window.setTimeout(() => {
      vpkTimerRef.current = null;
      finishCloseVpkPage();
    }, 300);
  }

  /**
   * 请求关闭 VPK 页。
   *
   * @param after 滑出完成后执行的动作；侧栏切到其他页面时用它接力导航。
   */
  function requestCloseVpkPage(after?: () => void) {
    if (!vpkPage || vpkPhase === "closing") return;
    vpkAfterCloseRef.current = after ?? null;
    if (vpkDirty) {
      setVpkConfirmOpen(true);
      return;
    }
    beginCloseVpkPage();
  }

  function cancelVpkClose() {
    vpkAfterCloseRef.current = null;
    setVpkConfirmOpen(false);
  }

  /**
   * 从启动页进入设置：保留当前 view，关闭设置后仍回到启动页。
   * 通用 toggleSettings 会把 view 切到 Mod 库，不适合这个入口。
   */
  function openSettingsFromLaunch() {
    clearAboutTimers();
    resetAboutState();
    setNavOrigin(null);
    setShowSettings(true);
  }

  /**
   * 打开关于：设置页留在原位，关于页作为二级页面从右侧整页滑入。
   *
   * <p>两页都是真实 DOM，不使用 View Transition 快照。设置页本身是长滚动、
   * 多组 backdrop-filter 玻璃卡片，一旦被截成快照再横移，玻璃后面的文字
   * 会被重复采样，出现双标题和文字重影；保持真实 DOM 则不会。
   */
  function openAbout() {
    clearAboutTimers();
    setAboutPhase("opening");
    setAboutSlide(false);
    setAboutCoverInstant(false);
    setView("about");

    if (prefersReducedMotion()) {
      setAboutSlide(true);
      setAboutPhase("open");
      return;
    }

    // 等关于层以 translateX(100%) 完成首次绘制，再切到 0，transition 才会真正发生
    aboutRafRef.current = window.requestAnimationFrame(() => {
      aboutRafRef.current = window.requestAnimationFrame(() => {
        setAboutSlide(true);
        aboutTimerRef.current = window.setTimeout(() => {
          setAboutPhase("open");
          aboutTimerRef.current = null;
        }, 360);
      });
    });
  }

  /** 返回设置：关于页向右滑出，设置页始终在原位，滑完后再卸载关于层 */
  function closeAbout() {
    clearAboutTimers();
    // 先让底面立即恢复不透明，避免滑出时设置页从关于页的透明缝隙里提前透出来
    setAboutPhase("closing");
    setAboutCoverInstant(true);
    setAboutSlide(false);

    if (prefersReducedMotion()) {
      resetAboutState();
      setView("mods");
      return;
    }

    aboutTimerRef.current = window.setTimeout(() => {
      setAboutPhase("closed");
      setView("mods");
      aboutTimerRef.current = null;
    }, 320);
  }

  /** 菜单项在页面层里对应的展开尺寸：左栏用宽度，顶栏用高度 */
  function resolveNavSpan(origin: NavOrigin) {
    return {
      width: Math.min(280, Math.max(160, origin.width)),
      height: Math.min(120, Math.max(72, origin.height)),
    };
  }

  /** 真正的菜单切换；VPK 页关闭后由它接力，不再检查 VPK 页状态 */
  function navigateTo(id: View, origin?: NavOrigin) {
    if (CACHED_VIEWS.includes(id)) {
      setVisitedPages((prev) =>
        prev.includes(id) ? prev : [...prev, id],
      );
    }
    if (origin) {
      setNavOrigin(resolveNavSpan(origin));
    } else {
      setNavOrigin(null);
    }
    resetAboutState();
    setView(id);
    setShowSettings(false);
  }

  /** 切换菜单：VPK 页作为 Mod 库的二级页，先滑出再切到目标页面 */
  function selectView(id: View, origin?: NavOrigin) {
    if (vpkPage) {
      if (vpkPhase === "closing") return;
      if (id === "mods") {
        requestCloseVpkPage();
        return;
      }
      requestCloseVpkPage(() => navigateTo(id, origin));
      return;
    }
    navigateTo(id, origin);
  }
  openModelConfigRef.current = () => selectView("model-config");

  /** 设置开关本体；VPK 页打开时由外层先关闭浏览页 */
  function toggleSettingsNow(origin?: NavOrigin) {
    if (showSettings && view === "about") {
      closeAbout();
      return;
    }
    resetAboutState();
    const next = !showSettings;
    // 打开设置时作为设置页的起点；关闭设置时作为退回页面的起点，
    // 这样点同一个「设置」按钮退出时也走左→右 / 上→下的展开动画。
    setNavOrigin(origin ? resolveNavSpan(origin) : null);
    setShowSettings(next);
    if (next) setView("mods");
  }

  /** 设置开关：处在关于页时点击只回到设置卡片，再点一次才真正关闭 */
  function toggleSettings(origin?: NavOrigin) {
    if (vpkPage) {
      if (vpkPhase === "closing") return;
      requestCloseVpkPage(() => toggleSettingsNow(origin));
      return;
    }
    toggleSettingsNow(origin);
  }

  /** 从 Mod 列表跳转到当前软件的工坊页，并打开对应工坊详情 */
  function openWorkshopPage(id: string) {
    setWorkshopFocus(id);
    selectView("workshop");
  }

  // 未设置目录，或用户主动点“设置”时，显示设置页
  const missingAddonDir = config !== null && !config.addonDir;
  // 顶栏展示游戏根目录；升级前只有 addonDir 的旧配置回退显示 addons 路径
  const topbarDir = config?.gameDir ?? config?.addonDir;
  // 关于页只能从设置页进入；目录缺失时不允许切走，否则会绕过引导
  const showAboutPage = !missingAddonDir && showSettings && view === "about";
  const showSettingsPage =
    missingAddonDir || (config !== null && showSettings && view !== "about");

  const showSettingsStack = showSettingsPage || showAboutPage;

  /**
   * 页面标题区：用渲染函数而不是内部组件。
   *
   * <p>如果写成 App 内部的 <PageHeader />，每次 App 重渲染（例如弹 toast）都会生成
   * 新的组件类型，React 会卸载并重建整棵子树，导致面板里的输入、勾选、创建状态全部丢失。
   */
  function renderHeader(caption: string, title: string, withBack = false) {
    return (
      <header className="flex shrink-0 items-end justify-between gap-4 px-1 pt-1">
        <div className="min-w-0">
          <p className="mb-1 text-[10.5px] font-semibold tracking-[0.16em] text-faint uppercase">
            {caption}
          </p>
          <h1 className="truncate text-[22px] leading-tight font-semibold text-ink">
            {title}
          </h1>
        </div>
        <div className="flex min-w-0 items-center gap-2">
          {/* 关于页是从设置页钻进来的二级页面，必须给出显式返回入口 */}
          {withBack && (
            <button
              className="btn btn-glass btn-sm shrink-0"
              onClick={closeAbout}
              title="返回设置"
            >
              <Icon name="chevron" size={13} className="rotate-180" />
              返回设置
            </button>
          )}
          <GameDirQuickSwitch
            currentPath={topbarDir ?? null}
            label={config ? "尚未设置游戏目录" : "正在连接本地后端…"}
            entries={config?.gameDirHistory ?? []}
            onSelect={selectGameDirFromHeader}
            onOpenHistory={() => setQuickHistoryOpen(true)}
          />
          {/* 顶部导航时，主题入口已在顶栏，这里不重复 */}
          {!navTop && (
            <button
              className="btn btn-glass btn-square btn-sm"
              onClick={() => setShowTheme(true)}
              title="主题"
              aria-label="主题"
            >
              <Icon name="palette" size={16} />
            </button>
          )}
        </div>
      </header>
    );
  }

  function renderPageHeader(page: View) {
    const tab =
      page === "about" ? ABOUT_TAB : (TABS.find((item) => item.id === page) ?? MODS_TAB);
    return renderHeader(tab.caption, tab.label);
  }

  function renderSettingsHeader() {
    return renderHeader("本地存储与游戏目录", "设置");
  }

  function renderAboutHeader() {
    return renderHeader(ABOUT_TAB.caption, ABOUT_TAB.label, true);
  }

  /** 页面主体：普通菜单页按 page 分发到各面板（设置/关于由独立栈渲染） */
  function renderContent(page: View, active: boolean) {
    return (
      <div className="min-h-0 flex-1">
        {page === "launch" ? (
          <StableLaunchPanel
            config={config}
            onNotify={notify}
            onOpenSettings={openSettingsFromLaunch}
            onConfigChanged={setConfig}
          />
        ) : page === "snapshots" ? (
          <StableSnapshotPanel
            onNotify={notify}
            onRestored={() => setRefreshKey((k) => k + 1)}
            active={active}
          />
        ) : page === "servers" ? (
          <StableServerPanel onNotify={notify} active={active} />
        ) : page === "workshop" ? (
          <StableWorkshopPanel
            onNotify={notify}
            onDownloaded={() => setRefreshKey((k) => k + 1)}
            onOpenDownloads={() => selectView("downloads")}
            focusId={workshopFocus}
            onFocusHandled={() => setWorkshopFocus(null)}
            dataSource={config?.workshopDataSource ?? "laoyutang"}
            translateEnabled={config?.workshopTranslateEnabled ?? true}
            active={active}
          />
        ) : page === "downloads" ? (
          <StableDownloadPanel
            onNotify={notify}
            onDownloaded={() => setRefreshKey((k) => k + 1)}
            active={active}
          />
        ) : page === "conflicts" ? (
          <StableConflictPanel onNotify={notify} active={active} />
        ) : page === "recycle" ? (
          <StableRecyclePanel
            onNotify={notify}
            onRestored={() => setRefreshKey((k) => k + 1)}
            active={active}
          />
        ) : page === "tools" ? (
          <StableToolboxPanel
            onNotify={notify}
            onChanged={() => setRefreshKey((k) => k + 1)}
          />
        ) : page === "agent" ? (
          <StableAgentPanel
            onNotify={notify}
            active={active}
            onConfigRefresh={reloadConfig}
            onOpenModelConfig={openModelConfig}
          />
        ) : page === "model-config" ? (
          <StableModelConfigPanel onNotify={notify} active={active} />
        ) : null}
      </div>
    );
  }

  /** 页面进入动画的 class：非激活页不挂 class，回来时重新触发 CSS animation */
  function pageEnterClass(active: boolean) {
    if (!active) return undefined;
    return navOrigin
      ? navTop
        ? "page-nav-enter-top"
        : "page-nav-enter"
      : "page-enter";
  }

  /**
   * 页面层样式。
   *
   * <p>隐藏页使用绝对定位 + visibility:hidden，而不是 display:none：
   * 保留真实布局宽度和内部滚动位置，避免隐藏期间 ResizeObserver 读到 0 后
   * 重排整张列表。absolute 让隐藏页不参与当前页的 flex 高度分配。
   */
  function pageLayerStyle(active: boolean): CSSProperties {
    return {
      ...(active
        ? {}
        : {
            position: "absolute",
            inset: 0,
            visibility: "hidden",
            pointerEvents: "none",
            zIndex: 0,
          }),
      ...(active && navOrigin
        ? {
            "--nav-origin-width": `${navOrigin.width}px`,
            "--nav-origin-height": `${navOrigin.height}px`,
          }
        : {}),
    } as CSSProperties;
  }

  /** 首次访问后常驻的普通菜单页 */
  function renderCachedPage(page: View, active: boolean) {
    return (
      <div
        key={page}
        data-page={page}
        className={cx(
          "flex min-h-0 min-w-0 flex-1 flex-col gap-3.5",
          pageEnterClass(active),
        )}
        style={pageLayerStyle(active)}
        aria-hidden={!active}
      >
        {renderPageHeader(page)}
        {renderContent(page, active)}
      </div>
    );
  }

  /**
   * 设置/关于栈：设置页始终保留在下面，关于页作为真实 DOM 的覆盖层左右滑动。
   *
   * <p>这样设置页的长滚动位置、玻璃卡片的 backdrop-filter、输入状态都不会被
   * 截图或卸载破坏；返回时只是把关于层移走，设置页原地露出。
   */
  function renderSettingsStack() {
    if (!config) return null;
    const aboutMounted = aboutPhase !== "closed";
    const settingsEntry = navOrigin
      ? navTop
        ? "page-nav-enter-top"
        : "page-nav-enter"
      : "page-enter";
    const settingsEntryStyle = navOrigin
      ? ({
          "--nav-origin-width": `${navOrigin.width}px`,
          "--nav-origin-height": `${navOrigin.height}px`,
        } as CSSProperties)
      : undefined;
    return (
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <div
          className={cx(
            "subpage-settings flex min-h-0 min-w-0 flex-1 flex-col",
            settingsEntry,
            aboutMounted && "is-busy",
            aboutPhase === "open" && "is-hidden",
          )}
          style={settingsEntryStyle}
          aria-hidden={aboutPhase === "open"}
        >
          <SettingsCard
            config={config}
            onSaved={handleSaved}
            onConfigChange={handleConfigChange}
            onNotify={notify}
            header={renderSettingsHeader()}
            initialScrollTop={0}
            onOpenAbout={openAbout}
          />
        </div>

        {aboutMounted && (
          <div className="subpage-stage">
            <div
              className={cx(
                "subpage-about flex min-h-0 min-w-0 flex-col gap-3.5",
                aboutSlide && "is-open",
                aboutPhase === "closing" && "is-closing",
                (aboutPhase === "opening" || aboutPhase === "closing") && "is-covered",
                aboutCoverInstant && "is-cover-instant",
              )}
              aria-hidden={aboutPhase === "closing"}
            >
              {renderAboutHeader()}
              <div className="min-h-0 flex-1">
                <AboutPanel onNotify={notify} onUpdateFound={setPendingUpdate} />
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  /**
   * VPK 浏览页：独立整页层，不再塞进 Mod 详情弹窗。
   *
   * <p>进入从右侧滑到原位，返回向右滑出；底层 Mod 库始终保留滚动位置和
   * 170+ 行列表实例。打开完成后只隐藏 Mod 库，让软件壁纸透到 VPK 玻璃卡片后面；
   * 滑出结束后才真正卸载 VPK 页。
   */
  function renderVpkStack() {
    if (!vpkPage) return null;
    return (
      <div className="subpage-stage subpage-stage-vpk">
        <div
          data-page="vpk"
          className={cx(
            "subpage-vpk flex min-h-0 min-w-0 flex-col gap-3.5",
            vpkSlide && "is-open",
            vpkPhase === "closing" && "is-closing",
            (vpkPhase === "opening" || vpkPhase === "closing") && "is-covered",
          )}
          aria-hidden={vpkPhase === "closing"}
        >
          <VpkContentPanel
            key={vpkPage.fileName}
            fileName={vpkPage.fileName}
            title={vpkPage.title?.trim() || "浏览内容"}
            onBack={requestCloseVpkPage}
            onDirtyChange={setVpkDirty}
          />
        </div>
      </div>
    );
  }

  /**
   * Mod 库页单独保留挂载。
   *
   * <p>Mod 库首屏会生成 170+ 行表格，切走时直接卸载、返回时整表重建，
   * 会在这 0.36s 的展开动画里插入一个长任务，表现为动画卡一帧。
   * 这里用绝对定位 + visibility:hidden 隐藏而非卸载，返回时只切换可见性，
   * 不重建 React 子树。
   */
  function renderModsPage(active: boolean) {
    const hiddenByVpk = vpkPhase === "open";
    return (
      <div
        data-page="mods"
        className={cx(
          "flex min-h-0 min-w-0 flex-1 flex-col gap-3.5",
          pageEnterClass(active),
          hiddenByVpk && "invisible",
        )}
        style={pageLayerStyle(active)}
        aria-hidden={!active || hiddenByVpk}
      >
        {renderHeader(MODS_TAB.caption, MODS_TAB.label)}
        <div className="min-h-0 flex-1">
          <StableModList
            addonDir={config?.addonDir ?? ""}
            refreshKey={refreshKey}
            booting={booting}
            active={active}
            onNotify={notify}
            onImportFiles={pickAndImport}
            onOpenWorkshop={openWorkshopPage}
            onOpenVpk={openVpkPage}
          />
        </div>
      </div>
    );
  }

  /** 页面层：已访问过的菜单页常驻，设置/关于走独立的左右滑动栈 */
  function renderPageLayer() {
    // VPK 独立页打开时只把 Mod 库设为不可见，不切换 active，
    // 避免底层列表重跑入场动画，也避免虚拟列表在隐藏状态下重算高度。
    const modsActive = !showSettingsStack && view === "mods";
    // 按首次访问顺序追加，避免后访问的页面插到现有页面前面导致真实 DOM 被移动，
    // 进而重置正在隐藏页里的 scrollTop。
    const cachedPages = [...visitedPages];
    if (CACHED_VIEWS.includes(view) && !cachedPages.includes(view)) {
      cachedPages.push(view);
    }
    return (
      <div
        ref={pageViewportRef}
        className="page-viewport flex min-h-0 min-w-0 flex-1 flex-col"
      >
        {renderModsPage(modsActive)}
        {cachedPages.map((page) =>
          renderCachedPage(page, !showSettingsStack && view === page),
        )}
        {showSettingsStack && renderSettingsStack()}
        {vpkPage && renderVpkStack()}
      </div>
    );
  }

  return (
    <div className="app-canvas flex flex-col">
      {/* 软件背景层：位于画布渐变之上、内容之下，毛玻璃层会自然透出背景 */}
      <BackgroundLayer />

      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-50 grid place-items-center p-6">
          <div className="glass-raised flex flex-col items-center gap-3 rounded-[var(--radius-lg)] px-14 py-10 text-[var(--accent)]">
            <Icon name="import" size={28} />
            <strong className="font-display text-[15px] text-ink">松开以导入 Mod</strong>
            <span className="text-[11.5px] tracking-[0.1em] text-faint">VPK / ZIP</span>
          </div>
        </div>
      )}

      {/* 无边框窗口的自绘标题栏：拖动、双击最大化与窗口按钮都在这里 */}
      <TitleBar />
      <ResizeHandles />

      {/* 外壳：两种导航布局共用同一份内容区，仅外层排布方向不同
          - left：侧栏 + 右侧内容（纵向堆叠标题与页面）
          - top ：顶栏 + 下方内容（横向铺满，内容区更宽） */}
      <main className="relative flex min-h-0 flex-1 gap-3.5 p-3.5">
        {navTop ? (
          <div className="flex min-w-0 flex-1 flex-col gap-3.5">
            <TopNav
              sections={sections}
              activeId={showSettingsPage || showAboutPage ? null : vpkPage ? "mods" : view}
              disabled={config === null}
              onSelect={(id, origin) => selectView(id as View, origin)}
              onOpenTheme={() => setShowTheme(true)}
              onToggleSettings={toggleSettings}
              settingsActive={showSettingsPage || showAboutPage}
              backendReady={config !== null}
              onNotify={notify}
              onUpdateFound={setPendingUpdate}
            />
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3.5">
              {renderPageLayer()}
            </div>
          </div>
        ) : (
          <>
            <Sidebar
              sections={sections}
              activeId={showSettingsPage || showAboutPage ? null : vpkPage ? "mods" : view}
              disabled={config === null}
              onSelect={(id, origin) => selectView(id as View, origin)}
              onOpenTheme={() => setShowTheme(true)}
              onToggleSettings={toggleSettings}
              settingsActive={showSettingsPage || showAboutPage}
              backendReady={config !== null}
              onNotify={notify}
              onUpdateFound={setPendingUpdate}
            />
            {renderPageLayer()}
          </>
        )}
      </main>

      <ThemePanel open={showTheme} onClose={() => setShowTheme(false)} />
      {/* 更新弹窗：检查到新版本后由侧栏/顶栏/关于页触发，应用内下载并安装 */}
      <UpdateDialog
        update={pendingUpdate}
        onClose={() => setPendingUpdate(null)}
        onNotify={notify}
      />
      {quickHistoryOpen && (
        <GameDirHistoryDialog
          entries={config?.gameDirHistory ?? []}
          currentPath={topbarDir ?? null}
          busyPath={quickHistoryBusyPath}
          busyAction={quickHistoryBusyAction}
          onClose={() => setQuickHistoryOpen(false)}
          onUse={(path) => void useQuickHistoryDir(path)}
          onDelete={(path) => void deleteQuickHistoryDir(path)}
          onOpen={(path) => void openQuickHistoryDir(path)}
        />
      )}
      {vpkConfirmOpen && (
        <ConfirmDialog
          title="离开浏览内容？"
          message="当前还有未保存的编辑或尚未写回 VPK 的工作区修改，离开会取消编辑会话并丢弃这些修改。"
          confirmText="放弃并离开"
          zIndex={60}
          onCancel={cancelVpkClose}
          onConfirm={beginCloseVpkPage}
        />
      )}
      <Toast toast={toast} onDismiss={dismissToast} />
    </div>
  );
}

export default App;
