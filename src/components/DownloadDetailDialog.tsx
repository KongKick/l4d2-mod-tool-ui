import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  formatSize,
  getDownloadTaskDetail,
  workshopImageUrl,
  type DownloadTaskDetail,
  type DownloadTaskStatus,
} from "../api";
import { cx } from "../lib/cx";
import { GlassButton } from "./GlassButton";
import { Icon } from "./Icon";
import { Modal } from "./ui";

/* ============================================================
   下载任务详情弹窗
   任务信息来自 download_task；元数据优先 mod_meta 缓存，缺失时后端现场解析 VPK，
   工坊来源再补预览图 / 标签；视觉沿用本项目毛玻璃材质与主题变量
   ============================================================ */

interface Props {
  taskId: string;
  onClose: () => void;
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

const SOURCE_LABEL: Record<string, string> = {
  workshop: "创意工坊",
  direct: "直链下载",
  other: "其他来源",
};

/** 一级标签配色与 Mod 库保持一致 */
const PRIMARY_CHIP: Record<string, string> = {
  地图: "chip-map",
  人物: "chip-character",
  武器: "chip-weapon",
};

/** 秒级时间戳格式化；无效值显示破折号 */
function formatTime(ms: number | null): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleString("zh-CN", { hour12: false });
}

/** 外部链接：桌面端交给系统浏览器；纯浏览器预览时回退到新标签页 */
async function openExternal(url: string) {
  try {
    await openUrl(url);
  } catch {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export function DownloadDetailDialog({ taskId, onClose }: Props) {
  const [detail, setDetail] = useState<DownloadTaskDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    getDownloadTaskDetail(taskId)
      .then((data) => {
        if (active) setDetail(data);
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    // 弹窗关闭后丢弃迟到的响应
    return () => {
      active = false;
    };
  }, [taskId, reloadKey]);

  return (
    <Modal
      title={detail?.modTitle?.trim() || detail?.task.title || "下载详情"}
      subtitle={detail?.task.filename}
      size="lg"
      onClose={onClose}
      footer={
        <GlassButton size="sm" variant="ghost" onClick={onClose}>
          关闭
        </GlassButton>
      }
    >
      {loading && !detail ? (
        <DetailSkeleton />
      ) : error ? (
        <div className="flex flex-col items-center gap-2 py-10 text-center">
          <span className="grid h-10 w-10 place-items-center rounded-[12px] border border-line bg-[var(--card-bg-soft)] text-[var(--danger)]">
            <Icon name="alert" size={18} />
          </span>
          <p className="text-[12.5px] font-medium text-dim">读取详情失败</p>
          <p className="max-w-[46ch] text-[11px] leading-relaxed text-faint">{error}</p>
          <GlassButton size="sm" variant="glass" onClick={() => setReloadKey((key) => key + 1)}>
            重试
          </GlassButton>
        </div>
      ) : detail ? (
        <DetailBody detail={detail} />
      ) : null}
    </Modal>
  );
}

function DetailBody({ detail }: { detail: DownloadTaskDetail }) {
  const task = detail.task;
  const hasPreview = Boolean(detail.previewImage);
  // 远程封面统一走 workshopImageUrl：Steam 图片走后端优选 IP，ZHR 图片走后端带 Referer 转发
  const previewSrc = workshopImageUrl(detail.previewImage);
  const gallery = detail.previews.filter((url) => url && url !== detail.previewImage);
  return (
    <div className="flex flex-col gap-4">
      {/* 预览图 + 元数据 */}
      <div className="grid grid-cols-[minmax(0,300px)_minmax(0,1fr)] gap-4">
        <div className="overflow-hidden rounded-[var(--radius)] border border-line bg-[var(--inset)]">
          {hasPreview ? (
            <img
              src={previewSrc}
              alt={`${task.title} 预览图`}
              className="h-[196px] w-full object-contain"
            />
          ) : (
            <div className="flex h-[196px] flex-col items-center justify-center gap-2 text-center">
              <Icon name="image" size={22} className="text-faint" />
              <span className="text-[11px] text-faint">
                {detail.fileExists ? "未找到可用预览图" : "文件已不在磁盘上"}
              </span>
            </div>
          )}
        </div>

        <section className="flex min-w-0 flex-col">
          <SectionTitle
            title="Mod 信息"
            meta={detail.metaAvailable ? undefined : "未取到元数据"}
          />
          <div className="flex min-h-0 flex-1 flex-col gap-2.5 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] p-3">
            <InfoRow label="标题" value={detail.modTitle || task.title || "无标题"} />
            <div className="grid grid-cols-2 gap-3">
              <InfoRow label="作者" value={detail.author || "—"} />
              <InfoRow label="版本" value={detail.version || "—"} />
            </div>
            {detail.workshopUrl && (
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[10px] font-semibold tracking-[0.08em] text-faint uppercase">链接</span>
                <button
                  type="button"
                  className="flex w-fit items-center gap-1 text-[11.5px] font-medium text-[var(--accent)] transition-colors hover:text-[var(--accent-hi)] hover:underline"
                  onClick={() => void openExternal(detail.workshopUrl ?? "")}
                  title={detail.workshopUrl}
                >
                  <Icon name="external" size={12} />
                  在 Steam 工坊查看
                </button>
              </div>
            )}
            <div className="flex min-h-0 flex-col gap-1">
              <span className="text-[10px] font-semibold tracking-[0.08em] text-faint uppercase">描述</span>
              <p className="max-h-[72px] overflow-y-auto whitespace-pre-wrap break-words text-[12px] leading-relaxed text-dim">
                {detail.description || "—"}
              </p>
            </div>
          </div>
        </section>
      </div>

      {/* 下载信息 */}
      <section>
        <SectionTitle title="下载信息" />
        <div className="rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] p-3">
          <div className="grid grid-cols-3 gap-x-4 gap-y-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[10px] font-semibold tracking-[0.08em] text-faint uppercase">状态</span>
              <span className={cx("badge w-fit", STATUS_BADGE[task.status])}>
                {STATUS_LABEL[task.status] ?? task.status}
              </span>
            </div>
            <InfoRow label="来源" value={SOURCE_LABEL[task.source] ?? task.source} />
            <InfoRow label="来源 ID" value={task.sourceId || "—"} mono />
            <InfoRow
              label="任务大小"
              value={task.totalBytes > 0 ? formatSize(task.totalBytes) : "未知"}
              mono
            />
            <InfoRow label="已下载" value={formatSize(task.downloadedBytes)} mono />
            <InfoRow label="进度" value={`${task.progress}%`} mono />
            <InfoRow label="创建时间" value={task.createdAt || "—"} mono />
            <InfoRow
              label="磁盘文件大小"
              value={detail.diskSizeBytes != null ? formatSize(detail.diskSizeBytes) : "文件不存在"}
              mono
            />
            <InfoRow label="磁盘修改时间" value={formatTime(detail.diskLastModified)} mono />
          </div>

          {task.error && (
            <div className="note note-danger mt-3">
              <strong className="mb-1 block text-[11.5px]">下载失败</strong>
              {task.error}
            </div>
          )}

          <div className="mt-3 flex flex-col gap-0.5 border-t border-line pt-2.5">
            <span className="text-[10px] font-semibold tracking-[0.08em] text-faint uppercase">文件路径</span>
            <span className="break-all font-mono text-[11px] leading-relaxed text-dim select-text">
              {task.filePath || "—"}
            </span>
          </div>
        </div>
      </section>

      {/* VPK 信息：只有解析到元数据时展示 */}
      {detail.metaAvailable && (
        <section>
          <SectionTitle title="VPK 信息" />
          <div className="rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] p-3">
            <div className="grid grid-cols-3 gap-x-4 gap-y-3">
              <InfoRow
                label="内部文件数"
                value={detail.fileCount < 0 ? "解析失败" : `${detail.fileCount} 个`}
                mono
              />
              <InfoRow
                label="VPK 版本"
                value={detail.vpkVersion > 0 ? `v${detail.vpkVersion}` : "解析失败"}
                mono
              />
              <InfoRow label="文件名" value={task.filename} mono />
            </div>
            {detail.parseError && (
              <p className="mt-2.5 text-[11px] leading-relaxed text-[var(--danger)]">
                解析失败：{detail.parseError}
              </p>
            )}
          </div>
        </section>
      )}

      {/* 标签：本地标签与工坊标签分开展示，避免混淆来源 */}
      <section>
        <SectionTitle title="标签" />
        <div className="flex flex-wrap items-center gap-1.5 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] p-3">
          {detail.primaryTag && (
            <span className={cx("chip", PRIMARY_CHIP[detail.primaryTag] ?? "chip-other")}>
              {detail.primaryTag}
            </span>
          )}
          {detail.secondaryTags.map((tag) => (
            <span key={tag} className="chip chip-tag">
              {tag}
            </span>
          ))}
          {detail.workshopTags.map((tag) => (
            <span key={`ws-${tag}`} className="chip" title="来自创意工坊标签">
              {tag}
            </span>
          ))}
          {!detail.primaryTag && detail.secondaryTags.length === 0 && detail.workshopTags.length === 0 && (
            <span className="text-[11.5px] text-faint">未设置标签</span>
          )}
        </div>
      </section>

      {/* 工坊图集 */}
      {gallery.length > 0 && (
        <section>
          <SectionTitle title="工坊图集" meta={`${gallery.length} 张`} />
          <div className="grid grid-cols-4 gap-2">
            {gallery.slice(0, 8).map((url) => (
              <button
                key={url}
                type="button"
                className="overflow-hidden rounded-[var(--radius-sm)] border border-line bg-[var(--inset)] transition-colors hover:border-[color-mix(in_srgb,var(--accent)_45%,transparent)]"
                title="在浏览器中查看原图"
                onClick={() => void openExternal(url)}
              >
                <img src={workshopImageUrl(url)} alt="工坊预览图" className="h-[86px] w-full object-cover" />
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

/* ============================================================
   局部基元：与 Mod 详情弹窗保持同一套视觉
   ============================================================ */

function SectionTitle({ title, meta }: { title: string; meta?: string }) {
  return (
    <div className="mb-1.5 flex items-baseline gap-2">
      <span className="h-3 w-[3px] shrink-0 self-center rounded-full bg-[var(--accent)]" />
      <h4 className="text-[12px] font-semibold tracking-[0.02em] text-ink">{title}</h4>
      {meta && <span className="text-[10.5px] text-faint">{meta}</span>}
    </div>
  );
}

function InfoRow({ label, value, mono = false }: { label: string; value: ReactNode; mono?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-[10px] font-semibold tracking-[0.08em] text-faint uppercase">{label}</span>
      <span
        className={cx("truncate text-[12.5px] text-ink", mono && "font-mono text-[11.5px] text-dim")}
        title={typeof value === "string" ? value : undefined}
      >
        {value}
      </span>
    </div>
  );
}

/** 加载骨架：保持与正文相同的分块节奏，避免弹窗高度跳变 */
function DetailSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="正在读取下载详情">
      <div className="grid grid-cols-[minmax(0,300px)_minmax(0,1fr)] gap-4">
        <span className="skeleton h-[196px] rounded-[var(--radius)]" />
        <div className="flex flex-col gap-2.5 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] p-3">
          <span className="skeleton h-2 w-16" />
          <span className="skeleton h-3 w-3/4" />
          <span className="skeleton h-2 w-20" />
          <span className="skeleton h-3 w-1/2" />
          <span className="skeleton mt-2 h-2 w-16" />
          <span className="skeleton h-3 w-full" />
          <span className="skeleton h-3 w-2/3" />
        </div>
      </div>
      <span className="skeleton h-[132px] rounded-[var(--radius)]" />
      <span className="skeleton h-[88px] rounded-[var(--radius)]" />
    </div>
  );
}
