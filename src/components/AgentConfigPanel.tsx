/**
 * 智能体配置页：编辑模型接入、系统提示词、内置 MCP 工具与高级配置，保存后后端立即重新装配并热更新。
 *
 * <p>布局：左侧智能体列表 + 右侧表单；顶部提供「返回对话 / 重新应用 / 保存并应用」。
 * 密钥只写不读：已配置时输入框留空即保持原密钥，后端返回的 config.module.aiApi.apiKey 恒为 null。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  applyAgentConfig,
  deleteAgentConfig,
  exportAgentConfigFile,
  exportAgentConfigText,
  getAgentConfig,
  getAgentConfigOptions,
  importAgentConfigFile,
  importAgentConfigText,
  listAgentConfigs,
  listAgentModelProviders,
  saveAgentConfig,
  saveAgentCustomConfig,
  setAgentConfigEnabled,
  type AgentConfigData,
  type AgentConfigDetail,
  type AgentConfigExportFormat,
  type AgentConfigImportResult,
  type AgentConfigOptions,
  type AgentConfigSummary,
  type AgentModelProvider,
  type AgentSubAgentConfig,
  type AgentToolMcp,
  type AgentWorkflowConfig,
  type McpServiceOption,
} from "../api";
import { AgentAdvancedEditor } from "./AgentAdvancedEditor";
import { ContextMenu, type ContextMenuEntry } from "./ContextMenu";
import { GlassButton } from "./GlassButton";
import { Icon } from "./Icon";
import { ConfirmDialog, Segmented } from "./ui";
import { useHoverCard, type HoverCardContent } from "./HoverCard";
import { readClipboardText, writeClipboardText } from "../lib/clipboard";
import { cx } from "../lib/cx";
import { prefersReducedMotion } from "../lib/motion";
import {
  collectAgentConnectionIssues,
  formatAgentConnectionIssues,
} from "../lib/agentWorkflowConnections";

interface Props {
  onBack: () => void;
  /** 保存/应用成功后通知父组件；revision 为生效配置的版本号 */
  onChanged: (agentId: string, revision: number | null) => void;
  onNotify: (msg: string) => void;
  /** 打开独立的「模型供应商」管理页（存在时在模型接入页签显示入口） */
  onOpenModelConfig?: () => void;
}

type TabKey = "basic" | "model" | "prompt" | "tools" | "advanced";
type AgentConfigModule = NonNullable<AgentConfigData["module"]>;
type AgentAiApi = NonNullable<AgentConfigModule["aiApi"]>;
type AgentChatModel = NonNullable<AgentConfigModule["chatModel"]>;

const TABS: { key: TabKey; label: string }[] = [
  { key: "basic", label: "基础信息" },
  { key: "model", label: "模型接入" },
  { key: "prompt", label: "系统提示词" },
  { key: "tools", label: "内置 MCP 工具" },
  { key: "advanced", label: "高级配置" },
];

/** 导出下拉菜单：前三项顺序与用户约定保持一致，复制 JSON 与其它格式之间加分隔线 */
const EXPORT_MENU_ENTRIES: ContextMenuEntry[] = [
  { id: "exportJson", label: "导出配置", icon: "export" },
  { id: "copyJson", label: "复制配置", icon: "copy" },
  "divider",
  { id: "exportYaml", label: "导出 YAML", icon: "code" },
  { id: "exportDraw", label: "导出 draw", icon: "grid" },
];

const IMPORT_MENU_ENTRIES: ContextMenuEntry[] = [
  { id: "importClipboard", label: "复制导入", icon: "copy" },
  { id: "importJson", label: "导入 JSON", icon: "import" },
  { id: "importYaml", label: "导入 YAML", icon: "code" },
  { id: "importDraw", label: "导入 draw JSON", icon: "grid" },
];

type ImportFileFormat = "json" | "yaml" | "draw";

const IMPORT_FILE_META: Record<
  ImportFileFormat,
  {
    sourceLabel: string;
    dialogTitle: string;
    filterName: string;
    extensions: string[];
    accept: string;
  }
> = {
  json: {
    sourceLabel: "JSON 文件",
    dialogTitle: "选择智能体配置 JSON 文件",
    filterName: "JSON 配置",
    extensions: ["json"],
    accept: ".json,application/json",
  },
  yaml: {
    sourceLabel: "YAML 文件",
    dialogTitle: "选择智能体配置 YAML 文件",
    filterName: "YAML 配置",
    extensions: ["yaml", "yml"],
    accept: ".yaml,.yml,application/yaml,text/yaml",
  },
  draw: {
    sourceLabel: "draw JSON 文件",
    dialogTitle: "选择 draw 拓扑 JSON 文件",
    filterName: "draw 拓扑 JSON",
    extensions: ["json"],
    accept: ".json,application/json",
  },
};

/** 浏览器开发环境的文件选择兜底；桌面端仍走 Tauri open 对话框 + 后端读文件 */
function pickTextFileInBrowser(accept: string): Promise<{ name: string; text: string } | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.style.display = "none";
    let settled = false;
    let focusTimer: number | null = null;

    const cleanup = () => {
      settled = true;
      if (focusTimer !== null) window.clearTimeout(focusTimer);
      window.removeEventListener("focus", handleFocus);
      input.remove();
    };
    const finish = (value: { name: string; text: string } | null) => {
      if (settled) return;
      cleanup();
      resolve(value);
    };
    const handleFocus = () => {
      // 部分浏览器取消文件选择不会触发 cancel 事件，用窗口重新聚焦兜底判断
      focusTimer = window.setTimeout(() => {
        if (!settled && !input.files?.length) finish(null);
      }, 400);
    };

    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) {
        finish(null);
        return;
      }
      file
        .text()
        .then((text) => finish({ name: file.name, text }))
        .catch(() => finish(null));
    });
    input.addEventListener("cancel", () => finish(null));
    window.addEventListener("focus", handleFocus, { once: true });
    document.body.appendChild(input);
    input.click();
  });
}

const EXPORT_FILE_META: Record<
  AgentConfigExportFormat,
  {
    actionLabel: string;
    dialogTitle: string;
    fileNameSuffix: string;
    filterName: string;
    extensions: string[];
    mime: string;
  }
> = {
  json: {
    actionLabel: "配置 JSON",
    dialogTitle: "导出智能体配置",
    fileNameSuffix: "json",
    filterName: "JSON 配置",
    extensions: ["json"],
    mime: "application/json;charset=utf-8",
  },
  yaml: {
    actionLabel: "配置 YAML",
    dialogTitle: "导出 YAML 配置",
    fileNameSuffix: "yaml",
    filterName: "YAML 配置",
    extensions: ["yaml", "yml"],
    mime: "application/yaml;charset=utf-8",
  },
  draw: {
    actionLabel: "draw 拓扑 JSON",
    dialogTitle: "导出 draw 拓扑 JSON",
    fileNameSuffix: "draw.json",
    filterName: "draw 拓扑 JSON",
    extensions: ["json"],
    mime: "application/json;charset=utf-8",
  },
};

/** 导出文件名主干：优先用 appName，去掉 Windows 文件名非法字符 */
function exportFileBaseName(agentId: string, config: AgentConfigData | null): string {
  const raw = (config?.appName ?? "").trim() || agentId.trim() || "agent-config";
  const safe = raw
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, "_")
    .replace(/^\.+|\.+$/g, "");
  return safe || "agent-config";
}

/** 浏览器开发环境下的兜底下载；桌面端仍走保存对话框 + 后端写文件 */
function downloadTextInBrowser(fileName: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const AGENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** YAML 只读配置的敏感字段占位（Base URL、模型名称） */
const MASKED_VALUE = "【已脱敏】";
/** 隐藏提示词的脱敏占位：与后端/高级编辑器保持一致，保存时由后端回填真实提示词 */
const MASKED_INSTRUCTION = "【提示词已脱敏】";

function isMaskedInstruction(value?: string | null): boolean {
  return (value ?? "").trim() === MASKED_INSTRUCTION;
}

/** 新建配置的初始高级配置：一个入口子智能体 + 一条顺序工作流 */
function newAdvancedTemplate(): Pick<NonNullable<AgentConfigData["module"]>, "agents" | "agentWorkflows" | "runner"> {
  return {
    agents: [{ name: "mainAgent", description: "", instruction: "", outputKey: "" }],
    agentWorkflows: [
      {
        type: "sequential",
        name: "mainWorkflow",
        description: "",
        maxIterations: 3,
        subAgents: ["mainAgent"],
      },
    ],
    runner: { agentName: "mainAgent", pluginNameList: [] },
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 新建配置时自动分配下一个纯数字 ID：现有最大数字 ID + 1，无数字 ID 时从 100001 开始 */
function nextAgentIdFrom(summaries: AgentConfigSummary[]): string {
  let max = BigInt(100000);
  for (const item of summaries) {
    const id = (item.agentId ?? "").trim();
    if (/^\d+$/.test(id)) {
      const numeric = BigInt(id);
      if (numeric > max) max = numeric;
    }
  }
  return (max + BigInt(1)).toString();
}

function cloneConfig<T>(config: T): T {
  return JSON.parse(JSON.stringify(config)) as T;
}

/** 左侧智能体列表条目的悬浮卡片内容：名称 + ID + 描述，替代原生 title 的系统黄框 */
function summaryCardContent(item: AgentConfigSummary): HoverCardContent {
  const desc = (item.agentDesc ?? "").trim();
  return {
    icon: "sparkle",
    title: item.agentName || item.agentId,
    subtitle: item.agentName ? item.agentId : undefined,
    desc: desc || undefined,
  };
}

/** 忽略 undefined 字段的深度比较：用于判断 MCP / 技能列表是否相对后端基线有修改 */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => deepEqual(item, b[index]));
  }
  const aObj = a as Record<string, unknown>;
  const bObj = b as Record<string, unknown>;
  const aKeys = Object.keys(aObj).filter((key) => aObj[key] !== undefined);
  const bKeys = Object.keys(bObj).filter((key) => bObj[key] !== undefined);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every(
    (key) => Object.prototype.hasOwnProperty.call(bObj, key) && deepEqual(aObj[key], bObj[key]),
  );
}

/** 新建配置的初始模板：一个入口子智能体 + 一条顺序工作流 */
function newAgentTemplate(): AgentConfigData {
  return {
    isEnabled: true,
    appName: "",
    agent: { agentId: "", agentName: "", agentDesc: "" },
    module: {
      aiApi: {
        baseUrl: "http://127.0.0.1:7864",
        apiKey: null,
        completionsPath: "v1/chat/completions",
        embeddingsPath: "v1/embeddings",
      },
      chatModel: { model: "", toolMcpList: [], skillList: [] },
      ...newAdvancedTemplate(),
    },
  };
}

function isLocalTool(tool: AgentToolMcp | null | undefined): boolean {
  return Boolean(tool && tool.local && typeof tool.local.name === "string" && tool.local.name.trim());
}

function localToolName(tool: AgentToolMcp): string {
  return tool.local?.name?.trim() ?? "";
}

function statusMeta(status?: string | null): { label: string; tone: "ok" | "danger" | "muted" } {
  switch (status) {
    case "READY":
      return { label: "已生效", tone: "ok" };
    case "FAILED":
      return { label: "装配失败", tone: "danger" };
    case "DISABLED":
      return { label: "已禁用", tone: "muted" };
    case "NOT_LOADED":
      return { label: "未加载", tone: "muted" };
    default:
      return { label: status || "未知", tone: "muted" };
  }
}

/** 选项开关：整行可点，右侧玻璃质感滑块，与设置页 ToggleRow 保持同一套视觉 */
function ToggleSwitchRow({
  title,
  desc,
  checked,
  onChange,
  disabled = false,
}: {
  title: string;
  desc: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={cx(
        "flex w-full items-start gap-4 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3 text-left transition-colors",
        disabled ? "cursor-not-allowed opacity-55" : "hover:bg-[var(--card-bg)]",
      )}
      onClick={() => {
        if (!disabled) onChange(!checked);
      }}
      role="switch"
      aria-checked={checked}
      aria-disabled={disabled}
      disabled={disabled}
      title={disabled ? "正在切换启用状态…" : checked ? "点击禁用该智能体" : "点击启用该智能体"}
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[12.5px] font-semibold text-ink">{title}</span>
        <span className="mt-0.5 block text-[11px] leading-relaxed text-faint">{desc}</span>
      </span>
      <span
        className={cx(
          "relative mt-0.5 h-[22px] w-[38px] shrink-0 rounded-full border transition-colors",
          checked
            ? "border-[color-mix(in_srgb,var(--accent)_60%,transparent)] bg-[var(--accent)]"
            : "border-line-strong bg-[var(--inset)]",
        )}
      >
        <span
          className={cx(
            "absolute top-1/2 h-[16px] w-[16px] -translate-y-1/2 rounded-full transition-all",
            checked
              ? "left-[19px] bg-[var(--accent-contrast)] shadow-[0_1px_3px_rgba(0,0,0,0.28)]"
              : "left-[2px] bg-[var(--text-faint)]",
          )}
        />
      </span>
    </button>
  );
}

function Field({
  label,
  hint,
  className,
  children,
}: {
  label: string;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <label className={cx("block", className)}>
      <span className="mb-1 block text-[11.5px] font-medium text-dim">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[10.5px] leading-relaxed text-faint">{hint}</span>}
    </label>
  );
}

export function AgentConfigPanel({ onBack, onChanged, onNotify, onOpenModelConfig }: Props) {
  const [summaries, setSummaries] = useState<AgentConfigSummary[]>([]);
  const [options, setOptions] = useState<AgentConfigOptions>({
    localMcpServices: [],
    pluginNames: [],
  });
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [isNew, setIsNew] = useState(false);
  const [newAgentId, setNewAgentId] = useState("");
  /** 新建草稿时选择继承的已有智能体（带入提示词与高级配置） */
  const [inheritSourceId, setInheritSourceId] = useState("");
  const [inheritInfo, setInheritInfo] = useState<{
    id: string;
    name: string;
    promptHidden: boolean;
  } | null>(null);
  const [inheriting, setInheriting] = useState(false);
  const [detail, setDetail] = useState<AgentConfigDetail | null>(null);
  const [config, setConfig] = useState<AgentConfigData | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [showKey, setShowKey] = useState(false);
  /** 模型来源模式：从模型供应商库选择 / 手动填写 */
  const [modelMode, setModelMode] = useState<"library" | "manual">("manual");
  const [modelProviders, setModelProviders] = useState<AgentModelProvider[]>([]);
  const [modelProvidersLoading, setModelProvidersLoading] = useState(false);
  const [modelProvidersLoaded, setModelProvidersLoaded] = useState(false);
  const [modelProvidersError, setModelProvidersError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabKey>("basic");
  /** 顶部标签切换时下方内容的滑入方向：forward 从右侧进，backward 从左侧进，none 不播放 */
  const [tabSlide, setTabSlide] = useState<"none" | "forward" | "backward">("none");
  const [toolSearch, setToolSearch] = useState("");
  const [dirty, setDirty] = useState(false);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [saving, setSaving] = useState(false);
  const [applying, setApplying] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportMenu, setExportMenu] = useState<{ x: number; y: number } | null>(null);
  const [importing, setImporting] = useState(false);
  const [importMenu, setImportMenu] = useState<{ x: number; y: number } | null>(null);
  const [deleting, setDeleting] = useState(false);
  /** 删除自定义智能体的二次确认：记录目标与打开时的未保存状态，确认后执行删除 */
  const [deleteConfirm, setDeleteConfirm] = useState<{
    agentId: string;
    agentName: string;
    revision: number | null;
    dirty: boolean;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 放弃未保存修改的确认弹窗：记录待执行动作，用户确认后才真正丢弃修改并继续 */
  const [discardConfirm, setDiscardConfirm] = useState<{
    message: string;
    confirmText: string;
    action: () => void;
  } | null>(null);
  /** 内置 MCP 工具栏悬浮提示：使用 fixed 浮层避免被滚动容器裁切 */
  const [hoverTool, setHoverTool] = useState<{
    service: McpServiceOption;
    left: number;
    top: number;
    above: boolean;
  } | null>(null);
  const mountedRef = useRef(true);
  /** 继承来源异步读取的请求序号：切换配置/新草稿/导入时递增，丢弃过期响应 */
  const inheritRequestRef = useRef(0);
  /** 模型供应商列表异步读取的请求序号：避免切换页签/卸载后的过期响应覆盖状态 */
  const modelProviderRequestRef = useRef(0);

  function resetInheritance() {
    inheritRequestRef.current += 1;
    setInheritSourceId("");
    setInheritInfo(null);
    setInheriting(false);
  }
  /** 读取独立模型供应商库的主表与子表模型；供模型接入页签快速选择 */
  async function loadModelProviders() {
    const requestId = ++modelProviderRequestRef.current;
    setModelProvidersLoading(true);
    setModelProvidersError(null);
    try {
      const list = await listAgentModelProviders();
      if (!mountedRef.current || modelProviderRequestRef.current !== requestId) return;
      setModelProviders(list);
      setModelProvidersLoaded(true);
    } catch (e) {
      if (!mountedRef.current || modelProviderRequestRef.current !== requestId) return;
      setModelProvidersError("读取模型供应商失败：" + errorText(e));
    } finally {
      if (mountedRef.current && modelProviderRequestRef.current === requestId) {
        setModelProvidersLoading(false);
      }
    }
  }
  /** 左侧智能体条目的悬浮卡片（通用毛玻璃悬浮卡），替代原生 title 系统提示 */
  const summaryCard = useHoverCard();
  /** YAML 文件声明的基础配置只读（模型/提示词/工作流等），但允许自定义展示名称、启用状态、MCP 与技能 */
  const readOnly = !isNew && detail?.source === "YAML";
  /** YAML 的 Base URL 详情返回脱敏占位，前端按与 API Key 相同的「已配置」占位方式展示 */
  const baseUrlConfigured = Boolean((detail?.config?.module?.aiApi?.baseUrl ?? "").trim());

  function showToolHover(service: McpServiceOption, target: HTMLElement) {
    const rect = target.getBoundingClientRect();
    const width = Math.min(320, window.innerWidth - 24);
    const gap = 8;
    const margin = 12;
    const left = Math.min(Math.max(margin, rect.left), Math.max(margin, window.innerWidth - width - margin));
    const spaceBelow = window.innerHeight - rect.bottom;
    const above = spaceBelow < 200 && rect.top > 220;
    setHoverTool({ service, left, top: above ? rect.top - gap : rect.bottom + gap, above });
  }

  useEffect(() => {
    if (!hoverTool) return;
    const close = () => setHoverTool(null);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [hoverTool]);

  useEffect(() => {
    mountedRef.current = true;
    void (async () => {
      setLoadingList(true);
      try {
        const list = await listAgentConfigs();
        if (!mountedRef.current) return;
        setSummaries(list);
        if (list.length > 0) {
          await loadDetail(list[0].agentId);
        }
      } catch (e) {
        if (mountedRef.current) setError("读取配置列表失败：" + errorText(e));
      } finally {
        if (mountedRef.current) setLoadingList(false);
      }
    })();
    void (async () => {
      try {
        const opts = await getAgentConfigOptions();
        if (mountedRef.current) {
          setOptions(opts);
          setOptionsError(null);
        }
      } catch (e) {
        if (mountedRef.current) setOptionsError("读取可选工具失败：" + errorText(e));
      }
    })();
    void loadModelProviders();
    return () => {
      mountedRef.current = false;
    };
    // 仅首次进入配置页时拉取一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (tab === "model") void loadModelProviders();
    // 每次进入「模型接入」时同步最新的模型供应商库；切换页签不会清空表单其他状态
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  /**
   * 有未保存修改时先弹应用内毛玻璃确认框，确认后才执行动作；没有修改则直接执行。
   * 替代原生 window.confirm：原生对话框无法套用毛玻璃材质，视觉上和整个应用割裂。
   */
  function runAfterDiscardConfirm(
    action: () => void,
    options?: { message?: string; confirmText?: string },
  ) {
    if (!dirty) {
      action();
      return;
    }
    setDiscardConfirm({
      message: options?.message ?? "当前修改尚未保存，确定放弃这些修改吗？",
      confirmText: options?.confirmText ?? "放弃修改",
      action,
    });
  }

  function applyDetail(next: AgentConfigDetail, preserveTab = false) {
    setDetail(next);
    const nextConfig = cloneConfig(next.config ?? {});
    setConfig(nextConfig);
    setModelMode(nextConfig.module?.aiApi?.modelProviderId != null ? "library" : "manual");
    setApiKey("");
    setClearApiKey(false);
    setShowKey(false);
    resetInheritance();
    if (!preserveTab) setTab("basic");
    setError(null);
    setDirty(false);
  }

  async function loadDetail(agentId: string) {
    setLoadingDetail(true);
    setError(null);
    try {
      const next = await getAgentConfig(agentId);
      if (!mountedRef.current) return;
      applyDetail(next);
      setIsNew(false);
      setSelectedId(agentId);
      setNewAgentId("");
    } catch (e) {
      if (mountedRef.current) {
        setError("读取配置详情失败：" + errorText(e));
        onNotify("读取配置详情失败：" + errorText(e));
      }
    } finally {
      if (mountedRef.current) setLoadingDetail(false);
    }
  }

  function selectAgent(agentId: string) {
    if (deleting) return;
    if (!isNew && agentId === selectedId) return;
    runAfterDiscardConfirm(() => void loadDetail(agentId));
  }

  function startNew() {
    if (deleting) return;
    runAfterDiscardConfirm(() => {
      setSelectedId("");
      setIsNew(true);
      setNewAgentId(nextAgentIdFrom(summaries));
      setDetail(null);
      setConfig(newAgentTemplate());
      // 模型供应商库非空时新建配置默认走「从模型供应商选择」，否则回退到手动填写
      setModelMode(modelProviders.length > 0 ? "library" : "manual");
      setApiKey("");
      setClearApiKey(false);
      setShowKey(false);
      resetInheritance();
      setTab("basic");
      setError(null);
      setDirty(false);
    });
  }

  function handleBack() {
    if (deleting) return;
    runAfterDiscardConfirm(onBack);
  }

  async function refreshSummaries() {
    try {
      const list = await listAgentConfigs();
      if (mountedRef.current) setSummaries(list);
    } catch {
      // 列表刷新失败不覆盖表单已有状态，下次进入页面会重新读取
    }
  }

  function updateConfig(updater: (prev: AgentConfigData) => AgentConfigData) {
    setConfig((prev) => (prev ? updater(prev) : prev));
    setDirty(true);
  }

  function updateModule(updater: (prev: AgentConfigModule) => AgentConfigModule) {
    updateConfig((prev) => ({ ...prev, module: updater(prev.module ?? {}) }));
  }

  /**
   * 新建草稿时继承已有智能体：只复制系统提示词与高级配置（子智能体、工作流、Runner），
   * 基础信息、模型接入、MCP 与技能保持当前草稿内容。
   * YAML 或提示词已隐藏的来源只放入脱敏占位；保存时把来源 ID 交给后端，由后端回填真实提示词。
   */
  async function handleInheritSourceChange(nextSourceId: string) {
    if (!isNew || !config || inheriting || saving || applying) return;
    if (!nextSourceId) {
      if (!inheritSourceId && !inheritInfo) return;
      const blank = cloneConfig(newAdvancedTemplate());
      updateModule((module) => ({
        ...module,
        agents: blank.agents,
        agentWorkflows: blank.agentWorkflows,
        runner: blank.runner,
      }));
      resetInheritance();
      setError(null);
      onNotify("已取消继承，高级配置已恢复为空白模板");
      return;
    }
    if (nextSourceId === inheritSourceId) return;
    const requestId = ++inheritRequestRef.current;
    setInheriting(true);
    setError(null);
    try {
      const source = await getAgentConfig(nextSourceId);
      if (!mountedRef.current || inheritRequestRef.current !== requestId) return;
      const sourceModule = source.config?.module;
      if (!sourceModule) {
        setInheriting(false);
        setError("继承失败：来源智能体缺少可继承的高级配置");
        onNotify("继承失败：来源智能体缺少可继承的高级配置");
        return;
      }
      const sourceIsYaml = source.source === "YAML";
      // 逐个子智能体继承：来源中被隐藏的提示词只放脱敏占位并标记隐藏；用户自己新增的可见提示词保持明文
      const nextAgents: AgentSubAgentConfig[] = cloneConfig(sourceModule.agents ?? []).map((agent) => {
        if (sourceIsYaml || Boolean(agent.promptHidden) || isMaskedInstruction(agent.instruction)) {
          return { ...agent, instruction: MASKED_INSTRUCTION, promptHidden: true };
        }
        return { ...agent, promptHidden: false };
      });
      const nextWorkflows: AgentWorkflowConfig[] = cloneConfig(sourceModule.agentWorkflows ?? []);
      const nextRunner = sourceModule.runner
        ? cloneConfig(sourceModule.runner)
        : { agentName: nextAgents[0]?.name ?? "mainAgent", pluginNameList: [] };
      updateModule((module) => ({
        ...module,
        agents: nextAgents,
        agentWorkflows: nextWorkflows,
        runner: nextRunner,
      }));
      const displayName = (source.agentName ?? "").trim() || source.agentId || nextSourceId;
      const hiddenCount = nextAgents.filter((agent) => Boolean(agent.promptHidden)).length;
      setInheritSourceId(nextSourceId);
      setInheritInfo({ id: source.agentId ?? nextSourceId, name: displayName, promptHidden: hiddenCount > 0 });
      setInheriting(false);
      onNotify(
        hiddenCount > 0
          ? `已继承「${displayName}」的高级配置与 ${hiddenCount} 个隐藏提示词${
              nextAgents.length > hiddenCount ? `、${nextAgents.length - hiddenCount} 个可见提示词` : ""
            }（隐藏提示词不会显示在页面），请继续填写基础信息与模型接入`
          : `已继承「${displayName}」的提示词与高级配置，请继续填写基础信息与模型接入`,
      );
    } catch (e) {
      if (!mountedRef.current || inheritRequestRef.current !== requestId) return;
      const message = errorText(e);
      setInheriting(false);
      setError("读取继承来源失败：" + message);
      onNotify("继承失败：" + message);
    }
  }

  function updateAiApi(patch: Partial<AgentAiApi>) {
    updateModule((module) => ({
      ...module,
      aiApi: { ...(module.aiApi ?? {}), ...patch },
    }));
  }

  function updateChatModel(patch: Partial<AgentChatModel>) {
    updateModule((module) => ({
      ...module,
      chatModel: { ...(module.chatModel ?? {}), ...patch },
    }));
  }

  /** 校验模型库模式是否已选择主表与模型 ID；列表未加载成功时仅做非空校验，由后端最终裁决 */
  function validateLibraryBinding(data: AgentConfigData): string | null {
    if (modelMode !== "library") return null;
    const providerId = data.module?.aiApi?.modelProviderId;
    if (providerId == null) return "请选择模型供应商";
    const model = (data.module?.chatModel?.model ?? "").trim();
    if (!model) return "请选择模型 ID";
    if (modelProvidersLoaded) {
      const provider = modelProviders.find((item) => item.id === providerId);
      if (!provider) return "所选模型供应商已不存在，请重新选择，或在「模型供应商」页刷新后重试";
      if (!provider.models.includes(model)) return "所选模型 ID 不在该模型供应商中，请重新选择";
    }
    return null;
  }

  /** 切换模型来源模式；绑定关系只在保存时落库，解除引用时清空手动密钥输入状态 */
  function handleModelModeChange(next: "library" | "manual") {
    if (!config || next === modelMode) return;
    if (next === "manual") {
      setModelMode("manual");
      setApiKey("");
      setClearApiKey(false);
      setShowKey(false);
      updateAiApi({ modelProviderId: null });
      return;
    }
    setModelMode("library");
    setApiKey("");
    setClearApiKey(false);
    setShowKey(false);
    if (config.module?.aiApi?.modelProviderId != null) {
      updateAiApi({ modelProviderId: null });
    } else {
      setDirty(true);
    }
    setError(null);
  }

  /** 模型库模式：选择主表配置，自动带出 URL / 路径并尽量保留或自动选中子表模型 */
  function handleSelectModelProvider(value: string) {
    if (!config) return;
    if (!value) {
      updateAiApi({ modelProviderId: null });
      setError(null);
      return;
    }
    const providerId = Number(value);
    const provider = modelProviders.find((item) => item.id === providerId);
    if (!provider) return;
    const currentModel = (config.module?.chatModel?.model ?? "").trim();
    const nextModel = provider.models.includes(currentModel)
      ? currentModel
      : (provider.models[0] ?? "");
    updateModule((module) => ({
      ...module,
      aiApi: {
        ...(module.aiApi ?? {}),
        modelProviderId: provider.id,
        baseUrl: provider.baseUrl,
        apiKey: null,
        completionsPath: provider.completionsPath,
        embeddingsPath: provider.embeddingsPath,
      },
      chatModel: { ...(module.chatModel ?? {}), model: nextModel },
    }));
    setApiKey("");
    setClearApiKey(false);
    setShowKey(false);
    setError(null);
  }

  /** 模型库模式：在同一主表下切换模型 ID */
  function handleSelectLibraryModel(value: string) {
    updateChatModel({ model: value });
    setError(null);
  }

  function switchTab(next: TabKey) {
    if (next === tab || !config) return;
    setHoverTool(null);
    if (prefersReducedMotion()) {
      setTabSlide("none");
    } else {
      // 按标签从左到右的排列决定滑入方向：往右切内容从右边进，往左切从左边进
      const fromIndex = TABS.findIndex((item) => item.key === tab);
      const toIndex = TABS.findIndex((item) => item.key === next);
      setTabSlide(toIndex >= fromIndex ? "forward" : "backward");
    }
    setTab(next);
  }

  function resolveConfigForSave(): AgentConfigData {
    if (!config) throw new Error("配置尚未加载");
    return config;
  }

  async function handleSaveYamlCustom() {
    if (!config || !selectedId || saving || applying || toggling) return;
    const nextName = (config.agent?.agentName ?? "").trim();
    if (!nextName) {
      setError("智能体名称不能为空");
      return;
    }
    const baselineAiApi = detail?.config?.module?.aiApi;
    const baselineChat = detail?.config?.module?.chatModel;
    const nextAiApi = config.module?.aiApi;
    const nextChat = config.module?.chatModel;
    const baselineProviderId = baselineAiApi?.modelProviderId ?? null;
    const nextProviderId = nextAiApi?.modelProviderId ?? null;
    const usingLibrary = modelMode === "library";
    /** 基线是否已绑定模型库：绑定态智能体表不保存密钥副本 */
    const storedKeyBefore = Boolean(detail?.apiKeySet) && baselineProviderId === null;

    if (usingLibrary) {
      const bindingError = validateLibraryBinding(config);
      if (bindingError) {
        setError(bindingError);
        onNotify("无法保存：" + bindingError);
        return;
      }
    }

    const nextTools = nextChat?.toolMcpList ?? [];
    const nextSkills = nextChat?.skillList ?? [];
    const nameChanged = nextName !== (detail?.agentName ?? "").trim();
    const toolsChanged = !deepEqual(baselineChat?.toolMcpList ?? [], nextTools);
    const skillsChanged = !deepEqual(baselineChat?.skillList ?? [], nextSkills);

    const nextBaseUrl = (nextAiApi?.baseUrl ?? "").trim();
    const baselineBaseUrl = (baselineAiApi?.baseUrl ?? "").trim();
    const baseUrlChanged =
      !usingLibrary &&
      Boolean(nextBaseUrl) &&
      nextBaseUrl !== MASKED_VALUE &&
      !deepEqual(nextBaseUrl, baselineBaseUrl);

    const nextCompletionsPath = nextAiApi?.completionsPath ?? "";
    const completionsChanged =
      !usingLibrary && nextCompletionsPath !== (baselineAiApi?.completionsPath ?? "");

    const nextEmbeddingsPath = nextAiApi?.embeddingsPath ?? "";
    const embeddingsChanged =
      !usingLibrary && nextEmbeddingsPath !== (baselineAiApi?.embeddingsPath ?? "");

    const nextModel = (nextChat?.model ?? "").trim();
    const baselineModel = (baselineChat?.model ?? "").trim();
    const modelChanged = !deepEqual(nextModel, baselineModel);

    const newApiKey = apiKey.trim();
    const keyChanged = !usingLibrary && Boolean(newApiKey);
    const clearKeyChanged = !usingLibrary && clearApiKey && storedKeyBefore;
    const clearProviderChanged = !usingLibrary && baselineProviderId !== null;
    const providerChanged = usingLibrary && nextProviderId !== baselineProviderId;
    const modelAccessChanged = usingLibrary
      ? providerChanged || modelChanged
      : baseUrlChanged ||
        completionsChanged ||
        embeddingsChanged ||
        modelChanged ||
        keyChanged ||
        clearKeyChanged ||
        clearProviderChanged;

    if (!nameChanged && !toolsChanged && !skillsChanged && !modelAccessChanged) {
      setError("没有需要保存的修改");
      return;
    }
    if (clearProviderChanged && Boolean(config.isEnabled) && !keyChanged) {
      const message = "解除模型供应商引用后需要重新填写 API Key";
      setError(message);
      onNotify("无法保存：" + message);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const updated = await saveAgentCustomConfig(selectedId, {
        agentName: nextName,
        baseUrl: usingLibrary ? null : baseUrlChanged ? nextBaseUrl : null,
        apiKey: usingLibrary ? null : keyChanged ? newApiKey : null,
        clearApiKey: clearKeyChanged ? true : null,
        completionsPath: usingLibrary ? null : completionsChanged ? nextCompletionsPath : null,
        embeddingsPath: usingLibrary ? null : embeddingsChanged ? nextEmbeddingsPath : null,
        model: usingLibrary ? nextModel : modelChanged ? nextModel : null,
        modelProviderId: usingLibrary ? nextProviderId : null,
        clearModelProvider: clearProviderChanged ? true : null,
        toolMcpList: nextTools,
        skillList: nextSkills,
        expectedRevision: detail?.revision ?? null,
      });
      if (!mountedRef.current) return;
      applyDetail(updated, true);
      await refreshSummaries();
      onNotify("YAML 智能体自定义配置已保存并生效");
      onChanged(updated.agentId ?? selectedId, updated.revision ?? null);
    } catch (e) {
      if (!mountedRef.current) return;
      const message = errorText(e);
      setError(message);
      await refreshSummaries();
      onNotify("保存自定义配置失败：" + message);
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }

  async function handleSave() {
    if (!config || saving || applying) return;
    if (readOnly) {
      await handleSaveYamlCustom();
      return;
    }
    const finalConfig = resolveConfigForSave();

    const agentId = (isNew ? newAgentId : selectedId).trim();
    if (!agentId) {
      setError("请填写智能体 ID");
      return;
    }
    if (!AGENT_ID_PATTERN.test(agentId)) {
      setError("智能体 ID 只能包含字母、数字、下划线或短横线，长度 1~64");
      return;
    }

    const mergedConfig: AgentConfigData = {
      ...finalConfig,
      agent: {
        ...(finalConfig.agent ?? {}),
        agentId,
        agentName: finalConfig.agent?.agentName ?? "",
        agentDesc: finalConfig.agent?.agentDesc ?? "",
      },
    };

    const libraryBindingError = validateLibraryBinding(mergedConfig);
    if (libraryBindingError) {
      setError(libraryBindingError);
      onNotify("无法保存：" + libraryBindingError);
      return;
    }

    // 原绑定模型库的配置切换到手动填写：数据库里没有密钥副本，启用态必须重新填写
    const baselineProviderId = detail?.config?.module?.aiApi?.modelProviderId ?? null;
    const manualAfterLibrary =
      baselineProviderId !== null && mergedConfig.module?.aiApi?.modelProviderId == null;
    if (manualAfterLibrary && Boolean(mergedConfig.isEnabled) && !apiKey.trim() && !clearApiKey) {
      const message = "解除模型供应商引用后需要重新填写 API Key";
      setError(message);
      onNotify("无法保存：" + message);
      return;
    }

    const connectionIssues = collectAgentConnectionIssues(mergedConfig);
    if (connectionIssues.length > 0) {
      const message = formatAgentConnectionIssues(connectionIssues);
      setError(message);
      onNotify("无法保存：" + message);
      return;
    }

    // 继承自 YAML/隐藏提示词来源：草稿里仅保留脱敏占位，传来源 ID 让后端回填真实提示词并记住提示词隐藏
    const inheritFromAgentId =
      isNew &&
      inheritInfo?.promptHidden &&
      (mergedConfig.module?.agents ?? []).some((agent) => isMaskedInstruction(agent.instruction))
        ? inheritInfo.id
        : null;

    setSaving(true);
    setError(null);
    try {
      const saved = await saveAgentConfig(agentId, {
        config: mergedConfig,
        // 绑定模型库时密钥只保存到主表，不向智能体表写入手动密钥
        apiKey: modelMode === "library" ? null : apiKey.trim() ? apiKey.trim() : null,
        clearApiKey: modelMode === "library" ? false : clearApiKey,
        expectedRevision: isNew ? null : (detail?.revision ?? null),
        inheritFromAgentId,
      });
      if (!mountedRef.current) return;
      setSelectedId(agentId);
      setIsNew(false);
      setNewAgentId("");
      applyDetail(saved, true);
      await refreshSummaries();
      onNotify("智能体配置已保存并生效");
      onChanged(saved.agentId ?? agentId, saved.revision ?? null);
    } catch (e) {
      if (!mountedRef.current) return;
      const message = errorText(e);
      setError(message);
      onNotify("保存配置失败：" + message);
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }

  function handleApply() {
    if (!selectedId || isNew || applying || saving || readOnly) return;
    runAfterDiscardConfirm(() => void applySavedConfig());
  }

  async function applySavedConfig() {
    if (!selectedId) return;
    setApplying(true);
    setError(null);
    try {
      const applied = await applyAgentConfig(selectedId);
      if (!mountedRef.current) return;
      applyDetail(applied);
      await refreshSummaries();
      onNotify("已重新应用保存的配置");
      onChanged(applied.agentId ?? selectedId, applied.revision ?? null);
    } catch (e) {
      if (!mountedRef.current) return;
      const message = errorText(e);
      setError(message);
      await refreshSummaries();
      onNotify("重新应用配置失败：" + message);
    } finally {
      if (mountedRef.current) setApplying(false);
    }
  }

  /** 启用开关：自定义配置仅更新表单待保存；YAML 只读配置直接调用后端启停接口并立即热更新 */
  async function handleToggleEnabled(next: boolean) {
    if (!readOnly) {
      updateConfig((prev) => ({ ...prev, isEnabled: next }));
      return;
    }
    if (!selectedId || toggling || saving || applying) return;
    runAfterDiscardConfirm(() => void applyToggleEnabled(next), {
      message: "当前自定义修改尚未保存，切换启用状态会放弃这些修改，确定继续吗？",
      confirmText: "放弃并切换",
    });
  }

  async function applyToggleEnabled(next: boolean) {
    if (!selectedId || toggling || saving || applying) return;
    setToggling(true);
    setError(null);
    try {
      const updated = await setAgentConfigEnabled(selectedId, {
        enabled: next,
        expectedRevision: detail?.revision ?? null,
      });
      if (!mountedRef.current) return;
      applyDetail(updated);
      await refreshSummaries();
      onNotify(next ? "已启用智能体并生效" : "已禁用智能体并释放运行实例");
      onChanged(updated.agentId ?? selectedId, updated.revision ?? null);
    } catch (e) {
      if (!mountedRef.current) return;
      const message = errorText(e);
      setError(message);
      await refreshSummaries();
      onNotify("切换启用状态失败：" + message);
    } finally {
      if (mountedRef.current) setToggling(false);
    }
  }

  /** 打开删除确认：仅已保存的自定义智能体可删除（YAML 配置由文件维护，不提供删除） */
  function openDeleteConfirm() {
    if (isNew || !detail || readOnly || !selectedId || deleting || saving || applying || toggling || loadingDetail || exporting || importing) {
      return;
    }
    setExportMenu(null);
    setImportMenu(null);
    setDeleteConfirm({
      agentId: selectedId,
      agentName: (detail.agentName ?? "").trim() || (detail.config?.agent?.agentName ?? "").trim() || selectedId,
      revision: detail.revision ?? null,
      dirty,
    });
  }

  /** 确认删除：后端逻辑删除并释放运行实例；成功后刷新列表并自动选中相邻配置，列表为空则回到空状态 */
  async function handleDeleteConfirm() {
    const target = deleteConfirm;
    if (!target || deleting) return;
    setDeleting(true);
    setError(null);
    try {
      await deleteAgentConfig(target.agentId, target.revision);
      if (!mountedRef.current) return;
      let list: AgentConfigSummary[];
      try {
        list = await listAgentConfigs();
      } catch {
        list = summaries.filter((item) => item.agentId !== target.agentId);
      }
      if (!mountedRef.current) return;
      const previousIndex = summaries.findIndex((item) => item.agentId === target.agentId);
      setSummaries(list);
      setDeleteConfirm(null);
      onChanged(target.agentId, null);
      onNotify(`已删除自定义智能体「${target.agentName}」并释放运行实例`);
      if (list.length === 0) {
        setSelectedId("");
        setIsNew(false);
        setNewAgentId("");
        setDetail(null);
        setConfig(null);
        setApiKey("");
        setClearApiKey(false);
        setShowKey(false);
        setTab("basic");
        setDirty(false);
        setError(null);
        setModelMode("manual");
        return;
      }
      const nextConfig = list[Math.min(Math.max(previousIndex, 0), list.length - 1)];
      // 先清掉已删除智能体的旧表单，避免下一个详情读取失败时仍停留在已删除配置上
      setSelectedId("");
      setNewAgentId("");
      setDetail(null);
      setConfig(null);
      setApiKey("");
      setClearApiKey(false);
      setShowKey(false);
      setTab("basic");
      setDirty(false);
      await loadDetail(nextConfig.agentId);
    } catch (e) {
      if (!mountedRef.current) return;
      const message = errorText(e);
      setError(message);
      setDeleteConfirm(null);
      await refreshSummaries();
      onNotify("删除失败：" + message);
    } finally {
      if (mountedRef.current) setDeleting(false);
    }
  }

  /** 打开导出下拉：导出权威的已保存配置，有未保存修改时先要求保存，避免导出的内容与页面不一致 */
  function openExportMenu(anchor: HTMLElement) {
    if (isNew || !detail || !selectedId || exporting || importing) return;
    if (dirty) {
      onNotify("当前有未保存修改，请先保存后再导出");
      return;
    }
    const rect = anchor.getBoundingClientRect();
    // 菜单宽 208px，按按钮右边缘对齐，避免靠右的按钮把菜单顶出视口
    setImportMenu(null);
    setExportMenu({ x: rect.right - 208, y: rect.bottom + 8 });
  }

  async function handleExportSelect(actionId: string) {
    if (isNew || !detail || !selectedId || exporting) return;
    if (dirty) {
      onNotify("当前有未保存修改，请先保存后再导出");
      return;
    }
    if (actionId === "copyJson") {
      await handleCopyConfigJson();
      return;
    }
    if (actionId === "exportJson") {
      await handleExportConfigFile("json");
      return;
    }
    if (actionId === "exportYaml") {
      await handleExportConfigFile("yaml");
      return;
    }
    if (actionId === "exportDraw") {
      await handleExportConfigFile("draw");
    }
  }

  /** 复制配置：从后端取已保存配置的 JSON 文本写入剪贴板 */
  async function handleCopyConfigJson() {
    if (!selectedId || exporting) return;
    setExporting(true);
    try {
      const text = await exportAgentConfigText(selectedId, "json");
      await writeClipboardText(text);
      if (!mountedRef.current) return;
      onNotify("已复制智能体配置 JSON 到剪贴板");
    } catch (e) {
      if (!mountedRef.current) return;
      onNotify("复制配置失败：" + errorText(e));
    } finally {
      if (mountedRef.current) setExporting(false);
    }
  }

  /** 导出文件：桌面端弹保存对话框并由后端写入；浏览器开发环境用 Blob 下载兜底 */
  async function handleExportConfigFile(format: AgentConfigExportFormat) {
    if (!selectedId || exporting) return;
    const meta = EXPORT_FILE_META[format];
    const fileName = `${exportFileBaseName(selectedId, config)}.${meta.fileNameSuffix}`;
    setExporting(true);
    try {
      if (!("__TAURI_INTERNALS__" in window)) {
        const content = await exportAgentConfigText(selectedId, format);
        downloadTextInBrowser(fileName, content, meta.mime);
        if (mountedRef.current) onNotify(`已下载 ${meta.actionLabel}：${fileName}`);
        return;
      }
      const target = await save({
        title: meta.dialogTitle,
        defaultPath: fileName,
        filters: [{ name: meta.filterName, extensions: meta.extensions }],
      });
      if (!target) return;
      const written = await exportAgentConfigFile(selectedId, target, format);
      if (mountedRef.current) onNotify(`已导出 ${meta.actionLabel} → ${written}`);
    } catch (e) {
      if (!mountedRef.current) return;
      onNotify("导出失败：" + errorText(e));
    } finally {
      if (mountedRef.current) setExporting(false);
    }
  }

  /** 打开导入下拉：新建草稿与已保存配置都可用，YAML 只读智能体也可导入为新的自定义草稿 */
  function openImportMenu(anchor: HTMLElement) {
    if (importing || saving || applying || toggling || loadingDetail || loadingList) return;
    const rect = anchor.getBoundingClientRect();
    setExportMenu(null);
    setImportMenu({ x: rect.right - 208, y: rect.bottom + 8 });
  }

  async function handleImportSelect(actionId: string) {
    if (importing || saving || applying || toggling) return;
    if (actionId === "importClipboard") {
      await importFromClipboard();
      return;
    }
    if (actionId === "importJson") {
      await importFromFile("json");
      return;
    }
    if (actionId === "importYaml") {
      await importFromFile("yaml");
      return;
    }
    if (actionId === "importDraw") {
      await importFromFile("draw");
    }
  }

  /** 复制导入：读取剪贴板并自动识别 JSON 配置 / YAML 配置 / draw 拓扑 JSON */
  async function importFromClipboard() {
    setImporting(true);
    try {
      const text = await readClipboardText();
      if (!text || !text.trim()) {
        if (mountedRef.current) onNotify("剪贴板为空，请先复制要导入的配置");
        return;
      }
      const result = await importAgentConfigText(text, "auto");
      if (!mountedRef.current) return;
      applyImportResult(result, "剪贴板");
    } catch (e) {
      if (!mountedRef.current) return;
      onNotify("导入失败：" + errorText(e));
    } finally {
      if (mountedRef.current) setImporting(false);
    }
  }

  /** 文件导入：桌面端由 Tauri 选文件、后端读取；浏览器开发环境用 input[type=file] 读取文本后提交解析 */
  async function importFromFile(format: ImportFileFormat) {
    const meta = IMPORT_FILE_META[format];
    setImporting(true);
    try {
      let result: AgentConfigImportResult;
      if ("__TAURI_INTERNALS__" in window) {
        const picked = await open({
          multiple: false,
          title: meta.dialogTitle,
          filters: [{ name: meta.filterName, extensions: meta.extensions }],
        });
        if (!picked || typeof picked !== "string") return;
        result = await importAgentConfigFile(picked, format);
      } else {
        const picked = await pickTextFileInBrowser(meta.accept);
        if (!picked) return;
        result = await importAgentConfigText(picked.text, format);
      }
      if (!mountedRef.current) return;
      applyImportResult(result, meta.sourceLabel);
    } catch (e) {
      if (!mountedRef.current) return;
      onNotify("导入失败：" + errorText(e));
    } finally {
      if (mountedRef.current) setImporting(false);
    }
  }

  /**
   * 把后端解析结果应用到页面（只改表单，不直接落库）：
   * - 完整 JSON / YAML：同 ID 的可编辑配置覆盖当前表单，其余情况作为新的自定义草稿载入（ID 被占用时自动分配新 ID）；
   * - draw 拓扑：仅允许在可编辑表单合并，保留同名子智能体已有系统提示词，导出文件不包含提示词与密钥。
   */
  function applyImportResult(result: AgentConfigImportResult, sourceLabel: string) {
    if (result.format === "draw") {
      if (readOnly) {
        onNotify("当前智能体由 YAML 文件配置，拓扑只读；请先新建配置或切换到自定义智能体后再导入 draw JSON");
        return;
      }
      if (!config) return;
      if ((result.agents?.length ?? 0) === 0 && (result.agentWorkflows?.length ?? 0) === 0) {
        onNotify("导入内容中没有可用的 draw 拓扑节点");
        return;
      }
      const action = () => applyDrawTopology(result, sourceLabel);
      if (dirty) {
        setDiscardConfirm({
          message: "导入 draw 拓扑会覆盖当前未保存的子智能体、工作流与 Runner 配置，确定继续吗？",
          confirmText: "覆盖并导入",
          action,
        });
      } else {
        action();
      }
      return;
    }

    const importedConfig = result.config;
    if (!importedConfig) {
      onNotify("导入内容缺少智能体配置");
      return;
    }
    const importedId = (importedConfig.agent?.agentId ?? "").trim();
    const importIntoCurrent = !isNew && !readOnly && Boolean(selectedId) && importedId === selectedId;
    const action = () => {
      if (importIntoCurrent) {
        applyImportedConfigToCurrent(importedConfig, result.apiKey ?? "", sourceLabel);
      } else {
        applyImportedConfigAsNew(importedConfig, result.apiKey ?? "", importedId, sourceLabel);
      }
    };
    if (dirty) {
      setDiscardConfirm({
        message: importIntoCurrent
          ? "导入配置会覆盖当前未保存的修改，确定继续吗？"
          : "导入配置会放弃当前未保存的修改并创建新配置草稿，确定继续吗？",
        confirmText: "覆盖并导入",
        action,
      });
    } else {
      action();
    }
  }

  /** 完整配置导入到当前自定义智能体的表单（未保存），保存时沿用当前 selectedId 与版本号 */
  function applyImportedConfigToCurrent(
    importedConfig: AgentConfigData,
    importedApiKey: string,
    sourceLabel: string,
  ) {
    const next = cloneConfig(importedConfig);
    next.agent = { ...(next.agent ?? {}), agentId: selectedId };
    if (!next.module) next.module = {};
    setConfig(next);
    setModelMode(next.module.aiApi?.modelProviderId != null ? "library" : "manual");
    setApiKey(importedApiKey);
    setClearApiKey(false);
    setShowKey(false);
    resetInheritance();
    setTab("basic");
    setError(null);
    setDirty(true);
    const displayName = (next.agent.agentName ?? "").trim() || selectedId;
    onNotify(`导入成功（${sourceLabel}）：已载入当前表单（未保存）${displayName}，请检查后保存`);
  }

  /** 完整配置导入为新的自定义草稿（未保存）；导入 ID 为空或已被占用时分配新 ID */
  function applyImportedConfigAsNew(
    importedConfig: AgentConfigData,
    importedApiKey: string,
    importedId: string,
    sourceLabel: string,
  ) {
    const next = cloneConfig(importedConfig);
    const existingIds = new Set(
      summaries.map((item) => (item.agentId ?? "").trim()).filter(Boolean),
    );
    let id = importedId;
    let reassigned = false;
    if (!id || existingIds.has(id)) {
      reassigned = Boolean(importedId) && existingIds.has(importedId);
      id = nextAgentIdFrom(summaries);
    }
    next.agent = { ...(next.agent ?? {}), agentId: id };
    if (!next.module) next.module = {};
    setSelectedId("");
    setIsNew(true);
    setNewAgentId(id);
    setDetail(null);
    setConfig(next);
    setModelMode(next.module.aiApi?.modelProviderId != null ? "library" : "manual");
    setApiKey(importedApiKey);
    setClearApiKey(false);
    setShowKey(false);
    resetInheritance();
    setTab("basic");
    setError(null);
    setDirty(true);
    const idHint = reassigned
      ? `；原 ID ${importedId} 已被占用，已分配新 ID ${id}`
      : `；智能体 ID：${id}`;
    onNotify(`导入成功（${sourceLabel}）：已创建新配置草稿（未保存）${idHint}，请检查后保存`);
  }

  /** draw 拓扑合并：替换子智能体、工作流与 Runner；同名子智能体保留原系统提示词 */
  function applyDrawTopology(result: AgentConfigImportResult, sourceLabel: string) {
    if (!config) return;
    const existingByName = new Map<string, AgentSubAgentConfig>();
    for (const agent of config.module?.agents ?? []) {
      const name = (agent.name ?? "").trim();
      if (name && !existingByName.has(name)) existingByName.set(name, agent);
    }
    const nextAgents: AgentSubAgentConfig[] = (result.agents ?? []).map((agent) => {
      const name = (agent.name ?? "").trim();
      const old = existingByName.get(name);
      const importedInstruction = agent.instruction ?? "";
      return {
        name,
        instruction: importedInstruction.trim() ? importedInstruction : (old?.instruction ?? ""),
        description: agent.description ?? old?.description ?? "",
        outputKey: agent.outputKey ?? old?.outputKey ?? "",
      };
    });
    const nextWorkflows: AgentWorkflowConfig[] = (result.agentWorkflows ?? []).map((workflow) => ({
      type: workflow.type ?? "sequential",
      name: (workflow.name ?? "").trim(),
      description: workflow.description ?? "",
      maxIterations: workflow.maxIterations ?? 3,
      subAgents: (workflow.subAgents ?? [])
        .map((name) => (name ?? "").trim())
        .filter(Boolean),
      ...(workflow.connections !== undefined && workflow.connections !== null
        ? { connections: workflow.connections }
        : {}),
    }));
    const entryName = (result.entry ?? "").trim();
    const nextRunner = result.runner ?? (entryName
      ? { agentName: entryName, pluginNameList: [] }
      : (config.module?.runner ?? null));

    updateConfig((prev) => ({
      ...prev,
      module: {
        ...(prev.module ?? {}),
        agents: nextAgents,
        agentWorkflows: nextWorkflows,
        runner: nextRunner,
      },
    }));
    setTab("advanced");
    setError(null);
    const missingInstruction = nextAgents.filter((agent) => !(agent.instruction ?? "").trim()).length;
    const missingHint = missingInstruction > 0
      ? `；${missingInstruction} 个子智能体缺少系统提示词，请补全`
      : "";
    onNotify(
      `导入成功（${sourceLabel}）：已载入 draw 拓扑，${nextAgents.length} 个子智能体、${nextWorkflows.length} 条工作流${missingHint}（未保存）`,
    );
  }

  const localSelectedNames = useMemo(() => {
    const tools = config?.module?.chatModel?.toolMcpList ?? [];
    return new Set(tools.filter((tool) => isLocalTool(tool)).map(localToolName));
  }, [config]);

  const connectionIssues = useMemo(
    () => (readOnly ? [] : collectAgentConnectionIssues(config)),
    [config, readOnly],
  );

  const localToolCandidates = useMemo(() => {
    const map = new Map<string, McpServiceOption>();
    for (const service of options.localMcpServices) {
      map.set(service.name, service);
    }
    for (const name of localSelectedNames) {
      if (!map.has(name)) map.set(name, { name, tools: [] });
    }
    const keyword = toolSearch.trim().toLowerCase();
    const list = Array.from(map.values());
    if (!keyword) return list;
    return list.filter((service) => {
      const displayName = (service.displayName ?? "").toLowerCase();
      const summary = (service.summary ?? "").toLowerCase();
      if (
        service.name.toLowerCase().includes(keyword) ||
        displayName.includes(keyword) ||
        summary.includes(keyword)
      ) {
        return true;
      }
      return service.tools.some(
        (tool) =>
          (tool.name ?? "").toLowerCase().includes(keyword) ||
          (tool.description ?? "").toLowerCase().includes(keyword),
      );
    });
  }, [options.localMcpServices, localSelectedNames, toolSearch]);

  const localCandidateNames = useMemo(
    () => localToolCandidates.map((service) => service.name),
    [localToolCandidates],
  );
  const allLocalToolsSelected =
    localCandidateNames.length > 0 &&
    localCandidateNames.every((name) => localSelectedNames.has(name));

  /** 全选/取消全选当前列表中的内置 MCP 工具（搜索时作用于当前筛选结果） */
  function toggleAllLocalTools(checked: boolean) {
    const targetNames = new Set(localCandidateNames);
    updateConfig((prev) => {
      const module = prev.module ?? {};
      const chatModel = module.chatModel ?? {};
      const list = chatModel.toolMcpList ?? [];
      const nextList = checked
        ? [
            ...list,
            ...localCandidateNames
              .filter(
                (name) =>
                  !list.some((tool) => isLocalTool(tool) && localToolName(tool) === name),
              )
              .map((name) => ({ local: { name } }) as AgentToolMcp),
          ]
        : list.filter(
            (tool) => !(isLocalTool(tool) && targetNames.has(localToolName(tool))),
          );
      return {
        ...prev,
        module: { ...module, chatModel: { ...chatModel, toolMcpList: nextList } },
      };
    });
  }

  function toggleLocalTool(name: string, checked: boolean) {
    updateConfig((prev) => {
      const module = prev.module ?? {};
      const chatModel = module.chatModel ?? {};
      const list = chatModel.toolMcpList ?? [];
      const nextList = checked
        ? list.some((tool) => isLocalTool(tool) && localToolName(tool) === name)
          ? list
          : [...list, { local: { name } } as AgentToolMcp]
        : list.filter((tool) => !(isLocalTool(tool) && localToolName(tool) === name));
      return {
        ...prev,
        module: { ...module, chatModel: { ...chatModel, toolMcpList: nextList } },
      };
    });
  }

  const summaryList = summaries.filter((item) => item.agentId);
  const currentStatus = isNew ? null : statusMeta(detail?.status);
  const entryAgents = config?.module?.agents ?? [];
  const runnerAgentName = config?.module?.runner?.agentName ?? "";
  const entryAgentIndex = Math.max(
    0,
    entryAgents.findIndex((agent) => (agent.name ?? "") === runnerAgentName),
  );
  const entryAgent = entryAgents[entryAgentIndex];
  const currentModelProviderId = config?.module?.aiApi?.modelProviderId ?? null;
  const baselineModelProviderId = detail?.config?.module?.aiApi?.modelProviderId ?? null;
  const selectedModelProvider =
    currentModelProviderId != null
      ? modelProviders.find((item) => item.id === currentModelProviderId) ?? null
      : null;
  const selectedProviderModels = selectedModelProvider?.models ?? [];
  /** 手动模式是否存在可沿用的已保存密钥；从模型库解除引用后密钥只在主表，需重新输入 */
  const manualHasStoredKey = Boolean(detail?.apiKeySet) && baselineModelProviderId === null;

  function updateEntryInstruction(value: string) {
    updateConfig((prev) => {
      const module = prev.module ?? {};
      const agents = [...(module.agents ?? [])];
      if (agents.length === 0) {
        agents.push({ name: "mainAgent", instruction: value, description: "", outputKey: "" });
      } else {
        const index = Math.max(
          0,
          agents.findIndex((agent) => (agent.name ?? "") === (module.runner?.agentName ?? "")),
        );
        agents[index] = { ...agents[index], instruction: value };
      }
      return { ...prev, module: { ...module, agents } };
    });
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        <GlassButton size="sm" variant="ghost" onClick={handleBack} title="返回 AI 助手对话页">
          <Icon name="chevron" size={13} className="rotate-180" />
          返回对话
        </GlassButton>
        <h2 className="text-[14px] font-semibold text-ink">智能体配置</h2>
        {isNew ? (
          <span className="rounded-full border border-line px-2 py-0.5 text-[10.5px] text-dim">新建配置</span>
        ) : detail ? (
          <>
            <span className="font-mono text-[10.5px] text-faint">{detail.agentId}</span>
            {readOnly && (
              <span
                className="rounded-full border border-line bg-[var(--card-bg-soft)] px-2 py-0.5 text-[10.5px] text-dim"
                title="该智能体在 YAML 文件中定义：提示词、appName、工作流等基础结构只读；展示名称、启用状态、模型接入、MCP 与技能可自定义"
              >
                YAML 基础只读
              </span>
            )}
          </>
        ) : null}
        {currentStatus && (
          <span
            className={cx(
              "rounded-full border px-2 py-0.5 text-[10.5px]",
              currentStatus.tone === "ok" &&
                "border-[color-mix(in_srgb,var(--accent)_35%,transparent)] bg-[var(--accent-soft)] text-[var(--accent)]",
              currentStatus.tone === "danger" &&
                "border-[color-mix(in_srgb,var(--danger)_35%,transparent)] text-[var(--danger)]",
              currentStatus.tone === "muted" && "border-line text-faint",
            )}
          >
            {currentStatus.label}
          </span>
        )}
        {dirty && <span className="text-[10.5px] text-[var(--accent)]">有未保存修改</span>}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {!isNew && detail && (
            <GlassButton
              size="sm"
              variant="ghost"
              onClick={(event) => openExportMenu(event.currentTarget)}
              disabled={saving || applying || toggling || loadingDetail || exporting || importing || deleting || !selectedId}
              title={
                dirty
                  ? "当前有未保存修改，请先保存后再导出"
                  : "导出已保存的智能体配置：JSON 文件 / 复制 JSON / YAML / draw 拓扑 JSON"
              }
            >
              <Icon name="export" size={13} />
              {exporting ? "导出中…" : "导出"}
              <Icon name="chevron" size={11} className="rotate-90 text-faint" />
            </GlassButton>
          )}
          <GlassButton
            size="sm"
            variant="ghost"
            onClick={(event) => openImportMenu(event.currentTarget)}
            disabled={saving || applying || toggling || loadingDetail || loadingList || importing || exporting || deleting}
            title={
              readOnly
                ? "导入配置：完整 JSON / YAML 将作为新配置草稿载入；draw 拓扑需先新建配置或切换到自定义智能体"
                : "导入配置：支持复制导入、JSON、YAML 与 draw 拓扑 JSON；导入后先检查再保存"
            }
          >
            <Icon name="import" size={13} />
            {importing ? "导入中…" : "导入"}
            <Icon name="chevron" size={11} className="rotate-90 text-faint" />
          </GlassButton>
          {!isNew && detail && !readOnly && (
            <GlassButton
              size="sm"
              variant="ghost"
              onClick={() => void handleApply()}
              disabled={saving || applying || loadingDetail || deleting || !selectedId}
              title="不修改配置，重新装配已保存的配置"
            >
              {applying ? "应用中…" : "重新应用"}
            </GlassButton>
          )}
          {!isNew && detail && !readOnly && (
            <GlassButton
              size="sm"
              variant="danger"
              onClick={openDeleteConfirm}
              disabled={deleting || saving || applying || toggling || loadingDetail || exporting || importing || !selectedId}
              title="删除该自定义智能体配置并立即释放运行实例"
            >
              <Icon name="trash" size={13} />
              {deleting ? "删除中…" : "删除"}
            </GlassButton>
          )}
          <GlassButton
            size="sm"
            variant="primary"
            onClick={() => void handleSave()}
            disabled={saving || applying || toggling || loadingDetail || deleting || !config || (readOnly && !dirty)}
            title={
              readOnly
                ? "保存展示名称、模型接入、MCP 与技能；YAML 中的提示词、appName、工作流 / Runner 等基础结构保持只读"
                : connectionIssues.length > 0
                  ? `存在未连线节点，暂不能保存：${connectionIssues[0]?.message ?? ""}`
                  : "校验并装配新配置，成功后立即替换运行中的智能体"
            }
          >
            {saving ? "保存中…" : readOnly ? "保存自定义项" : "保存并应用"}
          </GlassButton>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-[216px] shrink-0 flex-col border-r border-line bg-[var(--card-bg-soft)] 2xl:w-[248px]">
          <div className="shrink-0 px-2.5 py-2.5">
            <GlassButton size="xs" variant="glass" className="w-full" onClick={startNew} disabled={deleting} title="新增一套智能体配置">
              <Icon name="plus" size={12} />
              新建配置
            </GlassButton>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2.5">
            {loadingList && summaryList.length === 0 && !isNew ? (
              <p className="px-1.5 py-2 text-[11.5px] text-faint">正在读取配置列表…</p>
            ) : summaryList.length === 0 && !isNew ? (
              <p className="px-1.5 py-2 text-[11.5px] leading-relaxed text-faint">
                还没有已保存的配置，点击上方「新建配置」开始。
              </p>
            ) : (
              <div className="flex flex-col gap-1">
                {summaryList.map((item) => {
                  const active = !isNew && item.agentId === selectedId;
                  const meta = statusMeta(item.status);
                  return (
                    <button
                      key={item.agentId}
                      type="button"
                      onClick={() => void selectAgent(item.agentId)}
                      className={cx(
                        "w-full rounded-[9px] border px-2.5 py-2 text-left transition-colors",
                        active
                          ? "border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-[var(--accent-soft)]"
                          : "border-transparent hover:border-line hover:bg-[var(--card-bg)]",
                      )}
                      {...summaryCard.bind(summaryCardContent(item))}
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink">
                          {item.agentName || item.agentId}
                        </span>
                        <span
                          className={cx(
                            "shrink-0 text-[10px]",
                            meta.tone === "ok" && "text-[var(--accent)]",
                            meta.tone === "danger" && "text-[var(--danger)]",
                            meta.tone === "muted" && "text-faint",
                          )}
                        >
                          {meta.label}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[10px] text-faint">
                        {item.agentId} · {item.model || "未设置模型"}
                        {item.source === "YAML" ? " · YAML" : item.promptHidden ? " · 提示词隐藏" : ""}
                      </div>
                    </button>
                  );
                })}
                {isNew && (
                  <div
                    role="status"
                    aria-current="true"
                    className="w-full rounded-[9px] border border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-[var(--accent-soft)] px-2.5 py-2 text-left transition-colors"
                    title="正在新建的智能体配置，填写完成后点击右上角保存"
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink">
                        {(config?.agent?.agentName ?? "").trim() || "新建配置"}
                      </span>
                      <span className="shrink-0 text-[10px] text-[var(--accent)]">新建中</span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[10px] text-faint">
                      {newAgentId.trim() || "自动生成 ID"} ·{" "}
                      {(config?.module?.chatModel?.model ?? "").trim() || "未设置模型"}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </aside>

        <main className="flex min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-5 py-4" aria-busy={loadingDetail}>
          {error && (
            <div className="mb-3 w-full rounded-[10px] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--danger)_8%,transparent)] px-3 py-2 text-[11.5px] leading-relaxed break-words whitespace-pre-wrap text-[var(--danger)]">
              {error}
            </div>
          )}
          {!isNew && detail?.error && (
            <div className="mb-3 rounded-[10px] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] px-3 py-2 text-[11.5px] leading-relaxed break-words whitespace-pre-wrap text-[var(--danger)]">
              上次装配失败：{detail.error}
            </div>
          )}
          {optionsError && (
            <div className="mb-3 w-full rounded-[10px] border border-line px-3 py-2 text-[11px] leading-relaxed text-faint">
              {optionsError}（仍可手动编辑高级配置）
            </div>
          )}
          {readOnly && (
            <div className="mb-3 w-full rounded-[10px] border border-[color-mix(in_srgb,var(--accent)_30%,transparent)] bg-[var(--accent-soft)] px-3 py-2 text-[11.5px] leading-relaxed text-dim">
              该智能体由 YAML 文件配置：ID、提示词、appName、子智能体 / 工作流 / Runner 等基础结构只读；「展示名称」「启用状态」「模型接入」、内置 MCP 工具、远程 MCP 与技能可自定义，保存后立即热更新。
            </div>
          )}

          {!config ? (
            <div className="flex h-full items-center justify-center text-[12px] text-faint">
              {loadingDetail
                ? "正在读取配置详情…"
                : loadingList
                  ? "正在读取配置列表…"
                  : "请选择左侧配置，或点击「新建配置」"}
            </div>
          ) : (
            // key 跟随左侧选中项变化：切换智能体 / 新建配置时整块重新挂载，播放轻抬淡入的入场过渡；
            // 切换加载期间保留旧详情并轻微压暗，避免先闪一行「正在读取」再跳成新表单
            <div
              key={isNew ? "new" : selectedId}
              className={cx(
                "agent-detail-enter transition-opacity duration-150",
                // 高级配置标签在宽屏（2xl）下撑满主区高度：拓扑画布纵向铺开，消除最大化后的底部大片留白
                tab === "advanced" && "2xl:flex 2xl:min-h-0 2xl:flex-1 2xl:flex-col",
                loadingDetail && "pointer-events-none opacity-55",
              )}
            >
              <div className="mb-4 flex shrink-0 flex-wrap items-center gap-1 border-b border-line">
                {TABS.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => switchTab(item.key)}
                    className={cx(
                      "border-b-2 px-3 py-2 text-[12px] transition-colors",
                      tab === item.key
                        ? "border-[var(--accent)] text-ink"
                        : "border-transparent text-dim hover:text-ink",
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              {/* 标签页内容：key 跟随当前标签重新挂载，按切换方向播放左右滑入；只认自身动画结束，忽略子元素冒泡上来的动画事件 */}
              <div
                key={tab}
                className={cx(
                  tabSlide === "forward" && "agent-tab-enter-forward",
                  tabSlide === "backward" && "agent-tab-enter-backward",
                  tab === "advanced" && "2xl:flex 2xl:min-h-0 2xl:flex-1 2xl:flex-col",
                )}
                onAnimationEnd={(event) => {
                  if (event.target === event.currentTarget) setTabSlide("none");
                }}
              >
              {tab === "basic" && (
                // 宽屏（2xl）两列铺满详情区，超宽（≥1920，如 2K 最大化）四列一行；普通窗口保持单列 640px 窄表单
                <div className="grid w-full max-w-[640px] grid-cols-1 gap-3.5 2xl:max-w-none 2xl:grid-cols-2 3xl:grid-cols-4">
                  <Field
                    label="智能体 ID"
                    hint={isNew ? "系统按现有最大数字 ID 自动生成，创建后不可修改" : "主键，创建后不可修改"}
                  >
                    <input
                      className="field cursor-not-allowed font-mono"
                      value={isNew ? newAgentId : selectedId}
                      disabled
                      readOnly
                      title="智能体 ID 由系统自动分配，创建后不可修改"
                      placeholder="自动生成"
                    />
                  </Field>
                  <Field label="展示名称">
                    <input
                      className="field"
                      value={config.agent?.agentName ?? ""}
                      placeholder="例如 L4D2游戏助手"
                      onChange={(e) => {
                        const value = e.currentTarget.value;
                        updateConfig((prev) => ({ ...prev, agent: { ...(prev.agent ?? {}), agentName: value } }));
                      }}
                    />
                  </Field>
                  <Field label="描述">
                    <input
                      className="field"
                      disabled={readOnly}
                      value={config.agent?.agentDesc ?? ""}
                      placeholder="展示在对话页智能体胶囊的悬浮提示中"
                      onChange={(e) => {
                        if (readOnly) return;
                        const value = e.currentTarget.value;
                        updateConfig((prev) => ({ ...prev, agent: { ...(prev.agent ?? {}), agentDesc: value } }));
                      }}
                    />
                  </Field>
                  <Field label="应用名称 appName" hint="用于 ADK 会话命名空间；留空时使用 agent-{agentId}">
                    <input
                      className="field font-mono"
                      disabled={readOnly}
                      value={config.appName ?? ""}
                      placeholder="例如 l4d2Agent"
                      onChange={(e) => {
                        if (readOnly) return;
                        const value = e.currentTarget.value;
                        updateConfig((prev) => ({ ...prev, appName: value }));
                      }}
                    />
                  </Field>
                  <div className="2xl:col-span-2 3xl:col-span-4">
                    <ToggleSwitchRow
                      title="启用该智能体"
                      desc={
                        readOnly
                          ? "YAML 配置的智能体可修改展示名称、启用状态、模型接入、MCP 与技能，切换后立即生效；提示词、appName、子智能体 / 工作流 / Runner 等基础结构需修改 YAML 文件"
                          : "关闭后将从对话页移除并释放当前运行实例；重新启用并保存后会立即重新装配"
                      }
                      checked={Boolean(config.isEnabled)}
                      disabled={readOnly && (toggling || saving || applying || loadingDetail)}
                      onChange={(checked) => void handleToggleEnabled(checked)}
                    />
                  </div>
                </div>
              )}

              {tab === "model" && (
                <div className="flex w-full max-w-[760px] flex-col gap-3.5 2xl:max-w-none">
                  <div className="rounded-[12px] border border-line bg-[var(--card-bg-soft)] p-3.5">
                    <div className="flex flex-wrap items-start justify-between gap-2.5">
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-semibold text-ink">模型来源</div>
                        <p className="mt-0.5 text-[11px] leading-relaxed text-faint">
                          从「模型供应商」选择 URL、Key 与模型 ID，切换模型无需重复填写密钥；也可以手动填写单次配置。
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        <Segmented<"library" | "manual">
                          variant="soft"
                          value={modelMode}
                          options={[
                            { value: "library", label: "从模型供应商选择" },
                            { value: "manual", label: "手动填写" },
                          ]}
                          onChange={handleModelModeChange}
                        />
                        {onOpenModelConfig && (
                          <GlassButton
                            size="xs"
                            variant="ghost"
                            onClick={onOpenModelConfig}
                            title="打开独立的模型供应商管理页"
                          >
                            <Icon name="external" size={12} />
                            管理模型供应商
                          </GlassButton>
                        )}
                      </div>
                    </div>

                    {modelMode === "library" && (
                      <div className="mt-3 flex flex-col gap-3">
                        {modelProvidersLoading && !modelProvidersLoaded ? (
                          <p className="text-[11.5px] text-faint">正在读取模型供应商…</p>
                        ) : modelProvidersError && modelProviders.length === 0 ? (
                          <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[var(--danger)]">
                            <span>{modelProvidersError}</span>
                            <GlassButton
                              size="xs"
                              variant="ghost"
                              onClick={() => void loadModelProviders()}
                            >
                              <Icon name="refresh" size={11} />
                              重试
                            </GlassButton>
                          </div>
                        ) : modelProviders.length === 0 ? (
                          <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-dashed border-line px-3 py-2.5 text-[11.5px] text-faint">
                            <span>
                              还没有模型供应商，请先到「模型供应商」新建 Base URL / API Key 配置并添加模型 ID。
                            </span>
                            {onOpenModelConfig && (
                              <GlassButton size="xs" variant="glass" onClick={onOpenModelConfig}>
                                <Icon name="database" size={11} />
                                去配置模型
                              </GlassButton>
                            )}
                          </div>
                        ) : (
                          <>
                            <div className="grid gap-3.5 sm:grid-cols-2">
                              <Field label="模型供应商（URL / Key / 路径）">
                                <select
                                  className="field"
                                  value={currentModelProviderId ?? ""}
                                  onChange={(e) => handleSelectModelProvider(e.currentTarget.value)}
                                >
                                  <option value="">请选择模型供应商</option>
                                  {modelProviders.map((provider) => (
                                    <option key={provider.id} value={provider.id}>
                                      {provider.name} · {provider.baseUrl}
                                    </option>
                                  ))}
                                </select>
                              </Field>
                              <Field
                                label="模型 ID"
                                hint={
                                  !selectedModelProvider
                                    ? "选择模型供应商后自动带出模型列表"
                                    : selectedProviderModels.length === 0
                                      ? "该模型供应商还没有模型 ID，请先到「模型供应商」添加"
                                      : "同一模型供应商内切换模型会自动沿用该模型供应商的 URL 与 API Key"
                                }
                              >
                                <select
                                  className="field font-mono"
                                  value={config.module?.chatModel?.model ?? ""}
                                  disabled={!selectedModelProvider}
                                  onChange={(e) => handleSelectLibraryModel(e.currentTarget.value)}
                                >
                                  <option value="">
                                    {selectedModelProvider
                                      ? selectedProviderModels.length > 0
                                        ? "请选择模型 ID"
                                        : "暂无模型 ID"
                                      : "请选择模型供应商"}
                                  </option>
                                  {selectedProviderModels.map((model) => (
                                    <option key={model} value={model}>
                                      {model}
                                    </option>
                                  ))}
                                </select>
                              </Field>
                            </div>

                            {currentModelProviderId != null &&
                              !selectedModelProvider &&
                              modelProvidersLoaded && (
                                <p className="text-[11.5px] leading-relaxed text-[var(--danger)]">
                                  当前引用的模型供应商已不存在，请重新选择；或者点击「管理模型供应商」刷新模型供应商列表。
                                </p>
                              )}

                            {selectedModelProvider && (
                              <div className="grid grid-cols-1 gap-x-4 gap-y-2.5 rounded-[10px] border border-line bg-[var(--card-bg)] px-3 py-2.5 text-[11.5px] sm:grid-cols-2">
                                <div className="min-w-0">
                                  <span className="text-faint">Base URL</span>
                                  <div className="mt-0.5 break-all font-mono text-dim">
                                    {selectedModelProvider.baseUrl}
                                  </div>
                                </div>
                                <div className="min-w-0">
                                  <span className="text-faint">API Key</span>
                                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                                    <span
                                      className={
                                        selectedModelProvider.apiKeySet
                                          ? "text-[var(--accent)]"
                                          : "text-dim"
                                      }
                                    >
                                      {selectedModelProvider.apiKeySet ? "已配置" : "未配置"}
                                    </span>
                                    <span className="text-[10.5px] text-faint">
                                      （密钥不回显，智能体不会保存密钥副本）
                                    </span>
                                  </div>
                                </div>
                                <div className="min-w-0">
                                  <span className="text-faint">Completions 路径</span>
                                  <div className="mt-0.5 break-all font-mono text-dim">
                                    {selectedModelProvider.completionsPath || "v1/chat/completions"}
                                  </div>
                                </div>
                                <div className="min-w-0">
                                  <span className="text-faint">Embeddings 路径</span>
                                  <div className="mt-0.5 break-all font-mono text-dim">
                                    {selectedModelProvider.embeddingsPath || "v1/embeddings"}
                                  </div>
                                </div>
                                <p className="text-[10.5px] leading-relaxed text-faint sm:col-span-2">
                                  {readOnly
                                    ? "该智能体由 YAML 配置，可自由切换模型供应商与模型 ID；URL、Key、路径统一在「模型供应商」维护。"
                                    : "保存后智能体将绑定该模型供应商；之后其 URL / Key / 路径变化时，已启用智能体会自动尝试重新应用。"}
                                </p>
                              </div>
                            )}

                            {modelProvidersError && modelProviders.length > 0 && (
                              <p className="text-[11px] leading-relaxed text-[var(--danger)]">
                                {modelProvidersError}（当前显示的是上次读取结果）
                              </p>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  {modelMode === "manual" && (
                    <div className="grid grid-cols-1 gap-3.5 2xl:grid-cols-2 3xl:grid-cols-3">
                      <Field
                        label="模型接口 Base URL"
                        hint={
                          readOnly
                            ? "OpenAI 兼容接口地址。已配置时不回显原地址；留空沿用当前配置，输入新地址可覆盖"
                            : "OpenAI 兼容接口地址，例如 http://127.0.0.1:7864"
                        }
                      >
                        <input
                          className="field font-mono"
                          value={
                            readOnly && config.module?.aiApi?.baseUrl === MASKED_VALUE
                              ? ""
                              : (config.module?.aiApi?.baseUrl ?? "")
                          }
                          placeholder={
                            readOnly
                              ? baseUrlConfigured
                                ? "已配置（留空沿用 YAML 配置）"
                                : "未配置，请输入 Base URL"
                              : "http://127.0.0.1:7864"
                          }
                          onChange={(e) => updateAiApi({ baseUrl: e.currentTarget.value })}
                        />
                      </Field>
                      <Field
                        label="模型名称"
                        hint={readOnly ? "模型名称来自 YAML 配置，可直接修改覆盖" : undefined}
                      >
                        <input
                          className="field font-mono"
                          value={config.module?.chatModel?.model ?? ""}
                          placeholder="例如 deepseek-v4.1-flash"
                          onChange={(e) => updateChatModel({ model: e.currentTarget.value })}
                        />
                      </Field>
                      <Field
                        label="API Key"
                        className="2xl:col-span-2 3xl:col-span-1"
                        hint={
                          clearApiKey
                            ? "保存后将清除已保存的密钥"
                            : manualHasStoredKey || apiKey
                              ? "密钥不会回显；留空表示沿用已保存的密钥"
                              : baselineModelProviderId !== null
                                ? "已解除模型供应商引用，原来的密钥只保存在模型供应商中；切换为手动填写后请重新输入 API Key"
                                : "请输入模型接口密钥"
                        }
                      >
                        <div className="flex items-center gap-1.5">
                          <div className="relative min-w-0 flex-1">
                            <input
                              className="field pr-9 font-mono"
                              type={showKey ? "text" : "password"}
                              autoComplete="new-password"
                              value={apiKey}
                              placeholder={
                                clearApiKey
                                  ? "保存后将清除密钥"
                                  : manualHasStoredKey
                                    ? readOnly
                                      ? "已配置（留空沿用 YAML 密钥）"
                                      : "已配置（留空不修改）"
                                    : baselineModelProviderId !== null
                                      ? "解除引用后请输入新的 API Key"
                                      : "请输入 API Key"
                              }
                              onChange={(e) => {
                                setApiKey(e.currentTarget.value);
                                if (e.currentTarget.value) setClearApiKey(false);
                                setDirty(true);
                              }}
                            />
                            <button
                              type="button"
                              className="absolute top-1/2 right-2 -translate-y-1/2 text-faint hover:text-ink disabled:opacity-40"
                              onClick={() => setShowKey((value) => !value)}
                              title={showKey ? "隐藏密钥" : "显示密钥"}
                            >
                              <Icon name={showKey ? "eyeOff" : "eye"} size={14} />
                            </button>
                          </div>
                          {(manualHasStoredKey || Boolean(apiKey) || clearApiKey) && (
                            <GlassButton
                              size="xs"
                              variant={clearApiKey ? "glass" : "ghost"}
                              onClick={() => {
                                setClearApiKey((value) => !value);
                                setApiKey("");
                                setDirty(true);
                              }}
                              title="清除已保存的 API Key"
                            >
                              {clearApiKey ? "取消清除" : "清除"}
                            </GlassButton>
                          )}
                        </div>
                      </Field>
                      <div className="grid gap-3.5 sm:grid-cols-2 2xl:col-span-2 3xl:col-span-3">
                        <Field
                          label="Completions 路径"
                          hint={readOnly ? "可直接修改并覆盖 YAML 配置" : undefined}
                        >
                          <input
                            className="field font-mono"
                            value={config.module?.aiApi?.completionsPath ?? ""}
                            placeholder="v1/chat/completions"
                            onChange={(e) => updateAiApi({ completionsPath: e.currentTarget.value })}
                          />
                        </Field>
                        <Field
                          label="Embeddings 路径"
                          hint={readOnly ? "可直接修改并覆盖 YAML 配置" : undefined}
                        >
                          <input
                            className="field font-mono"
                            value={config.module?.aiApi?.embeddingsPath ?? ""}
                            placeholder="v1/embeddings"
                            onChange={(e) => updateAiApi({ embeddingsPath: e.currentTarget.value })}
                          />
                        </Field>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {tab === "prompt" && (
                readOnly || Boolean(entryAgent?.promptHidden) || isMaskedInstruction(entryAgent?.instruction) ? (
                  // 脱敏占位卡：不再固定 640px 贴在左上角，而是铺满详情区并让图标与文案居中，窗口放宽 / 最大化时视觉依然完整
                  <div className="flex min-h-[380px] w-full flex-col items-center justify-center rounded-[12px] border border-line bg-[var(--card-bg-soft)] px-6 py-10 text-center 2xl:min-h-[440px]">
                    <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-full border border-line bg-[var(--card-bg)] text-faint">
                      <Icon name="eyeOff" size={18} />
                    </span>
                    <p className="text-[12.5px] font-medium text-ink">系统提示词已脱敏隐藏</p>
                    <p className="mt-1.5 max-w-[460px] text-[11.5px] leading-relaxed text-faint">
                      {readOnly
                        ? "该智能体由 YAML 文件配置，提示词内容不返回前端、不可查看，也不可修改。"
                        : isNew
                          ? `提示词已从「${inheritInfo?.name ?? "来源智能体"}」继承，但 YAML / 隐藏来源的提示词不显示在页面；保存新配置时会自动写入真实提示词，无需手动输入。`
                          : "当前入口子智能体的提示词继承自隐藏来源，内容不返回前端、不可查看；保存时会自动保留，新增子智能体可在「高级配置」中单独填写。"}
                    </p>
                  </div>
                ) : (
                <div className="flex w-full max-w-[820px] flex-col gap-3 2xl:max-w-none">
                  {entryAgents.length === 0 ? (
                    <p className="rounded-[10px] border border-line px-3 py-2 text-[12px] text-faint">
                      当前配置没有子智能体。请到「高级配置」中添加 agents（至少一个），并设置 runner.agentName 指定入口。
                    </p>
                  ) : (
                    <>
                      <p className="text-[11.5px] text-faint">
                        正在编辑入口子智能体{" "}
                        <span className="font-mono text-dim">{entryAgent?.name || runnerAgentName || "（未命名）"}</span>{" "}
                        的系统提示词；多个子智能体和工作流可在「高级配置」中调整。
                      </p>
                      <textarea
                        className="field min-h-[380px] font-mono 2xl:min-h-[460px]"
                        style={{ lineHeight: 1.65 }}
                        disabled={readOnly}
                        value={entryAgent?.instruction ?? ""}
                        placeholder="描述智能体的角色、能力边界、回答风格以及如何使用工具…"
                        onChange={(e) => updateEntryInstruction(e.currentTarget.value)}
                      />
                    </>
                  )}
                </div>
                )
              )}

              {tab === "tools" && (
                <div className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      className="field max-w-[300px] 2xl:max-w-[420px]"
                      value={toolSearch}
                      placeholder="搜索工具名称、主题或方法名…"
                      onChange={(e) => setToolSearch(e.currentTarget.value)}
                    />
                    <span className="text-[11px] text-faint">
                      已选 {localSelectedNames.size} 个 · 共 {options.localMcpServices.length} 个可用内置 MCP 工具
                    </span>
                    <button
                      type="button"
                      className={cx(
                        // 与下载管理全选按钮尺寸对齐：固定宽度避免文字切换时抖动，选中后主题色高亮
                        "ml-auto flex h-[30px] w-[70px] shrink-0 items-center justify-center rounded-[9px] border text-[12px] font-semibold transition-colors",
                        "disabled:cursor-not-allowed disabled:opacity-40",
                        allLocalToolsSelected
                          ? "border-[color-mix(in_srgb,var(--accent)_55%,transparent)] bg-[var(--accent-soft)] text-[var(--accent)] hover:border-[color-mix(in_srgb,var(--accent)_80%,transparent)] hover:bg-[color-mix(in_srgb,var(--accent)_18%,transparent)]"
                          : "border-line bg-[var(--card-bg-soft)] text-dim hover:text-ink",
                      )}
                      disabled={localCandidateNames.length === 0}
                      onClick={() => toggleAllLocalTools(!allLocalToolsSelected)}
                      title={
                        allLocalToolsSelected
                          ? toolSearch.trim()
                            ? "取消全选当前筛选结果"
                            : "取消全选全部内置 MCP 工具"
                          : toolSearch.trim()
                            ? `全选当前筛选结果（${localCandidateNames.length} 个）`
                            : `全选全部内置 MCP 工具（${localCandidateNames.length} 个）`
                      }
                    >
                      {allLocalToolsSelected ? "取消全选" : "全选"}
                    </button>
                  </div>
                  <p className="text-[11px] leading-relaxed text-faint">
                    这里只列出后端内置注册的 MCP 工具（带 @Tool 方法的 Bean）；远程 SSE / stdio / streamableHttp
                    MCP 以及技能（skillList）可在「高级配置」中编辑。YAML 配置的智能体也可自定义内置 MCP 工具、远程 MCP 与技能，点击右上角保存后立即生效。
                  </p>
                  {localToolCandidates.length === 0 ? (
                    <p className="text-[12px] text-faint">
                      {toolSearch.trim() ? "没有匹配的内置 MCP 工具。" : "后端没有发现可用的内置 MCP 工具。"}
                    </p>
                  ) : (
                    <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 3xl:grid-cols-5">
                      {localToolCandidates.map((service) => {
                        const checked = localSelectedNames.has(service.name);
                        const displayName = service.displayName || service.name;
                        const summary = (service.summary ?? "").trim();
                        const fallbackSummary = service.tools.length > 0
                          ? `包含工具：${service.tools
                              .slice(0, 3)
                              .map((tool) => tool.name)
                              .filter(Boolean)
                              .join("、")}${service.tools.length > 3 ? "…" : ""}`
                          : checked
                            ? "已选（当前后端未发现该工具）"
                            : "暂无摘要";
                        return (
                          <label
                            key={service.name}
                            onMouseEnter={(e) => showToolHover(service, e.currentTarget)}
                            onMouseLeave={() => setHoverTool((prev) => (prev?.service.name === service.name ? null : prev))}
                            onFocus={(e) => showToolHover(service, e.currentTarget)}
                            onBlur={() => setHoverTool((prev) => (prev?.service.name === service.name ? null : prev))}
                            className={cx(
                              // 毛玻璃选项卡：顶部一抹内高光 + 下拉渐变模拟玻璃面，选中叠主题色与柔光
                              "group flex cursor-pointer items-start gap-2 rounded-[10px] border px-2.5 py-2 transition-all duration-150",
                              "bg-[linear-gradient(180deg,color-mix(in_srgb,var(--glass-hi)_55%,transparent),transparent_58%)]",
                              checked
                                ? "border-[color-mix(in_srgb,var(--accent)_55%,transparent)] bg-[color-mix(in_srgb,var(--accent)_13%,var(--card-bg-soft))] shadow-[inset_0_1px_0_color-mix(in_srgb,var(--glass-hi)_85%,transparent),0_8px_18px_-14px_color-mix(in_srgb,var(--accent)_80%,transparent)]"
                                : "border-line bg-[var(--card-bg-soft)] shadow-[inset_0_1px_0_var(--glass-hi)] hover:border-[color-mix(in_srgb,var(--accent)_38%,var(--border-strong))] hover:bg-[color-mix(in_srgb,var(--accent)_7%,var(--card-bg-soft))]",
                            )}
                          >
                            {/* 不用 CheckBox 组件是因为它自带 <label>，嵌套在整卡 label 里会失效；这里复用同一套 .cb-hit + .checkbox 玻璃样式 */}
                            <span className="cb-hit shrink-0">
                              <input
                                type="checkbox"
                                className="checkbox"
                                checked={checked}
                                onChange={(e) => toggleLocalTool(service.name, e.currentTarget.checked)}
                              />
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="flex items-start gap-2">
                                <span
                                  className={cx(
                                    "min-w-0 flex-1 truncate text-[12px] font-medium transition-colors",
                                    checked ? "text-ink" : "text-dim group-hover:text-ink",
                                  )}
                                >
                                  {displayName}
                                </span>
                                <span className="shrink-0 font-mono text-[10px] leading-[18px] text-faint">
                                  {service.tools.length} 个
                                </span>
                              </span>
                              <span
                                className={cx(
                                  "mt-0.5 block truncate text-[10.5px] transition-colors",
                                  checked ? "text-dim" : "text-faint",
                                )}
                              >
                                {summary || fallbackSummary}
                              </span>
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {tab === "advanced" && (
                <>
                  {/* 继承入口放在高级配置页：主要继承的就是子智能体、工作流、Runner 与系统提示词 */}
                  {isNew && (
                    <div
                      data-inherit-panel="true"
                      className="mb-3 flex w-full shrink-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-[12px] border border-[color-mix(in_srgb,var(--accent)_28%,transparent)] bg-[color-mix(in_srgb,var(--accent)_7%,var(--card-bg-soft))] px-3 py-2"
                    >
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] border border-[color-mix(in_srgb,var(--accent)_26%,transparent)] bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Icon name="layers" size={14} />
                      </span>
                      <div className="min-w-[200px] flex-1">
                        <div className="flex flex-wrap items-center gap-2 text-[12px] font-medium text-ink">
                          <span>
                            继承已有智能体 <span className="font-normal text-faint">（可选）</span>
                          </span>
                          {inheritInfo && (
                            <span className="rounded-full border border-[color-mix(in_srgb,var(--accent)_30%,transparent)] bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-normal text-[var(--accent)]">
                              已继承自 {inheritInfo.name}
                              {inheritInfo.promptHidden ? " · 提示词隐藏" : ""}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-[10.5px] leading-relaxed text-faint">
                          {inheritInfo
                            ? `已带入子智能体、工作流、Runner 与系统提示词${
                                inheritInfo.promptHidden ? "；继承的隐藏提示词不显示在页面，保存时自动带入并继续保持隐藏" : ""
                              }；基础信息与模型接入保持当前填写。`
                            : "带入所选智能体的子智能体、工作流、Runner 与系统提示词；基础信息、模型接入与 MCP / 技能仍使用当前草稿内容。"}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <select
                          className="field h-[30px] w-[310px] max-w-full py-0 text-[11.5px]"
                          value={inheritSourceId}
                          disabled={inheriting || saving || applying}
                          aria-label="选择继承来源智能体"
                          title="选择已有智能体，继承它的系统提示词与高级配置"
                          onChange={(event) => void handleInheritSourceChange(event.currentTarget.value)}
                        >
                          <option value="">不继承，使用空白模板</option>
                          {summaryList.map((item) => (
                            <option key={item.agentId} value={item.agentId}>
                              {item.agentName || item.agentId}（{item.agentId}）
                              {item.source === "YAML"
                                ? " · YAML（提示词隐藏）"
                                : item.promptHidden
                                  ? " · 提示词隐藏"
                                  : ""}
                            </option>
                          ))}
                        </select>
                        {inheriting && <span className="text-[11px] text-faint">读取中…</span>}
                      </div>
                    </div>
                  )}
                  <AgentAdvancedEditor
                    config={config}
                    readOnly={readOnly}
                    pluginNames={options.pluginNames}
                    onChange={updateConfig}
                  />
                </>
              )}
              </div>
            </div>
          )}
        </main>
      </div>

      {/* 导出下拉：复用全局右键菜单样式与定位逻辑，保证滚动容器内不被裁切 */}
      {exportMenu && (
        <ContextMenu
          x={exportMenu.x}
          y={exportMenu.y}
          entries={EXPORT_MENU_ENTRIES}
          onSelect={(id) => void handleExportSelect(id)}
          onClose={() => setExportMenu(null)}
        />
      )}

      {/* 导入下拉：与导出共用样式，支持复制导入、JSON / YAML / draw JSON 文件导入 */}
      {importMenu && (
        <ContextMenu
          x={importMenu.x}
          y={importMenu.y}
          entries={IMPORT_MENU_ENTRIES}
          onSelect={(id) => void handleImportSelect(id)}
          onClose={() => setImportMenu(null)}
        />
      )}

      {/* 删除自定义智能体确认：说明删除范围、运行实例释放与不可撤销，避免误删 */}
      {deleteConfirm && (
        <ConfirmDialog
          title="删除自定义智能体？"
          message={`确定要删除自定义智能体「${deleteConfirm.agentName}」（${deleteConfirm.agentId}）吗？`}
          details={[
            "删除后该配置将从列表移除，数据库记录逻辑删除，并立即释放其运行实例（对话页会自动切换到其他可用智能体）。",
            ...(deleteConfirm.dirty ? ["当前有未保存修改，删除后这些修改也会一并丢弃。"] : []),
            "此操作不可在界面撤销；如需保留，请先取消并导出配置备份。",
          ]}
          confirmText="删除智能体"
          cancelText="取消"
          tone="danger"
          icon="trash"
          busy={deleting}
          onCancel={() => {
            if (!deleting) setDeleteConfirm(null);
          }}
          onConfirm={() => void handleDeleteConfirm()}
        />
      )}

      {/* 放弃未保存修改的确认：沿用项目统一的毛玻璃确认弹窗，替换原生 window.confirm */}
      {discardConfirm && (
        <ConfirmDialog
          title="放弃未保存的修改？"
          message={discardConfirm.message}
          confirmText={discardConfirm.confirmText}
          cancelText="继续编辑"
          tone="danger"
          onCancel={() => setDiscardConfirm(null)}
          onConfirm={() => {
            const { action } = discardConfirm;
            setDiscardConfirm(null);
            action();
          }}
        />
      )}
    {/* 内置 MCP 工具精简悬浮提示：只展示中文主题摘要与工具名，不铺开大段工具描述 */}
      {hoverTool &&
        createPortal(
          (() => {
            const service = hoverTool.service;
            const toolNames = service.tools
              .map((tool) => tool.name)
              .filter((name): name is string => Boolean(name));
            const summary = (service.summary ?? "").trim();
            return (
              <div
                role="tooltip"
                className={cx(
                  "pointer-events-none fixed z-[80] w-[320px] max-w-[calc(100vw-24px)] rounded-[12px] border border-[color-mix(in_srgb,var(--accent)_30%,var(--border-strong))]",
                  "bg-[color-mix(in_srgb,var(--card-bg)_96%,transparent)] p-3 shadow-[0_18px_44px_-18px_rgba(0,0,0,0.65)] backdrop-blur-xl",
                  hoverTool.above && "-translate-y-full",
                )}
                style={{ left: hoverTool.left, top: hoverTool.top }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-[12.5px] font-semibold text-ink">
                      {service.displayName || service.name}
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[10px] text-faint">{service.name}</div>
                  </div>
                  <span className="shrink-0 rounded-full border border-line bg-[var(--card-bg-soft)] px-2 py-0.5 font-mono text-[10px] text-dim">
                    {service.tools.length} 个工具
                  </span>
                </div>
                {summary && <p className="mt-2 text-[11.5px] leading-relaxed text-dim">{summary}</p>}
                {toolNames.length > 0 && (
                  <div className="mt-2.5 border-t border-line pt-2">
                    <div className="mb-1.5 text-[10px] font-medium tracking-wide text-faint">包含工具</div>
                    <div className="flex flex-wrap gap-1">
                      {toolNames.map((name) => (
                        <span
                          key={name}
                          className="rounded-[5px] border border-line bg-[var(--card-bg-soft)] px-1.5 py-0.5 font-mono text-[9.5px] text-dim"
                        >
                          {name}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })(),
          document.body,
        )}
      {summaryCard.node}
    </div>
  );
}