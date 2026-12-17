import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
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
/** 与 index.css 中 .select-popover 的退出动画时长保持一致 */
const CLOSE_MS = 130;

interface MenuPos {
  left: number;
  top?: number;
  bottom?: number;
  placement: "down" | "up";
}

/**
 * 行内“更多操作”菜单。
 *
 * <p>portal 到 body：表格滚动容器本身有 overflow，菜单留在里面会被裁切；
 * 同时父级 Panel 带 backdrop-filter，只有 portal 出去才能模糊到背后的表格内容。
 * 打开时铺一层透明遮罩，点击外部、滚动、缩放或 Esc 都会关闭；收起前播放过渡动画。
 */
export function RowMoreMenu({ anchor, items, onSelect, onClose }: Props) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<MenuPos | null>(null);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  /** 先播放收起过渡，动画结束后通知宿主卸载并执行选项动作；减少动效时立即完成 */
  const requestClose = useCallback(
    (after?: () => void) => {
      if (closingRef.current) return;
      if (document.documentElement.dataset.motion === "reduced") {
        onClose();
        after?.();
        return;
      }
      closingRef.current = true;
      setClosing(true);
      closeTimerRef.current = window.setTimeout(() => {
        closeTimerRef.current = null;
        closingRef.current = false;
        onClose();
        after?.();
      }, CLOSE_MS);
    },
    [onClose],
  );

  useLayoutEffect(() => {
    // 同一实例切换到新的锚点时取消未完成的收起，重新展开
    if (closingRef.current) {
      clearCloseTimer();
      closingRef.current = false;
      setClosing(false);
    }
    const left = Math.min(
      Math.max(8, anchor.right - MENU_WIDTH),
      Math.max(8, window.innerWidth - MENU_WIDTH - 8),
    );
    const openUp =
      window.innerHeight - anchor.bottom < items.length * MENU_ITEM_HEIGHT + MENU_PADDING + MENU_GAP;
    setPos(
      openUp
        ? {
            left,
            bottom: window.innerHeight - anchor.top + MENU_GAP,
            placement: "up",
          }
        : { left, top: anchor.bottom + MENU_GAP, placement: "down" },
    );
    // 打开后把焦点放到第一个可用项，方便键盘操作
    if (!closingRef.current) {
      menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    }
  }, [anchor.top, anchor.bottom, anchor.right, items.length, clearCloseTimer]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        requestClose();
      }
    };
    const onViewportChange = () => requestClose();
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onViewportChange, true);
    window.addEventListener("resize", onViewportChange);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onViewportChange, true);
      window.removeEventListener("resize", onViewportChange);
    };
  }, [requestClose]);

  useEffect(() => () => clearCloseTimer(), [clearCloseTimer]);

  /** 上下方向键 / Home / End 在可用菜单项之间移动焦点 */
  function handleMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (closingRef.current || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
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
      {/* 透明遮罩：点击菜单之外任意位置关闭，也避免菜单打开时误触下层按钮；收起期间放行指针 */}
      <div
        className={cx("fixed inset-0 z-[45]", closing && "pointer-events-none")}
        aria-hidden="true"
        onPointerDown={() => requestClose()}
      />
      <div
        ref={menuRef}
        role="menu"
        aria-label="更多操作"
        data-placement={pos?.placement ?? "down"}
        data-closing={closing ? "true" : "false"}
        className="glass-float select-popover fixed z-[46] w-[184px] rounded-[12px] p-1"
        style={
          pos
            ? { left: pos.left, top: pos.top, bottom: pos.bottom }
            : { left: 0, top: 0, visibility: "hidden" }
        }
        onKeyDown={handleMenuKeyDown}
      >
        {items.map((item, index) => (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            style={{ animationDelay: `${12 + Math.min(index, 6) * 10}ms` }}
            className={cx(
              "select-popover-item flex h-9 w-full items-center gap-2.5 rounded-[8px] px-2.5 text-left text-[12px] transition-colors",
              item.tone === "danger"
                ? "text-[var(--danger)] hover:bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] focus-visible:bg-[color-mix(in_srgb,var(--danger)_10%,transparent)] focus-visible:outline-none"
                : "text-dim hover:bg-[color-mix(in_srgb,var(--accent)_10%,transparent)] hover:text-ink focus-visible:bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] focus-visible:text-ink focus-visible:outline-none",
              "disabled:pointer-events-none disabled:opacity-40",
            )}
            onClick={() => requestClose(() => onSelect(item.id))}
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