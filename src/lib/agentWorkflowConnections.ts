/**
 * 拓扑工作流连线规则（前端共享）
 * ------------------------------------------------------------------
 * 数据模型：workflow.connections 显式记录工作流内部连线：
 * - from = null 表示「工作流入口」→ 子节点（sequential / loop 的起点，parallel 的每个分支）
 * - from = 子节点名称 表示「上游子节点」→「下游子节点」（sequential / loop）
 * - connections 为 undefined/null 时表示旧配置的隐式连线（按 subAgents 顺序自动完整连接），
 *   保持向后兼容；一旦用户在拓扑画布中拖入节点、连线或断线，就物化为显式 connections。
 *
 * 规则：
 * - sequential / loop：所有子节点必须组成一条从入口出发的完整单向链。
 * - parallel：每个子节点都必须有一条从工作流入口出发的分支连线，分支之间不互相连线。
 * - 任一子节点不满足上述规则（未连线 / 未接入流程）时，禁止保存。
 */
import type { AgentConfigData, AgentWorkflowConfig, AgentWorkflowConnection } from "../api";

export type WorkflowConnectionType = "sequential" | "parallel" | "loop";

export interface WorkflowConnectionAnalysis {
  /** 是否为显式 connections（旧配置为隐式） */
  explicit: boolean;
  /** 连线是否完整可用 */
  valid: boolean;
  /** 有效连线（显式时按子节点过滤后的连线，隐式时为推导出的完整连线） */
  edges: AgentWorkflowConnection[];
  /** 已从入口接入流程的子节点名称 */
  connectedNames: Set<string>;
  /** 未连线 / 未接入流程的子节点名称（用于画布高亮与保存拦截） */
  invalidNames: string[];
  /** 结构性问题（例如并行分支存在节点间连线、循环引用等） */
  issues: string[];
  /** 是否所有子节点均已有连接（等价于 valid 且无结构性错误） */
  complete: boolean;
}

export interface AgentConnectionIssue {
  workflowIndex: number;
  workflowName: string;
  workflowType: WorkflowConnectionType;
  invalidNames: string[];
  message: string;
}

export interface ConnectionMutationResult {
  ok: boolean;
  changed: boolean;
  workflow: AgentWorkflowConfig;
  notice: string;
}

export function workflowTypeKey(type?: string | null): WorkflowConnectionType {
  const normalized = (type ?? "").trim().toLowerCase();
  if (normalized === "parallel") return "parallel";
  if (normalized === "loop") return "loop";
  return "sequential";
}

function trim(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** 工作流子节点名称（按 subAgents 顺序，忽略空白与重复名称） */
export function workflowChildNames(workflow: AgentWorkflowConfig): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const raw of workflow.subAgents ?? []) {
    const name = trim(raw);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

/** 旧配置（connections 未设置）按 subAgents 顺序推导出完整隐式连线 */
export function buildImplicitConnections(
  type: string | null | undefined,
  childNames: string[],
): AgentWorkflowConnection[] {
  const names = childNames.map(trim).filter(Boolean);
  if (names.length === 0) return [];
  if (workflowTypeKey(type) === "parallel") {
    return names.map((name) => ({ from: null, to: name }));
  }
  const edges: AgentWorkflowConnection[] = [{ from: null, to: names[0] }];
  for (let i = 1; i < names.length; i += 1) {
    edges.push({ from: names[i - 1], to: names[i] });
  }
  return edges;
}

/** 按工作流类型给出一组完整连线（parallel 全部接入口；sequential/loop 按顺序串成链） */
export function buildCompleteConnections(
  type: string | null | undefined,
  childNames: string[],
): AgentWorkflowConnection[] {
  return buildImplicitConnections(type, childNames);
}

export function hasExplicitConnections(workflow: AgentWorkflowConfig): boolean {
  return workflow.connections !== undefined && workflow.connections !== null;
}

type ResolvedConnection = { from: string | null; to: string };

function normalizeConnection(raw: AgentWorkflowConnection): ResolvedConnection | null {
  const to = trim(raw?.to);
  if (!to) return null;
  const from = trim(raw?.from) || null;
  return { from, to };
}

/** 读取显式连线（未设置时返回 null） */
export function explicitConnections(workflow: AgentWorkflowConfig): ResolvedConnection[] | null {
  if (!hasExplicitConnections(workflow)) return null;
  const result: ResolvedConnection[] = [];
  const seen = new Set<string>();
  for (const raw of workflow.connections ?? []) {
    const edge = normalizeConnection(raw);
    if (!edge) continue;
    const key = `${edge.from ?? ""}→${edge.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(edge);
  }
  return result;
}

/** 渲染 / 校验使用的有效连线：显式则读取（过滤已不存在的子节点），否则推导隐式完整链 */
export function effectiveWorkflowConnections(workflow: AgentWorkflowConfig): ResolvedConnection[] {
  const names = workflowChildNames(workflow);
  const nameSet = new Set(names);
  const explicit = explicitConnections(workflow);
  if (explicit === null) {
    return buildImplicitConnections(workflow.type, names) as ResolvedConnection[];
  }
  const result: ResolvedConnection[] = [];
  const seen = new Set<string>();
  for (const edge of explicit) {
    if (!edge.to || !nameSet.has(edge.to)) continue;
    if (edge.from !== null && (!nameSet.has(edge.from) || edge.from === edge.to)) continue;
    const key = `${edge.from ?? ""}→${edge.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(edge);
  }
  return result;
}

function chainPathFromConnections(
  rawEdges: AgentWorkflowConnection[],
  childNames: string[],
): { path: string[]; connected: boolean; issues: string[] } {
  const nameSet = new Set(childNames);
  const issues: string[] = [];
  const edges: ResolvedConnection[] = [];
  for (const rawEdge of rawEdges) {
    const edge = normalizeConnection(rawEdge);
    if (edge && edge.to && nameSet.has(edge.to)) edges.push(edge);
  }
  const entryEdges = edges.filter((edge) => edge.from === null);
  const incoming = new Map<string, string | null>();
  const outgoing = new Map<string | null, string>();
  for (const edge of edges) {
    if (edge.from !== null && (!nameSet.has(edge.from) || edge.from === edge.to)) {
      issues.push(`存在无效连线：${edge.from ?? "入口"} → ${edge.to}`);
      continue;
    }
    if (incoming.has(edge.to)) {
      issues.push(`节点「${edge.to}」有多个上游连接`);
      continue;
    }
    incoming.set(edge.to, edge.from);
    if (outgoing.has(edge.from)) {
      issues.push(
        edge.from === null
          ? "工作流入口连接了多个首节点"
          : `节点「${edge.from}」连接了多个下游`,
      );
      continue;
    }
    outgoing.set(edge.from, edge.to);
  }
  if (entryEdges.length === 0) {
    issues.push("缺少从工作流入口出发的连接");
  }
  const start = entryEdges.find((edge) => edge.to && nameSet.has(edge.to))?.to ?? null;
  const path: string[] = [];
  const visited = new Set<string>();
  let cursor: string | null = start;
  while (cursor && nameSet.has(cursor) && !visited.has(cursor)) {
    visited.add(cursor);
    path.push(cursor);
    cursor = outgoing.get(cursor) ?? null;
  }
  if (cursor && visited.has(cursor)) {
    issues.push("连线形成了循环");
  }
  const expectedChainEdges = childNames.length; // 入口→首节点 1 条 + 节点间 N-1 条
  if (path.length === childNames.length && edges.length !== expectedChainEdges) {
    issues.push("存在多余的连线");
  }
  return { path, connected: path.length > 0, issues };
}

/** 分析单个工作流的连线完整度；用于画布高亮、警告条与保存拦截 */
export function analyzeWorkflowConnections(workflow: AgentWorkflowConfig): WorkflowConnectionAnalysis {
  const childNames = workflowChildNames(workflow);
  const type = workflowTypeKey(workflow.type);
  const explicit = hasExplicitConnections(workflow);
  if (!explicit) {
    return {
      explicit: false,
      valid: true,
      edges: buildImplicitConnections(type, childNames),
      connectedNames: new Set(childNames),
      invalidNames: [],
      issues: [],
      complete: true,
    };
  }

  const rawEdges = explicitConnections(workflow) ?? [];
  const nameSet = new Set(childNames);
  const edges = rawEdges.filter(
    (edge) =>
      Boolean(edge.to) &&
      nameSet.has(edge.to) &&
      (edge.from === null || (nameSet.has(edge.from) && edge.from !== edge.to)),
  );
  const issues: string[] = [];
  if (edges.length !== rawEdges.length) {
    issues.push("存在引用了不存在节点或自连的无效连线");
  }

  if (childNames.length === 0) {
    return {
      explicit: true,
      valid: true,
      edges,
      connectedNames: new Set(),
      invalidNames: [],
      issues,
      complete: issues.length === 0,
    };
  }

  if (type === "parallel") {
    const entryTargets = new Set<string>();
    for (const edge of edges) {
      if (edge.from !== null) {
        issues.push("并行工作流的分支只能从工作流入口连接");
        continue;
      }
      if (edge.to) entryTargets.add(edge.to);
    }
    const invalidNames = childNames.filter((name) => !entryTargets.has(name));
    const valid = invalidNames.length === 0 && issues.length === 0;
    return {
      explicit: true,
      valid,
      edges,
      connectedNames: entryTargets,
      invalidNames,
      issues,
      complete: valid,
    };
  }

  const { path, issues: chainIssues } = chainPathFromConnections(edges, childNames);
  issues.push(...chainIssues);
  const connectedNames = new Set(path);
  const invalidNames = childNames.filter((name) => !connectedNames.has(name));
  const valid = invalidNames.length === 0 && issues.length === 0;
  return {
    explicit: true,
    valid,
    edges,
    connectedNames,
    invalidNames,
    issues,
    complete: valid,
  };
}

/** 汇总整份配置中不满足连线规则的工作流（仅显式 connections 可能失败） */
export function collectAgentConnectionIssues(config: AgentConfigData | null | undefined): AgentConnectionIssue[] {
  const workflows = config?.module?.agentWorkflows ?? [];
  const issues: AgentConnectionIssue[] = [];
  workflows.forEach((workflow, workflowIndex) => {
    const analysis = analyzeWorkflowConnections(workflow);
    if (analysis.valid) return;
    const workflowName = trim(workflow.name) || `第 ${workflowIndex + 1} 个工作流`;
    const invalidNames = analysis.invalidNames;
    let detail: string;
    if (invalidNames.length > 0) {
      const shown = invalidNames.slice(0, 4).join("、");
      const more = invalidNames.length > 4 ? ` 等 ${invalidNames.length} 个` : "";
      detail = `有 ${invalidNames.length} 个节点未连线：${shown}${more}`;
    } else {
      detail = analysis.issues[0] ?? "连线不完整";
    }
    issues.push({
      workflowIndex,
      workflowName,
      workflowType: workflowTypeKey(workflow.type),
      invalidNames,
      message: `工作流「${workflowName}」${detail}`,
    });
  });
  return issues;
}

export function formatAgentConnectionIssues(issues: AgentConnectionIssue[]): string {
  if (issues.length === 0) return "";
  const first = issues.slice(0, 3).map((issue) => issue.message);
  const suffix = issues.length > 3 ? `；另有 ${issues.length - 3} 个工作流存在未连线节点` : "";
  return `${first.join("；")}${suffix}。请先在拓扑画布中把未连线节点接入流程后再保存。`;
}

function sameEdge(a: AgentWorkflowConnection, b: AgentWorkflowConnection): boolean {
  return (a.from ?? null) === (b.from ?? null) && a.to === b.to;
}

function edgeKey(edge: AgentWorkflowConnection): string {
  return `${edge.from ?? ""}→${edge.to ?? ""}`;
}

function dedupeEdges(edges: AgentWorkflowConnection[]): AgentWorkflowConnection[] {
  const seen = new Set<string>();
  const result: AgentWorkflowConnection[] = [];
  for (const edge of edges) {
    const key = edgeKey(edge);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(edge);
  }
  return result;
}

/** 物化显式连线：旧配置按当前 subAgents 顺序补全为完整连线后再改动 */
export function materializeWorkflowConnections(workflow: AgentWorkflowConfig): AgentWorkflowConfig {
  if (hasExplicitConnections(workflow)) {
    return {
      ...workflow,
      connections: effectiveWorkflowConnections(workflow),
    };
  }
  const names = workflowChildNames(workflow);
  return {
    ...workflow,
    connections: buildImplicitConnections(workflow.type, names),
  };
}

/** 链式工作流：把入口可达路径放到 subAgents 前面并保持路径顺序，其余节点按原子顺序追加 */
export function alignChainSubAgents(
  workflow: AgentWorkflowConfig,
  edges: AgentWorkflowConnection[],
): string[] {
  const names = workflowChildNames(workflow);
  if (workflowTypeKey(workflow.type) === "parallel") return names;
  const { path } = chainPathFromConnections(edges, names);
  const inPath = new Set(path);
  return [...path, ...names.filter((name) => !inPath.has(name))];
}

/** 连接两个节点 / 从工作流入口连接到子节点；自动替换冲突的上游或下游连接 */
export function connectWorkflowConnection(
  workflow: AgentWorkflowConfig,
  fromRaw: string | null | undefined,
  toRaw: string,
): ConnectionMutationResult {
  const workflowName = trim(workflow.name) || "当前工作流";
  const to = trim(toRaw);
  const from = trim(fromRaw) || null;
  const childNames = workflowChildNames(workflow);
  const nameSet = new Set(childNames);
  if (!to || !nameSet.has(to)) {
    return { ok: false, changed: false, workflow, notice: `目标节点「${to || "未命名"}」不在工作流「${workflowName}」中` };
  }
  if (from !== null && !nameSet.has(from)) {
    return { ok: false, changed: false, workflow, notice: `来源节点「${from}」不在工作流「${workflowName}」中` };
  }
  if (from !== null && from === to) {
    return { ok: false, changed: false, workflow, notice: "不能把节点连接到它自己" };
  }

  const type = workflowTypeKey(workflow.type);
  const materialized = materializeWorkflowConnections(workflow);
  const currentEdges = effectiveWorkflowConnections(materialized);

  if (type === "parallel") {
    if (from !== null) {
      return {
        ok: false,
        changed: false,
        workflow,
        notice: "并行工作流的分支由工作流入口分别连接，分支之间不能互相连线",
      };
    }
    const nextEdge: AgentWorkflowConnection = { from: null, to };
    if (currentEdges.some((edge) => sameEdge(edge, nextEdge))) {
      return { ok: true, changed: false, workflow, notice: `「${to}」已接入工作流「${workflowName}」` };
    }
    const nextEdges = dedupeEdges([...currentEdges, nextEdge]);
    return {
      ok: true,
      changed: true,
      workflow: { ...materialized, connections: nextEdges },
      notice: `已把「${to}」接入并行工作流「${workflowName}」`,
    };
  }

  // 链式工作流：检查是否成环（从目标沿下游走能否回到来源）
  if (from !== null) {
    const outgoing = new Map<string, string>();
    for (const edge of currentEdges) {
      if (edge.from !== null && edge.to) outgoing.set(edge.from, edge.to);
    }
    let cursor: string | undefined = to;
    const visited = new Set<string>();
    while (cursor && !visited.has(cursor)) {
      if (cursor === from) {
        return { ok: false, changed: false, workflow, notice: "不能形成循环连接" };
      }
      visited.add(cursor);
      cursor = outgoing.get(cursor);
    }
  }

  const nextEdge: AgentWorkflowConnection = { from, to };
  const already = currentEdges.some((edge) => sameEdge(edge, nextEdge));
  const filtered = currentEdges.filter(
    (edge) => (edge.from ?? null) !== from && edge.to !== to,
  );
  const nextEdges = dedupeEdges([...filtered, nextEdge]);
  const nextSubAgents = alignChainSubAgents(materialized, nextEdges);
  const changed =
    !already ||
    nextEdges.length !== currentEdges.length ||
    nextSubAgents.length !== (materialized.subAgents ?? []).length ||
    nextSubAgents.some((name, index) => name !== trim(materialized.subAgents?.[index]));
  return {
    ok: true,
    changed,
    workflow: {
      ...materialized,
      subAgents: nextSubAgents,
      connections: nextEdges,
    },
    notice: from === null
      ? `已把「${to}」接入流程入口`
      : `已连接「${from}」→「${to}」`,
  };
}

/** 断开一条连线；不会自动补连，剩余未接入节点会触发保存拦截 */
export function disconnectWorkflowConnection(
  workflow: AgentWorkflowConfig,
  fromRaw: string | null | undefined,
  toRaw: string,
): ConnectionMutationResult {
  const from = trim(fromRaw) || null;
  const to = trim(toRaw);
  const materialized = materializeWorkflowConnections(workflow);
  const currentEdges = effectiveWorkflowConnections(materialized);
  const targetEdge: AgentWorkflowConnection = { from, to };
  if (!currentEdges.some((edge) => sameEdge(edge, targetEdge))) {
    return { ok: false, changed: false, workflow, notice: "这条连线已不存在" };
  }
  const nextEdges = currentEdges.filter((edge) => !sameEdge(edge, targetEdge));
  const nextWorkflow: AgentWorkflowConfig = {
    ...materialized,
    subAgents: alignChainSubAgents(materialized, nextEdges),
    connections: nextEdges,
  };
  const label = from === null ? `入口 →「${to}」` : `「${from}」→「${to}」`;
  return {
    ok: true,
    changed: true,
    workflow: nextWorkflow,
    notice: `已断开连线 ${label}`,
  };
}

/**
 * 把节点放进工作流但不自动连线：
 * - 旧配置先把原有隐式完整链物化，保证已有节点不受影响
 * - 新节点追加到 subAgents 末尾，connections 中没有它的连线
 */
export function attachChildWithoutConnection(
  workflow: AgentWorkflowConfig,
  childNameRaw: string,
): AgentWorkflowConfig {
  const childName = trim(childNameRaw);
  if (!childName) return workflow;
  const names = workflowChildNames(workflow);
  if (names.includes(childName)) return workflow;
  const materialized = materializeWorkflowConnections(workflow);
  return {
    ...materialized,
    subAgents: [...(materialized.subAgents ?? []), childName],
  };
}

/**
 * 把节点从工作流移出：如果该节点在链中，自动把它的上游和下游桥接起来（heal），
 * 避免移动节点导致旧工作流其他节点断链；链路本身已断开的则不额外补连。
 */
export function detachChildWithHeal(
  workflow: AgentWorkflowConfig,
  childNameRaw: string,
): AgentWorkflowConfig {
  const childName = trim(childNameRaw);
  if (!childName) return workflow;
  const currentSubAgents = workflow.subAgents ?? [];
  if (!currentSubAgents.some((name) => trim(name) === childName)) return workflow;

  // 旧配置没有显式连线，删掉节点后按剩余顺序仍保持完整隐式链
  if (!hasExplicitConnections(workflow)) {
    return {
      ...workflow,
      subAgents: currentSubAgents.filter((name) => trim(name) !== childName),
    };
  }

  const materialized = materializeWorkflowConnections(workflow);
  const edges = effectiveWorkflowConnections(materialized);
  const incoming = edges.find((edge) => edge.to === childName);
  const outgoing = edges.find((edge) => edge.from === childName);
  const nextEdges: ResolvedConnection[] = edges.filter(
    (edge) => edge.from !== childName && edge.to !== childName,
  );
  if (incoming && outgoing && outgoing.to && incoming.from !== outgoing.to) {
    const healed: ResolvedConnection = { from: incoming.from ?? null, to: outgoing.to };
    const exists = nextEdges.some((edge) => sameEdge(edge, healed));
    if (!exists) nextEdges.push(healed);
  }
  const nextSubAgents = currentSubAgents.filter((name) => trim(name) !== childName);
  const aligned = alignChainSubAgents(
    { ...materialized, subAgents: nextSubAgents },
    nextEdges,
  );
  return {
    ...materialized,
    subAgents: aligned,
    connections: nextEdges,
  };
}

/** 节点 / 工作流改名时同步连线中的引用 */
export function renameConnectionReferences(
  workflow: AgentWorkflowConfig,
  oldNameRaw: string,
  newNameRaw: string,
): AgentWorkflowConfig {
  if (!hasExplicitConnections(workflow)) return workflow;
  const oldName = trim(oldNameRaw);
  const newName = trim(newNameRaw);
  if (!oldName || !newName || oldName === newName) return workflow;
  const edges = explicitConnections(workflow) ?? [];
  let changed = false;
  const nextEdges = edges.map((edge) => {
    const nextFrom = edge.from === oldName ? newName : edge.from;
    const nextTo = edge.to === oldName ? newName : edge.to;
    if (nextFrom !== edge.from || nextTo !== edge.to) changed = true;
    return { from: nextFrom ?? null, to: nextTo ?? "" };
  });
  if (!changed) return workflow;
  return {
    ...workflow,
    connections: nextEdges,
  };
}

/** 切换工作流类型时重建完整连线（仅显式连线需要；旧配置保持隐式自动推导） */
export function retypeWorkflow(
  workflow: AgentWorkflowConfig,
  nextType: string,
): AgentWorkflowConfig {
  if (!hasExplicitConnections(workflow)) {
    return { ...workflow, type: nextType };
  }
  const names = workflowChildNames(workflow);
  return {
    ...workflow,
    type: nextType,
    connections: buildCompleteConnections(nextType, names),
  };
}

/** 调整子节点顺序：完整链式工作流按新顺序重建完整链；并行或已断线的工作流只调整顺序，不自动补连 */
export function reorderWorkflowChildren(
  workflow: AgentWorkflowConfig,
  nextSubAgents: string[],
): AgentWorkflowConfig {
  if (!hasExplicitConnections(workflow) || workflowTypeKey(workflow.type) === "parallel") {
    return { ...workflow, subAgents: nextSubAgents };
  }
  if (!analyzeWorkflowConnections(workflow).valid) {
    return { ...workflow, subAgents: nextSubAgents };
  }
  return {
    ...workflow,
    subAgents: nextSubAgents,
    connections: buildCompleteConnections(workflow.type, nextSubAgents),
  };
}