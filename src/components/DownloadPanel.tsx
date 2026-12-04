/**
 * 下载管理：公共下载任务页。
 *
 * <p>下载任务已从创意工坊拆成公共模块，工坊、直链等任何来源都汇到这里的同一份任务列表，
 * 后续新增下载来源时不需要再改这个页面。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DOWNLOAD_STREAM_URL,
  cancelDownloadTask,
  clearFinishedDownloads,
  deleteDownloadFile,
  getDownloadTasks,
  removeDownloadRecord,
  retryDownloadTask,
  type DownloadDeleteCandidate,
  type DownloadSource,
  type DownloadTask,
  type DownloadTaskStatus,
} from "../api";
import { Icon } from "./Icon";
import { GlassButton } from "./GlassButton";
import { ConfirmDialog, EmptyState, HighlightText, Modal, Panel, PanelHeader, RowAction } from "./ui";
import { cx } from "../lib/cx";
import { useUiPrefs } from "../lib/uiPrefs";
import { matchText, type SearchField } from "../lib/textSearch";

interface Props {
  onNotify: (msg: string) => void;
  /** 下载完成时通知外层刷新 Mod 列表 */
  onDownloaded?: () => void;
}

const STATUS_LABEL: Record<DownloadTaskStatus, string> = {
  pending: "排队中",
  downloading: "下载中",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

const STATUS_BADGE: Record<DownloadTaskStatus, string> = {
  pending: "badge-warn",
  downloading: "badge-accent",
  completed: "badge-ok",
  failed: "badge-danger",
  cancelled: "badge-off",
};

/** 来源标签：公共模块下不同来源共用一个列表，用徽章区分 */
const SOURCE_LABEL: Record<DownloadSource, string> = {
  workshop: "工坊",
  direct: "直链",
  other: "其他",
};

type Filter = "all" | "active" | "finished";

const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "active", label: "进行中" },
  { value: "finished", label: "已结束" },
];

/**
 * 可搜字段清单：搜索与高亮只遍历这份配置。
 *
 * <p>以后新增下载内容（作者、标签、保存目录等）只需在这里加一行，
 * 搜索框提示文案也会跟着自动更新。
 */
const SEARCH_FIELDS: SearchField<DownloadTask>[] = [
  { label: "Mod 名", text: (task) => task.title },
  { label: "文件名", text: (task) => task.filename },
  { label: "来源", text: (task) => SOURCE_LABEL[task.source] ?? task.source },
  { label: "来源 ID", text: (task) => task.sourceId },
];

/** 搜索框提示由字段清单自动拼出，避免文案与实际可搜内容脱节 */
const SEARCH_PLACEHOLDER = `搜索${SEARCH_FIELDS.map((field) => field.label).join(" / ")}…`;

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024 * 1024) return (bytes / 1024 / 1024 / 1024).toFixed(2) + " GB";
  if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + " MB";
  if (bytes >= 1024) return (bytes / 1024).toFixed(0) + " KB";
  return bytes + " B";
}

function isActive(status: DownloadTaskStatus): boolean {
  return status === "pending" || status === "downloading";
}

function upsertTask(list: DownloadTask[], task: DownloadTask): DownloadTask[] {
  const index = list.findIndex((item) => item.id === task.id);
  if (index < 0) return [...list, task];
  const next = list.slice();
  next[index] = task;
  return next;
}

export function DownloadPanel({ onNotify, onDownloaded }: Props) {
  const [tasks, setTasks] = useState<DownloadTask[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  // 搜索词：与状态筛选正交，切换 tab 不丢失关键字
  const [search, setSearch] = useState("");
  const [clearing, setClearing] = useState(false);
  const statusRef = useRef<Record<string, DownloadTaskStatus>>({});
  const onDownloadedRef = useRef(onDownloaded);
  onDownloadedRef.current = onDownloaded;
  const [prefs] = useUiPrefs();

  // 删除确认：记录待删任务、是否同时删记录、候选路径（用户选择后回填）
  const [deleting, setDeleting] = useState<DownloadTask | null>(null);
  const [deleteRecord, setDeleteRecord] = useState(false);
  const [deletingBusy, setDeletingBusy] = useState(false);
  // 多个候选时弹出选择
  const [choosing, setChoosing] = useState<{
    task: DownloadTask;
    candidates: DownloadDeleteCandidate[];
    removeRecord: boolean;
  } | null>(null);
  // 只移除记录（不动文件）的确认弹窗
  const [removing, setRemoving] = useState<DownloadTask | null>(null);
  const [removingBusy, setRemovingBusy] = useState(false);
  // 正在重试的任务 ID：按钮置忙，避免连点生成多条任务
  const [retryingId, setRetryingId] = useState<string | null>(null);

  // 打开删除弹窗时，「同时删除记录」的初值取自界面偏好
  function openDelete(task: DownloadTask) {
    setDeleting(task);
    setDeleteRecord(prefs.deleteDownloadRecord);
  }

  /** 任务状态更新：首次从非完成态切到完成时通知外层刷新 Mod 列表 */
  const applyTask = useCallback((task: DownloadTask) => {
    const previous = statusRef.current[task.id];
    statusRef.current[task.id] = task.status;
    setTasks((list) => upsertTask(list, task));
    if (previous !== "completed" && task.status === "completed") {
      onDownloadedRef.current?.();
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    setLoading(true);
    getDownloadTasks()
      .then((list) => {
        if (disposed) return;
        const next: Record<string, DownloadTaskStatus> = {};
        for (const task of list) next[task.id] = task.status;
        statusRef.current = next;
        setTasks(list);
      })
      .catch((e) => {
        if (!disposed) onNotify("读取下载任务失败：" + (e instanceof Error ? e.message : String(e)));
      })
      .finally(() => {
        if (!disposed) setLoading(false);
      });

    // 进度由后端 SSE 主动推送，与工坊面板共用同一条流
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
  }, [applyTask, onNotify]);

  async function handleCancel(task: DownloadTask) {
    try {
      await cancelDownloadTask(task.id);
      onNotify("已请求取消下载");
    } catch (e) {
      onNotify("取消失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  async function handleClearFinished() {
    if (clearing) return;
    setClearing(true);
    try {
      const removed = await clearFinishedDownloads();
      setTasks((list) => list.filter((task) => isActive(task.status)));
      onNotify(removed > 0 ? `已清理 ${removed} 条已结束任务` : "没有可清理的任务");
    } catch (e) {
      onNotify("清理失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setClearing(false);
    }
  }

  const activeCount = tasks.filter((task) => isActive(task.status)).length;
  const finishedCount = tasks.length - activeCount;
  const keyword = search.trim();

  // 状态筛选与关键词过滤是两个独立维度：先按 tab 收窄，再按关键词收窄（AND）
  const statusMatched = useMemo(() => {
    return tasks.filter((task) => {
      if (filter === "active") return isActive(task.status);
      if (filter === "finished") return !isActive(task.status);
      return true;
    });
  }, [tasks, filter]);

  const visible = useMemo(
    () => (keyword ? statusMatched.filter((task) => matchText(task, keyword, SEARCH_FIELDS)) : statusMatched),
    [statusMatched, keyword],
  );

  // 命中的任务被当前 tab 挡在外面的条数：空状态据此提示用户切到「全部」
  const hiddenByFilter = useMemo(() => {
    if (!keyword) return 0;
    return tasks.filter(
      (task) => !statusMatched.includes(task) && matchText(task, keyword, SEARCH_FIELDS),
    ).length;
  }, [tasks, statusMatched, keyword]);

  /** 重新拉取任务列表，保证与服务端一致 */
  const refresh = useCallback(async () => {
    const list = await getDownloadTasks();
    statusRef.current = Object.fromEntries(list.map((item) => [item.id, item.status]));
    setTasks(list);
    return list;
  }, []);

  /** 执行删除：path 为空表示自动定位；命中多个候选时转为选择弹窗 */
  async function runDelete(task: DownloadTask, path: string | null, removeRecord: boolean) {
    setDeletingBusy(true);
    try {
      const result = await deleteDownloadFile(task.id, path, removeRecord);
      if (result.needChoose) {
        // 多个候选：收起确认弹窗，改为让用户选具体文件
        setDeleting(null);
        setChoosing({ task, candidates: result.candidates, removeRecord });
        return;
      }
      setDeleting(null);
      setChoosing(null);
      if (result.deleted) {
        onNotify(result.message || "已删除文件");
      } else {
        onNotify(result.message || "文件未删除");
      }
      // 记录可能在服务端被移除或清空路径：重新拉取列表保证一致
      await refresh();
      onDownloadedRef.current?.();
    } catch (e) {
      onNotify("删除失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setDeletingBusy(false);
    }
  }

  /** 只移除记录，不触碰磁盘文件：用于文件已删除 / 失败 / 已取消的任务 */
  async function runRemoveRecord() {
    if (!removing) return;
    setRemovingBusy(true);
    try {
      await removeDownloadRecord(removing.id);
      setRemoving(null);
      onNotify("已移除下载记录");
      await refresh();
    } catch (e) {
      onNotify("移除记录失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setRemovingBusy(false);
    }
  }

  /** 重试：后端按原地址新建任务并移除旧记录，这里直接重新拉取列表 */
  async function handleRetry(task: DownloadTask) {
    if (retryingId) return;
    setRetryingId(task.id);
    try {
      await retryDownloadTask(task.id);
      onNotify("已重新加入下载队列");
      await refresh();
    } catch (e) {
      onNotify("重试失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setRetryingId(null);
    }
  }

  return (
    <Panel className="h-full">
      <PanelHeader
        title="下载管理"
        meta={
          <span>
            {keyword
              ? `命中 ${visible.length} / 共 ${tasks.length} 个任务`
              : `${tasks.length} 个任务`}
            {activeCount > 0 ? ` · ${activeCount} 个进行中` : ""}
          </span>
        }
        actions={
          <>
            {/* 宽度要放得下完整 placeholder：提示由字段清单拼出，字段增加后同步变长 */}
            <div className="relative w-[300px] shrink-0">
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
            <div className="flex items-center gap-0.5 rounded-[9px] border border-line bg-[var(--card-bg-soft)] p-0.5">
              {FILTERS.map((item) => (
                <button
                  key={item.value}
                  className={cx(
                    "rounded-[7px] px-2.5 py-1 text-[11.5px] transition-colors",
                    filter === item.value ? "bg-[var(--accent-soft)] text-ink" : "text-dim hover:text-ink",
                  )}
                  onClick={() => setFilter(item.value)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <GlassButton size="sm" onClick={handleClearFinished} disabled={clearing || finishedCount === 0}>
              <Icon name="trash" size={13} />
              {clearing ? "清理中…" : "清理已结束"}
            </GlassButton>
          </>
        }
      />

      <div className="min-h-0 flex-1 overflow-auto p-3">
        {visible.length === 0 && (
          <EmptyState
            icon={keyword ? "search" : "download"}
            title={
              loading
                ? "正在读取下载任务…"
                : tasks.length === 0
                  ? "还没有下载任务"
                  : keyword
                    ? "没有匹配的下载任务"
                    : "没有符合筛选的任务"
            }
            desc={
              tasks.length === 0
                ? "在创意工坊或其它下载入口发起下载后，任务会出现在这里统一管理。"
                : keyword && hiddenByFilter > 0
                  ? `当前筛选为「${FILTERS.find((item) => item.value === filter)?.label}」，另有 ${hiddenByFilter} 条匹配任务在其它分类里。`
                  : keyword
                    ? "换个关键词，或清空搜索查看全部任务。"
                    : "切换到「全部」查看其它状态的任务。"
            }
            action={
              keyword && hiddenByFilter > 0 ? (
                <GlassButton size="sm" onClick={() => setFilter("all")}>
                  切到全部
                </GlassButton>
              ) : keyword ? (
                <GlassButton size="sm" variant="ghost" onClick={() => setSearch("")}>
                  清空搜索
                </GlassButton>
              ) : undefined
            }
          />
        )}

        <div className="space-y-2">
          {visible.map((task) => (
            <div
              key={task.id}
              className="rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3 transition-colors hover:bg-[var(--card-bg)]"
            >
              <div className="flex items-start gap-3">
                <span className="tile h-9 w-9 shrink-0 text-[var(--accent)]">
                  <Icon name="download" size={16} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="truncate text-[12.5px] font-semibold text-ink"
                      title={task.title}
                    >
                      <HighlightText text={task.title} query={keyword} />
                    </span>
                    <span className="chip shrink-0">{SOURCE_LABEL[task.source] ?? task.source}</span>
                    <span className={cx("badge shrink-0", STATUS_BADGE[task.status])}>
                      {STATUS_LABEL[task.status] ?? task.status}
                    </span>
                  </div>
                  <p className="mt-1 truncate font-mono text-[11px] text-dim" title={task.filename}>
                    <HighlightText text={task.filename} query={keyword} />
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {isActive(task.status) ? (
                    <RowAction variant="danger" onClick={() => handleCancel(task)}>
                      取消
                    </RowAction>
                  ) : (
                    <>
                      <span className="mr-1 font-mono text-[10.5px] text-faint">{task.createdAt}</span>
                      {task.status === "completed" && task.fileDeleted && (
                        <span className="chip text-faint">文件已删除</span>
                      )}
                      {/* 失败 / 已取消可以从头再下一次，避免用户回工坊重新找同一个物品 */}
                      {(task.status === "failed" || task.status === "cancelled") && (
                        <RowAction
                          variant="primary"
                          icon="refresh"
                          disabled={retryingId === task.id}
                          onClick={() => handleRetry(task)}
                          title="按原下载地址重新下载（从 0 开始，不续传）"
                        >
                          {retryingId === task.id ? "重试中…" : "重试"}
                        </RowAction>
                      )}
                      {task.status === "completed" && !task.fileDeleted && (
                        <RowAction
                          variant="danger"
                          icon="trash"
                          onClick={() => openDelete(task)}
                          title="删除文件"
                        />
                      )}
                      {/* 终态任务都可以只移除记录（不动磁盘文件） */}
                      <RowAction
                        variant="ghost"
                        icon="close"
                        onClick={() => setRemoving(task)}
                        title="只移除这条下载记录，不删除文件"
                      />
                    </>
                  )}
                </div>
              </div>

              {/* 失败 / 已取消的任务不再渲染进度条：残留的 98% 会让人误以为还卡在半路 */}
              {task.status === "failed" || task.status === "cancelled" ? (
                <p
                  className={cx(
                    "mt-2.5 line-clamp-2 text-[10.5px]",
                    task.status === "failed" ? "text-[var(--danger)]" : "text-faint",
                  )}
                >
                  {task.status === "failed"
                    ? task.error || "下载失败，可点击「重试」重新下载"
                    : "任务已取消，可点击「重试」重新下载"}
                </p>
              ) : (
                <>
                  <div className="mt-2.5 progress">
                    <i style={{ width: `${Math.min(100, Math.max(0, task.progress))}%` }} />
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2 text-[10.5px] text-faint">
                    <span className="truncate font-mono">
                      {formatBytes(task.downloadedBytes)}
                      {task.totalBytes > 0 ? " / " + formatBytes(task.totalBytes) : ""}
                      {task.status === "downloading" && task.speedBytesPerSec > 0
                        ? ` · ${formatBytes(task.speedBytesPerSec)}/s`
                        : ""}
                    </span>
                    <span className="shrink-0 font-mono">{task.progress}%</span>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* 删除确认：说明删除语义（工坊入回收站 / 直链不可恢复），并让用户勾选是否同时删记录 */}
      {deleting && (() => {
        const isWorkshop = deleting.source === "workshop";
        return (
          <Modal
            title="删除下载文件"
            subtitle="文件删除后无法从本页恢复"
            size="sm"
            dismissable={!deletingBusy}
            onClose={() => !deletingBusy && setDeleting(null)}
            footer={
              <>
                <GlassButton size="sm" variant="ghost" onClick={() => setDeleting(null)} disabled={deletingBusy}>
                  取消
                </GlassButton>
                <GlassButton
                  size="sm"
                  variant="danger"
                  onClick={() => runDelete(deleting, null, deleteRecord)}
                  disabled={deletingBusy}
                >
                  {deletingBusy ? "删除中…" : "删除文件"}
                </GlassButton>
              </>
            }
          >
            <div className="flex gap-3">
              <span className="tile mt-0.5 h-9 w-9 shrink-0 text-[var(--danger)]">
                <Icon name="trash" size={17} />
              </span>
              <div className="min-w-0 flex-1 space-y-2.5">
                <p className="text-[12.5px] leading-relaxed text-dim">
                  确定删除
                  <strong className="mx-1 text-ink">「{deleting.title}」</strong>
                  的文件吗？
                </p>
                <p className="text-[11px] leading-relaxed text-faint">
                  {isWorkshop
                    ? "工坊文件会移入回收站，可在回收站中恢复。"
                    : "直链文件将被直接删除，不可恢复。"}
                </p>
                <label className="flex cursor-pointer items-center gap-2 rounded-[8px] border border-line bg-[var(--card-bg-soft)] px-2.5 py-2">
                  <input
                    type="checkbox"
                    className="checkbox"
                    checked={deleteRecord}
                    onChange={(e) => setDeleteRecord(e.currentTarget.checked)}
                  />
                  <span className="text-[11.5px] text-dim">同时删除这条下载记录</span>
                </label>
                <p className="text-[10.5px] text-faint">
                  不勾选时只删除文件，任务记录保留并标记为「文件已删除」。
                </p>
              </div>
            </div>
          </Modal>
        );
      })()}

      {/* 多个候选：让用户确认具体删哪一个，避免误删同名/同大小文件 */}
      {choosing && (
        <Modal
          title="选择要删除的文件"
          subtitle="找到多个可能匹配的文件，请确认后再删除"
          onClose={() => setChoosing(null)}
          footer={
            <GlassButton size="sm" variant="ghost" onClick={() => setChoosing(null)}>
              取消
            </GlassButton>
          }
        >
          <div className="space-y-2">
            {choosing.candidates.map((candidate) => (
              <div
                key={candidate.path}
                className="rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-3 py-2.5"
              >
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[12px] font-medium text-ink" title={candidate.fileName}>
                      {candidate.fileName}
                    </p>
                    <p className="mt-0.5 truncate font-mono text-[10.5px] text-faint" title={candidate.path}>
                      {candidate.path}
                    </p>
                    <p className="mt-1 flex items-center gap-2 text-[10.5px] text-faint">
                      <span className="chip">{candidate.reason}</span>
                      <span>{formatBytes(candidate.sizeBytes)}</span>
                    </p>
                  </div>
                  <RowAction
                    variant="danger"
                    disabled={deletingBusy}
                    onClick={() => runDelete(choosing.task, candidate.path, choosing.removeRecord)}
                  >
                    删除
                  </RowAction>
                </div>
              </div>
            ))}
          </div>
        </Modal>
      )}
      {/* 只移除记录：不改动磁盘文件 */}
      {removing && (
        <ConfirmDialog
          title="移除下载记录"
          tone="danger"
          icon="close"
          message={
            <>
              确定从下载管理里移除
              <strong className="mx-1 text-ink">「{removing.title}」</strong>
              这条记录吗？
            </>
          }
          details={
            removing.fileDeleted
              ? ["只移除记录，文件此前已删除，不受影响。"]
              : ["只移除记录，不会删除磁盘上的文件。", "如需删除文件，请改用垃圾桶按钮。"]
          }
          confirmText="移除记录"
          busy={removingBusy}
          onCancel={() => !removingBusy && setRemoving(null)}
          onConfirm={runRemoveRecord}
        />
      )}
    </Panel>
  );
}
