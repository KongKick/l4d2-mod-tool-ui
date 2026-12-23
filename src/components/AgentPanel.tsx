/**
 * AI 助手对话页。
 *
 * <p>基础链路：加载智能体列表（GET /queryAiAgentConfigList）→ 首次发送时创建会话（POST /createSession）
 * → 发送消息（流式 POST /chatStream 或普通 POST /chat）。
 *
 * <p>后端现状与约定：
 * 1. ChatService 按 userId 复用会话（computeIfAbsent），同一 userId 重复 createSession 拿到的还是旧 sessionId，
 *    所以「新会话」= 换一个新的 userId + 清空本地消息。
 * 2. /chatStream 通过 SSE 帧推送 `data: {"type":"thinking|content|done|error",...}\n\n`，
 *    其中 thinking 是模型推理过程增量、content 是正式回答增量，前端分开累加并分别展示。
 */

import { memo, useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  chatAgent,
  chatAgentStream,
  createAgentSession,
  queryAiAgentConfigList,
  type AgentConfigItem,
} from "../api";
import { AgentConfigPanel } from "./AgentConfigPanel";
import { GlassButton } from "./GlassButton";
import { Icon } from "./Icon";
import { MarkdownContent } from "./MarkdownContent";
import { EmptyState, Panel, Segmented } from "./ui";
import { useHoverCard, type HoverCardContent } from "./HoverCard";
import { cx } from "../lib/cx";
import { prefersReducedMotion } from "../lib/motion";

interface Props {
  onNotify: (msg: string) => void;
  /** 是否为当前激活页面；首次激活时才去拉智能体列表 */
  active: boolean;
  /** 每轮对话结束后通知父组件重新同步配置（AI 可能通过 MCP 工具改了游戏目录等设置） */
  onConfigRefresh?: () => void;
  /** 从智能体配置页跳转到独立的「模型配置」管理页 */
  onOpenModelConfig?: () => void;
}

/** 对话模式：stream 走 /chatStream 流式读取，sync 走 /chat 一次性返回 */
type ChatMode = "stream" | "sync";

/**
 * 配置页生命周期：closed 未挂载；opening 正从右侧滑入；open 已停稳；
 * closing 正向右侧滑出（滑完才卸载）。
 */
type ConfigPhase = "closed" | "opening" | "open" | "closing";

interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
  /** 仅 assistant：模型思考过程（流式累加，独立于正式回答展示） */
  reasoning?: string;
  /** 仅 assistant：本轮是否仍在接收（显示「正在思考…」与光标） */
  streaming?: boolean;
  /** 仅 assistant：本轮失败原因 */
  error?: string;
  /** 仅 assistant：用户主动停止了生成 */
  aborted?: boolean;
}

/** 快速验证用的示例问题 */
const SUGGESTIONS = ["你好，先做个自我介绍", "1 + 1 等于几？"];

/** 生成新的 userId；后端按 userId 复用会话，换 userId 才能拿到新的 sessionId */
function newUserId(): string {
  return `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 智能体胶囊的悬浮卡片内容：名称 + ID + 描述，替代原生 title 的系统黄框 */
function agentCardContent(agent: AgentConfigItem): HoverCardContent {
  const desc = (agent.agentDesc ?? "").trim();
  return {
    icon: "sparkle",
    title: agent.agentName || agent.agentId,
    subtitle: agent.agentName ? agent.agentId : undefined,
    desc: desc || undefined,
  };
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

/** 思考过程折叠块：流式生成时自动展开并跟随滚动，完成后可手动收起 */
function ThinkingBlock({ text, active }: { text: string; active: boolean }) {
  const [open, setOpen] = useState(true);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (open && active && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [text, open, active]);

  return (
    <div className="mb-2 rounded-[10px] border border-line bg-[var(--inset)] px-2.5 py-2">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-1.5 text-left text-[11px] font-medium text-faint"
      >
        <span className={cx("text-[var(--accent)]", active && "animate-pulse")}>
          <Icon name="sparkle" size={11} />
        </span>
        <span>{active ? "正在思考…" : "思考过程"}</span>
        <span className="ml-auto text-[10.5px]">{open ? "收起" : "展开"}</span>
      </button>
      {open && (
        <div
          ref={bodyRef}
          className="mt-1.5 max-h-[200px] overflow-y-auto break-words whitespace-pre-wrap text-[11.5px] leading-relaxed text-faint"
        >
          {text}
        </div>
      )}
    </div>
  );
}

/** 单条消息气泡：用户靠右、助手靠左 */
const MessageBubble = memo(function MessageBubble({ msg }: { msg: ChatMessage }) {
  if (msg.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[78%] rounded-[14px] rounded-br-[4px] 2xl:max-w-[860px] border border-[color-mix(in_srgb,var(--accent)_26%,transparent)] bg-[var(--accent-soft)] px-3.5 py-2.5 text-[12.5px] leading-relaxed break-words whitespace-pre-wrap text-ink">
          {msg.content}
        </div>
      </div>
    );
  }
  const hasContent = Boolean(msg.content);
  return (
    <div className="flex items-start gap-2.5">
      <span className="tile mt-0.5 h-7 w-7 shrink-0 text-[var(--accent)]">
        <Icon name="sparkle" size={14} />
      </span>
      <div className="min-w-0 max-w-[82%] rounded-[14px] rounded-tl-[4px] 2xl:max-w-[1100px] border border-line bg-[var(--card-bg-soft)] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-ink">
        {msg.reasoning && <ThinkingBlock text={msg.reasoning} active={Boolean(msg.streaming) && !hasContent} />}
        {msg.error ? (
          <span className="break-words whitespace-pre-wrap text-[var(--danger)]">
            请求失败：{msg.error}
          </span>
        ) : hasContent ? (
          <MarkdownContent text={msg.content} streaming={Boolean(msg.streaming)} />
        ) : msg.streaming ? (
          !msg.reasoning && <span className="text-faint">正在思考…</span>
        ) : (
          <span className="text-faint">（空回复）</span>
        )}
        {msg.aborted && (
          <span className="mt-1 block text-[10.5px] text-faint">已停止生成</span>
        )}
      </div>
    </div>
  );
});

export function AgentPanel({ onNotify, active, onConfigRefresh, onOpenModelConfig }: Props) {
  const [agents, setAgents] = useState<AgentConfigItem[]>([]);
  const [agentsLoaded, setAgentsLoaded] = useState(false);
  const [agentsError, setAgentsError] = useState<string | null>(null);
  const [agentId, setAgentId] = useState("");
  // 后端以 userId 为会话复用键：「新会话」换个 userId 即可拿到新的 sessionId
  const [userId, setUserId] = useState(newUserId);
  const [sessionId, setSessionId] = useState("");
  const [mode, setMode] = useState<ChatMode>("stream");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadingAgents, setLoadingAgents] = useState(false);
  /**
   * 智能体配置页作为二级页面从右侧滑入 / 滑出（参照「设置 → 关于」）：
   * 对话页始终保留在底层 DOM，返回时聊天滚动位置与输入草稿原样都在。
   */
  const [configPhase, setConfigPhase] = useState<ConfigPhase>("closed");
  const [configSlide, setConfigSlide] = useState(false);
  const [configCoverInstant, setConfigCoverInstant] = useState(false);

  const busyRef = useRef(false);
  const loadingRef = useRef(false);
  const configRafRef = useRef<number | null>(null);
  const configTimerRef = useRef<number | null>(null);
  // 供 loadAgents 与当前值比较：配置版本变化（热更新/禁用）时自动作废旧会话
  const agentsRef = useRef<AgentConfigItem[]>([]);
  const agentIdRef = useRef("");
  // 每次发送自增；新会话/中止后旧请求的回调据此丢弃，避免串台
  const runSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const msgIdRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const selectedAgent = agents.find((item) => item.agentId === agentId) ?? null;
  /** 智能体胶囊的悬浮卡片：portal 到 body，不被顶栏或横向滚动容器裁切 */
  const agentCard = useHoverCard();

  useEffect(() => {
    agentIdRef.current = agentId;
  }, [agentId]);

  const loadAgents = useCallback(async () => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setLoadingAgents(true);
    setAgentsError(null);
    try {
      const list = await queryAiAgentConfigList();
      const currentId = agentIdRef.current;
      const prevSelected = agentsRef.current.find((item) => item.agentId === currentId);
      const nextSelected = list.find((item) => item.agentId === currentId);
      // 配置热更新或当前智能体被禁用/装配失败时，旧 Runner 与会话已失效：清空对话并换新 userId
      const currentChanged =
        Boolean(currentId) &&
        prevSelected !== undefined &&
        (!nextSelected ||
          (prevSelected.configRevision ?? null) !== (nextSelected.configRevision ?? null));
      if (currentChanged) {
        invalidateRun();
        setMessages([]);
        setSessionId("");
        setUserId(newUserId());
        setInput("");
        onNotify(
          nextSelected
            ? "智能体配置已更新，已自动开启新会话"
            : "当前智能体已停用或不可用，已切换可用智能体",
        );
      }
      agentsRef.current = list;
      setAgents(list);
      setAgentsLoaded(true);
      setAgentId((prev) => {
        if (prev && list.some((item) => item.agentId === prev)) return prev;
        const nextId = list[0]?.agentId ?? "";
        agentIdRef.current = nextId;
        return nextId;
      });
    } catch (e) {
      const text = errorText(e);
      setAgentsError(text);
      setAgentsLoaded(true);
      onNotify("获取智能体列表失败：" + text);
    } finally {
      loadingRef.current = false;
      setLoadingAgents(false);
    }
  }, [onNotify]);

  useEffect(() => {
    if (active && !agentsLoaded) void loadAgents();
  }, [active, agentsLoaded, loadAgents]);

  // 新消息或流式增量到达时自动滚到底部
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  // 输入框随内容自动长高（74~180px），超过上限后内部滚动；发送清空后缩回初始高度
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(180, Math.max(74, el.scrollHeight))}px`;
  }, [input]);

  /** 清理配置页过渡的 rAF 与定时器（重复打开 / 打断返回都先清一次） */
  function clearConfigTimers() {
    if (configRafRef.current !== null) {
      window.cancelAnimationFrame(configRafRef.current);
      configRafRef.current = null;
    }
    if (configTimerRef.current !== null) {
      window.clearTimeout(configTimerRef.current);
      configTimerRef.current = null;
    }
  }

  // 组件卸载时清掉过渡定时器，避免回调落到已卸载的组件
  useEffect(() => clearConfigTimers, []);

  /** 中止当前请求并让它的后续回调全部失效 */
  function invalidateRun() {
    runSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    busyRef.current = false;
    setBusy(false);
  }

  /** 切换智能体：清空当前对话，换新 userId，下一次发送时创建新会话 */
  function switchAgent(nextAgentId: string) {
    if (nextAgentId === agentId || busy) return;
    invalidateRun();
    agentIdRef.current = nextAgentId;
    setAgentId(nextAgentId);
    setMessages([]);
    setSessionId("");
    setUserId(newUserId());
    setInput("");
  }

  /** 新会话：清空消息并换新的 userId，下一条消息会拿到新的 sessionId */
  function startNewSession() {
    invalidateRun();
    setMessages([]);
    setSessionId("");
    setUserId(newUserId());
    setInput("");
    onNotify("已开启新会话（下一条消息将创建新的 sessionId）");
  }

  function stopGeneration() {
    abortRef.current?.abort();
  }

  async function send(textArg?: string) {
    const text = (textArg ?? input).trim();
    if (!text || busyRef.current || !agentId) return;

    const runSeq = ++runSeqRef.current;
    busyRef.current = true;
    setBusy(true);
    setInput("");

    const userMsg: ChatMessage = { id: ++msgIdRef.current, role: "user", content: text };
    const assistantId = ++msgIdRef.current;
    setMessages((prev) => [
      ...prev,
      userMsg,
      { id: assistantId, role: "assistant", content: "", streaming: true },
    ]);

    const patchAssistant = (patch: Partial<ChatMessage> | ((msg: ChatMessage) => ChatMessage)) => {
      if (runSeqRef.current !== runSeq) return;
      setMessages((prev) =>
        prev.map((msg) => {
          if (msg.id !== assistantId) return msg;
          return typeof patch === "function" ? patch(msg) : { ...msg, ...patch };
        }),
      );
    };

    try {
      // 首次发送：先建会话拿 sessionId（/chatStream 的 sessionId 为空时后端不会自动创建，会直接报错）
      let sid = sessionId;
      if (!sid) {
        sid = await createAgentSession(agentId, userId);
        if (runSeqRef.current !== runSeq) return;
        setSessionId(sid);
      }

      const payload = { agentId, userId, sessionId: sid, message: text };
      if (mode === "sync") {
        const content = await chatAgent(payload);
        patchAssistant({ content, streaming: false });
        if (!content) onNotify("智能体返回了空内容");
      } else {
        const controller = new AbortController();
        abortRef.current = controller;
        await chatAgentStream(
          payload,
          (event) => {
            if (event.type === "thinking" && event.delta) {
              patchAssistant((msg) => ({ ...msg, reasoning: (msg.reasoning ?? "") + event.delta }));
            } else if (event.type === "content" && event.delta) {
              patchAssistant((msg) => ({ ...msg, content: msg.content + event.delta }));
            }
          },
          controller.signal,
        );
        patchAssistant({ streaming: false });
      }
    } catch (e) {
      if (isAbortError(e)) {
        patchAssistant((msg) => ({
          ...msg,
          streaming: false,
          aborted: true,
          content: msg.content || "（已停止生成）",
        }));
      } else {
        const reason = errorText(e);
        patchAssistant({ streaming: false, error: reason });
        onNotify("对话失败：" + reason);
      }
    } finally {
      if (runSeqRef.current === runSeq) {
        abortRef.current = null;
        busyRef.current = false;
        setBusy(false);
        // AI 可能在本轮调用了 saveGameDir / updateConfig 等本地工具：回合结束后立即重拉配置，
        // 顶栏目录胶囊、历史下拉和 Mod 库才能跟上（中途停止也照样同步一次）
        onConfigRefresh?.();
      }
    }
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    // Shift+Enter 换行；输入法组字中的回车不触发发送
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  }

  /**
   * 打开配置：对话页在原位轻微后退，配置页作为二级页面从右侧整页滑入。
   * 进入 0.34s，先等配置层在屏幕外完成首次绘制再开始过渡，避免首帧闪现。
   */
  function openConfig() {
    clearConfigTimers();
    setConfigPhase("opening");
    setConfigSlide(false);
    setConfigCoverInstant(false);

    if (prefersReducedMotion()) {
      setConfigSlide(true);
      setConfigPhase("open");
      return;
    }

    configRafRef.current = window.requestAnimationFrame(() => {
      configRafRef.current = window.requestAnimationFrame(() => {
        setConfigSlide(true);
        configTimerRef.current = window.setTimeout(() => {
          setConfigPhase("open");
          configTimerRef.current = null;
        }, 360);
      });
    });
  }

  /**
   * 返回对话：配置页向右滑出（0.3s，比进入略快，和「设置 → 关于」的退回节奏一致），
   * 滑完后再卸载；对话页 DOM 始终原地保留，露出时滚动位置与输入草稿都还在。
   */
  function closeConfig() {
    clearConfigTimers();
    // 先让配置层底面立即恢复不透明，避免滑出时对话页从透明缝隙里提前透出来
    setConfigPhase("closing");
    setConfigCoverInstant(true);
    setConfigSlide(false);
    void loadAgents();

    if (prefersReducedMotion()) {
      setConfigPhase("closed");
      return;
    }

    configTimerRef.current = window.setTimeout(() => {
      setConfigPhase("closed");
      configTimerRef.current = null;
    }, 320);
  }

  const configMounted = configPhase !== "closed";

  return (
    <Panel className="h-full">
      {/* 对话 ↔ 配置的滑动舞台：两页都是真实 DOM，只移动上层配置页，底层对话页做轻微视差后退 */}
      <div
        className={cx(
          "agent-stage relative flex min-h-0 flex-1 flex-col",
          configPhase === "closing" && "is-closing",
        )}
      >
      <div
        className={cx(
          "agent-chat-layer flex min-h-0 flex-1 flex-col",
          configSlide && "is-pushed",
          configPhase === "open" && "is-cloaked",
        )}
        aria-hidden={configPhase === "open"}
      >
      {/* 顶栏：标题 + 智能体切换 + 会话标识 + 操作按钮合并为一行，省掉原来独立的整条状态栏 */}
      <header className="flex shrink-0 items-center gap-2.5 border-b border-line px-4 py-2.5">
        <h2 className="shrink-0 text-[14px] font-semibold text-ink">AI 助手</h2>

        {/* 智能体切换：胶囊按钮内联在标题右侧，刷新收成图标按钮 */}
        <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto">
          {agents.length > 0 ? (
            agents.map((agent) => {
              const selected = agent.agentId === agentId;
              return (
                <button
                  key={agent.agentId}
                  className={cx(
                    "inline-flex h-[28px] shrink-0 items-center gap-1 rounded-full border px-2.5 text-[11.5px] transition-colors",
                    selected
                      ? "border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-[var(--accent-soft)] text-ink"
                      : "border-line text-dim hover:bg-[var(--card-bg)] hover:text-ink",
                    busy && "cursor-not-allowed opacity-55",
                  )}
                  disabled={busy}
                  {...agentCard.bind(agentCardContent(agent))}
                  onClick={() => switchAgent(agent.agentId)}
                >
                  {selected && <Icon name="sparkle" size={11} className="shrink-0 text-[var(--accent)]" />}
                  {agent.agentName || agent.agentId}
                </button>
              );
            })
          ) : (
            <span className="shrink-0 text-[11.5px] text-faint">
              {loadingAgents ? "正在读取智能体列表…" : "未发现智能体"}
            </span>
          )}
          <GlassButton
            size="xs"
            variant="ghost"
            className="shrink-0"
            onClick={() => void loadAgents()}
            disabled={loadingAgents}
            title="重新读取智能体列表"
          >
            <Icon name="refresh" size={12} className={loadingAgents ? "animate-spin" : undefined} />
          </GlassButton>
        </div>

        {/* 会话标识：联调信息弱化到中间空白区，窄窗口自动隐藏，悬浮可看完整值 */}
        <div className="hidden min-w-0 flex-1 items-center gap-2.5 truncate font-mono text-[10px] text-faint lg:flex">
          <span className="truncate" title={`userId: ${userId}`}>userId: {userId}</span>
          <span className="truncate" title={`sessionId: ${sessionId || "（未创建）"}`}>
            sessionId: {sessionId || "（未创建）"}
          </span>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <Segmented<ChatMode>
            variant="soft"
            value={mode}
            onChange={setMode}
            options={[
              { value: "stream", label: "流式" },
              { value: "sync", label: "普通" },
            ]}
          />
          <GlassButton
            size="sm"
            variant="glass"
            onClick={startNewSession}
            disabled={!agentId}
            title="清空消息并换用新的 userId，下一条消息会创建新的会话"
          >
            <Icon name="plus" size={13} />
            新会话
          </GlassButton>
          <GlassButton
            size="sm"
            variant="ghost"
            onClick={openConfig}
            disabled={busy}
            title="编辑智能体配置（模型、提示词、MCP 工具等）"
          >
            <Icon name="settings" size={13} />
            配置
          </GlassButton>
        </div>
      </header>

      {/* 消息区 */}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {/* 普通窗口 920px 居中；宽屏（2xl 及以上，最大化）铺满详情区，与配置页一致；气泡自身单独限宽保证行宽可读 */}
        <div className="mx-auto flex h-full w-full max-w-[920px] flex-col 2xl:max-w-none">
        {messages.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            {agentsError ? (
              <EmptyState
                icon="alert"
                title="获取智能体列表失败"
                desc={
                  <>
                    {agentsError}
                    <br />
                    请确认后端已启动，并已开启 ai.agent.config.enabled=true 后重试。
                  </>
                }
                action={
                  <GlassButton size="sm" variant="glass" onClick={() => void loadAgents()}>
                    <Icon name="refresh" size={13} />
                    重试
                  </GlassButton>
                }
              />
            ) : !agentsLoaded ? (
              <p className="text-[12px] text-faint">正在读取智能体列表…</p>
            ) : !agentId ? (
              <EmptyState
                icon="sparkle"
                title="还没有可用的智能体"
                desc="还没有已启用并装配成功的智能体。点击顶部「配置」检查配置并启用，或修复装配失败原因后重新应用。"
                action={
                  <GlassButton size="sm" variant="glass" onClick={() => void loadAgents()}>
                    <Icon name="refresh" size={13} />
                    刷新
                  </GlassButton>
                }
              />
            ) : (
              <EmptyState
                icon="sparkle"
                title="开始和智能体对话"
                desc={selectedAgent?.agentDesc || "输入消息后会自动创建会话；切换「流式 / 普通」可分别测试两个后端接口。"}
                action={
                  <div className="flex flex-wrap items-center justify-center gap-1.5">
                    {SUGGESTIONS.map((text) => (
                      <button
                        key={text}
                        className="rounded-full border border-line bg-[var(--card-bg-soft)] px-3 py-1 text-[11.5px] text-dim transition-colors hover:bg-[var(--card-bg)] hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
                        disabled={busy}
                        onClick={() => void send(text)}
                      >
                        {text}
                      </button>
                    ))}
                  </div>
                }
              />
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {messages.map((msg) => (
              <MessageBubble key={msg.id} msg={msg} />
            ))}
          </div>
        )}
        </div>
      </div>

      {/* 输入区：与消息列同宽；普通窗口 920px 居中，宽屏铺满。整体一个输入盒，发送 / 停止按钮内嵌在盒内右下 */}
      <div className="shrink-0 border-t border-line bg-[var(--card-bg-soft)] px-4 py-3">
        <div className="mx-auto flex w-full max-w-[920px] flex-col 2xl:max-w-none">
          <div className="agent-composer flex flex-col rounded-[16px]">
            <textarea
              ref={inputRef}
              className="agent-composer-input"
              rows={1}
              value={input}
              placeholder={agentId ? "输入消息…" : "请先选择智能体"}
              disabled={!agentId}
              onChange={(e) => setInput(e.currentTarget.value)}
              onKeyDown={handleKeyDown}
            />
            <div className="flex items-center justify-between gap-2 px-2.5 pb-2.5">
              <span className="min-w-0 truncate pl-1 text-[10.5px] text-faint">
                Enter 发送 · Shift+Enter 换行
              </span>
              {busy && mode === "stream" ? (
                <GlassButton size="sm" variant="danger" onClick={stopGeneration} title="中止当前流式请求">
                  停止
                </GlassButton>
              ) : (
                <GlassButton
                  size="sm"
                  variant="primary"
                  onClick={() => void send()}
                  disabled={busy || !agentId || !input.trim()}
                >
                  {busy ? "请求中…" : "发送"}
                </GlassButton>
              )}
            </div>
          </div>
        </div>
      </div>
      </div>

      {/* 配置页层：叠在对话页之上，滑入/滑出只动这一层；静止时透明，沿用外层 Panel 的玻璃材质 */}
      {configMounted && (
        <div
          className={cx(
            "agent-config-layer",
            configSlide && "is-open",
            configPhase === "closing" && "is-closing",
            (configPhase === "opening" || configPhase === "closing") && "is-covered",
            configCoverInstant && "is-cover-instant",
          )}
          aria-hidden={configPhase === "closing"}
        >
          <AgentConfigPanel
            onBack={closeConfig}
            onChanged={() => {
              void loadAgents();
            }}
            onNotify={onNotify}
            onOpenModelConfig={
              onOpenModelConfig
                ? () => {
                    closeConfig();
                    onOpenModelConfig();
                  }
                : undefined
            }
          />
        </div>
      )}
      </div>
      {agentCard.node}
    </Panel>
  );
}