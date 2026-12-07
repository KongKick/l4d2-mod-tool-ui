import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./Icon";
import { cx } from "../lib/cx";

export interface ContextMenuItem {
  id: string;
  label: string;
  icon: IconName;
  disabled?: boolean;
  /** 单选组里的当前项：右侧显示勾选标记，用于「按来源选择」这类互斥菜单 */
  checked?: boolean;
  /** danger 用于删除等不可逆操作，文字与图标使用危险色 */
  tone?: "danger";
}

/** divider 是纯分隔线，用来把启停、标签、文件操作、删除分组 */
export type ContextMenuEntry = ContextMenuItem | "divider";

interface Props {
  /** 鼠标右键位置（视口坐标） */
  x: number;
  y: number;
  /**
   * 展开方向：down 以 y 为顶边向下展开（右键菜单）；
   * up 以 y 为底边向上展开（贴在窗口底部的批量操作条）。
   */
  placement?: "down" | "up";
  entries: ContextMenuEntry[];
  onSelect: (id: string) => void;
  onClose: () => void;
}

const MENU_WIDTH = 208;
const EDGE_GAP = 8;
/** 向上展开时与锚点上沿的间距，避免菜单压住触发按钮 */
const MENU_GAP = 8;

/**
 * 数据行右键菜单。
 *
 * <p>portal 到 body：表格滚动容器带 overflow，菜单留在内部会被裁切；
 * Panel 的 backdrop-filter 会形成 backdrop root，只有 portal 出去才能模糊到背后的行内容。
 * 打开时铺透明遮罩，点击外部、滚动、缩放或 Esc 都会关闭。
 */
export function ContextMenu({ x, y, placement = "down", entries, onSelect, onClose }: Props) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const height = menuRef.current?.offsetHeight ?? 0;
    const left = Math.min(Math.max(EDGE_GAP, x), Math.max(EDGE_GAP, window.innerWidth - MENU_WIDTH - EDGE_GAP));
    const maxTop = Math.max(EDGE_GAP, window.innerHeight - height - EDGE_GAP);
    // 向上展开：菜单底边贴在 y 上方 MENU_GAP 处，内容过高时再回退到视口内
    const top =
      placement === "up"
        ? Math.min(Math.max(EDGE_GAP, y - height - MENU_GAP), maxTop)
        : Math.min(Math.max(EDGE_GAP, y), maxTop);
    setPos({ left, top });
  }, [x, y, placement]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    const onViewportChange = () => onClose();
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onViewportChange, true);
    window.addEventListener("resize", onViewportChange);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onViewportChange, true);
      window.removeEventListener("resize", onViewportChange);
    };
  }, [onClose]);

  /** 上下方向键 / Home / End 在可用菜单项之间移动焦点 */
  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const buttons = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [],
    );
    if (buttons.length === 0) return;
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let next = current;
    if (event.key === "ArrowDown") next = (current + 1) % buttons.length;
    else if (event.key === "ArrowUp") next = (current - 1 + buttons.length) % buttons.length;
    else if (event.key === "Home") next = 0;
    else next = buttons.length - 1;
    buttons[next]?.focus();
  }

  return createPortal(
    <>
      {/* 透明遮罩：点击菜单之外任意位置关闭，也避免误触下层按钮 */}
      <div className="fixed inset-0 z-[45]" aria-hidden="true" onPointerDown={onClose} />
      <div
        ref={menuRef}
        role="menu"
        aria-label="右键菜单"
        className="glass-float fixed z-[46] w-[208px] rounded-[12px] p-1"
        style={
          pos
            ? { left: pos.left, top: pos.top }
            : { left: 0, top: 0, visibility: "hidden" }
        }
        onKeyDown={handleKeyDown}
      >
        {entries.map((entry, index) =>
          entry === "divider" ? (
            <div
              key={`divider-${index}`}
              className="my-1 h-px bg-[var(--border)]"
              role="separator"
            />
          ) : (
            <button
              key={entry.id}
              type="button"
              role={entry.checked === undefined ? "menuitem" : "menuitemradio"}
              aria-checked={entry.checked}
              aria-label={entry.label}
              disabled={entry.disabled}
              className={cx(
                "flex h-8 w-full items-center gap-2.5 rounded-[8px] px-2.5 text-left text-[12px] transition-colors",
                entry.tone === "danger"
                  ? "text-[var(--danger)] hover:bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] focus-visible:bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] focus-visible:outline-none"
                  : "text-dim hover:bg-[color-mix(in_srgb,var(--accent)_10%,transparent)] hover:text-ink focus-visible:bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] focus-visible:text-ink focus-visible:outline-none",
                entry.checked && "text-[var(--accent)]",
                "disabled:pointer-events-none disabled:opacity-40",
              )}
              onClick={() => onSelect(entry.id)}
            >
              <Icon
                name={entry.icon}
                size={14}
                className={cx(
                  "shrink-0",
                  entry.tone === "danger"
                    ? "text-[var(--danger)]"
                    : entry.checked
                      ? "text-[var(--accent)]"
                      : "text-faint",
                )}
              />
              <span className="min-w-0 flex-1 truncate">{entry.label}</span>
              {entry.checked && <Icon name="check" size={12} className="shrink-0 text-[var(--accent)]" />}
            </button>
          ),
        )}
      </div>
    </>,
    document.body,
  );
}
