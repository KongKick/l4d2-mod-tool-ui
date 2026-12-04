import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { BrandMark } from "./BrandMark";
import { cx } from "../lib/cx";

/** 与 @tauri-apps/api 的 ResizeDirection 保持一致（该类型未导出，只能本地声明） */
type ResizeDirection =
  | "East"
  | "North"
  | "NorthEast"
  | "NorthWest"
  | "South"
  | "SouthEast"
  | "SouthWest"
  | "West";

/** 浏览器预览时没有 Tauri 注入对象，按钮只渲染不执行 */
const IS_TAURI = "__TAURI_INTERNALS__" in window;

interface WinButtonProps {
  label: string;
  danger?: boolean;
  onClick: () => void;
  children: ReactNode;
}

/** 单个窗口控制按钮：44px 宽、整高，危险态（关闭）用主题 danger 底色 */
function WinButton({ label, danger, onClick, children }: WinButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cx(
        "grid h-full w-[44px] place-items-center text-[var(--text-dim)] transition-colors duration-100",
        "hover:bg-[var(--card-bg-soft)] hover:text-[var(--text)]",
        "focus-visible:bg-[var(--card-bg-soft)] focus-visible:text-[var(--text)] focus-visible:outline-none",
        danger && "hover:bg-[var(--danger)] hover:text-white focus-visible:bg-[var(--danger)] focus-visible:text-white",
      )}
      onClick={onClick}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      {children}
    </button>
  );
}

/** 最小化 / 最大化 / 还原 / 关闭图标，10px 线性风格，与界面其他图标一致 */
function Glyph({ children }: { children: ReactNode }) {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
      {children}
    </svg>
  );
}

function MinimizeGlyph() {
  return (
    <Glyph>
      <path d="M2 5.5h6" stroke="currentColor" strokeWidth="1.1" />
    </Glyph>
  );
}

function MaximizeGlyph() {
  return (
    <Glyph>
      <rect x="2.2" y="2.2" width="5.6" height="5.6" stroke="currentColor" strokeWidth="1.1" />
    </Glyph>
  );
}

function RestoreGlyph() {
  return (
    <Glyph>
      <path d="M3.4 2.2h4.4v4.4" stroke="currentColor" strokeWidth="1.1" />
      <rect x="2.2" y="3.4" width="4.4" height="4.4" stroke="currentColor" strokeWidth="1.1" />
    </Glyph>
  );
}

function CloseGlyph() {
  return (
    <Glyph>
      <path d="M2.3 2.3l5.4 5.4M7.7 2.3L2.3 7.7" stroke="currentColor" strokeWidth="1.1" />
    </Glyph>
  );
}

/**
 * 自绘窗口标题栏。
 *
 * <p>Tauri 配置关闭原生 decorations 后，由这里提供拖动区、双击最大化和三个窗口按钮。
 * 拖动依赖 data-tauri-drag-region；品牌区设为 pointer-events-none，让点击落到标题栏本身。
 */
/**
 * 无边框窗口的缩放热区。
 *
 * <p>原生边框被移除后，用 4px 的固定热区接管八方向缩放；只贴在窗口最外沿，
 * 不遮挡内部控件，容器本身 pointer-events-none。
 */
const RESIZE_HANDLES: { direction: ResizeDirection; className: string }[] = [
  { direction: "North", className: "inset-x-[10px] top-0 h-[4px] cursor-n-resize" },
  { direction: "South", className: "inset-x-[10px] bottom-0 h-[4px] cursor-s-resize" },
  { direction: "West", className: "inset-y-[10px] left-0 w-[4px] cursor-w-resize" },
  { direction: "East", className: "inset-y-[10px] right-0 w-[4px] cursor-e-resize" },
  { direction: "NorthWest", className: "top-0 left-0 h-[10px] w-[10px] cursor-nwse-resize" },
  { direction: "NorthEast", className: "top-0 right-0 h-[10px] w-[10px] cursor-nesw-resize" },
  { direction: "SouthWest", className: "bottom-0 left-0 h-[10px] w-[10px] cursor-nesw-resize" },
  { direction: "SouthEast", className: "right-0 bottom-0 h-[10px] w-[10px] cursor-nwse-resize" },
];

export function ResizeHandles() {
  if (!IS_TAURI) return null;
  return (
    <div className="pointer-events-none fixed inset-0 z-[60]" aria-hidden="true">
      {RESIZE_HANDLES.map((handle) => (
        <div
          key={handle.direction}
          className={cx("pointer-events-auto absolute", handle.className)}
          onPointerDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            void getCurrentWindow().startResizeDragging(handle.direction).catch(() => {});
          }}
        />
      ))}
    </div>
  );
}

export function TitleBar() {
  const [maximized, setMaximized] = useState(false);

  // 拖边缘、系统快捷键等也会改变最大化状态，这里跟随窗口尺寸事件同步图标
  useEffect(() => {
    if (!IS_TAURI) return;
    const win = getCurrentWindow();
    let unlisten: (() => void) | undefined;
    let disposed = false;
    const sync = () => {
      win
        .isMaximized()
        .then((value) => {
          if (!disposed) setMaximized(value);
        })
        .catch(() => {});
    };
    sync();
    win
      .onResized(sync)
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  function minimize() {
    if (IS_TAURI) void getCurrentWindow().minimize().catch(() => {});
  }

  function toggleMaximize() {
    if (!IS_TAURI) return;
    const win = getCurrentWindow();
    void win
      .toggleMaximize()
      .then(() => win.isMaximized())
      .then(setMaximized)
      .catch(() => {});
  }

  function close() {
    if (IS_TAURI) void getCurrentWindow().close().catch(() => {});
  }

  return (
    <header
      className="titlebar relative z-40 flex h-[38px] shrink-0 items-center justify-between pl-4 select-none"
      data-tauri-drag-region
      onDoubleClick={toggleMaximize}
    >
      <div className="pointer-events-none flex min-w-0 items-center gap-2" data-tauri-drag-region>
        {/* 品牌图标与 exe 图标同源，避免打包后两处不一致 */}
        <BrandMark size={22} className="shrink-0" />
        <span className="truncate font-display text-[11.5px] font-semibold tracking-[0.1em] text-dim">
          L4D2 MOD 工具箱
        </span>
      </div>

      <div className="flex h-full items-stretch" onDoubleClick={(event) => event.stopPropagation()}>
        <WinButton label="最小化" onClick={minimize}>
          <MinimizeGlyph />
        </WinButton>
        <WinButton label={maximized ? "还原" : "最大化"} onClick={toggleMaximize}>
          {maximized ? <RestoreGlyph /> : <MaximizeGlyph />}
        </WinButton>
        <WinButton label="关闭" danger onClick={close}>
          <CloseGlyph />
        </WinButton>
      </div>
    </header>
  );
}
