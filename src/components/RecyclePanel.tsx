import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  emptyRecycle,
  formatSize,
  listRecycle,
  planRecycleRestore,
  purgeRecycle,
  restoreRecycle,
  type RecycleConflictStrategy,
  type RecycleItem,
  type RecycleKind,
  type RecycleRestorePlan,
  type RecycleSortMode,
} from "../api";
import { Icon } from "./Icon";
import { GlassButton } from "./GlassButton";
import { FilterSelect } from "./FilterSelect";
import { useHoverCard, type HoverCardContent } from "./HoverCard";
import { useActiveRefresh } from "../lib/useActiveRefresh";
import { RecycleDetailDialog } from "./RecycleDetailDialog";
import { ContextMenu, type ContextMenuEntry } from "./ContextMenu";
import {
  CheckBox,
  ConfirmDialog,
  EmptyState,
  HighlightText,
  Modal,
  ModalField,
  Panel,
  PanelHeader,
  RowAction,
  Segmented,
} from "./ui";
import { cx } from "../lib/cx";
import { writeClipboardText } from "../lib/clipboard";
import { useMarqueeSelect } from "../lib/useMarqueeSelect";
import { useUiPrefs } from "../lib/uiPrefs";
import { matchText, type SearchField } from "../lib/textSearch";
import {
  RECYCLE_KIND_CLASS,
  RECYCLE_KIND_LABEL,
  recycleLocationLabel,
} from "../lib/recycleMeta";

interface Props {
  onNotify: (msg: string) => void;
  /** 恢复完成后通知外层刷新 Mod 列表 */
  onRestored: () => void;
  /** 页面是否可见：页面常驻缓存，切回时需要重新拉一次回收站列表 */
  active?: boolean;
}

/**
 * 可搜字段目录：按条目类型声明，搜索与高亮只遍历对应类型的字段。
 *
 * <p>以后回收站新增类型（如备份、工坊缓存等）时只在这里补一组字段；
 * Record<RecycleKind, …> 会强制新类型补齐配置，匹配与高亮逻辑不用改。
 */
const SEARCH_FIELDS: Record<RecycleKind, SearchField<RecycleItem>[]> = {
  mod: [
    { label: "Mod 名", text: (item) => item.title },
    { label: "文件名", text: (item) => item.originalName },
  ],
  snapshot: [
    { label: "快照名", text: (item) => item.title },
    { label: "快照 ID", text: (item) => item.originalName },
  ],
  backup: [
    { label: "名称", text: (item) => item.title },
    { label: "文件名", text: (item) => item.originalName },
  ],
};

/** 取条目所属类型的可搜字段；未知类型不参与搜索 */
function searchFieldsOf(item: RecycleItem): SearchField<RecycleItem>[] {
  return SEARCH_FIELDS[item.kind] ?? [];
}

/** 搜索框提示：覆盖当前回收站支持的条目类型 */
const SEARCH_PLACEHOLDER = "搜索 Mod 名 / 文件名 / 快照名…";

/** 列表顺序：文件名 / 名称（Mod 名或快照名）/ 创建时间 / 更新时间 */
const SORT_OPTIONS: { value: RecycleSortMode; label: string }[] = [
  { value: "filename", label: "文件名排序" },
  { value: "title", label: "名称排序" },
  { value: "createdAt", label: "创建时间排序" },
  { value: "updatedAt", label: "更新时间排序" },
];

/** 冲突策略选项 */
const STRATEGY_OPTIONS: { value: RecycleConflictStrategy; label: string; hint: string }[] = [
  { value: "skip", label: "跳过冲突项", hint: "只恢复不冲突的条目" },
  { value: "overwrite", label: "覆盖同名文件", hint: "删除目标位置的同名文件后恢复" },
  { value: "rename", label: "改名后恢复", hint: "自动追加 (1)、(2) 避免冲突" },
];

/** 把 ISO 时间转成易读文案 */
function formatTime(value: string): string {
  if (!value) return "—";
  const text = value.replace("T", " ");
  return text.length > 16 ? text.slice(0, 16) : text;
}

/** 名称单元格悬浮卡片内容：类型、原名、原位置、大小、删除时间、完整路径 */
function recycleCardContent(item: RecycleItem): HoverCardContent {
  const title = item.title || item.originalName;
  return {
    icon: item.kind === "snapshot" ? "layers" : "trash",
    title,
    subtitle: item.originalName !== title ? item.originalName : undefined,
    rows: [
      { label: "类型", value: RECYCLE_KIND_LABEL[item.kind] ?? item.kind },
      { label: "原位置", value: recycleLocationLabel(item.kind, item.originalLocation) },
      { label: "大小", value: formatSize(item.sizeBytes) },
      { label: "删除时间", value: formatTime(item.deletedAt) },
      ...(item.corrupt ? [{ label: "状态", value: item.error ?? "条目已损坏" }] : []),
    ],
    footer: item.originalPath,
  };
}

export function RecyclePanel({ onNotify, onRestored, active = true }: Props) {
  const [items, setItems] = useState<RecycleItem[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [kindFilter, setKindFilter] = useState<"" | RecycleKind>("");
  // 搜索词：与类型筛选正交，切换类型时保留关键字
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  // 表格滚动容器：既是框选的定位父级，也是事件源
  const scrollRef = useRef<HTMLDivElement>(null);
  // 与 Mod 库共用「显示勾选框」偏好：关闭后仍可框选，只是不渲染勾选列
  const [prefs, setPrefs] = useUiPrefs();
  const showSelection = prefs.showSelection;
  // 列表顺序保存在界面偏好里：切换页面再回来仍沿用上次选择
  const sortMode = prefs.recycleSortMode;
  const sortAsc = prefs.recycleSortAsc;
  // 名称单元格悬浮卡片：与 Mod 库共用同一套毛玻璃组件
  const nameCard = useHoverCard();

  // 恢复流程：先 plan，再按冲突情况弹窗
  const [restoreTargets, setRestoreTargets] = useState<string[]>([]);
  const [plan, setPlan] = useState<RecycleRestorePlan | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [strategy, setStrategy] = useState<RecycleConflictStrategy>("skip");
  const [customRoot, setCustomRoot] = useState<string | null>(null);
  const [restoreOpen, setRestoreOpen] = useState(false);

  // 彻底删除 / 清空确认
  const [purgeTargets, setPurgeTargets] = useState<string[]>([]);
  const [emptyConfirm, setEmptyConfirm] = useState(false);
  // 详情弹窗：只记条目 ID，详情数据由弹窗自己按需拉取
  const [detailId, setDetailId] = useState<string | null>(null);
  // 右键菜单：item 为 null 表示当前是批量菜单，只展示对选中集有效的动作
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    item: RecycleItem | null;
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setItems(
        await listRecycle(
          kindFilter === "" ? undefined : kindFilter,
          sortMode,
          sortAsc,
        ),
      );
    } catch (e) {
      onNotify("读取回收站失败：" + (e instanceof Error ? e.message : String(e)));
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [kindFilter, onNotify, sortMode, sortAsc]);

  useEffect(() => {
    void load();
  }, [load]);

  // 从其他页面切回回收站时重新拉列表：工坊卸载、Mod 删除都会往回收站新增条目
  useActiveRefresh(active, () => void load());

  // 当前类型范围的全部条目（类型筛选由接口完成）与关键词过滤后的可见条目
  const itemsInScope = useMemo(() => items ?? [], [items]);
  const visible = useMemo(
    () =>
      search.trim()
        ? itemsInScope.filter((item) => matchText(item, search, searchFieldsOf(item)))
        : itemsInScope,
    [itemsInScope, search],
  );

  // 筛选、搜索或刷新后清理已不可见的选中项，保证批量操作只作用于当前看到的数据
  useEffect(() => {
    setSelected((prev) => {
      const alive = new Set(visible.map((item) => item.id));
      const next = new Set([...prev].filter((id) => alive.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [visible]);

  // totals 用于「清空回收站」等全量操作；visibleTotals 用于表头展示当前筛选结果
  const totals = useMemo(() => {
    const bytes = itemsInScope.reduce((sum, item) => sum + (item.sizeBytes || 0), 0);
    return { count: itemsInScope.length, bytes };
  }, [itemsInScope]);

  const visibleTotals = useMemo(() => {
    const bytes = visible.reduce((sum, item) => sum + (item.sizeBytes || 0), 0);
    return { count: visible.length, bytes };
  }, [visible]);

  const allSelected = visible.length > 0 && visible.every((item) => selected.has(item.id));

  // 与 Mod 库同一套交互：空白拖拽框选、Shift 连选、Ctrl 反选、Esc 还原
  const marquee = useMarqueeSelect({
    containerRef: scrollRef,
    rowSelector: "tbody tr[data-row-key]",
    orderedKeys: visible.map((item) => item.id),
    selected,
    onChange: setSelected,
    enabled: true,
  });

  function toggleSelect(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAll() {
    // 有任意选中时整体取消，否则选中当前可见的全部条目
    setSelected(selected.size > 0 ? new Set() : new Set(visible.map((item) => item.id)));
  }

  /** 选中集对应的条目，按当前列表顺序；批量操作统一按这个顺序执行 */
  const selectedItems = useMemo(
    () => visible.filter((item) => selected.has(item.id)),
    [visible, selected],
  );

  /** 右键：落在未选中行上先把它设为唯一选中项；已多选时弹批量菜单 */
  function handleRowContextMenu(event: ReactMouseEvent<HTMLTableRowElement>, item: RecycleItem) {
    event.preventDefault();
    if (!selected.has(item.id)) {
      setSelected(new Set([item.id]));
      setContextMenu({ x: event.clientX, y: event.clientY, item });
      return;
    }
    const multi = selected.size > 1;
    setContextMenu({ x: event.clientX, y: event.clientY, item: multi ? null : item });
  }

  /** 复制条目名称或文件名；名称缺失时退回原始文件名 */
  async function copyRecycleField(item: RecycleItem, field: "title" | "originalName") {
    const text = field === "title" ? item.title || item.originalName : item.originalName;
    try {
      await writeClipboardText(text);
      onNotify(field === "title" ? `已复制名称：${text}` : `已复制文件名：${text}`);
    } catch (e) {
      onNotify("复制失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** 单条右键菜单：与行内按钮保持一致的动作集合 */
  function singleMenuEntries(item: RecycleItem): ContextMenuEntry[] {
    return [
      { id: "detail", label: "详情", icon: "info" },
      { id: "copyTitle", label: "复制名称", icon: "copy" },
      { id: "copyFileName", label: "复制文件名", icon: "copy" },
      "divider",
      {
        id: "restore",
        label: "恢复",
        icon: "refresh",
        disabled: busy || item.corrupt,
      },
      { id: "purge", label: "彻底删除", icon: "trash", tone: "danger", disabled: busy },
    ];
  }

  /** 批量右键菜单：损坏条目无法恢复，因此恢复数按可恢复条目统计 */
  /** 批量复制选中条目的名称或文件名：按列表顺序换行拼接 */
  async function copySelectedRecycleItems(field: "title" | "originalName") {
    if (selectedItems.length === 0) {
      onNotify("请先选中条目");
      return;
    }
    const values = selectedItems.map((item) =>
      field === "title" ? item.title || item.originalName : item.originalName,
    );
    try {
      await writeClipboardText(values.join("\n"));
      onNotify(
        field === "title"
          ? `已复制 ${values.length} 个名称`
          : `已复制 ${values.length} 个文件名`,
      );
    } catch (e) {
      onNotify("复制失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  function batchMenuEntries(): ContextMenuEntry[] {
    const restorable = selectedItems.filter((item) => !item.corrupt);
    const entries: ContextMenuEntry[] = [
      { id: "copySelectedTitles", label: `复制选中名称（${selectedItems.length}）`, icon: "copy", disabled: busy },
      {
        id: "copySelectedFileNames",
        label: `复制选中文件名（${selectedItems.length}）`,
        icon: "copy",
        disabled: busy,
      },
      "divider",
      {
        id: "batchRestore",
        label: `恢复选中（${restorable.length}）`,
        icon: "refresh",
        disabled: busy || restorable.length === 0,
      },
    ];
    if (selectedItems.length > 0) {
      entries.push("divider", {
        id: "batchPurge",
        label: `删除选中（${selectedItems.length}）`,
        icon: "trash",
        tone: "danger",
        disabled: busy,
      });
    }
    return entries;
  }

  function handleContextMenuSelect(id: string) {
    const target = contextMenu?.item ?? null;
    setContextMenu(null);
    if (id === "detail" && target) {
      setDetailId(target.id);
    } else if (id === "copyTitle" && target) {
      void copyRecycleField(target, "title");
    } else if (id === "copyFileName" && target) {
      void copyRecycleField(target, "originalName");
    } else if (id === "restore" && target) {
      void startRestore([target.id]);
    } else if (id === "purge" && target) {
      setPurgeTargets([target.id]);
    } else if (id === "copySelectedTitles") {
      void copySelectedRecycleItems("title");
    } else if (id === "copySelectedFileNames") {
      void copySelectedRecycleItems("originalName");
    } else if (id === "batchRestore") {
      const restorable = selectedItems.filter((item) => !item.corrupt);
      if (restorable.length === 0) return;
      void startRestore(restorable.map((item) => item.id));
    } else if (id === "batchPurge") {
      if (selectedItems.length === 0) return;
      setPurgeTargets(selectedItems.map((item) => item.id));
    }
  }

  /** 打开恢复流程：先算计划，再决定是否提示冲突 */
  async function startRestore(ids: string[]) {
    if (ids.length === 0) return;
    setPlanLoading(true);
    setRestoreTargets(ids);
    setPlan(null);
    setStrategy("skip");
    setCustomRoot(null);
    setRestoreOpen(true);
    try {
      setPlan(await planRecycleRestore(ids));
    } catch (e) {
      onNotify("恢复预检失败：" + (e instanceof Error ? e.message : String(e)));
      setRestoreOpen(false);
    } finally {
      setPlanLoading(false);
    }
  }

  /** 重新预检（切换自定义目录后调用） */
  async function refreshPlan(targetRoot: string | null) {
    if (restoreTargets.length === 0) return;
    setPlanLoading(true);
    try {
      setPlan(await planRecycleRestore(restoreTargets, targetRoot));
    } catch (e) {
      onNotify("恢复预检失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setPlanLoading(false);
    }
  }

  /** 选择自定义恢复目录 */
  async function chooseRestoreRoot() {
    if (!("__TAURI_INTERNALS__" in window)) {
      onNotify("当前在浏览器页面中，请用桌面应用选择目录");
      return;
    }
    const picked = await open({
      directory: true,
      multiple: false,
      title: "选择恢复目录（Mod 会按原位置放到该目录下）",
    });
    if (!picked || typeof picked !== "string") return;
    setCustomRoot(picked);
    await refreshPlan(picked);
  }

  async function confirmRestore() {
    if (restoreTargets.length === 0) return;
    setBusy(true);
    try {
      const result = await restoreRecycle(restoreTargets, strategy, customRoot);
      const parts = [`恢复 ${result.restored}`];
      if (result.skipped > 0) parts.push(`跳过 ${result.skipped}`);
      if (result.failed > 0) parts.push(`失败 ${result.failed}`);
      onNotify("回收站恢复：" + parts.join(" · "));
      setRestoreOpen(false);
      setSelected(new Set());
      await load();
      if (result.restored > 0) onRestored();
    } catch (e) {
      onNotify("恢复失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  }

  async function confirmPurge() {
    if (purgeTargets.length === 0) return;
    setBusy(true);
    try {
      const removed = await purgeRecycle(purgeTargets);
      onNotify(`已彻底删除 ${removed} 项`);
      setPurgeTargets([]);
      setSelected(new Set());
      await load();
    } catch (e) {
      onNotify("彻底删除失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  }

  async function confirmEmpty() {
    setBusy(true);
    try {
      const removed = await emptyRecycle();
      onNotify(`回收站已清空，删除 ${removed} 项`);
      setEmptyConfirm(false);
      setSelected(new Set());
      await load();
    } catch (e) {
      onNotify("清空失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel className="relative h-full">
      <PanelHeader
        title="回收站"
        meta={
          items && (
            <span className="flex min-w-0 items-center gap-2.5 whitespace-nowrap">
              <span>共 {visibleTotals.count} 项</span>
              <span className="text-faint/60">|</span>
              <span>占用 {formatSize(visibleTotals.bytes)}</span>
              {selected.size > 0 && (
                <span className="text-[var(--accent)]">已选 {selected.size}</span>
              )}
              <span className="text-faint/60">|</span>
              {/* 删除说明放在标题行，避免占用筛选条空间 */}
              <span className="min-w-0 truncate text-[11px] font-normal text-faint/80">
                删除的数据先进入回收站，只有彻底删除才会释放磁盘空间
              </span>
            </span>
          )
        }
        actions={
          <>
            {loading && (
              <span className="mr-1 flex items-center gap-1.5 text-[11px] text-faint">
                <Icon name="refresh" size={12} className="animate-spin" />
                读取中
              </span>
            )}
            <FilterSelect
              value={sortMode}
              onChange={(value) => setPrefs({ recycleSortMode: value })}
              icon="sort"
              label={SORT_OPTIONS.find((option) => option.value === sortMode)?.label ?? "创建时间排序"}
              title="列表顺序"
              active={false}
              options={SORT_OPTIONS}
            />
            <GlassButton
              size="sm"
              onClick={() => setPrefs({ recycleSortAsc: !sortAsc })}
              title={sortAsc ? "当前正序，点击切换为倒序" : "当前倒序，点击切换为正序"}
            >
              <Icon name="sort" size={13} className={sortAsc ? undefined : "rotate-180"} />
              {sortAsc ? "正序" : "倒序"}
            </GlassButton>
            <GlassButton size="sm" onClick={() => void load()} disabled={loading}>
              <Icon name="refresh" size={13} />
              刷新
            </GlassButton>
          </>
        }
      />

      {/* 筛选条 */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        {/* 搜索：自适应铺满剩余宽度，与快照页一致；命中字段由 SEARCH_FIELDS 按条目类型声明 */}
        <div className="relative min-w-[180px] flex-1 2xl:max-w-[560px]">
          <Icon
            name="search"
            size={13}
            className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint"
          />
          <input
            className={cx("field pl-8", search ? "pr-8" : "pr-3")}
            placeholder={SEARCH_PLACEHOLDER}
            value={search}
            onChange={(e) => setSearch(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setSearch("");
            }}
          />
          {search && (
            <button
              type="button"
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded-[5px] p-0.5 text-faint transition-colors hover:text-ink"
              title="清空搜索"
              aria-label="清空搜索"
              onClick={() => setSearch("")}
            >
              <Icon name="close" size={12} />
            </button>
          )}
        </div>
        {/* 类型筛选与批量操作放在右侧同一组：全选 → 全部 / Mod / 快照 → 恢复所选 / 彻底删除 / 清空回收站 */}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {/* 全选：固定四个字宽度，切换「全选 / 取消选中」时右侧按钮不跳动 */}
          {!showSelection && visible.length > 0 && (
            <button
              type="button"
              className={cx(
                "flex h-[30px] w-[70px] shrink-0 items-center justify-center rounded-[9px] border text-[12px] font-semibold transition-colors",
                "disabled:cursor-not-allowed disabled:opacity-40",
                selected.size > 0
                  ? "border-[color-mix(in_srgb,var(--accent)_55%,transparent)] bg-[var(--accent-soft)] text-[var(--accent)] hover:border-[color-mix(in_srgb,var(--accent)_80%,transparent)] hover:bg-[color-mix(in_srgb,var(--accent)_18%,transparent)]"
                  : "border-line bg-[var(--card-bg-soft)] text-dim hover:text-ink",
              )}
              onClick={toggleSelectAll}
              title={selected.size > 0 ? "取消选中" : "全选当前筛选结果"}
            >
              {selected.size > 0 ? "取消选中" : "全选"}
            </button>
          )}
          <Segmented
            variant="soft"
            value={kindFilter}
            onChange={(value) => setKindFilter(value as "" | RecycleKind)}
            options={[
              { value: "", label: "全部" },
              { value: "mod", label: "Mod" },
              { value: "snapshot", label: "快照" },
            ]}
          />
          <GlassButton
            size="sm"
            onClick={() => startRestore([...selected])}
            disabled={selected.size === 0 || busy}
          >
            <Icon name="refresh" size={13} />
            恢复所选
          </GlassButton>
          <GlassButton
            size="sm"
            onClick={() => setPurgeTargets([...selected])}
            disabled={selected.size === 0 || busy}
          >
            <Icon name="trash" size={13} />
            彻底删除
          </GlassButton>
          <GlassButton
            size="sm"
            onClick={() => setEmptyConfirm(true)}
            disabled={totals.count === 0 || busy}
          >
            清空回收站
          </GlassButton>
        </div>
      </div>

      <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-auto">
        {marquee && <div className="marquee-box" style={marquee} />}
        {items === null && (
          <div className="flex flex-col gap-1.5 px-4 py-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <span key={i} className="skeleton h-[46px] rounded-[var(--radius)]" />
            ))}
          </div>
        )}

        {items !== null && itemsInScope.length === 0 && (
          <EmptyState
            icon="trash"
            title="回收站是空的"
            desc="在 Mod 库删除文件或在快照页删除快照后，会先进入这里，可随时恢复或彻底删除。"
          />
        )}

        {items !== null && itemsInScope.length > 0 && visible.length === 0 && (
          <EmptyState
            icon="search"
            title="没有匹配的条目"
            desc={`没有名称或文件名包含「${search.trim()}」的回收站条目，换个关键词试试。`}
            action={
              <GlassButton size="sm" variant="ghost" onClick={() => setSearch("")}>
                清空搜索
              </GlassButton>
            }
          />
        )}

        {visible.length > 0 && (
          <table className={cx("data-table", marquee && "is-marquee")}>
            <colgroup>
              {showSelection && <col className="w-8" />}
              <col />
              <col className="w-[72px]" />
              <col className="w-[128px]" />
              <col className="w-[92px]" />
              <col className="w-[140px]" />
              <col className="w-[184px]" />
            </colgroup>
            <thead>
              <tr>
                {showSelection && (
                  <th className="col-select">
                    <CheckBox
                      checked={allSelected}
                      onChange={toggleSelectAll}
                      title={allSelected ? "取消全选" : "全选"}
                      aria-label="全选回收站条目"
                    />
                  </th>
                )}
                <th className={cx("col-first", showSelection && "with-select")}>名称</th>
                <th>类型</th>
                <th>原位置</th>
                <th className="text-right">大小</th>
                <th>删除时间</th>
                <th className="pr-4 text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((item) => {
                const isSelected = selected.has(item.id);
                const kind = item.kind;
                // 与 Mod 库一致：Mod 名称在上，原始文件名在下；快照为名称 + 快照 ID
                const title = item.title || item.originalName;
                const secondary =
                  item.error ?? (item.originalName !== title ? item.originalName : null);
                return (
                  <tr
                    key={item.id}
                    data-row-key={item.id}
                    className={cx(isSelected && "row-selected", item.corrupt && "opacity-70")}
                    onContextMenu={(event) => handleRowContextMenu(event, item)}
                  >
                    {showSelection && (
                      <td className="col-select">
                        <CheckBox
                          checked={isSelected}
                          onChange={() => toggleSelect(item.id)}
                          aria-label={`选择 ${title}`}
                        />
                      </td>
                    )}
                    <td
                      className={cx("col-first", showSelection && "with-select")}
                      {...nameCard.bind(recycleCardContent(item))}
                    >
                      <div className="flex min-w-0 flex-col">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate text-[12.5px] font-medium text-ink">
                            <HighlightText text={title} query={search} />
                          </span>
                          {item.corrupt && (
                            <span className="shrink-0 rounded-[4px] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] px-1 py-px text-[9.5px] leading-none text-[var(--danger)]">
                              已损坏
                            </span>
                          )}
                        </div>
                        {secondary && (
                          <span className="truncate font-mono text-[10.5px] text-faint">
                            <HighlightText text={secondary} query={search} />
                          </span>
                        )}
                      </div>
                    </td>
                    <td>
                      <span className={RECYCLE_KIND_CLASS[kind] ?? "badge"}>
                        {RECYCLE_KIND_LABEL[kind] ?? kind}
                      </span>
                    </td>
                    <td className="text-[11.5px] text-dim">
                      {recycleLocationLabel(kind, item.originalLocation)}
                    </td>
                    <td className="num">{formatSize(item.sizeBytes)}</td>
                    <td className="text-[11.5px] text-dim">{formatTime(item.deletedAt)}</td>
                    <td className="pr-4">
                      <div className="flex items-center justify-end gap-1">
                        <RowAction
                          onClick={() => setDetailId(item.id)}
                          title="查看详情"
                          className="px-1.5"
                        >
                          详情
                        </RowAction>
                        <RowAction
                          onClick={() => void startRestore([item.id])}
                          disabled={busy || item.corrupt}
                          title={item.corrupt ? "条目已损坏，无法恢复" : "恢复到原位置"}
                          className="px-1.5"
                        >
                          恢复
                        </RowAction>
                        <RowAction
                          onClick={() => setPurgeTargets([item.id])}
                          disabled={busy}
                          title="彻底删除，不可恢复"
                          className="px-1.5 text-[var(--danger)]"
                        >
                          彻底删除
                        </RowAction>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <div className="h-14" aria-hidden="true" />
      </div>

      {/* 名称悬浮卡片：portal 到 body，避免被表格滚动容器裁掉 */}
      {nameCard.node}

      {/* 右键菜单：单条显示详情 / 恢复 / 彻底删除，多选显示批量恢复 / 删除 */}
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          entries={
            contextMenu.item ? singleMenuEntries(contextMenu.item) : batchMenuEntries()
          }
          onSelect={handleContextMenuSelect}
          onClose={() => setContextMenu(null)}
        />
      )}

      {/* 条目详情：基础信息 + 标签 / addonlist / 快照元数据 / 文件清单 */}
      {detailId && <RecycleDetailDialog id={detailId} onClose={() => setDetailId(null)} />}

      {/* 恢复弹窗：计划 + 冲突策略 + 可选自定义目录 */}
      {restoreOpen && (
        <Modal
          title="恢复回收站条目"
          subtitle={`共 ${restoreTargets.length} 项`}
          size="lg"
          onClose={() => !busy && setRestoreOpen(false)}
          dismissable={!busy}
          footer={
            <>
              <GlassButton size="sm" variant="ghost" onClick={() => setRestoreOpen(false)} disabled={busy}>
                取消
              </GlassButton>
              <GlassButton
                size="sm"
                variant="primary"
                onClick={() => void confirmRestore()}
                disabled={busy || planLoading || !plan || plan.restorableCount + plan.conflictCount === 0}
              >
                {busy ? "恢复中…" : "开始恢复"}
              </GlassButton>
            </>
          }
        >
          {planLoading ? (
            <div className="flex flex-col gap-1.5" aria-busy="true">
              {Array.from({ length: 3 }).map((_, i) => (
                <span key={i} className="skeleton h-[42px] rounded-[var(--radius)]" />
              ))}
            </div>
          ) : plan ? (
            <>
              <p className="mb-3 rounded-[10px] border border-line bg-[var(--card-bg-soft)] px-3 py-2 text-[11px] leading-relaxed text-faint">
                可恢复 {plan.restorableCount} 项
                {plan.conflictCount > 0 && ` · 冲突 ${plan.conflictCount} 项`}
                {plan.blockedCount > 0 && ` · 阻断 ${plan.blockedCount} 项`}
                。Mod 会按原位置（根目录 / disabled / 创意工坊）放回。
              </p>

              <div className="mb-3 flex flex-col gap-1.5">
                {plan.items.map((item) => (
                  <div
                    key={item.id}
                    className={cx(
                      "flex items-center gap-2.5 rounded-[var(--radius)] border px-2.5 py-2",
                      item.conflict
                        ? "border-[color-mix(in_srgb,var(--warn)_35%,transparent)] bg-[color-mix(in_srgb,var(--warn)_8%,transparent)]"
                        : item.restorable
                          ? "border-line bg-[var(--card-bg-soft)]"
                          : "border-[color-mix(in_srgb,var(--danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--danger)_7%,transparent)]",
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12px] font-medium text-ink">{item.title}</span>
                      <span className="block truncate font-mono text-[10.5px] text-faint">
                        {item.targetPath ?? item.detail ?? "—"}
                      </span>
                    </span>
                    <span className="shrink-0 text-[10.5px] text-faint">
                      {item.conflict ? "冲突" : item.restorable ? "可恢复" : (item.detail ?? "不可恢复")}
                    </span>
                  </div>
                ))}
              </div>

              {plan.conflictCount > 0 && (
                <ModalField label="冲突处理" hint="一次性应用到本次所有冲突条目">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {STRATEGY_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        className={cx(
                          "rounded-[8px] border px-2.5 py-1.5 text-[11.5px] transition-colors",
                          strategy === option.value
                            ? "border-[color-mix(in_srgb,var(--accent)_55%,transparent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "border-line text-dim hover:text-ink",
                        )}
                        onClick={() => setStrategy(option.value)}
                        title={option.hint}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </ModalField>
              )}

              <ModalField
                label="恢复目录（高级）"
                hint="留空还原到原位置；选择后 Mod 会按原位置子目录放到该目录下"
              >
                <div className="flex items-center gap-2">
                  <span
                    className="min-w-0 flex-1 truncate rounded-[8px] border border-line bg-[var(--inset)] px-2.5 py-2 font-mono text-[11px] text-dim"
                    title={customRoot ?? ""}
                  >
                    {customRoot ?? "原位置"}
                  </span>
                  <GlassButton size="sm" variant="glass" onClick={chooseRestoreRoot} disabled={busy}>
                    选择目录
                  </GlassButton>
                  {customRoot && (
                    <GlassButton
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setCustomRoot(null);
                        void refreshPlan(null);
                      }}
                      disabled={busy}
                    >
                      还原默认
                    </GlassButton>
                  )}
                </div>
              </ModalField>
            </>
          ) : (
            <p className="py-8 text-center text-[12px] text-faint">未生成恢复计划</p>
          )}
        </Modal>
      )}

      {purgeTargets.length > 0 && (
        <ConfirmDialog
          title="彻底删除"
          message={`确定彻底删除选中的 ${purgeTargets.length} 项？数据会从磁盘永久移除，无法恢复。`}
          details={["仅删除回收站中的这份数据，不影响其他条目"]}
          confirmText="彻底删除"
          tone="danger"
          icon="trash"
          busy={busy}
          onCancel={() => setPurgeTargets([])}
          onConfirm={() => void confirmPurge()}
        />
      )}

      {emptyConfirm && (
        <ConfirmDialog
          title="清空回收站"
          message="确定清空回收站？所有条目会从磁盘永久删除，无法恢复。"
          details={[`当前共 ${totals.count} 项，占用 ${formatSize(totals.bytes)}`]}
          confirmText="清空"
          tone="danger"
          icon="trash"
          busy={busy}
          onCancel={() => setEmptyConfirm(false)}
          onConfirm={() => void confirmEmpty()}
        />
      )}
    </Panel>
  );
}
