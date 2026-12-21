/**
 * 智能体配置页：编辑模型接入、系统提示词、内置 MCP 工具与高级配置，保存后后端立即重新装配并热更新。
 *
 * <p>布局：左侧智能体列表 + 右侧表单；顶部提供「返回对话 / 重新应用 / 保存并应用」。
 * 密钥只写不读：已配置时输入框留空即保持原密钥，后端返回的 config.module.aiApi.apiKey 恒为 null。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  applyAgentConfig,
  getAgentConfig,
  getAgentConfigOptions,
  listAgentConfigs,
  saveAgentConfig,
  saveAgentCustomConfig,
  setAgentConfigEnabled,
  type AgentConfigData,
  type AgentConfigDetail,
  type AgentConfigOptions,
  type AgentConfigSummary,
  type AgentToolMcp,
  type McpServiceOption,
} from "../api";
import { AgentAdvancedEditor } from "./AgentAdvancedEditor";
import { GlassButton } from "./GlassButton";
import { Icon } from "./Icon";
import { ConfirmDialog } from "./ui";
import { useHoverCard, type HoverCardContent } from "./HoverCard";
import { cx } from "../lib/cx";
import { prefersReducedMotion } from "../lib/motion";

interface Props {
  onBack: () => void;
  /** 保存/应用成功后通知父组件；revision 为生效配置的版本号 */
  onChanged: (agentId: string, revision: number | null) => void;
  onNotify: (msg: string) => void;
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

const AGENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** YAML 只读配置的敏感字段占位（Base URL、模型名称） */
const MASKED_VALUE = "【已脱敏】";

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

function cloneConfig(config: AgentConfigData): AgentConfigData {
  return JSON.parse(JSON.stringify(config)) as AgentConfigData;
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
      agents: [
        { name: "mainAgent", description: "", instruction: "", outputKey: "" },
      ],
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

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[11.5px] font-medium text-dim">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[10.5px] leading-relaxed text-faint">{hint}</span>}
    </label>
  );
}

export function AgentConfigPanel({ onBack, onChanged, onNotify }: Props) {
  const [summaries, setSummaries] = useState<AgentConfigSummary[]>([]);
  const [options, setOptions] = useState<AgentConfigOptions>({
    localMcpServices: [],
    pluginNames: [],
  });
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [isNew, setIsNew] = useState(false);
  const [newAgentId, setNewAgentId] = useState("");
  const [detail, setDetail] = useState<AgentConfigDetail | null>(null);
  const [config, setConfig] = useState<AgentConfigData | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [showKey, setShowKey] = useState(false);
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
    return () => {
      mountedRef.current = false;
    };
    // 仅首次进入配置页时拉取一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
    setConfig(cloneConfig(next.config ?? {}));
    setApiKey("");
    setClearApiKey(false);
    setShowKey(false);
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
    if (!isNew && agentId === selectedId) return;
    runAfterDiscardConfirm(() => void loadDetail(agentId));
  }

  function startNew() {
    runAfterDiscardConfirm(() => {
      setSelectedId("");
      setIsNew(true);
      setNewAgentId(nextAgentIdFrom(summaries));
      setDetail(null);
      setConfig(newAgentTemplate());
      setApiKey("");
      setClearApiKey(false);
      setShowKey(false);
      setTab("basic");
      setError(null);
      setDirty(false);
    });
  }

  function handleBack() {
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

    const nextTools = nextChat?.toolMcpList ?? [];
    const nextSkills = nextChat?.skillList ?? [];
    const nameChanged = nextName !== (detail?.agentName ?? "").trim();
    const toolsChanged = !deepEqual(baselineChat?.toolMcpList ?? [], nextTools);
    const skillsChanged = !deepEqual(baselineChat?.skillList ?? [], nextSkills);

    const nextBaseUrl = (nextAiApi?.baseUrl ?? "").trim();
    const baselineBaseUrl = (baselineAiApi?.baseUrl ?? "").trim();
    const baseUrlChanged =
      Boolean(nextBaseUrl) && nextBaseUrl !== MASKED_VALUE && !deepEqual(nextBaseUrl, baselineBaseUrl);

    const nextCompletionsPath = nextAiApi?.completionsPath ?? "";
    const completionsChanged = nextCompletionsPath !== (baselineAiApi?.completionsPath ?? "");

    const nextEmbeddingsPath = nextAiApi?.embeddingsPath ?? "";
    const embeddingsChanged = nextEmbeddingsPath !== (baselineAiApi?.embeddingsPath ?? "");

    const nextModel = (nextChat?.model ?? "").trim();
    const baselineModel = (baselineChat?.model ?? "").trim();
    const modelChanged = !deepEqual(nextModel, baselineModel);

    const newApiKey = apiKey.trim();
    const keyChanged = Boolean(newApiKey);
    const clearKeyChanged = clearApiKey && Boolean(detail?.apiKeySet);
    const modelAccessChanged =
      baseUrlChanged ||
      completionsChanged ||
      embeddingsChanged ||
      modelChanged ||
      keyChanged ||
      clearKeyChanged;

    if (!nameChanged && !toolsChanged && !skillsChanged && !modelAccessChanged) {
      setError("没有需要保存的修改");
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const updated = await saveAgentCustomConfig(selectedId, {
        agentName: nextName,
        baseUrl: baseUrlChanged ? nextBaseUrl : null,
        apiKey: keyChanged ? newApiKey : null,
        clearApiKey: clearKeyChanged ? true : null,
        completionsPath: completionsChanged ? nextCompletionsPath : null,
        embeddingsPath: embeddingsChanged ? nextEmbeddingsPath : null,
        model: modelChanged ? nextModel : null,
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

    setSaving(true);
    setError(null);
    try {
      const saved = await saveAgentConfig(agentId, {
        config: mergedConfig,
        apiKey: apiKey.trim() ? apiKey.trim() : null,
        clearApiKey: clearApiKey,
        expectedRevision: isNew ? null : (detail?.revision ?? null),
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

  const localSelectedNames = useMemo(() => {
    const tools = config?.module?.chatModel?.toolMcpList ?? [];
    return new Set(tools.filter((tool) => isLocalTool(tool)).map(localToolName));
  }, [config]);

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
          {!isNew && detail && !readOnly && (
            <GlassButton
              size="sm"
              variant="ghost"
              onClick={() => void handleApply()}
              disabled={saving || applying || loadingDetail || !selectedId}
              title="不修改配置，重新装配已保存的配置"
            >
              {applying ? "应用中…" : "重新应用"}
            </GlassButton>
          )}
          <GlassButton
            size="sm"
            variant="primary"
            onClick={() => void handleSave()}
            disabled={saving || applying || toggling || loadingDetail || !config || (readOnly && !dirty)}
            title={
              readOnly
                ? "保存展示名称、模型接入、MCP 与技能；YAML 中的提示词、appName、工作流 / Runner 等基础结构保持只读"
                : "校验并装配新配置，成功后立即替换运行中的智能体"
            }
          >
            {saving ? "保存中…" : readOnly ? "保存自定义项" : "保存并应用"}
          </GlassButton>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-[216px] shrink-0 flex-col border-r border-line bg-[var(--card-bg-soft)]">
          <div className="shrink-0 px-2.5 py-2.5">
            <GlassButton size="xs" variant="glass" className="w-full" onClick={startNew} title="新增一套智能体配置">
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
                        {item.source === "YAML" ? " · YAML" : ""}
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

        <main className="min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-5 py-4" aria-busy={loadingDetail}>
          {error && (
            <div className="mb-3 rounded-[10px] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--danger)_8%,transparent)] px-3 py-2 text-[11.5px] leading-relaxed break-words whitespace-pre-wrap text-[var(--danger)]">
              {error}
            </div>
          )}
          {!isNew && detail?.error && (
            <div className="mb-3 rounded-[10px] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] px-3 py-2 text-[11.5px] leading-relaxed break-words whitespace-pre-wrap text-[var(--danger)]">
              上次装配失败：{detail.error}
            </div>
          )}
          {optionsError && (
            <div className="mb-3 rounded-[10px] border border-line px-3 py-2 text-[11px] leading-relaxed text-faint">
              {optionsError}（仍可手动编辑高级配置）
            </div>
          )}
          {readOnly && (
            <div className="mb-3 rounded-[10px] border border-[color-mix(in_srgb,var(--accent)_30%,transparent)] bg-[var(--accent-soft)] px-3 py-2 text-[11.5px] leading-relaxed text-dim">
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
                loadingDetail && "pointer-events-none opacity-55",
              )}
            >
              <div className="mb-4 flex flex-wrap items-center gap-1 border-b border-line">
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
                )}
                onAnimationEnd={(event) => {
                  if (event.target === event.currentTarget) setTabSlide("none");
                }}
              >
              {tab === "basic" && (
                <div className="flex max-w-[640px] flex-col gap-3.5">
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
              )}

              {tab === "model" && (
                <div className="flex max-w-[640px] flex-col gap-3.5">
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
                      value={readOnly && config.module?.aiApi?.baseUrl === MASKED_VALUE ? "" : (config.module?.aiApi?.baseUrl ?? "")}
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
                    label="API Key"
                    hint={
                      clearApiKey
                        ? "保存后将清除已保存的密钥"
                        : detail?.apiKeySet || apiKey
                          ? "密钥不会回显；留空表示沿用已保存的密钥"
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
                              : detail?.apiKeySet
                                ? readOnly
                                  ? "已配置（留空沿用 YAML 密钥）"
                                  : "已配置（留空不修改）"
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
                      {(detail?.apiKeySet || apiKey) && (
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
                  <div className="grid gap-3.5 sm:grid-cols-2">
                    <Field label="Completions 路径" hint={readOnly ? "可直接修改并覆盖 YAML 配置" : undefined}>
                      <input
                        className="field font-mono"
                        value={config.module?.aiApi?.completionsPath ?? ""}
                        placeholder="v1/chat/completions"
                        onChange={(e) => updateAiApi({ completionsPath: e.currentTarget.value })}
                      />
                    </Field>
                    <Field label="Embeddings 路径" hint={readOnly ? "可直接修改并覆盖 YAML 配置" : undefined}>
                      <input
                        className="field font-mono"
                        value={config.module?.aiApi?.embeddingsPath ?? ""}
                        placeholder="v1/embeddings"
                        onChange={(e) => updateAiApi({ embeddingsPath: e.currentTarget.value })}
                      />
                    </Field>
                  </div>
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
                </div>
              )}

              {tab === "prompt" && (
                readOnly ? (
                  <div className="max-w-[640px] rounded-[12px] border border-line bg-[var(--card-bg-soft)] px-4 py-8 text-center">
                    <p className="text-[12.5px] font-medium text-ink">系统提示词已脱敏隐藏</p>
                    <p className="mt-1.5 text-[11.5px] leading-relaxed text-faint">
                      该智能体由 YAML 文件配置，提示词内容不返回前端、不可查看，也不可修改。
                    </p>
                  </div>
                ) : (
                <div className="flex max-w-[820px] flex-col gap-3">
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
                        className="field font-mono"
                        style={{ minHeight: 380, lineHeight: 1.65 }}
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
                      className="field max-w-[300px]"
                      value={toolSearch}
                      placeholder="搜索工具名称、主题或方法名…"
                      onChange={(e) => setToolSearch(e.currentTarget.value)}
                    />
                    <span className="text-[11px] text-faint">
                      已选 {localSelectedNames.size} 个 · 共 {options.localMcpServices.length} 个可用内置 MCP 工具
                    </span>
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
                    <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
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
                <AgentAdvancedEditor
                  config={config}
                  readOnly={readOnly}
                  pluginNames={options.pluginNames}
                  onChange={updateConfig}
                />
              )}
              </div>
            </div>
          )}
        </main>
      </div>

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