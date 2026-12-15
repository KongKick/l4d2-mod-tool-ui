/**
 * 更新弹窗：检查结果、应用内下载进度与安装入口。
 *
 * <p>三态共用同一个弹窗：
 * 1. 发现新版本：展示版本号、更新说明、下载源测速与「下载更新」按钮；
 * 2. 下载中：进度条 + 速度 + 取消；
 * 3. 下载完成：展示「立即安装并重启」。
 *
 * <p>安装包由后端下载到数据目录，前端拿到绝对路径后交给 Tauri 的 run_installer 命令，
 * 由原生侧拉起安装程序并退出应用，全程不打开浏览器。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  UPDATE_STREAM_URL,
  cancelUpdateDownload,
  formatSize,
  getUpdateMirrors,
  getUpdateProgress,
  probeUpdateMirrors,
  startUpdateDownload,
  type UpdateMirror,
  type UpdateProgress,
} from "../api";
import { Icon } from "./Icon";
import { GlassButton } from "./GlassButton";
import { Modal } from "./ui";
import { UpdateMirrorSelect } from "./UpdateMirrorSelect";
import { cx } from "../lib/cx";
import { runInstaller } from "../lib/runInstaller";
import { openExternal } from "../lib/openExternal";
import type { UpdateCheckResult } from "../lib/updateCheck";

/** 有新版本时的结果类型（由 UpdateCheckResult 收窄） */
type NewerResult = Extract<UpdateCheckResult, { status: "newer" }>;

/** 选延迟最低且测速成功的源；全部超时则回退当前主源 */
function fastestMirrorUrl(mirrors: UpdateMirror[]): string {
  const available = mirrors
    .filter((mirror) => mirror.latencyMs > 0)
    .sort((left, right) => left.latencyMs - right.latencyMs);
  return available[0]?.url ?? "";
}

interface Props {
  /** 发现的新版本信息；null 表示不展示弹窗 */
  update: NewerResult | null;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

/** 订阅后端推送的下载进度，并在弹窗打开时补拉一次当前进度 */
function useUpdateProgress(active: boolean): UpdateProgress | null {
  const [progress, setProgress] = useState<UpdateProgress | null>(null);

  useEffect(() => {
    if (!active) {
      setProgress(null);
      return;
    }
    let disposed = false;
    getUpdateProgress()
      .then((value) => {
        if (!disposed) setProgress(value);
      })
      .catch(() => {
        /* 后端未就绪时静默，SSE 连上后会补齐 */
      });

    const source = new EventSource(UPDATE_STREAM_URL);
    source.addEventListener("progress", (event) => {
      try {
        setProgress(JSON.parse((event as MessageEvent).data) as UpdateProgress);
      } catch {
        /* 忽略无法解析的事件 */
      }
    });
    return () => {
      disposed = true;
      source.close();
    };
  }, [active]);

  return progress;
}

export function UpdateDialog({ update, onClose, onNotify }: Props) {
  const progress = useUpdateProgress(update !== null);
  const [starting, setStarting] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [showNotes, setShowNotes] = useState(true);
  const [mirrors, setMirrors] = useState<UpdateMirror[]>([]);
  const [mirror, setMirror] = useState("");
  const [probingMirrors, setProbingMirrors] = useState(false);
  const mirrorTouchedRef = useRef(false);
  const mirrorProbeSeqRef = useRef(0);

  const runMirrorProbe = useCallback(async (autoSelect: boolean) => {
    const seq = ++mirrorProbeSeqRef.current;
    setProbingMirrors(true);
    try {
      const probed = await probeUpdateMirrors();
      if (seq !== mirrorProbeSeqRef.current) return;
      setMirrors(probed);
      if (autoSelect && !mirrorTouchedRef.current) {
        setMirror(fastestMirrorUrl(probed));
      }
    } catch (e) {
      if (seq !== mirrorProbeSeqRef.current) return;
      onNotify("测速下载源失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      if (seq === mirrorProbeSeqRef.current) {
        setProbingMirrors(false);
      }
    }
  }, [onNotify]);

  // 打开弹窗时先拿固定列表占位，再后台测速；只依赖版本号，避免父组件重渲染时反复测速
  useEffect(() => {
    if (!update) {
      setMirrors([]);
      setMirror("");
      mirrorTouchedRef.current = false;
      return;
    }
    let disposed = false;
    setMirrors([]);
    setMirror("");
    setProbingMirrors(false);
    mirrorTouchedRef.current = false;
    getUpdateMirrors()
      .then((list) => {
        if (disposed) return;
        setMirrors(list);
        setMirror(list[0]?.url ?? "");
        void runMirrorProbe(true);
      })
      .catch(() => {
        if (disposed) return;
        setMirrors([{ label: "自动选择", url: "", direct: true, latencyMs: 0 }]);
        setMirror("");
      });
    return () => {
      disposed = true;
      mirrorProbeSeqRef.current += 1;
    };
  }, [update?.latest, update?.assetUrl, runMirrorProbe]);

  const handleMirrorChange = useCallback((url: string) => {
    mirrorTouchedRef.current = true;
    setMirror(url);
  }, []);

  const handleRefreshMirrors = useCallback(() => {
    mirrorTouchedRef.current = false;
    void runMirrorProbe(true);
  }, [runMirrorProbe]);

  const stage = progress?.stage ?? "idle";
  const downloading = stage === "downloading";
  const done = stage === "done";
  const failed = stage === "failed";
  const percent = Math.min(100, Math.max(0, progress?.percent ?? 0));

  /** 开始应用内下载；没有安装包直链时退回浏览器下载 */
  const handleDownload = useCallback(async () => {
    if (!update || starting) return;
    if (!update.assetUrl) {
      onNotify("该版本没有可直接下载的安装包，已为你打开 Release 页面");
      void openExternal(update.url);
      return;
    }
    setStarting(true);
    try {
      const initial = await startUpdateDownload(mirror);
      if (initial.stage === "failed") {
        onNotify(initial.error ?? "开始下载失败");
      }
    } catch (e) {
      onNotify("开始下载失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setStarting(false);
    }
  }, [mirror, onNotify, starting, update]);

  /** 取消下载 */
  const handleCancel = useCallback(async () => {
    try {
      await cancelUpdateDownload();
      onNotify("已取消下载更新");
    } catch (e) {
      onNotify("取消失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }, [onNotify]);

  /** 运行安装包：原生侧拉起安装程序并退出应用 */
  const handleInstall = useCallback(async () => {
    const path = progress?.filePath;
    if (!path) {
      onNotify("安装包尚未下载完成");
      return;
    }
    setInstalling(true);
    try {
      await runInstaller(path);
    } catch (e) {
      setInstalling(false);
      onNotify("启动安装程序失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }, [onNotify, progress?.filePath]);

  if (!update) return null;

  return (
    <Modal
      title={done ? "安装更新" : `发现新版本 ${update.latest}`}
      subtitle={`当前版本 ${update.current} → ${update.latest}`}
      size="md"
      onClose={onClose}
      // 下载与安装期间不允许误关，避免进度反馈丢失
      dismissable={!downloading && !installing}
      showClose={!downloading && !installing}
      footer={
        done ? (
          <>
            <GlassButton size="sm" variant="ghost" onClick={onClose} disabled={installing}>
              稍后
            </GlassButton>
            <GlassButton size="sm" variant="primary" onClick={handleInstall} disabled={installing}>
              <Icon name="refresh" size={13} className={installing ? "animate-spin" : undefined} />
              {installing ? "正在启动安装…" : "立即安装并重启"}
            </GlassButton>
          </>
        ) : downloading ? (
          <GlassButton size="sm" variant="ghost" onClick={handleCancel}>
            取消下载
          </GlassButton>
        ) : (
          <>
            <GlassButton size="sm" variant="ghost" onClick={onClose}>
              稍后再说
            </GlassButton>
            <GlassButton
              size="sm"
              variant="primary"
              onClick={handleDownload}
              disabled={starting}
            >
              <Icon
                name="download"
                size={13}
                className={starting ? "animate-pulse" : undefined}
              />
              {starting ? "正在开始…" : update.assetUrl ? "下载更新" : "前往下载页"}
            </GlassButton>
          </>
        )
      }
    >
      <div className="flex flex-col gap-3.5">
        {/* 版本信息 */}
        <div className="flex items-center gap-3 rounded-[10px] border border-line bg-[var(--card-bg-soft)] px-3 py-2.5">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] border border-[color-mix(in_srgb,var(--accent)_30%,transparent)] bg-[var(--accent-soft)] text-[var(--accent)]">
            <Icon name="sparkle" size={16} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[12.5px] font-semibold text-ink">
              {update.latest}
              {update.assetSize ? (
                <span className="ml-2 font-mono text-[11px] font-normal text-faint">
                  {formatSize(update.assetSize)}
                </span>
              ) : null}
            </p>
            <p className="mt-0.5 truncate text-[11px] text-faint">
              {update.assetName ?? "该版本未上传安装包，需要前往 Release 页面下载"}
            </p>
          </div>
        </div>

        {/* 下载进度 */}
        {(downloading || done || failed) && (
          <div className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate text-[12px] font-medium text-ink">
                {progress?.message ?? "正在下载…"}
              </span>
              <span className="shrink-0 font-mono text-[11px] text-faint">
                {failed
                  ? "失败"
                  : done
                    ? formatSize(progress?.totalBytes ?? 0)
                    : `${percent}%`}
              </span>
            </div>
            <div className="relative h-1.5 overflow-hidden rounded-full bg-[var(--inset)]">
              <div
                className={cx(
                  "absolute inset-y-0 left-0 rounded-full transition-[width] duration-300 ease-out",
                  failed ? "bg-[var(--danger)]" : "bg-[var(--accent)]",
                )}
                style={{ width: `${failed ? 100 : Math.max(3, percent)}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] text-faint">
              <span className="truncate font-mono" title={progress?.fileName ?? ""}>
                {progress?.fileName ?? ""}
              </span>
              {downloading && progress ? (
                <span className="shrink-0 font-mono">
                  {formatSize(progress.downloadedBytes)} /{" "}
                  {progress.totalBytes > 0 ? formatSize(progress.totalBytes) : "未知"} ·{" "}
                  {formatSize(progress.speedBytesPerSec)}/s
                </span>
              ) : null}
            </div>
            {failed && progress?.error && (
              <p className="rounded-[10px] border border-[color-mix(in_srgb,var(--danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] px-3 py-2 text-[11px] leading-relaxed text-[var(--danger)]">
                {progress.error}
              </p>
            )}
            {done && (
              <p className="text-[11px] leading-relaxed text-faint">
                点击「立即安装并重启」后应用会退出，由安装程序完成覆盖安装，安装结束后可重新打开。
              </p>
            )}
          </div>
        )}

        {/* 更新说明 */}
        {update.notes && !downloading && !done && (
          <div className="flex flex-col gap-1.5">
            <button
              className="flex items-center gap-1.5 self-start text-[11px] font-semibold tracking-[0.06em] text-dim uppercase transition-colors hover:text-ink"
              onClick={() => setShowNotes((prev) => !prev)}
              aria-expanded={showNotes}
            >
              <Icon
                name="chevron"
                size={11}
                className={cx("transition-transform", showNotes && "rotate-90")}
              />
              更新说明
            </button>
            {showNotes && (
              <div className="max-h-[180px] overflow-y-auto rounded-[10px] border border-line bg-[var(--card-bg-soft)] px-3 py-2.5">
                <p className="text-[11.5px] leading-relaxed whitespace-pre-wrap text-dim">
                  {update.notes}
                </p>
              </div>
            )}
          </div>
        )}

        {update.assetUrl && !downloading && !done && (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[11px] font-semibold tracking-[0.06em] text-dim uppercase">
                下载源选择
              </span>
              <button
                type="button"
                onClick={handleRefreshMirrors}
                disabled={probingMirrors || starting}
                className="flex items-center gap-1 rounded-[7px] px-1.5 py-0.5 text-[10.5px] text-faint transition-colors hover:text-ink disabled:opacity-50"
              >
                <Icon
                  name="refresh"
                  size={10}
                  className={probingMirrors ? "animate-spin" : undefined}
                />
                {probingMirrors ? "测速中…" : "重新测速"}
              </button>
            </div>
            <UpdateMirrorSelect
              value={mirror}
              mirrors={mirrors}
              probing={probingMirrors}
              disabled={starting}
              onChange={handleMirrorChange}
            />
            <p className="text-[10.5px] leading-relaxed text-faint">
              默认选择延迟最低的源；镜像用于加速安装包下载，更新检查直连失败时也会尝试镜像。
            </p>
          </div>
        )}

        {!downloading && !done && (
          <p className="text-[11px] leading-relaxed text-faint">
            安装包由软件自行下载到本地数据目录，不会打开浏览器；下载完成后可直接安装。
          </p>
        )}
      </div>
    </Modal>
  );
}
