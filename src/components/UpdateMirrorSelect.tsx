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

const PANEL_WIDTH = 300;
const PANEL_MAX_HEIGHT = 300;
const EDGE_GAP = 8;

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
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const height = Math.min(
      PANEL_MAX_HEIGHT,
      panelRef.current?.offsetHeight ?? PANEL_MAX_HEIGHT,
    );
    const left = Math.min(
      Math.max(EDGE_GAP, rect.left),
      Math.max(EDGE_GAP, window.innerWidth - PANEL_WIDTH - EDGE_GAP),
    );
    const below = rect.bottom + 6;
    const openUp = window.innerHeight - below < height + EDGE_GAP;
    setPos({ left, top: openUp ? Math.max(EDGE_GAP, rect.top - height - 6) : below });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
      }
    };
    const onViewportChange = () => setOpen(false);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onViewportChange, true);
    window.addEventListener("resize", onViewportChange);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onViewportChange, true);
      window.removeEventListener("resize", onViewportChange);
    };
  }, [open]);

  const current = mirrors.find((mirror) => mirror.url === value) ?? mirrors[0];

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled || mirrors.length === 0}
        onClick={() => setOpen((prev) => !prev)}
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
            "shrink-0 opacity-70",
            probing ? "animate-spin text-[var(--accent)]" : open && "rotate-90",
          )}
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            role="listbox"
            aria-label="下载源选择"
            className="glass-float fixed z-[55] flex max-h-[300px] flex-col overflow-y-auto rounded-[12px] p-1.5"
            style={{
              left: pos?.left ?? 0,
              top: pos?.top ?? 0,
              width: PANEL_WIDTH,
              visibility: pos ? "visible" : "hidden",
            }}
          >
            <span className="shrink-0 px-2 pb-1.5 text-[10px] font-semibold tracking-[0.08em] text-faint uppercase">
              下载源选择
            </span>
            {mirrors.map((mirror) => {
              const checked = mirror.url === value;
              return (
                <button
                  key={mirror.url || "direct"}
                  type="button"
                  role="option"
                  aria-selected={checked}
                  onClick={() => {
                    onChange(mirror.url);
                    setOpen(false);
                  }}
                  className={cx(
                    "flex min-h-9 w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[12px] transition-colors",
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
