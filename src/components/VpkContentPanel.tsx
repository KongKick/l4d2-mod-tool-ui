import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import {
  beginVpkEdit,
  cancelVpkEdit,
  commitVpkEdit,
  exportVpkNut,
  formatSize,
  getVpkContent,
  getVpkEditFileUrl,
  getVpkEditPcfPreview,
  getVpkEditText,
  getVpkEditVtfPreview,
  getVpkFileUrl,
  getVpkPcfPreview,
  getVpkText,
  getVpkVtfPreview,
  saveVpkEditText,
  uploadVpkBinary,
  VPK_MAX_REPLACE_BYTES,
  type VpkContent,
  type VpkEditSession,
  type VpkPcfComponent,
  type VpkPcfPreview,
  type VpkPcfProperty,
  type VpkPcfSystem,
  type VpkTextFile,
  type VpkVtfPreview,
} from "../api";
import { cx } from "../lib/cx";
import { fileKind } from "../lib/vpkFileKind";
import {
  buildVpkTree,
  collectAllDirPaths,
  collectAncestorDirs,
  filterVpkTree,
  type VpkTreeNode,
} from "../lib/vpkTree";
import type { ScriptEncoding, ScriptFileContent, ScriptNewline } from "../lib/scriptFile";
import { CodeEditorDialog } from "./CodeEditorDialog";
import { CodeEditor } from "./code-editor/CodeEditor";
import { getCodeLanguageForPath } from "./code-editor/languages";
import { GlassButton } from "./GlassButton";
import { Icon, type IconName } from "./Icon";
import { ConfirmDialog, EmptyState, Modal } from "./ui";

/*
 * 文件职责：Mod 库「浏览内容」独立页面：只读目录树 + 按需预览 + 写时复制编辑/导入替换会话。
 * 所属层：前端组件层。
 * 数据流：getVpkContent → buildVpkTree；选中文件 → getVpkText / getVpkFileUrl；
 *         编辑 → 会话 + 复用 CodeEditorDialog；导入替换 → 会话工作区 → 保存时重建 VPK。
 * 边界：浏览不产生临时目录；只有编辑或导入替换才写临时文件，最终由“保存到 VPK”重建。
 */

const IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "gif", "bmp"]);
const AUDIO_EXTENSIONS = new Set(["wav", "mp3", "ogg"]);
/** Valve 贴图格式：需要后端解码成 PNG 再展示 */
const VTF_EXTENSIONS = new Set(["vtf"]);
/** Source 粒子系统文件：二进制 DMX，只做只读结构预览 */
const PCF_EXTENSIONS = new Set(["pcf"]);
const TEXT_EXTENSIONS = new Set([
  "txt",
  "cfg",
  "res",
  "vmt",
  "nut",
  "nuc",
  "json",
  "vdf",
  "lst",
  "ini",
  "xml",
  "lua",
  "js",
  "css",
  "html",
  "md",
  "bat",
  "script",
  "rad",
  "ent",
  "fgd",
  "vcd",
]);
const MAX_EDIT_BYTES = 8 * 1024 * 1024;

/** VPK 编辑器沿用通用编辑弹窗，只把面向批处理脚本的提示换成工作区语义 */
const EDITOR_LABELS = {
  ariaLabel: "VPK 文本编辑器",
  loadingText: "正在读取 VPK 条目…",
  errorTitle: "读取 VPK 条目失败",
  savedText: "已保存到工作区",
  saveFailedText: "保存到工作区失败",
  discardMessage: "当前修改还没有保存到工作区，关闭后这些修改会丢失。",
};

interface VpkContentPanelProps {
  fileName: string;
  /** 页面标题，来自 Mod 列表缓存 */
  title: string;
  /** 返回 Mod 库；由页面层处理滑出和脏数据确认 */
  onBack: () => void;
  /** 会话脏文件或未保存草稿变化时通知页面层，用于返回/侧栏切页确认 */
  onDirtyChange?: (dirty: boolean) => void;
}

function extensionOf(path: string): string {
  const name = path.replace(/\\/g, "/").split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function isTextPath(path: string): boolean {
  return TEXT_EXTENSIONS.has(extensionOf(path));
}

function isImagePath(path: string): boolean {
  return IMAGE_EXTENSIONS.has(extensionOf(path));
}

function isAudioPath(path: string): boolean {
  return AUDIO_EXTENSIONS.has(extensionOf(path));
}

function isVtfPath(path: string): boolean {
  return VTF_EXTENSIONS.has(extensionOf(path));
}

function isPcfPath(path: string): boolean {
  return PCF_EXTENSIONS.has(extensionOf(path));
}

function isVcdPath(path: string): boolean {
  return extensionOf(path) === "vcd";
}

/** VCD 文本场景脚本的快速摘要：版本、actor/channel/event 数量与 fps */
function summarizeVcd(content: string) {
  const version = content.match(/^\/\/\s*Choreo version\s+(\S+)/m)?.[1] ?? null;
  const count = (pattern: RegExp) => (content.match(pattern) ?? []).length;
  return {
    version,
    actors: count(/^[ \t]*actor\s+"/gm),
    channels: count(/^[ \t]*channel\s+"/gm),
    events: count(/^[ \t]*event\s+\w+/gm),
    fps: content.match(/^[ \t]*fps[ \t]+(\d+)/m)?.[1] ?? null,
  };
}

/** .nuc 是 ICE 加密后的 .nut 源码：后端读取时自动解密、写回时自动加密 */
function isNucPath(path: string): boolean {
  return extensionOf(path) === "nuc";
}

function baseName(path: string): string {
  return path.replace(/\\/g, "/").split("/").pop() ?? path;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fileIcon(path: string): IconName {
  if (isImagePath(path) || isVtfPath(path)) return "image";
  if (isTextPath(path)) return "code";
  const extension = extensionOf(path);
  if (["bsp", "nav"].includes(extension)) return "layers";
  if (["mdl", "vvd", "vtx", "phy", "ani"].includes(extension)) return "box";
  if (["wav", "mp3", "ogg"].includes(extension)) return "downloads";
  if (["pcf", "vcd"].includes(extension)) return "sparkle";
  return "hash";
}

/** PCF 粒子系统的组件分组定义与展示顺序 */
const PCF_SECTIONS: {
  key: keyof Pick<
    VpkPcfSystem,
    "renderers" | "initializers" | "operators" | "emitters" | "children" | "constraints" | "forces"
  >;
  label: string;
}[] = [
  { key: "renderers", label: "渲染器" },
  { key: "initializers", label: "初始化器" },
  { key: "operators", label: "操作符" },
  { key: "emitters", label: "发射器" },
  { key: "children", label: "子粒子系统" },
  { key: "constraints", label: "约束" },
  { key: "forces", label: "力场" },
];

function PcfPropertyRows({ properties }: { properties: VpkPcfProperty[] }) {
  return (
    <div className="grid gap-x-4 gap-y-0.5 sm:grid-cols-2">
      {properties.map((property) => (
        <div key={property.name} className="flex min-w-0 gap-1.5 font-mono text-[10px] leading-relaxed">
          <span className="shrink-0 text-faint">{property.name}</span>
          <span className="min-w-0 break-all text-dim">
            {property.value === "" ? <span className="italic text-faint">（空）</span> : property.value}
          </span>
        </div>
      ))}
    </div>
  );
}

function PcfComponentCard({ component }: { component: VpkPcfComponent }) {
  const showAlias = component.name && component.name !== component.functionName;
  return (
    <div className="min-w-0 rounded-[6px] border border-line bg-[color-mix(in_srgb,var(--card-bg-soft)_65%,transparent)] p-2">
      <div className="flex min-w-0 items-baseline gap-1.5">
        <span className="min-w-0 break-all text-[11px] font-medium text-ink">
          {component.functionName}
        </span>
        {showAlias && (
          <span className="min-w-0 truncate font-mono text-[9.5px] text-faint" title={component.name}>
            {component.name}
          </span>
        )}
        {component.type && (
          <span
            className="ml-auto shrink-0 font-mono text-[9px] text-faint"
            title={component.type}
          >
            {component.type.replace(/^DmeParticle/, "")}
          </span>
        )}
      </div>
      {component.properties.length > 0 ? (
        <div className="mt-1 space-y-0.5">
          {component.properties.map((property) => (
            <div
              key={property.name}
              className="flex min-w-0 gap-1.5 font-mono text-[10px] leading-relaxed"
            >
              <span className="shrink-0 text-faint">{property.name}</span>
              <span className="min-w-0 break-all text-dim">
                {property.value === "" ? (
                  <span className="italic text-faint">（空）</span>
                ) : (
                  property.value
                )}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <p className="mt-1 font-mono text-[9.5px] text-faint">无参数</p>
      )}
    </div>
  );
}

/** PCF 只读结构预览：按粒子系统折叠展示，展开后查看组件与参数 */
function PcfPreviewContent({
  preview,
  expandedSystems,
  onToggleSystem,
}: {
  preview: VpkPcfPreview;
  expandedSystems: Set<number>;
  onToggleSystem: (index: number) => void;
}) {
  if (!preview.decodable) {
    return (
      <EmptyState
        icon="sparkle"
        title="暂无法解析此粒子文件"
        desc={preview.reason ?? "未知的二进制格式"}
      />
    );
  }
  if (preview.systems.length === 0) {
    return (
      <EmptyState
        icon="sparkle"
        title="未发现粒子系统定义"
        desc={`文件已识别为 DMX binary ${preview.encodingVersion} / ${preview.formatLabel}，共 ${preview.elementCount} 个元素，但没有 DmeParticleSystemDefinition。`}
      />
    );
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-faint">
        <span className="badge">PCF</span>
        <span className="badge">只读</span>
        <span>DMX binary {preview.encodingVersion}</span>
        <span>·</span>
        <span>{preview.formatLabel}</span>
        <span>·</span>
        <span>{preview.elementCount} 个元素</span>
        <span>·</span>
        <span>{preview.systemCount} 个粒子系统</span>
      </div>
      <div className="space-y-1.5">
        {preview.systems.map((system, index) => {
          const open = expandedSystems.has(index);
          const sections = PCF_SECTIONS.map((section) => ({
            label: section.label,
            items: system[section.key],
          })).filter((section) => section.items.length > 0);
          return (
            <div
              key={`${system.name}:${index}`}
              className="overflow-hidden rounded-[8px] border border-line bg-[var(--card-bg-soft)]"
            >
              <button
                type="button"
                onClick={() => onToggleSystem(index)}
                className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-[color-mix(in_srgb,var(--accent)_7%,var(--card-bg-soft))]"
                aria-expanded={open}
              >
                <Icon
                  name="chevron"
                  size={12}
                  className={cx("shrink-0 text-faint transition-transform", open && "rotate-90")}
                />
                <span className="shrink-0 text-[11.5px] font-semibold text-ink">{system.name}</span>
                {system.material && (
                  <span
                    className="min-w-0 truncate font-mono text-[10px] text-faint"
                    title={system.material}
                  >
                    {system.material}
                  </span>
                )}
                <span className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-1">
                  {sections.map((section) => (
                    <span
                      key={section.label}
                      className="rounded-[4px] bg-[color-mix(in_srgb,var(--ink)_6%,transparent)] px-1.5 py-0.5 text-[9px] text-dim"
                    >
                      {section.label} {section.items.length}
                    </span>
                  ))}
                  {sections.length === 0 && (
                    <span className="text-[9.5px] text-faint">仅属性</span>
                  )}
                </span>
              </button>
              {open && (
                <div className="space-y-2.5 border-t border-line p-2.5">
                  {system.properties.length > 0 && (
                    <div>
                      <div className="mb-1 text-[10px] font-semibold text-dim">系统属性</div>
                      <PcfPropertyRows properties={system.properties} />
                    </div>
                  )}
                  {sections.map((section) => (
                    <div key={section.label}>
                      <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold text-dim">
                        <span>{section.label}</span>
                        <span className="rounded-[4px] bg-[color-mix(in_srgb,var(--ink)_6%,transparent)] px-1.5 py-0.5 font-mono text-[9px] font-normal text-faint">
                          {section.items.length}
                        </span>
                      </div>
                      <div className="grid grid-cols-1 gap-1.5 lg:grid-cols-2">
                        {section.items.map((component, componentIndex) => (
                          <PcfComponentCard
                            key={`${component.name}:${componentIndex}`}
                            component={component}
                          />
                        ))}
                      </div>
                    </div>
                  ))}
                  {system.properties.length === 0 && sections.length === 0 && (
                    <p className="text-[10.5px] text-faint">该粒子系统没有附加属性或组件。</p>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 「浏览内容」独立页。
 *
 * <p>标题、VPK 元信息和返回入口都在本组件顶部统一排版；目录树只在首次打开时请求一次，
 * 预览按选中文件懒加载；编辑会话在用户点“编辑”时才创建。关闭页面时由父级确认脏状态，
 * 本组件卸载时会取消尚未提交的会话，避免临时目录残留。
 */
export function VpkContentPanel({
  fileName,
  title,
  onBack,
  onDirtyChange,
}: VpkContentPanelProps) {
  const [content, setContent] = useState<VpkContent | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selectedPath, setSelectedPath] = useState<string | null>(null);

  const [preview, setPreview] = useState<VpkTextFile | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewReloadToken, setPreviewReloadToken] = useState(0);
  const [vtfPreview, setVtfPreview] = useState<VpkVtfPreview | null>(null);
  const [vtfLoading, setVtfLoading] = useState(false);
  const [vtfError, setVtfError] = useState<string | null>(null);
  const [pcfPreview, setPcfPreview] = useState<VpkPcfPreview | null>(null);
  const [pcfLoading, setPcfLoading] = useState(false);
  const [pcfError, setPcfError] = useState<string | null>(null);
  const [pcfExpanded, setPcfExpanded] = useState<Set<number>>(new Set());

  const [session, setSession] = useState<VpkEditSession | null>(null);
  const [dirtyCount, setDirtyCount] = useState(0);
  const [dirtyPaths, setDirtyPaths] = useState<Set<string>>(new Set());
  /** 正在通用编辑器弹窗里修改的条目；null 表示编辑器未打开 */
  const [editPath, setEditPath] = useState<string | null>(null);
  const [committing, setCommitting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [cancelSessionOpen, setCancelSessionOpen] = useState(false);
  const [commitConfirmOpen, setCommitConfirmOpen] = useState(false);
  const [fileModalOpen, setFileModalOpen] = useState(false);

  // 导入替换：选择文件 → 覆盖确认 → 上传到会话工作区
  const [replaceTargetPath, setReplaceTargetPath] = useState<string | null>(null);
  const [pendingReplace, setPendingReplace] = useState<{ file: File; path: string } | null>(null);
  const [replaceConfirmOpen, setReplaceConfirmOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [replacedSizes, setReplacedSizes] = useState<Map<string, number>>(new Map());

  const sessionRef = useRef<VpkEditSession | null>(null);
  const previewTokenRef = useRef(0);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);

  const selectedEntry = useMemo(
    () => content?.entries.find((entry) => entry.path === selectedPath) ?? null,
    [content, selectedPath],
  );
  const tree = useMemo(
    () => (content ? buildVpkTree(content.entries) : null),
    [content],
  );
  const visibleTree = useMemo(
    () => (tree ? (search.trim() ? filterVpkTree(tree, search) : tree) : null),
    [tree, search],
  );

  const selectedHasWorkspaceVersion = Boolean(
    selectedEntry && dirtyPaths.has(selectedEntry.path),
  );
  const selectedKind = selectedEntry ? fileKind(selectedEntry.path, true) : null;
  const selectedWorkspaceSize = selectedEntry
    ? replacedSizes.get(selectedEntry.path)
    : undefined;

  const canPreview = Boolean(selectedEntry && !selectedEntry.external);
  const canEdit = Boolean(
    selectedEntry &&
      content?.editable &&
      !selectedEntry.external &&
      isTextPath(selectedEntry.path) &&
      selectedEntry.sizeBytes <= MAX_EDIT_BYTES,
  );
  const canReplace = Boolean(
    selectedEntry && content?.editable && !selectedEntry.external,
  );
  const canExportNut = Boolean(
    selectedEntry && !selectedEntry.external && isNucPath(selectedEntry.path),
  );
  // 预览高亮：凡是在语言注册表里有语法定义的后缀（.nut / .nuc / .res / .bat 等）都用只读编辑器展示
  const previewPath = selectedEntry?.path ?? "";
  const previewLanguage = selectedEntry ? getCodeLanguageForPath(previewPath) : null;
  const previewHighlighted = Boolean(previewLanguage?.grammar);
  const previewBadge = isNucPath(previewPath)
    ? (preview?.truncated ? "NUT · 片段" : "NUT")
    : (() => {
        const label = extensionOf(previewPath).toUpperCase() || "TXT";
        return preview?.truncated ? `${label} · 片段` : label;
      })();
  const vcdSummary =
    preview && isVcdPath(previewPath) ? summarizeVcd(preview.content) : null;

  const hasUnsavedChanges = dirtyCount > 0;

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  useEffect(() => {
    onDirtyChange?.(hasUnsavedChanges);
  }, [hasUnsavedChanges, onDirtyChange]);

  // 卸载时丢弃未提交会话；已提交时 session 已置空，不会误删新文件。
  useEffect(() => {
    return () => {
      const current = sessionRef.current;
      if (current?.sessionId) {
        void cancelVpkEdit(current.sessionId).catch(() => undefined);
      }
    };
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    setActionError(null);
    getVpkContent(fileName)
      .then((data) => {
        if (!active) return;
        setContent(data);
        setLoading(false);
      })
      .catch((error) => {
        if (!active) return;
        setContent(null);
        setLoading(false);
        setLoadError(errorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [fileName, reloadToken]);

  // 切换 Mod 时清空上一次的搜索/选中状态，避免把旧文件路径带到新 VPK。
  useEffect(() => {
    setSearch("");
    setSelectedPath(null);
    setExpanded(new Set());
    setPreview(null);
    setPreviewError(null);
    setVtfPreview(null);
    setVtfError(null);
    setPcfPreview(null);
    setPcfError(null);
    setPcfExpanded(new Set());
    setReplaceTargetPath(null);
    setPendingReplace(null);
    setReplaceConfirmOpen(false);
    setReplacedSizes(new Map());
    setFileModalOpen(false);
    setEditPath(null);
  }, [fileName]);

  // 刷新目录后如果原选中项已不存在，清空预览弹窗。
  useEffect(() => {
    if (!content || !selectedPath) return;
    if (!content.entries.some((entry) => entry.path === selectedPath)) {
      setSelectedPath(null);
      setFileModalOpen(false);
    }
  }, [content, selectedPath]);

  useEffect(() => {
    if (!tree || !search.trim()) return;
    const ancestors = collectAncestorDirs(tree, search);
    setExpanded((previous) => new Set([...previous, ...ancestors]));
  }, [tree, search]);

  useEffect(() => {
    if (!fileModalOpen || !selectedEntry) {
      setPreview(null);
      setPreviewError(null);
      setPreviewLoading(false);
      return;
    }
    if (!isTextPath(selectedEntry.path) || selectedEntry.external) {
      setPreview(null);
      setPreviewError(null);
      setPreviewLoading(false);
      return;
    }
    const token = ++previewTokenRef.current;
    let active = true;
    setPreviewLoading(true);
    setPreviewError(null);
    const sessionId = session?.sessionId;
    const request = sessionId && dirtyPaths.has(selectedEntry.path)
      ? getVpkEditText(sessionId, selectedEntry.path)
      : getVpkText(fileName, selectedEntry.path);
    request
      .then((file) => {
        if (!active || token !== previewTokenRef.current) return;
        setPreview(file);
        setPreviewLoading(false);
      })
      .catch((error) => {
        if (!active || token !== previewTokenRef.current) return;
        setPreview(null);
        setPreviewLoading(false);
        setPreviewError(errorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [fileName, selectedEntry, content, previewReloadToken, session?.sessionId, dirtyPaths, fileModalOpen]);

  // .vtf 贴图预览：命中后缀时走后端解码 PNG；工作区有替换时优先读取替换后的贴图。
  useEffect(() => {
    if (!fileModalOpen || !selectedEntry || !isVtfPath(selectedEntry.path) || selectedEntry.external) {
      setVtfPreview(null);
      setVtfError(null);
      setVtfLoading(false);
      return;
    }
    const token = ++previewTokenRef.current;
    let active = true;
    setVtfLoading(true);
    setVtfError(null);
    const sessionId = session?.sessionId;
    const request = sessionId && dirtyPaths.has(selectedEntry.path)
      ? getVpkEditVtfPreview(sessionId, selectedEntry.path)
      : getVpkVtfPreview(fileName, selectedEntry.path);
    request
      .then((result) => {
        if (!active || token !== previewTokenRef.current) return;
        setVtfPreview(result);
        setVtfLoading(false);
      })
      .catch((error) => {
        if (!active || token !== previewTokenRef.current) return;
        setVtfPreview(null);
        setVtfLoading(false);
        setVtfError(errorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [fileName, selectedEntry, previewReloadToken, session?.sessionId, dirtyPaths, fileModalOpen]);

  // .pcf 粒子文件预览：命中后缀时走后端二进制 DMX 解析；工作区有替换时优先读取替换后的文件。
  useEffect(() => {
    if (!fileModalOpen || !selectedEntry || !isPcfPath(selectedEntry.path) || selectedEntry.external) {
      setPcfPreview(null);
      setPcfError(null);
      setPcfLoading(false);
      setPcfExpanded(new Set());
      return;
    }
    const token = ++previewTokenRef.current;
    let active = true;
    setPcfLoading(true);
    setPcfError(null);
    const sessionId = session?.sessionId;
    const request = sessionId && dirtyPaths.has(selectedEntry.path)
      ? getVpkEditPcfPreview(sessionId, selectedEntry.path)
      : getVpkPcfPreview(fileName, selectedEntry.path);
    request
      .then((result) => {
        if (!active || token !== previewTokenRef.current) return;
        setPcfPreview(result);
        setPcfExpanded(new Set(result.systems.length > 0 ? [0] : []));
        setPcfLoading(false);
      })
      .catch((error) => {
        if (!active || token !== previewTokenRef.current) return;
        setPcfPreview(null);
        setPcfExpanded(new Set());
        setPcfLoading(false);
        setPcfError(errorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [fileName, selectedEntry, previewReloadToken, session?.sessionId, dirtyPaths, fileModalOpen]);

  function togglePcfSystem(index: number) {
    setPcfExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }

  function toggleDir(path: string) {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function expandAll() {
    if (!tree) return;
    setExpanded(collectAllDirPaths(tree));
  }

  /** 单击只做高亮；真正打开预览/编辑器靠双击，避免树里误触加载大文件。 */
  function selectFile(path: string) {
    setSelectedPath(path);
  }

  /** 双击文件：打开独立预览弹窗。 */
  function openFile(path: string) {
    setSelectedPath(path);
    setFileModalOpen(true);
  }

  function closeFileModal() {
    setFileModalOpen(false);
  }

  async function ensureEditSession(): Promise<VpkEditSession> {
    const existing = session;
    if (existing?.sessionId && existing.editable) {
      return existing;
    }
    const created = await beginVpkEdit(fileName);
    if (!created.editable || !created.sessionId) {
      throw new Error(created.editBlockedReason ?? "当前 VPK 不支持编辑");
    }
    setSession(created);
    return created;
  }

  /**
   * 打开通用编辑器弹窗（与启动页 BAT 编辑器同一个组件）。
   *
   * <p>这里只做入口校验；读取、脏数据保护、编码徽章、保存状态都由 CodeEditorDialog 负责。
   * 编辑器打开前先关掉预览弹窗，避免两个弹窗叠在一起抢层级。
   */
  function startEdit(path: string) {
    const entry = content?.entries.find((item) => item.path === path);
    if (!entry || !content?.editable) return;
    if (!isTextPath(entry.path)) {
      setActionError("当前只支持编辑文本格式，二进制文件请使用“替换”");
      setStatus(null);
      return;
    }
    if (entry.sizeBytes > MAX_EDIT_BYTES) {
      setActionError("文件超过 8MB，暂不支持在编辑器内修改");
      setStatus(null);
      return;
    }
    setActionError(null);
    setStatus(null);
    setFileModalOpen(false);
    setEditPath(path);
  }

  /** 编辑器弹窗的读取：按需创建编辑会话，再从会话读取文本（保留原编码与换行）。 */
  async function loadEditText(path: string): Promise<ScriptFileContent> {
    const current = await ensureEditSession();
    if (!current.sessionId) throw new Error("编辑会话创建失败");
    const text = await getVpkEditText(current.sessionId, path);
    if (text.truncated) throw new Error("文件内容被截断，暂不支持直接编辑");
    return {
      content: text.content,
      encoding: text.encoding as ScriptEncoding,
      newline: text.newline as ScriptNewline,
      size: text.sizeBytes,
    };
  }

  /** 编辑器弹窗的保存：只写入工作区，写回原 VPK 仍需点顶部“保存到 VPK”。 */
  async function saveEditText(
    path: string,
    content: string,
    file: ScriptFileContent,
  ): Promise<void> {
    const current = await ensureEditSession();
    if (!current.sessionId) throw new Error("编辑会话创建失败");
    const result = await saveVpkEditText(
      current.sessionId,
      path,
      content,
      file.encoding,
      file.newline,
    );
    setDirtyCount(result.dirtyCount);
    setDirtyPaths((previous) => new Set(previous).add(path));
    setReplacedSizes((previous) => new Map(previous).set(path, result.sizeBytes));
    setPreviewReloadToken((value) => value + 1);
  }

  /** 编辑器弹窗没有自己的状态栏，保存结果通过通知回传到页面顶部的提示条。 */
  function handleEditorNotify(message: string) {
    if (message.startsWith(EDITOR_LABELS.saveFailedText)) {
      setActionError(message);
      return;
    }
    setActionError(null);
    setStatus(`${message}，尚未写回 VPK`);
  }

  /**
   * 把 .nuc 解密后的源码另存为 .nut 文件。
   *
   * <p>目标路径由桌面端保存对话框选择，写入由后端完成（只读 VPK/工作区，不改原文件）；
   * 有编辑会话且该条目已改过时，导出的是工作区里的修改版本。
   */
  async function exportNut(path: string) {
    if (exporting) return;
    if (!("__TAURI_INTERNALS__" in window)) {
      setActionError("导出 .nut 需要在桌面应用中使用");
      setStatus(null);
      return;
    }
    try {
      const target = await save({
        title: "导出 .nut 源码",
        defaultPath: baseName(path).replace(/\.nuc$/i, ".nut"),
        filters: [{ name: "Squirrel 脚本", extensions: ["nut"] }],
      });
      if (!target) return;
      setExporting(true);
      setActionError(null);
      setStatus(null);
      const written = await exportVpkNut(fileName, path, target, session?.sessionId ?? undefined);
      setStatus(`已导出解密后的源码 → ${written}`);
    } catch (error) {
      setActionError("导出 .nut 失败：" + errorMessage(error));
    } finally {
      setExporting(false);
    }
  }

  /** 打开系统文件选择器；目标路径单独保存，避免选择期间切换选中项导致替换错文件。 */
  function requestReplace(path: string) {
    setReplaceTargetPath(path);
    setActionError(null);
    const input = replaceInputRef.current;
    if (!input) return;
    input.value = "";
    input.click();
  }

  function handleReplaceFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    event.target.value = "";
    if (!file) return;
    const target = replaceTargetPath ?? selectedEntry?.path;
    if (!target) return;
    if (file.size > VPK_MAX_REPLACE_BYTES) {
      setActionError(`文件超过 ${formatSize(VPK_MAX_REPLACE_BYTES)}，暂不支持替换`);
      return;
    }
    setPendingReplace({ file, path: target });
    setReplaceConfirmOpen(true);
  }

  async function replaceWithSelectedFile() {
    const pending = pendingReplace;
    if (!pending) return;
    setReplaceConfirmOpen(false);
    setPendingReplace(null);
    setUploading(true);
    setActionError(null);
    setStatus(null);
    try {
      const current = await ensureEditSession();
      const sessionId = current.sessionId;
      if (!sessionId) throw new Error("编辑会话创建失败");
      const result = await uploadVpkBinary(sessionId, pending.path, pending.file);
      setDirtyCount(result.dirtyCount);
      setDirtyPaths((previous) => {
        const next = new Set(previous);
        next.add(pending.path);
        next.add(result.path);
        return next;
      });
      setReplacedSizes((previous) => {
        const next = new Map(previous);
        next.set(pending.path, result.sizeBytes);
        next.set(result.path, result.sizeBytes);
        return next;
      });
      setPreviewReloadToken((value) => value + 1);
      setStatus(`已用「${pending.file.name}」替换 ${result.path}，尚未写回 VPK`);
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setUploading(false);
    }
  }

  async function commit() {
    if (!session?.sessionId) return;
    if (dirtyCount === 0) {
      setStatus("当前没有需要保存的修改");
      return;
    }
    setCommitConfirmOpen(false);
    setCommitting(true);
    setActionError(null);
    setStatus(null);
    try {
      const result = await commitVpkEdit(session.sessionId);
      setSession(null);
      setDirtyCount(0);
      setDirtyPaths(new Set());
      setReplacedSizes(new Map());
      setPendingReplace(null);
      setStatus(
        result.backupPath
          ? `已保存到 VPK，原文件备份在 ${result.backupPath}`
          : "已保存到 VPK",
      );
      setReloadToken((value) => value + 1);
    } catch (error) {
      setActionError(errorMessage(error));
    } finally {
      setCommitting(false);
    }
  }

  async function cancelSession() {
    const current = session;
    setCancelSessionOpen(false);
    if (!current?.sessionId) return;
    try {
      await cancelVpkEdit(current.sessionId);
      setSession(null);
      setDirtyCount(0);
      setDirtyPaths(new Set());
      setReplacedSizes(new Map());
      setPendingReplace(null);
      setStatus("已放弃工作区修改");
    } catch (error) {
      setActionError(errorMessage(error));
    }
  }

  async function copyPath() {
    if (!selectedEntry) return;
    try {
      await navigator.clipboard.writeText(selectedEntry.path);
      setStatus("内部路径已复制");
    } catch (error) {
      setActionError(`复制失败：${errorMessage(error)}`);
    }
  }

  /*
   * 页面头：和「关于」页一样直接铺在软件壁纸上，不再套整块玻璃卡片。
   * 标题上方先放 VPK 元信息，标题与文件名同一行；保存/放弃操作收在右侧。
   */
  const pageHeader = (
    <header className="flex shrink-0 flex-wrap items-start justify-between gap-3 px-1 pt-1">
      <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-[10px] font-semibold tracking-[0.16em] text-faint uppercase">
              Mod 库
            </span>
            <span className="text-[10px] text-faint/70">/</span>
            <span className="text-[10px] font-medium text-dim">VPK 内容</span>
            <span className="mx-0.5 h-3 w-px bg-[var(--border)]" />
            {content ? (
              <>
                <span className="badge badge-accent">VPK</span>
                <span className="text-[10.5px] text-dim">
                  {content.fileCount.toLocaleString()} 个文件
                </span>
                <span className="text-[10px] text-faint">·</span>
                <span className="text-[10.5px] text-dim">{formatSize(content.totalBytes)}</span>
                {!content.editable && (
                  <span
                    className="badge badge-warn"
                    title={content.editBlockedReason ?? "当前 VPK 只读"}
                  >
                    只读
                  </span>
                )}
                {content.truncated && (
                  <span className="badge badge-warn">仅展示前 20,000 项</span>
                )}
                <span className="text-[10.5px] text-faint">
                  · 浏览模式：按需读取，不整体解压 · 选中文件后用上方“预览 / 编辑 / 替换”
                </span>
              </>
            ) : (
              <span className="text-[10.5px] text-faint">
                {loading ? "正在读取目录…" : "目录读取失败"}
              </span>
            )}
          </div>

          <div className="mt-1.5 flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <h1
              className="min-w-0 max-w-full truncate text-[22px] leading-tight font-semibold text-ink"
              title={title}
            >
              {title}
            </h1>
            <span
              className="min-w-0 max-w-full truncate font-mono text-[10px] text-faint"
              title={fileName}
            >
              {fileName}
            </span>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          {dirtyCount > 0 && (
            <GlassButton
              size="xs"
              variant="primary"
              onClick={() => setCommitConfirmOpen(true)}
              disabled={committing || uploading}
            >
              {committing ? "保存中…" : `保存到 VPK (${dirtyCount})`}
            </GlassButton>
          )}
          {dirtyCount > 0 && (
            <GlassButton
              size="xs"
              variant="ghost"
              onClick={() => setCancelSessionOpen(true)}
              disabled={committing || uploading}
            >
              放弃修改
            </GlassButton>
          )}
          <button
            className="btn btn-glass btn-sm shrink-0"
            onClick={onBack}
            title="返回 Mod 库"
            aria-label="返回 Mod 库"
          >
            <Icon name="chevron" size={13} className="rotate-180" />
            <span className="hidden sm:inline">返回 Mod 库</span>
          </button>
        </div>
    </header>
  );

  if (loading) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3.5">
        {pageHeader}
        <div className="glass-card min-h-[420px] animate-pulse p-3">
          <div className="mb-3 h-8 rounded-[8px] bg-[var(--card-bg-soft)]" />
          {Array.from({ length: 10 }).map((_, index) => (
            <div
              key={index}
              className="mb-2 h-6 rounded-[6px] bg-[var(--card-bg-soft)]"
              style={{ width: `${82 - (index % 3) * 12}%` }}
            />
          ))}
        </div>
      </div>
    );
  }

  if (loadError || !content) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3.5">
        {pageHeader}
        <div className="glass-card">
          <EmptyState
            icon="alert"
            title="读取 VPK 内容失败"
            desc={loadError ?? "无法解析该 VPK"}
            action={
              <GlassButton size="sm" variant="glass" onClick={() => setReloadToken((value) => value + 1)}>
                重试
              </GlassButton>
            }
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3.5">
      {pageHeader}

      {(status || actionError) && (
        <div
          className={cx(
            "shrink-0 rounded-[8px] border px-3 py-2 text-[11px] leading-relaxed [overflow-wrap:anywhere]",
            actionError
              ? "border-[color-mix(in_srgb,var(--danger)_28%,transparent)] bg-[color-mix(in_srgb,var(--danger)_8%,transparent)] text-[var(--danger)]"
              : "border-[color-mix(in_srgb,var(--ok)_28%,transparent)] bg-[color-mix(in_srgb,var(--ok)_8%,transparent)] text-[var(--ok)]",
          )}
        >
          {actionError ?? status}
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col">
        <section className="glass-card flex min-h-[360px] min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-3 py-2.5">
            <div className="relative min-w-[150px] flex-1">
              <Icon
                name="search"
                size={13}
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint"
              />
              <input
                className="input h-8 pl-7 text-[11px]"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="搜索文件或目录…"
                aria-label="搜索 VPK 文件或目录"
              />
            </div>

            {/* 选中文件的操作区：预览 / 编辑 / 替换都作用于当前高亮的文件 */}
            <span className="mx-0.5 hidden h-4 w-px bg-[var(--border)] sm:block" aria-hidden="true" />
            <div className="flex items-center gap-1">
              <GlassButton
                size="xs"
                variant="glass"
                onClick={() => selectedPath && openFile(selectedPath)}
                disabled={!canPreview}
                title={selectedEntry ? `预览 ${selectedEntry.path}` : "先在下方选中一个文件"}
              >
                <Icon name="eye" size={12} />
                预览
              </GlassButton>
              <GlassButton
                size="xs"
                variant="glass"
                onClick={() => selectedPath && startEdit(selectedPath)}
                disabled={!canEdit || uploading}
                title={
                  !selectedEntry
                    ? "先在下方选中一个文件"
                    : !isTextPath(selectedEntry.path)
                      ? "只有文本类文件可以编辑，其他文件请用“替换”"
                      : !canEdit
                        ? (content.editBlockedReason ?? "当前文件暂不支持编辑")
                        : `编辑 ${selectedEntry.path}`
                }
              >
                <Icon name="edit" size={12} />
                编辑
              </GlassButton>
              <GlassButton
                size="xs"
                variant="glass"
                onClick={() => selectedPath && requestReplace(selectedPath)}
                disabled={!canReplace || uploading}
                title={
                  !selectedEntry
                    ? "先在下方选中一个文件"
                    : !canReplace
                      ? (content.editBlockedReason ?? "当前文件暂不支持替换")
                      : `用本地文件替换 ${selectedEntry.path}`
                }
              >
                <Icon name="import" size={12} />
                {uploading ? "替换中…" : "替换"}
              </GlassButton>
              {/* 仅在选中 .nuc 时出现：把自动解密的源码另存为 .nut */}
              {selectedEntry && isNucPath(selectedEntry.path) && (
                <GlassButton
                  size="xs"
                  variant="glass"
                  onClick={() => void exportNut(selectedEntry.path)}
                  disabled={!canExportNut || exporting}
                  title={
                    canExportNut
                      ? "把解密后的 .nuc 源码另存为 .nut 文件"
                      : "外部卷条目暂不支持导出"
                  }
                >
                  <Icon name="download" size={12} />
                  {exporting ? "导出中…" : "导出 .nut"}
                </GlassButton>
              )}
            </div>
            <span className="mx-0.5 hidden h-4 w-px bg-[var(--border)] sm:block" aria-hidden="true" />
            <GlassButton size="xs" variant="ghost" onClick={expandAll}>
              全部展开
            </GlassButton>
            <GlassButton size="xs" variant="ghost" onClick={() => setExpanded(new Set())}>
              折叠
            </GlassButton>
          </div>

          <div className="min-h-0 flex-1 overflow-auto px-1 py-1.5">
            {content.fileCount === 0 ? (
              <EmptyState icon="folder" title="这个 VPK 没有文件条目" />
            ) : !visibleTree || visibleTree.children.length === 0 ? (
              <EmptyState
                icon="search"
                title="没有匹配的文件"
                desc={`当前搜索：${search.trim()}`}
                action={
                  <GlassButton size="sm" variant="ghost" onClick={() => setSearch("")}>
                    清空搜索
                  </GlassButton>
                }
              />
            ) : (
              visibleTree.children.map((node) => (
                <VpkTreeRow
                  key={node.path}
                  node={node}
                  depth={0}
                  expanded={expanded}
                  selectedPath={selectedPath}
                  dirtyPaths={dirtyPaths}
                  onToggle={toggleDir}
                  onSelect={selectFile}
                  onOpen={openFile}
                />
              ))
            )}
          </div>
        </section>
      </div>

      {fileModalOpen && selectedEntry && (
        <Modal
          title={baseName(selectedEntry.path)}
          subtitle={selectedEntry.path}
          size="xl"
          onClose={closeFileModal}
          bodyClassName="flex flex-col gap-3"
          footer={
            dirtyCount > 0 ? (
              <GlassButton
                size="sm"
                variant="primary"
                onClick={() => setCommitConfirmOpen(true)}
                disabled={committing || uploading}
              >
                {committing ? "保存中…" : `保存到 VPK (${dirtyCount})`}
              </GlassButton>
            ) : undefined
          }
        >
          {(status || actionError) && (
            <div
              className={cx(
                "rounded-[8px] border px-3 py-2 text-[11px] leading-relaxed [overflow-wrap:anywhere]",
                actionError
                  ? "border-[color-mix(in_srgb,var(--danger)_28%,transparent)] bg-[color-mix(in_srgb,var(--danger)_8%,transparent)] text-[var(--danger)]"
                  : "border-[color-mix(in_srgb,var(--ok)_28%,transparent)] bg-[color-mix(in_srgb,var(--ok)_8%,transparent)] text-[var(--ok)]",
              )}
            >
              {actionError ?? status}
            </div>
          )}
          <section className="flex min-h-0 flex-col">
          {!selectedEntry ? (
            <EmptyState
              icon="folder"
              title="选择一个文件查看内容"
              desc="目录只读取 VPK 的目录树；选中文本或图片后才会按需读取对应条目。"
            />
          ) : (
            <>
              <div className="flex shrink-0 items-start gap-2 border-b border-line px-3 py-2.5">
                <span className="tile mt-0.5 h-8 w-8 shrink-0 text-[var(--accent)]">
                  <Icon name={fileIcon(selectedEntry.path)} size={15} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="truncate text-[12px] font-semibold text-ink">
                      {baseName(selectedEntry.path)}
                    </span>
                    <span className={cx("chip shrink-0 text-[9.5px]", selectedKind?.className ?? "chip-other")}>
                      {selectedKind?.label ?? "其他"}
                    </span>
                    {selectedEntry.external && <span className="badge badge-warn">外部卷</span>}
                    {selectedWorkspaceSize !== undefined && (
                      <span className="badge badge-warn">
                        工作区 {formatSize(selectedWorkspaceSize)}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 truncate font-mono text-[10px] text-faint" title={selectedEntry.path}>
                    {selectedEntry.path}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {canExportNut && (
                    <GlassButton
                      size="xs"
                      variant="glass"
                      onClick={() => void exportNut(selectedEntry.path)}
                      disabled={exporting}
                      title="把解密后的 .nuc 源码另存为 .nut 文件"
                    >
                      <Icon name="download" size={12} />
                      {exporting ? "导出中…" : "导出 .nut"}
                    </GlassButton>
                  )}
                  {canReplace && (
                    <GlassButton
                      size="xs"
                      variant="glass"
                      onClick={() => requestReplace(selectedEntry.path)}
                      disabled={uploading}
                    >
                      <Icon name="import" size={12} />
                      {uploading ? "替换中…" : "替换"}
                    </GlassButton>
                  )}
                  {canEdit && (
                    <GlassButton
                      size="xs"
                      variant="glass"
                      onClick={() => startEdit(selectedEntry.path)}
                      disabled={uploading}
                    >
                      <Icon name="edit" size={12} />
                      编辑
                    </GlassButton>
                  )}
                  <GlassButton size="xs" variant="ghost" square onClick={() => void copyPath()}>
                    <Icon name="copy" size={13} />
                  </GlassButton>
                </div>
              </div>

              <div className="min-h-0 flex-1 overflow-auto p-3">
                {selectedEntry.external ? (
                  <EmptyState
                    icon="external"
                    title="外部卷条目暂不支持预览"
                    desc="该文件位于 xxx_001.vpk 等外部归档；当前版本只展示条目信息。"
                  />
                ) : isImagePath(selectedEntry.path) ? (
                  <div className="grid min-h-[300px] place-items-center overflow-auto rounded-[8px] border border-line bg-[var(--card-bg-soft)] p-3">
                    <img
                      src={
                        selectedHasWorkspaceVersion && session?.sessionId
                          ? getVpkEditFileUrl(
                              session.sessionId,
                              selectedEntry.path,
                              previewReloadToken,
                            )
                          : getVpkFileUrl(fileName, selectedEntry.path)
                      }
                      alt={selectedEntry.path}
                      className="max-h-[360px] max-w-full rounded-[6px] object-contain"
                    />
                  </div>
                ) : isVtfPath(selectedEntry.path) ? (
                  vtfLoading ? (
                    <div className="space-y-2 animate-pulse">
                      <div className="h-4 w-1/2 rounded bg-[var(--card-bg-soft)]" />
                      <div className="h-52 rounded bg-[var(--card-bg-soft)]" />
                    </div>
                  ) : vtfError ? (
                    <EmptyState
                      icon="alert"
                      title="读取贴图失败"
                      desc={vtfError}
                      action={
                        <GlassButton
                          size="sm"
                          variant="glass"
                          onClick={() => setPreviewReloadToken((value) => value + 1)}
                        >
                          重试
                        </GlassButton>
                      }
                    />
                  ) : vtfPreview ? (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-faint">
                        <span className="badge">VTF</span>
                        <span>
                          {vtfPreview.width} × {vtfPreview.height}
                        </span>
                        <span>·</span>
                        <span>{vtfPreview.formatName}</span>
                        <span>·</span>
                        <span>{vtfPreview.mipmapCount} 层 mip</span>
                        {vtfPreview.frames > 1 && (
                          <>
                            <span>·</span>
                            <span>{vtfPreview.frames} 帧</span>
                          </>
                        )}
                        {(vtfPreview.flags & 0x3000) !== 0 && (
                          <span className="badge badge-accent">含透明通道</span>
                        )}
                      </div>
                      {vtfPreview.decodable && vtfPreview.imageBase64 ? (
                        <div className="grid min-h-[300px] place-items-center overflow-auto rounded-[8px] border border-line bg-[var(--card-bg-soft)] p-3">
                          <img
                            src={`data:image/png;base64,${vtfPreview.imageBase64}`}
                            alt={selectedEntry.path}
                            className="max-h-[360px] max-w-full rounded-[6px] object-contain"
                          />
                        </div>
                      ) : (
                        <EmptyState
                          icon="image"
                          title="暂无法解码此贴图"
                          desc={vtfPreview.reason ?? "未知格式"}
                        />
                      )}
                    </div>
                  ) : (
                    <EmptyState icon="image" title="贴图内容为空" />
                  )
                ) : isPcfPath(selectedEntry.path) ? (
                  pcfLoading ? (
                    <div className="space-y-2 animate-pulse">
                      <div className="h-4 w-2/3 rounded bg-[var(--card-bg-soft)]" />
                      <div className="h-10 rounded bg-[var(--card-bg-soft)]" />
                      <div className="h-10 rounded bg-[var(--card-bg-soft)]" />
                      <div className="h-10 rounded bg-[var(--card-bg-soft)]" />
                    </div>
                  ) : pcfError ? (
                    <EmptyState
                      icon="alert"
                      title="读取粒子文件失败"
                      desc={pcfError}
                      action={
                        <GlassButton
                          size="sm"
                          variant="glass"
                          onClick={() => setPreviewReloadToken((value) => value + 1)}
                        >
                          重试
                        </GlassButton>
                      }
                    />
                  ) : pcfPreview ? (
                    <PcfPreviewContent
                      preview={pcfPreview}
                      expandedSystems={pcfExpanded}
                      onToggleSystem={togglePcfSystem}
                    />
                  ) : (
                    <EmptyState icon="sparkle" title="粒子内容为空" />
                  )
                ) : isAudioPath(selectedEntry.path) ? (
                  <div className="grid min-h-[220px] place-items-center rounded-[8px] border border-line bg-[var(--card-bg-soft)] p-5">
                    <div className="w-full max-w-[460px] space-y-3">
                      <div className="flex items-center gap-2 text-xs text-dim">
                        <Icon name="downloads" size={14} />
                        <span className="truncate font-mono text-[11px] text-text">
                          {baseName(selectedEntry.path)}
                        </span>
                        <span className="badge ml-auto">{extensionOf(selectedEntry.path).toUpperCase()}</span>
                      </div>
                      <audio
                        key={`${selectedEntry.path}:${previewReloadToken}:${selectedHasWorkspaceVersion ? "ws" : "vpk"}`}
                        controls
                        preload="metadata"
                        className="w-full"
                        src={
                          selectedHasWorkspaceVersion && session?.sessionId
                            ? getVpkEditFileUrl(
                                session.sessionId,
                                selectedEntry.path,
                                previewReloadToken,
                              )
                            : getVpkFileUrl(fileName, selectedEntry.path)
                        }
                      />
                      <p className="text-[10px] text-faint">
                        浏览器原生播放器预览；若音频超过 32 MB 只返回前段，无法完整播放。
                      </p>
                    </div>
                  </div>
                ) : isTextPath(selectedEntry.path) ? (
                  previewLoading ? (
                    <div className="space-y-2 animate-pulse">
                      <div className="h-4 w-1/2 rounded bg-[var(--card-bg-soft)]" />
                      <div className="h-4 w-4/5 rounded bg-[var(--card-bg-soft)]" />
                      <div className="h-4 w-3/5 rounded bg-[var(--card-bg-soft)]" />
                      <div className="h-40 rounded bg-[var(--card-bg-soft)]" />
                    </div>
                  ) : previewError ? (
                    <EmptyState
                      icon="alert"
                      title="读取文本失败"
                      desc={previewError}
                      action={
                        <GlassButton
                          size="sm"
                          variant="glass"
                          onClick={() => setPreviewReloadToken((value) => value + 1)}
                        >
                          重试
                        </GlassButton>
                      }
                    />
                  ) : preview ? (
                    <div className="space-y-2">
                      {vcdSummary && (
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-faint">
                          <span className="badge badge-accent">
                            Choreo{vcdSummary.version ? ` v${vcdSummary.version}` : ""}
                          </span>
                          <span>{vcdSummary.actors} 个 actor</span>
                          <span>·</span>
                          <span>{vcdSummary.channels} 个 channel</span>
                          <span>·</span>
                          <span>{vcdSummary.events} 个事件</span>
                          {vcdSummary.fps && (
                            <>
                              <span>·</span>
                              <span>fps {vcdSummary.fps}</span>
                            </>
                          )}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-faint">
                        <span className="badge">{preview.encoding}</span>
                        <span>{preview.newline === "crlf" ? "CRLF" : "LF"}</span>
                        <span>·</span>
                        <span>{formatSize(preview.sizeBytes)}</span>
                        {isNucPath(selectedEntry.path) && (
                          <span
                            className="badge badge-accent"
                            title=".nuc 是 ICE 加密的 .nut 源码，预览时自动解密"
                          >
                            已解密 · 只读
                          </span>
                        )}
                        {preview.truncated && <span className="badge badge-warn">仅预览开头</span>}
                      </div>
                      {previewHighlighted ? (
                        /* 有语法定义的文件（.nut/.nuc/.res/.bat…）：复用代码编辑器只读展示并高亮，不提供编辑 */
                        <CodeEditor
                          value={preview.content}
                          onChange={() => undefined}
                          language={previewLanguage?.id ?? "plaintext"}
                          height="min(52vh, 460px)"
                          readOnly
                          ariaLabel={`${previewPath} 只读预览`}
                          badge={previewBadge}
                        />
                      ) : (
                        <pre className="max-h-[360px] overflow-auto whitespace-pre-wrap break-words rounded-[7px] border border-line bg-[var(--card-bg-soft)] p-3 font-mono text-[11px] leading-relaxed text-dim">
                          {preview.content}
                        </pre>
                      )}
                    </div>
                  ) : (
                    <EmptyState icon="code" title="文本内容为空" />
                  )
                ) : (
                  <EmptyState
                    icon="box"
                    title="二进制文件"
                    desc={
                      content.editable
                        ? `当前展示元信息：${formatSize(selectedWorkspaceSize ?? selectedEntry.sizeBytes)}。可用上方“替换”选择本地文件覆盖，保存到 VPK 后生效。`
                        : `当前只展示元信息：${formatSize(selectedEntry.sizeBytes)}。该 VPK 当前为只读。`
                    }
                  />
                )}
              </div>
            </>
          )}
        </section>
        </Modal>
      )}

      <input
        ref={replaceInputRef}
        type="file"
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={handleReplaceFileChange}
      />

      {replaceConfirmOpen && pendingReplace && (
        <ConfirmDialog
          title="用本地文件替换这个条目？"
          message="目标条目会被本地文件覆盖。替换先写入编辑工作区，不会立即修改原 VPK；确认无误后还需要点顶部“保存到 VPK”才会重建原文件。"
          details={[
            `目标：${pendingReplace.path}`,
            `来源：${pendingReplace.file.name}（${formatSize(pendingReplace.file.size)}）`,
            "原 VPK 会在保存前自动备份，失败时不会覆盖原文件",
          ]}
          confirmText="导入并替换"
          tone="primary"
          icon="import"
          busy={uploading}
          zIndex={50}
          onCancel={() => {
            if (uploading) return;
            setReplaceConfirmOpen(false);
            setPendingReplace(null);
          }}
          onConfirm={() => void replaceWithSelectedFile()}
        />
      )}

      {commitConfirmOpen && (
        <ConfirmDialog
          title="保存到 VPK？"
          message="将按当前工作区重建原 VPK 文件，并立即写入磁盘。重建前会先备份原文件；同目录已有备份时会自动加时间戳，不会覆盖旧备份。"
          details={[`待写入文件：${dirtyCount} 个`, "未修改的条目会保持原数据，不会整体解压重打包"]}
          confirmText="保存并重建"
          tone="primary"
          icon="check"
          busy={committing}
          zIndex={50}
          onCancel={() => !committing && setCommitConfirmOpen(false)}
          onConfirm={() => void commit()}
        />
      )}

      {/* 文本编辑：复用启动页 BAT 编辑器的通用弹窗，读写注入 VPK 编辑会话 */}
      {editPath && (
        <CodeEditorDialog
          title={`编辑 ${baseName(editPath)}`}
          subtitle={
            isNucPath(editPath)
              ? "明文编辑 · 保存时按原密钥重新加密为 .nuc 写入工作区 · 点顶部“保存到 VPK”才会重建原文件"
              : "保存只写入编辑工作区 · 点顶部“保存到 VPK”才会重建原文件"
          }
          path={editPath}
          language={getCodeLanguageForPath(editPath).id}
          height="min(52vh, 520px)"
          load={loadEditText}
          save={saveEditText}
          onClose={() => setEditPath(null)}
          onNotify={handleEditorNotify}
          labels={EDITOR_LABELS}
        />
      )}

      {cancelSessionOpen && (
        <ConfirmDialog
          title="放弃工作区修改？"
          message="工作区中的修改尚未保存到 VPK，放弃后会删除本次编辑会话的临时文件。"
          confirmText="放弃修改"
          zIndex={50}
          onCancel={() => setCancelSessionOpen(false)}
          onConfirm={() => void cancelSession()}
        />
      )}
    </div>
  );
}

interface VpkTreeRowProps {
  node: VpkTreeNode;
  depth: number;
  expanded: Set<string>;
  selectedPath: string | null;
  dirtyPaths: Set<string>;
  onToggle: (path: string) => void;
  onSelect: (path: string) => void;
  onOpen: (path: string) => void;
}

function VpkTreeRow({
  node,
  depth,
  expanded,
  selectedPath,
  dirtyPaths,
  onToggle,
  onSelect,
  onOpen,
}: VpkTreeRowProps) {
  const isDir = node.type === "dir";
  const isExpanded = isDir && expanded.has(node.path);
  const isSelected = node.type === "file" && node.path === selectedPath;
  const isDirty = node.type === "file" && dirtyPaths.has(node.path);
  const kind = isDir ? null : fileKind(node.path, true);

  return (
    <div>
      <button
        type="button"
        className={cx(
          "flex w-full items-center gap-1.5 rounded-[6px] px-1.5 py-[5px] text-left transition-colors",
          isSelected
            ? "bg-[color-mix(in_srgb,var(--accent)_11%,transparent)] text-ink"
            : "text-dim hover:bg-[var(--card-bg-soft)] hover:text-ink",
        )}
        style={{ paddingLeft: 6 + depth * 14 }}
        title={node.path}
        aria-expanded={isDir ? isExpanded : undefined}
        onClick={() => (isDir ? onToggle(node.path) : onSelect(node.path))}
        onDoubleClick={isDir ? undefined : () => onOpen(node.path)}
        onKeyDown={(event) => {
          if (isDir || event.key !== "Enter") return;
          event.preventDefault();
          onOpen(node.path);
        }}
      >
        {isDir ? (
          <Icon
            name="chevron"
            size={12}
            className={cx("shrink-0 text-faint transition-transform", isExpanded && "rotate-90")}
          />
        ) : (
          <span className="w-3 shrink-0" />
        )}
        <Icon
          name={isDir ? "folder" : fileIcon(node.path)}
          size={13}
          className={cx("shrink-0", isDir ? "text-[var(--accent)]" : "text-faint")}
        />
        {kind && (
          <span className={cx("chip shrink-0 text-[9.5px]", kind.className)} title={`文件类型：${kind.label}`}>
            {kind.label}
          </span>
        )}
        <span className={cx("min-w-0 flex-1 truncate text-[11.5px]", isDir && "font-medium")}>
          {node.name}
        </span>
        {isDirty && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--warn)]" />}
        {node.external && <span className="badge badge-warn shrink-0">外部</span>}
        <span className="shrink-0 font-mono text-[9.5px] text-faint">
          {isDir ? `${node.fileCount}` : formatSize(node.sizeBytes)}
        </span>
      </button>

      {isDir && isExpanded && (
        <div>
          {node.children.map((child) => (
            <VpkTreeRow
              key={child.path}
              node={child}
              depth={depth + 1}
              expanded={expanded}
              selectedPath={selectedPath}
              dirtyPaths={dirtyPaths}
              onToggle={onToggle}
              onSelect={onSelect}
              onOpen={onOpen}
            />
          ))}
        </div>
      )}
    </div>
  );
}