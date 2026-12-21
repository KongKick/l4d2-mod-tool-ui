import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FocusEvent as ReactFocusEvent, MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { open, save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  apiPost,
  batchOps,
  deleteMod,
  exportZip,
  formatSize,
  getModRenameNotices,
  listMods,
  moveMods,
  renameMod,
  setModHidden,
  setTags,
  transferMod,
  unpackVpk,
  type ModInfo,
  type ModSortMode,
} from "../api";
import { Icon } from "./Icon";
import { GlassButton } from "./GlassButton";
import { BatchTagDialog, type BatchPrimaryMode, type BatchSecondaryMode } from "./BatchTagDialog";
import { ContextMenu, type ContextMenuEntry } from "./ContextMenu";
import { ExportZipDialog, useExportProgress } from "./ExportZipDialog";
import { FilterSelect } from "./FilterSelect";
import { LoadOrderDialog } from "./LoadOrderDialog";
import { ModDetailDialog } from "./ModDetailDialog";
import { useHoverCard, type HoverCardContent } from "./HoverCard";
import { MultiTagSelect } from "./MultiTagSelect";
import { ParseFailDialog } from "./ParseFailDialog";
import { RowMoreMenu } from "./RowMoreMenu";
import { WeaponModelPreviewDialog } from "./WeaponModelPreviewDialog";
import {
  CheckBox,
  ConfirmDialog,
  EmptyState,
  HighlightText,
  Modal,
  ModalField,
  Panel,
  PanelHeader,
  PromptDialog,
  RowAction,
  Switch,
} from "./ui";
import { cx } from "../lib/cx";
import { writeClipboardText } from "../lib/clipboard";
import { useUiPrefs } from "../lib/uiPrefs";
import { useActiveRefresh } from "../lib/useActiveRefresh";
import { useMarqueeSelect } from "../lib/useMarqueeSelect";

interface Props {
  addonDir: string;
  refreshKey: number;
  /** 后端仍在启动：先展示缓存/骨架，不报连接错误，也不允许执行需要后端的操作 */
  booting: boolean;
  /** 当前页是否可见；Mod 库常驻挂载，浮层需要跟随页面显隐 */
  active: boolean;
  onNotify: (msg: string) => void;
  onImportFiles: () => void;
  /** 跳转到当前软件的工坊页并打开指定工坊 ID */
  onOpenWorkshop: (workshopId: string) => void;
  /** 打开独立的 VPK 浏览页；title 来自列表缓存，用于页面标题 */
  onOpenVpk: (fileName: string, title?: string) => void;
}

/** 上次成功拉取的列表，用于后端启动期间先渲染，避免空白等待 */
const CACHE_KEY = "l4d2-mod-tool:mods-cache:v1";

interface ModCache {
  dir: string;
  savedAt: number;
  mods: ModInfo[];
}

const SKELETON_ROWS = 9;

function readCache(): ModCache | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ModCache;
    if (!parsed || !Array.isArray(parsed.mods) || parsed.mods.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(dir: string, mods: ModInfo[]) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ dir, savedAt: Date.now(), mods }));
  } catch {
    // 存储满或不可用时忽略，不影响主流程
  }
}

/** 一级标签固定四类 */
const PRIMARY_TAGS = ["地图", "人物", "武器", "其他"];

/** 列表顺序：文件名 / 最后更新时间 / addonlist 加载顺序 */
const SORT_OPTIONS: { value: ModSortMode; label: string; hint: string }[] = [
  { value: "loadOrder", label: "加载顺序排序", hint: "addonlist" },
  { value: "title", label: "Mod 名排序", hint: "标题" },
  { value: "filename", label: "文件名排序", hint: "A→Z" },
  { value: "updated", label: "更新时间排序", hint: "最新在前" },
];

/** 一级标签徽章配色 */
const PRIMARY_CHIP: Record<string, string> = {
  地图: "chip-map",
  人物: "chip-character",
  武器: "chip-weapon",
};

interface EditingState {
  fileName: string;
  primaryTag: string;
  secondaryText: string;
}

/** 名称单元格悬浮卡片内容：标题、文件名、作者、版本、描述、完整路径 */
function modCardContent(mod: ModInfo): HoverCardContent {
  return {
    icon: mod.location === "workshop" ? "downloads" : "box",
    title: mod.title || mod.fileName,
    subtitle: mod.title ? mod.fileName : undefined,
    rows: [
      ...(mod.author ? [{ label: "作者", value: mod.author }] : []),
      ...(mod.version ? [{ label: "版本", value: mod.version }] : []),
    ],
    desc: mod.desc || undefined,
    footer: mod.filePath,
  };
}

export function ModList({
  addonDir,
  refreshKey,
  booting,
  active,
  onNotify,
  onImportFiles,
  onOpenWorkshop,
  onOpenVpk,
}: Props) {
  // 首屏优先用上次缓存渲染，后端就绪后再用真实数据覆盖
  const [cached] = useState<ModCache | null>(() => readCache());
  const [mods, setMods] = useState<ModInfo[] | null>(cached?.mods ?? null);
  // ref 让异步回调拿到最新列表，避免闭包里读到旧值
  const modsRef = useRef<ModInfo[] | null>(mods);
  modsRef.current = mods;
  const [loading, setLoading] = useState(false);
  const [toggling, setToggling] = useState<string | null>(null);
  const [transferring, setTransferring] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [primaryFilter, setPrimaryFilter] = useState("");
  // 归属筛选：本地（根目录 + disabled）/ 创意工坊（workshop）；空串为全部
  const [ownerFilter, setOwnerFilter] = useState<"" | "local" | "workshop">("");
  // 状态筛选：启用 / 禁用；空串为全部
  const [statusFilter, setStatusFilter] = useState<"" | "enabled" | "disabled">("");
  // 二级标签支持多选：命中任一已选标签即显示
  const [secondaryFilters, setSecondaryFilters] = useState<string[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batchRunning, setBatchRunning] = useState(false);
  const [editing, setEditing] = useState<EditingState | null>(null);
  const [saving, setSaving] = useState(false);
  // 详情弹窗只展示概览；VPK 浏览已拆成独立页面
  const [detailFile, setDetailFile] = useState<string | null>(null);
  // 模型预览弹窗目标；复用 VPK 模型接口，只读展示 Mod 内的 .mdl 模型
  const [weaponPreview, setWeaponPreview] = useState<ModInfo | null>(null);
  // 加载顺序弹窗
  const [loadOrderOpen, setLoadOrderOpen] = useState(false);
  const [loadOrderFocus, setLoadOrderFocus] = useState<string | null>(null);
  // 行内“更多操作”菜单的锚点与目标行
  const [rowMenu, setRowMenu] = useState<{
    mod: ModInfo;
    top: number;
    bottom: number;
    right: number;
  } | null>(null);
  // 右键菜单：记录鼠标位置与目标行；target 为 null 表示批量菜单
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    mod: ModInfo | null;
  } | null>(null);
  const [unpackingFile, setUnpackingFile] = useState<string | null>(null);
  // 隐藏/取消隐藏请求中的文件，避免重复点击
  const [hidingFile, setHidingFile] = useState<string | null>(null);
  // 重命名弹窗与提交中的忙碌态
  const [renameTarget, setRenameTarget] = useState<ModInfo | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
  // 删除确认弹窗与提交中的忙碌态
  const [deleteTarget, setDeleteTarget] = useState<ModInfo | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  // 批量删除确认：记录待删除的文件名，单条删除复用 confirmDelete
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  // 批量设置标签弹窗
  const [batchTagOpen, setBatchTagOpen] = useState(false);
  const [batchTagBusy, setBatchTagBusy] = useState(false);
  // 导出 ZIP 选项弹窗与执行中状态
  const [exportOpen, setExportOpen] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  // 解析失败原因弹窗
  const [parseFailTarget, setParseFailTarget] = useState<ModInfo | null>(null);
  // 导出进度：仅在导出弹窗打开时订阅 SSE
  const exportProgress = useExportProgress(exportOpen);
  // 「选择」下拉的锚点坐标；null 表示关闭
  const [selectMenu, setSelectMenu] = useState<{ x: number; y: number } | null>(null);
  // 当前选择来源：本地 / 创意工坊；手动勾选或全选时为 null
  const [selectScope, setSelectScope] = useState<"local" | "workshop" | null>(null);
  const selectScopeRef = useRef<HTMLButtonElement>(null);
  // 批量操作条「更多操作」菜单的锚点坐标；null 表示关闭
  const [batchMenu, setBatchMenu] = useState<{ x: number; y: number } | null>(null);
  // 列表默认折叠隐藏项；筛选条可临时展开
  const [showHidden, setShowHidden] = useState(false);
  // 二级标签悬浮预览：记录要展示的标签与锚点位置，用 portal 渲染避免被表格滚动容器裁掉
  const [tagPreview, setTagPreview] = useState<{
    tags: string[];
    left: number;
    top: number;
    placement: "up" | "down";
  } | null>(null);
  const tagPreviewTimer = useRef<number | null>(null);
  // 名称单元格悬浮卡片：原生 title 会弹出系统黄框，改用共用的毛玻璃卡片
  const nameCard = useHoverCard();
  // 设置页可以关掉选择列：隐藏后仍保留框选/连选能力，只是不再显示勾选框
  const [prefs, setPrefs] = useUiPrefs();
  const showSelection = prefs.showSelection;
  // 列表顺序保存在界面偏好里：切换页面再回来仍沿用上次选择
  const sortMode = prefs.modSortMode;
  const sortAsc = prefs.modSortAsc;

  /** 悬停标签 120ms 后展示完整列表：延迟是为了让鼠标扫过表格时不闪烁 */
  function openTagPreview(
    event: ReactMouseEvent<HTMLElement> | ReactFocusEvent<HTMLElement>,
    tags: string[],
  ) {
    if (tags.length === 0) return;
    // 只有一个标签且未被截断时不需要浮层
    const chip = event.currentTarget.querySelector<HTMLElement>(".chip");
    const truncated = chip ? chip.scrollWidth > chip.clientWidth + 1 : false;
    if (tags.length === 1 && !truncated) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (tagPreviewTimer.current) window.clearTimeout(tagPreviewTimer.current);
    // 靠顶部时向下展开，否则向上展开
    const placement: "up" | "down" = rect.top > 140 ? "up" : "down";
    tagPreviewTimer.current = window.setTimeout(() => {
      setTagPreview({
        tags,
        left: rect.left,
        top: placement === "up" ? rect.top - 8 : rect.bottom + 8,
        placement,
      });
    }, 120);
  }

  function closeTagPreview() {
    if (tagPreviewTimer.current) {
      window.clearTimeout(tagPreviewTimer.current);
      tagPreviewTimer.current = null;
    }
    setTagPreview(null);
  }

  // 滚动或缩放后锚点坐标失效，直接关闭预览
  useEffect(() => {
    if (!tagPreview) return;
    const close = () => setTagPreview(null);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [tagPreview]);

  // 卸载时清掉未触发的延迟定时器
  useEffect(
    () => () => {
      if (tagPreviewTimer.current) window.clearTimeout(tagPreviewTimer.current);
    },
    [],
  );

  // Mod 库常驻挂载，切页时只切换父级的可见性；portal 到 body 的浮层不会跟着隐藏，
  // 因此离开页面时必须主动收起，避免批量操作条、行菜单等继续覆盖其他页面。
  useEffect(() => {
    if (active) return;
    setRowMenu(null);
    setContextMenu(null);
    setSelectMenu(null);
    setBatchMenu(null);
    if (tagPreviewTimer.current) {
      window.clearTimeout(tagPreviewTimer.current);
      tagPreviewTimer.current = null;
    }
    setTagPreview(null);
  }, [active]);

  const refresh = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const list = await listMods(sortMode, sortAsc);
        const data = list ?? [];
        setMods(data);
        writeCache(addonDir, data);
        // 扫描时可能检测到外部改名（标签已自动迁移），提示一次即可
        void getModRenameNotices()
          .then((notices) => {
            if (notices.length === 0) return;
            const first = notices[0];
            onNotify(
              notices.length === 1
                ? `检测到 Mod 被外部改名：${first.oldFileName} → ${first.newFileName}${
                    first.migrated ? "（标签已自动迁移）" : ""
                  }`
                : `检测到 ${notices.length} 个 Mod 被外部改名${notices[0].migrated ? "，标签已自动迁移" : ""}`,
            );
          })
          .catch(() => undefined);
      } catch (e) {
        // 后端还没起来时静默保留缓存，等下一次（booting 变化后）再拉
        if (booting) return;
        if (!silent) {
          onNotify("加载失败：" + (e instanceof Error ? e.message : String(e)));
          if (modsRef.current === null) setMods([]);
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [addonDir, booting, onNotify, sortMode, sortAsc],
  );

  // 进入页面、目录变化、后端就绪、导入操作或列表顺序变化后都重新拉取
  useEffect(() => {
    refresh();
  }, [refresh, refreshKey]);

  // 页面常驻缓存：从其他页面切回时静默刷新一次，反映外部与工坊/回收站造成的增删
  useActiveRefresh(active, () => {
    void refresh(true);
  });

  // 二级标签候选：随归属与一级标签联动
  const secondaryOptions = useMemo(() => {
    const set = new Set<string>();
    (mods ?? []).forEach((m) => {
      if (ownerFilter === "local" && m.location === "workshop") return;
      if (ownerFilter === "workshop" && m.location !== "workshop") return;
      if (primaryFilter && m.primaryTag !== primaryFilter) return;
      m.secondaryTags.forEach((t) => set.add(t));
    });
    return [...set].sort((a, b) => a.localeCompare(b, "zh-CN"));
  }, [mods, ownerFilter, primaryFilter]);

  // 搜索匹配文件名、标题、作者、标签；排序由后端按 listMods 的查询参数完成
  const filtered = useMemo(() => {
    const kw = search.trim().toLowerCase();
    return (mods ?? []).filter((m) => {
      if (!showHidden && m.hidden) return false;
      if (ownerFilter === "local" && m.location === "workshop") return false;
      if (ownerFilter === "workshop" && m.location !== "workshop") return false;
      if (statusFilter === "enabled" && !m.enabled) return false;
      if (statusFilter === "disabled" && m.enabled) return false;
      if (primaryFilter && m.primaryTag !== primaryFilter) return false;
      // 多选二级标签：任一命中即通过
      if (secondaryFilters.length > 0 && !m.secondaryTags.some((t) => secondaryFilters.includes(t))) {
        return false;
      }
      if (!kw) return true;
      return (
        m.fileName.toLowerCase().includes(kw) ||
        (m.title ?? "").toLowerCase().includes(kw) ||
        (m.author ?? "").toLowerCase().includes(kw) ||
        (m.primaryTag ?? "").toLowerCase().includes(kw) ||
        m.secondaryTags.some((t) => t.toLowerCase().includes(kw))
      );
    });
  }, [mods, search, ownerFilter, statusFilter, primaryFilter, secondaryFilters, showHidden]);

  const hiddenCount = useMemo(() => (mods ?? []).filter((m) => m.hidden).length, [mods]);

  const stats = useMemo(() => {
    const list = mods ?? [];
    const enabled = list.filter((m) => m.enabled).length;
    const totalBytes = list.reduce((sum, m) => sum + (m.sizeBytes || 0), 0);
    return { total: list.length, enabled, totalBytes };
  }, [mods]);

  async function toggle(mod: ModInfo) {
    if (mod.location === "workshop" || booting) return;
    // enabled / disabled 互为反值，乐观更新时两个字段一起改，避免列表状态自相矛盾
    const targetEnabled = !mod.enabled;
    const targetDisabled = !targetEnabled;
    // 乐观更新：先改界面，失败再回滚
    setMods((prev) =>
      prev
        ? prev.map((m) =>
            m.fileName === mod.fileName
              ? { ...m, enabled: targetEnabled, disabled: targetDisabled }
              : m,
          )
        : prev,
    );
    setToggling(mod.fileName);
    try {
      await apiPost("/api/v1/mods/toggle", { fileName: mod.fileName });
      onNotify(targetEnabled ? `已启用 ${mod.fileName}` : `已禁用 ${mod.fileName}`);
      // 文件在根目录/disabled 之间移动，静默刷新一次同步路径，不阻塞交互
      void refresh(true);
    } catch (e) {
      setMods((prev) =>
        prev
          ? prev.map((m) =>
              m.fileName === mod.fileName ? { ...m, enabled: mod.enabled, disabled: mod.disabled } : m,
            )
          : prev,
      );
      onNotify("切换失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setToggling(null);
    }
  }

  /** 创意工坊 Mod 转移到 addons 根目录：转移后即为启用状态 */
  async function transfer(mod: ModInfo) {
    if (mod.location !== "workshop" || booting || transferring) return;
    setTransferring(mod.fileName);
    try {
      await transferMod(mod.fileName);
      onNotify(`已转移到 addons 根目录：${mod.fileName}`);
      await refresh();
    } catch (e) {
      onNotify("转移失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setTransferring(null);
    }
  }

  function toggleSelect(rowKey: string) {
    // 手动勾选会打破「整批同一来源」的语义，来源标记随之失效
    setSelectScope(null);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(rowKey)) next.delete(rowKey);
      else next.add(rowKey);
      return next;
    });
  }

  const filteredSelected = filtered.filter((m) => selected.has(m.filePath)).map((m) => m.filePath);
  const allFilteredSelected = filtered.length > 0 && filteredSelected.length === filtered.length;
  const someFilteredSelected = filteredSelected.length > 0 && !allFilteredSelected;

  // 滚动容器同时作为框选的事件源与定位父级
  const scrollRef = useRef<HTMLDivElement>(null);
  // 文件名列最多 360px，避免宽屏下被拉得过长；剩余宽度留给二级标签列
  const [nameColWidth, setNameColWidth] = useState<number | undefined>(undefined);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // 除文件名外各固定列宽之和（与下方 colgroup 一致）；112 是二级标签列的保底宽度，
    // 文件名最多占用剩余空间里的 360px，超出的宽度全部留给二级标签列
    const fixedWidth = (showSelection ? 32 : 0) + 72 + 76 + 76 + 76 + 86 + 134 + 112;
    const update = () => {
      setNameColWidth(Math.max(0, Math.min(360, el.clientWidth - fixedWidth)));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [showSelection]);
  const marquee = useMarqueeSelect({
    containerRef: scrollRef,
    rowSelector: "tbody tr[data-row-key]",
    orderedKeys: filtered.map((m) => m.filePath),
    selected,
    onChange: setSelected,
    // 勾选框隐藏时也接管框选，批量的可见性由行高亮与批量条保证
    enabled: true,
  });

  // 批量操作条挂在 body 上：父级 Panel 带 backdrop-filter 会形成 backdrop root，
  // 留在 Panel 内部的浮层无法模糊到表格内容，只有 portal 出去才能得到真实毛玻璃
  const [barPos, setBarPos] = useState<{ left: number; right: number; bottom: number } | null>(null);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      setBarPos({
        left: Math.round(rect.left),
        right: Math.round(window.innerWidth - rect.right),
        bottom: Math.round(window.innerHeight - rect.bottom + 12),
      });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
    };
  }, []);

  function toggleSelectAll() {
    if (allFilteredSelected) clearSelection();
    else {
      setSelectScope(null);
      setSelected(new Set(filtered.map((m) => m.filePath)));
    }
  }

  /**
   * 按来源选择（单选）：本地 = 根目录 + disabled，创意工坊 = workshop。
   *
   * <p>选择即替换原有选择，避免两类文件混在一起导致批量操作被拒；
   * 只作用于当前筛选结果，不会选中看不见的行。
   */
  function selectByScope(scope: "local" | "workshop") {
    const targets = filtered.filter((mod) =>
      scope === "workshop" ? mod.location === "workshop" : mod.location !== "workshop",
    );
    setSelectScope(scope);
    setSelected(new Set(targets.map((mod) => mod.filePath)));
    onNotify(
      targets.length === 0
        ? scope === "workshop"
          ? "当前筛选结果里没有创意工坊 Mod"
          : "当前筛选结果里没有本地 Mod"
        : scope === "workshop"
          ? `已选中 ${targets.length} 个创意工坊 Mod`
          : `已选中 ${targets.length} 个本地 Mod`,
    );
  }

  /** 取消全选：同时清掉来源标记，右侧菜单不再显示勾选状态 */
  function clearSelection() {
    setSelected(new Set());
    setSelectScope(null);
  }

  async function runBatch(action: "enable" | "disable") {
    // 选中键是路径，批量接口按文件名提交；工坊文件不参与启停
    const targets = filteredSelected
      .map((path) => mods?.find((m) => m.filePath === path))
      .filter((m): m is ModInfo => !!m && m.location !== "workshop")
      .map((m) => m.fileName);
    if (targets.length === 0) {
      onNotify("所选文件中没有可直接启停的 Mod（创意工坊文件需先转移）");
      return;
    }
    setBatchRunning(true);
    try {
      const results = await batchOps(action, targets);
      const ok = results.filter((r) => r.status === "success").length;
      onNotify(`批量${action === "enable" ? "启用" : "禁用"}完成：成功 ${ok}，失败 ${results.length - ok}`);
      clearSelection();
      await refresh();
    } catch (e) {
      onNotify("批量操作失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBatchRunning(false);
    }
  }

  function startEdit(mod: ModInfo) {
    setEditing({
      fileName: mod.fileName,
      primaryTag: mod.primaryTag ?? "",
      secondaryText: mod.secondaryTags.join(" "),
    });
  }

  async function saveEdit(clear = false) {
    if (!editing) return;
    const { fileName, primaryTag, secondaryText } = editing;
    const nextPrimary = clear ? "" : primaryTag.trim();
    const nextSecondary = clear
      ? []
      : secondaryText.split(/[\s,，+]+/).filter((t) => t.trim() !== "");
    const prev = modsRef.current?.find((m) => m.fileName === fileName);
    const prevPrimary = prev?.primaryTag ?? "";
    const prevSecondary = prev?.secondaryTags ?? [];

    // 乐观更新：先落标签并关闭弹窗，失败再回滚
    setMods((list) =>
      list
        ? list.map((m) =>
            m.fileName === fileName
              ? { ...m, primaryTag: nextPrimary, secondaryTags: nextSecondary }
              : m,
          )
        : list,
    );
    setEditing(null);
    setSaving(true);
    try {
      await setTags(fileName, nextPrimary, nextSecondary);
      onNotify(clear ? "标签索引已清除，恢复自动识别" : "标签已保存到本地索引");
      if (clear) void refresh(true);
    } catch (e) {
      setMods((list) =>
        list
          ? list.map((m) =>
              m.fileName === fileName
                ? { ...m, primaryTag: prevPrimary, secondaryTags: prevSecondary }
                : m,
            )
          : list,
      );
      onNotify("保存失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setSaving(false);
    }
  }

  /** 打开行内“更多操作”菜单：锚点取触发按钮的视口坐标 */
  function openRowMenu(event: ReactMouseEvent<HTMLButtonElement>, mod: ModInfo) {
    const rect = event.currentTarget.getBoundingClientRect();
    setRowMenu({ mod, top: rect.top, bottom: rect.bottom, right: rect.right });
  }

  /** 解包单个 Mod：先选输出目录，再按 VPK 内部结构展开 */
  async function unpackMod(mod: ModInfo) {
    if (!("__TAURI_INTERNALS__" in window)) {
      onNotify("解包需要在桌面应用中使用");
      return;
    }
    try {
      const target = await open({
        directory: true,
        multiple: false,
        title: `选择 ${mod.fileName} 的解包位置`,
      });
      if (!target || typeof target !== "string") return;
      setUnpackingFile(mod.fileName);
      const result = await unpackVpk(mod.filePath, target);
      onNotify(`解包完成：${result.extractedFiles} 个文件 → ${result.outputDir}`);
    } catch (e) {
      onNotify("解包失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setUnpackingFile(null);
    }
  }

  /** 在系统文件管理器中定位当前文件 */
  async function revealMod(mod: ModInfo) {
    if (!("__TAURI_INTERNALS__" in window)) {
      onNotify("打开位置需要在桌面应用中使用");
      return;
    }
    try {
      await revealItemInDir(mod.filePath);
    } catch (e) {
      onNotify("打开位置失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** 隐藏/取消隐藏：只写数据库标记，不改文件名，也不影响游戏加载 */
  async function toggleHidden(mod: ModInfo) {
    if (booting || hidingFile) return;
    const target = !mod.hidden;
    setMods((prev) =>
      prev ? prev.map((m) => (m.fileName === mod.fileName ? { ...m, hidden: target } : m)) : prev,
    );
    setHidingFile(mod.fileName);
    try {
      await setModHidden(mod.fileName, target);
      onNotify(
        target
          ? `已隐藏 ${mod.fileName}（可在筛选条显示已隐藏）`
          : `已取消隐藏 ${mod.fileName}`,
      );
    } catch (e) {
      setMods((prev) =>
        prev ? prev.map((m) => (m.fileName === mod.fileName ? { ...m, hidden: mod.hidden } : m)) : prev,
      );
      onNotify("隐藏失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setHidingFile(null);
    }
  }

  /** 提交重命名：后端同步标签、隐藏状态与 addonlist 条目 */
  async function submitRename(value: string) {
    if (!renameTarget) return;
    const next = value.trim();
    if (!next.toLowerCase().endsWith(".vpk")) {
      onNotify("新文件名必须以 .vpk 结尾");
      return;
    }
    setRenameBusy(true);
    try {
      await renameMod(renameTarget.fileName, next);
      onNotify(`已重命名：${renameTarget.fileName} → ${next}`);
      setRenameTarget(null);
      await refresh();
    } catch (e) {
      onNotify("重命名失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setRenameBusy(false);
    }
  }

  /** 确认删除：移入回收站，标签、隐藏状态与加载顺序随条目一起保存 */
  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await deleteMod(deleteTarget.fileName);
      const deletedPath = deleteTarget.filePath;
      setMods((prev) => (prev ? prev.filter((m) => m.filePath !== deletedPath) : prev));
      setSelected((prev) => {
        const next = new Set(prev);
        next.delete(deletedPath);
        return next;
      });
      onNotify(`已移入回收站 ${deleteTarget.fileName}`);
      setDeleteTarget(null);
      // 静默刷新一次，同步 mod_meta 与工坊等后端状态
      void refresh(true);
    } catch (e) {
      onNotify("删除失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setDeleteBusy(false);
    }
  }

  /** 单个 Mod 的动作分发：行内更多菜单与右键菜单共用 */
  function runModAction(id: string, mod: ModInfo) {
    if (id === "detail") setDetailFile(mod.fileName);
    else if (id === "content") onOpenVpk(mod.fileName, mod.title);
    else if (id === "weaponPreview") setWeaponPreview(mod);
    else if (id === "copyTitle") void copyModTitle(mod);
    else if (id === "copyFileName") void copyFileName(mod);
    else if (id === "toggle") void toggle(mod);
    else if (id === "transfer") void transfer(mod);
    else if (id === "workshop") void openWorkshop(mod);
    else if (id === "share") void shareWorkshop(mod);
    else if (id === "tags") startEdit(mod);
    else if (id === "rename") setRenameTarget(mod);
    else if (id === "order") {
      setLoadOrderFocus(mod.fileName);
      setLoadOrderOpen(true);
    } else if (id === "unpack") void unpackMod(mod);
    else if (id === "reveal") void revealMod(mod);
    else if (id === "hidden") void toggleHidden(mod);
    else if (id === "delete") setDeleteTarget(mod);
  }

  /** 行内更多菜单分发：关闭菜单后再触发对应弹窗或动作 */
  function handleMenuSelect(id: string) {
    const mod = rowMenu?.mod;
    setRowMenu(null);
    if (mod) runModAction(id, mod);
  }

  /** 右键菜单分发：关闭菜单后按单条 / 批量分别处理 */
  function handleContextMenuSelect(id: string) {
    const mod = contextMenu?.mod;
    setContextMenu(null);
    if (mod) runModAction(id, mod);
    else handleBatchMenuSelect(id);
  }

  /** 跳转当前软件的工坊页：由工坊文件名中的数字 ID 定位到对应条目 */
  function openWorkshop(mod: ModInfo) {
    const id = mod.fileName.replace(/\.vpk$/i, "");
    if (!/^\d{5,20}$/.test(id)) {
      onNotify("该 Mod 不是创意工坊文件，没有工坊页面");
      return;
    }
    onOpenWorkshop(id);
  }

  /** 分享物品：把工坊页面链接复制到剪贴板，便于发给好友 */
  async function shareWorkshop(mod: ModInfo) {
    const id = mod.fileName.replace(/\.vpk$/i, "");
    if (!/^\d{5,20}$/.test(id)) {
      onNotify("该 Mod 不是创意工坊文件，没有工坊 ID");
      return;
    }
    try {
      await writeClipboardText(
        `https://steamcommunity.com/sharedfiles/filedetails/?id=${id}`,
      );
      onNotify("已复制工坊链接");
    } catch (e) {
      onNotify("复制失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** 复制 Mod 名称：与列表名称列展示一致，标题缺失时退回文件名 */
  async function copyModTitle(mod: ModInfo) {
    const text = (mod.title || mod.fileName).trim();
    try {
      await writeClipboardText(text);
      onNotify(`已复制 Mod 名称：${text}`);
    } catch (e) {
      onNotify("复制失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** 复制文件名：带扩展名的完整文件名，便于粘贴到资源管理器或脚本 */
  async function copyFileName(mod: ModInfo) {
    try {
      await writeClipboardText(mod.fileName);
      onNotify(`已复制文件名：${mod.fileName}`);
    } catch (e) {
      onNotify("复制失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** 右键：选中多行时弹批量菜单；否则弹该行的单条菜单 */
  function handleRowContextMenu(event: ReactMouseEvent<HTMLTableRowElement>, mod: ModInfo) {
    event.preventDefault();
    setRowMenu(null);
    const multi = selected.size > 1 && selected.has(mod.filePath);
    setContextMenu({ x: event.clientX, y: event.clientY, mod: multi ? null : mod });
  }

  /** 单条右键菜单：编辑区按启用状态/文件位置显示对应动作 */
  function singleMenuEntries(mod: ModInfo): ContextMenuEntry[] {
    const entries: ContextMenuEntry[] = [
      { id: "detail", label: "详情", icon: "info" },
      { id: "content", label: "浏览内容", icon: "folder" },
      { id: "weaponPreview", label: "预览Mod模型", icon: "box" },
      { id: "copyTitle", label: "复制 Mod 名称", icon: "copy" },
      { id: "copyFileName", label: "复制文件名", icon: "copy" },
      "divider",
    ];
    if (mod.location === "workshop") {
      entries.push({ id: "transfer", label: "转移到根目录", icon: "box" });
      entries.push({ id: "workshop", label: "跳转工坊", icon: "external" });
      entries.push({ id: "share", label: "分享物品", icon: "share" });
    } else {
      entries.push({
        id: "toggle",
        label: mod.enabled ? "禁用" : "启用",
        icon: mod.enabled ? "close" : "check",
        disabled: booting || toggling === mod.fileName || transferring === mod.fileName,
      });
    }
    entries.push(
      { id: "tags", label: "设置标签", icon: "tag" },
      "divider",
      { id: "order", label: "加载顺序", icon: "layers" },
      { id: "unpack", label: "解包", icon: "download" },
      { id: "reveal", label: "打开位置", icon: "folder" },
      {
        id: "rename",
        label: "重命名",
        icon: "edit",
        // 工坊文件名含工坊 ID，改名会让游戏无法识别
        disabled: mod.location === "workshop",
      },
      {
        id: "hidden",
        label: mod.hidden ? "取消隐藏" : "隐藏",
        icon: mod.hidden ? "eye" : "eyeOff",
        disabled: hidingFile === mod.fileName,
      },
      "divider",
      { id: "delete", label: "删除", icon: "trash", tone: "danger" },
    );
    return entries;
  }

  /** 选中集里可启停的文件：工坊文件需先转移 */
  const selectedMods = useMemo(
    () => (mods ?? []).filter((m) => selected.has(m.filePath)),
    [mods, selected],
  );
  const selectedToggleable = selectedMods.filter((m) => m.location !== "workshop");
  const selectedWorkshop = selectedMods.filter((m) => m.location === "workshop");
  const selectedHasVisible = selectedMods.some((m) => !m.hidden);
  const selectedHasHidden = selectedMods.some((m) => m.hidden);

  /**
   * 批量右键菜单：只显示对当前选中集有效的动作。
   *
   * <p>启用/禁用与「转移至根目录」互斥：选中集含工坊文件时不显示启用/禁用，
   * 含根目录/disabled 文件时不显示转移，避免对整批执行时一半成功一半失败。
   *
   * @param includeCopy 是否在顶部附带复制文件名/Mod 名称；仅右键菜单需要，底部操作条不显示
   */
  function batchMenuEntries(includeCopy = false): ContextMenuEntry[] {
    const entries: ContextMenuEntry[] = includeCopy
      ? [
          { id: "copyFileNames", label: "复制选中文件名", icon: "copy", disabled: batchRunning || booting },
          { id: "copyTitles", label: "复制选中 Mod 名称", icon: "copy", disabled: batchRunning || booting },
          "divider",
        ]
      : [];
    const actionStart = entries.length;
    if (selectedWorkshop.length === 0) {
      if (selectedToggleable.some((m) => !m.enabled)) {
        entries.push({ id: "enable", label: "启用选中", icon: "check", disabled: batchRunning || booting });
      }
      if (selectedToggleable.some((m) => m.enabled)) {
        entries.push({ id: "disable", label: "禁用选中", icon: "close", disabled: batchRunning || booting });
      }
    }
    if (selectedToggleable.length === 0) {
      entries.push({
        id: "transfer",
        label: "转移至根目录",
        icon: "box",
        disabled: batchRunning || booting,
      });
    }
    if (entries.length > actionStart) entries.push("divider");
    if (selectedHasVisible) {
      entries.push({ id: "hide", label: "批量隐藏", icon: "eyeOff", disabled: batchRunning || booting });
    }
    if (selectedHasHidden) {
      entries.push({ id: "show", label: "批量取消隐藏", icon: "eye", disabled: batchRunning || booting });
    }
    entries.push(
      { id: "tags", label: "批量设置标签", icon: "tag", disabled: batchRunning || booting },
      { id: "share", label: "分享物品", icon: "share", disabled: batchRunning || booting },
      "divider",
      { id: "export", label: "导出 ZIP", icon: "export", disabled: exportBusy },
      { id: "move", label: "移动文件", icon: "folder", disabled: batchRunning || booting },
      { id: "delete", label: "批量删除", icon: "trash", tone: "danger", disabled: batchRunning || booting },
    );
    return entries;
  }

  /** 批量菜单分发：右键菜单与底部「更多操作」共用，先把两个菜单都关掉 */
  function handleBatchMenuSelect(id: string) {
    setContextMenu(null);
    setBatchMenu(null);
    if (id === "enable") void runBatch("enable");
    else if (id === "disable") void runBatch("disable");
    else if (id === "copyFileNames") void copySelectedFileNames();
    else if (id === "copyTitles") void copySelectedTitles();
    else if (id === "transfer") void transferSelected();
    else if (id === "hide") void batchHidden(true);
    else if (id === "show") void batchHidden(false);
    else if (id === "tags") setBatchTagOpen(true);
    else if (id === "share") void shareSelected();
    else if (id === "export") setExportOpen(true);
    else if (id === "move") void moveSelected();
    else if (id === "delete") setBatchDeleteOpen(true);
  }

  /** 复制选中行的文件名：按列表当前顺序换行拼接 */
  async function copySelectedFileNames() {
    if (selectedMods.length === 0) {
      onNotify("请先选中 Mod");
      return;
    }
    const text = selectedMods.map((m) => m.fileName).join("\n");
    try {
      await writeClipboardText(text);
      onNotify(`已复制 ${selectedMods.length} 个文件名`);
    } catch (e) {
      onNotify("复制失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** 复制选中行的 Mod 名称：标题缺失时退回文件名，按列表当前顺序换行拼接 */
  async function copySelectedTitles() {
    if (selectedMods.length === 0) {
      onNotify("请先选中 Mod");
      return;
    }
    const text = selectedMods.map((m) => (m.title || m.fileName).trim()).join("\n");
    try {
      await writeClipboardText(text);
      onNotify(`已复制 ${selectedMods.length} 个 Mod 名称`);
    } catch (e) {
      onNotify("复制失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** 分享选中：把工坊 ID 去重后逗号拼接复制，非工坊文件跳过 */
  async function shareSelected() {
    const ids: string[] = [];
    let missing = 0;
    for (const mod of selectedMods) {
      const id = mod.fileName.replace(/\.vpk$/i, "");
      if (!/^\d{5,20}$/.test(id)) {
        missing++;
        continue;
      }
      if (!ids.includes(id)) ids.push(id);
    }
    if (ids.length === 0) {
      onNotify(`选中的 ${missing} 个 Mod 都没有工坊 ID`);
      return;
    }
    try {
      await writeClipboardText(ids.join(","));
      onNotify(
        missing > 0
          ? `已复制 ${ids.length} 个工坊 ID，跳过 ${missing} 个无 ID 文件`
          : `已复制 ${ids.length} 个工坊 ID`,
      );
    } catch (e) {
      onNotify("复制失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** 批量转移创意工坊 Mod 到根目录 */
  async function transferSelected() {
    const targets = selectedWorkshop;
    if (targets.length === 0) {
      onNotify("所选文件中没有创意工坊 Mod");
      return;
    }
    setBatchRunning(true);
    let ok = 0;
    const errors: string[] = [];
    for (const mod of targets) {
      try {
        await transferMod(mod.fileName);
        ok++;
      } catch (e) {
        errors.push(`${mod.fileName}：${e instanceof Error ? e.message : String(e)}`);
      }
    }
    setBatchRunning(false);
    onNotify(
      errors.length === 0
        ? `已转移 ${ok} 个创意工坊 Mod 到根目录`
        : `转移完成：成功 ${ok}，失败 ${errors.length}`,
    );
    if (errors.length > 0) console.error("批量转移失败详情:", errors);
    await refresh();
  }

  /** 批量隐藏/取消隐藏：只写数据库标记，不改文件名 */
  async function batchHidden(hidden: boolean) {
    const targets = selectedMods.filter((m) => m.hidden !== hidden);
    if (targets.length === 0) {
      onNotify(hidden ? "所选 Mod 已全部隐藏" : "所选 Mod 没有处于隐藏状态");
      return;
    }
    setBatchRunning(true);
    setMods((prev) =>
      prev
        ? prev.map((m) => (selected.has(m.filePath) ? { ...m, hidden } : m))
        : prev,
    );
    let ok = 0;
    const errors: string[] = [];
    for (const mod of targets) {
      try {
        await setModHidden(mod.fileName, hidden);
        ok++;
      } catch (e) {
        errors.push(`${mod.fileName}：${e instanceof Error ? e.message : String(e)}`);
      }
    }
    setBatchRunning(false);
    onNotify(
      errors.length === 0
        ? `已${hidden ? "隐藏" : "取消隐藏"} ${ok} 个 Mod`
        : `完成：成功 ${ok}，失败 ${errors.length}`,
    );
    if (errors.length > 0) {
      console.error("批量隐藏失败详情:", errors);
      void refresh(true);
    }
  }

  /** 批量设置标签：逐条写入标签索引，保持未改动维度的原值 */
  async function submitBatchTags(
    primaryMode: BatchPrimaryMode,
    primaryTag: string,
    secondaryMode: BatchSecondaryMode,
    secondaryTags: string[],
  ) {
    const targets = selectedMods;
    if (targets.length === 0) return;
    setBatchTagBusy(true);
    let ok = 0;
    const errors: string[] = [];
    // 乐观更新：先改界面，后续按条失败时整表静默刷新纠正
    setMods((prev) =>
      prev
        ? prev.map((m) => {
            if (!selected.has(m.filePath)) return m;
            const nextPrimary = primaryMode === "set" ? primaryTag : m.primaryTag;
            let nextSecondary = m.secondaryTags;
            if (secondaryMode === "set") nextSecondary = secondaryTags;
            else if (secondaryMode === "append") {
              nextSecondary = [...m.secondaryTags];
              secondaryTags.forEach((tag) => {
                if (!nextSecondary.includes(tag)) nextSecondary.push(tag);
              });
            }
            return { ...m, primaryTag: nextPrimary, secondaryTags: nextSecondary };
          })
        : prev,
    );
    for (const mod of targets) {
      const nextPrimary = primaryMode === "set" ? primaryTag : mod.primaryTag;
      let nextSecondary = mod.secondaryTags;
      if (secondaryMode === "set") nextSecondary = secondaryTags;
      else if (secondaryMode === "append") {
        nextSecondary = [...mod.secondaryTags];
        secondaryTags.forEach((tag) => {
          if (!nextSecondary.includes(tag)) nextSecondary.push(tag);
        });
      }
      try {
        await setTags(mod.fileName, nextPrimary, nextSecondary);
        ok++;
      } catch (e) {
        errors.push(`${mod.fileName}：${e instanceof Error ? e.message : String(e)}`);
      }
    }
    setBatchTagBusy(false);
    setBatchTagOpen(false);
    onNotify(
      errors.length === 0
        ? `已更新 ${ok} 个 Mod 的标签`
        : `完成：成功 ${ok}，失败 ${errors.length}`,
    );
    if (errors.length > 0) {
      console.error("批量设置标签失败详情:", errors);
      void refresh(true);
    }
  }

  /** 导出 ZIP：选项确认后弹保存对话框，再交给后端打包，执行期间显示实时进度 */
  async function submitExport(includeExtra: boolean, renameToTitle: boolean) {
    const targets = selectedMods;
    if (targets.length === 0) return;
    if (!("__TAURI_INTERNALS__" in window)) {
      onNotify("导出需要在桌面应用中使用");
      return;
    }
    try {
      const outputPath = await save({
        title: "导出 ZIP",
        defaultPath: "mods_export.zip",
        filters: [{ name: "ZIP 文件", extensions: ["zip"] }],
      });
      if (!outputPath) return;
      setExportBusy(true);
      const result = await exportZip(
        targets.map((m) => m.fileName),
        outputPath,
        includeExtra,
        renameToTitle,
      );
      setExportOpen(false);
      onNotify(`导出完成：${result.exportedFiles}/${result.totalFiles} 个 → ${result.outputPath}`);
    } catch (e) {
      setExportOpen(false);
      onNotify("导出失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setExportBusy(false);
    }
  }

  /** 移动文件：选择目标目录后移出 addons，游戏不再加载 */
  async function moveSelected() {
    const targets = selectedMods;
    if (targets.length === 0) return;
    if (!("__TAURI_INTERNALS__" in window)) {
      onNotify("移动文件需要在桌面应用中使用");
      return;
    }
    try {
      const targetDir = await open({
        directory: true,
        multiple: false,
        title: `选择 ${targets.length} 个 Mod 的存放位置`,
      });
      if (!targetDir || typeof targetDir !== "string") return;
      setBatchRunning(true);
      const result = await moveMods(targets.map((m) => m.fileName), targetDir);
      setBatchRunning(false);
      clearSelection();
      onNotify(
        result.failCount === 0
          ? `已移动 ${result.successCount} 个 Mod 到 ${targetDir}`
          : `移动完成：成功 ${result.successCount}，失败 ${result.failCount}`,
      );
      if (result.failCount > 0) console.error("移动失败详情:", result.errors);
      await refresh();
    } catch (e) {
      setBatchRunning(false);
      onNotify("移动失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** 批量删除：确认后逐个调用单个删除接口 */
  async function confirmBatchDelete() {
    const targets = selectedMods;
    if (targets.length === 0) return;
    setDeleteBusy(true);
    let ok = 0;
    const errors: string[] = [];
    for (const mod of targets) {
      try {
        await deleteMod(mod.fileName);
        ok++;
      } catch (e) {
        errors.push(`${mod.fileName}：${e instanceof Error ? e.message : String(e)}`);
      }
    }
    setDeleteBusy(false);
    setBatchDeleteOpen(false);
    clearSelection();
    onNotify(
      errors.length === 0
        ? `已移入回收站 ${ok} 个 Mod`
        : `移入回收站完成：成功 ${ok}，失败 ${errors.length}`,
    );
    if (errors.length > 0) console.error("批量删除失败详情:", errors);
    await refresh();
  }

  const showTable = filtered.length > 0;
  const hasSelection = selected.size > 0;
  // 拖拽框选期间先不显示操作浮层：避免浮层挡住指针路径，选完再淡入
  const marqueeDragging = marquee !== null;
  const showBatchBar = hasSelection && !marqueeDragging;

  // 是否处于筛选态：用于在筛选条末尾展示「命中 / 总数」，未筛选时只显示总数
  const filtering =
    search.trim() !== "" ||
    ownerFilter !== "" ||
    statusFilter !== "" ||
    primaryFilter !== "" ||
    secondaryFilters.length > 0;

  return (
    <>
      <Panel className="relative h-full">
        <PanelHeader
          title="Mod 列表"
          meta={
            mods && (
              <span className="flex h-[18px] items-center gap-2.5 whitespace-nowrap">
                <span className="flex items-center gap-1.5">
                  <span className="status-dot text-[var(--ok)]" />
                  {stats.enabled} 启用
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="status-dot text-[var(--text-faint)]" />
                  {stats.total - stats.enabled} 禁用
                </span>
                <span className="text-faint/60">|</span>
                <span>共 {stats.total} · {formatSize(stats.totalBytes)}</span>
                {hiddenCount > 0 && <span>{hiddenCount} 隐藏</span>}
                {/* 筛选命中数：与总数并列，一眼看出筛选效果 */}
                {filtering && (
                  <span className="text-[var(--accent)]">
                    命中 <span className="font-mono">{filtered.length}</span>
                  </span>
                )}
              </span>
            )
          }
          actions={
            <>
              {loading && mods !== null && (
                <span className="mr-1 flex items-center gap-1.5 text-[11px] text-faint">
                  <Icon name="refresh" size={12} className="animate-spin" />
                  同步中
                </span>
              )}
              {/* 列表顺序：只改变展示顺序，不修改 addonlist；与右侧加载顺序编辑器区分 */}
              <FilterSelect
                value={sortMode}
                onChange={(value) => setPrefs({ modSortMode: value })}
                icon="sort"
                label={SORT_OPTIONS.find((option) => option.value === sortMode)?.label ?? "列表顺序"}
                title="列表顺序"
                active={false}
                options={SORT_OPTIONS}
              />
              <GlassButton
                size="sm"
                onClick={() => setPrefs({ modSortAsc: !sortAsc })}
                title={sortAsc ? "当前正序，点击切换为倒序" : "当前倒序，点击切换为正序"}
              >
                <Icon name="sort" size={13} className={sortAsc ? undefined : "rotate-180"} />
                {sortAsc ? "正序" : "倒序"}
              </GlassButton>
              <GlassButton
                size="sm"
                onClick={() => {
                  setLoadOrderFocus(null);
                  setLoadOrderOpen(true);
                }}
                disabled={booting || !mods || mods.length === 0}
                title="编辑 addonlist.txt 加载顺序"
              >
                <Icon name="layers" size={13} />
                加载顺序
              </GlassButton>
              <GlassButton size="sm" onClick={onImportFiles} disabled={booting}>
                <Icon name="import" size={13} />
                导入
              </GlassButton>
              <GlassButton size="sm" onClick={() => refresh()} disabled={loading || booting}>
                <Icon name="refresh" size={13} />
                {loading ? "刷新中…" : "刷新"}
              </GlassButton>
            </>
          }
        />

        {/* 筛选条：搜索 + 归属 + 一级标签 + 二级标签 + 状态，全部收进一行，
            下拉式筛选替掉分段控件以节省横向空间 */}
        <div className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-2.5">
          {/* 搜索框可一直压缩：窗口变窄时先牺牲它，保证右侧筛选器始终完整可见；超宽窗口（2xl）封顶不被拉长 */}
          <div className="relative min-w-0 flex-1 2xl:max-w-[560px]">
            <Icon
              name="search"
              size={13}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint"
            />
            <input
              className="field pl-8"
              placeholder="搜索文件名 / 标题 / 标签…"
              value={search}
              onChange={(e) => setSearch(e.currentTarget.value)}
            />
          </div>
          {/* 归属筛选：与表格「归属」列一一对应，本地含 disabled */}
          <FilterSelect
            value={ownerFilter}
            onChange={(value) => {
              setOwnerFilter(value);
              // 归属变了，二级标签候选也随之变化，清掉旧选择避免出现空结果
              setSecondaryFilters([]);
            }}
            icon="folder"
            label={
              ownerFilter === "local" ? "本地" : ownerFilter === "workshop" ? "创意工坊" : "全部来源"
            }
            title="归属"
            options={[
              { value: "", label: "全部来源" },
              { value: "local", label: "本地" },
              { value: "workshop", label: "创意工坊" },
            ]}
          />
          <FilterSelect
            value={primaryFilter}
            onChange={(value) => {
              setPrimaryFilter(value);
              setSecondaryFilters([]);
            }}
            icon="tag"
            label={primaryFilter || "全部标签"}
            title="一级标签"
            options={[
              { value: "", label: "全部标签" },
              ...PRIMARY_TAGS.map((tag) => ({ value: tag, label: tag })),
            ]}
          />
          <MultiTagSelect
            options={secondaryOptions}
            selected={secondaryFilters}
            onChange={setSecondaryFilters}
            placeholder="二级标签"
            title="二级标签"
            width={110}
          />
          <FilterSelect
            value={statusFilter}
            onChange={(value) => setStatusFilter(value)}
            icon="power"
            label={
              statusFilter === "enabled" ? "启用" : statusFilter === "disabled" ? "禁用" : "全部状态"
            }
            title="状态"
            options={[
              { value: "", label: "全部状态" },
              { value: "enabled", label: "启用" },
              { value: "disabled", label: "禁用" },
            ]}
          />
          <Switch
            checked={showHidden}
            onChange={setShowHidden}
            label="显示隐藏"
            title={
              hiddenCount > 0
                ? showHidden
                  ? `已显示 ${hiddenCount} 个隐藏的 Mod，点击收起`
                  : `显示已隐藏的 Mod（${hiddenCount} 个）`
                : "当前没有隐藏的 Mod"
            }
          />
          {/* 勾选列隐藏时，表头没有全选框；在筛选条末尾补一个全选入口，作用于当前筛选结果。
              与右侧箭头合成一组：左侧直接全选/取消全选，右侧展开按来源选择 */}
          {!showSelection && (
            <div
              className={cx(
                "flex shrink-0 items-center overflow-hidden rounded-[9px] border",
                allFilteredSelected
                  ? "border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-[var(--accent-soft)]"
                  : "border-line bg-[var(--card-bg-soft)]",
              )}
            >
              <button
                type="button"
                className={cx(
                  "flex h-[30px] items-center gap-1.5 px-2.5 text-[11.5px] transition-colors",
                  allFilteredSelected
                    ? "text-[var(--accent)] hover:bg-[color-mix(in_srgb,var(--accent)_10%,transparent)]"
                    : "text-dim hover:text-ink",
                  "disabled:pointer-events-none disabled:opacity-45",
                )}
                onClick={toggleSelectAll}
                disabled={filtered.length === 0}
                title={
                  allFilteredSelected
                    ? `取消全选（${filtered.length} 个）`
                    : `全选当前筛选结果（${filtered.length} 个）`
                }
                aria-label={allFilteredSelected ? "取消全选当前筛选结果" : "全选当前筛选结果"}
              >
                <Icon name={allFilteredSelected ? "close" : "check"} size={13} />
                <span className="hidden lg:inline">{allFilteredSelected ? "取消全选" : "全选"}</span>
              </button>
              <span className="h-4 w-px shrink-0 bg-[var(--border)]" aria-hidden="true" />
              <button
                ref={selectScopeRef}
                type="button"
                className={cx(
                  "flex h-[30px] w-6 items-center justify-center transition-colors",
                  allFilteredSelected
                    ? "text-[var(--accent)] hover:bg-[color-mix(in_srgb,var(--accent)_10%,transparent)]"
                    : "text-dim hover:bg-[var(--card-bg-soft)] hover:text-ink",
                  "disabled:pointer-events-none disabled:opacity-45",
                )}
                onClick={() => {
                  const rect = selectScopeRef.current?.getBoundingClientRect();
                  if (!rect) return;
                  setSelectMenu((prev) => (prev ? null : { x: rect.left, y: rect.bottom + 6 }));
                }}
                disabled={filtered.length === 0}
                aria-haspopup="menu"
                aria-expanded={selectMenu !== null}
                title="按来源选择 Mod"
                aria-label="按来源选择 Mod"
              >
                <Icon name="chevron" size={11} className="rotate-90 opacity-70" />
              </button>
            </div>
          )}
        </div>

        {/* 批量操作条由下方 portal 渲染到 body：避开 Panel 的 backdrop root，保证真实毛玻璃 */}
        {/* 表格区：唯一滚动容器；表头 sticky 由 .data-table 保证。
            relative 是选框定位的依据，选框坐标按容器内容坐标系计算 */}
        <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-auto">
          {marquee && <div className="marquee-box" style={marquee} />}
          {mods === null && <SkeletonTable showSelection={showSelection} nameColWidth={nameColWidth} />}

          {mods !== null && mods.length === 0 && (
            <EmptyState
              icon="grid"
              title="目录下没有 .vpk 文件"
              desc="把 Mod 文件拖进窗口，或放到游戏目录的 addons 目录后点刷新。支持 .vpk 与 .zip 自动解压。"
              action={
                <GlassButton size="sm" onClick={onImportFiles} disabled={booting}>
                  <Icon name="import" size={13} />
                  导入文件
                </GlassButton>
              }
            />
          )}

          {mods !== null && mods.length > 0 && filtered.length === 0 && (
            <EmptyState
              icon="search"
              title="没有符合筛选条件的 Mod"
              desc="换个关键词，或切回「全部」标签。"
              action={
                <GlassButton
                  size="sm"
                  onClick={() => {
                    setSearch("");
                    setOwnerFilter("");
                    setStatusFilter("");
                    setPrimaryFilter("");
                    setSecondaryFilters([]);
                  }}
                >
                  清除筛选
                </GlassButton>
              }
            />
          )}

          {showTable && (
            <table className="data-table">
              {/* 列宽用固定 px：文件名列不设宽，自动吃掉剩余空间；
                  其余列按最长的实际内容定宽，960 宽的窗口下也不会溢出 */}
              <colgroup>
                {showSelection && <col className="w-8" />}
                <col style={nameColWidth ? { width: nameColWidth } : undefined} />
                <col className="w-[72px]" />
                {/* 二级标签不设宽：吃掉文件名列封顶后剩余的宽度 */}
                <col />
                <col className="w-[76px]" />
                <col className="w-[76px]" />
                <col className="w-[76px]" />
                <col className="w-[86px]" />
                <col className="w-[134px]" />
              </colgroup>
              <thead>
                <tr>
                  {showSelection && (
                    <th className="col-select">
                      <CheckBox
                        checked={allFilteredSelected}
                        indeterminate={someFilteredSelected}
                        onChange={toggleSelectAll}
                        title={
                          allFilteredSelected
                            ? "取消全选"
                            : `全选当前筛选结果（${filtered.length} 个）`
                        }
                        aria-label="全选当前筛选结果"
                      />
                    </th>
                  )}
                  <th className={cx(showSelection && "with-select", "col-first")}>文件名</th>
                  <th>一级标签</th>
                  <th>二级标签</th>
                  <th className="text-right">大小</th>
                  <th className="text-right">文件数</th>
                  <th>归属</th>
                  <th>状态</th>
                  <th className="pr-4 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((mod) => {
                  // 选中键用完整路径：同名文件可能同时存在于 disabled 与 workshop，用文件名会互相吞掉
                  const rowKey = mod.filePath;
                  const isSelected = selected.has(rowKey);
                  return (
                    <tr
                      key={rowKey}
                      data-row-key={rowKey}
                      onContextMenu={(event) => handleRowContextMenu(event, mod)}
                      className={cx(
                        mod.hidden
                          ? "opacity-55"
                          : mod.disabled && mod.location !== "workshop" && "opacity-70",
                        isSelected && "row-selected",
                      )}
                    >
                      {showSelection && (
                        <td className="col-select">
                          <CheckBox
                            checked={isSelected}
                            onChange={() => toggleSelect(rowKey)}
                            aria-label={`选择 ${mod.fileName}`}
                          />
                        </td>
                      )}
                      <td
                        className={cx("name col-first", showSelection && "with-select")}
                        {...nameCard.bind(modCardContent(mod))}
                      >
                        <div className="flex min-w-0 flex-col">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate text-[12.5px] font-medium text-ink">
                              <HighlightText text={mod.title || mod.fileName} query={search} />
                            </span>
                            {mod.hidden && (
                              <span className="shrink-0 rounded-[4px] border border-line px-1 py-px text-[9.5px] leading-none text-faint">
                                已隐藏
                              </span>
                            )}
                            {mod.hasUpdate && (
                              <span className="shrink-0 rounded-[4px] border border-[color-mix(in_srgb,var(--warn)_38%,transparent)] bg-[color-mix(in_srgb,var(--warn)_12%,transparent)] px-1 py-px text-[9.5px] leading-none text-[var(--warn)]">
                                可更新
                              </span>
                            )}
                          </div>
                          {mod.title && (
                            <span className="truncate font-mono text-[10.5px] text-faint">
                              <HighlightText text={mod.fileName} query={search} />
                            </span>
                          )}
                        </div>
                      </td>
                    <td>
                      {mod.primaryTag ? (
                        <span className={cx("chip", PRIMARY_CHIP[mod.primaryTag] ?? "chip-other")}>
                          {mod.primaryTag}
                        </span>
                      ) : (
                        <span className="text-faint">—</span>
                      )}
                    </td>
                    <td>
                      {mod.secondaryTags.length === 0 ? (
                        <span className="text-faint">—</span>
                      ) : (
                        // 整组都可悬停：首标签常被截断，悬停能看全
                        <span
                          className="tag-cell"
                          // 仅多标签时进入 Tab 序列，避免整表几十个单元格都成为焦点
                          tabIndex={mod.secondaryTags.length > 1 ? 0 : undefined}
                          aria-label={`二级标签：${mod.secondaryTags.join("、")}`}
                          onMouseEnter={(e) => openTagPreview(e, mod.secondaryTags)}
                          onMouseLeave={closeTagPreview}
                          onFocus={(e) => openTagPreview(e, mod.secondaryTags)}
                          onBlur={closeTagPreview}
                        >
                          <span className="chip chip-tag min-w-0 truncate">{mod.secondaryTags[0]}</span>
                          {mod.secondaryTags.length > 1 && (
                            <span className="tag-more">+{mod.secondaryTags.length - 1}</span>
                          )}
                        </span>
                      )}
                    </td>
                    <td className="num">{formatSize(mod.sizeBytes)}</td>
                    <td className="num">
                      {mod.fileCount < 0 ? (
                        <button
                          type="button"
                          className="badge badge-warn badge-action"
                          onClick={() => setParseFailTarget(mod)}
                          title="查看解析失败原因"
                          aria-label={`查看 ${mod.fileName} 的解析失败原因`}
                        >
                          解析失败
                        </button>
                      ) : (
                        mod.fileCount
                      )}
                    </td>
                    <td>
                      {mod.location === "workshop" ? (
                        <span className="badge badge-violet" title="文件位于 addons/workshop">
                          创意工坊
                        </span>
                      ) : (
                        <span className="badge badge-local" title="文件位于 addons 根目录或 disabled 子目录">
                          本地
                        </span>
                      )}
                    </td>
                    <td>
                      {/* 工坊 Mod 由游戏直接加载，属于启用中；只是本工具不提供启停 */}
                      <span
                        className={cx("badge", mod.disabled ? "badge-off" : "badge-ok")}
                        title={
                          mod.location === "workshop"
                            ? "工坊 Mod 由游戏加载，需先转移到 addons 根目录才能启停"
                            : undefined
                        }
                      >
                        <span className="status-dot" />
                        {mod.disabled ? "禁用" : "启用"}
                      </span>
                    </td>
                    <td className="pr-4">
                      <div className="flex items-center justify-end gap-1">
                        <RowAction
                          onClick={() => setDetailFile(mod.fileName)}
                          disabled={booting}
                          title="查看详情"
                          aria-label={`查看 ${mod.fileName} 的详情`}
                          className="px-1.5"
                        >
                          详情
                        </RowAction>
                        <RowAction
                          variant={mod.location === "workshop" ? "ghost" : mod.enabled ? "ghost" : "glass"}
                          onClick={() => {
                            if (mod.location === "workshop") void transfer(mod);
                            else void toggle(mod);
                          }}
                          disabled={
                            booting
                            || toggling === mod.fileName
                            || transferring === mod.fileName
                          }
                          title={mod.location === "workshop" ? "转到 addons 根目录后即可启用/禁用" : undefined}
                        >
                          {transferring === mod.fileName
                            ? "转移中…"
                            : toggling === mod.fileName
                              ? "处理中…"
                              : mod.location === "workshop"
                                ? "转移"
                                : mod.enabled
                                  ? "禁用"
                                  : "启用"}
                        </RowAction>
                        <RowAction
                          icon="more"
                          onClick={(e) => openRowMenu(e, mod)}
                          disabled={booting || unpackingFile === mod.fileName || hidingFile === mod.fileName}
                          title={unpackingFile === mod.fileName ? "解包中…" : "更多操作"}
                          aria-label={`打开 ${mod.fileName} 的更多操作`}
                          className="px-1.5"
                        />
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {/* 底部留白：批量操作浮层出现时不会永久压住最后一行，滚动到底也能把内容露出来 */}
          <div className="h-14" aria-hidden="true" />
        </div>
      </Panel>

      {/* 批量操作条：portal 到 body + fixed 定位，父级 Panel 的 backdrop-filter 不会挡住这里的模糊；
          只在 Mod 库页可见时渲染，避免切页后浮层继续覆盖其他页面 */}
      {active &&
        barPos &&
        createPortal(
          <div
            className="pointer-events-none fixed z-30 flex justify-center"
            style={{ left: barPos.left, right: barPos.right, bottom: barPos.bottom }}
            aria-hidden={!showBatchBar}
          >
            <div
              className={cx(
                "transition-[opacity,translate] duration-200 ease-out",
                showBatchBar ? "translate-y-0 opacity-100" : "translate-y-2 opacity-0",
              )}
            >
              <div
                className={cx(
                  "glass-toolbar flex max-w-[min(100%,720px)] flex-wrap items-center gap-2.5 rounded-[16px] px-3.5 py-2",
                  showBatchBar ? "pointer-events-auto" : "pointer-events-none",
                )}
              >
                <span className="flex shrink-0 items-center gap-1.5">
                  <span className="status-dot text-[var(--accent)]" />
                  <strong className="text-[12px] font-semibold text-[var(--accent)]">
                    已选 {selected.size}
                  </strong>
                </span>
                <span className="hidden shrink-0 text-[11px] whitespace-nowrap text-faint sm:inline">
                  （当前筛选 {filteredSelected.length}）
                </span>
                <span className="hidden shrink-0 text-[10.5px] whitespace-nowrap text-faint/80 xl:inline">
                  Shift 连选 · Ctrl 反选 · 拖拽框选
                </span>
                <span className="hidden h-4 w-px shrink-0 bg-[var(--border)] md:block" />
                <div className="flex shrink-0 items-center gap-1.5">
                  <RowAction
                    onClick={() => runBatch("enable")}
                    disabled={batchRunning || booting || selectedWorkshop.length > 0}
                    title={
                      selectedWorkshop.length > 0
                        ? "选中集含创意工坊 Mod，请先转移或只选本地 Mod"
                        : undefined
                    }
                    tabIndex={showBatchBar ? 0 : -1}
                  >
                    批量启用
                  </RowAction>
                  <RowAction
                    onClick={() => runBatch("disable")}
                    disabled={batchRunning || booting || selectedWorkshop.length > 0}
                    title={
                      selectedWorkshop.length > 0
                        ? "选中集含创意工坊 Mod，请先转移或只选本地 Mod"
                        : undefined
                    }
                    tabIndex={showBatchBar ? 0 : -1}
                  >
                    批量禁用
                  </RowAction>
                  <RowAction
                    icon="close"
                    onClick={clearSelection}
                    disabled={batchRunning}
                    tabIndex={showBatchBar ? 0 : -1}
                  >
                    取消选择
                  </RowAction>
                  {/* 更多操作：把右键菜单的批量动作搬到常驻浮层，避免用户必须右键才能找到 */}
                  <RowAction
                    icon="more"
                    onClick={(e) => {
                      // y 传按钮上沿：菜单以它为底边向上展开，避免压住底部操作条
                      const rect = e.currentTarget.getBoundingClientRect();
                      setBatchMenu({ x: rect.right - 208, y: rect.top });
                    }}
                    disabled={batchRunning || booting}
                    title="更多批量操作"
                    aria-label="更多批量操作"
                    tabIndex={showBatchBar ? 0 : -1}
                    className="px-1.5"
                  />
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* 名称悬浮卡片：portal 到 body，避免被表格滚动容器裁掉 */}
      {nameCard.node}

      {/* 标签悬浮预览：portal 到 body，避免被表格滚动容器裁切；
          pointer-events:none 保证它不会挡住鼠标导致抖动 */}
      {tagPreview &&
        createPortal(
          <div
            className="tag-pop"
            data-placement={tagPreview.placement}
            role="tooltip"
            style={{
              left: Math.min(Math.max(8, tagPreview.left), Math.max(8, window.innerWidth - 316)),
              top: tagPreview.top,
            }}
          >
            <span className="tag-pop-title">共 {tagPreview.tags.length} 个标签</span>
            <span className="flex max-w-[280px] flex-wrap gap-1">
              {tagPreview.tags.map((tag) => (
                <span key={tag} className="chip chip-tag">
                  {tag}
                </span>
              ))}
            </span>
          </div>,
          document.body,
        )}

      {/* 行内更多操作菜单：portal 到 body，避开表格裁切与 Panel 的 backdrop root */}
      {rowMenu && (
        <RowMoreMenu
          anchor={{ top: rowMenu.top, bottom: rowMenu.bottom, right: rowMenu.right }}
          items={[
            { id: "detail", label: "详情", icon: "info" },
            { id: "content", label: "浏览内容", icon: "folder" },
            { id: "weaponPreview", label: "预览Mod模型", icon: "box" },
            // 工坊行补充原项目的两个入口：跳转页面与复制工坊 ID
            ...(rowMenu.mod.location === "workshop"
              ? [
                  { id: "workshop", label: "跳转工坊", icon: "external" as const },
                  { id: "share", label: "分享物品", icon: "share" as const },
                ]
              : []),
            { id: "tags", label: "设置标签", icon: "tag" },
            {
              id: "rename",
              label: "重命名",
              icon: "edit",
              // 工坊文件名含工坊 ID，改名会让游戏无法识别
              disabled: rowMenu.mod.location === "workshop",
            },
            { id: "order", label: "加载顺序", icon: "layers" },
            { id: "unpack", label: "解包", icon: "download" },
            { id: "reveal", label: "打开位置", icon: "folder" },
            {
              id: "hidden",
              label: rowMenu.mod.hidden ? "取消隐藏" : "隐藏",
              icon: rowMenu.mod.hidden ? "eye" : "eyeOff",
              disabled: hidingFile === rowMenu.mod.fileName,
            },
            { id: "delete", label: "删除", icon: "trash", tone: "danger" },
          ]}
          onSelect={handleMenuSelect}
          onClose={() => setRowMenu(null)}
        />
      )}

      {/* 数据行右键菜单：单条与批量共用一套毛玻璃浮层 */}
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          entries={
            contextMenu.mod ? singleMenuEntries(contextMenu.mod) : batchMenuEntries(true)
          }
          onSelect={handleContextMenuSelect}
          onClose={() => setContextMenu(null)}
        />
      )}

      {/* 「选择」下拉：单选式按来源勾选，选中项右侧显示勾号 */}
      {selectMenu && (
        <ContextMenu
          x={selectMenu.x}
          y={selectMenu.y}
          entries={[
            {
              id: "local",
              label: "选中本地 Mod",
              icon: "folder",
              checked: selectScope === "local",
              disabled: !filtered.some((mod) => mod.location !== "workshop"),
            },
            {
              id: "workshop",
              label: "选中创意工坊 Mod",
              icon: "download",
              checked: selectScope === "workshop",
              disabled: !filtered.some((mod) => mod.location === "workshop"),
            },
          ]}
          onSelect={(id) => {
            setSelectMenu(null);
            if (id === "local") selectByScope("local");
            else if (id === "workshop") selectByScope("workshop");
          }}
          onClose={() => setSelectMenu(null)}
        />
      )}

      {/* 底部「更多操作」菜单：与右键批量菜单同一份条目，从操作条按钮上方向上展开 */}
      {batchMenu && (
        <ContextMenu
          x={batchMenu.x}
          y={batchMenu.y}
          placement="up"
          entries={batchMenuEntries()}
          onSelect={handleBatchMenuSelect}
          onClose={() => setBatchMenu(null)}
        />
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="删除 Mod"
          message={
            <>
              确定删除{" "}
              <span className="font-mono text-ink">{deleteTarget.fileName}</span>
              ？文件会移入回收站，可随时恢复。
            </>
          }
          details={[
            "标签、隐藏状态与 addonlist 加载顺序条目会一并记录，恢复时自动还原",
            deleteTarget.location === "workshop"
              ? "这是创意工坊文件：Steam 仍订阅时可能自动重新下载"
              : "删除后游戏下次启动不会再加载该 Mod",
          ]}
          confirmText="删除"
          tone="danger"
          icon="trash"
          busy={deleteBusy}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void confirmDelete()}
        />
      )}

      {renameTarget && (
        <PromptDialog
          title="重命名 Mod"
          subtitle={renameTarget.fileName}
          label="新文件名"
          defaultValue={renameTarget.fileName}
          icon="edit"
          hint="需保留 .vpk 扩展名；标签、隐藏状态与加载顺序会同步跟随。工坊 Mod 不允许重命名。"
          emptyMessage="请输入新文件名"
          confirmText="重命名"
          busy={renameBusy}
          onCancel={() => setRenameTarget(null)}
          onConfirm={(value) => void submitRename(value)}
        />
      )}

      {parseFailTarget && (
        <ParseFailDialog mod={parseFailTarget} onClose={() => setParseFailTarget(null)} />
      )}

      {batchDeleteOpen && (
        <ConfirmDialog
          title="批量删除 Mod"
          message={`确定删除选中的 ${selectedMods.length} 个 Mod？文件会移入回收站，可随时恢复。`}
          details={[
            "标签、隐藏状态与 addonlist 加载顺序条目会一并记录，恢复时自动还原",
            `其中 ${selectedWorkshop.length} 个是创意工坊文件，Steam 仍订阅时可能自动重新下载`,
          ]}
          confirmText="删除"
          tone="danger"
          icon="trash"
          busy={deleteBusy}
          onCancel={() => setBatchDeleteOpen(false)}
          onConfirm={() => void confirmBatchDelete()}
        />
      )}

      {batchTagOpen && (
        <BatchTagDialog
          count={selectedMods.length}
          primaryOptions={PRIMARY_TAGS}
          busy={batchTagBusy}
          onClose={() => setBatchTagOpen(false)}
          onSubmit={(primaryMode, primaryTag, secondaryMode, secondaryTags) =>
            void submitBatchTags(primaryMode, primaryTag, secondaryMode, secondaryTags)
          }
        />
      )}

      {exportOpen && (
        <ExportZipDialog
          count={selectedMods.length}
          busy={exportBusy}
          progress={exportProgress}
          onClose={() => {
            // 导出执行中不允许关闭弹窗，避免丢失进度反馈
            if (exportBusy) return;
            setExportOpen(false);
          }}
          onConfirm={(includeExtra, renameToTitle) => void submitExport(includeExtra, renameToTitle)}
        />
      )}

      {editing && (
        <Modal
          title="设置标签"
          subtitle={editing.fileName}
          size="sm"
          onClose={() => !saving && setEditing(null)}
          dismissable={!saving}
          footer={
            <>
              <GlassButton size="sm" variant="danger" onClick={() => saveEdit(true)} disabled={saving}>
                清除标签
              </GlassButton>
              <div className="flex-1" />
              <GlassButton size="sm" variant="ghost" onClick={() => setEditing(null)} disabled={saving}>
                取消
              </GlassButton>
              <GlassButton size="sm" variant="primary" onClick={() => saveEdit()} disabled={saving}>
                {saving ? "保存中…" : "保存"}
              </GlassButton>
            </>
          }
        >
          <ModalField label="一级标签" hint="留空表示由 VPK 内容自动识别">
            <select
              className="field"
              value={editing.primaryTag}
              onChange={(e) => setEditing({ ...editing, primaryTag: e.currentTarget.value })}
            >
              <option value="">无 / 自动识别</option>
              {PRIMARY_TAGS.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </ModalField>
          <ModalField label="二级标签" hint="多个用空格分隔，如：Ellis 写实包">
            <input
              className="field"
              value={editing.secondaryText}
              placeholder="Ellis 写实包"
              onChange={(e) => setEditing({ ...editing, secondaryText: e.currentTarget.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter") saveEdit();
                if (e.key === "Escape") setEditing(null);
              }}
            />
          </ModalField>
          <p className="rounded-[10px] border border-line bg-[var(--card-bg-soft)] px-3 py-2 text-[11px] leading-relaxed text-faint">
            标签保存在本地数据库（SQLite mod_tag / mod_tag_secondary），不会修改文件名；清除后恢复自动识别。
          </p>
        </Modal>
      )}

      {weaponPreview && (
        <WeaponModelPreviewDialog
          key={weaponPreview.fileName}
          fileName={weaponPreview.fileName}
          title={weaponPreview.title}
          onClose={() => setWeaponPreview(null)}
          onOpenVpk={
            onOpenVpk
              ? () => {
                  const mod = weaponPreview;
                  setWeaponPreview(null);
                  onOpenVpk(mod.fileName, mod.title);
                }
              : undefined
          }
        />
      )}

      {detailFile && (
        <ModDetailDialog
          key={detailFile}
          fileName={detailFile}
          onClose={() => setDetailFile(null)}
          onOpenContent={(title) => {
            const file = detailFile;
            setDetailFile(null);
            onOpenVpk(file, title);
          }}
        />
      )}

      {loadOrderOpen && (
        <LoadOrderDialog
          mods={mods ?? []}
          focusFile={loadOrderFocus}
          onClose={() => {
            setLoadOrderOpen(false);
            setLoadOrderFocus(null);
          }}
          onSaved={() => {
            setLoadOrderOpen(false);
            setLoadOrderFocus(null);
            onNotify("加载顺序已保存");
            // 顺序已写入 addonlist：按当前排序模式重新拉一次，列表立即反映新顺序
            void refresh(true);
          }}
          onNotify={onNotify}
        />
      )}
    </>
  );
}

/** 首屏骨架：与真实行高一致，避免数据到达时列表跳动 */
function SkeletonTable({
  showSelection,
  nameColWidth,
}: {
  showSelection: boolean;
  nameColWidth?: number;
}) {
  return (
    <table className="data-table" aria-busy="true" aria-label="正在加载 Mod 列表">
      <colgroup>
        {showSelection && <col className="w-8" />}
        <col style={nameColWidth ? { width: nameColWidth } : undefined} />
        <col className="w-[72px]" />
        <col />
        <col className="w-[76px]" />
        <col className="w-[76px]" />
        <col className="w-[76px]" />
        <col className="w-[86px]" />
        <col className="w-[134px]" />
      </colgroup>
      <thead>
        <tr>
          {showSelection && <th className="col-select" />}
          <th className={cx("col-first", showSelection && "with-select")}>文件名</th>
          <th>一级标签</th>
          <th>二级标签</th>
          <th className="text-right">大小</th>
          <th className="text-right">文件数</th>
          <th>归属</th>
          <th>状态</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {Array.from({ length: SKELETON_ROWS }).map((_, i) => (
          <tr key={i}>
            {showSelection && (
              <td className="col-select">
                <span className="skeleton mx-auto h-4 w-4 rounded-[4.5px]" />
              </td>
            )}
            <td>
              <div className="flex flex-col gap-1.5">
                <span className="skeleton" style={{ width: `${52 + ((i * 13) % 32)}%` }} />
                <span className="skeleton h-2" style={{ width: `${30 + ((i * 7) % 26)}%` }} />
              </div>
            </td>
            <td>
              <span className="skeleton h-4 w-12 rounded-[6px]" />
            </td>
            <td>
              <span className="skeleton w-[46%]" />
            </td>
            <td>
              <span className="skeleton ml-auto w-10" />
            </td>
            <td>
              <span className="skeleton ml-auto w-6" />
            </td>
            <td>
              <span className="skeleton h-4 w-11 rounded-[5px]" />
            </td>
            <td>
              <span className="skeleton h-4 w-12 rounded-[5px]" />
            </td>
            <td>
              <span className="skeleton ml-auto w-14" />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
