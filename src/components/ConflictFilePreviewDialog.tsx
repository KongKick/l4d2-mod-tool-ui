import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import {
  VPK_MAX_REPLACE_BYTES,
  exportConflictObj,
  fetchVpkModelMesh,
  getConflictBspPreview,
  getConflictFileInfo,
  getConflictFileUrl,
  getConflictModelMeshUrl,
  getConflictModelPreview,
  getConflictModelTexture,
  getConflictNavPreview,
  getConflictPcfPreview,
  getConflictPhyInfo,
  getConflictVtfPreview,
  replaceConflictFile,
  type ConflictFileInfo,
  type ConflictGroup,
  type VpkBspPreview,
  type VpkModelPreview,
  type VpkNavPreview,
  type VpkPcfPreview,
  type VpkPhyInfo,
  type VpkVtfPreview,
} from "../api";
import { ConflictModSidebar } from "./ConflictModSidebar";
import { VpkModelViewer } from "./VpkModelViewer";
import {
  BspPreviewContent,
  NavPreviewContent,
  PcfPreviewContent,
  PhyPreviewContent,
} from "./VpkContentPanel";
import { ConfirmDialog, EmptyState, Modal } from "./ui";
import { GlassButton } from "./GlassButton";
import { Icon } from "./Icon";
import { cx } from "../lib/cx";
import { conflictPreviewKind, fileKind } from "../lib/vpkFileKind";

/* ============================================================
   冲突文件多格式预览（复用 VPK 浏览页的预览组件）
   - 左侧 Mod 侧栏与文本编辑弹窗共用 ConflictModSidebar
   - 贴图/粒子/地图/导航/模型/物理复用 VPK 浏览页的解码结果与展示组件
   - 模型支持导出 OBJ；任意内嵌条目支持用本地文件替换并立即保存回当前 Mod
   - 只改写当前选中的 Mod VPK，自动生成 .bak 备份
   ============================================================ */

interface Props {
  group: ConflictGroup;
  file: string;
  onClose: () => void;
  onNotify?: (message: string) => void;
}

type PreviewPayload =
  | { kind: "image" }
  | { kind: "audio" }
  | { kind: "binary" }
  | { kind: "external" }
  | { kind: "vtf"; vtf: VpkVtfPreview }
  | { kind: "pcf"; pcf: VpkPcfPreview }
  | { kind: "bsp"; bsp: VpkBspPreview }
  | { kind: "nav"; nav: VpkNavPreview }
  | { kind: "model"; model: VpkModelPreview }
  | { kind: "phy"; phy: VpkPhyInfo };

type LoadState =
  | { status: "loading" }
  | { status: "error"; error: string }
  | { status: "ready"; payload: PreviewPayload };

interface PendingReplace {
  file: File;
  vpkPath: string;
  targetPath: string;
  modTitle: string;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function baseName(path: string): string {
  return path.replace(/\\/g, "/").split("/").pop() ?? path;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function ConflictFilePreviewDialog({ group, file, onClose, onNotify }: Props) {
  const kind = conflictPreviewKind(file);
  const kindInfo = fileKind(file, true);
  const [selectedPath, setSelectedPath] = useState(group.vpkFiles[0]?.path ?? "");
  const [info, setInfo] = useState<ConflictFileInfo | null>(null);
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [reloadKey, setReloadKey] = useState(0);
  const [previewVersion, setPreviewVersion] = useState(0);
  const [maximized, setMaximized] = useState(false);
  const [menuCollapsed, setMenuCollapsed] = useState(false);
  const [pcfExpanded, setPcfExpanded] = useState<Set<number>>(() => new Set());
  const [exporting, setExporting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [pendingReplace, setPendingReplace] = useState<PendingReplace | null>(null);
  const [confirmReplaceOpen, setConfirmReplaceOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const replaceTargetRef = useRef<Omit<PendingReplace, "file"> | null>(null);

  const current = group.vpkFiles.find((vpk) => vpk.path === selectedPath) ?? group.vpkFiles[0];

  useEffect(() => {
    if (!selectedPath || kind === "text") return;
    let cancelled = false;
    setInfo(null);
    setState({ status: "loading" });
    setPcfExpanded(new Set());

    void (async () => {
      try {
        const nextInfo = await getConflictFileInfo(selectedPath, file);
        if (cancelled) return;
        setInfo(nextInfo);
        if (nextInfo.external) {
          setState({ status: "ready", payload: { kind: "external" } });
          return;
        }
        const targetPath = nextInfo.filePath || file;
        let payload: PreviewPayload;
        switch (kind) {
          case "image":
            payload = { kind: "image" };
            break;
          case "audio":
            payload = { kind: "audio" };
            break;
          case "vtf":
            payload = { kind: "vtf", vtf: await getConflictVtfPreview(selectedPath, targetPath) };
            break;
          case "pcf":
            payload = { kind: "pcf", pcf: await getConflictPcfPreview(selectedPath, targetPath) };
            break;
          case "bsp":
            payload = { kind: "bsp", bsp: await getConflictBspPreview(selectedPath, targetPath) };
            break;
          case "nav":
            payload = { kind: "nav", nav: await getConflictNavPreview(selectedPath, targetPath) };
            break;
          case "model":
            payload = { kind: "model", model: await getConflictModelPreview(selectedPath, targetPath) };
            break;
          case "phy":
            payload = { kind: "phy", phy: await getConflictPhyInfo(selectedPath, targetPath) };
            break;
          default:
            payload = { kind: "binary" };
            break;
        }
        if (!cancelled) setState({ status: "ready", payload });
      } catch (reason) {
        if (!cancelled) setState({ status: "error", error: errorText(reason) });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedPath, file, kind, reloadKey]);

  function requestReplace() {
    if (uploading || !info || info.external) return;
    replaceTargetRef.current = {
      vpkPath: selectedPath,
      targetPath: info.filePath || file,
      modTitle: current?.title || current?.name || "当前 Mod",
    };
    setPendingReplace(null);
    const input = fileInputRef.current;
    if (!input) return;
    input.value = "";
    input.click();
  }

  function handleReplaceFileChange(event: ChangeEvent<HTMLInputElement>) {
    const picked = event.target.files?.[0] ?? null;
    event.target.value = "";
    const target = replaceTargetRef.current;
    if (!picked || !target) return;
    replaceTargetRef.current = null;
    if (picked.size > VPK_MAX_REPLACE_BYTES) {
      onNotify?.(`文件超过 ${formatSize(VPK_MAX_REPLACE_BYTES)}，暂不支持替换`);
      return;
    }
    setPendingReplace({ ...target, file: picked });
    setConfirmReplaceOpen(true);
  }

  async function confirmReplace() {
    const pending = pendingReplace;
    if (!pending || uploading) return;
    setUploading(true);
    try {
      const result = await replaceConflictFile(pending.vpkPath, pending.targetPath, pending.file);
      setConfirmReplaceOpen(false);
      setPendingReplace(null);
      setPreviewVersion((value) => value + 1);
      setReloadKey((value) => value + 1);
      onNotify?.(
        result.backupPath
          ? `已替换并保存到 ${result.fileName}，原文件备份在 ${result.backupPath}`
          : `已替换并保存到 ${result.fileName}`,
      );
    } catch (reason) {
      setConfirmReplaceOpen(false);
      setPendingReplace(null);
      onNotify?.(`替换失败：${errorText(reason)}`);
    } finally {
      setUploading(false);
    }
  }

  function requestClose() {
    if (uploading) return;
    onClose();
  }

  async function handleExportObj() {
    if (exporting || uploading || state.status !== "ready" || state.payload.kind !== "model") return;
    if (!("__TAURI_INTERNALS__" in window)) {
      onNotify?.("导出 OBJ 需要在桌面应用中使用");
      return;
    }
    try {
      const target = await save({
        title: "导出 OBJ 模型",
        defaultPath: baseName(file).replace(/\.(mdl|vvd|vtx)$/i, ".obj"),
        filters: [{ name: "Wavefront OBJ 模型", extensions: ["obj"] }],
      });
      if (!target) return;
      setExporting(true);
      const modelPath = state.payload.model.path || info?.filePath || file;
      const written = await exportConflictObj(selectedPath, modelPath, target);
      onNotify?.(`已导出模型（LOD0 · 绑定姿势）→ ${written}`);
    } catch (reason) {
      onNotify?.(`导出 OBJ 失败：${errorText(reason)}`);
    } finally {
      setExporting(false);
    }
  }

  const status = uploading
    ? "正在替换并保存…"
    : state.status === "loading"
      ? "正在读取…"
      : state.status === "error"
        ? "读取失败"
        : info?.external
          ? "外部卷"
          : "预览已加载";
  const statusClass = uploading
    ? "text-[var(--accent)]"
    : state.status === "error"
      ? "text-[var(--danger)]"
      : state.status === "loading"
        ? "text-faint"
        : "text-[var(--ok)]";
  const canReplace = Boolean(info) && !info?.external && !uploading;
  const resolvedPath = info?.filePath || file;
  const canExportObj = state.status === "ready" && state.payload.kind === "model";
  const modelPreview =
    state.status === "ready" && state.payload.kind === "model" ? state.payload.model : null;

  return (
    <>
      <Modal
        title="文件预览"
        subtitle={<span className="font-mono text-[10.5px] break-all">{resolvedPath}</span>}
        size="xl"
        maximizable
        maximized={maximized}
        onMaximizedChange={setMaximized}
        onClose={requestClose}
        dismissable={!uploading}
        bodyClassName={cx(maximized && "flex min-h-0 flex-col")}
        extra={
          <div className="flex items-center gap-2">
            <span className={cx("flex items-center gap-1.5 text-[10.5px]", statusClass)}>
              {(uploading || state.status === "loading") && (
                <Icon name="refresh" size={11} className="animate-spin" />
              )}
              <span className="font-medium">{status}</span>
            </span>
            <span className="mx-0.5 h-3.5 w-px bg-[var(--border)]" aria-hidden="true" />
          </div>
        }
      >
        <div
          className={cx(
            "flex min-h-0 gap-3",
            maximized ? "min-h-0 flex-1" : "h-[min(62vh,560px)]",
          )}
        >
          <ConflictModSidebar
            vpks={group.vpkFiles}
            selectedPath={selectedPath}
            disabled={uploading}
            collapsed={menuCollapsed}
            onCollapsedChange={setMenuCollapsed}
            onSelect={setSelectedPath}
          />

          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-[var(--radius-sm)] border border-line bg-[var(--card-bg-soft)] px-3 py-2">
              <Icon name="box" size={12} className="shrink-0 text-faint" />
              <span
                className="min-w-0 truncate text-[11.5px] font-medium text-ink"
                title={current?.title || current?.name}
              >
                {current?.title || current?.name || "未知 Mod"}
              </span>
              {current?.location === "workshop" && (
                <span className="badge badge-violet shrink-0">工坊</span>
              )}
              <span
                className={cx("chip shrink-0 text-[9.5px]", kindInfo?.className ?? "chip-other")}
              >
                {kindInfo?.label ?? "其他"}
              </span>
              <span
                className="badge shrink-0 text-[var(--accent)]"
                title="预览只读；点击「替换」可用本地文件覆盖当前 Mod 中的该条目并保存"
              >
                只读预览
              </span>
              <span className="ml-auto flex shrink-0 items-center gap-1.5">
                {canExportObj && (
                  <GlassButton
                    size="xs"
                    variant="glass"
                    onClick={() => void handleExportObj()}
                    disabled={exporting || uploading}
                    title="把模型（LOD0 · 绑定姿势）导出为 OBJ 文件"
                  >
                    <Icon name="download" size={12} />
                    {exporting ? "导出中…" : "导出 OBJ"}
                  </GlassButton>
                )}
                <GlassButton
                  size="xs"
                  variant="glass"
                  onClick={requestReplace}
                  disabled={!canReplace || uploading || state.status === "loading"}
                  title={
                    info?.external
                      ? "外部卷条目暂不支持替换"
                      : "用本地文件覆盖当前 Mod 中的该条目，保存时自动备份原 VPK"
                  }
                >
                  <Icon name="import" size={12} />
                  {uploading ? "替换中…" : "替换"}
                </GlassButton>
                <span className="font-mono text-[10px] text-faint">
                  {state.status === "loading" && !info
                    ? "读取中…"
                    : info
                      ? formatSize(info.sizeBytes)
                      : state.status === "error"
                        ? "读取失败"
                        : ""}
                </span>
              </span>
            </div>

            <div className="min-h-0 flex-1 overflow-auto rounded-[var(--radius)] border border-line bg-[var(--inset)] p-3">
              {state.status === "loading" ? (
                <div className="grid min-h-[280px] place-items-center">
                  <div className="flex flex-col items-center gap-2 text-faint">
                    <Icon name="refresh" size={20} className="animate-spin text-[var(--accent)]" />
                    <span className="text-[11.5px]">正在从 VPK 读取文件…</span>
                  </div>
                </div>
              ) : state.status === "error" ? (
                <div className="grid min-h-[280px] place-items-center">
                  <EmptyState
                    icon="alert"
                    title="读取文件失败"
                    desc={state.error}
                    action={
                      <GlassButton
                        size="sm"
                        variant="glass"
                        onClick={() => setReloadKey((value) => value + 1)}
                      >
                        <Icon name="refresh" size={12} />
                        重试
                      </GlassButton>
                    }
                  />
                </div>
              ) : state.payload.kind === "external" ? (
                <div className="grid min-h-[280px] place-items-center">
                  <EmptyState
                    icon="external"
                    title="外部卷条目暂不支持预览"
                    desc="该文件位于 xxx_001.vpk 等外部归档；当前版本只展示条目信息。"
                  />
                </div>
              ) : state.payload.kind === "image" ? (
                <div className="grid min-h-[300px] place-items-center overflow-auto rounded-[8px] border border-line bg-[var(--card-bg-soft)] p-3">
                  <img
                    key={`${selectedPath}:${previewVersion}:${reloadKey}`}
                    src={getConflictFileUrl(selectedPath, resolvedPath, previewVersion)}
                    alt={file}
                    className="max-h-[420px] max-w-full rounded-[6px] object-contain"
                  />
                </div>
              ) : state.payload.kind === "audio" ? (
                <div className="grid min-h-[220px] place-items-center rounded-[8px] border border-line bg-[var(--card-bg-soft)] p-5">
                  <div className="w-full max-w-[460px] space-y-3">
                    <div className="flex items-center gap-2 text-xs text-dim">
                      <Icon name="downloads" size={14} />
                      <span className="truncate font-mono text-[11px] text-text">
                        {baseName(resolvedPath)}
                      </span>
                      <span className="badge ml-auto">AUDIO</span>
                    </div>
                    <audio
                      key={`${selectedPath}:${previewVersion}:${reloadKey}`}
                      controls
                      preload="metadata"
                      className="w-full"
                      src={getConflictFileUrl(selectedPath, resolvedPath, previewVersion)}
                    />
                    <p className="text-[10px] text-faint">
                      浏览器原生播放器预览；若音频超过 32 MB 只返回前段，无法完整播放。
                    </p>
                  </div>
                </div>
              ) : state.payload.kind === "vtf" ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-faint">
                    <span className="badge">VTF</span>
                    <span>
                      {state.payload.vtf.width} × {state.payload.vtf.height}
                    </span>
                    <span>·</span>
                    <span>{state.payload.vtf.formatName}</span>
                    <span>·</span>
                    <span>{state.payload.vtf.mipmapCount} 层 mip</span>
                    {state.payload.vtf.frames > 1 && (
                      <>
                        <span>·</span>
                        <span>{state.payload.vtf.frames} 帧</span>
                      </>
                    )}
                    {(state.payload.vtf.flags & 0x3000) !== 0 && (
                      <span className="badge badge-accent">含透明通道</span>
                    )}
                  </div>
                  {state.payload.vtf.decodable && state.payload.vtf.imageBase64 ? (
                    <div className="grid min-h-[300px] place-items-center overflow-auto rounded-[8px] border border-line bg-[var(--card-bg-soft)] p-3">
                      <img
                        src={`data:image/png;base64,${state.payload.vtf.imageBase64}`}
                        alt={file}
                        className="max-h-[400px] max-w-full rounded-[6px] object-contain"
                      />
                    </div>
                  ) : (
                    <EmptyState
                      icon="image"
                      title="暂无法解码此贴图"
                      desc={state.payload.vtf.reason ?? "未知格式"}
                    />
                  )}
                </div>
              ) : state.payload.kind === "pcf" ? (
                <PcfPreviewContent
                  preview={state.payload.pcf}
                  expandedSystems={pcfExpanded}
                  onToggleSystem={(index) =>
                    setPcfExpanded((previous) => {
                      const next = new Set(previous);
                      if (next.has(index)) next.delete(index);
                      else next.add(index);
                      return next;
                    })
                  }
                />
              ) : state.payload.kind === "bsp" ? (
                <BspPreviewContent preview={state.payload.bsp} />
              ) : state.payload.kind === "nav" ? (
                <NavPreviewContent preview={state.payload.nav} />
              ) : state.payload.kind === "model" && modelPreview ? (
                <VpkModelViewer
                  key={`${selectedPath}:${previewVersion}:${reloadKey}:${modelPreview.path}`}
                  preview={modelPreview}
                  loadMesh={() =>
                    fetchVpkModelMesh(
                      getConflictModelMeshUrl(selectedPath, modelPreview.path || resolvedPath),
                    )
                  }
                  loadTexture={(texturePath) =>
                    getConflictModelTexture(selectedPath, texturePath)
                  }
                />
              ) : state.payload.kind === "phy" ? (
                <PhyPreviewContent preview={state.payload.phy} />
              ) : (
                <div className="grid min-h-[280px] place-items-center">
                  <EmptyState
                    icon="box"
                    title="暂不支持该格式的预览"
                    desc={`文件体积 ${formatSize(info?.sizeBytes ?? 0)}。可点击上方「替换」用本地文件覆盖并保存到当前 Mod。`}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      </Modal>

      <input
        ref={fileInputRef}
        type="file"
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={handleReplaceFileChange}
      />

      {confirmReplaceOpen && pendingReplace && (
        <ConfirmDialog
          title="替换并保存到 VPK？"
          message="将用本地文件覆盖当前 Mod 中的这个条目，并立即重建该 Mod 的 VPK。保存前会自动生成 .bak 备份，不影响冲突组里的其他 Mod。"
          details={[
            `目标 Mod：${pendingReplace.modTitle}（${pendingReplace.vpkPath.split(/[\\/]/).pop() ?? ""}）`,
            `条目：${pendingReplace.targetPath}`,
            `来源：${pendingReplace.file.name}（${formatSize(pendingReplace.file.size)}）`,
          ]}
          confirmText="替换并保存"
          tone="primary"
          icon="import"
          busy={uploading}
          zIndex={50}
          onCancel={() => {
            if (uploading) return;
            setConfirmReplaceOpen(false);
            setPendingReplace(null);
          }}
          onConfirm={() => void confirmReplace()}
        />
      )}
    </>
  );
}