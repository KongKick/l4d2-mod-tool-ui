import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./Icon";
import { cx } from "../lib/cx";

export interface FilterOption<T extends string> {
  value: T;
  label: string;
  /** 选项右侧的补充说明，如计数或路径提示 */
  hint?: string;
}

interface Props<T extends string> {
  /** 当前值；空串通常代表「全部」 */
  value: T;
  options: FilterOption<T>[];
  onChange: (next: T) => void;
  /** 触发按钮左侧图标 */
  icon?: IconName;
  /** 当前值对应的按钮文案 */
  label: string;
  /** 浮层标题 */
  title?: string;
  /** 按钮宽度，默认按内容自适应 */
  width?: number;
  /** 是否处于「已筛选」高亮态；不传时按 value 非空判断 */
  active?: boolean;
}

const PANEL_WIDTH = 196;
const PANEL_MAX_HEIGHT = 320;
const EDGE_GAP = 8;

/**
 * 单选筛选下拉。
 *
 * <p>筛选条需要把归属、标签、状态等多个条件放进同一行，原生 select 与分段控件都太占宽，
 * 这里做成与 MultiTagSelect 同款触发器 + 玻璃浮层，点击外部 / Esc / 滚动都会关闭。
 */
export function FilterSelect<T extends string>({
  value,
  options,
  onChange,
  icon,
  label,
  title,
  width,
  active,
}: Props<T>) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  // 打开时先算位置：面板靠右对齐触发器，空间不足时向上展开
  useLayoutEffect(() => {
    if (!open) return;
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const height = Math.min(PANEL_MAX_HEIGHT, panelRef.current?.offsetHeight ?? PANEL_MAX_HEIGHT);
    const left = Math.min(
      Math.max(EDGE_GAP, rect.right - PANEL_WIDTH),
      Math.max(EDGE_GAP, window.innerWidth - PANEL_WIDTH - EDGE_GAP),
    );
    const below = rect.bottom + 6;
    const openUp = window.innerHeight - below < height + EDGE_GAP;
    setPos({ left, top: openUp ? Math.max(EDGE_GAP, rect.top - height - 6) : below });
  }, [open]);

  // 点击外部 / Esc / 外层滚动 / 缩放都关闭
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

  const isActive = active ?? value !== "";
  const current = options.find((option) => option.value === value);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={title ?? label}
        style={width ? { width } : undefined}
        className={cx(
          "flex h-[30px] shrink-0 items-center gap-1.5 rounded-[9px] border px-2.5 text-[11.5px] transition-colors",
          isActive
            ? "border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-[var(--accent-soft)] text-[var(--accent)]"
            : "border-line bg-[var(--card-bg-soft)] text-dim hover:text-ink",
        )}
      >
        {icon && <Icon name={icon} size={12} className="shrink-0 opacity-80" />}
        <span className="min-w-0 flex-1 truncate text-left">{label}</span>
        <Icon
          name="chevron"
          size={11}
          className={cx("shrink-0 opacity-70 transition-transform", open && "rotate-90")}
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            role="listbox"
            aria-label={title ?? label}
            className="glass-float fixed z-[46] flex max-h-[320px] flex-col overflow-y-auto rounded-[12px] p-1.5"
            style={{
              left: pos?.left ?? 0,
              top: pos?.top ?? 0,
              width: PANEL_WIDTH,
              visibility: pos ? "visible" : "hidden",
            }}
          >
            {title && (
              <span className="shrink-0 px-1.5 pb-1.5 text-[10px] font-semibold tracking-[0.08em] text-faint uppercase">
                {title}
              </span>
            )}
            {options.map((option) => {
              const checked = option.value === value;
              return (
                <button
                  key={option.value || "all"}
                  type="button"
                  role="option"
                  aria-selected={checked}
                  onClick={() => {
                    onChange(option.value);
                    setOpen(false);
                  }}
                  className={cx(
                    "flex h-8 w-full items-center gap-2 rounded-[8px] px-2.5 text-left text-[12px] transition-colors",
                    checked
                      ? "bg-[color-mix(in_srgb,var(--accent)_12%,transparent)] text-[var(--accent)]"
                      : "text-dim hover:bg-[color-mix(in_srgb,var(--accent)_9%,transparent)] hover:text-ink",
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  {option.hint && (
                    <span className="shrink-0 font-mono text-[10px] text-faint">{option.hint}</span>
                  )}
                  {checked && <Icon name="check" size={12} className="shrink-0" />}
                </button>
              );
            })}
            {current === undefined && (
              <p className="px-2 py-3 text-center text-[11px] text-faint">当前值不在可选项内</p>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
