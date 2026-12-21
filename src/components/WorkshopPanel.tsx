import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  DOWNLOAD_STREAM_URL,
  addWatchLater,
  clearWatchLater,
  deleteMod,
  downloadWorkshopItems,
  getDownloadTasks,
  getWorkshopDetail,
  listMods,
  listWatchLater,
  listWorkshop,
  parseWorkshop,
  removeWatchLater,
  translateWorkshopText,
  type DownloadTask,
  type DownloadTaskStatus,
  type WatchLaterDraft,
  type WatchLaterItem,
  type WorkshopDetailView,
  type WorkshopDataSource,
  type WorkshopGroup,
  type WorkshopItem,
  type WorkshopListItem,
  type WorkshopTranslateResult,
  workshopImageUrl,
} from "../api";
import { Icon } from "./Icon";
import { GlassButton } from "./GlassButton";
import { EmptyState, ConfirmDialog, Panel, PanelHeader, Segmented } from "./ui";
import { WatchLaterDialog } from "./WatchLaterDialog";
import { cx } from "../lib/cx";
import { DOWNLOAD_UI, type DownloadUiState } from "../lib/downloadUi";
import { prefersReducedMotion } from "../lib/motion";
import { useActiveRefresh } from "../lib/useActiveRefresh";
import { flyToDownloads } from "../lib/downloadFlight";

/** 没有点击坐标时的兜底起点：内容区中上方，避免动效完全丢失 */
function fallbackOrigin(): DOMRect {
  return new DOMRect(window.innerWidth * 0.55, window.innerHeight * 0.3, 0, 0);
}

/** 详情页退场动画时长，需与 index.css 的 workshop-detail-out / 列表回场动画保持一致 */
const DETAIL_CLOSE_ANIMATION_MS = 220;

/** 列表封面与详情头图共用的 View Transition 名称 */
const SHARED_COVER_TRANSITION = "workshop-shared-cover";

/** 列表距底部小于该距离（px）时提前加载下一页 */
const LOAD_MORE_DISTANCE = 320;

/** 浏览区宽度小于该值（px）时进入紧凑布局：左侧分类栏收成浮层，由「筛选」按钮展开 */
const COMPACT_BROWSE_BREAKPOINT = 720;

type SharedViewTransition = {
  finished: Promise<void>;
  ready: Promise<void>;
  updateCallbackDone: Promise<void>;
  skipTransition: () => void;
};

type DocumentWithViewTransition = Document & {
  startViewTransition?: (callback: () => void | Promise<void>) => SharedViewTransition;
};

/** 共享元素过渡依赖 View Transitions API；不支持时继续走原有的淡入缩放 */
function supportsSharedViewTransition(): boolean {
  return typeof (document as DocumentWithViewTransition).startViewTransition === "function";
}

interface Props {
  onNotify: (msg: string) => void;
  onDownloaded?: () => void;
  /** 打开「下载管理」页：下载任务已从工坊拆到公共模块 */
  onOpenDownloads?: () => void;
  /** 从 Mod 列表“跳转工坊”传入的工坊 ID，打开后自动展示详情 */
  focusId?: string | null;
  /** 详情已触发，通知外部清空 focusId，保证再次点击同一项仍能打开 */
  onFocusHandled?: () => void;
  /** 当前工坊数据源；ZHR 接口不支持按物品/合集筛选 */
  dataSource?: WorkshopDataSource;
  /** 是否在打开详情后自动翻译标题与描述；来自设置页 */
  translateEnabled?: boolean;
  /** 页面是否可见：页面常驻缓存，切回时需要重新扫描磁盘的已下载状态 */
  active?: boolean;
}

const SORTS = [
  { value: "trend", label: "近期热门" },
  { value: "recent", label: "最新" },
  { value: "top", label: "评分最高" },
  { value: "subs", label: "订阅最多" },
];

const TAG_CATEGORIES: { name: string; children: { name: string; tag: string }[] }[] = [
  {
    name: "幸存者",
    children: [
      { name: "Bill", tag: "Bill" },
      { name: "Francis", tag: "Francis" },
      { name: "Louis", tag: "Louis" },
      { name: "Zoey", tag: "Zoey" },
      { name: "Coach", tag: "Coach" },
      { name: "Ellis", tag: "Ellis" },
      { name: "Nick", tag: "Nick" },
      { name: "Rochelle", tag: "Rochelle" },
    ],
  },
  {
    name: "感染者",
    children: [
      { name: "特感", tag: "Special Infected" },
      { name: "Tank", tag: "Tank" },
      { name: "Witch", tag: "Witch" },
      { name: "Hunter", tag: "Hunter" },
      { name: "Smoker", tag: "Smoker" },
      { name: "Boomer", tag: "Boomer" },
      { name: "Charger", tag: "Charger" },
      { name: "Jockey", tag: "Jockey" },
      { name: "Spitter", tag: "Spitter" },
      { name: "普通感染者", tag: "Common Infected" },
    ],
  },
  {
    name: "模式 & 战役",
    children: [
      { name: "战役", tag: "Campaigns" },
      { name: "合作", tag: "Co-op" },
      { name: "生存", tag: "Survival" },
      { name: "对抗", tag: "Versus" },
      { name: "清道夫", tag: "Scavenge" },
      { name: "写实", tag: "Realism" },
      { name: "写实对抗", tag: "Realism Versus" },
      { name: "突变", tag: "Mutations" },
      { name: "单人", tag: "Single Player" },
    ],
  },
  {
    name: "武器",
    children: [
      { name: "步枪", tag: "Rifle" },
      { name: "冲锋枪", tag: "SMG" },
      { name: "散弹枪", tag: "Shotgun" },
      { name: "狙击枪", tag: "Sniper" },
      { name: "手枪", tag: "Pistol" },
      { name: "近战", tag: "Melee" },
      { name: "榴弹", tag: "Grenade Launcher" },
      { name: "M60", tag: "M60" },
      { name: "投掷物", tag: "Throwable" },
    ],
  },
  {
    name: "物品",
    children: [
      { name: "治疗包", tag: "Medkit" },
      { name: "电击器", tag: "Defibrillator" },
      { name: "肾上腺素", tag: "Adrenaline" },
      { name: "止痛药", tag: "Pills" },
    ],
  },
  {
    name: "其他资源",
    children: [
      { name: "UI", tag: "UI" },
      { name: "音效", tag: "Sounds" },
      { name: "脚本", tag: "Scripts" },
      { name: "模型", tag: "Models" },
      { name: "纹理", tag: "Textures" },
      { name: "杂项", tag: "Miscellaneous" },
      { name: "其他", tag: "Other" },
    ],
  },
];

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024 * 1024) return (bytes / 1024 / 1024 / 1024).toFixed(2) + " GB";
  if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + " MB";
  if (bytes >= 1024) return (bytes / 1024).toFixed(0) + " KB";
  return bytes + " B";
}

function formatNumber(value: number): string {
  if (!value) return "0";
  if (value >= 10000) return (value / 10000).toFixed(1) + "w";
  if (value >= 1000) return (value / 1000).toFixed(1) + "k";
  return String(value);
}

function upsertTask(list: DownloadTask[], task: DownloadTask): DownloadTask[] {
  const index = list.findIndex((item) => item.id === task.id);
  if (index < 0) return [...list, task];
  const next = list.slice();
  next[index] = task;
  return next;
}

/**
 * 带下载动画的按钮。
 *
 * <p>下载中：内层按进度填充半透明主题色 + 斜向扫光；排队中：呼吸光；完成：一次性绿色闪动。
 * 动画全部由 CSS 类驱动，组件本身无定时器。
 *
 * @param state    下载状态
 * @param progress 0-100，仅在 downloading 时使用
 * @param onClick  idle / failed 状态下点击触发下载，回传按钮位置供飞入动效使用
 * @param block    是否整宽（详情页主按钮）
 * @param flash    是否播放完成闪动：只应在本次下载刚完成时短暂为 true，
 *                 进入页面时已是 completed 不该再闪
 */
function DownloadAction({
  state,
  progress,
  onClick,
  block = false,
  disabled = false,
  flash = false,
}: {
  state: DownloadUiState;
  progress: number;
  onClick: (origin: DOMRect) => void;
  block?: boolean;
  disabled?: boolean;
  flash?: boolean;
}) {
  const busy = state === "queued" || state === "pending" || state === "downloading";
  // 已下载是终态：按钮锁定，避免重复提交同一个文件
  const locked = state === "completed";
  const ui = DOWNLOAD_UI[state];
  const spin = state === "queued" || state === "downloading";
  return (
    <button
      type="button"
      className={cx(
        "btn download-action",
        block ? "btn-primary w-full" : "btn-glass btn-sm",
        state === "queued" && "download-action--pending",
        flash && state === "completed" && "download-action--done",
        locked && "download-action--locked",
        block && "py-2",
      )}
      disabled={disabled || busy || locked}
      aria-busy={busy}
      onClick={(e) => onClick(e.currentTarget.getBoundingClientRect())}
    >
      {state === "downloading" && (
        <span className="download-action__fill" style={{ width: `${Math.min(100, Math.max(0, progress))}%` }} />
      )}
      {spin && <span className="download-action__shine" />}
      <Icon
        name={ui.icon}
        size={block ? 14 : 12}
        className={cx("relative", spin && "animate-spin")}
      />
      <span className="relative">{ui.label(progress)}</span>
    </button>
  );
}

export function WorkshopPanel({
  onNotify,
  onDownloaded,
  onOpenDownloads,
  focusId,
  onFocusHandled,
  dataSource = "laoyutang",
  translateEnabled = true,
  active = true,
}: Props) {
  const [mode, setMode] = useState<"browse" | "link">("browse");

  // 浏览
  const [sort, setSort] = useState("trend");
  const [filetype, setFiletype] = useState("0");
  const [tag, setTag] = useState("");
  const [queryInput, setQueryInput] = useState("");
  const [query, setQuery] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [items, setItems] = useState<WorkshopListItem[]>([]);
  const [hasMore, setHasMore] = useState(true);
  const [loadingList, setLoadingList] = useState(false);
  /** 列表加载失败信息：为空时正常显示；用于失败重试入口，并暂停自动补页避免死循环 */
  const [listError, setListError] = useState<string | null>(null);
  /** 紧凑布局（窄窗口 / 小屏）：隐藏左侧分类栏，改由工具栏「筛选」按钮弹出 */
  const [compactBrowse, setCompactBrowse] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [detail, setDetail] = useState<WorkshopDetailView | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [activePreview, setActivePreview] = useState<string | null>(null);
  /** 详情来自列表点击时带上浏览/订阅/收藏，用于详情页统计；从 Mod 列表跳转时为 null */
  const [detailSource, setDetailSource] = useState<WorkshopListItem | null>(null);
  /** 详情自动翻译结果：null 表示显示原文；标题与描述分开回退 */
  const [translatedTitle, setTranslatedTitle] = useState<string | null>(null);
  const [translatedDescription, setTranslatedDescription] = useState<string | null>(null);
  const [detailTranslationLoading, setDetailTranslationLoading] = useState(false);
  const [detailTranslationError, setDetailTranslationError] = useState<string | null>(null);
  /** 详情页正在播放退场动画；动画结束后才真正卸载，让返回列表有过渡 */
  const [detailClosing, setDetailClosing] = useState(false);
  /** 详情是否通过共享元素打开；保持 is-shared 防止过渡结束后补播详情层入场动画 */
  const [sharedTransitionActive, setSharedTransitionActive] = useState(false);
  /** 从列表卡片进入时，以卡片中心作为详情放大的原点，让两层有空间关联 */
  const [detailOrigin, setDetailOrigin] = useState<{ x: number; y: number } | null>(null);

  // 稍后再看：卡片角标、详情页按钮与弹窗共用同一份后端快照列表
  const [watchLater, setWatchLater] = useState<WatchLaterItem[]>([]);
  const [watchLaterLoading, setWatchLaterLoading] = useState(true);
  const [watchLaterOpen, setWatchLaterOpen] = useState(false);
  /** 正在加入/移出的工坊 ID：按 ID 禁用按钮，避免并发重复提交 */
  const [watchLaterBusyIds, setWatchLaterBusyIds] = useState<string[]>([]);
  const [watchLaterClearing, setWatchLaterClearing] = useState(false);
  const watchLaterIds = useMemo(
    () => new Set(watchLater.map((item) => item.publishedFileId)),
    [watchLater],
  );
  const rootRef = useRef<HTMLDivElement | null>(null);
  const detailHeroRef = useRef<HTMLDivElement | null>(null);
  const sharedTransitionBusyRef = useRef(false);
  const sharedTransitionRef = useRef<SharedViewTransition | null>(null);
  const lastOpenedIdRef = useRef<string | null>(null);
  const listSeqRef = useRef(0);
  const loadingRef = useRef(false);
  /** 列表滚动容器与返回时的位置记忆 */
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const listScrollTopRef = useRef(0);
  const restoreListScrollRef = useRef(false);
  /** 浏览区容器（含左侧分类栏与主区），用于按实际宽度判断是否切换紧凑布局 */
  const browseRef = useRef<HTMLDivElement | null>(null);
  /**
   * 列表分页的实时快照：滚动事件、ResizeObserver 回调都是异步的，
   * 不能依赖渲染闭包里的 hasMore / loadingList，统一从 ref 读取最新值。
   */
  const pageRef = useRef(1);
  const hasMoreRef = useRef(true);
  /** 已加载的工坊 ID：跨页去重，整页重复说明上游翻到底或忽略了页码，据此停止续载 */
  const loadedIdsRef = useRef<Set<string>>(new Set());
  const listErrorRef = useRef(false);
  const detailLayerVisible = detail !== null || detailLoading || detailClosing;
  /** 列表当前是否可见（在工坊浏览页且未打开详情）：隐藏时不自动补页 */
  const listVisibleRef = useRef(true);
  listVisibleRef.current = active && mode === "browse" && !detailLayerVisible;
  /** 详情请求与翻译请求各用一个序号，快速切换 Mod 时丢弃旧响应 */
  const detailSeqRef = useRef(0);
  const translationSeqRef = useRef(0);
  const detailCloseTimerRef = useRef<number | null>(null);

  // 链接下载
  const [input, setInput] = useState("");
  const [parsing, setParsing] = useState(false);
  const [groups, setGroups] = useState<WorkshopGroup[]>([]);

  // 任务
  // 任务：下载任务本身归公共下载管理模块，这里只保留「进行中」数量用于提示
  const [tasks, setTasks] = useState<DownloadTask[]>([]);
  /** 磁盘上已存在的工坊 Mod ID：addons 三处的 <工坊ID>.vpk 都算，含 Steam 订阅与手动放入 */
  const [diskWorkshopIds, setDiskWorkshopIds] = useState<Set<string>>(new Set());
  /** 磁盘扫描是否成功：成功时以磁盘为准，失败才退回下载任务记录 */
  const [diskScanReady, setDiskScanReady] = useState(false);
  /** 刚点下下载、任务还没通过 SSE 回来的工坊 ID：用于立即给出「正在加入队列」反馈 */
  const [queuedIds, setQueuedIds] = useState<string[]>([]);
  /**
   * 本次会话中刚下载完成的工坊 ID：只在完成瞬间保留一小段时间，
   * 用于播放一次完成闪动。进入页面时已是 completed 的文件不会出现在这里。
   */
  const [flashIds, setFlashIds] = useState<string[]>([]);
  const flashTimersRef = useRef<Record<string, number>>({});
  /** 详情页「卸载」确认弹窗：记录标题与要删除的磁盘文件名 */
  const [uninstallTarget, setUninstallTarget] = useState<{
    title: string;
    fileNames: string[];
  } | null>(null);
  /** 卸载请求进行中：确认框按钮显示处理中，避免重复提交 */
  const [uninstallBusy, setUninstallBusy] = useState(false);
  /** 列表卡片上正在拉详情准备下载的工坊 ID：按钮临时显示「准备中」 */
  const [cardBusyIds, setCardBusyIds] = useState<string[]>([]);
  const onDownloadedRef = useRef(onDownloaded);
  onDownloadedRef.current = onDownloaded;
  /** 稍后再看请求是回调驱动的：用 ref 持有 onNotify，避免父组件换回调时把 refresh 重新创建一遍 */
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;
  const onFocusHandledRef = useRef(onFocusHandled);
  onFocusHandledRef.current = onFocusHandled;
  const lastFocusRef = useRef<string | null>(null);
  const taskStatusRef = useRef<Record<string, DownloadTaskStatus>>({});

  // 组件卸载时取消退场定时器与未完成的 View Transition
  useEffect(() => {
    return () => {
      if (detailCloseTimerRef.current !== null) {
        window.clearTimeout(detailCloseTimerRef.current);
      }
      sharedTransitionRef.current?.skipTransition();
      sharedTransitionRef.current = null;
    };
  }, []);

  /** 扫描 addons 目录，收集以工坊 ID 命名的 vpk；扫描失败时退回任务记录判定 */
  const refreshDiskWorkshopIds = useCallback(async () => {
    try {
      const mods = await listMods("filename", true);
      const ids = new Set<string>();
      for (const mod of mods) {
        const match = /^(\d{5,20})\.vpk$/i.exec(mod.fileName);
        if (match) ids.add(match[1]);
      }
      setDiskWorkshopIds(ids);
      setDiskScanReady(true);
    } catch {
      setDiskScanReady(false);
    }
  }, []);

  /**
   * 读取稍后再看快照。
   *
   * @param silent 静默刷新：切回页面或打开弹窗时用，不显示骨架也不弹错误提示
   */
  const refreshWatchLater = useCallback(async (silent = false) => {
    if (!silent) setWatchLaterLoading(true);
    try {
      const result = await listWatchLater();
      setWatchLater(result.items);
    } catch (e) {
      // 旧版后端没有该接口时不该打断工坊浏览，只在首次加载时提示
      console.error("读取稍后再看失败:", e);
      if (!silent) {
        onNotifyRef.current("读取稍后再看失败：" + (e instanceof Error ? e.message : String(e)));
      }
    } finally {
      if (!silent) setWatchLaterLoading(false);
    }
  }, []);

  // 首次挂载与切回工坊页时同步一次：页面常驻缓存，不能只靠挂载
  useEffect(() => {
    void refreshWatchLater();
  }, [refreshWatchLater]);
  useActiveRefresh(active, () => void refreshWatchLater(true));

  /** 工坊列表项 → 稍后再看快照 */
  function toWatchLaterDraft(item: WorkshopListItem): WatchLaterDraft {
    return {
      publishedFileId: item.publishedFileId,
      title: item.title,
      previewUrl: item.previewUrl,
      creator: item.creator,
      fileType: item.fileType,
      views: item.views,
      subscriptions: item.subscriptions,
      favorited: item.favorited,
    };
  }

  /** 稍后再看快照 → 工坊列表项：打开详情时用于补浏览/订阅/收藏统计 */
  function toWorkshopListItem(item: WatchLaterItem): WorkshopListItem {
    return {
      publishedFileId: item.publishedFileId,
      title: item.title,
      previewUrl: item.previewUrl,
      creator: item.creator,
      fileType: item.fileType,
      views: item.views,
      subscriptions: item.subscriptions,
      favorited: item.favorited,
      tags: [],
    };
  }

  /** 去掉服务端维护的 addedAt，作为新增请求体复用 */
  function toWatchLaterDraftFromItem(item: WatchLaterItem): WatchLaterDraft {
    const { addedAt: _addedAt, ...rest } = item;
    return rest;
  }

  /**
   * 加入 / 移出稍后再看：卡片角标、详情按钮与弹窗共用。
   *
   * <p>先等接口成功再改本地列表，失败时列表保持原状，不会出现「界面加了但库里没有」的假状态；
   * 按 ID 记录进行中，避免同一物品被连点两次。
   */
  async function toggleWatchLater(draft: WatchLaterDraft) {
    const id = draft.publishedFileId;
    if (!id || watchLaterBusyIds.includes(id)) return;
    setWatchLaterBusyIds((prev) => [...prev, id]);
    try {
      if (watchLaterIds.has(id)) {
        await removeWatchLater(id);
        setWatchLater((prev) => prev.filter((item) => item.publishedFileId !== id));
        onNotifyRef.current("已移出稍后再看");
      } else {
        const saved = await addWatchLater(draft);
        setWatchLater((prev) => [
          saved,
          ...prev.filter((item) => item.publishedFileId !== saved.publishedFileId),
        ]);
        onNotifyRef.current("已加入稍后再看，可在工坊工具栏查看");
      }
    } catch (e) {
      onNotifyRef.current("稍后再看操作失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setWatchLaterBusyIds((prev) => prev.filter((item) => item !== id));
    }
  }

  /** 清空稍后再看：只清记录，不动已下载的 VPK */
  async function clearAllWatchLater() {
    if (watchLaterClearing) return;
    setWatchLaterClearing(true);
    try {
      const removed = await clearWatchLater();
      setWatchLater([]);
      onNotifyRef.current(removed > 0 ? `已清空 ${removed} 个稍后再看` : "稍后再看已经是空的");
    } catch (e) {
      onNotifyRef.current("清空稍后再看失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setWatchLaterClearing(false);
    }
  }

  const applyTask = useCallback(
    (task: DownloadTask) => {
      const previous = taskStatusRef.current[task.id];
      taskStatusRef.current[task.id] = task.status;
      setTasks((list) => upsertTask(list, task));
      if (previous !== "completed" && task.status === "completed") {
        onDownloadedRef.current?.();
        // 落盘完成后重新扫描，让「已下载」立刻以磁盘为准
        void refreshDiskWorkshopIds();
        // 完成闪动只闪一次：800ms 后清除，避免下次进入详情页重播
        const id = task.sourceId;
        if (id) {
          setFlashIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
          window.clearTimeout(flashTimersRef.current[id]);
          flashTimersRef.current[id] = window.setTimeout(() => {
            setFlashIds((prev) => prev.filter((item) => item !== id));
            delete flashTimersRef.current[id];
          }, 800);
        }
      }
    },
    [refreshDiskWorkshopIds],
  );

  // 进入工坊页时扫描一次：页面每次切换都会重新挂载，能反映外部新增/删除的文件
  useEffect(() => {
    void refreshDiskWorkshopIds();
  }, [refreshDiskWorkshopIds]);

  // 页面是常驻缓存的：从其他页面切回时补一次磁盘扫描，刷新「已下载」标记
  useActiveRefresh(active, () => void refreshDiskWorkshopIds());

  // 卸载时清掉完成闪动的定时器，避免对已卸载组件 setState
  useEffect(
    () => () => {
      for (const timer of Object.values(flashTimersRef.current)) window.clearTimeout(timer);
      flashTimersRef.current = {};
    },
    [],
  );

  useEffect(() => {
    let disposed = false;
    getDownloadTasks()
      .then((list) => {
        if (disposed) return;
        for (const task of list) taskStatusRef.current[task.id] = task.status;
        setTasks(list);
      })
      .catch(() => {
        /* 后端未启动时静默，解析时会给出提示 */
      });

    const source = new EventSource(DOWNLOAD_STREAM_URL);
    source.addEventListener("task", (event) => {
      try {
        applyTask(JSON.parse((event as MessageEvent).data) as DownloadTask);
      } catch {
        /* 忽略无法解析的事件 */
      }
    });
    return () => {
      disposed = true;
      source.close();
    };
  }, [applyTask]);

  const loadList = useCallback(
    async (targetPage: number, reset: boolean) => {
      if (loadingRef.current && !reset) return;
      const seq = ++listSeqRef.current;
      loadingRef.current = true;
      setLoadingList(true);
      setListError(null);
      listErrorRef.current = false;
      if (reset) {
        loadedIdsRef.current = new Set();
        pageRef.current = 1;
        hasMoreRef.current = true;
        setHasMore(true);
        // 切换排序 / 标签 / 关键词后回到列表顶部，避免停留在旧滚动位置误触发续载
        listScrollTopRef.current = 0;
        if (listScrollRef.current) listScrollRef.current.scrollTop = 0;
      }
      try {
        const result = await listWorkshop({
          page: targetPage,
          q: query,
          sort,
          filetype,
          tags: tag ? [tag] : [],
        });
        if (seq !== listSeqRef.current) return;
        // 跨页去重：上游数据刷新后分页边界可能重复返回同一条，重复项不再追加
        const seen = loadedIdsRef.current;
        const freshItems = reset
          ? result.items
          : result.items.filter((item) => !seen.has(item.publishedFileId));
        for (const item of freshItems) seen.add(item.publishedFileId);
        // 整页都是重复项说明已经翻到底（或上游忽略了页码），停止继续请求，避免死循环
        const nextHasMore = result.items.length > 0 && (reset || freshItems.length > 0);
        setItems((prev) => (reset ? freshItems : [...prev, ...freshItems]));
        setHasMore(nextHasMore);
        pageRef.current = targetPage;
        hasMoreRef.current = nextHasMore;
      } catch (e) {
        if (seq === listSeqRef.current) {
          const message = e instanceof Error ? e.message : String(e);
          if (reset) setItems([]);
          listErrorRef.current = true;
          setListError(message);
          onNotify("工坊列表加载失败：" + message);
        }
      } finally {
        if (seq === listSeqRef.current) {
          loadingRef.current = false;
          setLoadingList(false);
        }
      }
    },
    [filetype, onNotify, query, sort, tag],
  );

  /**
   * 离底部不足阈值（或内容还没撑满容器）时继续加载下一页。
   *
   * <p>之前只在 onScroll 里触发：全屏 / 最大化后首屏 50 条在大屏上最多占 4 行，
   * 容器没有出现滚动条，scroll 事件永远不会发生，后续页就停在第一页。
   * 现在滚动、每页渲染完成、容器尺寸变化都会调用这里，直到铺满可滚动区域。
   */
  const loadNextIfNearBottom = useCallback(() => {
    if (!listVisibleRef.current) return;
    const el = listScrollRef.current;
    if (!el || el.clientHeight <= 0) return;
    if (loadingRef.current || !hasMoreRef.current || listErrorRef.current) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight > LOAD_MORE_DISTANCE) return;
    void loadList(pageRef.current + 1, false);
  }, [loadList]);

  // ZHR 接口没有物品/合集筛选参数，切换过去时回到“全部”，避免 UI 状态与实际结果不一致
  useEffect(() => {
    if (dataSource === "zhrradiant" && filetype !== "0") {
      setFiletype("0");
    }
  }, [dataSource, filetype]);

  useEffect(() => {
    void loadList(1, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sort, filetype, tag, query, reloadKey]);

  function handleGridScroll(event: React.UIEvent<HTMLDivElement>) {
    listScrollTopRef.current = event.currentTarget.scrollTop;
    loadNextIfNearBottom();
  }

  // 首屏 / 每页渲染完成 / 返回列表 / 切回工坊页后检查一次：内容不够撑满容器就自动续载
  useEffect(() => {
    if (!listVisibleRef.current) return;
    loadNextIfNearBottom();
  }, [active, mode, detailLayerVisible, items.length, loadingList, hasMore, listError, loadNextIfNearBottom]);

  // 监听滚动容器与网格的尺寸变化：全屏 / 最大化 / 拖动窗口 / 切换显示器或导航布局后重新铺满
  useEffect(() => {
    if (mode !== "browse") return;
    const el = listScrollRef.current;
    if (!el) return;
    const grid = el.firstElementChild;
    // 放到下一帧测量：等网格按新宽度完成重排后再判断是否需要补页
    const scheduleCheck = () => {
      window.requestAnimationFrame(() => loadNextIfNearBottom());
    };
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", scheduleCheck);
      return () => window.removeEventListener("resize", scheduleCheck);
    }
    const observer = new ResizeObserver(scheduleCheck);
    observer.observe(el);
    if (grid) observer.observe(grid);
    return () => observer.disconnect();
  }, [mode, loadNextIfNearBottom]);

  // 浏览区宽度监听：窄窗口自动切紧凑布局，把分类侧栏收到「筛选」按钮后面
  useEffect(() => {
    if (mode !== "browse") return;
    const el = browseRef.current;
    if (!el) return;
    const measure = () => {
      const width = el.clientWidth;
      const compact = width > 0 && width < COMPACT_BROWSE_BREAKPOINT;
      setCompactBrowse(compact);
      // 拉宽窗口退出紧凑布局时顺手收起浮层，避免下次缩窄时残留展开状态
      if (!compact) setFiltersOpen(false);
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [mode]);

  // 紧凑布局下按 Esc 收起筛选浮层
  useEffect(() => {
    if (!compactBrowse || !filtersOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFiltersOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [compactBrowse, filtersOpen]);

  /** 打开详情前记下列表位置；返回时列表容器会重新挂载 */
  function rememberListScroll() {
    const el = listScrollRef.current;
    if (el) {
      listScrollTopRef.current = el.scrollTop;
    }
    restoreListScrollRef.current = true;
  }

  // 列表现在保持挂载，这里仍作为兜底：如果列表容器被重建，返回后在同一帧恢复 scrollTop
  useLayoutEffect(() => {
    if (detail || detailLoading || detailClosing || !restoreListScrollRef.current) return;
    restoreListScrollRef.current = false;
    const el = listScrollRef.current;
    if (el) {
      el.scrollTop = listScrollTopRef.current;
    }
  }, [detail, detailLoading, detailClosing]);

  function resetBrowse() {
    setQueryInput("");
    setQuery("");
    setTag("");
    setSort("trend");
    setFiletype("0");
    setFiltersOpen(false);
    setReloadKey((key) => key + 1);
  }

  /** 退场动画结束后再清空详情，避免返回列表时整块内容瞬间消失 */
  function resetDetailState() {
    setDetail(null);
    setDetailLoading(false);
    setDetailClosing(false);
    setSharedTransitionActive(false);
    setActivePreview(null);
    setDetailSource(null);
    setTranslatedTitle(null);
    setTranslatedDescription(null);
    setDetailTranslationLoading(false);
    setDetailTranslationError(null);
    lastOpenedIdRef.current = null;
    restoreListScrollRef.current = true;
  }

  /** 清理可能还在运行的退场定时器，打开新详情前调用 */
  function cancelDetailCloseTimer() {
    if (detailCloseTimerRef.current !== null) {
      window.clearTimeout(detailCloseTimerRef.current);
      detailCloseTimerRef.current = null;
    }
  }

  function closeDetail() {
    // 已经在退场中或共享元素过渡执行中时忽略重复点击
    if (detailCloseTimerRef.current !== null || sharedTransitionBusyRef.current) return;

    const id = detail?.rootId ?? detailSource?.publishedFileId ?? lastOpenedIdRef.current;
    const hero = detailHeroRef.current;
    const root = rootRef.current;
    const card =
      id && root
        ? Array.from(root.querySelectorAll<HTMLElement>("[data-workshop-id]")).find(
            (element) => element.dataset.workshopId === id,
          ) ?? null
        : null;
    const cover = card?.querySelector<HTMLElement>("[data-workshop-cover]") ?? null;
    const doc = document as DocumentWithViewTransition;
    const startViewTransition = doc.startViewTransition;

    // 有起点卡片和详情头图时，用原生 View Transition 让封面连续缩回卡片
    if (hero && cover && startViewTransition && !prefersReducedMotion()) {
      detailSeqRef.current += 1;
      translationSeqRef.current += 1;
      sharedTransitionBusyRef.current = true;
      setSharedTransitionActive(true);
      hero.style.setProperty("view-transition-name", SHARED_COVER_TRANSITION);

      const transition = startViewTransition.call(doc, () => {
        hero.style.removeProperty("view-transition-name");
        cover.style.setProperty("view-transition-name", SHARED_COVER_TRANSITION);
        flushSync(() => {
          resetDetailState();
        });
      });
      sharedTransitionRef.current = transition;
      transition.finished
        .finally(() => {
          cover.style.removeProperty("view-transition-name");
          hero.style.removeProperty("view-transition-name");
          sharedTransitionRef.current = null;
          sharedTransitionBusyRef.current = false;
        })
        .catch(() => {});
      return;
    }

    detailSeqRef.current += 1;
    translationSeqRef.current += 1;
    setSharedTransitionActive(false);
    setDetailClosing(true);
    const exitDelay = prefersReducedMotion() ? 0 : DETAIL_CLOSE_ANIMATION_MS;
    detailCloseTimerRef.current = window.setTimeout(() => {
      detailCloseTimerRef.current = null;
      resetDetailState();
    }, exitDelay);
  }

  /** 详情字段翻译：网络异常也转为 null，让另一个字段的译文仍能显示 */
  async function translateDetailField(text: string): Promise<WorkshopTranslateResult | null> {
    if (!text.trim()) return null;
    try {
      return await translateWorkshopText(text);
    } catch (e) {
      return {
        text,
        translated: false,
        provider: "",
        sourceLang: "",
        targetLang: "",
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }

  /**
   * 详情自动翻译：标题与描述并行请求，任一失败只回退该字段。
   *
   * @param data       详情数据
   * @param requestSeq 发起翻译时的详情请求序号，用于快速切换 Mod 时丢弃旧译文
   */
  async function translateDetail(data: WorkshopDetailView, requestSeq: number) {
    const titleText = (data.main.title || "").trim();
    const descriptionText = cleanDescription(data.main.description);
    if (!titleText && !descriptionText) return;

    const seq = ++translationSeqRef.current;
    setDetailTranslationLoading(true);
    setDetailTranslationError(null);
    try {
      const [titleResult, descriptionResult] = await Promise.all([
        translateDetailField(titleText),
        translateDetailField(descriptionText),
      ]);
      // 用户已经切到另一个 Mod 时，旧译文不能覆盖新详情
      if (seq !== translationSeqRef.current || requestSeq !== detailSeqRef.current) return;

      if (titleResult?.translated) {
        setTranslatedTitle(titleResult.text);
      }
      if (descriptionResult?.translated) {
        setTranslatedDescription(descriptionResult.text);
      }
      const error = titleResult?.error || descriptionResult?.error || null;
      setDetailTranslationError(error);
    } finally {
      if (seq === translationSeqRef.current && requestSeq === detailSeqRef.current) {
        setDetailTranslationLoading(false);
      }
    }
  }

  /**
   * 同步准备详情页骨架：先把列表项封面放进详情头图，再等接口返回正文。
   * 共享元素过渡必须在新旧两个视图里都能立刻找到封面，所以这一步不能等请求。
   *
   * @returns 本次详情请求序号
   */
  function prepareDetailOpen(
    id: string,
    from?: WorkshopListItem,
    origin?: { x: number; y: number } | null,
  ): number {
    cancelDetailCloseTimer();
    setDetailClosing(false);
    setDetailOrigin(origin ?? null);
    rememberListScroll();
    lastOpenedIdRef.current = id;
    const requestSeq = ++detailSeqRef.current;
    translationSeqRef.current += 1;
    setDetail(null);
    setActivePreview(null);
    setDetailSource(from ?? null);
    setTranslatedTitle(null);
    setTranslatedDescription(null);
    setDetailTranslationLoading(false);
    setDetailTranslationError(null);
    setDetailLoading(true);
    return requestSeq;
  }

  /** 拉取详情正文；详情头图在请求期间已经使用列表封面占位 */
  async function loadDetail(id: string, requestSeq: number) {
    try {
      const data = await getWorkshopDetail(id);
      if (requestSeq !== detailSeqRef.current) return;
      setDetail(data);
      // 详情头图优先用主预览：个别物品的图集首图只是 320×240 的缩略动图，主预览才是高清封面
      setActivePreview(data.main.previewUrl || data.previews[0] || null);
      if (translateEnabled) {
        // 不阻塞详情首屏：原文先显示，译文返回后替换
        void translateDetail(data, requestSeq);
      }
    } catch (e) {
      if (requestSeq !== detailSeqRef.current) return;
      setDetailSource(null);
      onNotify("详情加载失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      if (requestSeq === detailSeqRef.current) {
        setDetailLoading(false);
      }
    }
  }

  /**
   * 按工坊 ID 打开详情：列表点击与 Mod 列表「跳转工坊」共用。
   *
   * @param id    工坊 ID
   * @param from  列表点击时传入的列表项，用于补充浏览/订阅/收藏统计
   * @param origin 点击卡片中心相对面板的坐标；无坐标时按中心缩放
   */
  async function openDetailById(
    id: string,
    from?: WorkshopListItem,
    origin?: { x: number; y: number } | null,
  ) {
    // 上一次详情还在退场时，直接取消退场并复用同一层，避免重新挂载造成闪烁
    const requestSeq = prepareDetailOpen(id, from, origin);
    await loadDetail(id, requestSeq);
  }

  /** 原生共享元素打开：卡片封面 → 详情头图，详情层其余内容只做淡入 */
  function openDetailWithSharedCover(
    item: WorkshopListItem,
    cover: HTMLElement,
    origin: { x: number; y: number } | null,
  ) {
    if (sharedTransitionBusyRef.current) return;
    const doc = document as DocumentWithViewTransition;
    const startViewTransition = doc.startViewTransition;
    if (!startViewTransition) {
      void openDetailById(item.publishedFileId, item, origin);
      return;
    }

    cancelDetailCloseTimer();
    sharedTransitionBusyRef.current = true;
    setSharedTransitionActive(true);
    cover.style.setProperty("view-transition-name", SHARED_COVER_TRANSITION);

    let requestSeq = 0;
    const transition = startViewTransition.call(doc, () => {
      cover.style.removeProperty("view-transition-name");
      flushSync(() => {
        requestSeq = prepareDetailOpen(item.publishedFileId, item, origin);
      });
      detailHeroRef.current?.style.setProperty(
        "view-transition-name",
        SHARED_COVER_TRANSITION,
      );
    });
    sharedTransitionRef.current = transition;

    // updateCallback 执行完之后再发请求，避免详情请求等待快照生成
    transition.updateCallbackDone
      .then(() => {
        if (requestSeq > 0 && requestSeq === detailSeqRef.current) {
          void loadDetail(item.publishedFileId, requestSeq);
        }
      })
      .catch(() => {
        if (requestSeq > 0 && requestSeq === detailSeqRef.current) {
          void loadDetail(item.publishedFileId, requestSeq);
        } else if (requestSeq === 0) {
          setSharedTransitionActive(false);
          sharedTransitionBusyRef.current = false;
          void openDetailById(item.publishedFileId, item, origin);
        }
      });

    transition.finished
      .finally(() => {
        detailHeroRef.current?.style.removeProperty("view-transition-name");
        cover.style.removeProperty("view-transition-name");
        sharedTransitionRef.current = null;
        sharedTransitionBusyRef.current = false;
        // 这里不关闭 is-shared：详情层和正文已经入场，再触发 CSS 动画会补播一次
      })
      .catch(() => {});
  }

  function openDetail(item: WorkshopListItem, event?: React.MouseEvent<HTMLElement>) {
    let origin: { x: number; y: number } | null = null;
    const root = rootRef.current;
    if (event && root) {
      const cardRect = event.currentTarget.getBoundingClientRect();
      const panel = root.getBoundingClientRect();
      origin = {
        x: cardRect.left + cardRect.width / 2 - panel.left,
        y: cardRect.top + cardRect.height / 3 - panel.top,
      };
    }

    const cover = event?.currentTarget.querySelector<HTMLElement>("[data-workshop-cover]") ?? null;
    if (cover && !prefersReducedMotion() && supportsSharedViewTransition()) {
      openDetailWithSharedCover(item, cover, origin);
      return;
    }
    void openDetailById(item.publishedFileId, item, origin);
  }

  // 从 Mod 列表跳转进来时自动打开对应详情；触发后通知外部清空 focusId
  useEffect(() => {
    if (!focusId) {
      lastFocusRef.current = null;
      return;
    }
    // StrictMode 下 effect 会执行两次，同一 ID 只请求一次
    if (lastFocusRef.current === focusId) return;
    lastFocusRef.current = focusId;
    void openDetailById(focusId);
    onFocusHandledRef.current?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId]);

  /**
   * 按 sourceId（工坊物品 ID）汇总任务状态：同一物品可能有多次下载，取最「活跃」的一条。
   *
   * <p>completed 必须高于 failed：重试成功之后，残留的失败记录不能把按钮压回「重试下载」。
   */
  const taskBySource = useMemo(() => {
    const map: Record<string, DownloadTask> = {};
    const weight: Record<DownloadTaskStatus, number> = {
      downloading: 5,
      pending: 4,
      completed: 3,
      failed: 2,
      cancelled: 1,
    };
    for (const task of tasks) {
      if (!task.sourceId) continue;
      const current = map[task.sourceId];
      if (!current || weight[task.status] >= weight[current.status]) {
        map[task.sourceId] = task;
      }
    }
    return map;
  }, [tasks]);

  /**
   * 发起下载。
   *
   * @param items   要下载的条目
   * @param origin  触发按钮的位置，用于播放「飞入下载管理」动效；缺省时取屏幕中上方
   */
  async function startDownload(items: WorkshopItem[], origin?: DOMRect) {
    // 已下载的文件不再重复提交，避免同一工坊 ID 出现多份任务
    const downloadable = items.filter(
      (item) =>
        item.downloadable &&
        item.fileUrl &&
        downloadStateOf(item.publishedFileId).state !== "completed",
    );
    if (downloadable.length === 0) {
      onNotify(items.length > 0 ? "所选文件均已下载，无需重复下载" : "没有可下载的文件");
      return;
    }
    // 先抛小球：不等后端返回，点击即有反馈
    flyToDownloads(origin ?? fallbackOrigin(), downloadable.length);
    // 立即把按钮切到「加入中」，不等后端返回，避免点击后无反馈
    const pendingIds = downloadable.map((item) => item.publishedFileId).filter(Boolean);
    setQueuedIds((prev) => Array.from(new Set([...prev, ...pendingIds])));
    try {
      await downloadWorkshopItems(downloadable);
      onNotify(
        downloadable.length > 1 ? `已加入 ${downloadable.length} 个下载任务` : "已加入下载队列",
      );
    } catch (e) {
      // 失败时撤销排队态，让按钮恢复可点击
      setQueuedIds((prev) => prev.filter((id) => !pendingIds.includes(id)));
      onNotify("添加下载任务失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** 排队态清理：任务已通过 SSE 出现，或有终态结果时，移除「刚点下」的临时标记 */
  useEffect(() => {
    if (queuedIds.length === 0) return;
    setQueuedIds((prev) =>
      prev.filter((id) => {
        const task = taskBySource[id];
        return !task || task.status === "pending" || task.status === "downloading";
      }),
    );
  }, [queuedIds, taskBySource]);

  /**
   * 列表卡片上的快捷下载：列表项只有展示字段，没有真实下载直链，
   * 所以先按 ID 取一次详情拿到 fileUrl，再复用详情页同一套下单流程。
   * 合集会拿到展开后的全部子项，与详情页主按钮的行为一致。
   */
  async function downloadFromCard(item: WorkshopListItem, origin: DOMRect) {
    if (cardBusyIds.includes(item.publishedFileId)) return;
    setCardBusyIds((prev) => [...prev, item.publishedFileId]);
    try {
      const view = await getWorkshopDetail(item.publishedFileId);
      await startDownload(view.items, origin);
    } catch (e) {
      onNotify("读取工坊详情失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setCardBusyIds((prev) => prev.filter((id) => id !== item.publishedFileId));
    }
  }

  /**
   * 按钮上的下载状态，按优先级判断：
   * 下载中 > 排队中 > 磁盘已存在/任务已完成 > 失败。
   *
   * <p>「已下载」以 addons 下是否存在 &lt;工坊ID&gt;.vpk 为准：
   * Steam 订阅、手动放入、以及删掉文件后重新下载都能正确反映；
   * 只有磁盘扫描不可用时才退回下载任务记录里的 completed 状态。
   *
   * @param id 工坊物品 ID
   * @returns 用于渲染的动画状态与进度
   */
  function downloadStateOf(id: string): {
    state: "idle" | "queued" | "pending" | "downloading" | "completed" | "failed";
    progress: number;
  } {
    const task = taskBySource[id];
    if (task) {
      if (task.status === "downloading") return { state: "downloading", progress: task.progress };
      if (task.status === "pending") return { state: "pending", progress: 0 };
    }
    if (queuedIds.includes(id)) return { state: "queued", progress: 0 };
    // 扫描成功时以磁盘为准：文件在就是已下载，文件被删或改名后回到「下载」
    if (diskScanReady) {
      if (diskWorkshopIds.has(id)) return { state: "completed", progress: 100 };
      if (task?.status === "failed") return { state: "failed", progress: 0 };
      return { state: "idle", progress: 0 };
    }
    // 扫描不可用（未配置 addons / 后端未就绪）：退回任务记录
    if (task?.status === "completed" && !task.fileDeleted) return { state: "completed", progress: 100 };
    if (task?.status === "failed") return { state: "failed", progress: 0 };
    return { state: "idle", progress: 0 };
  }

  async function handleParse() {
    const value = input.trim();
    if (!value) {
      onNotify("请先粘贴创意工坊链接或 ID");
      return;
    }
    setParsing(true);
    try {
      const result = await parseWorkshop(value);
      setGroups(result.groups);
      const total = result.groups.reduce((sum, group) => sum + group.downloadableCount, 0);
      onNotify(
        total > 0
          ? `解析完成：${result.groups.length} 组，${total} 个可下载文件`
          : "解析完成，但没有可下载的文件",
      );
    } catch (e) {
      setGroups([]);
      onNotify("解析失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setParsing(false);
    }
  }

  function renderGroup(group: WorkshopGroup) {
    const collection = group.main.fileType === 2;
    const list = group.items.filter((_, index) => !(collection && index === 0));
    return (
      <div key={group.rootId} className="glass-soft overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-line px-3.5 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[12.5px] font-semibold text-ink">
              {group.main.title || `工坊 #${group.rootId}`}
            </span>
            <span className="shrink-0 font-mono text-[10.5px] text-faint">#{group.rootId}</span>
            {collection && <span className="chip chip-accent shrink-0">合集</span>}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="text-[11px] text-faint">{group.downloadableCount} 个可下载</span>
            {group.downloadableCount > 0 && (() => {
              // 整组的进度：按可下载子项的平均进度展示，全部未开始时显示排队态
              const states = group.items
                .filter((item) => item.downloadable && item.fileUrl)
                .map((item) => downloadStateOf(item.publishedFileId));
              const active = states.filter(
                (s) => s.state === "downloading" || s.state === "pending" || s.state === "queued",
              );
              const done = states.filter((s) => s.state === "completed").length;
              const groupState: DownloadUiState =
                active.length === 0
                  ? states.length > 0 && done === states.length
                    ? "completed"
                    : "idle"
                  : active.some((s) => s.state === "downloading")
                    ? "downloading"
                    : active.some((s) => s.state === "pending")
                      ? "pending"
                      : "queued";
              const avg =
                active.length === 0
                  ? 0
                  : Math.round(active.reduce((sum, s) => sum + s.progress, 0) / active.length);
              return (
                <GlassButton
                  variant="primary"
                  size="sm"
                  disabled={groupState !== "idle"}
                  onClick={(e) => startDownload(group.items, e.currentTarget.getBoundingClientRect())}
                >
                  <Icon
                    name={
                      groupState === "idle"
                        ? "download"
                        : groupState === "completed"
                          ? "check"
                          : "refresh"
                    }
                    size={13}
                    className={groupState === "downloading" || groupState === "queued" ? "animate-spin" : undefined}
                  />
                  {groupState === "idle"
                    ? "全部下载"
                    : groupState === "completed"
                      ? "已下载"
                      : groupState === "downloading"
                        ? `下载中 ${avg}%`
                        : groupState === "pending"
                          ? "排队中"
                          : "正在加入…"}
                </GlassButton>
              );
            })()}
          </div>
        </div>
        <div className="divide-y divide-[var(--border)]">
          {list.length === 0 && <p className="px-3.5 py-4 text-[11.5px] text-faint">该合集内暂无可显示的文件</p>}
          {list.map((item) => (
            <div className="flex items-center gap-3 px-3.5 py-2" key={item.publishedFileId || item.title}>
              <div className="h-9 w-16 shrink-0 overflow-hidden rounded-[6px] border border-line bg-[var(--inset)]">
                {item.previewUrl ? (
                  <img className="h-full w-full object-cover" src={workshopImageUrl(item.previewUrl)} alt="" loading="lazy" />
                ) : (
                  <span className="grid h-full place-items-center text-[9px] text-faint">无预览</span>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[11.5px] font-medium text-ink" title={item.title}>
                  {item.title || `#${item.publishedFileId}`}
                </p>
                <p className="truncate font-mono text-[10.5px] text-faint" title={item.filename}>
                  {item.filename || "无文件名"} · {item.downloadable ? formatBytes(item.fileSize) : "不可下载"}
                </p>
              </div>
              {item.downloadable ? (() => {
                const s = downloadStateOf(item.publishedFileId);
                return (
                  <DownloadAction
                    state={s.state}
                    progress={s.progress}
                    flash={flashIds.includes(item.publishedFileId)}
                    disabled={s.state !== "idle" && s.state !== "failed"}
                    onClick={(origin) => startDownload([item], origin)}
                  />
                );
              })() : (
                <span className="shrink-0 text-[10.5px] text-faint">不可下载</span>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  }

  const activeCount = tasks.filter(
    (task) => task.status === "pending" || task.status === "downloading",
  ).length;
  const detailPreview = detail
    ? activePreview || detail.main.previewUrl || detail.previews[0] || detailSource?.previewUrl || ""
    : detailSource?.previewUrl || "";

  /** 清洗工坊描述：去掉 HTML / BBCode 标签与多余空白，保留可读纯文本 */
  function cleanDescription(raw: string): string {
    if (!raw) return "";
    return raw
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|h[1-6]|li)>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/\[\/?(h[1-6]|b|i|u|hr|url|list|quote|img|video|previewyoutube|table|tr|td|th|color|size|center|spoiler)[^\]]*\]/gi, "")
      .replace(/\[\*\]/gi, "· ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  /**
   * 卸载已下载的工坊 Mod：逐个移入回收站，再刷新磁盘扫描与 Mod 库。
   *
   * <p>删除走与 Mod 库一致的 deleteMod 接口（移入回收站而非彻底删除），
   * 完成后重新扫描 addons，让详情页按钮立刻退回「下载」。
   */
  async function confirmUninstall() {
    if (!uninstallTarget) return;
    setUninstallBusy(true);
    const { title, fileNames } = uninstallTarget;
    const errors: string[] = [];
    let removed = 0;
    for (const fileName of fileNames) {
      try {
        await deleteMod(fileName);
        removed += 1;
      } catch (e) {
        console.error("卸载失败:", fileName, e);
        errors.push(fileName);
      }
    }
    setUninstallBusy(false);
    if (removed > 0 && errors.length === 0) {
      onNotify(`已卸载「${title}」，${removed} 个文件移入回收站`);
      setUninstallTarget(null);
      await refreshDiskWorkshopIds();
      onDownloadedRef.current?.();
    } else if (removed > 0) {
      onNotify(`已卸载 ${removed} 个文件，${errors.length} 个失败：${errors.join("、")}`);
      setUninstallTarget(null);
      await refreshDiskWorkshopIds();
      onDownloadedRef.current?.();
    } else {
      onNotify(`卸载失败：${errors.join("、")}`);
    }
  }

  /**
   * 详情页：替代原弹窗，参考原项目「列表 → 详情 → 返回列表」的跳转方式。
   * 页面仍是本项目的毛玻璃风格，数据与配色全部走主题 token。
   */
  function renderDetailPage() {
    const detailId = detail?.rootId ?? detailSource?.publishedFileId;
    const originalTitle =
      detail?.main.title || detailSource?.title || (detailId ? `工坊 #${detailId}` : "工坊详情");
    const title = translatedTitle || originalTitle;
    const descriptionText = translatedDescription ?? (detail ? cleanDescription(detail.main.description) : "");
    const stats: { label: string; value: string }[] = [
      { label: "点击", value: detailSource ? formatNumber(detailSource.views) : "—" },
      { label: "订阅", value: detailSource ? formatNumber(detailSource.subscriptions) : "—" },
      { label: "收藏", value: detailSource ? formatNumber(detailSource.favorited) : "—" },
      { label: "大小", value: detail ? formatBytes(detail.main.fileSize) : "—" },
      { label: "工坊 ID", value: detailId ?? "—" },
    ];
    const childItems = detail
      ? detail.items.filter((_, index) => !(detail.main.fileType === 2 && index === 0))
      : [];

    return (
      <Panel className="h-full">
        <PanelHeader
          title={title}
          meta={detailId ? <span>#{detailId}</span> : undefined}
          actions={
            <>
              {detailId && (() => {
                const inWatchLater = watchLaterIds.has(detailId);
                const saving = watchLaterBusyIds.includes(detailId);
                // 从列表进来时用列表快照（带浏览/订阅/收藏）；Mod 列表跳转进来时只有详情，就用详情字段
                const draft: WatchLaterDraft = detailSource
                  ? toWatchLaterDraft(detailSource)
                  : {
                      publishedFileId: detailId,
                      title: originalTitle,
                      previewUrl: detailPreview,
                      creator: detail?.main.creator ?? "",
                      fileType: detail?.main.fileType ?? 0,
                      views: 0,
                      subscriptions: 0,
                      favorited: 0,
                    };
                return (
                  <GlassButton
                    size="sm"
                    disabled={saving || (!detail && !detailSource)}
                    className={inWatchLater ? "btn-on" : undefined}
                    title={inWatchLater ? "点击移出稍后再看" : "记下来，稍后回到工坊继续"}
                    onClick={() => void toggleWatchLater(draft)}
                  >
                    <Icon
                      name={saving ? "refresh" : inWatchLater ? "check" : "clock"}
                      size={13}
                      className={saving ? "animate-spin" : undefined}
                    />
                    {inWatchLater ? "已在稍后再看" : "稍后再看"}
                  </GlassButton>
                );
              })()}
              {detailId && (
                <a
                  className="btn btn-glass btn-sm"
                  href={`https://steamcommunity.com/sharedfiles/filedetails/?id=${detailId}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Icon name="external" size={13} />
                  在浏览器打开
                </a>
              )}
              <GlassButton size="sm" onClick={closeDetail}>
                <Icon name="chevron" size={13} className="rotate-180" />
                返回列表
              </GlassButton>
            </>
          }
        />

        <div
          key={detailId ?? "loading"}
          className="workshop-detail-body min-h-0 flex-1 space-y-3 overflow-y-auto p-3"
        >
          <div className="workshop-detail-main">
            {/* 左：主图 + 缩略图。加载期间先用列表封面占位，共享元素才有落点 */}
            <div className="workshop-detail-media">
              <div
                ref={detailHeroRef}
                className="workshop-detail-hero overflow-hidden rounded-[var(--radius)] border border-line bg-[var(--inset)]"
              >
                {detailPreview ? (
                  <img
                    className="aspect-[16/10] w-full object-cover"
                    src={workshopImageUrl(detailPreview)}
                    alt={detail?.main.title || detailSource?.title || ""}
                  />
                ) : (
                  <div className="grid aspect-[16/10] w-full place-items-center text-[11.5px] text-faint">
                    无预览图
                  </div>
                )}
              </div>
              {detail && detail.previews.length > 1 && (
                <div className="mt-2 flex gap-1.5 overflow-x-auto pb-1">
                  {detail.previews.map((url) => (
                    <button
                      key={url}
                      className={cx(
                        "h-12 w-20 shrink-0 overflow-hidden rounded-[6px] border transition-colors",
                        url === detailPreview
                          ? "border-[var(--accent)]"
                          : "border-line opacity-70 hover:opacity-100",
                      )}
                      onClick={() => setActivePreview(url)}
                    >
                      <img className="h-full w-full object-cover" src={workshopImageUrl(url)} alt="" loading="lazy" />
                    </button>
                  ))}
                </div>
              )}
            </div>

              {/* 右：标题、统计、标签与下载；详情返回前先显示骨架 */}
              <div className="glass-soft flex min-w-0 flex-1 flex-col gap-3 p-4">
                {detailLoading || !detail ? (
                  <div className="space-y-3" aria-label="正在加载详情">
                    <div className="h-4 w-3/4 animate-pulse rounded bg-[var(--card-bg-soft)]" />
                    <div className="h-3 w-1/2 animate-pulse rounded bg-[var(--card-bg-soft)]" />
                    <div className="grid grid-cols-3 gap-2">
                      {[0, 1, 2].map((index) => (
                        <div
                          key={index}
                          className="h-14 animate-pulse rounded-[10px] border border-line bg-[var(--card-bg-soft)]"
                        />
                      ))}
                    </div>
                    <div className="h-20 animate-pulse rounded-[10px] border border-line bg-[var(--card-bg-soft)]" />
                    <p className="flex items-center gap-2 pt-1 text-[11px] text-faint">
                      <Icon name="refresh" size={12} className="animate-spin" />
                      正在加载详情…
                    </p>
                  </div>
                ) : (
                  <>
                <div className="min-w-0">
                  <h2 className="text-[16px] leading-snug font-semibold text-ink">{title}</h2>
                  {detailTranslationLoading && (
                    <p className="mt-1 flex items-center gap-1.5 text-[10.5px] text-faint">
                      <Icon name="refresh" size={11} className="animate-spin" />
                      正在翻译标题与描述…
                    </p>
                  )}
                  {!detailTranslationLoading && detailTranslationError && (
                    <p
                      className="mt-1 text-[10.5px] leading-relaxed text-faint"
                      title={detailTranslationError}
                    >
                      翻译未完成，失败部分已显示原文
                    </p>
                  )}
                  <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-dim">
                    <span>作者：{detail.main.creator || "未知"}</span>
                    <span className="text-faint">·</span>
                    <span className="truncate font-mono text-[11px] text-faint" title={detail.main.filename}>
                      {detail.main.filename || "无文件名"}
                    </span>
                  </p>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {stats.map((stat) => (
                    <div
                      key={stat.label}
                      className="rounded-[10px] border border-line bg-[var(--card-bg-soft)] px-2.5 py-2"
                    >
                      <p className="truncate font-mono text-[12.5px] font-semibold text-ink" title={stat.value}>
                        {stat.value}
                      </p>
                      <p className="mt-0.5 text-[10px] tracking-[0.06em] text-faint uppercase">{stat.label}</p>
                    </div>
                  ))}
                </div>

                {detail.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {detail.tags.map((value) => (
                      <span key={value} className="chip">
                        {value}
                      </span>
                    ))}
                  </div>
                )}

                <div className="mt-auto">
                  {detail.downloadableCount > 0 ? (() => {
                    // 主按钮汇总详情内所有可下载项：任一在下载则显示平均进度
                    const states = detail.items
                      .filter((item) => item.downloadable && item.fileUrl)
                      .map((item) => downloadStateOf(item.publishedFileId));
                    const active = states.filter(
                      (s) => s.state === "downloading" || s.state === "pending" || s.state === "queued",
                    );
                    const done = states.filter((s) => s.state === "completed").length;
                    const groupState: DownloadUiState =
                      active.length === 0
                        ? states.length > 0 && done === states.length
                          ? "completed"
                          : "idle"
                        : active.some((s) => s.state === "downloading")
                          ? "downloading"
                          : active.some((s) => s.state === "pending")
                            ? "pending"
                            : "queued";
                    const avg =
                      active.length === 0
                        ? 0
                        : Math.round(active.reduce((sum, s) => sum + s.progress, 0) / active.length);
                    // 卸载目标：只删磁盘上真实存在的 <工坊ID>.vpk，避免删错或报文件不存在
                    const uninstallFiles = detail.items
                      .filter((item) => item.downloadable && item.fileUrl && diskWorkshopIds.has(item.publishedFileId))
                      .map((item) => `${item.publishedFileId}.vpk`);
                    return (
                      <div className="flex items-center gap-2">
                        <div className="min-w-0 flex-1">
                          <DownloadAction
                            block
                            state={groupState}
                            progress={avg}
                            flash={detail.items.some((item) => flashIds.includes(item.publishedFileId))}
                            onClick={(origin) => startDownload(detail.items, origin)}
                          />
                        </div>
                        {groupState === "completed" && uninstallFiles.length > 0 && (
                          <GlassButton
                            variant="danger"
                            className="shrink-0"
                            title="从 Mod 库删除该工坊 Mod（移入回收站，可在回收站恢复）"
                            onClick={() =>
                              setUninstallTarget({
                                title,
                                fileNames: uninstallFiles,
                              })
                            }
                          >
                            <Icon name="trash" size={13} />
                            卸载
                          </GlassButton>
                        )}
                      </div>
                    );
                  })() : (
                    <div className="rounded-[10px] border border-line bg-[var(--card-bg-soft)] px-3 py-2 text-center text-[11.5px] text-faint">
                      该物品没有可下载文件
                    </div>
                  )}
                </div>
                  </>
                )}
              </div>
            </div>

            {/* 合集子项 */}
            {childItems.length > 0 && (
              <section className="glass-soft overflow-hidden">
                <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5">
                  <h3 className="text-[12.5px] font-semibold text-ink">包含内容</h3>
                  <span className="text-[11px] text-faint">{childItems.length} 项</span>
                </header>
                <div className="divide-y divide-[var(--border)]">
                  {childItems.map((item) => (
                    <div className="flex items-center gap-3 px-4 py-2" key={item.publishedFileId}>
                      <div className="h-9 w-16 shrink-0 overflow-hidden rounded-[6px] border border-line bg-[var(--inset)]">
                        {item.previewUrl ? (
                          <img className="h-full w-full object-cover" src={workshopImageUrl(item.previewUrl)} alt="" loading="lazy" />
                        ) : (
                          <span className="grid h-full place-items-center text-[9px] text-faint">无预览</span>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[11.5px] font-medium text-ink" title={item.title}>
                          {item.title || `#${item.publishedFileId}`}
                        </p>
                        <p className="truncate font-mono text-[10.5px] text-faint" title={item.filename}>
                          {item.filename || "无文件名"} ·{" "}
                          {item.downloadable ? formatBytes(item.fileSize) : "不可下载"}
                        </p>
                      </div>
                      {item.downloadable ? (() => {
                        const s = downloadStateOf(item.publishedFileId);
                        return (
                          <DownloadAction
                            state={s.state}
                            progress={s.progress}
                            flash={flashIds.includes(item.publishedFileId)}
                            disabled={s.state !== "idle" && s.state !== "failed"}
                            onClick={(origin) => startDownload([item], origin)}
                          />
                        );
                      })() : (
                        <span className="shrink-0 text-[10.5px] text-faint">不可下载</span>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Mod 介绍：优先显示译文；翻译失败时 descriptionText 已是原文 */}
            {descriptionText.length > 0 && (
              <section className="glass-soft p-4">
                <h3 className="mb-2 text-[12.5px] font-semibold text-ink">Mod 介绍</h3>
                <p className="text-[11.5px] leading-relaxed whitespace-pre-wrap text-dim">
                  {descriptionText}
                </p>
              </section>
            )}
          </div>
      </Panel>
    );
  }

  return (
    <div ref={rootRef} className="relative h-full min-h-0">
      {/* 详情打开时列表保持挂载，返回时不用重建 DOM，也能保留滚动位置 */}
      <div
        className={cx(
          "workshop-list-layer h-full",
          detailLayerVisible && !detailClosing && "is-covered",
        )}
        inert={detailLayerVisible ? true : undefined}
        aria-hidden={detailLayerVisible ? true : undefined}
      >
        <Panel className="h-full">
        <PanelHeader
          title="创意工坊"
          meta={
            <span>
              {mode === "browse" ? "浏览、搜索并下载工坊内容" : "粘贴链接或 ID 解析下载"}
            </span>
          }
          actions={
            <>
              <Segmented
                value={mode}
                onChange={(next) => {
                  setMode(next);
                  setFiltersOpen(false);
                }}
                options={[
                  { value: "browse", label: "浏览工坊" },
                  { value: "link", label: "链接下载" },
                ]}
              />
              {activeCount > 0 && (
                <button
                  className="badge badge-accent"
                  onClick={onOpenDownloads}
                  title="打开下载管理"
                >
                  <span className="status-dot" />
                  {activeCount} 个进行中
                </button>
              )}
              <GlassButton size="sm" onClick={onOpenDownloads}>
                <Icon name="download" size={13} />
                下载管理
              </GlassButton>
            </>
          }
        />

        {mode === "browse" ? (
          <div ref={browseRef} className="relative flex min-h-0 flex-1 gap-2.5 p-2.5">
            {/* 左侧分类：宽屏固定显示；窄屏收起为浮层，由工具栏「筛选」按钮展开 */}
            {compactBrowse && filtersOpen && (
              <div
                className="absolute inset-0 z-10"
                aria-hidden="true"
                onClick={() => setFiltersOpen(false)}
              />
            )}
            {(!compactBrowse || filtersOpen) && (
              <aside
                className={cx(
                  "overflow-y-auto p-2",
                  compactBrowse
                    ? "workshop-filter-popover absolute inset-y-2.5 left-2.5 z-20 w-[176px] rounded-[var(--radius)]"
                    : "glass-soft w-[152px] shrink-0",
                )}
              >
                {compactBrowse && (
                  <div className="mb-1 flex items-center justify-between gap-2 px-2 pt-1">
                    <span className="text-[10.5px] font-semibold tracking-[0.12em] text-faint uppercase">
                      排序与标签
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-square btn-xs text-faint hover:text-ink"
                      title="收起筛选"
                      aria-label="收起筛选"
                      onClick={() => setFiltersOpen(false)}
                    >
                      <Icon name="close" size={11} />
                    </button>
                  </div>
                )}
                <div className="mb-2">
                  <h4 className="px-2 pt-1 pb-1 text-[10.5px] font-semibold tracking-[0.12em] text-faint uppercase">
                    排序
                  </h4>
                  <div className="list-nav">
                    {SORTS.map((option) => (
                      <button
                        key={option.value}
                        className={sort === option.value ? "active" : ""}
                        onClick={() => {
                          setSort(option.value);
                          if (compactBrowse) setFiltersOpen(false);
                        }}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>
                {TAG_CATEGORIES.map((category) => (
                  <div className="mb-2 last:mb-0" key={category.name}>
                    <h4 className="px-2 pt-1 pb-1 text-[10.5px] font-semibold tracking-[0.12em] text-faint uppercase">
                      {category.name}
                    </h4>
                    <div className="list-nav">
                      {category.children.map((child) => (
                        <button
                          key={child.tag}
                          className={tag === child.tag ? "active" : ""}
                          onClick={() => {
                            setTag(tag === child.tag ? "" : child.tag);
                            if (compactBrowse) setFiltersOpen(false);
                          }}
                        >
                          {child.name}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </aside>
            )}

            {/* 主区：工具栏 + 卡片网格（唯一滚动容器） */}
            <div className="flex min-w-0 flex-1 flex-col gap-2.5">
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {compactBrowse && (
                  <GlassButton
                    size="sm"
                    className={cx((filtersOpen || tag) && "btn-on")}
                    title="展开排序与标签筛选"
                    aria-expanded={filtersOpen}
                    onClick={() => setFiltersOpen((open) => !open)}
                  >
                    <Icon name="sort" size={13} />
                    筛选
                    {tag && (
                      <span className="ml-0.5 max-w-[72px] truncate rounded-[5px] bg-[color-mix(in_srgb,var(--accent)_18%,transparent)] px-1 py-px font-mono text-[10px] leading-none text-[var(--accent)]">
                        {tag}
                      </span>
                    )}
                  </GlassButton>
                )}
                {dataSource === "zhrradiant" ? (
                  <span className="chip shrink-0" title="ZHR 接口不支持按物品/合集筛选，返回全部类型">
                    全部类型
                  </span>
                ) : (
                  <Segmented
                    value={filetype}
                    onChange={setFiletype}
                    options={[
                      { value: "0", label: "物品" },
                      { value: "1", label: "合集" },
                    ]}
                  />
                )}
                <div className="relative min-w-[160px] flex-1 2xl:max-w-[560px]">
                  <Icon
                    name="search"
                    size={13}
                    className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint"
                  />
                  <input
                    className="field pl-8"
                    placeholder="搜索工坊内容…"
                    value={queryInput}
                    onChange={(e) => setQueryInput(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") setQuery(queryInput.trim());
                    }}
                  />
                </div>
                <GlassButton size="sm" variant="primary" onClick={() => setQuery(queryInput.trim())}>
                  查询
                </GlassButton>
                <GlassButton size="sm" onClick={resetBrowse}>
                  重置
                </GlassButton>
                <GlassButton
                  size="sm"
                  title="查看稍后再看的工坊物品"
                  onClick={() => {
                    setWatchLaterOpen(true);
                    // 打开时静默同步一次，别把已经在别处移出的条目继续显示
                    void refreshWatchLater(true);
                  }}
                >
                  <Icon name="clock" size={13} />
                  稍后再看
                  {watchLater.length > 0 && (
                    <span className="ml-0.5 rounded-[5px] bg-[color-mix(in_srgb,var(--accent)_18%,transparent)] px-1 py-px font-mono text-[10px] leading-none text-[var(--accent)]">
                      {watchLater.length}
                    </span>
                  )}
                </GlassButton>
              </div>

              <div
                ref={listScrollRef}
                data-workshop-scroll
                className="min-h-0 flex-1 overflow-y-auto pr-0.5"
                onScroll={handleGridScroll}
              >
                <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,158px),1fr))] gap-2.5">
                  {items.map((item) => {
                    const state = downloadStateOf(item.publishedFileId);
                    const busy = cardBusyIds.includes(item.publishedFileId);
                    const downloaded = state.state === "completed" && diskWorkshopIds.has(item.publishedFileId);
                    return (
                      <div
                        key={item.publishedFileId}
                        data-workshop-id={item.publishedFileId}
                        role="button"
                        tabIndex={0}
                        className="group cursor-pointer overflow-hidden rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] text-left transition-colors hover:border-[color-mix(in_srgb,var(--accent)_40%,transparent)] hover:bg-[var(--card-bg)] focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--accent)_45%,transparent)] focus-visible:outline-none"
                        onClick={(event) => openDetail(item, event)}
                        onKeyDown={(event) => {
                          // 焦点在卡片内的下载/卸载按钮时，按键归按钮自己处理，不打开详情
                          if (event.target !== event.currentTarget) return;
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            openDetail(item);
                          }
                        }}
                      >
                        <div
                          data-workshop-cover
                          className="relative aspect-[16/10] overflow-hidden bg-[var(--inset)]"
                        >
                          {item.previewUrl ? (
                            <img
                              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                              src={workshopImageUrl(item.previewUrl)}
                              alt=""
                              loading="lazy"
                            />
                          ) : (
                            <div className="grid h-full place-items-center text-[10.5px] text-faint">无预览</div>
                          )}
                          {item.fileType === 2 && (
                            <span className="absolute top-1.5 left-1.5 badge badge-violet bg-[var(--card-bg)]">合集</span>
                          )}
                          {/* 卡片角标：鼠标移入才出现，已加入的常亮，方便一眼看出哪些记过了 */}
                          {(() => {
                            const inWatchLater = watchLaterIds.has(item.publishedFileId);
                            const saving = watchLaterBusyIds.includes(item.publishedFileId);
                            return (
                              <button
                                type="button"
                                className={cx(
                                  "absolute top-1.5 right-1.5 grid h-[22px] w-[22px] place-items-center rounded-[6px] border backdrop-blur-[6px] transition-[opacity,color,border-color,background-color] duration-150",
                                  inWatchLater
                                    ? "border-[color-mix(in_srgb,var(--accent)_55%,transparent)] bg-[color-mix(in_srgb,var(--accent)_22%,var(--card-bg))] text-[var(--accent)] opacity-100"
                                    : "border-line bg-[color-mix(in_srgb,var(--card-bg)_80%,transparent)] text-dim opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100",
                                )}
                                title={inWatchLater ? "已在稍后再看，点击移出" : "加入稍后再看"}
                                aria-label={inWatchLater ? "移出稍后再看" : "加入稍后再看"}
                                aria-pressed={inWatchLater}
                                disabled={saving}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  void toggleWatchLater(toWatchLaterDraft(item));
                                }}
                              >
                                <Icon
                                  name={saving ? "refresh" : "clock"}
                                  size={11}
                                  className={saving ? "animate-spin" : undefined}
                                />
                              </button>
                            );
                          })()}
                        </div>
                        <div className="px-2.5 py-2">
                          <p className="line-clamp-2 text-[11.5px] leading-snug font-medium text-ink" title={item.title}>
                            {item.title}
                          </p>
                          <div className="mt-1.5 flex items-center justify-between gap-1.5">
                            <div className="flex min-w-0 items-center gap-2 text-[10.5px] text-faint">
                              <span className="truncate">浏览 {formatNumber(item.views)}</span>
                              <span className="shrink-0">收藏 {formatNumber(item.favorited)}</span>
                            </div>
                            {/* 快捷操作：按钮统一拦掉冒泡，避免顺带打开详情页 */}
                            <div className="shrink-0" onClick={(event) => event.stopPropagation()}>
                              {busy ? (
                                <GlassButton size="xs" variant="glass" className="workshop-card-action" disabled title="正在读取工坊详情">
                                  <Icon name="refresh" size={10} className="animate-spin" />
                                  准备中
                                </GlassButton>
                              ) : downloaded ? (
                                <GlassButton
                                  size="xs"
                                  variant="danger"
                                  className="workshop-card-action"
                                  title="从 Mod 库删除该工坊 Mod（移入回收站，可在回收站恢复）"
                                  onClick={() =>
                                    setUninstallTarget({
                                      title: item.title,
                                      fileNames: [`${item.publishedFileId}.vpk`],
                                    })
                                  }
                                >
                                  <Icon name="trash" size={10} />
                                  卸载
                                </GlassButton>
                              ) : state.state === "downloading" ? (
                                <GlassButton size="xs" variant="glass" className="workshop-card-action" disabled>
                                  <Icon name="refresh" size={10} className="animate-spin" />
                                  {state.progress}%
                                </GlassButton>
                              ) : state.state === "pending" || state.state === "queued" ? (
                                <GlassButton size="xs" variant="glass" className="workshop-card-action" disabled>
                                  <Icon name="clock" size={10} />
                                  {state.state === "queued" ? "加入中" : "排队中"}
                                </GlassButton>
                              ) : (
                                <GlassButton
                                  size="xs"
                                  variant="primary"
                                  className="workshop-card-action"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    void downloadFromCard(item, event.currentTarget.getBoundingClientRect());
                                  }}
                                >
                                  <Icon name="download" size={10} />
                                  {state.state === "failed" ? "重试" : "下载"}
                                </GlassButton>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
                {loadingList && (
                  <p className="flex items-center justify-center gap-1.5 py-4 text-[11px] text-faint">
                    <Icon name="refresh" size={12} className="animate-spin" />
                    加载中…
                  </p>
                )}
                {!loadingList && listError && items.length === 0 && (
                  <EmptyState
                    icon="alert"
                    title="工坊列表加载失败"
                    desc={listError}
                    action={
                      <GlassButton size="sm" onClick={() => void loadList(1, true)}>
                        <Icon name="refresh" size={13} />
                        重试
                      </GlassButton>
                    }
                  />
                )}
                {!loadingList && listError && items.length > 0 && (
                  <p className="flex items-center justify-center gap-2 py-4 text-[11px] text-faint">
                    <span className="min-w-0 truncate" title={listError}>
                      加载失败：{listError}
                    </span>
                    <button
                      type="button"
                      className="shrink-0 text-[var(--accent)] hover:underline"
                      onClick={() => void loadList(pageRef.current + 1, false)}
                    >
                      重试
                    </button>
                  </p>
                )}
                {!loadingList && !listError && items.length === 0 && (
                  <EmptyState icon="download" title="未找到相关结果" desc="换个关键词，或重置筛选条件再试。" />
                )}
                {!loadingList && !listError && items.length > 0 && !hasMore && (
                  <p className="py-4 text-center text-[11px] text-faint">已经到底了</p>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-2.5 p-2.5">
            <div className="flex shrink-0 items-center gap-2">
              <div className="relative min-w-0 flex-1 2xl:max-w-[720px]">
                <Icon
                  name="download"
                  size={13}
                  className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint"
                />
                <input
                  className="field pl-8"
                  placeholder="https://steamcommunity.com/sharedfiles/filedetails/?id=… 或直接输入工坊 ID"
                  value={input}
                  onChange={(e) => setInput(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !parsing) handleParse();
                  }}
                />
              </div>
              <GlassButton variant="primary" onClick={handleParse} disabled={parsing}>
                {parsing ? "解析中…" : "解析"}
              </GlassButton>
            </div>

            <div className="flex min-h-0 flex-1 gap-2.5">
              <div className="min-w-0 flex-1 space-y-2 overflow-y-auto pr-0.5">
                {groups.length === 0 && (
                  <EmptyState
                    icon="download"
                    title={parsing ? "正在向工坊服务解析…" : "还没有解析结果"}
                    desc="支持完整工坊链接、纯 ID，多个 ID 用逗号分隔；合集会自动展开成可下载清单。"
                  />
                )}
                {groups.map(renderGroup)}
              </div>
            </div>
          </div>
        )}
      </Panel>
      </div>

      {detailLayerVisible && (
        <div
          className={cx(
            "workshop-detail-layer absolute inset-0 z-20 overflow-hidden rounded-[var(--radius-lg)]",
            detailClosing ? "is-leaving" : "is-entering",
            sharedTransitionActive && "is-shared",
          )}
          style={
            detailOrigin
              ? { transformOrigin: `${detailOrigin.x}px ${detailOrigin.y}px` }
              : undefined
          }
        >
          {renderDetailPage()}
        </div>
      )}

      {uninstallTarget && (
        <ConfirmDialog
          title="卸载 Mod"
          message={
            <>
              确定卸载「<span className="text-ink">{uninstallTarget.title}</span>」？对应文件会移入回收站，可在回收站恢复。
            </>
          }
          details={[
            `将删除：${uninstallTarget.fileNames.join("、")}`,
            "卸载后游戏下次启动不会再加载该 Mod",
            "这是创意工坊文件：Steam 仍订阅时可能自动重新下载",
          ]}
          confirmText="卸载"
          icon="trash"
          busy={uninstallBusy}
          onCancel={() => setUninstallTarget(null)}
          onConfirm={() => void confirmUninstall()}
        />
      )}

      {watchLaterOpen && (
        <WatchLaterDialog
          items={watchLater}
          loading={watchLaterLoading}
          busyIds={watchLaterBusyIds}
          clearing={watchLaterClearing}
          preparingIds={cardBusyIds}
          downloadedIds={diskWorkshopIds}
          downloadStateOf={downloadStateOf}
          onClose={() => setWatchLaterOpen(false)}
          onOpenDetail={(item) => {
            // 先收起弹窗再进详情：详情是本页的页面级图层，弹窗留在上面会挡住内容
            setWatchLaterOpen(false);
            void openDetailById(item.publishedFileId, toWorkshopListItem(item));
          }}
          onRemove={(item) => void toggleWatchLater(toWatchLaterDraftFromItem(item))}
          onDownload={(item, origin) => void downloadFromCard(toWorkshopListItem(item), origin)}
          onClear={() => void clearAllWatchLater()}
        />
      )}
    </div>
  );
}
