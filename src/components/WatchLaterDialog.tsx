import { useState } from "react";
import { workshopImageUrl, type WatchLaterItem } from "../api";
import { DOWNLOAD_UI, type DownloadUiState } from "../lib/downloadUi";
import { cx } from "../lib/cx";
import { GlassButton } from "./GlassButton";
import { Icon } from "./Icon";
import { ConfirmDialog, EmptyState, Modal } from "./ui";

/** 与工坊列表保持一致的数量缩写 */
function formatNumber(value: number): string {
  if (!value) return "0";
  if (value >= 10000) return (value / 10000).toFixed(1) + "w";
  if (value >= 1000) return (value / 1000).toFixed(1) + "k";
  return String(value);
}

/** 加入时间按本地时区显示成「MM-DD HH:mm」；列表按加入时间倒序，用户一眼能对上顺序 */
function formatAddedAt(value?: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

interface Props {
  items: WatchLaterItem[];
  /** 首次加载中：只有列表为空时才显示骨架，避免刷新闪烁 */
  loading: boolean;
  /** 正在加入/移出的工坊 ID */
  busyIds: string[];
  /** 正在清空 */
  clearing: boolean;
  /** 列表卡片上正在拉详情准备下载的工坊 ID */
  preparingIds: string[];
  /** 磁盘上已存在 <工坊ID>.vpk 的工坊 ID：用于显示「已下载」 */
  downloadedIds: Set<string>;
  downloadStateOf: (id: string) => { state: DownloadUiState; progress: number };
  onClose: () => void;
  onOpenDetail: (item: WatchLaterItem) => void;
  onRemove: (item: WatchLaterItem) => void;
  onDownload: (item: WatchLaterItem, origin: DOMRect) => void;
  onClear: () => void;
}

/**
 * 「稍后再看」弹窗。
 *
 * <p>与参考项目一样只承担「先记下来、稍后处理」：列表展示加入时的快照（封面、标题、统计与加入时间），
 * 每行可以回到工坊详情、直接下载或移出；清空只清记录，不动已下载的 VPK。
 *
 * <p>视觉沿用本项目的毛玻璃弹窗：外层走 Modal，行卡片用 --card-bg-soft + 描边，
 * 打开详情复用工坊页的页面级过渡，因此这里不自己画详情。
 */
export function WatchLaterDialog({
  items,
  loading,
  busyIds,
  clearing,
  preparingIds,
  downloadedIds,
  downloadStateOf,
  onClose,
  onOpenDetail,
  onRemove,
  onDownload,
  onClear,
}: Props) {
  const [confirmClear, setConfirmClear] = useState(false);

  return (
    <Modal
      title="稍后再看"
      subtitle={
        items.length > 0
          ? `${items.length} 个物品 · 打开查看详情，或直接下载`
          : "先标记想装的物品，稍后回来处理"
      }
      size="lg"
      onClose={onClose}
      extra={
        <GlassButton
          size="xs"
          variant="ghost"
          disabled={items.length === 0 || clearing}
          title="清空稍后再看（不会删除已下载的文件）"
          onClick={() => setConfirmClear(true)}
        >
          <Icon name={clearing ? "refresh" : "trash"} size={12} className={clearing ? "animate-spin" : undefined} />
          清空
        </GlassButton>
      }
    >
      {loading && items.length === 0 ? (
        <div className="space-y-2" aria-label="正在加载稍后再看">
          {[0, 1, 2].map((index) => (
            <div
              key={index}
              className="flex items-center gap-3 rounded-[10px] border border-line bg-[var(--card-bg-soft)] p-2"
            >
              <div className="h-[54px] w-[90px] shrink-0 animate-pulse rounded-[7px] bg-[var(--inset)]" />
              <div className="min-w-0 flex-1 space-y-2">
                <div className="h-3 w-2/3 animate-pulse rounded bg-[var(--inset)]" />
                <div className="h-2.5 w-1/3 animate-pulse rounded bg-[var(--inset)]" />
              </div>
            </div>
          ))}
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon="clock"
          title="暂无稍后再看的物品"
          desc="在工坊卡片右上角点时钟，或在物品详情里点「稍后再看」，之后从这里继续。"
          action={
            <GlassButton size="sm" onClick={onClose}>
              去工坊挑选
            </GlassButton>
          }
        />
      ) : (
        <div className="space-y-1.5">
          {items.map((item) => {
            const busy = busyIds.includes(item.publishedFileId);
            const preparing = preparingIds.includes(item.publishedFileId);
            const downloaded = downloadedIds.has(item.publishedFileId);
            const { state, progress } = downloadStateOf(item.publishedFileId);
            const ui = DOWNLOAD_UI[state];
            const spinning = state === "queued" || state === "downloading";
            return (
              <div
                key={item.publishedFileId}
                role="button"
                tabIndex={0}
                className={cx(
                  "group flex cursor-pointer items-center gap-3 rounded-[10px] border border-line bg-[var(--card-bg-soft)] p-2",
                  "transition-colors hover:border-[color-mix(in_srgb,var(--accent)_38%,transparent)] hover:bg-[var(--card-bg)]",
                  "focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--accent)_45%,transparent)] focus-visible:outline-none",
                )}
                onClick={() => onOpenDetail(item)}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onOpenDetail(item);
                  }
                }}
                title={item.title}
              >
                <div className="relative h-[54px] w-[90px] shrink-0 overflow-hidden rounded-[7px] border border-line bg-[var(--inset)]">
                  {item.previewUrl ? (
                    <img
                      className="h-full w-full object-cover"
                      src={workshopImageUrl(item.previewUrl)}
                      alt=""
                      loading="lazy"
                    />
                  ) : (
                    <span className="grid h-full place-items-center text-[9px] text-faint">无预览</span>
                  )}
                  {item.fileType === 2 && (
                    <span className="absolute top-1 left-1 rounded-[4px] bg-[color-mix(in_srgb,var(--violet)_78%,black)] px-1 py-px text-[9px] leading-[1.4] font-semibold text-white">
                      合集
                    </span>
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-[12px] leading-snug font-medium text-ink">{item.title}</p>
                  <p className="mt-1 flex min-w-0 items-center gap-1.5 text-[10.5px] text-faint">
                    <span className="shrink-0 font-mono">#{item.publishedFileId}</span>
                    {formatAddedAt(item.addedAt) && (
                      <>
                        <span className="shrink-0">·</span>
                        <span className="shrink-0">{formatAddedAt(item.addedAt)} 加入</span>
                      </>
                    )}
                    {item.views > 0 && (
                      <>
                        <span className="shrink-0">·</span>
                        <span className="shrink-0">浏览 {formatNumber(item.views)}</span>
                      </>
                    )}
                    {item.favorited > 0 && (
                      <>
                        <span className="shrink-0">·</span>
                        <span className="shrink-0">收藏 {formatNumber(item.favorited)}</span>
                      </>
                    )}
                    {downloaded && (
                      <span className="ml-0.5 shrink-0 rounded-[4px] border border-[color-mix(in_srgb,var(--ok)_45%,transparent)] px-1 text-[9.5px] leading-[1.4] font-semibold text-[var(--ok)]">
                        已下载
                      </span>
                    )}
                  </p>
                </div>

                <div
                  className="flex shrink-0 items-center gap-1.5"
                  onClick={(event) => event.stopPropagation()}
                >
                  <GlassButton size="xs" onClick={() => onOpenDetail(item)} title="打开工坊详情">
                    <Icon name="external" size={10} />
                    打开
                  </GlassButton>
                  {preparing ? (
                    <GlassButton size="xs" variant="glass" disabled title="正在读取工坊详情">
                      <Icon name="refresh" size={10} className="animate-spin" />
                      准备中
                    </GlassButton>
                  ) : (
                    <GlassButton
                      size="xs"
                      variant={state === "idle" || state === "failed" ? "primary" : "glass"}
                      disabled={state !== "idle" && state !== "failed"}
                      title={state === "completed" ? "磁盘上已存在该工坊文件" : "直接加入下载队列"}
                      onClick={(event) => onDownload(item, event.currentTarget.getBoundingClientRect())}
                    >
                      <Icon
                        name={ui.icon}
                        size={10}
                        className={spinning ? "animate-spin" : undefined}
                      />
                      {ui.label(progress)}
                    </GlassButton>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost btn-square btn-xs text-faint hover:text-[var(--danger)]"
                    disabled={busy}
                    title="移出稍后再看"
                    aria-label="移出稍后再看"
                    onClick={() => onRemove(item)}
                  >
                    <Icon
                      name={busy ? "refresh" : "trash"}
                      size={12}
                      className={busy ? "animate-spin" : undefined}
                    />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {confirmClear && (
        <ConfirmDialog
          title="清空稍后再看"
          message={
            <>
              确定清空全部 <span className="font-mono text-ink">{items.length}</span> 个稍后再看的物品？
            </>
          }
          details={["只移除记录，不会删除已下载的 VPK 文件", "清空后无法恢复，需要重新加入"]}
          confirmText="清空"
          icon="trash"
          busy={clearing}
          zIndex={60}
          onCancel={() => !clearing && setConfirmClear(false)}
          onConfirm={() => {
            setConfirmClear(false);
            onClear();
          }}
        />
      )}
    </Modal>
  );
}