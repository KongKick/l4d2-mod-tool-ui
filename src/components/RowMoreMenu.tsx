import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./Icon";
import { cx } from "../lib/cx";

export interface RowMenuItem {
  id: string;
  label: string;
  icon: IconName;
  disabled?: boolean;
  /** danger 用于删除等不可逆操作，文字与图标使用危险色 */
  tone?: "danger";
}

interface Props {
  /** 触发按钮的视口坐标，用来把菜单贴在按钮下方/上方 */
  anchor: { top: number; bottom: number; right: number };
  items: RowMenuItem[];
  onSelect: (id: string) => void;
  onClose: () => void;
}

const MENU_WIDTH = 184;
const MENU_GAP = 6;
/** 单项高度 + 容器内边距，用于判断向下还是向上展开；实际高度仍由内容决定 */
const MENU_ITEM_HEIGHT = 36;
const MENU_PADDING = 10;

/**
 * 行内“更多操作”菜单。
 *
 * <p>portal 到 body：表格滚动容器本身有 overflow，菜单留在里面会被裁切；
 * 同时父级 Panel 带 backdrop-filter，只有 portal 出去才能模糊到背后的表格内容。
 * 打开时铺一层透明遮罩，点击外部、滚动、缩放或 Esc 都会关闭。
 */
export function RowMoreMenu({ anchor, items, onSelect, onClose }: Props) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number } | null>(null);

  useLayoutEffect(() => {
    const left = Math.min(
      Math.max(8, anchor.right - MENU_WIDTH),
      Math.max(8, window.innerWidth - MENU_WIDTH - 8),
    );
    const openUp =
      window.innerHeight - anchor.bottom < items.length * MENU_ITEM_HEIGHT + MENU_PADDING + MENU_GAP;
    setPos(
      openUp
        ? { left, bottom: window.innerHeight - anchor.top + MENU_GAP }
        : { left, top: anchor.bottom + MENU_GAP },
    );
    // 打开后把焦点放到第一个可用项，方便键盘操作
    menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [anchor]);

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
  function handleMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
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
      {/* 透明遮罩：点击菜单之外任意位置关闭，也避免菜单打开时误触下层按钮 */}
      <div className="fixed inset-0 z-[45]" aria-hidden="true" onPointerDown={onClose} />
      <div
        ref={menuRef}
        role="menu"
        aria-label="更多操作"
        className="glass-float fixed z-[46] w-[184px] rounded-[12px] p-1"
        style={
          pos
            ? { left: pos.left, top: pos.top, bottom: pos.bottom }
            : { left: 0, top: 0, visibility: "hidden" }
        }
        onKeyDown={handleMenuKeyDown}
      >
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            className={cx(
              "flex h-9 w-full items-center gap-2.5 rounded-[8px] px-2.5 text-left text-[12px] transition-colors",
              item.tone === "danger"
                ? "text-[var(--danger)] hover:bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] focus-visible:bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] focus-visible:outline-none"
                : "text-dim hover:bg-[color-mix(in_srgb,var(--accent)_10%,transparent)] hover:text-ink focus-visible:bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] focus-visible:text-ink focus-visible:outline-none",
              "disabled:pointer-events-none disabled:opacity-40",
            )}
            onClick={() => onSelect(item.id)}
          >
            <Icon
              name={item.icon}
              size={14}
              className={cx("shrink-0", item.tone === "danger" ? "text-[var(--danger)]" : "text-faint")}
            />
            <span className="truncate">{item.label}</span>
          </button>
        ))}
      </div>
    </>,
    document.body,
  );
}
