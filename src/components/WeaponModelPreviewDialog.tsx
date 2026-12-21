import { useEffect, useState } from "react";
import {
  fetchVpkModelMesh,
  formatSize,
  getVpkContent,
  getVpkModelMeshUrl,
  getVpkModelPreview,
  getVpkModelTexture,
  type VpkContent,
  type VpkModelPreview,
} from "../api";
import { cx } from "../lib/cx";
import { GlassButton } from "./GlassButton";
import { Icon } from "./Icon";
import { EmptyState, Modal } from "./ui";
import { VpkModelViewer } from "./VpkModelViewer";

/* ============================================================
   Mod 模型预览弹窗
   所属层：前端组件层。
   数据流：Mod 文件名 → /api/v1/mods/vpk/entries 取文件清单 → 筛选 models/ 下 .mdl →
           /api/v1/mods/vpk/model 解析元信息 → VpkModelViewer 复用现有 3D 预览能力。
   边界：只读静态展示（LOD0 绑定姿势）；不包含动画播放、手臂拼接与模型替换。
   ============================================================ */

interface Props {
  fileName: string;
  title?: string;
  onClose: () => void;
  /** 没有模型时引导用户去独立的 VPK 浏览页查看贴图等资源 */
  onOpenVpk?: () => void;
}

type ModelKind = "firstPerson" | "world" | "other";

interface ModelCandidate {
  path: string;
  sizeBytes: number;
  kind: ModelKind;
}

type ContentState =
  | { status: "loading" }
  | { status: "error"; error: string }
  | {
      status: "ready";
      content: VpkContent;
      models: ModelCandidate[];
      skippedExternal: number;
    };

type PreviewState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error"; error: string }
  | { status: "ready"; preview: VpkModelPreview };

/** 武器模型分类文案与徽章配色；KIND_RANK 决定列表排序优先级 */
const KIND_RANK: Record<ModelKind, number> = { firstPerson: 0, world: 1, other: 2 };
const KIND_META: Record<ModelKind, { label: string; shortLabel: string; chipClass: string }> = {
  firstPerson: { label: "第一人称枪模", shortLabel: "第一人称", chipClass: "chip-weapon" },
  world: { label: "世界/掉落模型", shortLabel: "世界模型", chipClass: "chip-accent" },
  other: { label: "其他模型", shortLabel: "其他模型", chipClass: "chip-other" },
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function normalizeVpkPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
}

function baseName(path: string): string {
  return path.replace(/\\/g, "/").split("/").pop() ?? path;
}

function directoryOf(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  const index = normalized.lastIndexOf("/");
  return index < 0 ? "" : normalized.slice(0, index);
}

/** 按 L4D2/起源引擎常见路径归类模型：v_models 第一人称，w_models 世界模型，其余兜底 */
function classifyModel(path: string): ModelKind {
  const normalized = normalizeVpkPath(path);
  if (/^models\/(?:weapons\/)?v_models\//.test(normalized)) return "firstPerson";
  if (/^models\/(?:weapons\/)?w_models\//.test(normalized)) return "world";
  return "other";
}

/**
 * 从 VPK 条目中筛选可预览的 .mdl 模型。
 *
 * <p>只认 models/ 目录下的 .mdl（vvd/vtx 是配套数据，由后端按同名三件套自动查找）；
 * 外部卷条目当前无法读取模型数据，单独计数用于提示。
 */
function collectModelCandidates(content: VpkContent): {
  models: ModelCandidate[];
  skippedExternal: number;
} {
  const seen = new Set<string>();
  const models: ModelCandidate[] = [];
  let skippedExternal = 0;
  for (const entry of content.entries) {
    const normalized = normalizeVpkPath(entry.path);
    if (!normalized.startsWith("models/") || !normalized.endsWith(".mdl")) continue;
    if (entry.external) {
      skippedExternal += 1;
      continue;
    }
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    models.push({
      path: entry.path,
      sizeBytes: entry.sizeBytes,
      kind: classifyModel(entry.path),
    });
  }
  models.sort(
    (left, right) =>
      KIND_RANK[left.kind] - KIND_RANK[right.kind] ||
      left.path.localeCompare(right.path, "en", { sensitivity: "base" }),
  );
  return { models, skippedExternal };
}

export function WeaponModelPreviewDialog({ fileName, title, onClose, onOpenVpk }: Props) {
  const [contentState, setContentState] = useState<ContentState>({ status: "loading" });
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [previewState, setPreviewState] = useState<PreviewState>({ status: "idle" });
  const [reloadKey, setReloadKey] = useState(0);
  const [previewReloadKey, setPreviewReloadKey] = useState(0);
  const [maximized, setMaximized] = useState(false);

  // 1) 读取 Mod 的 VPK 文件清单并筛选模型；重试或关闭后丢弃过期响应
  useEffect(() => {
    let active = true;
    setContentState({ status: "loading" });
    setSelectedPath(null);
    setPreviewState({ status: "idle" });
    getVpkContent(fileName)
      .then((content) => {
        if (!active) return;
        const { models, skippedExternal } = collectModelCandidates(content);
        setContentState({ status: "ready", content, models, skippedExternal });
        setSelectedPath(models[0]?.path ?? null);
      })
      .catch((error) => {
        if (!active) return;
        setContentState({ status: "error", error: errorText(error) });
      });
    return () => {
      active = false;
    };
  }, [fileName, reloadKey]);

  // 2) 按当前选中的模型路径解析元信息；切换模型时旧请求结果不得覆盖新选择
  useEffect(() => {
    if (contentState.status !== "ready" || !selectedPath) {
      setPreviewState({ status: "idle" });
      return;
    }
    let active = true;
    setPreviewState({ status: "loading" });
    getVpkModelPreview(fileName, selectedPath)
      .then((preview) => {
        if (!active) return;
        setPreviewState({ status: "ready", preview });
      })
      .catch((error) => {
        if (!active) return;
        setPreviewState({ status: "error", error: errorText(error) });
      });
    return () => {
      active = false;
    };
  }, [fileName, selectedPath, contentState.status, previewReloadKey]);

  const models = contentState.status === "ready" ? contentState.models : [];
  const selectedModel = models.find((model) => model.path === selectedPath) ?? null;

  let statusText = "正在读取 Mod 内容…";
  let statusClass = "text-faint";
  let statusBusy = true;
  if (contentState.status === "error") {
    statusText = "读取 Mod 内容失败";
    statusClass = "text-[var(--danger)]";
    statusBusy = false;
  } else if (contentState.status === "ready") {
    if (models.length === 0) {
      statusText = "未发现模型";
      statusClass = "text-faint";
      statusBusy = false;
    } else if (previewState.status === "loading" || previewState.status === "idle") {
      statusText = "正在解析模型…";
      statusClass = "text-[var(--accent)]";
      statusBusy = true;
    } else if (previewState.status === "error") {
      statusText = "模型解析失败";
      statusClass = "text-[var(--danger)]";
      statusBusy = false;
    } else {
      statusText = previewState.preview.decodable ? "预览已加载" : "模型无法解码";
      statusClass = previewState.preview.decodable ? "text-[var(--ok)]" : "text-[var(--warn)]";
      statusBusy = false;
    }
  }

  const displayTitle = title?.trim() || fileName;
  const hasModels = contentState.status === "ready" && models.length > 0;

  function renderContentPanel() {
    if (contentState.status === "loading") {
      return (
        <div className={cx("grid min-h-[320px] place-items-center", maximized && "h-full flex-1")}>
          <div className="flex flex-col items-center gap-2 text-faint">
            <Icon name="refresh" size={20} className="animate-spin text-[var(--accent)]" />
            <span className="text-[11.5px]">正在读取 Mod 内的模型清单…</span>
          </div>
        </div>
      );
    }
    if (contentState.status === "error") {
      return (
        <div className={cx("grid min-h-[320px] place-items-center", maximized && "h-full flex-1")}>
          <EmptyState
            icon="alert"
            title="读取 Mod 内容失败"
            desc={contentState.error}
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
      );
    }
    if (models.length === 0) {
      const externalHint =
        contentState.skippedExternal > 0
          ? ` 另有 ${contentState.skippedExternal} 个模型位于外部卷（xxx_001.vpk），当前暂不支持预览。`
          : "";
      const desc = contentState.content.truncated
        ? `该 Mod 文件过多，文件清单被截断，未找到可预览的模型；可打开 VPK 浏览页确认。${externalHint}`
        : `该 Mod 没有 .mdl 模型文件，可能只替换了贴图 / 材质（.vtf / .vmt），或不是包含模型的 Mod。${externalHint}`;
      return (
        <div className={cx("grid min-h-[320px] place-items-center", maximized && "h-full flex-1")}>
          <EmptyState
            icon="box"
            title="未发现模型文件"
            desc={desc}
            action={
              onOpenVpk ? (
                <GlassButton size="sm" variant="glass" onClick={onOpenVpk}>
                  <Icon name="folder" size={12} />
                  浏览 VPK 内容
                </GlassButton>
              ) : undefined
            }
          />
        </div>
      );
    }
    if (previewState.status === "loading" || previewState.status === "idle") {
      return (
        <div className={cx("animate-pulse", maximized ? "flex h-full min-h-0 flex-col gap-2" : "space-y-2")}>
          <div className="h-4 w-1/2 shrink-0 rounded bg-[var(--card-bg-soft)]" />
          <div className="grid shrink-0 grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-6">
            {Array.from({ length: 6 }).map((_, index) => (
              <div key={index} className="h-11 rounded-[7px] bg-[var(--card-bg-soft)]" />
            ))}
          </div>
          {/* 最大化时占位块同步改为 flex-1，避免加载中矮一截、加载完突然长高 */}
          <div
            className={cx(
              "rounded-[8px] bg-[var(--card-bg-soft)]",
              maximized ? "min-h-[420px] flex-1" : "h-[420px]",
            )}
          />
        </div>
      );
    }
    if (previewState.status === "error") {
      return (
        <div className={cx("grid min-h-[300px] place-items-center", maximized && "h-full flex-1")}>
          <EmptyState
            icon="alert"
            title="模型解析失败"
            desc={previewState.error}
            action={
              <GlassButton
                size="sm"
                variant="glass"
                onClick={() => setPreviewReloadKey((value) => value + 1)}
              >
                <Icon name="refresh" size={12} />
                重试
              </GlassButton>
            }
          />
        </div>
      );
    }
    return (
      <VpkModelViewer
        key={`${fileName}:${selectedPath}:${previewReloadKey}:${previewState.preview.path}`}
        preview={previewState.preview}
        fill={maximized}
        loadMesh={() =>
          fetchVpkModelMesh(
            getVpkModelMeshUrl(fileName, previewState.preview.path || selectedPath || ""),
          )
        }
        loadTexture={(texturePath) => getVpkModelTexture(fileName, texturePath)}
      />
    );
  }

  return (
    <Modal
      title="Mod 模型预览"
      subtitle={
        <span className="font-mono text-[10.5px] break-all">
          {displayTitle} · {fileName}
        </span>
      }
      size="xl"
      maximizable
      maximized={maximized}
      onMaximizedChange={setMaximized}
      onClose={onClose}
      bodyClassName={cx(maximized && "flex min-h-0 flex-col")}
      extra={
        <div className="flex items-center gap-2">
          <span
            className={cx("flex items-center gap-1.5 text-[10.5px]", statusClass)}
            aria-live="polite"
          >
            {statusBusy && <Icon name="refresh" size={11} className="animate-spin" />}
            <span className="font-medium">{statusText}</span>
          </span>
          <span className="mx-0.5 h-3.5 w-px bg-[var(--border)]" aria-hidden="true" />
        </div>
      }
    >
      {hasModels ? (
        <div
          className={cx(
            "flex min-h-0 flex-col gap-3 sm:flex-row",
            maximized ? "min-h-0 flex-1" : "h-[min(74vh,680px)]",
          )}
        >
          <aside
            aria-label="模型列表"
            className="flex max-h-[150px] shrink-0 flex-col overflow-hidden rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] sm:max-h-none sm:w-[204px] lg:w-[220px] 2xl:w-[272px]"
          >
            <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
              <Icon name="box" size={12} className="shrink-0 text-faint" />
              <span className="text-[11.5px] font-semibold text-ink">模型</span>
              <span className="ml-auto rounded-[4px] bg-[color-mix(in_srgb,var(--ink)_6%,transparent)] px-1.5 py-0.5 font-mono text-[9px] text-faint">
                {models.length}
              </span>
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-auto p-1.5">
              {models.map((model) => {
                const selected = model.path === selectedPath;
                const kindMeta = KIND_META[model.kind];
                const directory = directoryOf(model.path);
                return (
                  <button
                    key={model.path}
                    type="button"
                    aria-pressed={selected}
                    title={model.path}
                    onClick={() => setSelectedPath(model.path)}
                    className={cx(
                      "w-full rounded-[8px] border px-2 py-1.5 text-left transition-colors focus-visible:outline-none",
                      selected
                        ? "border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-[color-mix(in_srgb,var(--accent)_12%,transparent)] text-ink"
                        : "border-transparent text-dim hover:bg-[color-mix(in_srgb,var(--accent)_7%,transparent)] hover:text-ink focus-visible:border-[color-mix(in_srgb,var(--accent)_45%,transparent)]",
                    )}
                  >
                    <span className="flex items-center gap-1.5">
                      <span
                        className={cx(
                          "chip shrink-0 px-1.5 text-[9px]",
                          kindMeta.chipClass,
                        )}
                      >
                        {kindMeta.shortLabel}
                      </span>
                      <span className="ml-auto shrink-0 font-mono text-[9px] text-faint">
                        {formatSize(model.sizeBytes)}
                      </span>
                    </span>
                    <span className="mt-1 block truncate font-mono text-[11px] font-medium">
                      {baseName(model.path)}
                    </span>
                    {directory && (
                      <span
                        className="mt-0.5 block truncate font-mono text-[9.5px] text-faint"
                        title={directory}
                      >
                        {directory}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </aside>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
            <div className="flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 rounded-[var(--radius-sm)] border border-line bg-[var(--card-bg-soft)] px-3 py-2">
              <Icon name="box" size={12} className="shrink-0 text-faint" />
              <span
                className="min-w-0 max-w-[260px] truncate text-[11.5px] font-medium text-ink"
                title={displayTitle}
              >
                {displayTitle}
              </span>
              {selectedModel && (
                <span
                  className={cx(
                    "chip shrink-0 text-[9.5px]",
                    KIND_META[selectedModel.kind].chipClass,
                  )}
                >
                  {KIND_META[selectedModel.kind].label}
                </span>
              )}
              <span className="badge shrink-0 text-[var(--accent)]" title="静态查看 LOD0 绑定姿势，不支持编辑">
                只读 · 3D
              </span>
              <GlassButton
                size="xs"
                variant="glass"
                square
                className="ml-auto shrink-0"
                onClick={() => setPreviewReloadKey((value) => value + 1)}
                disabled={previewState.status === "loading"}
                title="重新解析当前模型"
                aria-label="重新解析当前模型"
              >
                <Icon name="refresh" size={12} />
              </GlassButton>
              {selectedPath && (
                <span
                  className="w-full truncate font-mono text-[10px] text-faint"
                  title={selectedPath}
                >
                  {selectedPath}
                </span>
              )}
            </div>

            <div className="min-h-0 flex-1 overflow-auto rounded-[var(--radius)] border border-line bg-[var(--inset)] p-3">
              {renderContentPanel()}
            </div>
          </div>
        </div>
      ) : (
        <div
          className={cx(
            "rounded-[var(--radius)] border border-line bg-[var(--inset)]",
            maximized && "flex min-h-0 flex-1 flex-col",
          )}
        >
          {renderContentPanel()}
        </div>
      )}
    </Modal>
  );
}