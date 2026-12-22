/**
 * 高级配置拓扑画布
 * ------------------------------------------------------------------
 * 以 draw.io 式交互呈现 Runner → 入口节点 → 嵌套工作流 / 子智能体：
 * - 节点绝对定位 + SVG 连线，自动按工作流类型紧凑排版，不再裁切到视口外
 * - 拖拽任意节点自由排布：拖动工作流时内部子节点随动，拖动子节点时父容器自动包住
 * - 将子智能体 / 子工作流拖入某个工作流容器后只调整归属，不自动连线；用户从工作流「入口」或节点右侧「+」拖线自定义连接
 * - 已有连线可悬停后点「断开」、选中后按 Delete 断开，或直接拖动重连；未接线 / 未接入流程的节点以琥珀色虚线提示并阻止保存
 * - 拖拽空白区域平移画布；滚轮 / 触控板平移；Ctrl（⌘）+ 滚轮以指针为中心缩放
 * - 初始自动适应画布，工具栏提供「适应画布」「重置节点布局」
 * - 手动偏移只保存在当前页面会话内（offsets 由父组件持有，切换拓扑/全屏时保留）
 */
import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import type { AgentSubAgentConfig, AgentWorkflowConfig } from "../api";
import { Icon, type IconName } from "./Icon";
import { cx } from "../lib/cx";
import { prefersReducedMotion } from "../lib/motion";
import {
  analyzeWorkflowConnections,
  effectiveWorkflowConnections,
} from "../lib/agentWorkflowConnections";
import type { WorkflowConnectionAnalysis } from "../lib/agentWorkflowConnections";

export interface GraphSelection {
  kind: "agent" | "workflow";
  name: string;
}

export interface GraphOffset {
  dx: number;
  dy: number;
}

export type GraphOffsets = Record<string, GraphOffset>;

export interface AgentTopologyGraphHandle {
  /** 缩放到完整显示全部节点并居中（不改变手动排布偏移） */
  fitView: () => void;
  /** 清除所有手动拖拽偏移并回到自动布局的中心视角 */
  resetLayout: () => void;
}

export const TOPOLOGY_MIN_ZOOM = 0.35;
export const TOPOLOGY_MAX_ZOOM = 1.6;

export function clampTopologyZoom(value: number): number {
  return Math.max(TOPOLOGY_MIN_ZOOM, Math.min(TOPOLOGY_MAX_ZOOM, Math.round(value * 100) / 100));
}

interface Props {
  agents: AgentSubAgentConfig[];
  workflows: AgentWorkflowConfig[];
  entryName: string;
  selected: GraphSelection | null;
  onSelect: (selection: GraphSelection | null) => void;
  zoom: number;
  onZoomChange: (zoom: number) => void;
  offsets: GraphOffsets;
  onOffsetsChange: (updater: (prev: GraphOffsets) => GraphOffsets) => void;
  /** 只读配置下仍可自由拖动节点，但拖入工作流不修改成员关系 */
  readOnly?: boolean;
  /** 将子智能体 / 子工作流拖入目标工作流：仅调整归属，不自动连线 */
  onAttachNodeToWorkflow?: (
    kind: "agent" | "workflow",
    name: string,
    workflowName: string,
  ) => void;
  /** 在同一工作流内连接两个节点（fromName 为 null 表示从工作流入口连接） */
  onConnectNodes?: (
    workflowName: string,
    fromName: string | null,
    toName: string,
  ) => string;
  /** 断开工作流内的一条连线 */
  onDisconnectConnection?: (
    workflowName: string,
    fromName: string | null,
    toName: string,
  ) => string;
  /** 已折叠的工作流节点 id 集合（按节点路径 id，仅影响画布展示，不改变配置） */
  collapsedWorkflowIds?: ReadonlySet<string>;
  /** 切换某个工作流的折叠 / 展开状态 */
  onToggleWorkflowCollapsed?: (workflowId: string, collapsed: boolean) => void;
  fullscreen?: boolean;
}

/* ----------------------------- 画布尺寸常量 ----------------------------- */

const AGENT_W = 204;
const AGENT_H = 108;
const MIN_WORKFLOW_W = 300;
const WF_PAD_X = 18;
const WF_PAD_TOP = 12;
const WF_HEADER_H = 50;
/** 头部与子节点之间留出入口连线通道与端口位置 */
const WF_BODY_START = 92;
const WF_PAD_BOTTOM = 16;
const WF_FOOTER_H = 20;
/** 折叠后的工作流只保留紧凑标题卡：类型、名称、节点数与展开按钮 */
const COLLAPSED_WF_W = 330;
const COLLAPSED_WF_H = WF_PAD_TOP + WF_HEADER_H + 12;
const SEQ_GAP = 56;
const PAR_GAP = 14;
const PAR_GUIDE_W = 68;
const UNUSED_ROOT_GAP_X = 48;
const UNUSED_GAP_Y = 74;
const CANVAS_PAD = 36;
const BOUNDS_PAD = 44;
const RUNNER_PILL_H = 28;
const RUNNER_OFFSET_Y = 52;
const DRAG_THRESHOLD = 3;

/** 端口悬停短提示：薄毛玻璃胶囊，替代原生 title 提示框 */
const PORT_HINT_CLASS =
  "pointer-events-none absolute top-1/2 -translate-y-1/2 whitespace-nowrap rounded-full border border-[color-mix(in_srgb,var(--accent)_26%,var(--border))] bg-[color-mix(in_srgb,var(--card-bg)_78%,transparent)] px-2 py-1 text-[9px] font-medium leading-none text-dim opacity-0 shadow-[0_8px_20px_-10px_rgba(0,0,0,0.55)] backdrop-blur-md transition-opacity duration-150 group-hover:opacity-100";

const ZERO_OFFSET: GraphOffset = { dx: 0, dy: 0 };

/* ----------------------------- 工作流样式 ----------------------------- */

type WorkflowTypeKey = "sequential" | "parallel" | "loop";

const WORKFLOW_STYLE: Record<
  WorkflowTypeKey,
  {
    label: string;
    border: string;
    background: string;
    badgeBg: string;
    badgeText: string;
  }
> = {
  sequential: {
    label: "串行工作流",
    border: "color-mix(in srgb, #8b5cf6 48%, var(--border-strong))",
    background: "color-mix(in srgb, #8b5cf6 7%, var(--card-bg-soft))",
    badgeBg: "color-mix(in srgb, #8b5cf6 16%, transparent)",
    badgeText: "color-mix(in srgb, #8b5cf6 85%, var(--text))",
  },
  parallel: {
    label: "并行工作流",
    border: "color-mix(in srgb, #3b82f6 48%, var(--border-strong))",
    background: "color-mix(in srgb, #3b82f6 7%, var(--card-bg-soft))",
    badgeBg: "color-mix(in srgb, #3b82f6 16%, transparent)",
    badgeText: "color-mix(in srgb, #3b82f6 85%, var(--text))",
  },
  loop: {
    label: "循环工作流",
    border: "color-mix(in srgb, #f59e0b 55%, var(--border-strong))",
    background: "color-mix(in srgb, #f59e0b 8%, var(--card-bg-soft))",
    badgeBg: "color-mix(in srgb, #f59e0b 18%, transparent)",
    badgeText: "color-mix(in srgb, #b45309 85%, var(--text))",
  },
};

function workflowTypeKey(type: string | null | undefined): WorkflowTypeKey {
  const normalized = (type ?? "").trim().toLowerCase();
  if (normalized === "parallel") return "parallel";
  if (normalized === "loop") return "loop";
  return "sequential";
}

/* ----------------------------- 自动布局 ----------------------------- */

interface LaidNode {
  id: string;
  kind: "workflow" | "agent" | "missing";
  name: string;
  parentId: string | null;
  depth: number;
  unused: boolean;
  workflow?: AgentWorkflowConfig;
  agent?: AgentSubAgentConfig;
  missingMessage?: string;
  children: LaidNode[];
  childPos: { x: number; y: number }[];
  /** 工作流被折叠：只渲染紧凑标题卡，内部子孙节点与连线暂时隐藏（配置不变） */
  collapsed: boolean;
  w: number;
  h: number;
  baseX: number;
  baseY: number;
}

interface AutoLayout {
  mainRoot: LaidNode | null;
  unusedRoots: LaidNode[];
  ordered: LaidNode[];
}

/** 统计一个节点下的全部子孙节点数量（折叠摘要展示用） */
function countLaidDescendants(node: LaidNode): number {
  let total = 0;
  for (const child of node.children) {
    total += 1 + countLaidDescendants(child);
  }
  return total;
}

/* ----------------------------- 毛玻璃悬浮提示 ----------------------------- */

interface GraphTipRow {
  label: string;
  value: string;
}

interface GraphTipContent {
  icon: IconName;
  title: string;
  subtitle?: string;
  desc?: string;
  rows?: GraphTipRow[];
  width: number;
  /** 紧凑模式：用于折叠按钮、断开连线等小控件说明 */
  compact?: boolean;
  /** 标题使用等宽字体：工作流 / 子智能体名称与画布节点保持一致 */
  monoTitle?: boolean;
}

interface GraphTipState {
  key: string;
  x: number;
  y: number;
  content: GraphTipContent;
}

const DISCONNECT_EDGE_TIP: GraphTipContent = {
  icon: "close",
  title: "断开连线",
  desc: "点击断开当前连线；选中连线后也可按 Delete 快速断开",
  width: 264,
  compact: true,
};

function buildWorkflowTipContent(node: LaidNode, readOnly: boolean): GraphTipContent {
  const type = workflowTypeKey(node.workflow?.type);
  const typeLabel = type === "parallel" ? "并行工作流" : type === "loop" ? "循环工作流" : "串行工作流";
  const count = countLaidDescendants(node);
  const description = (node.workflow?.description ?? "").trim();
  const rows: GraphTipRow[] = [];
  if (node.children.length > 0) {
    rows.push({
      label: node.collapsed ? "展开" : "折叠",
      value: node.collapsed
        ? "点击右上角「展开」恢复内部节点与连线"
        : "点击右上角「折叠」隐藏内部节点与连线",
    });
  }
  rows.push({ label: "移动", value: "拖拽卡片移动；拖入只改归属，不自动连线" });
  if (readOnly) {
    rows.push({ label: "只读", value: "当前为 YAML 只读配置，仅支持整理视图" });
  } else {
    rows.push({
      label: "连线",
      value:
        type === "parallel"
          ? "从「入口」分别拖线到各分支，分支间不可互连"
          : "从节点「+」或「入口」拖线到工作流内目标节点",
    });
    rows.push({ label: "编辑", value: "点击卡片编辑属性；选中后按 Delete 删除" });
  }
  return {
    icon: "layers",
    title: node.name,
    subtitle: `${typeLabel}${
      node.collapsed ? ` · 已折叠（内部 ${count} 个节点）` : count > 0 ? ` · 内部 ${count} 个节点` : " · 空工作流"
    }`,
    desc: description || undefined,
    rows,
    width: 376,
    monoTitle: true,
  };
}

function buildAgentTipContent(node: LaidNode, readOnly: boolean): GraphTipContent {
  const description = (node.agent?.description ?? "").trim();
  const outputKey = (node.agent?.outputKey ?? "").trim();
  const rows: GraphTipRow[] = [
    { label: "移动", value: readOnly ? "拖拽卡片整理画布位置" : "拖拽卡片移动；拖入工作流可调整归属" },
  ];
  if (readOnly) {
    rows.push({ label: "只读", value: "当前为 YAML 只读配置，仅支持整理视图" });
  } else {
    rows.push({ label: "连线", value: "从右侧「+」拖线到同一工作流内目标节点" });
    rows.push({ label: "编辑", value: "点击卡片编辑属性；选中后按 Delete 删除" });
  }
  return {
    icon: "sparkle",
    title: node.name || "未命名子智能体",
    subtitle: outputKey ? `子智能体 · ${outputKey}` : "子智能体",
    desc: description || undefined,
    rows,
    width: 356,
    monoTitle: true,
  };
}

function buildToggleTipContent(node: LaidNode): GraphTipContent {
  const collapsed = node.collapsed;
  const count = countLaidDescendants(node);
  return {
    icon: "layers",
    title: collapsed ? "展开工作流" : "折叠工作流",
    subtitle: node.name,
    desc: collapsed
      ? `显示内部 ${count} 个节点与连线，恢复原布局；不改变配置与执行逻辑`
      : `隐藏内部 ${count} 个节点与连线，只保留紧凑标题卡；不改变配置与执行逻辑`,
    width: 272,
    compact: true,
  };
}

/** 跟随光标的毛玻璃提示卡：portal 到 body，避免被画布缩放 / 裁剪；接近视口边缘自动翻转 */
function GraphHoverTip({ tip }: { tip: GraphTipState }) {
  const { content } = tip;
  const ref = useRef<HTMLDivElement | null>(null);
  const [position, setPosition] = useState(() => ({ left: tip.x + 14, top: tip.y + 16 }));
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const rect = element.getBoundingClientRect();
    const width = rect.width || content.width;
    const height = rect.height || 150;
    const margin = 12;
    const gapX = 14;
    const gapY = 16;
    let left = tip.x + gapX;
    if (left + width + margin > viewportW) left = tip.x - gapX - width;
    left = Math.max(margin, Math.min(left, viewportW - margin - width));
    let top = tip.y + gapY;
    if (top + height + margin > viewportH) top = tip.y - gapY - height;
    top = Math.max(margin, Math.min(top, viewportH - margin - height));
    setPosition((previous) =>
      previous.left === left && previous.top === top ? previous : { left, top },
    );
  }, [content.width, tip]);

  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      data-graph-tooltip={tip.key}
      className={cx(
        "hover-card graph-tip",
        content.compact && "is-compact",
        content.monoTitle && "is-mono",
      )}
      style={{
        left: position.left,
        top: position.top,
        width: content.width,
        maxWidth: "calc(100vw - 24px)",
      }}
    >
      <div className="hover-card-head">
        <span className="hover-card-icon">
          <Icon name={content.icon} size={14} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="hover-card-title">{content.title}</span>
          {content.subtitle ? <span className="hover-card-sub">{content.subtitle}</span> : null}
        </span>
      </div>
      {content.desc ? <p className="hover-card-desc">{content.desc}</p> : null}
      {content.rows && content.rows.length > 0 ? (
        <div className="hover-card-rows">
          {content.rows.map((row) => (
            <span key={row.label} className="contents">
              <span className="hover-card-label">{row.label}</span>
              <span className="hover-card-value">{row.value}</span>
            </span>
          ))}
        </div>
      ) : null}
    </div>,
    document.body,
  );
}

function workflowHasFooter(node: LaidNode): boolean {
  if (node.kind !== "workflow") return false;
  const type = workflowTypeKey(node.workflow?.type);
  return type === "loop" || (type === "parallel" && node.children.length > 1);
}

function workflowFooterHeight(node: LaidNode): number {
  return workflowHasFooter(node) ? WF_FOOTER_H : 0;
}

function buildAutoLayout(
  agents: AgentSubAgentConfig[],
  workflows: AgentWorkflowConfig[],
  entryName: string,
  collapsedWorkflowIds: ReadonlySet<string>,
): AutoLayout {
  const agentMap = new Map<string, AgentSubAgentConfig>();
  for (const agent of agents) {
    const name = (agent.name ?? "").trim();
    if (name && !agentMap.has(name)) agentMap.set(name, agent);
  }
  const workflowMap = new Map<string, AgentWorkflowConfig>();
  for (const workflow of workflows) {
    const name = (workflow.name ?? "").trim();
    if (name && !workflowMap.has(name)) workflowMap.set(name, workflow);
  }

  const usedNames = new Set<string>();

  const makeNode = (
    rawName: string | null | undefined,
    parentId: string | null,
    key: string,
    ancestors: string[],
    depth: number,
    unused: boolean,
  ): LaidNode => {
    const name = (rawName ?? "").trim();
    const id = parentId ? `${parentId}/${key}` : key;
    const base: LaidNode = {
      id,
      kind: "missing",
      name,
      parentId,
      depth,
      unused,
      children: [],
      childPos: [],
      collapsed: false,
      w: 0,
      h: 0,
      baseX: 0,
      baseY: 0,
    };
    if (!name) {
      return { ...base, missingMessage: "未填写节点名称" };
    }
    if (ancestors.includes(name)) {
      return { ...base, missingMessage: "检测到循环引用" };
    }
    const workflow = workflowMap.get(name);
    if (workflow) {
      const childAncestors = [...ancestors, name];
      const subAgents = workflow.subAgents ?? [];
      // 节点 id 以名称路径为主（仅同名兄弟追加 #2 区分），增删/拖入相邻节点时其它节点的拖拽偏移保持稳定
      const occurrenceByName = new Map<string, number>();
      const children = subAgents.map((sub) => {
        const childName = (sub ?? "").trim();
        const baseKey = childName ? `ref:${encodeURIComponent(childName)}` : "ref:empty";
        const occurrence = (occurrenceByName.get(baseKey) ?? 0) + 1;
        occurrenceByName.set(baseKey, occurrence);
        const key = occurrence === 1 ? baseKey : `${baseKey}#${occurrence}`;
        return makeNode(sub, id, key, childAncestors, depth + 1, unused);
      });
      return {
        ...base,
        kind: "workflow",
        workflow,
        children,
        collapsed: collapsedWorkflowIds.has(id),
      };
    }
    const agent = agentMap.get(name);
    if (agent) {
      return { ...base, kind: "agent", agent };
    }
    return { ...base, missingMessage: "未找到对应智能体或工作流" };
  };

  const collectNames = (node: LaidNode, target: Set<string>): void => {
    if (node.name) target.add(node.name);
    for (const child of node.children) collectNames(child, target);
  };

  const trimmedEntry = entryName.trim();
  const mainRoot = trimmedEntry
    ? makeNode(trimmedEntry, null, `root:${trimmedEntry}`, [], 0, false)
    : null;
  if (mainRoot) collectNames(mainRoot, usedNames);

  const unusedRoots: LaidNode[] = [];
  // 找出被任意工作流引用的节点名称，避免未接入入口的子工作流既挂在父工作流里、又在画布底部重复成独立根节点
  const referencedByWorkflow = new Set<string>();
  for (const workflow of workflowMap.values()) {
    for (const sub of workflow.subAgents ?? []) {
      const subName = (sub ?? "").trim();
      if (subName) referencedByWorkflow.add(subName);
    }
  }
  const addUnusedWorkflowRoot = (name: string): void => {
    const node = makeNode(name, null, `unused-wf:${name}`, [], 0, true);
    if (node.kind === "workflow") {
      unusedRoots.push(node);
      collectNames(node, usedNames);
    }
  };
  // 第一轮只把没有被其它工作流引用的顶层工作流作为未接入根节点，其内部子工作流随父节点一起渲染
  for (const [name] of workflowMap) {
    if (usedNames.has(name) || referencedByWorkflow.has(name)) continue;
    addUnusedWorkflowRoot(name);
  }
  // 兜底：仅出现在循环引用里的未接入工作流仍需展示，避免被完全隐藏
  for (const [name] of workflowMap) {
    if (usedNames.has(name)) continue;
    addUnusedWorkflowRoot(name);
  }
  for (const [name] of agentMap) {
    if (usedNames.has(name)) continue;
    const node = makeNode(name, null, `unused-agent:${name}`, [], 0, true);
    if (node.kind === "agent") {
      unusedRoots.push(node);
      collectNames(node, usedNames);
    }
  }

  const measure = (node: LaidNode): void => {
    node.childPos = [];
    if (node.kind === "workflow" && node.collapsed) {
      node.w = COLLAPSED_WF_W;
      node.h = COLLAPSED_WF_H;
      return;
    }
    for (const child of node.children) measure(child);
    if (node.kind !== "workflow") {
      node.w = AGENT_W;
      node.h = AGENT_H;
      return;
    }
    const type = workflowTypeKey(node.workflow?.type);
    const children = node.children;
    const count = children.length;
    if (count === 0) {
      node.w = MIN_WORKFLOW_W;
      node.h = WF_BODY_START + 34 + WF_PAD_BOTTOM;
      return;
    }
    const footerH = workflowFooterHeight(node);
    if (type === "parallel") {
      const maxChildW = Math.max(...children.map((child) => child.w));
      let cursorY = WF_BODY_START;
      node.childPos = children.map((child) => {
        const pos = { x: WF_PAD_X + PAR_GUIDE_W, y: cursorY };
        cursorY += child.h + PAR_GAP;
        return pos;
      });
      const contentH = cursorY - PAR_GAP - WF_BODY_START;
      node.w = Math.max(MIN_WORKFLOW_W, WF_PAD_X * 2 + PAR_GUIDE_W + maxChildW);
      node.h = WF_BODY_START + contentH + footerH + WF_PAD_BOTTOM;
      return;
    }
    const rowW = children.reduce((sum, child) => sum + child.w, 0) + SEQ_GAP * (count - 1);
    const rowH = Math.max(...children.map((child) => child.h));
    let cursorX = WF_PAD_X;
    node.childPos = children.map((child) => {
      const pos = { x: cursorX, y: WF_BODY_START };
      cursorX += child.w + SEQ_GAP;
      return pos;
    });
    node.w = Math.max(MIN_WORKFLOW_W, rowW + WF_PAD_X * 2);
    node.h = WF_BODY_START + rowH + footerH + WF_PAD_BOTTOM;
  };

  const place = (node: LaidNode, x: number, y: number): void => {
    node.baseX = x;
    node.baseY = y;
    if (node.kind === "workflow" && node.collapsed) return;
    node.children.forEach((child, index) => {
      const pos = node.childPos[index];
      if (pos) place(child, x + pos.x, y + pos.y);
    });
  };

  const allRoots = mainRoot ? [mainRoot, ...unusedRoots] : [...unusedRoots];
  for (const root of allRoots) measure(root);

  if (mainRoot) {
    place(mainRoot, CANVAS_PAD, CANVAS_PAD + RUNNER_OFFSET_Y);
  }

  if (unusedRoots.length > 0) {
    const mainBottom = mainRoot ? mainRoot.baseY + mainRoot.h : CANVAS_PAD + RUNNER_OFFSET_Y;
    const unusedY = mainBottom + UNUSED_GAP_Y;
    let cursorX = CANVAS_PAD;
    for (const root of unusedRoots) {
      place(root, cursorX, unusedY);
      cursorX += root.w + UNUSED_ROOT_GAP_X;
    }
  }

  const ordered: LaidNode[] = [];
  const walk = (node: LaidNode): void => {
    ordered.push(node);
    if (node.kind === "workflow" && node.collapsed) return;
    for (const child of node.children) walk(child);
  };
  for (const root of allRoots) walk(root);

  return { mainRoot, unusedRoots, ordered };
}

/* ----------------------------- 有效布局计算 ----------------------------- */

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface ResolvedNode {
  node: LaidNode;
  /** 工作流为容器边界（会随子节点拖动自动扩张），智能体/缺失节点为卡片矩形 */
  rect: Rect;
  /** 工作流标题内容区域，用于连线锚点与渲染；智能体为 null */
  headerRect: Rect | null;
}

interface GraphEdgeConnection {
  workflowName: string;
  workflowId: string;
  from: string | null;
  to: string;
  fromNodeId?: string;
  toNodeId?: string;
}

interface GraphEdge {
  id: string;
  d: string;
  arrow: boolean;
  /** 连线中点：用于摆放「断开」按钮 */
  mid?: { x: number; y: number };
  /** 可交互的工作流连线（入口连线 / 节点间连线） */
  connection?: GraphEdgeConnection;
  /** 节点间连线的来源节点 id（拖动已有连线时复用） */
  wireSourceId?: string;
}

interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

interface RunnerLayout {
  rect: Rect;
  name: string;
}

interface ResolvedLayout {
  map: Map<string, ResolvedNode>;
  ordered: ResolvedNode[];
  edges: GraphEdge[];
  bounds: Bounds;
  runner: RunnerLayout | null;
  isEmpty: boolean;
  /** 显式连线配置中未接入流程的节点 id（用于画布高亮） */
  disconnectedNodeIds: Set<string>;
  /** 各工作流内部入口端口的世界坐标（workflow nodeId → point） */
  entryPoints: Map<string, { x: number; y: number }>;
  /** 各工作流连线分析结果（workflow nodeId → analysis） */
  connectionAnalyses: Map<string, WorkflowConnectionAnalysis>;
}

function anchorRect(resolved: ResolvedNode): Rect {
  return resolved.node.kind === "workflow" && resolved.headerRect ? resolved.headerRect : resolved.rect;
}

/**
 * 连线端口矩形：
 * - 智能体 / 缺失节点：整张卡片（左右边中点接入）
 * - 工作流：横向范围取整个容器边界（连线从容器外沿进出，不横穿容器内部），纵向取标题中线对齐
 */
function edgeAnchor(resolved: ResolvedNode): Rect {
  if (resolved.node.kind === "workflow" && resolved.headerRect) {
    return {
      x: resolved.rect.x,
      y: resolved.headerRect.y,
      w: resolved.rect.w,
      h: resolved.headerRect.h,
    };
  }
  return resolved.rect;
}

/** 工作流内部入口端口：位于标题下方左侧通道，既方便辨认流程起点，也能从它拖出连线 */
function workflowEntryPoint(resolved: ResolvedNode): { x: number; y: number } {
  const header = resolved.headerRect;
  if (resolved.node.kind === "workflow" && header) {
    return {
      x: resolved.rect.x + WF_PAD_X,
      y: header.y + header.h + 12,
    };
  }
  return { x: resolved.rect.x + WF_PAD_X, y: resolved.rect.y + 74 };
}

/** 入口连线到子节点顶部的路径：链式工作流从入口向下/横向拐入子节点顶部 */
function entryToChildPath(
  entry: { x: number; y: number },
  child: ResolvedNode,
): { d: string; end: { x: number; y: number } } {
  const endX = child.rect.x + Math.min(18, child.rect.w / 2);
  const endY = child.rect.y - 4;
  if (Math.abs(endX - entry.x) < 0.5) {
    return { d: `M ${entry.x} ${entry.y} L ${endX} ${endY}`, end: { x: endX, y: endY } };
  }
  const railY = Math.min(endY - 4, entry.y + 6);
  return {
    d: `M ${entry.x} ${entry.y} L ${entry.x} ${railY} L ${endX} ${railY} L ${endX} ${endY}`,
    end: { x: endX, y: endY },
  };
}

/** 并行分支连线：入口端口向下形成主干，再水平拐入分支子节点左侧 */
function parallelBranchPath(
  entry: { x: number; y: number },
  child: ResolvedNode,
): { d: string; mid: { x: number; y: number }; end: { x: number; y: number } } {
  const anchor = edgeAnchor(child);
  const centerY = anchor.y + anchor.h / 2;
  const endX = anchor.x - 4;
  return {
    d: `M ${entry.x} ${entry.y} L ${entry.x} ${centerY} L ${endX} ${centerY}`,
    mid: { x: Math.max(entry.x + 22, (entry.x + endX) / 2), y: centerY },
    end: { x: endX, y: centerY },
  };
}

function resolveLayout(auto: AutoLayout, offsets: GraphOffsets): ResolvedLayout {
  const map = new Map<string, ResolvedNode>();

  const resolveNode = (node: LaidNode, inheritedDx: number, inheritedDy: number): ResolvedNode => {
    const own = offsets[node.id] ?? ZERO_OFFSET;
    const totalDx = inheritedDx + (Number.isFinite(own.dx) ? own.dx : 0);
    const totalDy = inheritedDy + (Number.isFinite(own.dy) ? own.dy : 0);
    const childResolved =
      node.kind === "workflow" && node.collapsed
        ? []
        : node.children.map((child) => resolveNode(child, totalDx, totalDy));

    let resolved: ResolvedNode;
    if (node.kind === "workflow") {
      const originX = node.baseX + totalDx;
      const originY = node.baseY + totalDy;
      const headerRect: Rect = {
        x: originX + WF_PAD_X,
        y: originY + WF_PAD_TOP,
        w: Math.min(360, Math.max(200, node.w - WF_PAD_X * 2)),
        h: WF_HEADER_H,
      };
      let left = originX;
      let top = originY;
      let right = originX + node.w;
      let bottom = originY + node.h;
      const footerH = workflowFooterHeight(node);
      for (const child of childResolved) {
        left = Math.min(left, child.rect.x - WF_PAD_X);
        top = Math.min(top, child.rect.y - WF_PAD_TOP);
        right = Math.max(right, child.rect.x + child.rect.w + WF_PAD_X);
        bottom = Math.max(bottom, child.rect.y + child.rect.h + WF_PAD_BOTTOM + footerH);
      }
      resolved = {
        node,
        rect: { x: left, y: top, w: right - left, h: bottom - top },
        headerRect,
      };
    } else {
      resolved = {
        node,
        rect: { x: node.baseX + totalDx, y: node.baseY + totalDy, w: node.w, h: node.h },
        headerRect: null,
      };
    }
    map.set(node.id, resolved);
    return resolved;
  };

  const mainResolved = auto.mainRoot ? resolveNode(auto.mainRoot, 0, 0) : null;
  for (const root of auto.unusedRoots) resolveNode(root, 0, 0);

  const ordered = auto.ordered
    .map((node) => map.get(node.id))
    .filter((item): item is ResolvedNode => Boolean(item));

  const edges: GraphEdge[] = [];
  const disconnectedNodeIds = new Set<string>();
  const entryPoints = new Map<string, { x: number; y: number }>();
  const connectionAnalyses = new Map<string, WorkflowConnectionAnalysis>();

  if (mainResolved) {
    const anchor = anchorRect(mainResolved);
    const entryLength = auto.mainRoot?.name.length ?? 0;
    const pillW = Math.min(360, Math.max(160, 128 + entryLength * 7));
    const pillRect: Rect = {
      x: anchor.x,
      y: anchor.y - RUNNER_OFFSET_Y,
      w: pillW,
      h: RUNNER_PILL_H,
    };
    edges.push({
      id: "runner-entry",
      d: `M ${pillRect.x + 26} ${pillRect.y + RUNNER_PILL_H} L ${pillRect.x + 26} ${anchor.y - 4}`,
      arrow: true,
    });
  }

  for (const resolved of ordered) {
    if (resolved.node.kind !== "workflow") continue;
    const workflow = resolved.node.workflow ?? {};
    const workflowName = resolved.node.name;
    const workflowId = resolved.node.id;
    const analysis = analyzeWorkflowConnections(workflow);
    connectionAnalyses.set(workflowId, analysis);
    // 折叠状态只保留标题卡：隐藏内部子节点、入口端口与内部连线
    if (resolved.node.collapsed) continue;
    const children = resolved.node.children
      .map((child) => map.get(child.id))
      .filter((item): item is ResolvedNode => Boolean(item));
    const entryPoint = workflowEntryPoint(resolved);
    entryPoints.set(workflowId, entryPoint);

    if (children.length === 0) continue;
    if (analysis.explicit) {
      for (const child of children) {
        if (analysis.explicit && !analysis.connectedNames.has(child.node.name.trim())) {
          disconnectedNodeIds.add(child.node.id);
        }
      }
    }

    const childByName = new Map<string, ResolvedNode>();
    for (const child of children) {
      const childName = child.node.name.trim();
      if (childName && !childByName.has(childName)) childByName.set(childName, child);
    }
    const type = workflowTypeKey(workflow.type);
    // 以显式连线（旧配置为按 subAgents 顺序推导的隐式完整连线）生成 SVG 边
    const connections = analysis.edges.length > 0
      ? analysis.edges
      : effectiveWorkflowConnections(workflow);

    for (const connection of connections) {
      const toName = (connection.to ?? "").trim();
      const target = childByName.get(toName);
      if (!target) continue;
      const fromName = (connection.from ?? "").trim();
      if (!fromName) {
        if (type === "parallel") {
          const path = parallelBranchPath(entryPoint, target);
          edges.push({
            id: `${workflowId}-entry-${target.node.id}`,
            d: path.d,
            arrow: true,
            mid: path.mid,
            connection: {
              workflowName,
              workflowId,
              from: null,
              to: target.node.name,
              toNodeId: target.node.id,
            },
          });
        } else {
          const path = entryToChildPath(entryPoint, target);
          const mid = Math.abs(path.end.x - entryPoint.x) < 0.5
            ? { x: entryPoint.x, y: (entryPoint.y + path.end.y) / 2 }
            : { x: (entryPoint.x + path.end.x) / 2, y: entryPoint.y + 6 };
          edges.push({
            id: `${workflowId}-entry-${target.node.id}`,
            d: path.d,
            arrow: true,
            mid,
            connection: {
              workflowName,
              workflowId,
              from: null,
              to: target.node.name,
              toNodeId: target.node.id,
            },
          });
        }
        continue;
      }

      const source = childByName.get(fromName);
      if (!source) continue;
      const from = edgeAnchor(source);
      const to = edgeAnchor(target);
      const startX = from.x + from.w + 2;
      const startY = from.y + from.h / 2;
      const endX = to.x - 4;
      const endY = to.y + to.h / 2;
      edges.push({
        id: `${workflowId}-flow-${source.node.id}-${target.node.id}`,
        d: `M ${startX} ${startY} L ${endX} ${endY}`,
        arrow: true,
        mid: { x: (startX + endX) / 2, y: (startY + endY) / 2 },
        wireSourceId: source.node.id,
        connection: {
          workflowName,
          workflowId,
          from: source.node.name,
          to: target.node.name,
          fromNodeId: source.node.id,
          toNodeId: target.node.id,
        },
      });
    }
  }

  let minX = 0;
  let minY = 0;
  let maxX = 0;
  let maxY = 0;
  let hasBounds = false;
  const includeRect = (rect: Rect): void => {
    if (!hasBounds) {
      minX = rect.x;
      minY = rect.y;
      maxX = rect.x + rect.w;
      maxY = rect.y + rect.h;
      hasBounds = true;
      return;
    }
    minX = Math.min(minX, rect.x);
    minY = Math.min(minY, rect.y);
    maxX = Math.max(maxX, rect.x + rect.w);
    maxY = Math.max(maxY, rect.y + rect.h);
  };
  for (const resolved of ordered) includeRect(resolved.rect);
  let runner: RunnerLayout | null = null;
  if (mainResolved && auto.mainRoot) {
    const anchor = anchorRect(mainResolved);
    const entryLength = auto.mainRoot.name.length;
    const pillW = Math.min(360, Math.max(160, 128 + entryLength * 7));
    runner = {
      rect: { x: anchor.x, y: anchor.y - RUNNER_OFFSET_Y, w: pillW, h: RUNNER_PILL_H },
      name: auto.mainRoot.name,
    };
    includeRect(runner.rect);
  }

  const bounds: Bounds = hasBounds
    ? {
        minX: minX - BOUNDS_PAD,
        minY: minY - BOUNDS_PAD,
        maxX: maxX + BOUNDS_PAD,
        maxY: maxY + BOUNDS_PAD,
        width: maxX - minX + BOUNDS_PAD * 2,
        height: maxY - minY + BOUNDS_PAD * 2,
      }
    : { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 };

  return {
    map,
    ordered,
    edges,
    bounds,
    runner,
    isEmpty: auto.ordered.length === 0,
    disconnectedNodeIds,
    entryPoints,
    connectionAnalyses,
  };
}

/* ----------------------------- 交互状态类型 ----------------------------- */

interface PanDragState {
  pointerId: number;
  startX: number;
  startY: number;
  panX: number;
  panY: number;
  moved: boolean;
}

interface NodeDragState {
  pointerId: number;
  nodeId: string;
  kind: LaidNode["kind"];
  name: string;
  startX: number;
  startY: number;
  baseDx: number;
  baseDy: number;
  moved: boolean;
}

interface WireTarget {
  type: "agent" | "workflow";
  nodeId: string;
  nodeName: string;
  workflowName: string;
  workflowId: string;
}

interface WireDragState {
  pointerId: number;
  /** node：从节点右侧「+」/已有节点连线拖出；entry：从工作流入口端口/入口连线拖出 */
  sourceType: "node" | "entry";
  sourceId: string;
  sourceKind: "agent" | "workflow" | "entry";
  sourceName: string;
  sourceWorkflowId: string;
  sourceWorkflowName: string;
  /** 从已有连线拖动时记录边 id：未移动就松手则选中该连线，便于按 Delete 断开 */
  edgeId?: string;
  startClientX: number;
  startClientY: number;
  moved: boolean;
  startX: number;
  startY: number;
  cursorX: number;
  cursorY: number;
  target: WireTarget | null;
}

interface WireStartEvent {
  button: number;
  pointerId: number;
  clientX: number;
  clientY: number;
  preventDefault: () => void;
  stopPropagation: () => void;
}

function isRootEntryNode(node: LaidNode): boolean {
  return node.parentId === null && node.id.startsWith("root:");
}

/** 节点右侧连线端口的世界坐标（智能体为卡片右边中点，工作流为标题行右边中点） */
function outputHandlePoint(resolved: ResolvedNode): { x: number; y: number } {
  const anchor = edgeAnchor(resolved);
  return { x: anchor.x + anchor.w, y: anchor.y + anchor.h / 2 };
}

/** 连线落点的世界坐标：插到智能体左侧 / 放入工作流标题左侧 */
function wireEndPoint(resolved: ResolvedNode): { x: number; y: number } {
  const anchor = edgeAnchor(resolved);
  return { x: anchor.x - 4, y: anchor.y + anchor.h / 2 };
}

/** 入口连线拖到目标节点时的落点：链式进顶部，并行进标题/卡片左侧 */
function wireEntryDropPoint(
  target: ResolvedNode,
  sourceType: "node" | "entry",
  parallel: boolean,
): { x: number; y: number } {
  if (sourceType === "entry" && !parallel) {
    return {
      x: target.rect.x + Math.min(18, target.rect.w / 2),
      y: target.rect.y - 4,
    };
  }
  return wireEndPoint(target);
}

function buildWirePath(start: { x: number; y: number }, end: { x: number; y: number }): string {
  const dx = end.x - start.x;
  const bend = Math.max(42, Math.min(170, Math.abs(dx) * 0.5));
  const backBend = Math.min(60, bend);
  const c1x = start.x + (dx >= 0 ? bend : backBend);
  const c2x = end.x - (dx >= 0 ? bend : backBend);
  return `M ${start.x} ${start.y} C ${c1x} ${start.y}, ${c2x} ${end.y}, ${end.x} ${end.y}`;
}

function edgeConnectionLabel(connection: GraphEdgeConnection): string {
  const from = connection.from ? `「${connection.from}」` : "工作流入口";
  return `${from} → 「${connection.to}」`;
}

/* ----------------------------- 组件实现 ----------------------------- */

export const AgentTopologyGraph = forwardRef<AgentTopologyGraphHandle, Props>(
  function AgentTopologyGraph(
    {
      agents,
      workflows,
      entryName,
      selected,
      onSelect,
      zoom,
      onZoomChange,
      offsets,
      onOffsetsChange,
      readOnly = false,
      onAttachNodeToWorkflow,
      onConnectNodes,
      onDisconnectConnection,
      collapsedWorkflowIds,
      onToggleWorkflowCollapsed,
      fullscreen = false,
    },
    ref,
  ) {
    const viewportRef = useRef<HTMLDivElement | null>(null);
    const [localCollapsedIds, setLocalCollapsedIds] = useState<Set<string>>(() => new Set());
    const [pan, setPan] = useState({ x: 0, y: 0 });
    const [panning, setPanning] = useState(false);
    const [draggingId, setDraggingId] = useState<string | null>(null);
    const [dropTargetId, setDropTargetId] = useState<string | null>(null);
    const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
    const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
    const [wireDrag, setWireDrag] = useState<WireDragState | null>(null);
    const [wireNotice, setWireNotice] = useState<string | null>(null);
    /** 仅工具栏缩放 / 外部缩放启用 transform 过渡；滚轮平移、指针缩放、适应画布与拖拽时保持跟手 */
    const [viewportSmooth, setViewportSmooth] = useState(false);

    /* 拓扑悬浮提示：替代浏览器原生 title 系统框，使用与全站一致的毛玻璃信息卡 */
    const [graphTip, setGraphTip] = useState<GraphTipState | null>(null);
    const tipTimerRef = useRef<number | null>(null);
    const tipCursorRef = useRef({ x: 0, y: 0 });
    const closeGraphTip = useCallback(() => {
      if (tipTimerRef.current !== null) {
        window.clearTimeout(tipTimerRef.current);
        tipTimerRef.current = null;
      }
      setGraphTip((previous) => (previous ? null : previous));
    }, []);
    const bindGraphTip = useCallback(
      (key: string, content: GraphTipContent) => ({
        onMouseEnter(event: ReactMouseEvent<HTMLElement>) {
          tipCursorRef.current = { x: event.clientX, y: event.clientY };
          if (tipTimerRef.current !== null) window.clearTimeout(tipTimerRef.current);
          setGraphTip(null);
          tipTimerRef.current = window.setTimeout(
            () => {
              tipTimerRef.current = null;
              const { x, y } = tipCursorRef.current;
              setGraphTip({ key, x, y, content });
            },
            content.compact ? 280 : 380,
          );
        },
        onMouseMove(event: ReactMouseEvent<HTMLElement>) {
          tipCursorRef.current = { x: event.clientX, y: event.clientY };
        },
        onMouseLeave: closeGraphTip,
      }),
      [closeGraphTip],
    );
    // 任何画布操作（按下拖拽、滚轮缩放、滚动、Esc）都同时取消待显示的计时器和当前提示
    useEffect(() => {
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") closeGraphTip();
      };
      const onWheel = () => closeGraphTip();
      const onPointerDown = () => closeGraphTip();
      window.addEventListener("scroll", closeGraphTip, true);
      window.addEventListener("resize", closeGraphTip);
      window.addEventListener("wheel", onWheel, { capture: true, passive: true });
      window.addEventListener("pointerdown", onPointerDown, true);
      window.addEventListener("keydown", onKeyDown);
      return () => {
        window.removeEventListener("scroll", closeGraphTip, true);
        window.removeEventListener("resize", closeGraphTip);
        window.removeEventListener("wheel", onWheel, true);
        window.removeEventListener("pointerdown", onPointerDown, true);
        window.removeEventListener("keydown", onKeyDown);
      };
    }, [closeGraphTip]);
    useEffect(
      () => () => {
        if (tipTimerRef.current !== null) window.clearTimeout(tipTimerRef.current);
      },
      [],
    );

    const effectiveCollapsedIds = collapsedWorkflowIds ?? localCollapsedIds;
    const autoLayout = useMemo(
      () => buildAutoLayout(agents, workflows, entryName, effectiveCollapsedIds),
      [agents, workflows, entryName, effectiveCollapsedIds],
    );
    const workflowDefinitions = useMemo(() => {
      const map = new Map<string, AgentWorkflowConfig>();
      for (const workflow of workflows) {
        const name = (workflow.name ?? "").trim();
        if (name && !map.has(name)) map.set(name, workflow);
      }
      return map;
    }, [workflows]);
    const resolved = useMemo(() => resolveLayout(autoLayout, offsets), [autoLayout, offsets]);

    /** 折叠 / 展开工作流：仅切换画布展示；折叠时若选中了被隐藏的子节点则取消选中 */
    const handleToggleWorkflowCollapsed = useCallback(
      (workflowId: string, nextCollapsed: boolean) => {
        closeGraphTip();
        const targetNode = autoLayout.ordered.find((item) => item.id === workflowId) ?? null;
        if (selected && nextCollapsed && targetNode) {
          const stack = [...targetNode.children];
          while (stack.length > 0) {
            const item = stack.pop();
            if (!item) continue;
            if (item.kind === selected.kind && item.name === selected.name) {
              onSelect(null);
              break;
            }
            stack.push(...item.children);
          }
        }
        setSelectedEdgeId(null);
        setHoveredEdgeId(null);
        if (onToggleWorkflowCollapsed) {
          onToggleWorkflowCollapsed(workflowId, nextCollapsed);
          return;
        }
        setLocalCollapsedIds((previous) => {
          const next = new Set(previous);
          if (nextCollapsed) next.add(workflowId);
          else next.delete(workflowId);
          return next;
        });
      },
      [autoLayout.ordered, closeGraphTip, onSelect, onToggleWorkflowCollapsed, selected],
    );

    const smoothMotion = !prefersReducedMotion();
    const arrowIdSeed = useId();
    const arrowId = `topology-arrow-${arrowIdSeed.replace(/[^a-zA-Z0-9_-]/g, "")}`;
    const wireArrowId = `${arrowId}-wire`;

    /* ----------------------------- refs 同步 ----------------------------- */
    const offsetsRef = useRef(offsets);
    offsetsRef.current = offsets;
    const resolvedRef = useRef(resolved);
    resolvedRef.current = resolved;
    const workflowDefinitionsRef = useRef(workflowDefinitions);
    workflowDefinitionsRef.current = workflowDefinitions;
    const boundsRef = useRef(resolved.bounds);
    boundsRef.current = resolved.bounds;
    const emptyRef = useRef(resolved.isEmpty);
    emptyRef.current = resolved.isEmpty;
    const panRef = useRef(pan);
    const zoomRef = useRef(zoom);
    const propZoomRef = useRef(zoom);
    /** 由画布内部发起的缩放目标队列：父组件回传这些值时不再做「中心缩放」二次修正，保留指针/适应画布算出的 pan */
    const internalZoomTargetsRef = useRef<number[]>([]);
    const didInitialFitRef = useRef(false);
    const pendingFitRef = useRef(false);
    const panDragRef = useRef<PanDragState | null>(null);
    const nodeDragRef = useRef<NodeDragState | null>(null);
    const wireDragRef = useRef<WireDragState | null>(null);
    const wireNoticeTimerRef = useRef<number | null>(null);
    const edgeHoverTimerRef = useRef<number | null>(null);
    wireDragRef.current = wireDrag;

    useLayoutEffect(() => {
      panRef.current = pan;
    }, [pan]);

    useEffect(() => {
      return () => {
        if (wireNoticeTimerRef.current !== null) {
          window.clearTimeout(wireNoticeTimerRef.current);
        }
        if (edgeHoverTimerRef.current !== null) {
          window.clearTimeout(edgeHoverTimerRef.current);
        }
      };
    }, []);

    // 连线被断开 / 重连后清理已不存在的选中态
    useEffect(() => {
      if (!selectedEdgeId) return;
      if (!resolved.edges.some((edge) => edge.id === selectedEdgeId)) {
        setSelectedEdgeId(null);
      }
    }, [resolved.edges, selectedEdgeId]);

    // 从检查器 / 键盘选中节点时，取消画布上的连线选中态
    useEffect(() => {
      if (selected) setSelectedEdgeId(null);
    }, [selected]);

    /* ----------------------------- 视图操作 ----------------------------- */
    const applyInternalZoom = useCallback(
      (nextZoom: number) => {
        const clamped = clampTopologyZoom(nextZoom);
        if (Math.abs(clamped - zoomRef.current) < 0.0005) return;
        zoomRef.current = clamped;
        const targets = internalZoomTargetsRef.current;
        if (targets.length === 0 || Math.abs(targets[targets.length - 1] - clamped) >= 0.0005) {
          targets.push(clamped);
        }
        onZoomChange(clamped);
      },
      [onZoomChange],
    );

    const fitView = useCallback(() => {
      const el = viewportRef.current;
      if (!el || emptyRef.current) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 40 || rect.height < 40) return;
      const bounds = boundsRef.current;
      if (bounds.width <= 0 || bounds.height <= 0) return;
      const availableW = Math.max(120, rect.width - 56);
      const availableH = Math.max(120, rect.height - 56);
      const rawZoom = Math.min(availableW / bounds.width, availableH / bounds.height, 1.15);
      const quantized = Math.round(rawZoom * 20) / 20;
      const nextZoom = clampTopologyZoom(quantized);
      const nextPan = {
        x: (rect.width - bounds.width * nextZoom) / 2 - bounds.minX * nextZoom,
        y: (rect.height - bounds.height * nextZoom) / 2 - bounds.minY * nextZoom,
      };
      panRef.current = nextPan;
      setViewportSmooth(false);
      setPan(nextPan);
      applyInternalZoom(nextZoom);
    }, [applyInternalZoom]);

    const resetLayout = useCallback(() => {
      if (Object.keys(offsetsRef.current).length === 0) {
        fitView();
        return;
      }
      pendingFitRef.current = true;
      onOffsetsChange(() => ({}));
    }, [fitView, onOffsetsChange]);

    useImperativeHandle(
      ref,
      () => ({
        fitView,
        resetLayout,
      }),
      [fitView, resetLayout],
    );

    /* ----------------------------- 外部缩放同步 ----------------------------- */
    useLayoutEffect(() => {
      const prev = propZoomRef.current;
      if (Math.abs(prev - zoom) < 0.0005) return;
      propZoomRef.current = zoom;
      const targets = internalZoomTargetsRef.current;
      const matchedIndex = targets.findIndex((target) => Math.abs(target - zoom) < 0.0005);
      if (matchedIndex >= 0) {
        internalZoomTargetsRef.current = targets.slice(matchedIndex + 1);
        zoomRef.current = zoom;
        return;
      }
      internalZoomTargetsRef.current = [];
      zoomRef.current = zoom;

      // 工具栏按钮 / 外部缩放：以视口中心为基准缩放，保持中心内容稳定
      const el = viewportRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const cx0 = rect.width / 2;
      const cy = rect.height / 2;
      setViewportSmooth(true);
      setPan((previous) => {
        const next = {
          x: cx0 - ((cx0 - previous.x) / prev) * zoom,
          y: cy - ((cy - previous.y) / prev) * zoom,
        };
        panRef.current = next;
        return next;
      });
    }, [zoom]);

    /* ----------------------------- 首次自动适应画布 ----------------------------- */
    useLayoutEffect(() => {
      if (resolved.isEmpty || didInitialFitRef.current) return;
      didInitialFitRef.current = true;
      fitView();
    }, [resolved.isEmpty, fitView]);

    /* ----------------------------- 重置布局后自动适应 ----------------------------- */
    useLayoutEffect(() => {
      if (!pendingFitRef.current) return;
      pendingFitRef.current = false;
      fitView();
    }, [resolved, fitView]);

    // 说明：容器尺寸变化（例如展开/收起右侧属性检查器）时不自动重算缩放，
    // 避免用户点击节点编辑时画布突然缩小；需要完整查看时由用户点击「适应画布」或重置节点布局。

    /* ----------------------------- 滚轮：平移 / Ctrl 缩放 ----------------------------- */
    useEffect(() => {
      const el = viewportRef.current;
      if (!el) return;
      const handleWheel = (event: WheelEvent) => {
        if (emptyRef.current || wireDragRef.current) return;
        event.preventDefault();
        if (event.ctrlKey || event.metaKey) {
          const rect = el.getBoundingClientRect();
          const px = event.clientX - rect.left;
          const py = event.clientY - rect.top;
          const current = zoomRef.current;
          const direction = event.deltaY < 0 ? 1 : -1;
          const nextZoom = clampTopologyZoom(current + direction * 0.1);
          if (Math.abs(nextZoom - current) < 0.0005) return;
          const worldX = (px - panRef.current.x) / current;
          const worldY = (py - panRef.current.y) / current;
          const nextPan = {
            x: px - worldX * nextZoom,
            y: py - worldY * nextZoom,
          };
          panRef.current = nextPan;
          setViewportSmooth(false);
          setPan(nextPan);
          applyInternalZoom(nextZoom);
          return;
        }
        const nextPan = {
          x: panRef.current.x - event.deltaX,
          y: panRef.current.y - event.deltaY,
        };
        panRef.current = nextPan;
        setViewportSmooth(false);
        setPan(nextPan);
      };
      el.addEventListener("wheel", handleWheel, { passive: false });
      return () => el.removeEventListener("wheel", handleWheel);
    }, [applyInternalZoom]);

    /* ----------------------------- 空白区域拖拽平移 / 点击取消选中 ----------------------------- */
    const handleViewportPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
      if (emptyRef.current || event.button !== 0 || wireDragRef.current) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-graph-node], [data-graph-port], [data-graph-edge], [data-graph-edge-action]")) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      panDragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        panX: panRef.current.x,
        panY: panRef.current.y,
        moved: false,
      };
      setPanning(true);
    };

    const handleViewportPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = panDragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (!drag.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD) {
        drag.moved = true;
      }
      if (drag.moved) {
        const nextPan = { x: drag.panX + dx, y: drag.panY + dy };
        panRef.current = nextPan;
        setPan(nextPan);
      }
    };

    const finishViewportDrag = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
      const drag = panDragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      panDragRef.current = null;
      setPanning(false);
      if (!cancelled && !drag.moved) {
        onSelect(null);
        setSelectedEdgeId(null);
      }
    };

    /* ----------------------------- 拖入工作流命中检测 ----------------------------- */
    const findDropTarget = useCallback(
      (clientX: number, clientY: number, draggedNodeId: string): ResolvedNode | null => {
        if (readOnly) return null;
        const viewport = viewportRef.current;
        if (!viewport) return null;
        const current = resolvedRef.current;
        const dragged = current.map.get(draggedNodeId);
        if (!dragged || (dragged.node.kind !== "agent" && dragged.node.kind !== "workflow")) return null;
        // Runner 入口根节点（入口智能体 / 入口工作流）不参与归属，避免画布中出现入口 + 子节点重复卡片
        if (dragged.node.parentId === null && dragged.node.id === `root:${dragged.node.name}`) {
          return null;
        }
        const rect = viewport.getBoundingClientRect();
        const scale = zoomRef.current || 1;
        const worldX = (clientX - rect.left - panRef.current.x) / scale;
        const worldY = (clientY - rect.top - panRef.current.y) / scale;

        // 当前父工作流及更外层祖先会随子节点拖动自动扩张并始终包住卡片，不能作为拖入目标
        const ancestorIds = new Set<string>();
        let parentId = dragged.node.parentId;
        while (parentId) {
          ancestorIds.add(parentId);
          parentId = current.map.get(parentId)?.node.parentId ?? null;
        }

        // 拖动工作流时，不能把它归入它自己或它内部的后代工作流，否则会形成循环引用
        const blockedWorkflowNames = new Set<string>();
        if (dragged.node.kind === "workflow") {
          const definitions = workflowDefinitionsRef.current;
          const visit = (rawName: string): void => {
            const name = rawName.trim();
            if (!name || blockedWorkflowNames.has(name)) return;
            blockedWorkflowNames.add(name);
            const workflow = definitions.get(name);
            if (!workflow) return;
            for (const sub of workflow.subAgents ?? []) {
              const subName = (sub ?? "").trim();
              if (definitions.has(subName)) visit(subName);
            }
          };
          visit(dragged.node.name);
        }

        let best: ResolvedNode | null = null;
        let bestArea = Number.POSITIVE_INFINITY;
        for (const item of current.ordered) {
          if (item.node.kind !== "workflow" || ancestorIds.has(item.node.id)) continue;
          if (blockedWorkflowNames.has(item.node.name)) continue;
          const r = item.rect;
          if (worldX < r.x || worldX > r.x + r.w || worldY < r.y || worldY > r.y + r.h) continue;
          const area = r.w * r.h;
          if (area < bestArea) {
            best = item;
            bestArea = area;
          }
        }
        return best;
      },
      [readOnly],
    );

    /* ----------------------------- 连线拖拽：同一工作流内手动连接 / 断线 ----------------------------- */
    const clientToWorld = useCallback((clientX: number, clientY: number) => {
      const viewport = viewportRef.current;
      const rect = viewport?.getBoundingClientRect();
      const scale = zoomRef.current || 1;
      if (!rect) return { x: 0, y: 0 };
      return {
        x: (clientX - rect.left - panRef.current.x) / scale,
        y: (clientY - rect.top - panRef.current.y) / scale,
      };
    }, []);

    const showWireNotice = useCallback((text: string) => {
      setWireNotice(text);
      if (wireNoticeTimerRef.current !== null) {
        window.clearTimeout(wireNoticeTimerRef.current);
      }
      wireNoticeTimerRef.current = window.setTimeout(() => {
        setWireNotice(null);
        wireNoticeTimerRef.current = null;
      }, 2200);
    }, []);

    const hoverEdge = useCallback((edgeId: string) => {
      if (edgeHoverTimerRef.current !== null) {
        window.clearTimeout(edgeHoverTimerRef.current);
        edgeHoverTimerRef.current = null;
      }
      setHoveredEdgeId(edgeId);
    }, []);

    const scheduleUnhoverEdge = useCallback((edgeId: string) => {
      if (edgeHoverTimerRef.current !== null) {
        window.clearTimeout(edgeHoverTimerRef.current);
      }
      edgeHoverTimerRef.current = window.setTimeout(() => {
        edgeHoverTimerRef.current = null;
        setHoveredEdgeId((previous) => (previous === edgeId ? null : previous));
      }, 320);
    }, []);

    const disconnectEdge = useCallback(
      (edge: GraphEdge | null) => {
        if (!edge?.connection) return;
        if (readOnly || !onDisconnectConnection) {
          showWireNotice("当前配置不可修改连线");
          return;
        }
        const notice = onDisconnectConnection(
          edge.connection.workflowName,
          edge.connection.from,
          edge.connection.to,
        );
        showWireNotice(notice || `已断开 ${edgeConnectionLabel(edge.connection)}`);
        setSelectedEdgeId(null);
        setHoveredEdgeId(null);
        // 清理节点选中态，避免随后按 Delete 误删刚断线的工作流子节点
        onSelect(null);
      },
      [onDisconnectConnection, onSelect, readOnly, showWireNotice],
    );

    // 选中连线后按 Delete 断开；Esc 取消选中
    useEffect(() => {
      if (!selectedEdgeId) return;
      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          setSelectedEdgeId(null);
          return;
        }
        if (event.key !== "Delete") return;
        if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
        const target = event.target;
        if (target instanceof Element) {
          const tag = target.tagName;
          if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
          if (target instanceof HTMLElement && target.isContentEditable) return;
          if (target.closest('[contenteditable="true"]')) return;
        }
        const edge = resolvedRef.current.edges.find((item) => item.id === selectedEdgeId) ?? null;
        if (!edge?.connection) return;
        event.preventDefault();
        disconnectEdge(edge);
      };
      window.addEventListener("keydown", handleKeyDown);
      return () => window.removeEventListener("keydown", handleKeyDown);
    }, [disconnectEdge, selectedEdgeId]);

    const applyWireConnection = useCallback(
      (current: WireDragState, target: WireTarget) => {
        if (readOnly || !onConnectNodes) {
          showWireNotice("当前无法连线");
          return;
        }
        if (
          target.workflowId !== current.sourceWorkflowId ||
          target.workflowName !== current.sourceWorkflowName
        ) {
          showWireNotice("只能连接同一工作流内的节点；拖卡片可调整节点归属");
          return;
        }
        const workflow = workflowDefinitionsRef.current.get(current.sourceWorkflowName);
        if (
          current.sourceType === "node" &&
          workflow &&
          workflowTypeKey(workflow.type) === "parallel"
        ) {
          showWireNotice("并行工作流的各分支请从工作流「入口」拖线连接，分支之间不互相连线");
          return;
        }
        if (current.sourceType === "node" && current.sourceName === target.nodeName) return;
        const notice = onConnectNodes(
          current.sourceWorkflowName,
          current.sourceType === "entry" ? null : current.sourceName,
          target.nodeName,
        );
        if (notice) showWireNotice(notice);
      },
      [onConnectNodes, readOnly, showWireNotice],
    );

    /** 连线落点检测：只允许落在来源节点的同一工作流内的直接子节点上 */
    const findWireTarget = useCallback(
      (clientX: number, clientY: number, drag: WireDragState): WireTarget | null => {
        if (readOnly) return null;
        const current = resolvedRef.current;
        const parentWorkflow = current.map.get(drag.sourceWorkflowId);
        if (!parentWorkflow || parentWorkflow.node.kind !== "workflow") return null;
        const world = clientToWorld(clientX, clientY);
        let best: { node: ResolvedNode; area: number } | null = null;
        for (const childId of parentWorkflow.node.children.map((child) => child.id)) {
          const item = current.map.get(childId);
          if (!item) continue;
          if (item.node.kind !== "agent" && item.node.kind !== "workflow") continue;
          if (drag.sourceType === "node" && item.node.id === drag.sourceId) continue;
          const r = item.rect;
          if (world.x < r.x || world.x > r.x + r.w || world.y < r.y || world.y > r.y + r.h) continue;
          const area = r.w * r.h;
          if (!best || area < best.area) best = { node: item, area };
        }
        if (!best) return null;
        const hit = best.node;
        if (hit.node.kind !== "agent" && hit.node.kind !== "workflow") return null;
        return {
          type: hit.node.kind,
          nodeId: hit.node.id,
          nodeName: hit.node.name,
          workflowName: drag.sourceWorkflowName,
          workflowId: drag.sourceWorkflowId,
        };
      },
      [clientToWorld, readOnly],
    );

    const startWireDrag = useCallback(
      (event: WireStartEvent, source: ResolvedNode, edgeId?: string) => {
        if (readOnly || event.button !== 0) return;
        const node = source.node;
        if (node.kind !== "agent" && node.kind !== "workflow") return;
        if (isRootEntryNode(node)) return;
        const parent = node.parentId ? resolvedRef.current.map.get(node.parentId) : null;
        if (!parent || parent.node.kind !== "workflow") return;
        if (workflowTypeKey(parent.node.workflow?.type) === "parallel") {
          showWireNotice("并行工作流的各分支请从工作流「入口」拖线连接，分支之间不互相连线");
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        const startPoint = outputHandlePoint(source);
        const cursor = clientToWorld(event.clientX, event.clientY);
        const next: WireDragState = {
          pointerId: event.pointerId,
          sourceType: "node",
          sourceId: node.id,
          sourceKind: node.kind,
          sourceName: node.name,
          sourceWorkflowId: parent.node.id,
          sourceWorkflowName: parent.node.name,
          edgeId,
          startClientX: event.clientX,
          startClientY: event.clientY,
          moved: false,
          startX: startPoint.x,
          startY: startPoint.y,
          cursorX: cursor.x,
          cursorY: cursor.y,
          target: null,
        };
        wireDragRef.current = next;
        setWireDrag(next);
        setHoveredEdgeId(null);
        setDropTargetId(null);
      },
      [clientToWorld, readOnly, showWireNotice],
    );

    const startEntryWireDrag = useCallback(
      (event: WireStartEvent, workflowResolved: ResolvedNode, edgeId?: string) => {
        if (readOnly || event.button !== 0) return;
        const node = workflowResolved.node;
        if (node.kind !== "workflow" || node.children.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        const entryPoint =
          resolvedRef.current.entryPoints.get(node.id) ?? workflowEntryPoint(workflowResolved);
        const cursor = clientToWorld(event.clientX, event.clientY);
        const next: WireDragState = {
          pointerId: event.pointerId,
          sourceType: "entry",
          sourceId: node.id,
          sourceKind: "entry",
          sourceName: node.name,
          sourceWorkflowId: node.id,
          sourceWorkflowName: node.name,
          edgeId,
          startClientX: event.clientX,
          startClientY: event.clientY,
          moved: false,
          startX: entryPoint.x,
          startY: entryPoint.y,
          cursorX: cursor.x,
          cursorY: cursor.y,
          target: null,
        };
        wireDragRef.current = next;
        setWireDrag(next);
        setHoveredEdgeId(null);
        setDropTargetId(null);
      },
      [clientToWorld, readOnly],
    );

    const wirePointerId = wireDrag?.pointerId ?? null;
    useEffect(() => {
      if (wirePointerId === null) return;
      const pointerId = wirePointerId;
      const handleMove = (event: PointerEvent) => {
        if (event.pointerId !== pointerId) return;
        const current = wireDragRef.current;
        if (!current) return;
        if (
          !current.moved &&
          Math.hypot(event.clientX - current.startClientX, event.clientY - current.startClientY) <=
            DRAG_THRESHOLD
        ) {
          return;
        }
        const world = clientToWorld(event.clientX, event.clientY);
        const next: WireDragState = {
          ...current,
          moved: true,
          cursorX: world.x,
          cursorY: world.y,
          target: findWireTarget(event.clientX, event.clientY, current),
        };
        wireDragRef.current = next;
        setWireDrag(next);
      };
      const finish = (event: PointerEvent, cancelled: boolean) => {
        if (event.pointerId !== pointerId) return;
        const current = wireDragRef.current;
        if (!current) return;
        wireDragRef.current = null;
        setWireDrag(null);
        if (cancelled) return;
        if (current.moved) {
          if (current.target) applyWireConnection(current, current.target);
          return;
        }
        // 未发生位移 = 点击已有连线：选中它（显示断开按钮并支持 Delete 删除）
        if (current.edgeId) {
          setSelectedEdgeId(current.edgeId);
          onSelect(null);
        }
      };
      const handleUp = (event: PointerEvent) => finish(event, false);
      const handleCancel = (event: PointerEvent) => finish(event, true);
      const cancelWire = () => {
        wireDragRef.current = null;
        setWireDrag(null);
      };
      const handleKeyDown = (event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        cancelWire();
      };
      window.addEventListener("pointermove", handleMove);
      window.addEventListener("pointerup", handleUp);
      window.addEventListener("pointercancel", handleCancel);
      window.addEventListener("keydown", handleKeyDown);
      window.addEventListener("blur", cancelWire);
      return () => {
        window.removeEventListener("pointermove", handleMove);
        window.removeEventListener("pointerup", handleUp);
        window.removeEventListener("pointercancel", handleCancel);
        window.removeEventListener("keydown", handleKeyDown);
        window.removeEventListener("blur", cancelWire);
      };
    }, [applyWireConnection, clientToWorld, findWireTarget, onSelect, wirePointerId]);

    /* ----------------------------- 节点拖拽 / 选中 ----------------------------- */
    const handleNodePointerDown = (event: ReactPointerEvent<HTMLElement>, target: ResolvedNode) => {
      if (event.button !== 0) return;
      event.stopPropagation();
      setSelectedEdgeId(null);
      event.currentTarget.setPointerCapture(event.pointerId);
      const own = offsetsRef.current[target.node.id] ?? ZERO_OFFSET;
      nodeDragRef.current = {
        pointerId: event.pointerId,
        nodeId: target.node.id,
        kind: target.node.kind,
        name: target.node.name,
        startX: event.clientX,
        startY: event.clientY,
        baseDx: own.dx,
        baseDy: own.dy,
        moved: false,
      };
      setDropTargetId(null);
    };

    const handleNodePointerMove = (event: ReactPointerEvent<HTMLElement>, target: ResolvedNode) => {
      const drag = nodeDragRef.current;
      if (!drag || drag.pointerId !== event.pointerId || drag.nodeId !== target.node.id) return;
      const dxPx = event.clientX - drag.startX;
      const dyPx = event.clientY - drag.startY;
      if (!drag.moved && Math.hypot(dxPx, dyPx) > DRAG_THRESHOLD) {
        drag.moved = true;
        setDraggingId(target.node.id);
      }
      if (!drag.moved) return;
      const scale = zoomRef.current || 1;
      const nextOffset: GraphOffset = {
        dx: Math.round(drag.baseDx + dxPx / scale),
        dy: Math.round(drag.baseDy + dyPx / scale),
      };
      onOffsetsChange((previous) => ({
        ...previous,
        [target.node.id]: nextOffset,
      }));
      if (drag.kind === "agent" || drag.kind === "workflow") {
        const hit = findDropTarget(event.clientX, event.clientY, target.node.id);
        setDropTargetId(hit?.node.id ?? null);
      }
    };

    const finishNodeDrag = (event: ReactPointerEvent<HTMLElement>, target: ResolvedNode, cancelled: boolean) => {
      const drag = nodeDragRef.current;
      if (!drag || drag.pointerId !== event.pointerId || drag.nodeId !== target.node.id) return;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      nodeDragRef.current = null;
      setDropTargetId(null);
      if (drag.moved) {
        setDraggingId(null);
        if (
          !cancelled &&
          (drag.kind === "agent" || drag.kind === "workflow") &&
          onAttachNodeToWorkflow
        ) {
          const hit = findDropTarget(event.clientX, event.clientY, drag.nodeId);
          if (hit && hit.node.kind === "workflow") {
            const attachedName = drag.name;
            const targetWorkflowName = hit.node.name;
            // 移出旧归属后会按新路径重新自动排布，清掉拖拽节点（及其内部子节点）残留的手动偏移
            const encodedName = encodeURIComponent(attachedName);
            onOffsetsChange((previous) => {
              let changed = false;
              const next: GraphOffsets = {};
              for (const [key, value] of Object.entries(previous)) {
                const matchesNodeOccurrence = key
                  .split("/")
                  .some((segment) => segment === `ref:${encodedName}` || segment.startsWith(`ref:${encodedName}#`));
                const isNodeOffset =
                  key === drag.nodeId ||
                  key === `unused-agent:${attachedName}` ||
                  key === `unused-wf:${attachedName}` ||
                  matchesNodeOccurrence;
                if (isNodeOffset) {
                  changed = true;
                  continue;
                }
                next[key] = value;
              }
              return changed ? next : previous;
            });
            onAttachNodeToWorkflow(drag.kind, attachedName, targetWorkflowName);
          }
        }
        return;
      }
      setDraggingId(null);
      if (cancelled || target.node.kind === "missing") return;
      setSelectedEdgeId(null);
      onSelect({ kind: target.node.kind, name: target.node.name });
    };

    const handleNodeKeyDown = (event: ReactKeyboardEvent<HTMLElement>, node: LaidNode) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      if (node.kind === "missing") return;
      setSelectedEdgeId(null);
      onSelect({ kind: node.kind, name: node.name });
    };

    /* ----------------------------- 渲染辅助 ----------------------------- */
    const workflowNodes = resolved.ordered.filter((item) => item.node.kind === "workflow");
    const leafNodes = resolved.ordered.filter((item) => item.node.kind !== "workflow");
    const bounds = resolved.bounds;
    const wireTarget = wireDrag?.target ?? null;
    const wireTargetResolved = wireTarget ? resolved.map.get(wireTarget.nodeId) ?? null : null;
    const wireParentWorkflow = wireDrag ? resolved.map.get(wireDrag.sourceWorkflowId) ?? null : null;
    const wireParallelParent = workflowTypeKey(wireParentWorkflow?.node.workflow?.type) === "parallel";
    const wireLivePath = wireDrag
      ? buildWirePath(
          { x: wireDrag.startX, y: wireDrag.startY },
          wireTargetResolved
            ? wireEntryDropPoint(wireTargetResolved, wireDrag.sourceType, wireParallelParent)
            : { x: wireDrag.cursorX, y: wireDrag.cursorY },
        )
      : null;
    // 只有位于串行 / 循环工作流里的直接子节点需要「+」输出端口；并行分支由工作流入口连出
    const connectableNodes = readOnly
      ? []
      : resolved.ordered.filter((item) => {
          if (item.node.kind !== "agent" && item.node.kind !== "workflow") return false;
          if (isRootEntryNode(item.node)) return false;
          const parent = item.node.parentId ? resolved.map.get(item.node.parentId) : null;
          if (!parent || parent.node.kind !== "workflow") return false;
          return workflowTypeKey(parent.node.workflow?.type) !== "parallel";
        });
    const entryPortNodes = readOnly
      ? []
      : workflowNodes.filter((item) => item.node.children.length > 0 && !item.node.collapsed);

    const isWorkflowSelected = (node: LaidNode): boolean =>
      selected?.kind === "workflow" && selected.name === node.name;
    const isAgentSelected = (node: LaidNode): boolean =>
      selected?.kind === "agent" && selected.name === node.name;

    return (
      <div
        ref={viewportRef}
        className={cx(
          "relative overflow-hidden",
          fullscreen
            ? "min-h-0 flex-1"
            : "min-h-[380px] max-h-[640px] 2xl:min-h-[380px] 2xl:max-h-none 2xl:flex-1",
          wireDrag
            ? "cursor-crosshair"
            : panning
              ? "cursor-grabbing"
              : resolved.isEmpty
                ? "cursor-default"
                : "cursor-grab",
        )}
        style={{
          touchAction: "none",
          backgroundImage:
            "radial-gradient(circle, color-mix(in srgb, var(--border-strong) 55%, transparent) 1px, transparent 1px)",
          backgroundSize: `${18 * zoom}px ${18 * zoom}px`,
          backgroundPosition: `${pan.x}px ${pan.y}px`,
        }}
        onPointerDown={handleViewportPointerDown}
        onPointerMove={handleViewportPointerMove}
        onPointerUp={(event) => finishViewportDrag(event, false)}
        onPointerCancel={(event) => finishViewportDrag(event, true)}
      >
        {resolved.isEmpty ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl border border-line bg-[var(--card-bg-soft)] text-faint">
              <Icon name="layers" size={18} />
            </span>
            <div className="max-w-[420px] space-y-1">
              <div className="text-[12.5px] font-medium text-muted">当前没有可展示的拓扑节点</div>
              <p className="text-[11px] leading-relaxed text-faint">
                设置「入口节点」或添加子智能体 / 工作流后，这里会自动生成可拖拽的拓扑画布。
              </p>
            </div>
          </div>
        ) : (
          <div
            className="absolute left-0 top-0"
            style={{
              transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
              transformOrigin: "0 0",
              transition:
                panning || draggingId || !smoothMotion || !viewportSmooth
                  ? "none"
                  : "transform 160ms cubic-bezier(0.22, 1, 0.36, 1)",
              willChange: "transform",
            }}
          >
            {/* 1. 工作流容器背景（位于连线下方；DOM 顺序保证嵌套子容器在父容器之上） */}
            {workflowNodes.map((resolvedNode) => {
              const node = resolvedNode.node;
              const type = workflowTypeKey(node.workflow?.type);
              const style = WORKFLOW_STYLE[type];
              const selectedNow = isWorkflowSelected(node);
              const isDragging = draggingId === node.id;
              const collapsed = node.collapsed;
              const flowDisconnected = resolved.disconnectedNodeIds.has(node.id);
              const isWireSelfTarget = wireTarget?.nodeId === node.id;
              const isWireParentTarget =
                Boolean(wireTarget) && wireTarget?.workflowId === node.id && wireTarget?.nodeId !== node.id;
              const isDropTarget = dropTargetId === node.id || isWireSelfTarget || isWireParentTarget;
              const workflowTip = buildWorkflowTipContent(node, readOnly);
              return (
                <div
                  key={`wf-bg-${node.id}`}
                  data-graph-node
                  data-collapsed-workflow={collapsed ? "true" : "false"}
                  data-unconnected-node={flowDisconnected ? "true" : undefined}
                  data-drop-target={isDropTarget ? "true" : undefined}
                  role="button"
                  tabIndex={0}
                  aria-label={`工作流 ${node.name}`}
                  {...bindGraphTip(`wf:${node.id}:${collapsed ? "collapsed" : "expanded"}`, workflowTip)}
                  onPointerDown={(event) => handleNodePointerDown(event, resolvedNode)}
                  onPointerMove={(event) => handleNodePointerMove(event, resolvedNode)}
                  onPointerUp={(event) => finishNodeDrag(event, resolvedNode, false)}
                  onPointerCancel={(event) => finishNodeDrag(event, resolvedNode, true)}
                  onKeyDown={(event) => handleNodeKeyDown(event, node)}
                  className={cx(
                    "absolute rounded-[16px] border-2 select-none",
                    type === "loop" || flowDisconnected ? "border-dashed" : "border-solid",
                    node.unused ? "opacity-80" : "",
                    wireDrag ? "cursor-crosshair" : isDragging ? "cursor-grabbing" : "cursor-grab",
                  )}
                  style={{
                    left: resolvedNode.rect.x,
                    top: resolvedNode.rect.y,
                    width: resolvedNode.rect.w,
                    height: resolvedNode.rect.h,
                    borderColor: isDropTarget
                      ? "var(--accent)"
                      : flowDisconnected
                        ? "#f59e0b"
                        : style.border,
                    backgroundColor: isDropTarget
                      ? "color-mix(in srgb, var(--accent) 10%, var(--card-bg-soft))"
                      : flowDisconnected
                        ? "color-mix(in srgb, #f59e0b 7%, var(--card-bg-soft))"
                        : style.background,
                    boxShadow: isDropTarget
                      ? "0 0 0 2px var(--accent), 0 0 0 7px color-mix(in srgb, var(--accent) 16%, transparent), 0 22px 46px -30px rgba(0, 0, 0, 0.5)"
                      : flowDisconnected
                        ? "0 0 0 2px color-mix(in srgb, #f59e0b 30%, transparent), 0 16px 36px -32px rgba(0, 0, 0, 0.38)"
                        : selectedNow
                          ? `0 0 0 2px ${style.border}, 0 18px 40px -30px rgba(0, 0, 0, 0.45)`
                          : "0 16px 36px -32px rgba(0, 0, 0, 0.38)",
                    zIndex: 0,
                  }}
                />
              );
            })}

            {/* 2. SVG 连线层（位于容器背景与节点内容之间）；顺序连线支持悬停高亮与拖动重连 */}
            <svg
              className="pointer-events-none absolute text-[color-mix(in_srgb,var(--text)_34%,transparent)]"
              style={{ left: bounds.minX, top: bounds.minY, zIndex: 5, overflow: "visible" }}
              width={Math.max(1, bounds.width)}
              height={Math.max(1, bounds.height)}
              viewBox={`${bounds.minX} ${bounds.minY} ${Math.max(1, bounds.width)} ${Math.max(1, bounds.height)}`}
              aria-hidden="true"
            >
              <defs>
                <marker
                  id={arrowId}
                  viewBox="0 0 10 10"
                  refX="8.5"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
                </marker>
                <marker
                  id={wireArrowId}
                  viewBox="0 0 10 10"
                  refX="8.5"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 0 L 10 5 L 0 10 z" style={{ fill: "var(--accent)" }} />
                </marker>
              </defs>
              {resolved.edges.map((edge) => {
                const connection = edge.connection;
                const sourceResolved = connection?.fromNodeId
                  ? resolved.map.get(connection.fromNodeId) ?? null
                  : connection
                    ? resolved.map.get(connection.workflowId) ?? null
                    : edge.wireSourceId
                      ? resolved.map.get(edge.wireSourceId) ?? null
                      : null;
                const interactive = !readOnly && Boolean(connection) && Boolean(sourceResolved);
                const isHot = hoveredEdgeId === edge.id;
                const isSelected = selectedEdgeId === edge.id;
                const highlighted = isHot || isSelected;
                return (
                  <g key={edge.id}>
                    <path
                      d={edge.d}
                      fill="none"
                      stroke={highlighted ? "var(--accent)" : "currentColor"}
                      strokeWidth={isSelected ? 2.4 : highlighted ? 2 : 1.4}
                      strokeLinecap="round"
                      markerEnd={edge.arrow ? `url(#${arrowId})` : undefined}
                      style={{ pointerEvents: "none" }}
                    />
                    {interactive && connection && sourceResolved ? (
                      <path
                        d={edge.d}
                        fill="none"
                        stroke="transparent"
                        strokeWidth={16}
                        strokeLinecap="round"
                        data-graph-edge={edge.id}
                        data-port-edge="true"
                        data-edge-from={connection.from ?? ""}
                        data-edge-to={connection.to}
                        data-edge-selected={isSelected ? "true" : undefined}
                        data-wire-source={connection.from ?? connection.workflowName}
                        style={{ pointerEvents: "stroke", cursor: "crosshair" }}
                        onPointerEnter={() => hoverEdge(edge.id)}
                        onPointerLeave={() => scheduleUnhoverEdge(edge.id)}
                        onPointerDown={(event) => {
                          if (wireDragRef.current) return;
                          if (connection.from === null) {
                            const workflowResolved = resolved.map.get(connection.workflowId) ?? null;
                            if (workflowResolved) startEntryWireDrag(event, workflowResolved, edge.id);
                          } else {
                            startWireDrag(event, sourceResolved, edge.id);
                          }
                        }}
                      >
                        <title>
                          按住拖动可把{connection.from ? `「${connection.from}」` : "工作流入口"}重新连接；点击选中后按 Delete 或点「断开」可移除
                        </title>
                      </path>
                    ) : null}
                  </g>
                );
              })}
              {wireDrag && wireLivePath ? (
                <>
                  <path
                    d={wireLivePath}
                    fill="none"
                    strokeWidth={8}
                    strokeLinecap="round"
                    style={{
                      stroke: "color-mix(in srgb, var(--accent) 22%, transparent)",
                      pointerEvents: "none",
                    }}
                  />
                  <path
                    d={wireLivePath}
                    fill="none"
                    strokeWidth={2.4}
                    strokeLinecap="round"
                    strokeDasharray={wireTargetResolved ? undefined : "7 5"}
                    markerEnd={wireTargetResolved ? `url(#${wireArrowId})` : undefined}
                    style={{ stroke: "var(--accent)", pointerEvents: "none" }}
                  />
                </>
              ) : null}
            </svg>

            {/* 3. 工作流标题、空状态占位与底部说明（pointer-events-none，事件穿透到容器背景） */}
            {workflowNodes.map((resolvedNode) => {
              const node = resolvedNode.node;
              const type = workflowTypeKey(node.workflow?.type);
              const style = WORKFLOW_STYLE[type];
              const header = resolvedNode.headerRect;
              if (!header) return null;
              const description = (node.workflow?.description ?? "").trim();
              const loopMaxIterations = node.workflow?.maxIterations ?? null;
              const flowDisconnected = resolved.disconnectedNodeIds.has(node.id);
              const flowAnalysis = resolved.connectionAnalyses.get(node.id);
              const invalidChildCount =
                flowAnalysis?.explicit && !flowAnalysis.valid ? flowAnalysis.invalidNames.length : 0;
              const collapsed = node.collapsed;
              const canCollapse = node.children.length > 0;
              const descendantCount = canCollapse ? countLaidDescendants(node) : 0;
              const dropBadgeText =
                dropTargetId === node.id ? "松开：归属到此工作流（不自动连线）" : null;
              const footerText = collapsed
                ? null
                : type === "loop"
                  ? `循环执行上方子流程${
                      typeof loopMaxIterations === "number" && loopMaxIterations > 0
                        ? `，最多 ${loopMaxIterations} 轮`
                        : ""
                    }`
                  : type === "parallel" && node.children.length > 1
                    ? `并行执行以上 ${node.children.length} 个分支，全部完成后再进入下一步`
                    : null;
              const isEmptyWorkflow = !collapsed && node.children.length === 0;
              return (
                <div key={`wf-chrome-${node.id}`}>
                  <div
                    className="pointer-events-none absolute select-none overflow-hidden"
                    style={{
                      left: header.x,
                      top: header.y,
                      width: header.w,
                      height: header.h,
                      zIndex: 10,
                    }}
                  >
                    <div className={cx("flex min-w-0 items-start gap-2", canCollapse && "pr-[58px]")}>
                      <span
                        className="mt-[1px] inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[9px] font-medium leading-none"
                        style={{ backgroundColor: style.badgeBg, color: style.badgeText }}
                      >
                        {style.label}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="min-w-0 truncate font-mono text-[12px] font-semibold leading-[1.2] text-ink">
                            {node.name}
                          </span>
                          {flowDisconnected ? (
                            <span className="shrink-0 rounded-full border border-[rgba(245,158,11,0.55)] bg-[rgba(245,158,11,0.16)] px-1.5 py-0.5 text-[8.5px] font-semibold leading-none text-[#fbbf24]">
                              未连线
                            </span>
                          ) : null}
                          {invalidChildCount > 0 ? (
                            <span className="shrink-0 rounded-full border border-[rgba(245,158,11,0.45)] bg-[rgba(245,158,11,0.12)] px-1.5 py-0.5 text-[8.5px] font-medium leading-none text-[#fbbf24]">
                              {invalidChildCount} 个待连接
                            </span>
                          ) : null}
                        </div>
                        {collapsed ? (
                          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[10px] leading-[1.35] text-faint">
                            <span className="shrink-0">已折叠</span>
                            <span className="shrink-0 opacity-60">·</span>
                            <span className="truncate">内部 {descendantCount} 个节点</span>
                          </div>
                        ) : description ? (
                          <div className="mt-0.5 line-clamp-2 text-[10px] leading-[1.35] text-faint">
                            {description}
                          </div>
                        ) : null}
                      </div>
                    </div>
                    {canCollapse ? (
                      <button
                        type="button"
                        data-graph-collapse-toggle={node.id}
                        data-collapsed={collapsed ? "true" : "false"}
                        aria-expanded={!collapsed}
                        aria-label={collapsed ? `展开工作流 ${node.name}` : `折叠工作流 ${node.name}`}
                        {...bindGraphTip(
                          `wf-toggle:${node.id}:${collapsed ? "collapsed" : "expanded"}`,
                          buildToggleTipContent(node),
                        )}
                        onPointerDown={(event) => event.stopPropagation()}
                        onPointerMove={(event) => event.stopPropagation()}
                        onPointerUp={(event) => event.stopPropagation()}
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                          handleToggleWorkflowCollapsed(node.id, !collapsed);
                        }}
                        className={cx(
                          "pointer-events-auto absolute right-0 top-0 inline-flex h-[24px] cursor-pointer items-center gap-0.5 rounded-md border px-2 text-[10px] font-medium leading-none transition-colors",
                          collapsed
                            ? "border-[color-mix(in_srgb,var(--accent)_48%,var(--border-strong))] bg-[var(--accent-soft)] text-[var(--accent)] hover:border-[var(--accent)]"
                            : "border-line bg-[var(--card-bg-soft)] text-muted hover:border-[var(--border-strong)] hover:text-ink",
                        )}
                      >
                        <Icon
                          name="chevron"
                          size={11}
                          className={cx("shrink-0 transition-transform", !collapsed && "rotate-90")}
                        />
                        <span>{collapsed ? "展开" : "折叠"}</span>
                      </button>
                    ) : null}
                  </div>
                  {isEmptyWorkflow ? (
                    <div
                      className={cx(
                        "pointer-events-none absolute flex items-center truncate rounded-[8px] border border-dashed px-3 text-[10px] italic select-none",
                        dropTargetId === node.id ? "text-[var(--accent)]" : "border-line text-faint",
                      )}
                      style={{
                        left: resolvedNode.rect.x + WF_PAD_X,
                        top: resolvedNode.rect.y + WF_BODY_START,
                        width: Math.max(160, resolvedNode.rect.w - WF_PAD_X * 2),
                        height: 28,
                        borderColor:
                          dropTargetId === node.id
                            ? "color-mix(in srgb, var(--accent) 55%, transparent)"
                            : undefined,
                        backgroundColor:
                          dropTargetId === node.id
                            ? "color-mix(in srgb, var(--accent) 8%, transparent)"
                            : undefined,
                        zIndex: 10,
                      }}
                    >
                      {dropTargetId === node.id
                        ? "松开鼠标，把这个节点放进这里（随后再连线）"
                        : "空工作流 · 把节点卡片拖到这里，再拖线连接"}
                    </div>
                  ) : null}
                  {footerText ? (
                    <div
                      className="pointer-events-none absolute truncate text-[9.5px] text-faint select-none"
                      style={{
                        left: resolvedNode.rect.x + WF_PAD_X,
                        top: resolvedNode.rect.y + resolvedNode.rect.h - WF_PAD_BOTTOM - 14,
                        maxWidth: Math.max(160, resolvedNode.rect.w - WF_PAD_X * 2),
                        zIndex: 10,
                      }}
                    >
                      {footerText}
                    </div>
                  ) : null}
                  {dropBadgeText ? (
                    <div
                      className="pointer-events-none absolute flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-semibold whitespace-nowrap select-none"
                      style={{
                        left: resolvedNode.rect.x + resolvedNode.rect.w - 12,
                        top: resolvedNode.rect.y - 30,
                        transform: "translateX(-100%)",
                        backgroundColor: "var(--accent)",
                        color: "var(--accent-contrast)",
                        boxShadow: "0 8px 20px -10px rgba(0, 0, 0, 0.55)",
                        zIndex: 20,
                      }}
                    >
                      <Icon name="plus" size={10} />
                      {dropBadgeText}
                    </div>
                  ) : null}
                </div>
              );
            })}

            {/* 3.1 并行分支标签 */}
            {workflowNodes.flatMap((resolvedNode) => {
              const type = workflowTypeKey(resolvedNode.node.workflow?.type);
              if (type !== "parallel" || resolvedNode.node.collapsed) return [];
              return resolvedNode.node.children.map((child, index) => {
                const childResolved = resolved.map.get(child.id);
                if (!childResolved) return null;
                const anchor = edgeAnchor(childResolved);
                return (
                  <div
                    key={`branch-label-${resolvedNode.node.id}-${child.id}`}
                    className="pointer-events-none absolute flex items-center whitespace-nowrap rounded-full border border-line bg-[var(--card-bg-soft)] px-1.5 py-0.5 font-mono text-[9px] leading-none text-faint select-none"
                    style={{
                      left: anchor.x - 66,
                      top: anchor.y + anchor.h / 2 - 9,
                      zIndex: 10,
                    }}
                  >
                    分支 {index + 1}
                  </div>
                );
              });
            })}

            {/* 4. Runner 入口胶囊 */}
            {resolved.runner ? (
              <div
                className="pointer-events-none absolute flex items-center gap-2 rounded-full border border-[color-mix(in_srgb,var(--accent)_42%,transparent)] bg-[var(--accent-soft)] px-3 text-[10.5px] font-semibold tracking-[0.06em] text-[var(--accent)] select-none"
                style={{
                  left: resolved.runner.rect.x,
                  top: resolved.runner.rect.y,
                  width: resolved.runner.rect.w,
                  height: resolved.runner.rect.h,
                  zIndex: 10,
                }}
              >
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]" />
                <span className="shrink-0">RUNNER · 入口</span>
                <span className="min-w-0 truncate font-mono text-[10px] font-medium tracking-normal text-ink">
                  {resolved.runner.name}
                </span>
              </div>
            ) : null}

            {/* 5. 子智能体卡片与缺失节点 */}
            {leafNodes.map((resolvedNode) => {
              const node = resolvedNode.node;
              const rect = resolvedNode.rect;
              if (node.kind === "missing") {
                return (
                  <div
                    key={`missing-${node.id}`}
                    className="pointer-events-none absolute z-10 flex flex-col justify-center gap-1.5 rounded-[11px] border border-dashed border-[color-mix(in_srgb,#ef4444_55%,var(--border-strong))] bg-[color-mix(in_srgb,#ef4444_6%,var(--card-bg-soft))] px-2.5 py-2 select-none"
                    style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[7px] bg-[color-mix(in_srgb,#ef4444_14%,transparent)] text-[#ef4444]">
                        <Icon name="alert" size={11} />
                      </span>
                      <span className="min-w-0 flex-1 truncate font-mono text-[11px] font-semibold text-ink">
                        {node.name || "未命名节点"}
                      </span>
                    </div>
                    <p className="text-[10px] leading-snug text-faint">
                      {node.missingMessage ?? "未找到对应节点"}
                    </p>
                  </div>
                );
              }
              const agent = node.agent;
              const selectedNow = isAgentSelected(node);
              const isDragging = draggingId === node.id;
              const isDisconnected = resolved.disconnectedNodeIds.has(node.id);
              const isWireAgentTarget = Boolean(wireTarget) && wireTarget?.nodeId === node.id;
              const description = (agent?.description ?? "").trim();
              const outputKey = (agent?.outputKey ?? "").trim();
              return (
                <div
                  key={`agent-${node.id}`}
                  data-graph-node
                  data-unconnected-node={isDisconnected ? "true" : undefined}
                  role="button"
                  tabIndex={0}
                  aria-label={`子智能体 ${node.name}`}
                  {...bindGraphTip(`agent:${node.id}`, buildAgentTipContent(node, readOnly))}
                  onPointerDown={(event) => handleNodePointerDown(event, resolvedNode)}
                  onPointerMove={(event) => handleNodePointerMove(event, resolvedNode)}
                  onPointerUp={(event) => finishNodeDrag(event, resolvedNode, false)}
                  onPointerCancel={(event) => finishNodeDrag(event, resolvedNode, true)}
                  onKeyDown={(event) => handleNodeKeyDown(event, node)}
                  className={cx(
                    "group absolute z-10 flex flex-col rounded-[11px] border px-2.5 py-2 select-none",
                    node.unused || isDisconnected ? "border-dashed" : "border-solid",
                    wireDrag ? "cursor-crosshair" : isDragging ? "cursor-grabbing" : "cursor-grab",
                  )}
                  style={{
                    left: rect.x,
                    top: rect.y,
                    width: rect.w,
                    height: rect.h,
                    backgroundColor: isWireAgentTarget
                      ? "color-mix(in srgb, var(--accent) 13%, var(--card-bg-soft))"
                      : isDisconnected
                        ? "color-mix(in srgb, #f59e0b 9%, var(--card-bg-soft))"
                        : selectedNow
                          ? "color-mix(in srgb, var(--accent) 8%, var(--card-bg-soft))"
                          : "var(--card-bg-soft)",
                    borderColor: isWireAgentTarget
                      ? "var(--accent)"
                      : isDisconnected
                        ? "#f59e0b"
                        : selectedNow
                          ? "color-mix(in srgb, var(--accent) 68%, var(--border-strong))"
                          : "var(--border)",
                    boxShadow: isWireAgentTarget
                      ? "0 0 0 2px var(--accent), 0 0 0 7px color-mix(in srgb, var(--accent) 16%, transparent), 0 16px 32px -22px rgba(0, 0, 0, 0.5)"
                      : isDisconnected
                        ? "0 0 0 2px color-mix(in srgb, #f59e0b 24%, transparent), 0 10px 24px -24px rgba(0, 0, 0, 0.45)"
                        : selectedNow
                          ? "0 0 0 2px color-mix(in srgb, var(--accent) 26%, transparent), 0 14px 30px -22px rgba(0, 0, 0, 0.45)"
                          : "0 10px 24px -24px rgba(0, 0, 0, 0.45)",
                  }}
                >
                  <div className="flex items-center gap-1.5">
                    <span className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[6px] bg-[var(--accent-soft)] text-[var(--accent)]">
                      <Icon name="sparkle" size={10} />
                    </span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px] font-semibold leading-none text-ink">
                      {node.name}
                    </span>
                    {isDisconnected ? (
                      <span className="shrink-0 rounded-full border border-[rgba(245,158,11,0.55)] bg-[rgba(245,158,11,0.16)] px-1.5 py-0.5 text-[8.5px] font-semibold leading-none text-[#fbbf24]">
                        未连线
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-1.5 line-clamp-2 min-h-[28px] text-[10px] leading-[1.4] text-faint">
                    {description || <span className="italic opacity-70">未填写描述</span>}
                  </div>
                  {outputKey ? (
                    <span className="mt-auto inline-flex w-fit max-w-full shrink-0 items-center truncate rounded-full border border-line bg-[var(--card-bg)] px-1.5 py-0.5 font-mono text-[9px] leading-none text-faint">
                      {outputKey}
                    </span>
                  ) : (
                    <span className="mt-auto text-[9px] leading-none text-faint/80">子智能体</span>
                  )}
                </div>
              );
            })}

            {/* 6. 连线端口：工作流入口端口 + 子节点右侧「+」端口 */}
            {connectableNodes.map((resolvedNode) => {
              const node = resolvedNode.node;
              const point = outputHandlePoint(resolvedNode);
              const isSource = wireDrag?.sourceType === "node" && wireDrag?.sourceId === node.id;
              return (
                <button
                  key={`port-${node.id}`}
                  type="button"
                  tabIndex={-1}
                  data-graph-port
                  data-port-node={node.name}
                  data-port-kind={node.kind}
                  aria-label={`从 ${node.name} 拖出连线`}
                  onPointerDown={(event) => startWireDrag(event, resolvedNode)}
                  className={cx(
                    "group absolute z-30 flex h-4 w-4 -translate-x-1/2 -translate-y-1/2 cursor-crosshair items-center justify-center rounded-full border-2 border-[var(--card-bg-soft)] text-[var(--accent-contrast)] shadow-[0_2px_10px_rgba(0,0,0,0.45)] transition-transform duration-150 hover:scale-125",
                    wireDrag ? "pointer-events-none" : "",
                  )}
                  style={{
                    left: point.x,
                    top: point.y,
                    backgroundColor: "var(--accent)",
                    outline: isSource
                      ? "2px solid color-mix(in srgb, var(--accent) 38%, transparent)"
                      : undefined,
                    outlineOffset: 2,
                  }}
                >
                  <Icon name="plus" size={9} />
                  {!wireDrag ? (
                    <span className={cx(PORT_HINT_CLASS, "left-[calc(100%+7px)]")}>拖出连线</span>
                  ) : null}
                </button>
              );
            })}
            {entryPortNodes.map((resolvedNode) => {
              const node = resolvedNode.node;
              const point = resolved.entryPoints.get(node.id) ?? workflowEntryPoint(resolvedNode);
              const isSource =
                wireDrag?.sourceType === "entry" && wireDrag?.sourceWorkflowId === node.id;
              const isParallel = workflowTypeKey(node.workflow?.type) === "parallel";
              return (
                <button
                  key={`port-entry-${node.id}`}
                  type="button"
                  tabIndex={-1}
                  data-graph-port
                  data-port-entry={node.name}
                  aria-label={`从工作流 ${node.name} 入口拖出连线`}
                  onPointerDown={(event) => startEntryWireDrag(event, resolvedNode)}
                  className={cx(
                    "group absolute z-30 flex w-max -translate-y-1/2 cursor-crosshair items-center transition-transform duration-150 hover:scale-[1.05]",
                    wireDrag ? "pointer-events-none" : "",
                  )}
                  style={{
                    left: point.x - 11,
                    top: point.y,
                    outline: isSource
                      ? "2px solid color-mix(in srgb, var(--accent) 42%, transparent)"
                      : undefined,
                    outlineOffset: 4,
                  }}
                >
                  <span className="relative z-10 flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full border border-[color-mix(in_srgb,var(--accent)_62%,var(--border-strong))] bg-[var(--card-bg-soft)] text-[var(--accent)] shadow-[0_0_0_3px_color-mix(in_srgb,var(--accent)_10%,transparent),0_4px_12px_-4px_rgba(0,0,0,0.55)] transition-colors group-hover:border-[color-mix(in_srgb,var(--accent)_90%,var(--text))] group-hover:bg-[color-mix(in_srgb,var(--accent)_14%,var(--card-bg-soft))]">
                    <Icon name="entry" size={12} />
                  </span>
                  <span className="-ml-2 inline-flex h-[20px] shrink-0 items-center whitespace-nowrap rounded-r-full border border-l-0 border-[color-mix(in_srgb,var(--accent)_30%,var(--border))] bg-[color-mix(in_srgb,var(--accent)_9%,var(--card-bg-soft))] pl-3.5 pr-2.5 text-[9px] font-semibold tracking-[0.04em] leading-none text-[color-mix(in_srgb,var(--accent)_74%,var(--text))] shadow-[0_4px_12px_-6px_rgba(0,0,0,0.5)] transition-colors group-hover:border-[color-mix(in_srgb,var(--accent)_52%,var(--border))] group-hover:bg-[color-mix(in_srgb,var(--accent)_16%,var(--card-bg-soft))]">
                    入口
                  </span>
                  {!wireDrag ? (
                    <span className={cx(PORT_HINT_CLASS, "left-[calc(100%+8px)]")}>
                      {isParallel ? "拖出连线到分支" : "拖出连线到子节点"}
                    </span>
                  ) : null}
                </button>
              );
            })}

            {/* 7. 连线目标提示：高亮松开后的落点 */}
            {wireTarget && wireTargetResolved ? (
              <>
                {wireTarget.type === "agent" ? (
                  <div
                    className="pointer-events-none absolute z-40 rounded-full"
                    style={{
                      left: wireTargetResolved.rect.x - 8,
                      top: wireTargetResolved.rect.y + wireTargetResolved.rect.h / 2 - 28,
                      width: 4,
                      height: 56,
                      backgroundColor: "var(--accent)",
                      boxShadow: "0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent)",
                    }}
                  />
                ) : null}
                <div
                  className="pointer-events-none absolute z-40 flex max-w-[360px] items-center gap-1.5 overflow-hidden rounded-full px-2.5 py-1 text-[10px] font-semibold whitespace-nowrap"
                  style={{
                    left: wireTargetResolved.rect.x,
                    top: wireTargetResolved.rect.y - 30,
                    backgroundColor: "var(--accent)",
                    color: "var(--accent-contrast)",
                    boxShadow: "0 8px 20px -10px rgba(0, 0, 0, 0.55)",
                  }}
                >
                  <Icon name="plus" size={10} className="shrink-0" />
                  <span className="truncate">
                    {wireDrag?.sourceType === "entry"
                      ? wireParallelParent
                        ? `松开：作为并行分支接入「${wireTarget.nodeName}」`
                        : `松开：从入口接入「${wireTarget.nodeName}」`
                      : `松开：连接到「${wireTarget.nodeName}」`}
                  </span>
                </div>
              </>
            ) : null}

            {/* 8. 已有连线的断开按钮：悬停或选中时出现在连线中点 */}
            {resolved.edges.map((edge) => {
              if (readOnly || !edge.connection || !edge.mid) return null;
              const isSelected = selectedEdgeId === edge.id;
              const isHot = hoveredEdgeId === edge.id;
              if (!isSelected && !isHot) return null;
              return (
                <button
                  key={`edge-action-${edge.id}`}
                  type="button"
                  tabIndex={-1}
                  data-graph-edge-action="disconnect"
                  data-edge-action-for={edge.id}
                  aria-label={`断开连线 ${edgeConnectionLabel(edge.connection)}`}
                  {...bindGraphTip(`edge-disconnect:${edge.id}`, DISCONNECT_EDGE_TIP)}
                  onPointerEnter={() => hoverEdge(edge.id)}
                  onPointerLeave={() => scheduleUnhoverEdge(edge.id)}
                  onPointerDown={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                  }}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    disconnectEdge(edge);
                  }}
                  className={cx(
                    "absolute z-40 flex cursor-pointer items-center gap-1 rounded-full border px-2 py-1 text-[9.5px] font-semibold leading-none shadow-[0_8px_18px_-8px_rgba(0,0,0,0.65)] transition-colors",
                    isSelected
                      ? "border-[#ef4444] bg-[#ef4444] text-white"
                      : "border-[rgba(239,68,68,0.55)] bg-[var(--card-bg-soft)] text-[#f87171] hover:border-[#ef4444] hover:bg-[color-mix(in_srgb,#ef4444_14%,var(--card-bg-soft))]",
                  )}
                  style={{
                    left: edge.mid.x,
                    top: edge.mid.y,
                    transform: "translate(-50%, calc(-100% - 8px))",
                  }}
                >
                  <span className="text-[11px] leading-none">×</span>
                  <span>断开</span>
                </button>
              );
            })}
          </div>
        )}
        {wireDrag ? (
          <div className="pointer-events-none absolute left-1/2 top-3 z-40 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-1.5 rounded-full border border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-[var(--card-bg-soft)] px-3 py-1.5 text-[10.5px] text-dim shadow-lg">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]" />
            {wireDrag.sourceType === "entry"
              ? wireParallelParent
                ? "从工作流入口拖到分支节点完成连接 · Esc 取消"
                : "从工作流入口拖到子节点完成连接 · Esc 取消"
              : "拖到同一工作流内的节点完成连接 · Esc 取消"}
          </div>
        ) : null}
        {wireNotice ? (
          <div className="pointer-events-none absolute bottom-3 left-1/2 z-40 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-1.5 rounded-full border border-[color-mix(in_srgb,var(--accent)_40%,var(--border))] bg-[var(--card-bg-soft)] px-3 py-1.5 text-[10.5px] font-medium text-ink shadow-lg">
            <Icon name="check" size={11} className="shrink-0 text-[var(--accent)]" />
            <span className="truncate">{wireNotice}</span>
          </div>
        ) : null}
        {graphTip ? <GraphHoverTip key={graphTip.key} tip={graphTip} /> : null}
      </div>
    );
  },
);