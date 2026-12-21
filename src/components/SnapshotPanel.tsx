import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import {
  createSnapshot,
  deleteSnapshot,
  formatSize,
  getDataDirStatus,
  getRestorePlan,
  listSnapshots,
  renameSnapshot,
  restoreSnapshot,
  SNAPSHOT_STREAM_URL,
  type SnapshotProgress,
  type SnapshotRestorePlan,
  type SnapshotSortMode,
  type SnapshotSummary,
  type SnapshotType,
} from "../api";
import { Icon } from "./Icon";
import { GlassButton } from "./GlassButton";
import { FilterSelect } from "./FilterSelect";
import { EmptyState, HighlightText, Modal, ModalField, Panel, PanelHeader, PromptDialog, ConfirmDialog, RowAction, Segmented, Stat } from "./ui";
import { BatchRenameDialog } from "./BatchRenameDialog";
import { cx } from "../lib/cx";
import { openFolder } from "../lib/openFolder";
import { writeClipboardText } from "../lib/clipboard";
import { getPopupOrigin, type PopupOrigin } from "../lib/popupMotion";
import { useUiPrefs } from "../lib/uiPrefs";
import { useMarqueeSelect } from "../lib/useMarqueeSelect";
import { matchText } from "../lib/textSearch";
import { useActiveRefresh } from "../lib/useActiveRefresh";
import { ContextMenu, type ContextMenuEntry } from "./ContextMenu";
import { useHoverCard, type HoverCardContent } from "./HoverCard";

interface Props {
  onNotify: (msg: string) => void;
  /** 恢复完成后通知外层刷新 Mod 列表 */
  onRestored: () => void;
  /** 页面是否可见：页面常驻缓存，切回时需要重新拉一次快照列表 */
  active?: boolean;
}

const TYPE_LABEL: Record<SnapshotType, string> = {
  filename: "文件名快照",
  full: "完整备份",
};

/** 快照列表顺序 */
const SNAPSHOT_SORT_OPTIONS: { value: SnapshotSortMode; label: string }[] = [
  { value: "name", label: "名称排序" },
  { value: "createdAt", label: "创建时间排序" },
  { value: "updatedAt", label: "更新时间排序" },
];

const ACTION_LABEL: Record<string, string> = {
  enable: "启用",
  disable: "禁用",
  restore: "还原",
  skip: "跳过",
  missing: "缺失",
};

/** 恢复动作对应的徽章配色 */
const ACTION_BADGE: Record<string, string> = {
  enable: "badge-ok",
  disable: "badge-off",
  restore: "badge-accent",
  skip: "badge-warn",
  missing: "badge-danger",
};

function formatTime(value: string): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 名称区域悬浮卡片：类型、创建时间、内容、来源目录与完整路径 */
function snapshotCardContent(snapshot: SnapshotSummary): HoverCardContent {
  return {
    icon: snapshot.type === "full" ? "shield" : "layers",
    title: snapshot.name || snapshot.id,
    subtitle: snapshot.name && snapshot.id !== snapshot.name ? snapshot.id : undefined,
    rows: [
      { label: "类型", value: TYPE_LABEL[snapshot.type] ?? snapshot.type },
      { label: "创建时间", value: formatTime(snapshot.createdAt) },
      {
        label: "内容",
        value: `${snapshot.itemCount} 个 Mod · ${formatSize(snapshot.totalBytes)}`,
      },
      { label: "来源目录", value: snapshot.sourceRoot || "—" },
      ...(snapshot.hasAddonList ? [{ label: "addonlist", value: "包含" }] : []),
      ...(snapshot.corrupt ? [{ label: "状态", value: "已损坏" }] : []),
    ],
    desc: snapshot.error || undefined,
    footer: snapshot.directory,
  };
}

/** 进度条 + 阶段文案：创建快照、检查恢复计划、执行恢复共用同一套展示 */
function ProgressBody({ progress, fallback }: { progress: SnapshotProgress | null; fallback: string }) {
  // 逐条推进时按条目算百分比；有总字节时优先用字节
  const percent = (() => {
    if (!progress) return 0;
    if (progress.percent > 0) return progress.percent;
    if (progress.total > 0) return Math.round((progress.current * 100) / progress.total);
    return 0;
  })();
  // 还没拿到总数（读取目录 / 统计文件阶段）时用不确定态动画，避免进度条卡在 0%
  const indeterminate = !progress || (progress.totalBytes === 0 && progress.percent === 0 && progress.total === 0);

  const text = (() => {
    if (!progress) return "准备中…";
    if (progress.stage === "failed") return "失败";
    if (progress.stage === "done") {
      return progress.totalBytes > 0 ? formatSize(progress.totalBytes) : `${progress.total} 项`;
    }
    if (progress.stage === "planned") return `${progress.total} 项`;
    if (progress.totalBytes > 0) {
      return `${formatSize(progress.processedBytes)} / ${formatSize(progress.totalBytes)}`;
    }
    if (progress.total > 0) return `${progress.current} / ${progress.total}`;
    return "准备中…";
  })();

  return (
    <div className="flex items-center gap-3">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] border border-[color-mix(in_srgb,var(--accent)_30%,transparent)] bg-[var(--accent-soft)] text-[var(--accent)]">
        <Icon name="layers" size={16} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="mb-1.5 flex items-baseline justify-between gap-3">
          <span className="min-w-0 truncate text-[12px] font-medium text-ink">
            {progress?.message ?? fallback}
          </span>
          <span className="shrink-0 font-mono text-[11px] text-faint">{text}</span>
        </div>
        <div
          className="relative h-1.5 overflow-hidden rounded-full bg-[var(--inset)]"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={indeterminate ? undefined : percent}
          aria-label="进度"
        >
          <div
            className={cx(
              "absolute inset-y-0 left-0 rounded-full bg-[var(--accent)] transition-[width] duration-300 ease-out",
              indeterminate && "animate-progress-indeterminate",
            )}
            style={indeterminate ? undefined : { width: `${Math.max(3, percent)}%` }}
          />
        </div>
      </div>
    </div>
  );
}

export function SnapshotPanel({ onNotify, onRestored, active = true }: Props) {
  const [prefs, setPrefs] = useUiPrefs();
  // 列表顺序保存在界面偏好里：切换页面再回来仍沿用上次选择
  const sortMode = prefs.snapshotSortMode;
  const sortAsc = prefs.snapshotSortAsc;
  const [snapshots, setSnapshots] = useState<SnapshotSummary[] | null>(null);
  const [loading, setLoading] = useState(false);
  // 搜索词：按快照名称过滤，空格分隔多个关键词
  const [search, setSearch] = useState("");
  const [name, setName] = useState("");
  const [type, setType] = useState<SnapshotType>("filename");
  // 创建快照弹窗：名称与类型在弹窗内选择，页面上只留一个入口按钮
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [plan, setPlan] = useState<SnapshotRestorePlan | null>(null);
  // 恢复计划检查可能持续很久，点击「恢复」时的按钮矩形要在异步完成后仍保留，
  // 否则超过全局 1.1s 有效期后，恢复预览就没有可用的共享元素起点。
  const [planOrigin, setPlanOrigin] = useState<PopupOrigin | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  // 重命名 / 删除改用应用内弹窗，不用 window.prompt / confirm
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [renamingBusy, setRenamingBusy] = useState(false);
  const [deleting, setDeleting] = useState<SnapshotSummary | null>(null);
  // 后端通过 SSE 推送进度；创建 / 检查计划 / 执行恢复共用一个进度快照
  const [progress, setProgress] = useState<SnapshotProgress | null>(null);
  // 检查恢复计划（读取清单 + 逐个校验 SHA-256，完整备份时很慢）也走弹窗进度
  const [checkingPlan, setCheckingPlan] = useState<SnapshotSummary | null>(null);
  // 执行恢复期间的弹窗进度
  const [restoring, setRestoring] = useState<SnapshotSummary | null>(null);
  // 多选：卡片列表与 Windows 资源管理器一致，支持单击/框选/Shift 连选/Ctrl 反选
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // 滚动容器既是框选定位父级，也是事件源
  const listRef = useRef<HTMLDivElement>(null);
  // 右键菜单：选中多行时弹批量菜单，否则弹该行的单条菜单
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    snapshot: SnapshotSummary | null;
  } | null>(null);
  // 批量改名 / 批量删除的目标集合：打开弹窗时冻结，避免操作期间选择变化
  const [batchTargets, setBatchTargets] = useState<SnapshotSummary[]>([]);
  const [batchRenameOpen, setBatchRenameOpen] = useState(false);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  // 名称区域悬浮卡片：与 Mod 库 / 回收站 / 下载管理共用同一套毛玻璃组件
  const nameCard = useHoverCard();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setSnapshots(await listSnapshots(sortMode, sortAsc));
    } catch (e) {
      onNotify("读取快照失败：" + (e instanceof Error ? e.message : String(e)));
      setSnapshots([]);
    } finally {
      setLoading(false);
    }
  }, [onNotify, sortMode, sortAsc]);

  useEffect(() => {
    load();
  }, [load]);

  // 从其他页面切回快照页时重新拉列表，避免外部新增/删除的快照看不到
  useActiveRefresh(active, () => void load());

  // 订阅进度事件：EventSource 在 Tauri WebView（Chromium）中可用，与工坊下载共用同一套写法
  useEffect(() => {
    const source = new EventSource(SNAPSHOT_STREAM_URL);
    source.addEventListener("progress", (event) => {
      try {
        setProgress(JSON.parse((event as MessageEvent).data) as SnapshotProgress);
      } catch {
        /* 忽略无法解析的事件 */
      }
    });
    return () => source.close();
  }, []);

  async function handleCreate() {
    const cleaned = name.trim();
    if (!cleaned) {
      onNotify("请输入快照名称");
      return;
    }
    setCreating(true);
    setProgress(null);
    onNotify(type === "full" ? "正在创建完整备份，文件较多时请稍候…" : "正在创建快照…");
    try {
      const created = await createSnapshot(cleaned, type);
      setName("");
      setCreateOpen(false);
      onNotify(`快照已创建：${created.name}（${created.itemCount} 个文件）`);
      await load();
    } catch (e) {
      onNotify("创建失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setCreating(false);
      setProgress(null);
    }
  }

  async function previewRestore(snapshot: SnapshotSummary) {
    // 先留住点击位置：getRestorePlan 可能要检查很多文件的 SHA-256，
    // 预览弹窗真正挂载时，全局 origin 早已过期。
    setPlanOrigin(getPopupOrigin());
    setBusyId(snapshot.id);
    setPlanLoading(true);
    setCheckingPlan(snapshot);
    setProgress(null);
    try {
      const next = await getRestorePlan(snapshot.id);
      setPlan(next);
    } catch (e) {
      onNotify("生成恢复计划失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setPlanLoading(false);
      setBusyId(null);
      setCheckingPlan(null);
      setProgress(null);
    }
  }

  async function executeRestore() {
    if (!plan) return;
    const target = snapshots?.find((s) => s.id === plan.snapshotId) ?? null;
    setBusyId(plan.snapshotId);
    setRestoring(target);
    setProgress(null);
    try {
      const result = await restoreSnapshot(plan.snapshotId);
      onNotify(
        `恢复完成：启用 ${result.enabled}，禁用 ${result.disabled}，还原 ${result.restored}，缺失 ${result.missing}`,
      );
      setPlan(null);
      setPlanOrigin(null);
      await load();
      onRestored();
    } catch (e) {
      onNotify("恢复失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusyId(null);
      setRestoring(null);
      setProgress(null);
    }
  }

  /** 打开重命名弹窗；实际提交在 submitRename 里做，方便显示保存中状态 */
  function handleRename(snapshot: SnapshotSummary) {
    setRenaming({ id: snapshot.id, name: snapshot.name });
  }

  async function submitRename(nextName: string) {
    if (!renaming) return;
    const target = snapshots?.find((s) => s.id === renaming.id);
    if (target && nextName === target.name) {
      setRenaming(null);
      return;
    }
    setRenamingBusy(true);
    try {
      await renameSnapshot(renaming.id, nextName);
      setRenaming(null);
      onNotify("已改名");
      await load();
    } catch (e) {
      onNotify("改名失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setRenamingBusy(false);
    }
  }

  function handleDelete(snapshot: SnapshotSummary) {
    setDeleting(snapshot);
  }

  async function confirmDelete() {
    if (!deleting) return;
    setBusyId(deleting.id);
    try {
      await deleteSnapshot(deleting.id);
      setDeleting(null);
      onNotify("快照已删除");
      await load();
    } catch (e) {
      onNotify("删除失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusyId(null);
    }
  }

  /**
   * 打开快照根目录。
   *
   * <p>路径由后端返回（数据目录可能被用户切换过），打开动作交给 Tauri 命令：
   * 与游戏目录、数据目录的「打开位置」保持一致，窗口能正常激活到前台；
   * 后端不再直接调 explorer.exe，避免后台进程打开被系统压到后面。
   */
  async function handleOpenDirectory() {
    try {
      const status = await getDataDirStatus();
      await openFolder(status.snapshotDir);
    } catch (e) {
      onNotify("打开目录失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  // 名称过滤后的可见快照：列表、全选、多选与体积统计都基于它
  const visible = useMemo(() => {
    const list = snapshots ?? [];
    if (!search.trim()) return list;
    return list.filter((snapshot) =>
      matchText(snapshot, search, [{ label: "快照名", text: (item) => item.name }]),
    );
  }, [snapshots, search]);

  const totalBytes = visible.reduce((sum, s) => sum + (s.totalBytes || 0), 0);

  // 当前可见顺序供 Shift 连选用；列表变化后清掉已不存在的选中项
  const orderedIds = useMemo(() => visible.map((s) => s.id), [visible]);
  useEffect(() => {
    setSelected((prev) => {
      const alive = new Set(orderedIds);
      const next = new Set([...prev].filter((id) => alive.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [orderedIds]);

  const marquee = useMarqueeSelect({
    containerRef: listRef,
    rowSelector: ".card-row[data-row-key]",
    orderedKeys: orderedIds,
    selected,
    onChange: setSelected,
    enabled: true,
  });

  function toggleSelectAll() {
    // 有任意选中时整体取消，否则选中当前可见的全部快照
    setSelected(selected.size > 0 ? new Set() : new Set(orderedIds));
  }

  /** 选中集对应的快照，按当前列表顺序；批量操作统一按这个顺序展示与执行 */
  const selectedSnapshots = useMemo(() => visible.filter((s) => selected.has(s.id)), [visible, selected]);

  /** 右键：选中多行时弹批量菜单，单击未选中行时先选中它再弹单条菜单 */
  function handleRowContextMenu(event: ReactMouseEvent<HTMLDivElement>, snapshot: SnapshotSummary) {
    event.preventDefault();
    // 右键落在未选中的行上：先把它设为唯一选中项，与资源管理器一致
    if (!selected.has(snapshot.id)) {
      setSelected(new Set([snapshot.id]));
      setContextMenu({ x: event.clientX, y: event.clientY, snapshot });
      return;
    }
    // 已选中且多选：弹批量菜单；只选中它自己时弹单条菜单
    const multi = selected.size > 1;
    setContextMenu({ x: event.clientX, y: event.clientY, snapshot: multi ? null : snapshot });
  }

  /** 复制快照名称到剪贴板，便于在其它地方引用 */
  async function copySnapshotName(snapshot: SnapshotSummary) {
    try {
      await writeClipboardText(snapshot.name);
      onNotify(`已复制名称：${snapshot.name}`);
    } catch (e) {
      onNotify("复制失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** 复制选中快照的名称：按列表当前顺序换行拼接 */
  async function copySelectedNames() {
    if (selectedSnapshots.length === 0) {
      onNotify("请先选中快照");
      return;
    }
    const text = selectedSnapshots.map((s) => s.name).join("\n");
    try {
      await writeClipboardText(text);
      onNotify(`已复制 ${selectedSnapshots.length} 个名称`);
    } catch (e) {
      onNotify("复制失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** 单条右键菜单 */
  function singleMenuEntries(snapshot: SnapshotSummary): ContextMenuEntry[] {
    return [
      { id: "restore", label: "恢复", icon: "refresh", disabled: snapshot.corrupt || busyId === snapshot.id },
      { id: "rename", label: "改名", icon: "edit", disabled: snapshot.corrupt },
      { id: "copyName", label: "复制名称", icon: "copy" },
      "divider",
      { id: "delete", label: "删除", icon: "trash", tone: "danger", disabled: busyId === snapshot.id },
    ];
  }

  /** 批量右键菜单：只列出对当前选中集有意义的动作 */
  function batchMenuEntries(): ContextMenuEntry[] {
    return [
      { id: "copyNames", label: `复制选中名称（${selected.size}）`, icon: "copy", disabled: batchBusy },
      { id: "batchRename", label: `批量改名（${selected.size}）`, icon: "edit", disabled: batchBusy },
      { id: "batchDelete", label: `批量删除（${selected.size}）`, icon: "trash", tone: "danger", disabled: batchBusy },
    ];
  }

  /** 打开批量改名 / 批量删除：冻结当前选中集，关闭右键菜单 */
  function handleContextMenuSelect(id: string) {
    const target = contextMenu?.snapshot ?? null;
    setContextMenu(null);
    if (id === "restore") {
      if (target) void previewRestore(target);
    } else if (id === "rename") {
      if (target) handleRename(target);
    } else if (id === "copyName") {
      if (target) void copySnapshotName(target);
    } else if (id === "delete") {
      if (target) handleDelete(target);
    } else if (id === "copyNames") {
      void copySelectedNames();
    } else if (id === "batchRename") {
      if (selectedSnapshots.length === 0) return;
      setBatchTargets(selectedSnapshots);
      setBatchRenameOpen(true);
    } else if (id === "batchDelete") {
      if (selectedSnapshots.length === 0) return;
      setBatchTargets(selectedSnapshots);
      setBatchDeleteOpen(true);
    }
  }

  /** 批量改名：逐条提交，成功与失败分别统计，最后一次性提示 */
  async function submitBatchRename(nextNames: string[]) {
    setBatchBusy(true);
    let ok = 0;
    const failed: string[] = [];
    for (let i = 0; i < batchTargets.length; i += 1) {
      const target = batchTargets[i];
      const next = nextNames[i];
      if (next === target.name) continue;
      try {
        await renameSnapshot(target.id, next);
        ok += 1;
      } catch (e) {
        failed.push(`${target.name}：${e instanceof Error ? e.message : String(e)}`);
      }
    }
    setBatchBusy(false);
    setBatchRenameOpen(false);
    setBatchTargets([]);
    if (failed.length > 0) {
      onNotify(`改名完成 ${ok} 个，失败 ${failed.length} 个：${failed[0]}`);
    } else {
      onNotify(`已改名 ${ok} 个快照`);
    }
    await load();
  }

  /** 批量删除：逐个移入回收站，失败逐条计数后统一提示 */
  async function confirmBatchDelete() {
    setBatchBusy(true);
    let ok = 0;
    const failed: string[] = [];
    for (const target of batchTargets) {
      try {
        await deleteSnapshot(target.id);
        ok += 1;
      } catch (e) {
        failed.push(`${target.name}：${e instanceof Error ? e.message : String(e)}`);
      }
    }
    setBatchBusy(false);
    setBatchDeleteOpen(false);
    setBatchTargets([]);
    setSelected(new Set());
    if (failed.length > 0) {
      onNotify(`删除完成 ${ok} 个，失败 ${failed.length} 个：${failed[0]}`);
    } else {
      onNotify(`已将 ${ok} 个快照移入回收站`);
    }
    await load();
  }

  return (
    <>
      <Panel className="h-full">
        <PanelHeader
          title="快照"
          meta={
            snapshots && (
              <span className="flex items-center gap-2.5 whitespace-nowrap">
                <span>
                  {search.trim() ? `${visible.length} / ${snapshots.length} 个` : `${snapshots.length} 个`}
                  {" · "}
                  {formatSize(totalBytes)}
                </span>
                {selected.size > 0 && (
                  <span className="text-[var(--accent)]">已选 {selected.size}</span>
                )}
              </span>
            )
          }
          actions={
            <>
              <FilterSelect
                value={sortMode}
                onChange={(value) => setPrefs({ snapshotSortMode: value })}
                icon="sort"
                label={
                  SNAPSHOT_SORT_OPTIONS.find((option) => option.value === sortMode)?.label ??
                  "创建时间排序"
                }
                title="列表顺序"
                active={false}
                options={SNAPSHOT_SORT_OPTIONS}
              />
              <GlassButton
                size="sm"
                onClick={() => setPrefs({ snapshotSortAsc: !sortAsc })}
                title={sortAsc ? "当前正序，点击切换为倒序" : "当前倒序，点击切换为正序"}
              >
                <Icon name="sort" size={13} className={sortAsc ? undefined : "rotate-180"} />
                {sortAsc ? "正序" : "倒序"}
              </GlassButton>
              <GlassButton size="sm" onClick={handleOpenDirectory}>
                <Icon name="folder" size={13} />
                快照目录
              </GlassButton>
              <GlassButton size="sm" onClick={load} disabled={loading}>
                <Icon name="refresh" size={13} />
                {loading ? "刷新中…" : "刷新"}
              </GlassButton>
            </>
          }
        />

        {/* 搜索条：按快照名称过滤，支持空格分隔的多关键词；全选与创建放在同一行 */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
          {/* 搜索框自适应铺满剩余宽度，与服务器页一致 */}
          <div className="relative min-w-[180px] flex-1 2xl:max-w-[560px]">
            <Icon
              name="search"
              size={13}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint"
            />
            <input
              className={cx("field pl-8", search ? "pr-8" : "pr-3")}
              placeholder="搜索快照名称…"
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
          {/* 多选后没有单独的批量删除入口：仍按行内「删除」逐个处理 */}
          {orderedIds.length > 0 && (
            // 固定按四个字的宽度，切换「全选 / 取消选中」时搜索框宽度不跳动；
            // 已选中时用主题色高亮，避免和旁边的「创建快照」抢视觉时被忽略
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
              disabled={loading}
              title={selected.size > 0 ? "取消全部选中" : "全选当前筛选结果"}
            >
              {selected.size > 0 ? "取消选中" : "全选"}
            </button>
          )}
          <GlassButton
            variant="primary"
            size="sm"
            onClick={() => setCreateOpen(true)}
          >
            <Icon name="plus" size={13} />
            创建快照
          </GlassButton>
        </div>

        <div ref={listRef} className="relative min-h-0 flex-1 overflow-auto p-3">
          {marquee && <div className="marquee-box" style={marquee} />}
          {snapshots === null && (
            <div className="space-y-2">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="glass-soft flex items-center gap-4 px-4 py-3.5">
                  <div className="flex-1 space-y-2">
                    <span className="skeleton w-[34%]" />
                    <span className="skeleton h-2 w-[56%]" />
                  </div>
                  <span className="skeleton h-6 w-24 rounded-[8px]" />
                </div>
              ))}
            </div>
          )}

          {snapshots !== null && snapshots.length === 0 && (
            <EmptyState
              icon="layers"
              title="还没有快照"
              desc="给当前 Mod 配置起个名字，创建第一个快照。之后可一键还原启停状态。"
            />
          )}

          {snapshots !== null && snapshots.length > 0 && visible.length === 0 && (
            <EmptyState
              icon="search"
              title="没有匹配的快照"
              desc={`没有名称包含「${search.trim()}」的快照，试试其他关键词。`}
            />
          )}

          {visible.length > 0 && (
            <div className="space-y-2">
              {visible.map((snapshot) => {
                const isSelected = selected.has(snapshot.id);
                return (
                  <div
                    key={snapshot.id}
                    data-row-key={snapshot.id}
                    onContextMenu={(event) => handleRowContextMenu(event, snapshot)}
                    className={cx(
                      "card-row group flex items-center gap-4 rounded-[var(--radius)] border px-4 py-3",
                      snapshot.corrupt
                        ? "border-[color-mix(in_srgb,var(--danger)_26%,transparent)] bg-[color-mix(in_srgb,var(--danger)_7%,transparent)]"
                        : "border-line bg-[var(--card-bg-soft)] hover:bg-[var(--card-bg)]",
                      isSelected && "is-selected",
                    )}
                  >
                    <span
                      className={cx(
                        "tile h-9 w-9",
                        snapshot.type === "full" ? "text-[var(--accent)]" : "text-[var(--info)]",
                      )}
                    >
                      <Icon name={snapshot.type === "full" ? "shield" : "layers"} size={16} />
                    </span>

                    {/* 悬浮卡片挂在名称区域：只在名称/元信息上触发，不干扰右侧操作 */}
                    <div
                      className="min-w-0 flex-1"
                      {...nameCard.bind(snapshotCardContent(snapshot))}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate text-[12.5px] font-semibold text-ink">
                          <HighlightText text={snapshot.name} query={search} />
                        </span>
                        <span className="chip">{TYPE_LABEL[snapshot.type] ?? snapshot.type}</span>
                        {snapshot.hasAddonList && <span className="chip chip-tag">含 addonlist</span>}
                        {snapshot.corrupt && <span className="badge badge-warn">已损坏</span>}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-faint">
                        <span className="font-mono">{formatTime(snapshot.createdAt)}</span>
                        <span className="text-faint/50">·</span>
                        <span>{snapshot.itemCount} 个 Mod</span>
                        <span className="text-faint/50">·</span>
                        <span>{formatSize(snapshot.totalBytes)}</span>
                        {snapshot.corrupt && snapshot.error && (
                          <>
                            <span className="text-faint/50">·</span>
                            <span className="text-[var(--danger)]">{snapshot.error}</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <RowAction
                        variant="glass"
                        onClick={() => previewRestore(snapshot)}
                      disabled={snapshot.corrupt || busyId === snapshot.id}
                    >
                      {planLoading && busyId === snapshot.id ? "检查中…" : "恢复"}
                    </RowAction>
                    <RowAction onClick={() => handleRename(snapshot)} disabled={snapshot.corrupt}>
                      改名
                    </RowAction>
                    <RowAction
                      variant="danger"
                      icon="trash"
                      onClick={() => handleDelete(snapshot)}
                      disabled={busyId === snapshot.id}
                    >
                      删除
                    </RowAction>
                  </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Panel>

      {/* 创建快照弹窗：名称 + 类型，提交后由进度弹窗接管 */}
      {createOpen && (
        <Modal
          title="创建快照"
          subtitle="记录当前 Mod 的启停状态，之后可一键还原"
          size="sm"
          onClose={() => !creating && setCreateOpen(false)}
          dismissable={!creating}
          showClose={!creating}
          footer={
            <>
              <GlassButton
                size="sm"
                variant="ghost"
                onClick={() => setCreateOpen(false)}
                disabled={creating}
              >
                取消
              </GlassButton>
              <GlassButton
                size="sm"
                variant="primary"
                onClick={handleCreate}
                disabled={creating || name.trim() === ""}
              >
                <Icon name="plus" size={13} />
                {creating ? "创建中…" : "创建快照"}
              </GlassButton>
            </>
          }
        >
          <ModalField label="快照名称">
            <input
              className="field"
              placeholder="如：全开档 / 纯净档"
              value={name}
              maxLength={80}
              autoFocus
              onChange={(e) => setName(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleCreate();
              }}
            />
          </ModalField>

          <ModalField label="快照类型">
            <Segmented
              value={type}
              onChange={setType}
              options={[
                { value: "filename", label: "文件名快照" },
                { value: "full", label: "完整备份" },
              ]}
            />
          </ModalField>

          <p className="rounded-[10px] border border-line bg-[var(--card-bg-soft)] px-3 py-2 text-[11px] leading-relaxed text-faint">
            {type === "filename"
              ? "文件名快照只记录根目录 VPK 名称与启停状态，不复制文件，秒级完成。"
              : "完整备份会把根目录 VPK、同名图片和 addonlist.txt 打包成 zip，带 SHA-256 校验。"}
          </p>
        </Modal>
      )}

      {/* 创建进度弹窗：创建期间展示，完成后自动关闭并刷新列表 */}
      {creating && (
        <Modal
          title="正在创建快照"
          subtitle={type === "filename" ? "文件名快照" : "完整备份"}
          size="sm"
          zIndex={60}
          onClose={() => undefined}
          dismissable={false}
          showClose={false}
          footer={
            <span className="text-[11px] text-faint">
              创建期间请勿关闭应用，文件较多时会持续一段时间。
            </span>
          }
        >
          <ProgressBody progress={progress} fallback="正在准备…" />

          <p className="mt-3 text-[11px] leading-relaxed text-faint">
            {type === "filename"
              ? "文件名快照只记录根目录 VPK 名称与启停状态，不复制文件。"
              : "完整备份会把根目录 VPK、同名图片和 addonlist.txt 打包成 zip，带 SHA-256 校验。"}
          </p>
        </Modal>
      )}

      {/* 检查恢复计划进度弹窗：完整备份要逐个校验 SHA-256，文件大时会持续一段时间 */}
      {checkingPlan && (
        <Modal
          title="正在检查恢复计划"
          subtitle={checkingPlan.name}
          size="sm"
          onClose={() => undefined}
          dismissable={false}
          showClose={false}
          footer={
            <span className="text-[11px] text-faint">检查只读取文件，不会改动 addons。</span>
          }
        >
          <ProgressBody progress={progress} fallback="正在准备检查…" />
        </Modal>
      )}

      {/* 执行恢复进度弹窗：解压校验 + 逐个还原文件。
          此时「恢复预览」弹窗仍挂在页面上，必须用更高层级才能盖住它 */}
      {restoring && (
        <Modal
          title="正在恢复快照"
          subtitle={restoring.name}
          size="sm"
          zIndex={60}
          onClose={() => undefined}
          dismissable={false}
          showClose={false}
          footer={
            <span className="text-[11px] text-faint">
              恢复期间请勿关闭应用，失败会自动回滚。
            </span>
          }
        >
          <ProgressBody progress={progress} fallback="正在准备恢复…" />
        </Modal>
      )}

      {/* 卡片右键菜单：单条与批量共用 Mod 库那套毛玻璃浮层 */}
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          entries={contextMenu.snapshot ? singleMenuEntries(contextMenu.snapshot) : batchMenuEntries()}
          onSelect={handleContextMenuSelect}
          onClose={() => setContextMenu(null)}
        />
      )}

      {/* 批量改名：弹窗内实时预览，提交时逐条改名 */}
      {batchRenameOpen && (
        <BatchRenameDialog
          names={batchTargets.map((s) => s.name)}
          busy={batchBusy}
          onClose={() => {
            if (batchBusy) return;
            setBatchRenameOpen(false);
            setBatchTargets([]);
          }}
          onSubmit={(nextNames) => void submitBatchRename(nextNames)}
        />
      )}

      {/* 批量删除确认：逐个移入回收站，失败逐条提示 */}
      {batchDeleteOpen && (
        <ConfirmDialog
          title="删除所选快照"
          message={`确定删除选中的 ${batchTargets.length} 个快照？`}
          details={[
            "快照会移入回收站，可在回收站恢复",
            "逐个删除，遇到损坏或占用会跳过并在完成后提示",
          ]}
          confirmText="删除"
          tone="danger"
          icon="trash"
          busy={batchBusy}
          onCancel={() => {
            if (batchBusy) return;
            setBatchDeleteOpen(false);
            setBatchTargets([]);
          }}
          onConfirm={() => void confirmBatchDelete()}
        />
      )}

      {plan && (
        <Modal
          title="恢复预览"
          subtitle={`${TYPE_LABEL[plan.type]} · ${plan.actions.length} 项操作`}
          size="lg"
          origin={planOrigin}
          onClose={() => {
            setPlan(null);
            setPlanOrigin(null);
          }}
          footer={
            <>
              <GlassButton
                size="sm"
                variant="ghost"
                onClick={() => {
                  setPlan(null);
                  setPlanOrigin(null);
                }}
              >
                取消
              </GlassButton>
              <GlassButton
                size="sm"
                variant="primary"
                onClick={executeRestore}
                disabled={!plan.executable || busyId === plan.snapshotId}
              >
                {busyId === plan.snapshotId ? "恢复中…" : "确认恢复"}
              </GlassButton>
            </>
          }
        >
          <div className="mb-4 grid grid-cols-5 gap-3 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3">
            <Stat label="启用" value={plan.enableCount} tone="ok" />
            <Stat label="禁用" value={plan.disableCount} />
            <Stat label="还原" value={plan.restoreCount} tone="accent" />
            <Stat label="跳过" value={plan.skipCount} tone="warn" />
            <Stat label="缺失" value={plan.missingCount} tone={plan.missingCount > 0 ? "danger" : "default"} />
          </div>

          {plan.blockers.length > 0 && (
            <div className="note note-danger mb-3">
              <strong className="mb-1 block text-[11.5px]">存在阻断项，无法执行恢复</strong>
              {plan.blockers.map((b) => (
                <div key={b}>· {b}</div>
              ))}
            </div>
          )}

          {plan.warnings.length > 0 && (
            <div className="note note-warn mb-3">
              {plan.warnings.map((w) => (
                <div key={w}>· {w}</div>
              ))}
            </div>
          )}

          <div className="space-y-1">
            {plan.actions.length === 0 && <p className="py-6 text-center text-[12px] text-faint">没有需要执行的操作。</p>}
            {plan.actions.map((action, index) => (
              <div
                key={`${action.fileName}-${index}`}
                className="flex items-center gap-3 rounded-[9px] border border-line bg-[var(--card-bg-soft)] px-3 py-2"
              >
                <span className={cx("badge shrink-0", ACTION_BADGE[action.kind] ?? "badge-off")}>
                  {ACTION_LABEL[action.kind] ?? action.kind}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-ink" title={action.fileName}>
                  {action.fileName}
                </span>
                <span className="shrink-0 text-[11px] text-faint">{action.detail}</span>
              </div>
            ))}
          </div>
        </Modal>
      )}

      {renaming && (
        <PromptDialog
          title="重命名快照"
          subtitle="只改显示名称，不影响快照内容与目录"
          label="快照名称"
          defaultValue={renaming.name}
          placeholder="如：全开档 / 纯净档"
          hint="最多 80 个字符，名称在列表中唯一即可"
          confirmText="保存"
          busy={renamingBusy}
          onCancel={() => setRenaming(null)}
          onConfirm={submitRename}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title="删除快照"
          message={
            <>
              确定要删除快照
              <strong className="mx-1 text-ink">「{deleting.name}」</strong>
              吗？快照会移入回收站，可在回收站恢复。
            </>
          }
          details={[
            `${deleting.itemCount} 个 Mod · ${formatSize(deleting.totalBytes)}`,
            "快照会移入回收站，可随时恢复或彻底删除",
          ]}
          confirmText="删除快照"
          tone="danger"
          icon="trash"
          busy={busyId === deleting.id}
          onCancel={() => setDeleting(null)}
          onConfirm={confirmDelete}
        />
      )}
      {/* 名称悬浮卡片：portal 到 body，避免被列表滚动容器裁掉 */}
      {nameCard.node}
    </>
  );
}
