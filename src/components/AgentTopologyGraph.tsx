/**
 * 高级配置拓扑画布：按项目装配链路把 Runner、嵌套工作流和子智能体渲染成 draw.io 风格节点图。
 *
 * <p>工作流的 subAgents 可以引用子智能体，也可以引用在它之前定义的其它工作流，
 * 因此工作流节点会递归渲染子节点（串行横向连线、并行纵向分支、循环带轮次标记）。
 * 节点本身只负责展示和选中，具体属性在右侧检查器或表单视图中编辑。
 */
import type { AgentSubAgentConfig, AgentWorkflowConfig } from "../api";
import { Icon } from "./Icon";
import { cx } from "../lib/cx";

export interface GraphSelection {
  kind: "agent" | "workflow";
  name: string;
}

interface Props {
  agents: AgentSubAgentConfig[];
  workflows: AgentWorkflowConfig[];
  /** 最终解析出的运行入口名称（runner.agentName / 默认最后一条工作流 / 最后一个子智能体） */
  entryName: string;
  selected: GraphSelection | null;
  onSelect: (selection: GraphSelection | null) => void;
}

type WorkflowType = "sequential" | "parallel" | "loop";

const WORKFLOW_STYLE: Record<
  WorkflowType,
  { border: string; background: string; badgeBackground: string; badgeColor: string }
> = {
  sequential: {
    border: "color-mix(in srgb, var(--accent) 55%, transparent)",
    background: "color-mix(in srgb, var(--accent) 6%, var(--card-bg-soft))",
    badgeBackground: "var(--accent-soft)",
    badgeColor: "var(--accent)",
  },
  parallel: {
    border: "rgba(96, 165, 250, 0.55)",
    background: "rgba(96, 165, 250, 0.07)",
    badgeBackground: "rgba(96, 165, 250, 0.16)",
    badgeColor: "#93c5fd",
  },
  loop: {
    border: "rgba(245, 158, 11, 0.55)",
    background: "rgba(245, 158, 11, 0.07)",
    badgeBackground: "rgba(245, 158, 11, 0.16)",
    badgeColor: "#fbbf24",
  },
};

function workflowTypeKey(type?: string | null): WorkflowType {
  const normalized = (type ?? "").trim().toLowerCase();
  if (normalized === "parallel") return "parallel";
  if (normalized === "loop") return "loop";
  return "sequential";
}

function Connector() {
  return (
    <span className="flex shrink-0 items-center px-1.5 text-faint" aria-hidden="true">
      <span className="h-px w-4 bg-current opacity-45" />
      <Icon name="chevron" size={11} className="-ml-0.5 opacity-70" />
    </span>
  );
}

function AgentMiniNode({
  name,
  agent,
  selected,
  onSelect,
}: {
  name: string;
  agent: AgentSubAgentConfig;
  selected: boolean;
  onSelect: () => void;
}) {
  const description = (agent.description ?? "").trim();
  const outputKey = (agent.outputKey ?? "").trim();
  return (
    <div
      role="button"
      tabIndex={0}
      title={description || name}
      onClick={(event) => {
        event.stopPropagation();
        onSelect();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
          onSelect();
        }
      }}
      style={{
        boxShadow: selected ? "0 0 0 2px color-mix(in srgb, var(--accent) 45%, transparent)" : undefined,
      }}
      className={cx(
        "inline-flex w-[178px] shrink-0 cursor-pointer flex-col rounded-[11px] border bg-[var(--card-bg-soft)] p-2.5 text-left transition-all hover:-translate-y-0.5 hover:bg-[var(--card-bg)]",
        selected
          ? "border-[color-mix(in_srgb,var(--accent)_60%,transparent)]"
          : "border-line hover:border-[color-mix(in_srgb,var(--accent)_35%,transparent)]",
      )}
    >
      <div className="flex items-center gap-1.5">
        <span className="flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-[6px] bg-[var(--accent-soft)] text-[var(--accent)]">
          <Icon name="sparkle" size={10} />
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-[11px] font-semibold text-ink">{name}</span>
      </div>
      {description ? (
        <div className="mt-1 line-clamp-2 text-[10px] leading-relaxed text-faint">{description}</div>
      ) : (
        <div className="mt-1 text-[10px] italic text-faint">未填写描述</div>
      )}
      {outputKey && (
        <div className="mt-1.5 w-fit max-w-full truncate rounded-[5px] border border-[color-mix(in_srgb,var(--accent)_30%,transparent)] bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--accent)]">
          {"{"}
          {outputKey}
          {"}"}
        </div>
      )}
    </div>
  );
}

function MissingNode({ name, message }: { name: string; message: string }) {
  return (
    <div className="inline-flex w-[178px] shrink-0 flex-col rounded-[11px] border border-dashed border-[color-mix(in_srgb,var(--danger)_55%,transparent)] bg-[color-mix(in_srgb,var(--danger)_8%,transparent)] p-2.5">
      <div className="flex items-center gap-1.5 text-[10.5px] font-medium text-[var(--danger)]">
        <Icon name="alert" size={12} />
        {message}
      </div>
      <div className="mt-1 break-all font-mono text-[10.5px] text-dim">{name || "（空名称）"}</div>
    </div>
  );
}

function GraphNodeView({
  name,
  agentMap,
  workflowMap,
  ancestors,
  selected,
  onSelect,
}: {
  name: string;
  agentMap: Map<string, AgentSubAgentConfig>;
  workflowMap: Map<string, AgentWorkflowConfig>;
  ancestors: string[];
  selected: GraphSelection | null;
  onSelect: (selection: GraphSelection) => void;
}) {
  const trimmedName = name.trim();
  if (!trimmedName) {
    return <MissingNode name="" message="未填写节点名称" />;
  }
  if (ancestors.includes(trimmedName)) {
    return <MissingNode name={trimmedName} message="检测到循环引用" />;
  }

  const workflow = workflowMap.get(trimmedName);
  if (workflow) {
    const type = workflowTypeKey(workflow.type);
    const style = WORKFLOW_STYLE[type];
    const isSelected = selected?.kind === "workflow" && selected.name === trimmedName;
    const subAgents = workflow.subAgents ?? [];
    const description = (workflow.description ?? "").trim();
    const maxIterations = workflow.maxIterations ?? 3;
    const nextAncestors = [...ancestors, trimmedName];
    const typeLabel =
      type === "loop" ? `循环 loop ×${maxIterations}` : type === "parallel" ? "并行 parallel" : "串行 sequential";
    return (
      <div
        role="button"
        tabIndex={0}
        title={description || trimmedName}
        onClick={(event) => {
          event.stopPropagation();
          onSelect({ kind: "workflow", name: trimmedName });
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            onSelect({ kind: "workflow", name: trimmedName });
          }
        }}
        style={{
          borderColor: style.border,
          background: style.background,
          boxShadow: isSelected ? "0 0 0 2px color-mix(in srgb, var(--accent) 45%, transparent)" : undefined,
        }}
        className={cx(
          "inline-flex cursor-pointer flex-col rounded-[14px] border-2 p-3 text-left transition-all hover:-translate-y-0.5",
          type === "loop" ? "border-dashed" : "border-solid",
        )}
      >
        <div className="flex min-w-0 items-start gap-2">
          <span
            className="shrink-0 rounded-full px-2 py-0.5 text-[9.5px] font-semibold"
            style={{ background: style.badgeBackground, color: style.badgeColor }}
          >
            {typeLabel}
          </span>
          <div className="min-w-0">
            <div className="max-w-[330px] break-all font-mono text-[12px] font-semibold text-ink">
              {trimmedName}
            </div>
            {description && (
              <div className="mt-0.5 max-w-[360px] text-[10px] leading-relaxed text-faint">{description}</div>
            )}
          </div>
        </div>

        <div className="mt-3">
          {subAgents.length === 0 ? (
            <div className="rounded-[8px] border border-dashed border-line px-3 py-2 text-[10.5px] text-faint">
              未配置子智能体或子工作流
            </div>
          ) : type === "parallel" ? (
            <div className="flex flex-col gap-2 border-l-2 pl-3" style={{ borderColor: style.border }}>
              {subAgents.map((subAgentName, index) => (
                <div key={`${index}-${subAgentName}`} className="flex items-center gap-2">
                  <span
                    className="flex shrink-0 items-center gap-1 rounded-full border border-line bg-[var(--card-bg-soft)] px-1.5 py-0.5 font-mono text-[9px] text-faint"
                    title="并行分支同时执行"
                  >
                    <span className="h-1.5 w-1.5 rounded-full" style={{ background: style.border }} />
                    分支 {index + 1}
                  </span>
                  <GraphNodeView
                    name={subAgentName}
                    agentMap={agentMap}
                    workflowMap={workflowMap}
                    ancestors={nextAncestors}
                    selected={selected}
                    onSelect={onSelect}
                  />
                </div>
              ))}
            </div>
          ) : (
            <div className="flex items-center">
              {subAgents.map((subAgentName, index) => (
                <div key={`${index}-${subAgentName}`} className="flex items-center">
                  {index > 0 && <Connector />}
                  <GraphNodeView
                    name={subAgentName}
                    agentMap={agentMap}
                    workflowMap={workflowMap}
                    ancestors={nextAncestors}
                    selected={selected}
                    onSelect={onSelect}
                  />
                </div>
              ))}
            </div>
          )}
        </div>

        {type === "parallel" && subAgents.length > 1 && (
          <div className="mt-2 text-[9.5px] leading-relaxed text-faint">
            并行执行以上 {subAgents.length} 个分支，全部完成后再进入下一步
          </div>
        )}
        {type === "loop" && (
          <div
            className="mt-2 flex items-center gap-1 text-[9.5px] leading-relaxed"
            style={{ color: style.badgeColor }}
          >
            <Icon name="refresh" size={10} className="rotate-90" />
            循环执行上方子流程，最多 {maxIterations} 轮，直到子智能体结束循环
          </div>
        )}
      </div>
    );
  }

  const agent = agentMap.get(trimmedName);
  if (agent) {
    return (
      <AgentMiniNode
        name={trimmedName}
        agent={agent}
        selected={selected?.kind === "agent" && selected.name === trimmedName}
        onSelect={() => onSelect({ kind: "agent", name: trimmedName })}
      />
    );
  }

  return <MissingNode name={trimmedName} message="未找到对应智能体或工作流" />;
}

export function AgentTopologyGraph({ agents, workflows, entryName, selected, onSelect }: Props) {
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
  const trimmedEntry = entryName.trim();

  return (
    <div className="min-w-max p-5" onClick={() => onSelect(null)}>
      {!trimmedEntry ? (
        <div className="flex h-[240px] w-[420px] flex-col items-center justify-center gap-2 rounded-[14px] border border-dashed border-line text-center">
          <Icon name="share" size={22} className="text-faint" />
          <p className="text-[12px] font-medium text-dim">当前没有可展示的智能体或工作流</p>
          <p className="text-[10.5px] text-faint">请先添加子智能体，再配置工作流与 Runner 入口。</p>
        </div>
      ) : (
        <div className="inline-flex flex-col items-start">
          <div className="flex items-center gap-2 rounded-full border border-[color-mix(in_srgb,var(--accent)_40%,transparent)] bg-[var(--accent-soft)] px-3 py-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
            <span className="text-[10px] font-semibold tracking-wide text-[var(--accent)]">RUNNER 入口</span>
            <span className="max-w-[340px] truncate font-mono text-[10.5px] text-dim">{trimmedEntry}</span>
          </div>
          <div className="ml-5 h-5 w-px bg-line" />
          <div className="ml-1.5">
            <GraphNodeView
              name={trimmedEntry}
              agentMap={agentMap}
              workflowMap={workflowMap}
              ancestors={[]}
              selected={selected}
              onSelect={onSelect}
            />
          </div>
        </div>
      )}
    </div>
  );
}