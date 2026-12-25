/**
 * AI 助手对话页。
 *
 * <p>基础链路：加载智能体列表（GET /queryAiAgentConfigList）→ 加载历史会话（POST /listChatSessions）
 * → 新建/切换会话 → 发送消息（流式 POST /chatStream 或普通 POST /chat）→ 切换历史会话时用
 * POST /listSessionTurns 回填消息。
 *
 * <p>后端现状与约定：
 * 1. 会话持久化在 SQLite（ai_chat_session / ai_chat_event / ai_chat_turn）；
 *    每次 createSession 都新建一个会话，历史会话按 (agentId, userId) 查询，重启后端不丢。
 * 2. userId 是桌面端固定值，不再用来区分会话；选中历史会话就是带上它的 sessionId。
 * 3. /chatStream 通过 SSE 帧推送 `data: {"type":"thinking|content|done|error",...}\n\n`，
 *    其中 thinking 是模型推理过程增量、content 是正式回答增量，前端分开累加并分别展示。
 * 4. 轮次操作：用户消息可「编辑」（确认发送时先 POST /rewindChatSession(edit) 再重发）或「回滚本轮」
 *    （rewindChatSession(edit) 截断到该轮之前，不重发，可选恢复文件）；助手消息可「重新生成」
 *    （rewindChatSession(regenerate) 后重发原提问）或「回滚到此」（rewindChatSession(rollbackTo)）；
 *    「回滚本轮 / 回滚到此」在弹出的应用内毛玻璃弹窗中直接选择「仅回滚对话 / 回滚并恢复文件」
 *    （restoreFiles）。编辑重发与重新生成当前只回滚对话层，不恢复文件。
 * 5. 所有确认/重命名均使用应用内弹窗，禁止用 window.confirm / window.prompt：
 *    Tauri WebView2 的原生 confirm 会先返回并把弹窗异步展示，导致「未点确定就已执行删除」。
 */

import { memo, useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  chatAgent,
  chatAgentStream,
  createAgentSession,
  deleteChatSession,
  listChatSessions,
  listSessionTurns,
  queryAiAgentConfigList,
  renameChatSession,
  rewindChatSession,
  type AgentConfigItem,
  type ChatSessionSummary,
  type ChatTurnItem,
} from "../api";
import { AgentConfigPanel } from "./AgentConfigPanel";
import { GlassButton } from "./GlassButton";
import { Icon } from "./Icon";
import { MarkdownContent } from "./MarkdownContent";
import { ConfirmDialog, EmptyState, Modal, Panel, PromptDialog, Segmented } from "./ui";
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
  /** 所属轮次 ID（来自 ai_chat_turn；同一轮的 user 与 assistant 消息共享） */
  turnId?: string;
  /** 仅 assistant：本轮的用户提问原文（“重新生成”时原样重发用） */
  turnUserText?: string;
}

/** 正在编辑的历史消息草稿：发送时先回滚到该轮之前，再把编辑后的文本作为新消息发出 */
interface EditingDraft {
  turnId: string;
  originalText: string;
}

/** 轮次回滚确认弹窗：在同一个弹窗内选择“仅回滚对话”或“回滚并恢复文件” */
interface RewindConfirmState {
  turnId: string;
  mode: "rollbackTo" | "edit";
  message: string;
  donePrefix: string;
}

/** 空会话时的常用示例问题 */
const SUGGESTIONS = ["帮我排查 Mod 冲突", "游戏报错闪退怎么排查？"];

/** 历史会话侧栏折叠状态（持久化到 localStorage，重开页面仍保持） */
const HISTORY_COLLAPSED_KEY = "l4d2.agent.historyCollapsed";

/** 桌面端固定用户标识：会话归属按 (agentId, userId) 查询，同一台电脑固定使用该值 */
const DESKTOP_USER_ID = "desktop-local";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 会话列表项的时间展示：今天显示时分，今年显示月日，更早显示年月日 */
function formatSessionTime(epochMs?: number | null): string {
  if (!epochMs) return "";
  const time = new Date(epochMs);
  if (Number.isNaN(time.getTime())) return "";
  const now = new Date();
  const sameDay =
    time.getFullYear() === now.getFullYear() &&
    time.getMonth() === now.getMonth() &&
    time.getDate() === now.getDate();
  const pad = (n: number) => String(n).padStart(2, "0");
  if (sameDay) return `${pad(time.getHours())}:${pad(time.getMinutes())}`;
  if (time.getFullYear() === now.getFullYear()) return `${time.getMonth() + 1}/${time.getDate()}`;
  return `${time.getFullYear()}/${time.getMonth() + 1}/${time.getDate()}`;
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

interface MessageBubbleProps {
  msg: ChatMessage;
  /** 点击用户消息「编辑」 */
  onEdit?: (msg: ChatMessage) => void;
  /** 点击用户消息「回滚本轮」：撤销该轮及之后对话，可选恢复文件 */
  onUndo?: (msg: ChatMessage) => void;
  /** 点击助手消息「重新生成」 */
  onRegenerate?: (msg: ChatMessage) => void;
  /** 点击助手消息「回滚到此」 */
  onRollback?: (msg: ChatMessage) => void;
  /** 仅助手：是否显示「回滚到此」（最新一轮不显示） */
  showRollback?: boolean;
  /** 生成中禁用所有轮次操作 */
  actionsDisabled?: boolean;
}

/** 单条消息气泡：用户靠右、助手靠左；带轮次 ID 的消息悬浮/底部提供编辑、重新生成、回滚到此操作 */
const MessageBubble = memo(function MessageBubble({
  msg,
  onEdit,
  onUndo,
  onRegenerate,
  onRollback,
  showRollback,
  actionsDisabled,
}: MessageBubbleProps) {
  if (msg.role === "user") {
    return (
      <div className="group flex flex-col items-end gap-1">
        <div className="max-w-[78%] rounded-[14px] rounded-br-[4px] 2xl:max-w-[860px] border border-[color-mix(in_srgb,var(--accent)_26%,transparent)] bg-[var(--accent-soft)] px-3.5 py-2.5 text-[12.5px] leading-relaxed break-words whitespace-pre-wrap text-ink">
          {msg.content}
        </div>
        {msg.turnId && (onEdit || onUndo) && (
          <div className="flex items-center gap-2.5 text-[10.5px] text-faint opacity-0 transition-opacity group-hover:opacity-100">
            {onEdit && (
              <button
                type="button"
                className="transition-colors hover:text-ink disabled:cursor-not-allowed disabled:opacity-30"
                disabled={actionsDisabled}
                onClick={() => onEdit(msg)}
                title="编辑这条提问，发送后会丢弃该轮及之后的对话"
              >
                编辑
              </button>
            )}
            {onUndo && (
              <button
                type="button"
                className="transition-colors hover:text-ink disabled:cursor-not-allowed disabled:opacity-30"
                disabled={actionsDisabled}
                onClick={() => onUndo(msg)}
                title="撤销这一轮及之后的对话，并可选择恢复 AI 改动的本地文件"
              >
                回滚本轮
              </button>
            )}
          </div>
        )}
      </div>
    );
  }
  const hasContent = Boolean(msg.content);
  const showActions = !msg.streaming && Boolean(msg.turnId) && (onRegenerate || (showRollback && onRollback));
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
        {showActions && (
          <div className="mt-1.5 flex items-center gap-2 border-t border-line/60 pt-1.5 text-[10.5px] text-faint">
            {onRegenerate && (
              <button
                type="button"
                className="transition-colors hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
                disabled={actionsDisabled}
                onClick={() => onRegenerate(msg)}
                title="保留这条提问之前的对话，重新生成这一轮回答"
              >
                重新生成
              </button>
            )}
            {showRollback && onRollback && (
              <button
                type="button"
                className="transition-colors hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
                disabled={actionsDisabled}
                onClick={() => onRollback(msg)}
                title="保留到这一轮为止，删除之后的所有对话"
              >
                回滚到此
              </button>
            )}
          </div>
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
  // 当前激活的会话 ID；为空表示“新会话草稿”，发送首条消息时再调用 createSession 落库
  const [sessionId, setSessionId] = useState("");
  // 历史会话列表（当前智能体 + 桌面端 userId 维度）
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  // 历史会话侧栏是否折叠：折叠后只保留窄条，把宽度让给对话区；状态持久化到 localStorage
  const [historyCollapsed, setHistoryCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem(HISTORY_COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  });
  // 切换历史会话时正在回填轮次
  const [loadingTurns, setLoadingTurns] = useState(false);
  const [mode, setMode] = useState<ChatMode>("stream");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  // 正在编辑的历史用户消息（非空时，输入框显示编辑提示，发送走“先回滚再重发”流程）
  const [editing, setEditing] = useState<EditingDraft | null>(null);
  // 会话重命名 / 删除 / 轮次回滚全部使用应用内弹窗，替代 Tauri WebView 下会提前返回且不阻塞的原生 confirm/prompt
  const [renamingSession, setRenamingSession] = useState<ChatSessionSummary | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
  const [deletingSession, setDeletingSession] = useState<ChatSessionSummary | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [rewindConfirm, setRewindConfirm] = useState<RewindConfirmState | null>(null);
  const [rewindBusy, setRewindBusy] = useState(false);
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
  // 每次切换会话自增；慢的历史轮次响应回来时发现序号变了就丢弃，避免串台
  const turnLoadSeqRef = useRef(0);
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

  /** 拉取当前智能体的历史会话列表；targetAgentId 为空时用 agentIdRef 当前值 */
  const loadSessions = useCallback(async (targetAgentId?: string) => {
    const target = targetAgentId ?? agentIdRef.current;
    if (!target) {
      setSessions([]);
      return;
    }
    setLoadingSessions(true);
    try {
      const list = await listChatSessions(target, DESKTOP_USER_ID);
      // 只接受当前智能体的返回，避免快速切换智能体时旧响应覆盖新列表
      if (agentIdRef.current === target) setSessions(list);
    } catch (e) {
      onNotify("获取历史会话失败：" + errorText(e));
    } finally {
      setLoadingSessions(false);
    }
  }, [onNotify]);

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
      // 配置热更新或当前智能体被禁用/装配失败时，旧 Runner 与会话上下文已失效：清空当前对话回到新会话草稿
      const currentChanged =
        Boolean(currentId) &&
        prevSelected !== undefined &&
        (!nextSelected ||
          (prevSelected.configRevision ?? null) !== (nextSelected.configRevision ?? null));
      if (currentChanged) {
        invalidateRun();
        turnLoadSeqRef.current += 1;
        setMessages([]);
        setSessionId("");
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

  // 激活页面或切换智能体时，拉取该智能体的历史会话列表
  useEffect(() => {
    if (!active || !agentId) return;
    void loadSessions(agentId);
  }, [active, agentId, loadSessions]);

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

  /** 切换历史会话侧栏折叠状态并写入 localStorage；本地存储不可用时仅本次打开期间生效 */
  function updateHistoryCollapsed(collapsed: boolean) {
    setHistoryCollapsed(collapsed);
    try {
      window.localStorage.setItem(HISTORY_COLLAPSED_KEY, collapsed ? "1" : "0");
    } catch {
      /* 忽略存储异常 */
    }
  }

  /** 中止当前请求并让它的后续回调全部失效 */
  function invalidateRun() {
    runSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    busyRef.current = false;
    setBusy(false);
  }

  /** 切换智能体：停止当前请求，清空对话回到新会话草稿；历史列表由 agentId 变化触发的 effect 重新加载 */
  function switchAgent(nextAgentId: string) {
    if (nextAgentId === agentId || busy) return;
    invalidateRun();
    turnLoadSeqRef.current += 1;
    agentIdRef.current = nextAgentId;
    setAgentId(nextAgentId);
    setMessages([]);
    setSessionId("");
    setInput("");
    setEditing(null);
  }

  /** 新会话：清空消息并回到“未创建”状态，下一条消息发送时会调用 createSession 创建新的持久化会话 */
  function startNewSession() {
    invalidateRun();
    turnLoadSeqRef.current += 1;
    setMessages([]);
    setSessionId("");
    setInput("");
    setEditing(null);
    onNotify("已开启新会话（发送首条消息时将创建新会话）");
  }

  /** 把后端轮次投影还原成前端消息气泡（用户消息 + 助手回答，失败/中止状态、turnId 一并还原） */
  function buildMessagesFromTurns(turns: ChatTurnItem[]): ChatMessage[] {
    const out: ChatMessage[] = [];
    for (const turn of turns) {
      if (turn.userText) {
        out.push({ id: ++msgIdRef.current, role: "user", content: turn.userText, turnId: turn.turnId });
      }
      const status = turn.status ?? "";
      const assistant: ChatMessage = {
        id: ++msgIdRef.current,
        role: "assistant",
        content: turn.assistantText ?? "",
        reasoning: turn.thinkingText || undefined,
        streaming: status === "streaming",
        turnId: turn.turnId,
        turnUserText: turn.userText ?? "",
      };
      if (status === "failed") {
        assistant.error = turn.errorMessage || "对话失败";
      }
      if (status === "cancelled") {
        assistant.aborted = true;
        if (!assistant.content) assistant.content = "（已停止生成）";
      }
      out.push(assistant);
    }
    return out;
  }

  /** 回合结束后从服务端拉取权威轮次列表重建消息（补上 turnId，并纠正失败/中止时的落库文本） */
  async function syncTurnsFromServer(sid: string, runSeq?: number) {
    try {
      const turns = await listSessionTurns(sid, DESKTOP_USER_ID);
      if (runSeq !== undefined && runSeqRef.current !== runSeq) return;
      if (turns.length > 0) setMessages(buildMessagesFromTurns(turns));
    } catch {
      // 同步失败时保留本地消息，不打断对话
    }
  }

  /** 切换到某条历史会话：带上它的 sessionId，并从 ai_chat_turn 回填全部轮次 */
  async function openSession(targetSessionId: string) {
    if (busyRef.current || targetSessionId === sessionId) return;
    invalidateRun();
    const loadSeq = ++turnLoadSeqRef.current;
    setSessionId(targetSessionId);
    setMessages([]);
    setInput("");
    setEditing(null);
    setLoadingTurns(true);
    try {
      const turns = await listSessionTurns(targetSessionId, DESKTOP_USER_ID);
      if (turnLoadSeqRef.current !== loadSeq) return;
      setMessages(buildMessagesFromTurns(turns));
    } catch (e) {
      if (turnLoadSeqRef.current === loadSeq) onNotify("加载会话历史失败：" + errorText(e));
    } finally {
      if (turnLoadSeqRef.current === loadSeq) setLoadingTurns(false);
    }
  }

  /** 点击重命名：只打开应用内输入弹窗，确认前不改后端、不改本地列表 */
function handleRenameSession(session: ChatSessionSummary) {
    if (busyRef.current) return;
    setRenamingSession(session);
  }

  /** 确认重命名：后端成功后再关闭弹窗并同步本地标题 */
  async function confirmRenameSession(title: string) {
    const target = renamingSession;
    if (!target || renameBusy || busyRef.current) return;
    setRenameBusy(true);
    try {
      await renameChatSession(target.sessionId, title);
      setSessions((prev) =>
        prev.map((item) => (item.sessionId === target.sessionId ? { ...item, title } : item)),
      );
      setRenamingSession(null);
    } catch (e) {
      onNotify("重命名会话失败：" + errorText(e));
    } finally {
      setRenameBusy(false);
    }
  }

  /** 点击删除：只打开应用内确认弹窗；用户明确点确认前绝不调用删除接口 */
  function handleDeleteSession(session: ChatSessionSummary) {
    if (busyRef.current) return;
    setDeletingSession(session);
  }

  /** 确认删除历史会话：接口成功后才从列表移除；删的是当前会话则清空对话回到新会话草稿 */
  async function confirmDeleteSession() {
    const target = deletingSession;
    if (!target || deleteBusy || busyRef.current) return;
    setDeleteBusy(true);
    try {
      await deleteChatSession(target.sessionId, DESKTOP_USER_ID);
      setSessions((prev) => prev.filter((item) => item.sessionId !== target.sessionId));
      if (target.sessionId === sessionId) {
        invalidateRun();
        turnLoadSeqRef.current += 1;
        setMessages([]);
        setSessionId("");
        setInput("");
        setEditing(null);
      }
      setDeletingSession(null);
    } catch (e) {
      onNotify("删除会话失败：" + errorText(e));
    } finally {
      setDeleteBusy(false);
    }
  }

  /** 点击用户消息「编辑」：只进入编辑态（不改后端），等用户确认发送时才真正回滚并重发 */
  function handleEditClick(msg: ChatMessage) {
    if (busyRef.current || !msg.turnId) return;
    setEditing({ turnId: msg.turnId, originalText: msg.content });
    setInput(msg.content);
    window.requestAnimationFrame(() => inputRef.current?.focus());
  }

  /** 取消编辑：退出编辑态并清空输入框，不改动任何会话数据 */
  function cancelEdit() {
    setEditing(null);
    setInput("");
  }

  /** 重新生成：保留该轮提问，先回滚该轮及之后的事件/轮次，再用原提问重新发送 */
  async function handleRegenerate(msg: ChatMessage) {
    if (!msg.turnId || busyRef.current || !sessionId) return;
    const targetTurnId = msg.turnId;
    const userText = msg.turnUserText ?? "";
    if (!userText) {
      onNotify("缺少原始提问文本，无法重新生成");
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      await rewindChatSession({ sessionId, userId: DESKTOP_USER_ID, turnId: targetTurnId, mode: "regenerate" });
      // 本地截断到该轮用户消息之前，随后由 send 追加新的“用户提问 + 助手回答”气泡
      setMessages((prev) => {
        const idx = prev.findIndex((m) => m.role === "user" && m.turnId === targetTurnId);
        return idx >= 0 ? prev.slice(0, idx) : prev;
      });
      setEditing(null);
      busyRef.current = false;
      setBusy(false);
      await send(userText);
    } catch (e) {
      busyRef.current = false;
      setBusy(false);
      onNotify("重新生成失败：" + errorText(e));
    }
  }

  /** 打开回滚确认弹窗：不直接调用后端，由用户在弹窗内明确选择是否恢复文件 */
  function requestRewind(
    targetTurnId: string,
    mode: "rollbackTo" | "edit",
    message: string,
    donePrefix: string,
  ) {
    if (busyRef.current || !sessionId) return;
    setRewindConfirm({ turnId: targetTurnId, mode, message, donePrefix });
  }

  /** 执行回滚：restoreFiles=true 按写前快照恢复文件；false 只回滚对话层 */
  async function executeRewind(restoreFiles: boolean) {
    const dialog = rewindConfirm;
    if (!dialog || rewindBusy || busyRef.current || !sessionId) return;
    busyRef.current = true;
    setBusy(true);
    setRewindBusy(true);
    try {
      const result = await rewindChatSession({
        sessionId,
        userId: DESKTOP_USER_ID,
        turnId: dialog.turnId,
        mode: dialog.mode,
        restoreFiles,
      });
      const turns = await listSessionTurns(sessionId, DESKTOP_USER_ID);
      setMessages(buildMessagesFromTurns(turns));
      setEditing(null);
      setRewindConfirm(null);
      const fr = result?.fileRestore;
      let fileSummary = "";
      if (fr) {
        const parts: string[] = [];
        if (fr.restoredCount) parts.push(`恢复原文件 ${fr.restoredCount} 个`);
        if (fr.deletedCount) parts.push(`删除新建文件 ${fr.deletedCount} 个`);
        if (fr.skippedCount) parts.push(`冲突跳过 ${fr.skippedCount} 个`);
        if (fr.failedCount) parts.push(`失败 ${fr.failedCount} 个`);
        if (fr.metadataRestoredCount) parts.push(`索引补偿 ${fr.metadataRestoredCount} 项`);
        if (fr.metadataFailedCount) parts.push(`索引失败 ${fr.metadataFailedCount} 项`);
        if (parts.length) fileSummary = `；文件：${parts.join("、")}`;
        if (fr.unsupportedCount) fileSummary += `；不可逆清理操作 ${fr.unsupportedCount} 次无法恢复`;
        if (fr.warnings?.length) fileSummary += `（${fr.warnings.join("；")}）`;
        if (fr.errorMessage) fileSummary += `；文件恢复异常：${fr.errorMessage}`;
      }
      onNotify(
        `${dialog.donePrefix}（移除 ${result?.removedTurnCount ?? 0} 轮对话、${result?.removedEventCount ?? 0} 条事件${fileSummary}）`,
      );
      void loadSessions(agentId);
    } catch (e) {
      onNotify("回滚会话失败：" + errorText(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
      setRewindBusy(false);
    }
  }

  /** 回滚到此：保留该轮及之前的对话，删除之后的轮次与事件；随后从服务端重新加载轮次 */
  function handleRollback(msg: ChatMessage) {
    if (!msg.turnId) return;
    requestRewind(
      msg.turnId,
      "rollbackTo",
      "回滚到这一轮：该轮之后的所有对话会被删除。",
      "已回滚到该轮",
    );
  }

  /** 回滚本轮：删除该用户提问所在轮次及之后的所有对话（不重发），可选恢复该轮 AI 改动过的本地文件 */
  function handleUndo(msg: ChatMessage) {
    if (!msg.turnId) return;
    requestRewind(
      msg.turnId,
      "edit",
      "回滚本轮：这一轮及之后的所有对话都会被删除。",
      "已回滚本轮",
    );
  }

  function stopGeneration() {
    abortRef.current?.abort();
  }

  async function send(textArg?: string, options?: { skipEditing?: boolean }) {
    const text = (textArg ?? input).trim();
    if (!text || busyRef.current || !agentId) return;

    // 编辑历史消息：先回滚到目标轮次之前（截断事件 + 还原会话状态），成功后再把编辑后的文本按普通新消息发送。
    // 递归调用带 skipEditing，避免同一渲染闭包里尚未刷新的 editing 状态再次进入本分支。
    if (editing && !options?.skipEditing) {
      if (!sessionId) return;
      const editedTurnId = editing.turnId;
      busyRef.current = true;
      setBusy(true);
      try {
        await rewindChatSession({ sessionId, userId: DESKTOP_USER_ID, turnId: editedTurnId, mode: "edit" });
        setEditing(null);
        // 本地先切掉被回滚轮次及之后的气泡，随后递归 send 会追加新的用户/助手气泡
        setMessages((prev) => {
          const idx = prev.findIndex((m) => m.role === "user" && m.turnId === editedTurnId);
          return idx >= 0 ? prev.slice(0, idx) : prev;
        });
        busyRef.current = false;
        setBusy(false);
        await send(text, { skipEditing: true });
      } catch (e) {
        busyRef.current = false;
        setBusy(false);
        onNotify("编辑重发失败：" + errorText(e));
      }
      return;
    }

    const runSeq = ++runSeqRef.current;
    busyRef.current = true;
    setBusy(true);
    setInput("");
    // 当前活跃会话 ID（新会话在本轮创建后回填），finally 里用它向服务端同步权威轮次
    let activeSid = sessionId;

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
      // 首次发送（新会话草稿）：先建持久化会话拿 sessionId，再带上它发起对话
      let sid = sessionId;
      if (!sid) {
        sid = await createAgentSession(agentId, DESKTOP_USER_ID);
        if (runSeqRef.current !== runSeq) return;
        setSessionId(sid);
      }
      activeSid = sid;

      const payload = { agentId, userId: DESKTOP_USER_ID, sessionId: sid, message: text };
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
        // 本轮回合投影已回填（标题/最后消息时间/token），刷新历史会话列表
        void loadSessions(agentId);
        // 用服务端 turn 列表重建消息：补上 turnId（供编辑/重新生成/回滚使用），并纠正失败/中止时的落库文本
        if (activeSid) void syncTurnsFromServer(activeSid, runSeq);
      }
    }
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    // 输入法组字中的按键不触发快捷键
    if (event.nativeEvent.isComposing) return;
    // Esc：退出历史消息编辑态
    if (event.key === "Escape" && editing) {
      event.preventDefault();
      cancelEdit();
      return;
    }
    // Shift+Enter 换行；Enter 发送（编辑态下即“保存并重新发送”）
    if (event.key === "Enter" && !event.shiftKey) {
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
  // 最新一轮的 turnId：最新助手消息不显示「回滚到此」（回滚到最新一轮没有可删除的后续内容）
  const lastTurnId = [...messages].reverse().find((m) => m.role === "assistant")?.turnId;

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
          <span className="truncate" title={`userId: ${DESKTOP_USER_ID}`}>userId: {DESKTOP_USER_ID}</span>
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
            title="清空当前对话，下一条消息会创建一个新的持久化会话"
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

      {/* 历史会话侧栏 + 当前对话区 */}
      <div className="flex min-h-0 flex-1">
        <aside
          className={cx(
            "flex shrink-0 flex-col overflow-hidden border-r border-line bg-[var(--card-bg-soft)] transition-[width] duration-200 ease-out",
            historyCollapsed ? "w-[44px]" : "w-[208px]",
          )}
        >
          {historyCollapsed ? (
            /* 折叠态：只留窄条 + 展开按钮 + 纵向标题 + 会话数量，把宽度让给对话区 */
            <div className="flex h-full w-[44px] flex-col items-center py-2">
              <button
                type="button"
                className="flex h-7 w-7 items-center justify-center rounded-[8px] text-faint transition-colors hover:bg-[var(--card-bg)] hover:text-ink"
                onClick={() => updateHistoryCollapsed(false)}
                title="展开历史会话"
                aria-label="展开历史会话"
                aria-expanded={false}
                aria-controls="agent-history-panel"
              >
                <Icon name="chevron" size={12} />
              </button>
              <div className="mt-1.5 flex min-h-0 flex-1 flex-col items-center gap-2">
                <span className="select-none text-[10px] tracking-[0.16em] text-faint [writing-mode:vertical-rl]">
                  历史会话
                </span>
                {sessions.length > 0 && (
                  <span
                    className="rounded-full border border-line bg-[var(--card-bg)] px-1.5 py-0.5 font-mono text-[9.5px] leading-none text-faint"
                    title={`共 ${sessions.length} 个历史会话`}
                  >
                    {sessions.length}
                  </span>
                )}
              </div>
            </div>
          ) : (
            <div id="agent-history-panel" className="flex h-full w-[208px] flex-col">
          <div className="flex shrink-0 items-center gap-0.5 px-3 py-2 text-[11px] font-medium text-faint">
            <span className="min-w-0 flex-1">历史会话</span>
            <button
              type="button"
              className="rounded p-0.5 text-faint transition-colors hover:bg-[var(--card-bg)] hover:text-ink disabled:opacity-50"
              onClick={() => void loadSessions(agentId)}
              disabled={loadingSessions || !agentId}
              title="刷新历史会话列表"
            >
              <Icon name="refresh" size={11} className={loadingSessions ? "animate-spin" : undefined} />
            </button>
            <button
              type="button"
              className="rounded p-0.5 text-faint transition-colors hover:bg-[var(--card-bg)] hover:text-ink"
              onClick={() => updateHistoryCollapsed(true)}
              title="收起历史会话"
              aria-label="收起历史会话"
              aria-expanded={true}
              aria-controls="agent-history-panel"
            >
              <Icon name="chevron" size={12} className="rotate-180" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
            {loadingSessions && sessions.length === 0 ? (
              <p className="px-1.5 py-2 text-[11px] text-faint">正在读取历史会话…</p>
            ) : sessions.length === 0 ? (
              <p className="px-1.5 py-2 text-[11px] leading-relaxed text-faint">
                暂无历史会话
                <br />
                发送首条消息后会自动保存到这里
              </p>
            ) : (
              <div className="flex flex-col gap-0.5">
                {sessions.map((item) => {
                  const activeItem = item.sessionId === sessionId;
                  return (
                    <div
                      key={item.sessionId}
                      className={cx(
                        "group relative rounded-[10px] border transition-colors",
                        activeItem
                          ? "border-[color-mix(in_srgb,var(--accent)_40%,transparent)] bg-[var(--accent-soft)]"
                          : "border-transparent hover:bg-[var(--card-bg)]",
                        busy && "opacity-60",
                      )}
                    >
                      <button
                        type="button"
                        className="block w-full px-2 py-1.5 pr-7 text-left"
                        disabled={busy}
                        onClick={() => void openSession(item.sessionId)}
                        title={item.title || "新会话"}
                      >
                        <span className={cx("block truncate text-[11.5px]", activeItem ? "text-ink" : "text-dim")}>
                          {item.title || "新会话"}
                        </span>
                        <span className="mt-0.5 block font-mono text-[10px] text-faint">
                          {formatSessionTime(item.lastMessageAt ?? item.createdAt)}
                        </span>
                      </button>
                      <div className="absolute top-1 right-1 hidden items-center gap-0.5 group-hover:flex">
                        <button
                          type="button"
                          className="rounded p-0.5 text-faint transition-colors hover:bg-[var(--card-bg)] hover:text-ink disabled:opacity-50"
                          disabled={busy}
                          onClick={() => void handleRenameSession(item)}
                          title="重命名会话"
                        >
                          <Icon name="edit" size={11} />
                        </button>
                        <button
                          type="button"
                          className="rounded p-0.5 text-faint transition-colors hover:bg-[var(--card-bg)] hover:text-[var(--danger)] disabled:opacity-50"
                          disabled={busy}
                          onClick={() => void handleDeleteSession(item)}
                          title="删除会话"
                        >
                          <Icon name="trash" size={11} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
            </div>
          )}
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
      {/* 消息区 */}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {/* 普通窗口 920px 居中；宽屏（2xl 及以上，最大化）铺满详情区，与配置页一致；气泡自身单独限宽保证行宽可读 */}
        <div className="mx-auto flex h-full w-full max-w-[920px] flex-col 2xl:max-w-none">
        {messages.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            {loadingTurns ? (
              <p className="text-[12px] text-faint">正在加载会话历史…</p>
            ) : agentsError ? (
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
              <MessageBubble
                key={msg.id}
                msg={msg}
                onEdit={handleEditClick}
                onUndo={handleUndo}
                onRegenerate={handleRegenerate}
                onRollback={handleRollback}
                showRollback={msg.role === "assistant" && Boolean(msg.turnId) && msg.turnId !== lastTurnId}
                actionsDisabled={busy}
              />
            ))}
          </div>
        )}
        </div>
      </div>

      {/* 输入区：与消息列同宽；普通窗口 920px 居中，宽屏铺满。整体一个输入盒，发送 / 停止按钮内嵌在盒内右下 */}
      <div className="shrink-0 border-t border-line bg-[var(--card-bg-soft)] px-4 py-3">
        <div className="mx-auto flex w-full max-w-[920px] flex-col 2xl:max-w-none">
          <div className="agent-composer flex flex-col rounded-[16px]">
            {editing && (
              <div className="flex items-center gap-2 border-b border-line/70 px-3 py-1.5 text-[10.5px] text-faint">
                <Icon name="edit" size={11} className="shrink-0 text-[var(--accent)]" />
                <span className="min-w-0 flex-1 truncate">
                  正在编辑历史消息：发送后将丢弃该轮及之后的对话（文件改动不会自动还原）
                </span>
                <button
                  type="button"
                  className="shrink-0 rounded px-1.5 py-0.5 text-faint transition-colors hover:bg-[var(--card-bg)] hover:text-ink"
                  onClick={cancelEdit}
                  title="取消编辑（Esc）"
                >
                  取消
                </button>
              </div>
            )}
            <textarea
              ref={inputRef}
              className="agent-composer-input"
              rows={1}
              value={input}
              placeholder={
                editing
                  ? "编辑消息后按 Enter 重新发送，Esc 取消…"
                  : agentId
                    ? "输入消息…"
                    : "请先选择智能体"
              }
              disabled={!agentId}
              onChange={(e) => setInput(e.currentTarget.value)}
              onKeyDown={handleKeyDown}
            />
            <div className="flex items-center justify-between gap-2 px-2.5 pb-2.5">
              <span className="min-w-0 truncate pl-1 text-[10.5px] text-faint">
                {editing ? "Enter 重新发送 · Esc 取消编辑" : "Enter 发送 · Shift+Enter 换行"}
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
                  {busy ? "请求中…" : editing ? "重新发送" : "发送"}
                </GlassButton>
              )}
            </div>
          </div>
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

      {/* 会话重命名：应用内输入弹窗，确认前不改动任何数据（替代 Tauri 下不可靠的 window.prompt） */}
      {renamingSession && (
        <PromptDialog
          title="重命名会话"
          label="会话名称"
          defaultValue={renamingSession.title || ""}
          placeholder="输入新的会话名称"
          confirmText="保存"
          busy={renameBusy}
          onCancel={() => {
            if (!renameBusy) setRenamingSession(null);
          }}
          onConfirm={(value) => void confirmRenameSession(value)}
        />
      )}

      {/* 删除会话确认：只有点击「删除会话」按钮才会调用后端，取消/关闭不会产生任何副作用 */}
      {deletingSession && (
        <ConfirmDialog
          title="删除会话？"
          message={`确定删除会话「${deletingSession.title || "新会话"}」吗？删除后不会再出现在历史列表中。`}
          details={[
            "只删除该会话的对话记录（逻辑删除），不会删除其他会话。",
            "如果删除的是当前正在查看的会话，界面会清空并回到新会话草稿。",
          ]}
          confirmText="删除会话"
          cancelText="取消"
          tone="danger"
          icon="trash"
          busy={deleteBusy}
          onCancel={() => {
            if (!deleteBusy) setDeletingSession(null);
          }}
          onConfirm={() => void confirmDeleteSession()}
        />
      )}

      {/* 轮次回滚确认：一个弹窗给清三个选择，避免原生确认链“未点确定就执行”的问题 */}
      {rewindConfirm && (
        <Modal
          title={rewindConfirm.mode === "rollbackTo" ? "回滚到此轮？" : "回滚本轮？"}
          size="sm"
          onClose={() => {
            if (!rewindBusy) setRewindConfirm(null);
          }}
          dismissable={!rewindBusy}
          showClose={false}
          footer={
            <>
              <GlassButton
                size="sm"
                variant="ghost"
                onClick={() => setRewindConfirm(null)}
                disabled={rewindBusy}
              >
                取消
              </GlassButton>
              <GlassButton
                size="sm"
                variant="glass"
                onClick={() => void executeRewind(false)}
                disabled={rewindBusy}
              >
                仅回滚对话
              </GlassButton>
              <GlassButton
                size="sm"
                variant="danger"
                onClick={() => void executeRewind(true)}
                disabled={rewindBusy}
              >
                {rewindBusy ? "处理中…" : "回滚并恢复文件"}
              </GlassButton>
            </>
          }
        >
          <div className="flex gap-3">
            <span className="tile mt-0.5 h-9 w-9 shrink-0 text-[var(--danger)]">
              <Icon name="alert" size={17} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[12.5px] leading-relaxed text-dim">
                {rewindConfirm.message}
                删除后无法恢复这段对话，请确认后选择一种方式继续。
              </p>
              <ul className="mt-2 space-y-1">
                <li className="flex gap-1.5 text-[11px] leading-relaxed text-faint">
                  <span className="shrink-0">·</span>
                  <span>「仅回滚对话」：只删除对话轮次与事件，不改动任何本地文件。</span>
                </li>
                <li className="flex gap-1.5 text-[11px] leading-relaxed text-faint">
                  <span className="shrink-0">·</span>
                  <span>
                    「回滚并恢复文件」：按写前快照还原 AI 改动过的文件并删除 AI 新建的文件；
                    如果文件之后被其他操作改过会跳过并提示，不可逆清理操作无法恢复。
                  </span>
                </li>
              </ul>
            </div>
          </div>
        </Modal>
      )}
      {agentCard.node}
    </Panel>
  );
}