import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { UpdateMirror } from "../api";
import { Icon } from "./Icon";
import { cx } from "../lib/cx";

interface Props {
  /** 当前选中的下载源地址；空字符串表示自动选择 */
  value: string;
  mirrors: UpdateMirror[];
  /** 后端正在重新测速 */
  probing: boolean;
  disabled?: boolean;
  onChange: (url: string) => void;
}

interface PanelPos {
  left: number;
  top: number;
  maxHeight: number;
  placement: "down" | "up";
}

type Phase = "closed" | "open" | "closing";

const PANEL_WIDTH = 300;
const PANEL_MAX_HEIGHT = 300;
const EDGE_GAP = 8;
const PANEL_GAP = 6;
/** 下方至少留出这么多高度才优先向下展开；低于它且上方更宽裕时才向上翻转 */
const MIN_SPACE_BELOW = 168;
/** 与 index.css 中 .select-popover 的退出动画时长保持一致 */
const CLOSE_MS = 130;

function sourceLabel(mirror: UpdateMirror): string {
  if (mirror.label) return mirror.label;
  if (mirror.direct) return "直连";
  if (!mirror.url) return "自动选择";
  return mirror.url.replace(/^https?:\/\//i, "").replace(/\/$/, "");
}

function latencyText(mirror: UpdateMirror, probing: boolean): string {
  if (mirror.latencyMs < 0) return "超时";
  if (mirror.latencyMs === 0) return probing ? "测速中" : "未测速";
  return `${mirror.latencyMs}ms`;
}

function latencyClass(mirror: UpdateMirror): string {
  if (mirror.latencyMs < 0) return "text-[var(--danger)]";
  if (mirror.latencyMs === 0) return "text-faint";
  if (mirror.latencyMs < 200) return "text-[var(--ok)]";
  if (mirror.latencyMs < 500) return "text-[var(--warn)]";
  return "text-[var(--danger)]";
}

/**
 * 更新弹窗的下载源下拉框。
 *
 * <p>结构与 FilterSelect 一致：触发器 + 挂到 body 的玻璃浮层，避免被弹窗的
 * overflow/backdrop-filter 裁剪；每个选项右侧显示测速延迟，超时用危险色标出。
 */
export function UpdateMirrorSelect({ value, mirrors, probing, disabled, onChange }: Props) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<Phase>("closed");
  const phaseRef = useRef<Phase>("closed");
  const timerRef = useRef<number | null>(null);
  const [pos, setPos] = useState<PanelPos | null>(null);
  const open = phase === "open";

  const clearCloseTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const openPanel = () => {
    clearCloseTimer();
    phaseRef.current = "open";
    setPos(null);
    setPhase("open");
  };

  const closePanel = () => {
    if (phaseRef.current !== "open") return;
    // 减少动效模式下不播放收起过渡，立即卸载
    if (document.documentElement.dataset.motion === "reduced") {
      closeImmediately();
      return;
    }
    phaseRef.current = "closing";
    setPhase("closing");
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      phaseRef.current = "closed";
      setPos(null);
      setPhase("closed");
    }, CLOSE_MS);
  };

  const closeImmediately = () => {
    clearCloseTimer();
    phaseRef.current = "closed";
    setPos(null);
    setPhase("closed");
  };

  useLayoutEffect(() => {
    if (phase !== "open") return;
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const panelWidth = Math.min(PANEL_WIDTH, Math.max(0, window.innerWidth - EDGE_GAP * 2));
    const left = Math.min(
      Math.max(EDGE_GAP, rect.left),
      Math.max(EDGE_GAP, window.innerWidth - panelWidth - EDGE_GAP),
    );
    const naturalHeight = Math.min(
      PANEL_MAX_HEIGHT,
      panelRef.current?.offsetHeight ?? PANEL_MAX_HEIGHT,
    );
    const spaceBelow = window.innerHeight - rect.bottom - PANEL_GAP - EDGE_GAP;
    const spaceAbove = rect.top - PANEL_GAP - EDGE_GAP;
    // 优先向下展开：下方哪怕略紧也只限制浮层最大高度并内部滚动，不整体翻到触发器上方遮挡内容；
    // 只有下方确实太窄（例如触发器贴近窗口底部）且上方明显更宽裕时才向上翻转。
    const openUp = spaceBelow < MIN_SPACE_BELOW && spaceAbove > spaceBelow;
    const available = Math.max(80, openUp ? spaceAbove : spaceBelow);
    const maxHeight = Math.min(PANEL_MAX_HEIGHT, available);
    const height = Math.min(naturalHeight, maxHeight);
    const top = openUp
      ? Math.max(EDGE_GAP, rect.top - PANEL_GAP - height)
      : Math.min(rect.bottom + PANEL_GAP, window.innerHeight - EDGE_GAP - height);
    setPos({
      left,
      top,
      maxHeight,
      placement: openUp ? "up" : "down",
    });
  }, [phase]);

  useEffect(() => {
    if (phase !== "open") return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      closePanel();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closePanel();
      }
    };
    const onScroll = (event: Event) => {
      const target = event.target;
      // 浮层自身内容超出最大高度时需要允许内部滚动，不能把这次滚动当成外层滚动而关闭
      if (target instanceof Node && panelRef.current?.contains(target)) return;
      closeImmediately();
    };
    const onResize = () => closeImmediately();
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [phase]);

  useEffect(
    () => () => {
      clearCloseTimer();
    },
    [],
  );

  const current = mirrors.find((mirror) => mirror.url === value) ?? mirrors[0];

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled || mirrors.length === 0}
        onClick={() => (phase === "open" ? closePanel() : openPanel())}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={cx(
          "flex h-[38px] w-full items-center gap-2 rounded-[10px] border px-3 text-left transition-colors",
          "border-line bg-[var(--card-bg-soft)] text-dim hover:text-ink",
          (disabled || mirrors.length === 0) && "cursor-not-allowed opacity-60",
        )}
      >
        <Icon name="download" size={13} className="shrink-0 text-faint" />
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium">
          {current ? sourceLabel(current) : "正在获取下载源…"}
        </span>
        {current && (
          <span className={cx("shrink-0 font-mono text-[10.5px]", latencyClass(current))}>
            {latencyText(current, probing)}
          </span>
        )}
        <Icon
          name={probing ? "refresh" : "chevron"}
          size={11}
          className={cx(
            "shrink-0 opacity-70 transition-transform duration-150",
            probing ? "animate-spin text-[var(--accent)]" : open && "rotate-90",
          )}
        />
      </button>

      {phase !== "closed" &&
        createPortal(
          <div
            ref={panelRef}
            role="listbox"
            aria-label="下载源选择"
            data-placement={pos?.placement ?? "down"}
            data-closing={phase === "closing" ? "true" : "false"}
            className="glass-float select-popover fixed z-[55] flex flex-col overflow-y-auto overscroll-contain rounded-[12px] p-1.5"
            style={{
              left: pos?.left ?? 0,
              top: pos?.top ?? 0,
              width: PANEL_WIDTH,
              maxHeight: pos?.maxHeight ?? PANEL_MAX_HEIGHT,
              visibility: pos ? "visible" : "hidden",
            }}
          >
            <span className="shrink-0 px-2 pb-1.5 text-[10px] font-semibold tracking-[0.08em] text-faint uppercase">
              下载源选择
            </span>
            {mirrors.map((mirror, index) => {
              const checked = mirror.url === value;
              return (
                <button
                  key={mirror.url || "direct"}
                  type="button"
                  role="option"
                  aria-selected={checked}
                  onClick={() => {
                    onChange(mirror.url);
                    closePanel();
                  }}
                  style={{ animationDelay: `${12 + Math.min(index, 6) * 10}ms` }}
                  className={cx(
                    "select-popover-item flex h-8 w-full items-center gap-2 rounded-[8px] px-2.5 text-left text-[12px] transition-colors",
                    checked
                      ? "bg-[color-mix(in_srgb,var(--accent)_12%,transparent)] text-[var(--accent)]"
                      : "text-dim hover:bg-[color-mix(in_srgb,var(--accent)_9%,transparent)] hover:text-ink",
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">{sourceLabel(mirror)}</span>
                  <span
                    className={cx(
                      "shrink-0 rounded-[5px] border px-1.5 py-0.5 font-mono text-[10px]",
                      mirror.latencyMs < 0
                        ? "border-[color-mix(in_srgb,var(--danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--danger)_10%,transparent)]"
                        : mirror.latencyMs === 0
                          ? "border-line bg-[var(--inset)]"
                          : mirror.latencyMs < 200
                            ? "border-[color-mix(in_srgb,var(--ok)_30%,transparent)] bg-[color-mix(in_srgb,var(--ok)_10%,transparent)]"
                            : "border-[color-mix(in_srgb,var(--warn)_30%,transparent)] bg-[color-mix(in_srgb,var(--warn)_10%,transparent)]",
                      latencyClass(mirror),
                    )}
                  >
                    {latencyText(mirror, probing)}
                  </span>
                  {checked && <Icon name="check" size={12} className="shrink-0" />}
                </button>
              );
            })}
            {mirrors.length === 0 && (
              <p className="px-2 py-3 text-center text-[11px] text-faint">正在获取下载源…</p>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
