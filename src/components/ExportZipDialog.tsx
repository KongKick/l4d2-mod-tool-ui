import { useEffect, useState } from "react";
import {
  EXPORT_ZIP_STREAM_URL,
  formatSize,
  type ModExportProgress,
} from "../api";
import { Icon } from "./Icon";
import { GlassButton } from "./GlassButton";
import { CheckBox, Modal } from "./ui";

interface Props {
  count: number;
  /** 导出执行中：锁定选项、隐藏关闭入口，只保留进度展示 */
  busy: boolean;
  /** 导出进度；null 表示尚未收到第一条事件 */
  progress: ModExportProgress | null;
  onClose: () => void;
  onConfirm: (includeExtra: boolean, renameToTitle: boolean) => void;
}

/**
 * 导出 ZIP 弹窗。
 *
 * <p>两个阶段共用一个弹窗：
 * 1. 选项阶段：选择是否附带缩略图/.meta、是否按标题重命名；
 * 2. 执行阶段：显示进度条与当前文件，期间不允许关闭（关闭会丢失进度反馈）。
 *
 * <p>进度通过 SSE 推送，由本组件自行订阅：弹窗只在导出相关时挂载，
 * 订阅生命周期与导出操作天然对齐，无需在 ModList 里再维护一份连接。
 */
export function ExportZipDialog({ count, busy, progress, onClose, onConfirm }: Props) {
  const [includeExtra, setIncludeExtra] = useState(true);
  const [renameToTitle, setRenameToTitle] = useState(false);

  const percent = progress?.percent ?? 0;
  // 还没拿到总数时用不确定态动画，避免进度条卡在 0%
  const indeterminate = !progress || (progress.totalBytes === 0 && percent === 0);
  const failed = progress?.stage === "failed";

  const progressText = (() => {
    if (!progress) return "准备中…";
    if (progress.stage === "failed") return "失败";
    if (progress.stage === "done") return formatSize(progress.totalBytes);
    if (progress.total > 0) return `${progress.current} / ${progress.total}`;
    return "准备中…";
  })();

  return (
    <Modal
      title="导出 ZIP"
      subtitle={busy ? `正在打包选中的 ${count} 个 Mod` : `将把选中的 ${count} 个 Mod 打包为 ZIP`}
      size="sm"
      onClose={onClose}
      // 导出期间点击遮罩不关闭，避免误操作打断
      dismissable={!busy}
      showClose={!busy}
      footer={
        busy ? (
          <GlassButton size="sm" variant="ghost" disabled>
            {failed ? "导出失败" : "导出中…"}
          </GlassButton>
        ) : (
          <>
            <GlassButton size="sm" variant="ghost" onClick={onClose}>
              取消
            </GlassButton>
            <GlassButton
              size="sm"
              variant="primary"
              onClick={() => onConfirm(includeExtra, renameToTitle)}
            >
              选择保存位置
            </GlassButton>
          </>
        )
      }
    >
      {busy ? (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-3">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] border border-[color-mix(in_srgb,var(--accent)_30%,transparent)] bg-[var(--accent-soft)] text-[var(--accent)]">
              <Icon name="download" size={14} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="mb-1.5 flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate text-[12px] font-medium text-ink">
                  {progress?.message ?? "正在准备导出…"}
                </span>
                <span className="shrink-0 font-mono text-[11px] text-faint">{progressText}</span>
              </div>

              {/* 进度条：按实际条目推进，无总数时走不确定态动画 */}
              <div
                className="relative h-1.5 overflow-hidden rounded-full bg-[var(--inset)]"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={indeterminate ? undefined : percent}
                aria-label="导出进度"
              >
                <div
                  className={
                    failed
                      ? "absolute inset-y-0 left-0 rounded-full bg-[var(--danger)] transition-[width] duration-300 ease-out"
                      : "absolute inset-y-0 left-0 rounded-full bg-[var(--accent)] transition-[width] duration-300 ease-out"
                  }
                  style={indeterminate && !failed ? undefined : { width: `${Math.max(3, percent)}%` }}
                />
              </div>
            </div>
          </div>

          {progress?.currentFile && progress.stage === "packing" && (
            <p className="truncate font-mono text-[11px] text-faint" title={progress.currentFile}>
              {progress.currentFile}
            </p>
          )}

          {failed && progress?.error && (
            <p className="rounded-[10px] border border-[color-mix(in_srgb,var(--danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] px-3 py-2 text-[11px] leading-relaxed text-[var(--danger)]">
              {progress.error}
            </p>
          )}

          <p className="text-[11px] leading-relaxed text-faint">
            导出过程中窗口保持打开；大 Mod 需要较长时间，完成前请勿关闭应用。
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <label className="flex cursor-pointer items-start gap-2.5 rounded-[10px] border border-line bg-[var(--card-bg-soft)] px-3 py-2.5">
            <CheckBox
              checked={includeExtra}
              onChange={(event) => setIncludeExtra(event.currentTarget.checked)}
            />
            <span className="flex flex-col gap-0.5">
              <span className="text-[12px] font-medium text-ink">附带缩略图与 .meta 文件</span>
              <span className="text-[11px] leading-relaxed text-faint">
                预览图只取同名图片中的第一张，.meta 保存工坊信息。
              </span>
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-2.5 rounded-[10px] border border-line bg-[var(--card-bg-soft)] px-3 py-2.5">
            <CheckBox
              checked={renameToTitle}
              onChange={(event) => setRenameToTitle(event.currentTarget.checked)}
            />
            <span className="flex flex-col gap-0.5">
              <span className="text-[12px] font-medium text-ink">自动重命名为 Mod 名称</span>
              <span className="text-[11px] leading-relaxed text-faint">
                取 addoninfo 中的标题，取不到时回退原文件名，重名自动追加序号。
              </span>
            </span>
          </label>
        </div>
      )}
    </Modal>
  );
}

/**
 * 订阅导出进度事件。
 *
 * <p>只应在导出弹窗打开时渲染；组件卸载即关闭连接，避免长期占用一条 SSE。
 *
 * @param active 是否订阅；false 时不建立连接
 * @returns 最近一条进度，未开始时为 null
 */
export function useExportProgress(active: boolean): ModExportProgress | null {
  const [progress, setProgress] = useState<ModExportProgress | null>(null);

  useEffect(() => {
    if (!active) {
      setProgress(null);
      return;
    }
    const source = new EventSource(EXPORT_ZIP_STREAM_URL);
    source.addEventListener("progress", (event) => {
      try {
        setProgress(JSON.parse((event as MessageEvent).data) as ModExportProgress);
      } catch {
        /* 忽略无法解析的事件 */
      }
    });
    return () => source.close();
  }, [active]);

  return progress;
}
