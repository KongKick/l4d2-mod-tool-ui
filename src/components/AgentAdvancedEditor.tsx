/**
 * 高级配置：提供「拓扑视图 + 表单配置」两种编辑方式。
 *
 * <p>拓扑视图按项目 ADK 装配架构展示 Runner → 工作流（可嵌套工作流/子智能体）→ 子智能体，
 * 点击节点在右侧检查器直接编辑；表单配置保留卡片式完整编辑。
 * 工作流的 subAgents 支持引用子智能体，也支持引用排在前面的其它工作流。
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import type {
  AgentConfigData,
  AgentSkill,
  AgentSubAgentConfig,
  AgentToolMcp,
  AgentWorkflowConfig,
} from "../api";
import {
  AgentTopologyGraph,
  TOPOLOGY_MAX_ZOOM,
  TOPOLOGY_MIN_ZOOM,
  clampTopologyZoom,
} from "./AgentTopologyGraph";
import type {
  AgentTopologyGraphHandle,
  GraphOffsets,
  GraphSelection,
} from "./AgentTopologyGraph";
import { GlassButton } from "./GlassButton";
import { Icon } from "./Icon";
import type { IconName } from "./Icon";
import { cx } from "../lib/cx";
import { prefersReducedMotion } from "../lib/motion";
import {
  analyzeWorkflowConnections,
  attachChildWithoutConnection,
  collectAgentConnectionIssues,
  connectWorkflowConnection,
  detachChildWithHeal,
  disconnectWorkflowConnection,
  renameConnectionReferences,
  reorderWorkflowChildren,
  retypeWorkflow,
} from "../lib/agentWorkflowConnections";
import type { ConnectionMutationResult } from "../lib/agentWorkflowConnections";

type AgentModule = NonNullable<AgentConfigData["module"]>;
type AgentChatModel = NonNullable<AgentModule["chatModel"]>;
type ViewMode = "graph" | "form";
type WorkflowType = "sequential" | "parallel" | "loop";
type RemoteKind = "streamableHttp" | "sse" | "stdio";

interface Props {
  config: AgentConfigData;
  readOnly: boolean;
  /** 后端已注册的 ADK 插件 Bean 名称（/api/v1/aiAgent/options） */
  pluginNames: string[];
  onChange: (updater: (prev: AgentConfigData) => AgentConfigData) => void;
}

const MASKED_INSTRUCTION = "【提示词已脱敏】";
const LABEL_CLASS = "mb-1 block text-[11.5px] font-medium text-dim";
const HINT_CLASS = "mt-1 block text-[10.5px] leading-relaxed text-faint";
const ERROR_CLASS = "mt-1 block text-[10.5px] leading-relaxed text-[var(--danger)]";
const INVALID_FIELD_CLASS = "border-[color-mix(in_srgb,var(--danger)_55%,transparent)]";

const WORKFLOW_TYPES: { key: WorkflowType; label: string; desc: string }[] = [
  { key: "sequential", label: "串行 sequential", desc: "按选定顺序逐个执行子节点，上一个输出可通过 outputKey 传给下一个" },
  { key: "parallel", label: "并行 parallel", desc: "同时运行多个子节点，适合并行检索、对比分析、多路质检" },
  { key: "loop", label: "循环 loop", desc: "反复执行子节点组合，直到达到最大轮数或由子智能体结束循环" },
];

const REMOTE_KINDS: { key: RemoteKind; label: string; desc: string }[] = [
  { key: "streamableHttp", label: "Streamable HTTP", desc: "推荐的新式远程 MCP 协议" },
  { key: "sse", label: "SSE", desc: "旧式 HTTP SSE 长连接协议" },
  { key: "stdio", label: "stdio", desc: "本机子进程 MCP，通过标准输入输出通信" },
];

function isLocalTool(tool: AgentToolMcp | null | undefined): boolean {
  return Boolean(tool && tool.local && typeof tool.local.name === "string" && tool.local.name.trim());
}

function trimOrEmpty(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** 焦点位于输入框/文本域/下拉框或可编辑区域时，Delete 键保持原生编辑行为，不触发节点删除 */
function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const tagName = target.tagName;
  if (tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT") return true;
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

function uniqueName(prefix: string, existing: Iterable<string>): string {
  const used = new Set(Array.from(existing, (name) => name.trim()));
  let index = 1;
  while (used.has(`${prefix}${index}`)) index += 1;
  return `${prefix}${index}`;
}

function workflowTypeKey(type?: string | null): WorkflowType {
  const normalized = (type ?? "").trim().toLowerCase();
  if (normalized === "parallel") return "parallel";
  if (normalized === "loop") return "loop";
  return "sequential";
}

function workflowTypeMeta(type?: string | null): { key: WorkflowType; label: string; desc: string } {
  const key = workflowTypeKey(type);
  return WORKFLOW_TYPES.find((item) => item.key === key) ?? WORKFLOW_TYPES[0];
}

function workflowDefinitionMap(workflows: AgentWorkflowConfig[]): Map<string, AgentWorkflowConfig> {
  const map = new Map<string, AgentWorkflowConfig>();
  workflows.forEach((workflow) => {
    const name = trimOrEmpty(workflow.name);
    if (name && !map.has(name)) map.set(name, workflow);
  });
  return map;
}

/** 收集某工作流自身及通过 subAgents 可达的所有工作流名称（用于循环引用判断） */
function collectWorkflowClosure(workflows: AgentWorkflowConfig[], startNameRaw: string): Set<string> {
  const map = workflowDefinitionMap(workflows);
  const visited = new Set<string>();
  const visit = (rawName: string): void => {
    const name = rawName.trim();
    if (!name || visited.has(name)) return;
    visited.add(name);
    const workflow = map.get(name);
    if (!workflow) return;
    for (const sub of workflow.subAgents ?? []) {
      const subName = trimOrEmpty(sub);
      if (map.has(subName)) visit(subName);
    }
  };
  visit(startNameRaw);
  return visited;
}

/**
 * 确保被引用的子工作流定义排在目标工作流之前（配置要求工作流只能引用定义在它前面的工作流）。
 * 仅当原本顺序不满足时，把子工作流及其依赖闭包作为一组按拓扑序移动到目标工作流之前，其它工作流相对顺序不变。
 */
function ensureWorkflowBeforeTarget(
  workflows: AgentWorkflowConfig[],
  childName: string,
  parentName: string,
): AgentWorkflowConfig[] {
  const childIndex = workflows.findIndex((workflow) => trimOrEmpty(workflow.name) === childName);
  const parentIndex = workflows.findIndex((workflow) => trimOrEmpty(workflow.name) === parentName);
  if (childIndex < 0 || parentIndex < 0 || childIndex < parentIndex) return workflows;

  const movingNames = collectWorkflowClosure(workflows, childName);
  movingNames.add(childName);
  const moving = workflows.filter((workflow) => movingNames.has(trimOrEmpty(workflow.name)));
  const remaining = workflows.filter((workflow) => !movingNames.has(trimOrEmpty(workflow.name)));

  const originalOrder = new Map<string, number>();
  moving.forEach((workflow, index) => {
    const name = trimOrEmpty(workflow.name);
    if (name && !originalOrder.has(name)) originalOrder.set(name, index);
  });
  const indegree = new Map<string, number>();
  const dependents = new Map<string, Set<string>>();
  moving.forEach((workflow) => {
    const name = trimOrEmpty(workflow.name);
    if (name && !indegree.has(name)) indegree.set(name, 0);
  });
  moving.forEach((workflow) => {
    const parent = trimOrEmpty(workflow.name);
    if (!parent) return;
    for (const sub of workflow.subAgents ?? []) {
      const child = trimOrEmpty(sub);
      if (!child || child === parent || !movingNames.has(child) || !indegree.has(child)) continue;
      const children = dependents.get(child) ?? new Set<string>();
      if (!children.has(parent)) {
        children.add(parent);
        dependents.set(child, children);
        indegree.set(parent, (indegree.get(parent) ?? 0) + 1);
      }
    }
  });

  const sortByOriginalOrder = (a: AgentWorkflowConfig, b: AgentWorkflowConfig) =>
    (originalOrder.get(trimOrEmpty(a.name)) ?? 0) - (originalOrder.get(trimOrEmpty(b.name)) ?? 0);
  const ready = moving
    .filter((workflow) => (indegree.get(trimOrEmpty(workflow.name)) ?? 0) === 0)
    .sort(sortByOriginalOrder);
  const sorted: AgentWorkflowConfig[] = [];
  while (ready.length > 0) {
    const current = ready.shift();
    if (!current) break;
    sorted.push(current);
    const currentName = trimOrEmpty(current.name);
    for (const dependentName of dependents.get(currentName) ?? []) {
      const next = (indegree.get(dependentName) ?? 0) - 1;
      indegree.set(dependentName, next);
      if (next === 0) {
        const node = moving.find((workflow) => trimOrEmpty(workflow.name) === dependentName);
        if (node) {
          ready.push(node);
          ready.sort(sortByOriginalOrder);
        }
      }
    }
  }
  if (sorted.length < moving.length) {
    const included = new Set(sorted.map((workflow) => trimOrEmpty(workflow.name)));
    for (const workflow of moving) {
      const name = trimOrEmpty(workflow.name);
      if (!included.has(name)) {
        sorted.push(workflow);
        included.add(name);
      }
    }
  }

  const targetIndex = remaining.findIndex((workflow) => trimOrEmpty(workflow.name) === parentName);
  remaining.splice(targetIndex >= 0 ? targetIndex : remaining.length, 0, ...sorted);
  return remaining;
}

function remoteToolKind(tool: AgentToolMcp): RemoteKind {
  if (tool.streamableHttp) return "streamableHttp";
  if (tool.sse) return "sse";
  return "stdio";
}

function remotePayload(tool: AgentToolMcp): Record<string, unknown> {
  const kind = remoteToolKind(tool);
  const payload = tool[kind];
  return payload && typeof payload === "object" && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : {};
}

function numberOrNull(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/** 收集从入口可达的节点名称（子智能体 / 工作流），用于标出未接入运行链的节点 */
function collectReachable(entry: string, workflowMap: Map<string, AgentWorkflowConfig>): Set<string> {
  const reachable = new Set<string>();
  const visit = (rawName: string, stack: Set<string>) => {
    const name = rawName.trim();
    if (!name || stack.has(name)) return;
    reachable.add(name);
    const workflow = workflowMap.get(name);
    if (!workflow) return;
    const nextStack = new Set(stack);
    nextStack.add(name);
    for (const subAgent of workflow.subAgents ?? []) {
      visit(subAgent, nextStack);
    }
  };
  visit(entry, new Set());
  return reachable;
}

/** 失焦或回车时才提交的名称输入：避免改名过程中反复重写工作流引用 */
function CommitInput({
  value,
  onCommit,
  disabled,
  className,
  placeholder,
  title,
}: {
  value: string;
  onCommit: (next: string) => void;
  disabled?: boolean;
  className?: string;
  placeholder?: string;
  title?: string;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    setDraft(value);
  }, [value]);
  return (
    <input
      className={className}
      value={draft}
      disabled={disabled}
      placeholder={placeholder}
      title={title}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={() => {
        if (draft.trim() !== value.trim()) onCommit(draft.trim());
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          setDraft(value);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

function SectionHeader({
  icon,
  title,
  count,
  desc,
  action,
}: {
  icon: IconName;
  title: string;
  count?: number;
  desc: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start gap-3 border-b border-line px-3.5 py-3">
      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[9px] border border-line bg-[var(--card-bg)] text-[var(--accent)]">
        <Icon name={icon} size={14} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-[12.5px] font-semibold text-ink">{title}</h3>
          {typeof count === "number" && (
            <span className="rounded-full border border-line px-1.5 py-0.5 font-mono text-[10px] text-faint">
              {count}
            </span>
          )}
        </div>
        <p className="mt-0.5 text-[10.5px] leading-relaxed text-faint">{desc}</p>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

function AgentFields({
  agent,
  agentNames,
  readOnly,
  compact = false,
  onRename,
  onUpdate,
}: {
  agent: AgentSubAgentConfig;
  agentNames: string[];
  readOnly: boolean;
  compact?: boolean;
  onRename: (next: string) => void;
  onUpdate: (patch: Partial<AgentSubAgentConfig>) => void;
}) {
  const name = agent.name ?? "";
  const trimmed = name.trim();
  const duplicate = Boolean(trimmed) && agentNames.filter((item) => item === trimmed).length > 1;
  const nameError = !trimmed ? "名称不能为空" : duplicate ? "名称与其他子智能体重复" : null;
  /** YAML 只读或继承来的隐藏提示词：只显示脱敏说明，不把占位符当成正文展示给用户 */
  const hiddenInstruction =
    readOnly || Boolean(agent.promptHidden) || (agent.instruction ?? "").trim() === MASKED_INSTRUCTION;
  return (
    <>
      <div className={cx("grid gap-3", compact ? "grid-cols-1" : "md:grid-cols-2")}>
        <label className="block">
          <span className={LABEL_CLASS}>名称 name（唯一标识）</span>
          <CommitInput
            className={cx("field font-mono", nameError && INVALID_FIELD_CLASS)}
            value={name}
            disabled={readOnly}
            placeholder="例如 searchAgent"
            onCommit={onRename}
          />
          {nameError ? (
            <span className={ERROR_CLASS}>{nameError}</span>
          ) : (
            <span className={HINT_CLASS}>工作流通过该名称引用；改名会自动同步工作流与 Runner 中的引用。</span>
          )}
        </label>
        <label className="block">
          <span className={LABEL_CLASS}>输出变量 outputKey</span>
          <input
            className="field font-mono"
            disabled={readOnly}
            value={agent.outputKey ?? ""}
            placeholder="例如 generated_code"
            onChange={(event) => onUpdate({ outputKey: event.currentTarget.value })}
          />
          <span className={HINT_CLASS}>写入会话状态，后续提示词中可用 {"{outputKey}"} 引用。</span>
        </label>
      </div>
      <label className="mt-3 block">
        <span className={LABEL_CLASS}>描述 description</span>
        <input
          className="field"
          disabled={readOnly}
          value={agent.description ?? ""}
          placeholder="说明该子智能体的职责，供其他智能体或调试时识别"
          onChange={(event) => onUpdate({ description: event.currentTarget.value })}
        />
      </label>
      <label className="mt-3 block">
        <span className={LABEL_CLASS}>系统提示词 instruction{hiddenInstruction ? "（已隐藏）" : ""}</span>
        <textarea
          className="field font-mono"
          style={{ minHeight: compact ? 170 : 112, lineHeight: 1.6 }}
          disabled={readOnly || hiddenInstruction}
          value={hiddenInstruction ? "" : (agent.instruction ?? "")}
          placeholder={hiddenInstruction ? "提示词已隐藏，保存时自动带入并继续隐藏" : "描述角色、能力边界、回答风格以及如何使用工具…"}
          onChange={(event) => onUpdate({ instruction: event.currentTarget.value })}
        />
        {hiddenInstruction && (
          <span className={HINT_CLASS}>
            {readOnly
              ? "该智能体由 YAML 文件配置，提示词不返回前端，不可查看或修改。"
              : "该提示词继承自隐藏来源，不显示真实内容；保存时自动保留，新增子智能体请单独填写提示词。"}
          </span>
        )}
      </label>
    </>
  );
}

function WorkflowFields({
  workflow,
  workflowIndex,
  workflowNames,
  agentNames,
  readOnly,
  compact = false,
  onRename,
  onPatch,
  onToggleSub,
  onMoveSub,
}: {
  workflow: AgentWorkflowConfig;
  workflowIndex: number;
  workflowNames: string[];
  agentNames: string[];
  readOnly: boolean;
  compact?: boolean;
  onRename: (next: string) => void;
  onPatch: (patch: Partial<AgentWorkflowConfig>) => void;
  onToggleSub: (name: string, checked: boolean) => void;
  onMoveSub: (subIndex: number, delta: -1 | 1) => void;
}) {
  const typeMeta = workflowTypeMeta(workflow.type);
  const typeKey = typeMeta.key;
  const workflowName = workflow.name ?? "";
  const trimmedName = workflowName.trim();
  const duplicate =
    Boolean(trimmedName) && workflowNames.filter((item) => item === trimmedName).length > 1;
  const nameError = !trimmedName ? "名称不能为空" : duplicate ? "工作流名称重复" : null;
  const selectedSubAgents = workflow.subAgents ?? [];
  const connectionAnalysis = analyzeWorkflowConnections(workflow);
  const agentSet = new Set(agentNames.filter(Boolean));
  const workflowFirstIndex = new Map<string, number>();
  workflowNames.forEach((name, index) => {
    if (name && !workflowFirstIndex.has(name)) workflowFirstIndex.set(name, index);
  });

  const candidateAgents = agentNames.filter((name) => Boolean(name) && !selectedSubAgents.includes(name));
  const earlierWorkflowNames = Array.from(
    new Set(workflowNames.slice(0, workflowIndex).filter((name) => Boolean(name))),
  );
  const candidateWorkflows = earlierWorkflowNames.filter((name) => !selectedSubAgents.includes(name));

  return (
    <>
      <div className={cx("grid gap-3", compact ? "grid-cols-1" : "md:grid-cols-2")}>
        <label className="block">
          <span className={LABEL_CLASS}>工作流名称 name</span>
          <CommitInput
            className={cx("field font-mono", nameError && INVALID_FIELD_CLASS)}
            value={workflowName}
            disabled={readOnly}
            placeholder="例如 mainWorkflow"
            onCommit={onRename}
          />
          {nameError ? (
            <span className={ERROR_CLASS}>{nameError}</span>
          ) : (
            <span className={HINT_CLASS}>可在其它工作流中作为子节点引用，也可作为 Runner 入口。</span>
          )}
        </label>
        <div className="block">
          <span className={LABEL_CLASS}>编排类型 type</span>
          <div className="flex flex-wrap gap-1.5">
            {WORKFLOW_TYPES.map((item) => {
              const active = typeKey === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  disabled={readOnly}
                  title={item.desc}
                  onClick={() => onPatch({ type: item.key })}
                  className={cx(
                    "rounded-[8px] border px-2.5 py-1.5 text-[11px] transition-colors",
                    active
                      ? "border-[color-mix(in_srgb,var(--accent)_50%,transparent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                      : "border-line bg-[var(--card-bg-soft)] text-dim hover:text-ink",
                  )}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
          <span className={HINT_CLASS}>{typeMeta.desc}</span>
        </div>
      </div>

      <label className="mt-3 block">
        <span className={LABEL_CLASS}>描述 description</span>
        <input
          className="field"
          disabled={readOnly}
          value={workflow.description ?? ""}
          placeholder="说明该工作流的用途，便于在拓扑图中识别"
          onChange={(event) => onPatch({ description: event.currentTarget.value })}
        />
      </label>

      {typeKey === "loop" && (
        <label className="mt-3 block max-w-[200px]">
          <span className={LABEL_CLASS}>最大轮数 maxIterations</span>
          <input
            type="number"
            min={1}
            step={1}
            className="field font-mono"
            disabled={readOnly}
            value={workflow.maxIterations ?? ""}
            placeholder="3"
            onChange={(event) => onPatch({ maxIterations: numberOrNull(event.currentTarget.value) })}
          />
          <span className={HINT_CLASS}>仅 loop 类型生效；留空时后端按 3 处理。</span>
        </label>
      )}

      <div className="mt-3">
        <span className={LABEL_CLASS}>子节点 subAgents（可嵌套智能体 / 工作流）</span>
        <span className={HINT_CLASS}>
          串行 / 循环按连线顺序执行，并行各分支同时执行；新增子节点不会自动连线，需在拓扑画布中手动接线，存在未连线节点时不能保存。
        </span>
        {selectedSubAgents.length === 0 ? (
          <p className="rounded-[8px] border border-dashed border-[color-mix(in_srgb,var(--danger)_45%,transparent)] px-2.5 py-2 text-[11px] text-[var(--danger)]">
            至少需要选择一个子智能体或子工作流。
          </p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {selectedSubAgents.map((subAgentName, subIndex) => {
              const trimmedRef = subAgentName.trim();
              const isAgentRef = agentSet.has(trimmedRef);
              const workflowRefIndex = workflowFirstIndex.get(trimmedRef);
              const isWorkflowRef = !isAgentRef && workflowRefIndex !== undefined;
              const missing = !isAgentRef && workflowRefIndex === undefined;
              const forwardWorkflow = isWorkflowRef && workflowRefIndex !== undefined && workflowRefIndex >= workflowIndex;
              const flowDisconnected =
                connectionAnalysis.explicit && !connectionAnalysis.connectedNames.has(trimmedRef);
              const issue = missing
                ? trimmedRef
                  ? "未找到对应智能体或工作流"
                  : "节点名称不能为空"
                : forwardWorkflow
                  ? "该工作流需定义在当前工作流之前"
                  : null;
              return (
                <div
                  key={`${subIndex}-${subAgentName}`}
                  className={cx(
                    "flex items-center gap-2 rounded-[8px] border bg-[var(--card-bg-soft)] px-2.5 py-1.5",
                    issue
                      ? "border-[color-mix(in_srgb,var(--danger)_45%,transparent)]"
                      : flowDisconnected
                        ? "border-[rgba(245,158,11,0.55)]"
                        : "border-line",
                  )}
                >
                  <span className="flex h-4.5 min-w-4.5 items-center justify-center rounded-full border border-line px-1 font-mono text-[9.5px] text-faint">
                    {subIndex + 1}
                  </span>
                  <span
                    className={cx(
                      "shrink-0 rounded-[5px] px-1.5 py-0.5 text-[9px] font-medium",
                      isAgentRef && "bg-[var(--accent-soft)] text-[var(--accent)]",
                      isWorkflowRef && "bg-[rgba(96,165,250,0.14)] text-[#93c5fd]",
                      missing && "bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] text-[var(--danger)]",
                    )}
                  >
                    {isAgentRef ? "智能体" : isWorkflowRef ? "工作流" : "引用异常"}
                  </span>
                  <span
                    className={cx(
                      "min-w-0 flex-1 break-all font-mono text-[11.5px]",
                      issue ? "text-[var(--danger)]" : "text-ink",
                    )}
                  >
                    {subAgentName || "（空名称）"}
                  </span>
                  {issue && <span className="shrink-0 text-[10px] text-[var(--danger)]">{issue}</span>}
                  {!issue && flowDisconnected && (
                    <span
                      className="shrink-0 rounded-full border border-[rgba(245,158,11,0.5)] bg-[rgba(245,158,11,0.12)] px-1.5 py-0.5 text-[9.5px] font-medium text-[#fbbf24]"
                      title="该节点尚未连入工作流，请到拓扑画布连线；未连线时无法保存"
                    >
                      未连线
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={readOnly || subIndex === 0}
                    title="上移执行顺序"
                    className="flex h-5 w-5 items-center justify-center rounded-[6px] text-faint transition-colors hover:bg-[var(--card-bg)] hover:text-ink disabled:cursor-not-allowed disabled:opacity-35"
                    onClick={() => onMoveSub(subIndex, -1)}
                  >
                    <Icon name="chevron" size={11} className="-rotate-90" />
                  </button>
                  <button
                    type="button"
                    disabled={readOnly || subIndex === selectedSubAgents.length - 1}
                    title="下移执行顺序"
                    className="flex h-5 w-5 items-center justify-center rounded-[6px] text-faint transition-colors hover:bg-[var(--card-bg)] hover:text-ink disabled:cursor-not-allowed disabled:opacity-35"
                    onClick={() => onMoveSub(subIndex, 1)}
                  >
                    <Icon name="chevron" size={11} className="rotate-90" />
                  </button>
                  <button
                    type="button"
                    disabled={readOnly}
                    title="从工作流中移出"
                    className="flex h-5 w-5 items-center justify-center rounded-[6px] text-faint transition-colors hover:bg-[var(--card-bg)] hover:text-[var(--danger)] disabled:cursor-not-allowed disabled:opacity-35"
                    onClick={() => onToggleSub(subAgentName, false)}
                  >
                    <Icon name="close" size={11} />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {(candidateAgents.length > 0 || candidateWorkflows.length > 0) && (
          <div className="mt-2 flex flex-col gap-1.5">
            {candidateAgents.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10.5px] text-faint">添加子智能体：</span>
                {candidateAgents.map((name) => (
                  <button
                    key={`agent-${name}`}
                    type="button"
                    disabled={readOnly}
                    onClick={() => onToggleSub(name, true)}
                    className="rounded-full border border-line bg-[var(--card-bg-soft)] px-2 py-0.5 font-mono text-[10.5px] text-dim transition-colors hover:border-[color-mix(in_srgb,var(--accent)_45%,transparent)] hover:text-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    + {name}
                  </button>
                ))}
              </div>
            )}
            {candidateWorkflows.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10.5px] text-faint">添加子工作流（需先定义）：</span>
                {candidateWorkflows.map((name) => (
                  <button
                    key={`workflow-${name}`}
                    type="button"
                    disabled={readOnly}
                    onClick={() => onToggleSub(name, true)}
                    className="rounded-full border border-[rgba(96,165,250,0.35)] bg-[rgba(96,165,250,0.1)] px-2 py-0.5 font-mono text-[10.5px] text-[#93c5fd] transition-colors hover:border-[rgba(96,165,250,0.65)] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    + {name}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}

type CanvasCardRect = { left: number; top: number; width: number; height: number };

/** 全屏画布「共享元素」几何：把内联画布卡片的矩形换算成全屏层起始位置的 CSS 变量。
 *  等比缩放（取宽度比）+ 底部裁切，和项目弹窗打开一样避免非等比拉伸文字；节点上没有矩形时清掉变量回退为不位移。 */
function applyMaximizeGeometry(node: HTMLElement, rect: CanvasCardRect | null) {
  const viewWidth = window.innerWidth;
  const viewHeight = window.innerHeight;
  if (!rect || viewWidth < 2 || viewHeight < 2 || rect.width < 2 || rect.height < 2) {
    node.style.removeProperty("--agent-max-dx");
    node.style.removeProperty("--agent-max-dy");
    node.style.removeProperty("--agent-max-scale");
    node.style.removeProperty("--agent-max-clip");
    return;
  }
  const scale = Math.max(0.25, Math.min(0.92, rect.width / viewWidth));
  const scaledHeight = viewHeight * scale;
  // 等比缩放后比卡片更高时，把底部裁掉一截，起始帧恰好贴合内联卡片的可视高度
  const clipBottom =
    scaledHeight > rect.height ? Math.min(86, Math.max(0, (1 - rect.height / scaledHeight) * 100)) : 0;
  node.style.setProperty("--agent-max-dx", `${rect.left}px`);
  node.style.setProperty("--agent-max-dy", `${rect.top}px`);
  node.style.setProperty("--agent-max-scale", scale.toFixed(4));
  node.style.setProperty("--agent-max-clip", `${clipBottom.toFixed(2)}%`);
}

export function AgentAdvancedEditor({ config, readOnly, pluginNames, onChange }: Props) {
  const [viewMode, setViewMode] = useState<ViewMode>("graph");
  /** 拓扑视图 ↔ 表单配置切换时下方内容的滑入方向：forward 从右侧进，backward 从左侧进，none 不播放 */
  const [viewSlide, setViewSlide] = useState<"none" | "forward" | "backward">("none");
  const [selected, setSelected] = useState<GraphSelection | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  /** 全屏画布阶段：closed 内联显示；open 全屏展开；closing 播放「收回内联卡片」动画，结束后再卸载全屏层 */
  const [maxStage, setMaxStage] = useState<"closed" | "open" | "closing">("closed");
  const maximized = maxStage === "open";
  const [zoom, setZoom] = useState(1);
  /** 拓扑画布图节点的手动拖拽偏移（节点 id → dx/dy）；仅保存在当前页面会话内，切换智能体或重置布局时清空 */
  const [layoutOffsets, setLayoutOffsets] = useState<GraphOffsets>({});
  /** 已折叠的工作流节点 id（按节点路径 id）；内联与全屏画布共享，折叠只影响展示，不写入配置 */
  const [collapsedWorkflowIds, setCollapsedWorkflowIds] = useState<Set<string>>(() => new Set());
  const toggleWorkflowCollapsed = (workflowId: string, collapsed: boolean) => {
    setCollapsedWorkflowIds((previous) => {
      const next = new Set(previous);
      if (collapsed) next.add(workflowId);
      else next.delete(workflowId);
      return next;
    });
  };
  /** 拖入工作流触发结构调整后重新适应画布，确保新归属的节点完整可见 */
  const [attachFitVersion, setAttachFitVersion] = useState(0);
  /** 内联与全屏门户各自持有画布句柄：全屏收回动画期间两个画布会短暂并存，避免共享同一个 ref 被卸载置空 */
  const inlineGraphRef = useRef<AgentTopologyGraphHandle | null>(null);
  const fullscreenGraphRef = useRef<AgentTopologyGraphHandle | null>(null);
  const hasLayoutOffsets = Object.keys(layoutOffsets).length > 0;

  /** 内联画布卡片、全屏层节点，以及放大前的卡片矩形（全屏层从这里展开 / 收回） */
  const inlineCanvasCardRef = useRef<HTMLDivElement | null>(null);
  const maxPortalRef = useRef<HTMLDivElement | null>(null);
  const maxRectRef = useRef<CanvasCardRect | null>(null);

  // 全屏画布期间锁住页面滚动；Esc 触发「还原窗口」走收回动画（closing 阶段同样拦截）
  useEffect(() => {
    if (maxStage === "closed") return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMaximized();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [maxStage]);

  // 收回动画结束（或动画被系统关闭）后的兜底卸载：正常由全屏层 onAnimationEnd 先一步置为 closed
  useEffect(() => {
    if (maxStage !== "closing") return;
    const timer = window.setTimeout(() => setMaxStage("closed"), 360);
    return () => window.clearTimeout(timer);
  }, [maxStage]);

  // 全屏层展开 / 开始收回时写入共享元素几何变量：展开用点击时记下的卡片矩形；收回时实时重测内联卡片，落点更准
  useLayoutEffect(() => {
    const node = maxPortalRef.current;
    if (!node || maxStage === "closed") return;
    if (maxStage === "open") {
      applyMaximizeGeometry(node, maxRectRef.current);
      return;
    }
    const card = inlineCanvasCardRef.current;
    if (card) {
      const rect = card.getBoundingClientRect();
      applyMaximizeGeometry(node, { left: rect.left, top: rect.top, width: rect.width, height: rect.height });
    } else {
      applyMaximizeGeometry(node, maxRectRef.current);
    }
  }, [maxStage]);

  // 子智能体拖入工作流后自动适应画布，避免追加到工作流末尾的新节点落在当前视口外
  useLayoutEffect(() => {
    if (attachFitVersion === 0) return;
    (fullscreenGraphRef.current ?? inlineGraphRef.current)?.fitView();
  }, [attachFitVersion]);

  /** 放大占满程序窗口：记下内联画布卡片的矩形，全屏层从该位置展开 */
  function openMaximized() {
    const card = inlineCanvasCardRef.current;
    if (card) {
      const rect = card.getBoundingClientRect();
      maxRectRef.current = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    } else {
      maxRectRef.current = null;
    }
    setMaxStage("open");
  }

  /** 还原窗口：先播放「收回内联卡片」动画，动画结束后再卸载全屏层；减少动效时直接切回 */
  function closeMaximized() {
    if (maxStage !== "open") return;
    if (prefersReducedMotion() || !maxRectRef.current) {
      setMaxStage("closed");
      return;
    }
    setMaxStage("closing");
  }

  function closeInspector() {
    setSelected(null);
    setInspectorOpen(false);
  }

  /** 切换拓扑 / 表单视图：按分段按钮的左右顺序决定内容滑入方向（表单在右、拓扑在左） */
  function switchViewMode(next: ViewMode) {
    if (next === viewMode) return;
    if (prefersReducedMotion()) {
      setViewSlide("none");
    } else {
      setViewSlide(next === "form" ? "forward" : "backward");
    }
    setViewMode(next);
  }

  function handleGraphSelect(selection: GraphSelection | null) {
    setSelected(selection);
    if (selection) setInspectorOpen(true);
  }

  const module = config.module ?? {};
  const agents = module.agents ?? [];
  const workflows = module.agentWorkflows ?? [];
  const runner = module.runner ?? { agentName: "", pluginNameList: [] };
  const skills = module.chatModel?.skillList ?? [];
  const allTools = module.chatModel?.toolMcpList ?? [];
  const remoteTools = allTools.filter((tool) => !isLocalTool(tool));

  const agentNames = agents.map((agent) => trimOrEmpty(agent.name));
  const workflowNames = workflows.map((workflow) => trimOrEmpty(workflow.name));
  const runnerName = trimOrEmpty(runner.agentName);
  const defaultEntryName =
    workflows.length > 0
      ? trimOrEmpty(workflows[workflows.length - 1].name)
      : trimOrEmpty(agents[agents.length - 1]?.name);
  const entryName = runnerName || defaultEntryName;
  const runnerUnknown = Boolean(runnerName) && ![...agentNames, ...workflowNames].includes(runnerName);
  const pluginCandidates = Array.from(
    new Set([...pluginNames, ...(runner.pluginNameList ?? [])].map((name) => name.trim()).filter(Boolean)),
  );
  const selectedPlugins = new Set(runner.pluginNameList ?? []);

  const workflowMap = new Map<string, AgentWorkflowConfig>();
  workflows.forEach((workflow) => {
    const name = trimOrEmpty(workflow.name);
    if (name && !workflowMap.has(name)) workflowMap.set(name, workflow);
  });
  const reachableNames = collectReachable(entryName, workflowMap);
  const unusedAgents = agents.filter((agent) => {
    const name = trimOrEmpty(agent.name);
    return Boolean(name) && !reachableNames.has(name);
  });
  const unusedWorkflows = workflows.filter((workflow) => {
    const name = trimOrEmpty(workflow.name);
    return Boolean(name) && !reachableNames.has(name);
  });

  function updateModule(updater: (current: AgentModule) => AgentModule) {
    if (readOnly) return;
    onChange((prev) => ({ ...prev, module: updater(prev.module ?? {}) }));
  }

  /** 更新 chatModel 中的 MCP / 技能扩展配置；YAML 配置下这两类也允许用户自定义 */
  function updateChatModelExtensions(updater: (current: AgentChatModel) => AgentChatModel) {
    onChange((prev) => {
      const currentModule = prev.module ?? {};
      return {
        ...prev,
        module: { ...currentModule, chatModel: updater(currentModule.chatModel ?? {}) },
      };
    });
  }

  /** 清理某个节点名称对应的全部手动拖拽偏移（含未接入态与工作流内部子路径） */
  function clearNodeLayoutOffsets(nodeKey: string) {
    if (!nodeKey) return;
    const encodedName = encodeURIComponent(nodeKey);
    setLayoutOffsets((previous) => {
      let changed = false;
      const next: GraphOffsets = {};
      for (const [key, value] of Object.entries(previous)) {
        const matchesNodeOccurrence = key
          .split("/")
          .some((segment) => segment === `ref:${encodedName}` || segment.startsWith(`ref:${encodedName}#`));
        const isNodeOffset =
          key === `unused-agent:${nodeKey}` ||
          key === `unused-wf:${nodeKey}` ||
          matchesNodeOccurrence;
        if (isNodeOffset) {
          changed = true;
          continue;
        }
        next[key] = value;
      }
      return changed ? next : previous;
    });
  }

  // ==================== 子智能体 agents ====================

  function addAgent() {
    if (readOnly) return;
    const name = uniqueName(
      "subAgent",
      agents.map((item) => item.name ?? ""),
    );
    updateModule((current) => {
      const list = [...(current.agents ?? [])];
      const next: AgentSubAgentConfig = { name, description: "", instruction: "", outputKey: "" };
      return { ...current, agents: [...list, next] };
    });
    setSelected({ kind: "agent", name });
  }

  function updateAgent(index: number, patch: Partial<AgentSubAgentConfig>) {
    updateModule((current) => {
      const list = [...(current.agents ?? [])];
      if (!list[index]) return current;
      list[index] = { ...list[index], ...patch };
      return { ...current, agents: list };
    });
  }

  function renameAgent(index: number, oldRawName: string, nextName: string) {
    updateModule((current) => {
      const list = [...(current.agents ?? [])];
      if (!list[index]) return current;
      const oldName = oldRawName;
      if (oldName === nextName) return current;
      list[index] = { ...list[index], name: nextName };
      // 同步工作流与 Runner 中对旧名称的引用（含显式连线）避免改名后引用失效
      const nextWorkflows = (current.agentWorkflows ?? []).map((workflow) => {
        const nextSubAgents = (workflow.subAgents ?? []).map((name) => (name === oldName ? nextName : name));
        return renameConnectionReferences({ ...workflow, subAgents: nextSubAgents }, oldName, nextName);
      });
      const nextRunner =
        oldName && current.runner?.agentName === oldName
          ? { ...current.runner, agentName: nextName }
          : current.runner;
      return { ...current, agents: list, agentWorkflows: nextWorkflows, runner: nextRunner };
    });
    setSelected((prev) =>
      prev?.kind === "agent" && prev.name === oldRawName.trim() ? { kind: "agent", name: nextName } : prev,
    );
  }

  function removeAgent(index: number) {
    if (readOnly) return;
    const target = agents[index];
    if (!target || agents.length <= 1) return;
    const removedName = trimOrEmpty(target.name);
    updateModule((current) => {
      const list = [...(current.agents ?? [])];
      if (list.length <= 1 || !list[index]) return current;
      const currentRemovedName = list[index].name ?? "";
      const nextAgents = list.filter((_, itemIndex) => itemIndex !== index);
      // 从工作流中移除节点时自动桥接它的上下游，避免旧工作流其它节点被意外断链
      const nextWorkflows = (current.agentWorkflows ?? []).map((workflow) =>
        detachChildWithHeal(workflow, currentRemovedName),
      );
      const nextRunner =
        currentRemovedName && current.runner?.agentName === currentRemovedName
          ? { ...current.runner, agentName: "" }
          : current.runner;
      return { ...current, agents: nextAgents, agentWorkflows: nextWorkflows, runner: nextRunner };
    });
    clearNodeLayoutOffsets(removedName);
    setSelected((prev) => (prev?.kind === "agent" && prev.name === removedName ? null : prev));
  }

  // ==================== 工作流 agentWorkflows ====================

  function addWorkflow() {
    if (readOnly) return;
    const name = uniqueName(
      "workflow",
      workflows.map((item) => item.name ?? ""),
    );
    const firstAgent = agentNames.find(Boolean) ?? "";
    updateModule((current) => {
      const workflowList = [...(current.agentWorkflows ?? [])];
      const next: AgentWorkflowConfig = {
        type: "sequential",
        name,
        description: "",
        maxIterations: 3,
        subAgents: firstAgent ? [firstAgent] : [],
      };
      return { ...current, agentWorkflows: [...workflowList, next] };
    });
    setSelected({ kind: "workflow", name });
  }

  function updateWorkflow(index: number, patch: Partial<AgentWorkflowConfig>) {
    updateModule((current) => {
      const list = [...(current.agentWorkflows ?? [])];
      const currentWorkflow = list[index];
      if (!currentWorkflow) return current;
      const nextWorkflow =
        patch.type !== undefined && patch.type !== currentWorkflow.type
          ? { ...retypeWorkflow(currentWorkflow, patch.type ?? "sequential"), ...patch }
          : { ...currentWorkflow, ...patch };
      list[index] = nextWorkflow;
      return { ...current, agentWorkflows: list };
    });
  }

  function renameWorkflow(index: number, oldRawName: string, nextName: string) {
    updateModule((current) => {
      const list = [...(current.agentWorkflows ?? [])];
      if (!list[index]) return current;
      const oldName = oldRawName;
      if (oldName === nextName) return current;
      list[index] = { ...list[index], name: nextName };
      // 工作流可被其它工作流嵌套引用，也可作为 Runner 入口，改名时同步所有引用
      const nextWorkflowList = list.map((workflow, itemIndex) => {
        if (itemIndex === index) return workflow;
        const nextSubAgents = (workflow.subAgents ?? []).map((name) => (name === oldName ? nextName : name));
        return renameConnectionReferences({ ...workflow, subAgents: nextSubAgents }, oldName, nextName);
      });
      const nextRunner =
        oldName && current.runner?.agentName === oldName
          ? { ...current.runner, agentName: nextName }
          : current.runner;
      return { ...current, agentWorkflows: nextWorkflowList, runner: nextRunner };
    });
    setSelected((prev) =>
      prev?.kind === "workflow" && prev.name === oldRawName.trim()
        ? { kind: "workflow", name: nextName }
        : prev,
    );
  }

  function removeWorkflow(index: number) {
    if (readOnly) return;
    const target = workflows[index];
    if (!target) return;
    const removedName = trimOrEmpty(target.name);
    updateModule((current) => {
      const list = [...(current.agentWorkflows ?? [])];
      const removed = list[index];
      if (!removed) return current;
      const currentRemovedName = removed.name ?? "";
      const remaining = list.filter((_, itemIndex) => itemIndex !== index);
      // 同时把后续工作流里对被删工作流的嵌套引用清理掉，并桥接断开的上下游连线
      const cleaned = remaining.map((workflow) => detachChildWithHeal(workflow, currentRemovedName));
      const nextRunner =
        currentRemovedName && current.runner?.agentName === currentRemovedName
          ? { ...current.runner, agentName: "" }
          : current.runner;
      return { ...current, agentWorkflows: cleaned, runner: nextRunner };
    });
    clearNodeLayoutOffsets(removedName);
    setSelected((prev) => (prev?.kind === "workflow" && prev.name === removedName ? null : prev));
  }

  function moveWorkflow(index: number, delta: -1 | 1) {
    updateModule((current) => {
      const list = [...(current.agentWorkflows ?? [])];
      const target = index + delta;
      if (!list[index] || target < 0 || target >= list.length) return current;
      [list[index], list[target]] = [list[target], list[index]];
      return { ...current, agentWorkflows: list };
    });
  }

  function toggleWorkflowSubAgent(index: number, refName: string, checked: boolean) {
    updateModule((current) => {
      const list = [...(current.agentWorkflows ?? [])];
      const workflow = list[index];
      if (!workflow) return current;
      const hasChild = (workflow.subAgents ?? []).some((name) => trimOrEmpty(name) === trimOrEmpty(refName));
      if (checked) {
        if (hasChild) return current;
        // 新加入子节点不自动连线，由用户在拓扑画布自行连线
        list[index] = attachChildWithoutConnection(workflow, refName);
      } else {
        if (!hasChild) return current;
        list[index] = detachChildWithHeal(workflow, refName);
      }
      return { ...current, agentWorkflows: list };
    });
  }

  function moveWorkflowSubAgent(workflowIndex: number, subIndex: number, delta: -1 | 1) {
    updateModule((current) => {
      const list = [...(current.agentWorkflows ?? [])];
      const workflow = list[workflowIndex];
      if (!workflow) return current;
      const selectedList = [...(workflow.subAgents ?? [])];
      const target = subIndex + delta;
      if (target < 0 || target >= selectedList.length) return current;
      [selectedList[subIndex], selectedList[target]] = [selectedList[target], selectedList[subIndex]];
      list[workflowIndex] = reorderWorkflowChildren(workflow, selectedList);
      return { ...current, agentWorkflows: list };
    });
  }

  /**
   * 将子智能体 / 子工作流拖入工作流：
   * - 从其它工作流移出（原工作流自动桥接断开处）
   * - 目标工作流只追加成员，不自动连线；未连接时由保存校验拦截
   */
  function attachNodeToWorkflow(
    kind: "agent" | "workflow",
    nodeName: string,
    workflowName: string,
  ) {
    if (readOnly) return;
    const nodeKey = nodeName.trim();
    const workflowKey = workflowName.trim();
    if (!nodeKey || !workflowKey) return;
    // 工作流不能归属于自己或自己的后代工作流，否则会形成循环引用
    if (kind === "workflow" && collectWorkflowClosure(workflows, nodeKey).has(workflowKey)) return;
    updateModule((current) => {
      const workflowList = [...(current.agentWorkflows ?? [])];
      const targetIndex = workflowList.findIndex((item) => trimOrEmpty(item.name) === workflowKey);
      if (targetIndex < 0) return current;
      if (kind === "workflow" && collectWorkflowClosure(workflowList, nodeKey).has(workflowKey)) {
        return current;
      }
      let didChange = false;
      workflowList.forEach((workflow, index) => {
        if (index === targetIndex) return;
        const subAgents = workflow.subAgents ?? [];
        if (!subAgents.some((name) => trimOrEmpty(name) === nodeKey)) return;
        workflowList[index] = detachChildWithHeal(workflow, nodeKey);
        didChange = true;
      });
      const target = workflowList[targetIndex];
      const existedInTarget = (target.subAgents ?? []).some((name) => trimOrEmpty(name) === nodeKey);
      if (!existedInTarget) {
        // 拖入后不自动连线：先放入容器，由用户手动拖线接入
        workflowList[targetIndex] = attachChildWithoutConnection(target, nodeKey);
        didChange = true;
      }
      if (!didChange) return current;
      // 工作流只能引用定义在它前面的工作流：必要时自动把子工作流及其依赖调到目标工作流之前
      const nextWorkflows =
        kind === "workflow"
          ? ensureWorkflowBeforeTarget(workflowList, nodeKey, workflowKey)
          : workflowList;
      return { ...current, agentWorkflows: nextWorkflows };
    });
    // 成员关系变化后节点会按新路径重新排布，清理该节点（及其内部子节点）旧位置/未接入态的手动偏移
    clearNodeLayoutOffsets(nodeKey);
    setAttachFitVersion((version) => version + 1);
  }

  /** 应用一次连线增删：先在当前 props 上算出提示文案，再在最新配置上重放同一变更 */
  function applyWorkflowConnectionMutation(
    workflowName: string,
    mutator: (workflow: AgentWorkflowConfig) => ConnectionMutationResult,
  ): string {
    if (readOnly) return "";
    const workflowKey = workflowName.trim();
    const sourceIndex = workflows.findIndex((workflow) => trimOrEmpty(workflow.name) === workflowKey);
    if (sourceIndex < 0) return "未找到目标工作流";
    const preview = mutator(workflows[sourceIndex]);
    if (!preview.ok) return preview.notice;
    if (preview.changed) {
      updateModule((current) => {
        const list = [...(current.agentWorkflows ?? [])];
        const index = list.findIndex((workflow) => trimOrEmpty(workflow.name) === workflowKey);
        if (index >= 0) {
          const result = mutator(list[index]);
          if (result.ok) list[index] = result.workflow;
        }
        return { ...current, agentWorkflows: list };
      });
      setAttachFitVersion((version) => version + 1);
    }
    return preview.notice;
  }

  /** 在同一工作流内连接两个节点，或从工作流入口连接子节点 */
  function connectWorkflowNodes(workflowName: string, fromName: string | null, toName: string): string {
    return applyWorkflowConnectionMutation(workflowName, (workflow) =>
      connectWorkflowConnection(workflow, fromName, toName),
    );
  }

  /** 断开工作流内的一条连线 */
  function disconnectWorkflowNodes(workflowName: string, fromName: string | null, toName: string): string {
    return applyWorkflowConnectionMutation(workflowName, (workflow) =>
      disconnectWorkflowConnection(workflow, fromName, toName),
    );
  }

  // ==================== 运行器 runner ====================

  function updateRunnerAgentName(value: string) {
    updateModule((current) => ({
      ...current,
      runner: { ...(current.runner ?? { agentName: "", pluginNameList: [] }), agentName: value },
    }));
  }

  function toggleRunnerPlugin(pluginName: string, checked: boolean) {
    updateModule((current) => {
      const currentRunner = current.runner ?? { agentName: "", pluginNameList: [] };
      const list = [...(currentRunner.pluginNameList ?? [])];
      const nextList = checked
        ? list.includes(pluginName)
          ? list
          : [...list, pluginName]
        : list.filter((name) => name !== pluginName);
      return { ...current, runner: { ...currentRunner, pluginNameList: nextList } };
    });
  }

  // ==================== 技能 skillList ====================

  function addSkill() {
    updateChatModelExtensions((chatModel) => ({
      ...chatModel,
      skillList: [...(chatModel.skillList ?? []), { type: "directory", path: "" }],
    }));
  }

  function updateSkill(index: number, patch: Partial<AgentSkill>) {
    updateChatModelExtensions((chatModel) => {
      const list = [...(chatModel.skillList ?? [])];
      if (!list[index]) return chatModel;
      list[index] = { ...list[index], ...patch };
      return { ...chatModel, skillList: list };
    });
  }

  function removeSkill(index: number) {
    updateChatModelExtensions((chatModel) => ({
      ...chatModel,
      skillList: (chatModel.skillList ?? []).filter((_, i) => i !== index),
    }));
  }

  // ==================== 远程 MCP remoteToolMcpList ====================

  function updateRemoteTools(updater: (remoteList: AgentToolMcp[]) => AgentToolMcp[]) {
    updateChatModelExtensions((chatModel) => {
      const tools = chatModel.toolMcpList ?? [];
      const locals = tools.filter(isLocalTool);
      const remotes = tools.filter((tool) => !isLocalTool(tool));
      return {
        ...chatModel,
        toolMcpList: [...locals, ...updater(remotes)],
      };
    });
  }

  function addRemoteTool() {
    updateRemoteTools((remoteList) => {
      const usedNames = remoteList.map((tool) => trimOrEmpty(remotePayload(tool).name));
      const name = uniqueName("remoteMcp", usedNames);
      const next: AgentToolMcp = {
        streamableHttp: { name, baseUri: "", headers: "", requestTimeout: 3000 },
      };
      return [...remoteList, next];
    });
  }

  function updateRemoteTool(index: number, updater: (tool: AgentToolMcp) => AgentToolMcp) {
    updateRemoteTools((remoteList) =>
      remoteList.map((tool, itemIndex) => (itemIndex === index ? updater(tool) : tool)),
    );
  }

  function changeRemoteKind(index: number, nextKind: RemoteKind) {
    updateRemoteTool(index, (tool) => {
      const currentKind = remoteToolKind(tool);
      if (currentKind === nextKind) return tool;
      const payload = remotePayload(tool);
      const name = typeof payload.name === "string" ? payload.name : "";
      const requestTimeout = typeof payload.requestTimeout === "number" ? payload.requestTimeout : 3000;
      if (nextKind === "streamableHttp") {
        return { streamableHttp: { name, baseUri: "", headers: "", requestTimeout } };
      }
      if (nextKind === "sse") {
        return { sse: { name, baseUri: "", sseEndpoint: "", requestTimeout } };
      }
      return {
        stdio: {
          name,
          requestTimeout,
          serverParameters: { commend: "", args: [], env: {} },
        },
      };
    });
  }

  function removeRemoteTool(index: number) {
    updateRemoteTools((remoteList) => remoteList.filter((_, itemIndex) => itemIndex !== index));
  }

  function updateStdioArgs(index: number, updater: (args: string[]) => string[]) {
    updateRemoteTool(index, (tool) => {
      const stdio = tool.stdio ?? {};
      const params = stdio.serverParameters ?? {};
      return {
        ...tool,
        stdio: {
          ...stdio,
          serverParameters: { ...params, args: updater([...(params.args ?? [])]) },
        },
      };
    });
  }

  function updateStdioEnv(index: number, updater: (env: Record<string, string>) => Record<string, string>) {
    updateRemoteTool(index, (tool) => {
      const stdio = tool.stdio ?? {};
      const params = stdio.serverParameters ?? {};
      return {
        ...tool,
        stdio: {
          ...stdio,
          serverParameters: { ...params, env: updater({ ...(params.env ?? {}) }) },
        },
      };
    });
  }

  const selectedAgentIndex =
    selected?.kind === "agent"
      ? agents.findIndex((agent) => trimOrEmpty(agent.name) === selected.name)
      : -1;
  const selectedWorkflowIndex =
    selected?.kind === "workflow"
      ? workflows.findIndex((workflow) => trimOrEmpty(workflow.name) === selected.name)
      : -1;
  const connectionIssues = collectAgentConnectionIssues(config);

  // 选中拓扑节点后支持 Delete 快速删除：复用属性检查器的删除逻辑（同步清理引用、runner 与选中态）
  useEffect(() => {
    if (readOnly || viewMode !== "graph" || !selected) return;
    const handleDeleteKey = (event: KeyboardEvent) => {
      if (event.key !== "Delete") return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.defaultPrevented) return;
      if (isEditableEventTarget(event.target)) return;
      if (selected.kind === "agent") {
        // 至少保留一个子智能体，与检查器删除按钮的禁用规则一致
        if (selectedAgentIndex < 0 || agents.length <= 1) return;
        event.preventDefault();
        removeAgent(selectedAgentIndex);
        return;
      }
      if (selected.kind === "workflow") {
        if (selectedWorkflowIndex < 0) return;
        event.preventDefault();
        removeWorkflow(selectedWorkflowIndex);
      }
    };
    window.addEventListener("keydown", handleDeleteKey);
    return () => window.removeEventListener("keydown", handleDeleteKey);
  }, [readOnly, viewMode, selected, selectedAgentIndex, selectedWorkflowIndex, agents.length, workflows.length]);

  function renderRunnerSection() {
    return (
      <section className="rounded-[14px] border border-line bg-[var(--card-bg-soft)]">
        <SectionHeader
          icon="power"
          title="运行器 runner"
          count={(runner.agentName ? 1 : 0) + (runner.pluginNameList?.length ?? 0)}
          desc="决定 InMemoryRunner 使用哪个装配好的智能体或工作流作为会话入口，并指定挂载的 ADK 插件名。"
        />
        <div className="flex flex-col gap-3 p-3.5">
          <label className="block max-w-[520px]">
            <span className={LABEL_CLASS}>入口智能体 / 工作流 agentName</span>
            <select
              className="field"
              disabled={readOnly}
              value={runner.agentName ?? ""}
              onChange={(event) => updateRunnerAgentName(event.currentTarget.value)}
            >
              <option value="">默认（最后一条工作流 / 最后一个子智能体）</option>
              {agents.some((agent) => trimOrEmpty(agent.name)) && (
                <optgroup label="子智能体">
                  {agents
                    .filter((agent) => trimOrEmpty(agent.name))
                    .map((agent) => {
                      const name = trimOrEmpty(agent.name);
                      return (
                        <option key={`agent-${name}`} value={name}>
                          {name}
                        </option>
                      );
                    })}
                </optgroup>
              )}
              {workflows.some((workflow) => trimOrEmpty(workflow.name)) && (
                <optgroup label="工作流（组合智能体）">
                  {workflows
                    .filter((workflow) => trimOrEmpty(workflow.name))
                    .map((workflow) => {
                      const name = trimOrEmpty(workflow.name);
                      return (
                        <option key={`workflow-${name}`} value={name}>
                          {name}（{workflowTypeMeta(workflow.type).key}）
                        </option>
                      );
                    })}
                </optgroup>
              )}
              {runnerUnknown && <option value={runnerName}>{runnerName}（未找到对应智能体）</option>}
            </select>
            {runnerUnknown ? (
              <span className={ERROR_CLASS}>入口引用的名称不存在，请重新选择，否则保存会被后端校验拦截。</span>
            ) : (
              <span className={HINT_CLASS}>
                可选择子智能体或工作流作为入口；留空时使用最后装配的工作流（没有工作流则使用最后一个子智能体）。
              </span>
            )}
          </label>

          <div>
            <span className={LABEL_CLASS}>挂载插件 pluginNameList</span>
            {pluginCandidates.length === 0 ? (
              <p className="rounded-[10px] border border-dashed border-line px-3 py-2.5 text-[11px] text-faint">
                后端未发现可用的 ADK 插件（BasePlugin Bean）。
              </p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                {pluginCandidates.map((pluginName) => {
                  const checked = selectedPlugins.has(pluginName);
                  const available = pluginNames.includes(pluginName);
                  return (
                    <label
                      key={pluginName}
                      className={cx(
                        // 与 MCP 工具列表共用同一套毛玻璃选项卡样式
                        "group flex items-start gap-2 rounded-[10px] border px-2.5 py-2 transition-all duration-150",
                        "bg-[linear-gradient(180deg,color-mix(in_srgb,var(--glass-hi)_55%,transparent),transparent_58%)]",
                        checked
                          ? "border-[color-mix(in_srgb,var(--accent)_55%,transparent)] bg-[color-mix(in_srgb,var(--accent)_13%,var(--card-bg-soft))] shadow-[inset_0_1px_0_color-mix(in_srgb,var(--glass-hi)_85%,transparent),0_8px_18px_-14px_color-mix(in_srgb,var(--accent)_80%,transparent)]"
                          : "border-line bg-[var(--card-bg-soft)] shadow-[inset_0_1px_0_var(--glass-hi)]",
                        readOnly
                          ? "cursor-not-allowed opacity-65"
                          : checked
                            ? "cursor-pointer"
                            : "cursor-pointer hover:border-[color-mix(in_srgb,var(--accent)_38%,var(--border-strong))] hover:bg-[color-mix(in_srgb,var(--accent)_7%,var(--card-bg-soft))]",
                      )}
                    >
                      {/* 不用 CheckBox 组件：它自带 <label>，嵌套在整卡 label 内会使外层点击失效 */}
                      <span className="cb-hit shrink-0">
                        <input
                          type="checkbox"
                          className="checkbox"
                          disabled={readOnly}
                          checked={checked}
                          onChange={(event) => toggleRunnerPlugin(pluginName, event.currentTarget.checked)}
                        />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span
                          className={cx(
                            "block break-all font-mono text-[11.5px] transition-colors",
                            checked ? "text-ink" : "text-dim",
                            !readOnly && "group-hover:text-ink",
                          )}
                        >
                          {pluginName}
                        </span>
                        <span
                          className={cx(
                            "mt-0.5 block text-[10px]",
                            available ? "text-faint" : "text-[var(--danger)]",
                          )}
                        >
                          {available ? "后端已注册插件" : "当前后端未发现该插件"}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </section>
    );
  }

  function renderSkillsSection() {
    return (
      <section className="rounded-[14px] border border-line bg-[var(--card-bg-soft)]">
        <SectionHeader
          icon="sparkle"
          title="技能 skillList"
          count={skills.length}
          desc="技能会以 MergedSkillsToolCallback 注入模型工具。自定义技能仅支持 directory（本机目录），填写本机技能目录的绝对路径。"
          action={
            <GlassButton size="xs" variant="glass" onClick={addSkill} disabled={false} title="添加一个技能目录">
              <Icon name="plus" size={12} />
              添加技能
            </GlassButton>
          }
        />
        <div className="flex flex-col gap-2.5 p-3.5">
          {skills.length === 0 && (
            <p className="rounded-[10px] border border-dashed border-line px-3 py-3 text-center text-[11px] text-faint">
              未挂载技能。需要时点击右上角「添加技能」。
            </p>
          )}
          {skills.map((skill, index) => {
            const pathValue = trimOrEmpty(skill.path);
            const pathMissing = !pathValue;
            return (
              <div
                key={index}
                className="rounded-[12px] border border-line bg-[var(--inset)] p-3 transition-colors hover:border-[color-mix(in_srgb,var(--accent)_28%,var(--line))]"
              >
                <div className="mb-3 flex flex-wrap items-center gap-2">
                  <span className="flex h-5 min-w-5 items-center justify-center rounded-full border border-line bg-[var(--card-bg-soft)] px-1 font-mono text-[10px] text-faint">
                    {index + 1}
                  </span>
                  <span
                    className={cx(
                      "min-w-0 flex-1 truncate font-mono text-[11px]",
                      pathMissing ? "text-faint" : "text-dim",
                    )}
                    title={pathValue || "未填写技能路径"}
                  >
                    {pathValue || "未填写技能路径"}
                  </span>
                  <span className="shrink-0 rounded-full border border-line bg-[var(--card-bg-soft)] px-2 py-0.5 text-[10px] text-faint">
                    directory · 本机目录
                  </span>
                  <GlassButton
                    size="xs"
                    variant="ghost"
                    square
                    className="shrink-0"
                    title="删除该技能"
                    onClick={() => removeSkill(index)}
                  >
                    <Icon name="trash" size={13} />
                  </GlassButton>
                </div>

                <div className="grid gap-3 md:grid-cols-[210px_minmax(0,1fr)]">
                  <div className="block min-w-0">
                    <span className={LABEL_CLASS}>类型 type</span>
                    <div
                      className="field flex cursor-default items-center font-mono text-[11.5px] text-dim"
                      title="自定义技能仅支持 directory（本机目录）"
                    >
                      directory（本机目录）
                    </div>
                  </div>
                  <label className="block min-w-0">
                    <span className={LABEL_CLASS}>路径 path</span>
                    <input
                      className={cx("field w-full font-mono", pathMissing && INVALID_FIELD_CLASS)}
                      value={skill.path ?? ""}
                      placeholder="例如 D:\\my-skills"
                      onChange={(event) =>
                        updateSkill(index, { type: "directory", path: event.currentTarget.value })
                      }
                    />
                    {pathMissing ? (
                      <span className={ERROR_CLASS}>技能路径不能为空</span>
                    ) : (
                      <span className={HINT_CLASS}>从本机绝对路径目录加载技能</span>
                    )}
                  </label>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    );
  }

  function renderRemoteMcpSection() {
    return (
      <section className="rounded-[14px] border border-line bg-[var(--card-bg-soft)]">
        <SectionHeader
          icon="server"
          title="远程 MCP remoteToolMcpList"
          count={remoteTools.length}
          desc="配置 SSE、Streamable HTTP 或 stdio 子进程 MCP。requestTimeout 默认 3000，沿用后端现有语义：Streamable HTTP 按毫秒，SSE / stdio 按秒。"
          action={
            <GlassButton size="xs" variant="glass" onClick={addRemoteTool} disabled={false} title="添加一个远程 MCP">
              <Icon name="plus" size={12} />
              添加远程 MCP
            </GlassButton>
          }
        />
        <div className="flex flex-col gap-3 p-3.5">
          {remoteTools.length === 0 && (
            <p className="rounded-[10px] border border-dashed border-line px-3 py-3 text-center text-[11px] text-faint">
              未配置远程 MCP。内置 @Tool MCP 工具请到「内置 MCP 工具」页签勾选。
            </p>
          )}
          {remoteTools.map((tool, index) => {
            const kind = remoteToolKind(tool);
            const payload = remotePayload(tool);
            const name = typeof payload.name === "string" ? payload.name : "";
            const timeout = typeof payload.requestTimeout === "number" ? payload.requestTimeout : "";
            const kindMeta = REMOTE_KINDS.find((item) => item.key === kind) ?? REMOTE_KINDS[0];
            return (
              <div key={index} className="rounded-[12px] border border-line bg-[var(--inset)] p-3">
                <div className="mb-2.5 flex flex-wrap items-center gap-2">
                  <span className="flex h-5 min-w-5 items-center justify-center rounded-full border border-line px-1 font-mono text-[10px] text-faint">
                    {index + 1}
                  </span>
                  <span className="font-mono text-[11px] text-dim">{name.trim() || "未命名远程 MCP"}</span>
                  <span className="rounded-full border border-line px-1.5 py-0.5 text-[10px] text-faint">
                    {kindMeta.label}
                  </span>
                  <GlassButton
                    size="xs"
                    variant="ghost"
                    square
                    className="ml-auto"
                    disabled={false}
                    title="删除该远程 MCP"
                    onClick={() => removeRemoteTool(index)}
                  >
                    <Icon name="trash" size={13} />
                  </GlassButton>
                </div>

                <div className="grid gap-3 md:grid-cols-2">
                  <div className="block">
                    <span className={LABEL_CLASS}>协议类型</span>
                    <div className="flex flex-wrap gap-1.5">
                      {REMOTE_KINDS.map((item) => {
                        const active = kind === item.key;
                        return (
                          <button
                            key={item.key}
                            type="button"
                            disabled={false}
                            title={item.desc}
                            onClick={() => changeRemoteKind(index, item.key)}
                            className={cx(
                              "rounded-[8px] border px-2.5 py-1.5 text-[11px] transition-colors",
                              active
                                ? "border-[color-mix(in_srgb,var(--accent)_50%,transparent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "border-line bg-[var(--card-bg-soft)] text-dim hover:text-ink",
                            )}
                          >
                            {item.label}
                          </button>
                        );
                      })}
                    </div>
                    <span className={HINT_CLASS}>{kindMeta.desc}</span>
                  </div>
                  <div className="grid grid-cols-[1fr_110px] gap-2">
                    <label className="block">
                      <span className={LABEL_CLASS}>名称 name</span>
                      <input
                        className="field font-mono"
                        disabled={false}
                        value={name}
                        placeholder="例如 search-mcp"
                        onChange={(event) =>
                          updateRemoteTool(index, (current) => ({
                            ...current,
                            [kind]: {
                              ...(current[kind] as Record<string, unknown> | undefined),
                              name: event.currentTarget.value,
                            },
                          }))
                        }
                      />
                    </label>
                    <label className="block">
                      <span className={LABEL_CLASS}>超时</span>
                      <input
                        type="number"
                        min={1}
                        step={1}
                        className="field font-mono"
                        disabled={false}
                        value={timeout}
                        placeholder="3000"
                        onChange={(event) =>
                          updateRemoteTool(index, (current) => ({
                            ...current,
                            [kind]: {
                              ...(current[kind] as Record<string, unknown> | undefined),
                              requestTimeout: numberOrNull(event.currentTarget.value),
                            },
                          }))
                        }
                      />
                    </label>
                  </div>
                </div>

                {kind === "streamableHttp" && (
                  <div className="mt-3 grid gap-3 md:grid-cols-2">
                    <label className="block">
                      <span className={LABEL_CLASS}>服务地址 baseUri</span>
                      <input
                        className="field font-mono"
                        disabled={false}
                        value={typeof payload.baseUri === "string" ? payload.baseUri : ""}
                        placeholder="https://your-mcp-server/mcp"
                        onChange={(event) =>
                          updateRemoteTool(index, (current) => ({
                            ...current,
                            streamableHttp: { ...current.streamableHttp, baseUri: event.currentTarget.value },
                          }))
                        }
                      />
                    </label>
                    <label className="block">
                      <span className={LABEL_CLASS}>请求头 headers</span>
                      <input
                        className="field font-mono"
                        disabled={false}
                        value={typeof payload.headers === "string" ? payload.headers : ""}
                        placeholder="Authorization:Bearer YOUR_KEY"
                        onChange={(event) =>
                          updateRemoteTool(index, (current) => ({
                            ...current,
                            streamableHttp: { ...current.streamableHttp, headers: event.currentTarget.value },
                          }))
                        }
                      />
                      <span className={HINT_CLASS}>后端目前按单个 Header 解析，格式为 Key:Value。</span>
                    </label>
                  </div>
                )}

                {kind === "sse" && (
                  <div className="mt-3 grid gap-3 md:grid-cols-2">
                    <label className="block">
                      <span className={LABEL_CLASS}>服务地址 baseUri</span>
                      <input
                        className="field font-mono"
                        disabled={false}
                        value={typeof payload.baseUri === "string" ? payload.baseUri : ""}
                        placeholder="https://your-mcp-server"
                        onChange={(event) =>
                          updateRemoteTool(index, (current) => ({
                            ...current,
                            sse: { ...current.sse, baseUri: event.currentTarget.value },
                          }))
                        }
                      />
                    </label>
                    <label className="block">
                      <span className={LABEL_CLASS}>SSE 端点 sseEndpoint</span>
                      <input
                        className="field font-mono"
                        disabled={false}
                        value={typeof payload.sseEndpoint === "string" ? payload.sseEndpoint : ""}
                        placeholder="例如 /sse 或 sse?api_key=..."
                        onChange={(event) =>
                          updateRemoteTool(index, (current) => ({
                            ...current,
                            sse: { ...current.sse, sseEndpoint: event.currentTarget.value },
                          }))
                        }
                      />
                      <span className={HINT_CLASS}>baseUri 含 sse 路径时，后端会优先截取该段作为 endpoint。</span>
                    </label>
                  </div>
                )}

                {kind === "stdio" && (() => {
                  const stdio = tool.stdio ?? {};
                  const params = stdio.serverParameters ?? {};
                  const args = params.args ?? [];
                  const envEntries = Object.entries(params.env ?? {});
                  return (
                    <div className="mt-3 flex flex-col gap-3">
                      <label className="block">
                        <span className={LABEL_CLASS}>启动命令 commend（后端字段拼写）</span>
                        <input
                          className="field font-mono"
                          disabled={false}
                          value={params.commend ?? ""}
                          placeholder="例如 npx 或 python"
                          onChange={(event) =>
                            updateRemoteTool(index, (current) => ({
                              ...current,
                              stdio: {
                                ...current.stdio,
                                serverParameters: {
                                  ...current.stdio?.serverParameters,
                                  commend: event.currentTarget.value,
                                },
                              },
                            }))
                          }
                        />
                      </label>

                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className={LABEL_CLASS}>启动参数 args</span>
                          <GlassButton
                            size="xs"
                            variant="ghost"
                            disabled={false}
                            onClick={() => updateStdioArgs(index, (list) => [...list, ""])}
                          >
                            <Icon name="plus" size={11} />
                            添加参数
                          </GlassButton>
                        </div>
                        {args.length === 0 ? (
                          <p className="text-[10.5px] text-faint">未配置启动参数。</p>
                        ) : (
                          <div className="flex flex-col gap-1.5">
                            {args.map((arg, argIndex) => (
                              <div key={argIndex} className="flex items-center gap-1.5">
                                <span className="w-5 shrink-0 text-right font-mono text-[10px] text-faint">
                                  {argIndex}
                                </span>
                                <input
                                  className="field min-w-0 flex-1 font-mono"
                                  disabled={false}
                                  value={arg}
                                  placeholder="例如 -y"
                                  onChange={(event) =>
                                    updateStdioArgs(index, (list) =>
                                      list.map((item, itemIndex) =>
                                        itemIndex === argIndex ? event.currentTarget.value : item,
                                      ),
                                    )
                                  }
                                />
                                <GlassButton
                                  size="xs"
                                  variant="ghost"
                                  square
                                  disabled={false}
                                  title="删除该参数"
                                  onClick={() =>
                                    updateStdioArgs(index, (list) =>
                                      list.filter((_, itemIndex) => itemIndex !== argIndex),
                                    )
                                  }
                                >
                                  <Icon name="close" size={12} />
                                </GlassButton>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className={LABEL_CLASS}>环境变量 env</span>
                          <GlassButton
                            size="xs"
                            variant="ghost"
                            disabled={false}
                            onClick={() => updateStdioEnv(index, (env) => ({ ...env, "": "" }))}
                          >
                            <Icon name="plus" size={11} />
                            添加环境变量
                          </GlassButton>
                        </div>
                        {envEntries.length === 0 ? (
                          <p className="text-[10.5px] text-faint">未配置环境变量。</p>
                        ) : (
                          <div className="flex flex-col gap-1.5">
                            {envEntries.map(([key, value], envIndex) => (
                              <div key={envIndex} className="grid grid-cols-[1fr_1fr_auto] items-center gap-1.5">
                                <input
                                  className="field min-w-0 font-mono"
                                  disabled={false}
                                  value={key}
                                  placeholder="KEY"
                                  onChange={(event) =>
                                    updateStdioEnv(index, (env) => {
                                      const entries = Object.entries(env);
                                      const next: Record<string, string> = {};
                                      entries.forEach(([entryKey, entryValue], itemIndex) => {
                                        if (itemIndex === envIndex) {
                                          next[event.currentTarget.value] = entryValue;
                                        } else {
                                          next[entryKey] = entryValue;
                                        }
                                      });
                                      return next;
                                    })
                                  }
                                />
                                <input
                                  className="field min-w-0 font-mono"
                                  disabled={false}
                                  value={value}
                                  placeholder="VALUE"
                                  onChange={(event) =>
                                    updateStdioEnv(index, (env) => {
                                      const entries = Object.entries(env);
                                      const next: Record<string, string> = {};
                                      entries.forEach(([entryKey, entryValue], itemIndex) => {
                                        next[entryKey] = itemIndex === envIndex ? event.currentTarget.value : entryValue;
                                      });
                                      return next;
                                    })
                                  }
                                />
                                <GlassButton
                                  size="xs"
                                  variant="ghost"
                                  square
                                  disabled={false}
                                  title="删除该环境变量"
                                  onClick={() =>
                                    updateStdioEnv(index, (env) => {
                                      const next: Record<string, string> = {};
                                      Object.entries(env).forEach(([entryKey, entryValue], itemIndex) => {
                                        if (itemIndex !== envIndex) next[entryKey] = entryValue;
                                      });
                                      return next;
                                    })
                                  }
                                >
                                  <Icon name="close" size={12} />
                                </GlassButton>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>
            );
          })}
        </div>
      </section>
    );
  }

  function renderAgentSection() {
    return (
      <section className="rounded-[14px] border border-line bg-[var(--card-bg-soft)]">
        <SectionHeader
          icon="layers"
          title="子智能体 agents"
          count={agents.length}
          desc="每个子智能体对应一个独立的 ADK LlmAgent：名称作为唯一标识，instruction 是系统提示词，outputKey 可把结果写入会话状态供后续引用。"
          action={
            <GlassButton size="xs" variant="glass" onClick={addAgent} disabled={readOnly} title="添加一个子智能体">
              <Icon name="plus" size={12} />
              添加子智能体
            </GlassButton>
          }
        />
        <div className="flex flex-col gap-3 p-3.5">
          {agents.length === 0 && (
            <p className="rounded-[10px] border border-dashed border-line px-3 py-4 text-center text-[11.5px] text-faint">
              还没有子智能体，点击右上角「添加子智能体」开始配置。
            </p>
          )}
          {agents.map((agent, index) => {
            const trimmed = trimOrEmpty(agent.name);
            const isEntry = Boolean(trimmed) && trimmed === entryName;
            return (
              <div key={index} className="rounded-[12px] border border-line bg-[var(--inset)] p-3">
                <div className="mb-2.5 flex flex-wrap items-center gap-2">
                  <span className="flex h-5 min-w-5 items-center justify-center rounded-full border border-line px-1 font-mono text-[10px] text-faint">
                    {index + 1}
                  </span>
                  <span className="font-mono text-[11px] text-dim">{trimmed || "未命名子智能体"}</span>
                  {isEntry && (
                    <span className="rounded-full border border-[color-mix(in_srgb,var(--accent)_40%,transparent)] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] text-[var(--accent)]">
                      Runner 入口
                    </span>
                  )}
                  <GlassButton
                    size="xs"
                    variant="ghost"
                    square
                    className="ml-auto"
                    disabled={readOnly || agents.length <= 1}
                    title={agents.length <= 1 ? "至少保留一个子智能体" : "删除该子智能体并清理工作流引用"}
                    onClick={() => removeAgent(index)}
                  >
                    <Icon name="trash" size={13} />
                  </GlassButton>
                </div>
                <AgentFields
                  agent={agent}
                  agentNames={agentNames}
                  readOnly={readOnly}
                  onRename={(next) => renameAgent(index, agent.name ?? "", next)}
                  onUpdate={(patch) => updateAgent(index, patch)}
                />
              </div>
            );
          })}
        </div>
      </section>
    );
  }

  function renderWorkflowSection() {
    return (
      <section className="rounded-[14px] border border-line bg-[var(--card-bg-soft)]">
        <SectionHeader
          icon="share"
          title="工作流 agentWorkflows"
          count={workflows.length}
          desc="工作流可嵌套其它工作流或子智能体；被引用的工作流必须排在当前工作流之前。列表顺序就是装配顺序，后续工作流可直接引用前面已定义的工作流。"
          action={
            <GlassButton size="xs" variant="glass" onClick={addWorkflow} disabled={readOnly} title="添加一条工作流">
              <Icon name="plus" size={12} />
              添加工作流
            </GlassButton>
          }
        />
        <div className="flex flex-col gap-3 p-3.5">
          {workflows.length === 0 && (
            <p className="rounded-[10px] border border-dashed border-line px-3 py-4 text-center text-[11.5px] leading-relaxed text-faint">
              当前没有工作流。Runner 会默认使用最后一个子智能体作为入口；添加工作流后可组合多个子智能体，甚至嵌套其它工作流。
            </p>
          )}
          {workflows.map((workflow, index) => {
            const typeMeta = workflowTypeMeta(workflow.type);
            const workflowName = workflow.name ?? "";
            const isEntry = Boolean(workflowName.trim()) && workflowName.trim() === entryName;
            return (
              <div key={index} className="rounded-[12px] border border-line bg-[var(--inset)] p-3">
                <div className="mb-2.5 flex flex-wrap items-center gap-2">
                  <span className="flex h-5 min-w-5 items-center justify-center rounded-full border border-line px-1 font-mono text-[10px] text-faint">
                    {index + 1}
                  </span>
                  <span className="font-mono text-[11px] text-dim">{workflowName.trim() || "未命名工作流"}</span>
                  <span className="rounded-full border border-line px-1.5 py-0.5 text-[10px] text-faint">
                    {typeMeta.label}
                  </span>
                  {isEntry && (
                    <span className="rounded-full border border-[color-mix(in_srgb,var(--accent)_40%,transparent)] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] text-[var(--accent)]">
                      Runner 入口
                    </span>
                  )}
                  <div className="ml-auto flex items-center gap-1">
                    <GlassButton
                      size="xs"
                      variant="ghost"
                      square
                      disabled={readOnly || index === 0}
                      title="上移工作流"
                      onClick={() => moveWorkflow(index, -1)}
                    >
                      <Icon name="chevron" size={13} className="-rotate-90" />
                    </GlassButton>
                    <GlassButton
                      size="xs"
                      variant="ghost"
                      square
                      disabled={readOnly || index === workflows.length - 1}
                      title="下移工作流"
                      onClick={() => moveWorkflow(index, 1)}
                    >
                      <Icon name="chevron" size={13} className="rotate-90" />
                    </GlassButton>
                    <GlassButton
                      size="xs"
                      variant="ghost"
                      square
                      disabled={readOnly}
                      title="删除该工作流并清理后续嵌套引用"
                      onClick={() => removeWorkflow(index)}
                    >
                      <Icon name="trash" size={13} />
                    </GlassButton>
                  </div>
                </div>
                <WorkflowFields
                  workflow={workflow}
                  workflowIndex={index}
                  workflowNames={workflowNames}
                  agentNames={agentNames}
                  readOnly={readOnly}
                  onRename={(next) => renameWorkflow(index, workflow.name ?? "", next)}
                  onPatch={(patch) => updateWorkflow(index, patch)}
                  onToggleSub={(name, checked) => toggleWorkflowSubAgent(index, name, checked)}
                  onMoveSub={(subIndex, delta) => moveWorkflowSubAgent(index, subIndex, delta)}
                />
              </div>
            );
          })}
        </div>
      </section>
    );
  }

  function renderInspector(fullscreen = false) {
    const asideClass = cx(
      "flex min-h-0 flex-col overflow-hidden rounded-[14px] border border-line bg-[var(--card-bg-soft)]",
      fullscreen && "h-full",
    );
    const bodyClass = cx(
      "flex flex-col gap-3 overflow-y-auto p-3.5",
      // 非全屏宽屏下画布卡片已随主区高度拉高，属性面板同步撑满并内部滚动，避免底部留白
      fullscreen ? "min-h-0 flex-1" : "max-h-[620px] 2xl:min-h-0 2xl:max-h-none 2xl:flex-1",
    );
    if (selected?.kind === "agent" && selectedAgentIndex >= 0) {
      const agent = agents[selectedAgentIndex];
      const name = trimOrEmpty(agent.name) || "未命名子智能体";
      return (
        <aside className={asideClass}>
          <div className="flex items-center gap-2 border-b border-line px-3.5 py-3">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[9px] bg-[var(--accent-soft)] text-[var(--accent)]">
              <Icon name="sparkle" size={14} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate font-mono text-[11.5px] font-semibold text-ink">{name}</div>
              <div className="text-[10px] text-faint">子智能体属性</div>
            </div>
            <GlassButton size="xs" variant="ghost" square title="折叠属性面板" onClick={closeInspector}>
              <Icon name="close" size={13} />
            </GlassButton>
          </div>
          <div className={bodyClass}>
            <AgentFields
              agent={agent}
              agentNames={agentNames}
              readOnly={readOnly}
              compact
              onRename={(next) => renameAgent(selectedAgentIndex, agent.name ?? "", next)}
              onUpdate={(patch) => updateAgent(selectedAgentIndex, patch)}
            />
            <div className="border-t border-line pt-3">
              <GlassButton
                size="xs"
                variant="danger"
                disabled={readOnly || agents.length <= 1}
                title={agents.length <= 1 ? "至少保留一个子智能体" : "删除该子智能体并清理引用（快捷键 Delete）"}
                onClick={() => removeAgent(selectedAgentIndex)}
              >
                <Icon name="trash" size={12} />
                删除子智能体
              </GlassButton>
            </div>
          </div>
        </aside>
      );
    }

    if (selected?.kind === "workflow" && selectedWorkflowIndex >= 0) {
      const workflow = workflows[selectedWorkflowIndex];
      const typeMeta = workflowTypeMeta(workflow.type);
      const name = trimOrEmpty(workflow.name) || "未命名工作流";
      return (
        <aside className={asideClass}>
          <div className="flex items-center gap-2 border-b border-line px-3.5 py-3">
            <span className="shrink-0 rounded-full border border-[color-mix(in_srgb,var(--accent)_40%,transparent)] bg-[var(--accent-soft)] px-2 py-0.5 text-[9.5px] font-semibold text-[var(--accent)]">
              {typeMeta.key}
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate font-mono text-[11.5px] font-semibold text-ink">{name}</div>
              <div className="text-[10px] text-faint">工作流属性（可嵌套智能体 / 工作流）</div>
            </div>
            <GlassButton size="xs" variant="ghost" square title="折叠属性面板" onClick={closeInspector}>
              <Icon name="close" size={13} />
            </GlassButton>
          </div>
          <div className={bodyClass}>
            <WorkflowFields
              workflow={workflow}
              workflowIndex={selectedWorkflowIndex}
              workflowNames={workflowNames}
              agentNames={agentNames}
              readOnly={readOnly}
              compact
              onRename={(next) => renameWorkflow(selectedWorkflowIndex, workflow.name ?? "", next)}
              onPatch={(patch) => updateWorkflow(selectedWorkflowIndex, patch)}
              onToggleSub={(subName, checked) => toggleWorkflowSubAgent(selectedWorkflowIndex, subName, checked)}
              onMoveSub={(subIndex, delta) => moveWorkflowSubAgent(selectedWorkflowIndex, subIndex, delta)}
            />
            <div className="border-t border-line pt-3">
              <GlassButton
                size="xs"
                variant="danger"
                disabled={readOnly}
                title="删除该工作流并清理后续嵌套引用（快捷键 Delete）"
                onClick={() => removeWorkflow(selectedWorkflowIndex)}
              >
                <Icon name="trash" size={12} />
                删除工作流
              </GlassButton>
            </div>
          </div>
        </aside>
      );
    }

    return (
      <aside className={asideClass}>
        <div className="border-b border-line px-3.5 py-3">
          <h3 className="text-[12px] font-semibold text-ink">属性检查器</h3>
          <p className="mt-0.5 text-[10.5px] leading-relaxed text-faint">
            点击左侧拓扑图中的节点，可在这里直接编辑属性；画布空白处点击取消选中，选中节点后按 Delete 可快速删除。拖节点右侧「+」或工作流「入口」到同一工作流内节点即可连线；悬停连线点 × 或选中连线按 Delete 可断开。存在未连线节点时无法保存。
          </p>
        </div>
        <div className={bodyClass}>
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-[10px] border border-line bg-[var(--inset)] px-2.5 py-2">
              <div className="text-[9.5px] text-faint">Runner 入口</div>
              <div className="mt-0.5 break-all font-mono text-[11px] text-ink">{entryName || "未设置"}</div>
            </div>
            <div className="rounded-[10px] border border-line bg-[var(--inset)] px-2.5 py-2">
              <div className="text-[9.5px] text-faint">节点规模</div>
              <div className="mt-0.5 font-mono text-[11px] text-ink">
                {agents.length} 智能体 / {workflows.length} 工作流
              </div>
            </div>
          </div>

          {!readOnly && (
            <div className="flex flex-col gap-1.5">
              <span className={LABEL_CLASS}>快速添加</span>
              <div className="flex flex-wrap gap-1.5">
                <GlassButton size="xs" variant="glass" onClick={addAgent}>
                  <Icon name="plus" size={11} />
                  子智能体
                </GlassButton>
                <GlassButton size="xs" variant="glass" onClick={addWorkflow}>
                  <Icon name="plus" size={11} />
                  工作流
                </GlassButton>
              </div>
            </div>
          )}

          <div>
            <span className={LABEL_CLASS}>提示</span>
            <ul className="flex list-disc flex-col gap-1 pl-4 text-[10.5px] leading-relaxed text-faint">
              <li>拖卡片进工作流只调整归属，不会自动连线；节点右侧「+」或工作流「入口」拖线到目标节点即可连接。</li>
              <li>悬停连线点「×」或点击选中连线后按 Delete 可断开；有子节点未连线时不允许保存。</li>
              <li>工作流右上角可「折叠 / 展开」内部节点，仅影响画布展示，不改变配置、连线与执行逻辑，也不会随配置保存。</li>
              <li>工作流类型和已连接顺序决定执行方式：串行按连线顺序、并行同时执行、循环重复执行。</li>
              <li>工作流 subAgents 可以引用子智能体，也可以引用排在前面的工作流；被引用的工作流必须先定义。</li>
            </ul>
          </div>

          {(unusedAgents.length > 0 || unusedWorkflows.length > 0) && (
            <div>
              <span className={LABEL_CLASS}>未接入入口的节点</span>
              <div className="flex flex-wrap gap-1.5">
                {unusedAgents.map((agent, index) => {
                  const name = trimOrEmpty(agent.name);
                  if (!name) return null;
                  return (
                    <button
                      key={`unused-agent-${index}-${name}`}
                      type="button"
                      onClick={() => setSelected({ kind: "agent", name })}
                      className="rounded-full border border-line bg-[var(--inset)] px-2 py-0.5 font-mono text-[10px] text-dim transition-colors hover:border-[color-mix(in_srgb,var(--accent)_45%,transparent)] hover:text-ink"
                    >
                      智能体 · {name}
                    </button>
                  );
                })}
                {unusedWorkflows.map((workflow, index) => {
                  const name = trimOrEmpty(workflow.name);
                  if (!name) return null;
                  return (
                    <button
                      key={`unused-workflow-${index}-${name}`}
                      type="button"
                      onClick={() => setSelected({ kind: "workflow", name })}
                      className="rounded-full border border-line bg-[var(--inset)] px-2 py-0.5 font-mono text-[10px] text-dim transition-colors hover:border-[color-mix(in_srgb,var(--accent)_45%,transparent)] hover:text-ink"
                    >
                      工作流 · {name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </aside>
    );
  }

  function renderCanvasCard(fullscreen: boolean) {
    const graphHandleRef = fullscreen ? fullscreenGraphRef : inlineGraphRef;
    return (
      <div
        ref={fullscreen ? undefined : inlineCanvasCardRef}
        className={cx(
          "flex min-w-0 flex-col overflow-hidden rounded-[14px] border border-line bg-[var(--card-bg-soft)]",
          fullscreen && "min-h-0 flex-1",
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3.5 py-2.5">
          <div>
            <span className="text-[11.5px] font-semibold text-ink">拓扑画布</span>
            <span className="ml-2 text-[10px] text-faint">
              拖动卡片移动/归属 · 拖节点「+」/工作流「入口」/已有连线连接节点 · 悬停连线「×」或选中按 Delete 断开 · 工作流右上角可折叠/展开 · 空白平移 · Ctrl+滚轮缩放 · 点击编辑 · Delete 删除
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <GlassButton
              size="xs"
              variant={inspectorOpen ? "glass" : "ghost"}
              title={inspectorOpen ? "折叠右侧属性面板" : "展开右侧属性面板"}
              onClick={() => {
                if (inspectorOpen) {
                  closeInspector();
                } else {
                  setInspectorOpen(true);
                }
              }}
            >
              <Icon name="edit" size={12} />
              {inspectorOpen ? "收起属性" : "编辑属性"}
              <Icon name="chevron" size={10} className={inspectorOpen ? "" : "rotate-180"} />
            </GlassButton>
            <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />
            <GlassButton
              size="xs"
              variant="ghost"
              square
              title="适应画布：完整显示全部节点并居中"
              onClick={() => graphHandleRef.current?.fitView()}
            >
              <Icon name="fit" size={12} />
            </GlassButton>
            <GlassButton
              size="xs"
              variant="ghost"
              square
              title={
                hasLayoutOffsets
                  ? "重置节点布局：清除手动拖拽位置并按自动布局居中"
                  : "当前已是自动布局"
              }
              disabled={!hasLayoutOffsets}
              onClick={() => graphHandleRef.current?.resetLayout()}
            >
              <Icon name="refresh" size={12} />
            </GlassButton>
            <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />
            <GlassButton
              size="xs"
              variant="ghost"
              square
              title="缩小画布"
              disabled={zoom <= TOPOLOGY_MIN_ZOOM + 0.001}
              onClick={() => setZoom((value) => clampTopologyZoom(value - 0.1))}
            >
              <Icon name="minus" size={12} />
            </GlassButton>
            <button
              type="button"
              title="重置为 100%"
              onClick={() => setZoom(1)}
              className="min-w-[46px] rounded-[7px] border border-line bg-[var(--inset)] px-1.5 py-1 font-mono text-[10px] text-dim transition-colors hover:text-ink"
            >
              {/* key 跟随百分比变化：每次缩放读数轻弹一下，作为缩放生效的即时反馈 */}
              <span key={Math.round(zoom * 100)} className="agent-zoom-pct">
                {Math.round(zoom * 100)}%
              </span>
            </button>
            <GlassButton
              size="xs"
              variant="ghost"
              square
              title="放大画布"
              disabled={zoom >= TOPOLOGY_MAX_ZOOM - 0.001}
              onClick={() => setZoom((value) => clampTopologyZoom(value + 0.1))}
            >
              <Icon name="plus" size={12} />
            </GlassButton>
            {!fullscreen && (
              <>
                <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />
                <GlassButton
                  size="xs"
                  variant="ghost"
                  square
                  title="放大占满程序窗口"
                  onClick={openMaximized}
                >
                  <Icon name="maximize" size={12} />
                </GlassButton>
              </>
            )}
          </div>
        </div>
        <AgentTopologyGraph
          ref={graphHandleRef}
          agents={agents}
          workflows={workflows}
          entryName={entryName}
          selected={selected}
          onSelect={handleGraphSelect}
          zoom={zoom}
          onZoomChange={setZoom}
          offsets={layoutOffsets}
          onOffsetsChange={setLayoutOffsets}
          readOnly={readOnly}
          onAttachNodeToWorkflow={attachNodeToWorkflow}
          onConnectNodes={connectWorkflowNodes}
          onDisconnectConnection={disconnectWorkflowNodes}
          collapsedWorkflowIds={collapsedWorkflowIds}
          onToggleWorkflowCollapsed={toggleWorkflowCollapsed}
          fullscreen={fullscreen}
        />
        <div className="flex flex-wrap items-center gap-3 border-t border-line px-3.5 py-2 text-[10px] text-faint">
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-4 rounded-[3px] border border-[rgba(139,92,246,0.6)] bg-[rgba(139,92,246,0.16)]" />
            串行 sequential
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-4 rounded-[3px] border border-[rgba(96,165,250,0.65)] bg-[rgba(96,165,250,0.16)]" />
            并行 parallel
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-4 rounded-[3px] border border-dashed border-[rgba(245,158,11,0.7)] bg-[rgba(245,158,11,0.16)]" />
            循环 loop
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-4 rounded-[3px] border border-line bg-[var(--card-bg)]" />
            子智能体
          </span>
          <span>→ 表示已确认的执行连线</span>
          <span className="ml-auto hidden sm:inline">拖卡片改归属（不自动连线）· 拖「+」/「入口」/已有连线完成连接 · 悬停连线「×」或选中按 Delete 断开 · 空白平移 · Ctrl/⌘ + 滚轮缩放</span>
        </div>
      </div>
    );
  }

  function renderGraphWorkspace(fullscreen: boolean) {
    return (
      <div
        className={cx(
          "grid gap-3",
          // 宽屏（2xl）非全屏时也撑满主区剩余高度：画布纵向展开，画布/属性面板两列同高
          fullscreen ? "min-h-0 flex-1 grid-rows-1" : "2xl:min-h-0 2xl:flex-1",
          inspectorOpen
            ? fullscreen
              ? "grid-cols-[minmax(0,1fr)_360px]"
              : "lg:grid-cols-[minmax(0,1fr)_340px] 2xl:grid-cols-[minmax(0,1fr)_360px]"
            : "grid-cols-1",
        )}
      >
        {renderCanvasCard(fullscreen)}
        {inspectorOpen ? renderInspector(fullscreen) : null}
      </div>
    );
  }

  return (
    <>
      <div
        className={cx(
          // 宽屏（2xl）取消宽度上限：拓扑画布随详情区铺满（2K 最大化约 2000px 宽），不再留右侧空带
          "flex w-full max-w-[1180px] flex-col gap-3.5 2xl:max-w-none",
          // 拓扑视图在 2xl 下由父级 flex 链分配到主区全部剩余高度，表单视图仍按内容自然滚动
          viewMode === "graph" && "2xl:min-h-0 2xl:flex-1",
        )}
      >
      {/* 顶部视图切换与操作栏 */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-[14px] border border-line bg-[var(--card-bg-soft)] px-3 py-2.5">
        <div className="flex rounded-[10px] border border-line bg-[var(--inset)] p-0.5">
          <button
            type="button"
            onClick={() => switchViewMode("graph")}
            className={cx(
              "flex items-center gap-1.5 rounded-[8px] px-2.5 py-1.5 text-[11.5px] font-medium transition-colors",
              viewMode === "graph"
                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                : "text-dim hover:text-ink",
            )}
          >
            <Icon name="share" size={12} />
            拓扑视图
          </button>
          <button
            type="button"
            onClick={() => switchViewMode("form")}
            className={cx(
              "flex items-center gap-1.5 rounded-[8px] px-2.5 py-1.5 text-[11.5px] font-medium transition-colors",
              viewMode === "form"
                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                : "text-dim hover:text-ink",
            )}
          >
            <Icon name="layers" size={12} />
            表单配置
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-faint">
          <span>
            入口 <span className="font-mono text-dim">{entryName || "未设置"}</span>
          </span>
          <span>·</span>
          <span>{agents.length} 个子智能体</span>
          <span>·</span>
          <span>{workflows.length} 条工作流</span>
          <span>·</span>
          <span>{skills.length} 个技能</span>
          <span>·</span>
          <span>{remoteTools.length} 个远程 MCP</span>
        </div>

        {viewMode === "graph" && !readOnly && (
          <div className="ml-auto flex items-center gap-1.5">
            <GlassButton size="xs" variant="glass" onClick={addAgent} title="添加子智能体">
              <Icon name="plus" size={11} />
              子智能体
            </GlassButton>
            <GlassButton size="xs" variant="glass" onClick={addWorkflow} title="添加工作流">
              <Icon name="plus" size={11} />
              工作流
            </GlassButton>
          </div>
        )}
      </div>

      {!readOnly && connectionIssues.length > 0 && (
        <div
          data-connection-warning="true"
          className="flex shrink-0 flex-col gap-1.5 rounded-[14px] border border-[rgba(245,158,11,0.55)] bg-[rgba(245,158,11,0.1)] px-3.5 py-2.5 text-[11px] leading-relaxed text-[#fbbf24]"
        >
          <div className="flex items-center gap-2 font-semibold">
            <Icon name="alert" size={13} />
            存在未连线节点，暂不能保存
          </div>
          <ul className="flex list-disc flex-col gap-0.5 pl-5">
            {connectionIssues.map((issue) => (
              <li key={`${issue.workflowIndex}-${issue.workflowName}`}>{issue.message}</li>
            ))}
          </ul>
          <div className="text-[10.5px] text-[#fcd34d]/85">
            在拓扑画布中从节点右侧「+」或工作流「入口」拖线到目标节点完成连接；悬停连线「×」或选中按 Delete 可断开。
          </div>
        </div>
      )}

      {/* 视图内容：key 跟随当前视图重新挂载，按切换方向播放左右滑入；
          wrapper 保持 flex-col + gap，沿用原先各区块之间的 14px 间距 */}
      <div
        key={viewMode}
        className={cx(
          "flex flex-col gap-3.5",
          viewSlide === "forward" && "agent-tab-enter-forward",
          viewSlide === "backward" && "agent-tab-enter-backward",
          // 拓扑视图：内容列占满剩余高度，画布 flex-1、底部折叠栏固定贴底
          viewMode === "graph" && "min-h-0 flex-1",
        )}
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget) setViewSlide("none");
        }}
      >
      {viewMode === "graph" ? (
        <>
          {maximized ? (
            <div className="rounded-[14px] border border-dashed border-line bg-[var(--card-bg-soft)] px-4 py-8 text-center text-[11.5px] leading-relaxed text-faint">
              拓扑画布已放大占满程序窗口。按 Esc 或点击窗口右上角「还原窗口」返回配置页。
            </div>
          ) : (
            renderGraphWorkspace(false)
          )}

          <details className="shrink-0 rounded-[14px] border border-line bg-[var(--card-bg-soft)]">
            <summary className="cursor-pointer select-none px-3.5 py-2.5 text-[11.5px] font-medium text-dim transition-colors hover:text-ink">
              运行器、技能与远程 MCP 配置
              <span className="ml-2 text-[10px] font-normal text-faint">
                {runnerName || "默认入口"} · {skills.length} 技能 · {remoteTools.length} 远程 MCP
              </span>
            </summary>
            <div className="flex flex-col gap-3 border-t border-line p-3.5">
              {renderRunnerSection()}
              {renderSkillsSection()}
              {renderRemoteMcpSection()}
            </div>
          </details>
        </>
      ) : (
        <>
          {renderAgentSection()}
          {renderWorkflowSection()}
          {renderRunnerSection()}
          {renderSkillsSection()}
          {renderRemoteMcpSection()}
        </>
      )}
      </div>
      </div>
      {maxStage !== "closed" &&
        createPortal(
          <div
            ref={maxPortalRef}
            className={cx(
              "agent-max-stage fixed inset-0 z-[300] flex flex-col text-ink",
              maxStage === "closing" && "is-closing",
            )}
            onAnimationEnd={(event) => {
              if (event.target === event.currentTarget && maxStage === "closing") setMaxStage("closed");
            }}
            style={{
              background: "linear-gradient(152deg, var(--bg-a) 0%, var(--bg-b) 46%, var(--bg-c) 100%)",
            }}
          >
            <header
              className="flex flex-wrap items-center gap-2.5 border-b border-line px-4 py-2.5"
              style={{
                background: "color-mix(in srgb, var(--card-bg-soft) 78%, transparent)",
                backdropFilter: "blur(18px)",
              }}
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] border border-line bg-[var(--card-bg-soft)] text-[var(--accent)]">
                <Icon name="share" size={15} />
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13px] font-semibold text-ink">智能体拓扑画布</span>
                  <span className="rounded-full border border-[color-mix(in_srgb,var(--accent)_40%,transparent)] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--accent)]">
                    全屏窗口
                  </span>
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-faint">
                  {config.agent?.agentId && <span className="font-mono">{config.agent.agentId}</span>}
                  {config.agent?.agentName && (
                    <>
                      {config.agent?.agentId && <span>·</span>}
                      <span>{config.agent.agentName}</span>
                    </>
                  )}
                  <span>·</span>
                  <span>
                    入口 <span className="font-mono text-dim">{entryName || "未设置"}</span>
                  </span>
                  <span>·</span>
                  <span>
                    {agents.length} 个子智能体 · {workflows.length} 条工作流
                  </span>
                </div>
              </div>
              <div className="ml-auto flex flex-wrap items-center gap-1.5">
                {!readOnly && (
                  <>
                    <GlassButton size="xs" variant="glass" onClick={addAgent} title="添加子智能体">
                      <Icon name="plus" size={12} />
                      子智能体
                    </GlassButton>
                    <GlassButton size="xs" variant="glass" onClick={addWorkflow} title="添加工作流">
                      <Icon name="plus" size={12} />
                      工作流
                    </GlassButton>
                  </>
                )}
                <GlassButton
                  size="xs"
                  variant="glass"
                  onClick={closeMaximized}
                  title="还原窗口（Esc）"
                >
                  <Icon name="restore" size={12} />
                  还原窗口
                </GlassButton>
              </div>
            </header>
            <div className="flex min-h-0 flex-1 flex-col p-3">{renderGraphWorkspace(true)}</div>
          </div>,
          document.body,
        )}
    </>
  );
}
