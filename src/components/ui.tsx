import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./Icon";
import { GlassButton } from "./GlassButton";
import { cx } from "../lib/cx";
import { splitHighlight } from "../lib/textSearch";
import { ensurePopupExitObserver, getPopupOrigin, measurePopupCard, refreshPopupGeometry, rememberPopupBackdrop, type PopupOrigin } from "../lib/popupMotion";

/* ============================================================
   页面级共享基元
   各业务面板只组合这些块，避免每个页面重复写玻璃层次与间距
   ============================================================ */

/** 页面容器：撑满内容区且只让内部区域滚动 */
export function PageShell({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("flex h-full min-h-0 flex-col", className)}>{children}</div>;
}

/** 主卡片：自带毛玻璃，内部使用 flex 纵向布局 */
export function Panel({
  children,
  className,
  padded = false,
}: {
  children: ReactNode;
  className?: string;
  padded?: boolean;
}) {
  return (
    <section
      className={cx(
        "glass-card flex min-h-0 flex-col overflow-hidden",
        padded && "p-4",
        className,
      )}
    >
      {children}
    </section>
  );
}

interface PanelHeaderProps {
  title: string;
  /** 标题右侧的次要说明，如计数 */
  meta?: ReactNode;
  /** 右侧操作区 */
  actions?: ReactNode;
  /** 标题下方的补充说明 */
  hint?: ReactNode;
  className?: string;
}

/** 面板头部：标题 + 计数 + 操作按钮 */
export function PanelHeader({ title, meta, actions, hint, className }: PanelHeaderProps) {
  return (
    <header
      className={cx(
        // 固定单行：多选计数等临时文案变宽时只压缩提示文字，不让操作按钮换行
        "flex shrink-0 flex-nowrap items-center justify-between gap-3 border-b border-line px-4 py-3",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-baseline gap-2.5">
        <h2 className="shrink-0 truncate text-[14px] font-semibold text-ink">{title}</h2>
        {meta && <span className="min-w-0 shrink-0 truncate text-[11.5px] text-faint">{meta}</span>}
        {hint && (
          <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">
            {hint}
          </span>
        )}
      </div>
      {actions && (
        // 最小高度对齐 sm 按钮：选中态切到 xs 按钮时头部高度不变，表格不会跳
        <div className="flex min-h-[30px] shrink-0 items-center gap-1.5">{actions}</div>
      )}
    </header>
  );
}

/** 分段切换控件，用于页签/类型筛选；soft 变体与下载管理页筛选组保持同一套视觉 */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  className,
  variant = "default",
}: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (value: T) => void;
  className?: string;
  /** default：卡片高亮选中；soft：轻边框容器 + 主题色柔底选中，用于列表顶部筛选 */
  variant?: "default" | "soft";
}) {
  const soft = variant === "soft";
  return (
    <div
      className={cx(
        "inline-flex items-center gap-0.5 border border-line p-0.5",
        soft
          ? "shrink-0 rounded-[9px] bg-[var(--card-bg-soft)]"
          : "rounded-[10px] bg-[var(--inset)]",
        className,
      )}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            className={cx(
              soft
                ? "rounded-[7px] px-2.5 py-1 text-[11.5px] transition-colors"
                : "rounded-[8px] px-2.5 py-1 text-[11.5px] font-medium transition-colors",
              active
                ? soft
                  ? "bg-[var(--accent-soft)] text-ink"
                  : "bg-[var(--card-bg)] text-ink shadow-[var(--shadow-sm)]"
                : "text-dim hover:text-ink",
            )}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** 空状态：图标 + 说明，用于列表无数据 */
export function EmptyState({
  icon = "sparkle",
  title,
  desc,
  action,
}: {
  icon?: IconName;
  title: string;
  desc?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2.5 px-6 py-14 text-center">
      <span className="grid h-11 w-11 place-items-center rounded-[12px] border border-line bg-[var(--card-bg-soft)] text-faint">
        <Icon name={icon} size={20} />
      </span>
      <p className="text-[13px] font-medium text-dim">{title}</p>
      {desc && <p className="max-w-[46ch] text-[11.5px] leading-relaxed text-faint">{desc}</p>}
      {action && <div className="pt-1">{action}</div>}
    </div>
  );
}

/**
 * 高亮文本：把命中的关键词包成 <mark>。
 *
 * <p>匹配规则与列表过滤共用 lib/textSearch 的 splitHighlight，保证「过滤出来的结果」与
 * 「高亮的位置」永远一致。query 为空时原样输出，不产生额外节点。
 */
export function HighlightText({
  text,
  query,
  className,
}: {
  text: string;
  query: string;
  className?: string;
}) {
  if (!query.trim()) return <>{text}</>;
  return (
    <span className={className}>
      {splitHighlight(text, query).map((segment, index) =>
        segment.hit ? (
          <mark key={index} className="search-hit">
            {segment.text}
          </mark>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </span>
  );
}

/** 数据点：小标签 + 数值，用于摘要区 */export function Stat({
  label,
  value,
  tone = "default",
}: {
  label: string;
  value: ReactNode;
  tone?: "default" | "ok" | "warn" | "danger" | "accent";
}) {
  const toneClass: Record<string, string> = {
    default: "text-ink",
    ok: "text-[var(--ok)]",
    warn: "text-[var(--warn)]",
    danger: "text-[var(--danger)]",
    accent: "text-[var(--accent)]",
  };
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-[10.5px] tracking-[0.08em] text-faint uppercase">{label}</span>
      <span className={cx("truncate font-mono text-[13px] font-semibold", toneClass[tone])}>{value}</span>
    </div>
  );
}

/* ============================================================
   弹窗
   ============================================================ */

interface ModalProps {
  title: string;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  /** 底部按钮区 */
  footer?: ReactNode;
  /** 右上角额外操作（关闭按钮左侧） */
  extra?: ReactNode;
  /** 宽度档位 */
  size?: "sm" | "md" | "lg" | "xl";
  /** 点击遮罩是否可关闭；加载中应传 false */
  dismissable?: boolean;
  /** 是否显示右上角关闭按钮；底部已有「取消」时可关掉，减少重复操作 */
  showClose?: boolean;
  /** 是否显示放大/还原按钮；由调用方通过 maximized 控制 */
  maximizable?: boolean;
  /** 弹窗是否占满整个应用窗口；与 maximizable 配套使用 */
  maximized?: boolean;
  onMaximizedChange?: (maximized: boolean) => void;
  bodyClassName?: string;
  /** 遮罩层级：多弹窗叠加时用更高值盖住下层，默认 40 */
  zIndex?: number;
  /**
   * 调用方在触发点击时捕获的起点。
   * 用于「点按钮后先异步加载、弹窗很久才挂载」的场景：全局起点默认 1.1s 过期，
   * 恢复预览要等检查计划完成（可能 8s+），必须在点击时把矩形单独留住。
   */
  origin?: PopupOrigin | null;
}

const MODAL_WIDTH: Record<NonNullable<ModalProps["size"]>, string> = {
  sm: "w-[420px]",
  md: "w-[560px]",
  lg: "w-[760px]",
  xl: "w-[min(1080px,94vw)]",
};

/**
 * 毛玻璃弹窗。
 *
 * <p>遮罩只做轻微压暗，不额外模糊，避免与弹窗自身的 blur 叠加后糊成一片。
 *
 * <p>传入 maximizable 后右上角显示放大按钮；maximized 与 onMaximizedChange 由调用方控制，
 * 以便弹窗内容按全屏尺寸重新布局。
 *
 * <p>通过 portal 挂到 body：父级只要带 backdrop-filter 就会成为 fixed 定位的包含块，
 * 并可能被 overflow 裁切，弹窗留在原地会被夹在卡片里而不是覆盖整个窗口。
 */
export function Modal({
  title,
  subtitle,
  onClose,
  children,
  footer,
  extra,
  size = "md",
  dismissable = true,
  showClose = true,
  maximizable = false,
  maximized = false,
  onMaximizedChange,
  bodyClassName,
  zIndex = 40,
  origin: originProp,
}: ModalProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    // StrictMode 会同步执行两遍 effect；第二遍时卡片已经带上了入场 transform，
    // 再量一次会把 dataset 写成动画中间态，必须只初始化一次。
    if (card.dataset.popupBound === "true") return;
    card.dataset.popupBound = "true";
    ensurePopupExitObserver();
    card.dataset.popupCard = "true";
    card.dataset.popupZ = String(zIndex);
    rememberPopupBackdrop(card);

    const recordRect = () => measurePopupCard(card);

    // 先记录最终位置；若本次由按钮打开，再把容器变换回按钮矩形。
    recordRect();
    // 异步打开的弹窗（如恢复预览）由调用方传入点击时捕获的 origin，
    // 否则回退到全局最近一次 pointerdown 的按钮矩形。
    const origin = originProp ?? getPopupOrigin();
    if (!origin) return;

    // 关闭 fallback 的 glass-in，避免它和新动画抢 animation 属性。
    card.classList.remove("animate-glass-in");
    const rect = card.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    const scale = Math.max(0.03, Math.min(0.6, origin.width / rect.width));
    const scaledHeight = rect.height * scale;
    const clipBottom =
      scaledHeight > origin.height
        ? Math.min(92, Math.max(0, (1 - origin.height / scaledHeight) * 100))
        : 0;

    card.dataset.popupOrigin = JSON.stringify(origin);
    card.style.setProperty("--popup-dx", `${origin.left - rect.left}px`);
    card.style.setProperty("--popup-dy", `${origin.top - rect.top}px`);
    card.style.setProperty("--popup-scale", `${scale}`);
    card.style.setProperty("--popup-clip-bottom", `${clipBottom}%`);
    card.dataset.popupOpening = "true";
    card.classList.add("popup-from-trigger");

    let openingTimer = 0;
    const finishOpen = () => {
      if (card.dataset.popupOpening !== "true") return;
      delete card.dataset.popupOpening;
      if (openingTimer) window.clearTimeout(openingTimer);
      if (card.isConnected) recordRect();
    };
    const onAnimationEnd = (event: AnimationEvent) => {
      if (event.target !== card) return;
      card.classList.remove("popup-from-trigger");
      finishOpen();
    };
    // 不在这里移除监听：StrictMode 的模拟卸载会先 cleanup、再跳过第二遍 effect，
    // 一旦把监听移掉，dev 下 popup-from-trigger 会永远留在卡片上。
    card.addEventListener("animationend", onAnimationEnd);
    // reduced-motion 下没有 animationend；超时兜底解除“入场中”标记。
    openingTimer = window.setTimeout(finishOpen, 420);
  }, [zIndex, originProp]);

  // 弹窗内容常常是异步加载的（详情、日志、快照列表），高度会变；
  // 用 ResizeObserver 持续把最终矩形写回 dataset，关闭残影才能从真实位置开始。
  useEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const observer = new ResizeObserver(() => {
      if (card.dataset.popupOpening === "true") {
        refreshPopupGeometry(card);
        return;
      }
      measurePopupCard(card);
    });
    observer.observe(card);
    const onResize = () => {
      if (card.dataset.popupOpening === "true") {
        refreshPopupGeometry(card);
        return;
      }
      measurePopupCard(card);
    };
    window.addEventListener("resize", onResize);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, []);

  return createPortal(
    <div
      className={cx(
        "popup-backdrop fixed inset-0 grid place-items-center",
        maximized
          ? "modal-backdrop-maximized p-0"
          : "bg-[rgba(8,12,20,0.34)] p-6 backdrop-blur-[2px]",
      )}
      style={{ zIndex }}
      onClick={() => dismissable && onClose()}
    >
      <div
        ref={cardRef}
        className={cx(
          "glass-raised animate-glass-in flex flex-col overflow-hidden",
          maximized ? "modal-maximized" : "max-h-[88vh] rounded-[var(--radius-lg)]",
          !maximized && MODAL_WIDTH[size],
        )}
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
      >
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-line px-5 py-3.5">
          <div className="min-w-0">
            <h3 className="truncate text-[14px] font-semibold text-ink">{title}</h3>
            {subtitle && <p className="mt-0.5 text-[11.5px] text-dim">{subtitle}</p>}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {extra}
            {maximizable && onMaximizedChange && (
              <button
                type="button"
                className="btn btn-ghost btn-square btn-xs"
                onClick={() => onMaximizedChange(!maximized)}
                aria-label={maximized ? "还原弹窗大小" : "放大到整个窗口"}
                aria-pressed={maximized}
                title={maximized ? "还原弹窗大小" : "放大到整个窗口"}
              >
                <Icon name={maximized ? "restore" : "maximize"} size={14} />
              </button>
            )}
            {showClose && (
              <button
                type="button"
                className="btn btn-ghost btn-square btn-xs"
                onClick={onClose}
                aria-label="关闭"
                title="关闭"
              >
                <Icon name="close" size={14} />
              </button>
            )}
          </div>
        </header>
        <div
          className={cx(
            "min-h-0 flex-1 px-5 py-4",
            maximized ? "flex flex-col overflow-hidden" : "overflow-y-auto",
            bodyClassName,
          )}
        >
          {children}
        </div>
        {footer && (
          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-5 py-3">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** 弹窗内的字段行 */
export function ModalField({
  label,
  hint,
  hintTone = "faint",
  children,
}: {
  label: string;
  hint?: ReactNode;
  /** 校验失败等信息用 danger 提示，避免只靠按钮置灰表达 */
  hintTone?: "faint" | "danger";
  children: ReactNode;
}) {
  return (
    <label className="mb-3.5 flex flex-col gap-1.5 last:mb-0">
      <span className="text-[11px] font-semibold tracking-[0.06em] text-dim uppercase">{label}</span>
      {children}
      {hint && (
        <span
          className={cx(
            "text-[11px] leading-relaxed",
            hintTone === "danger" ? "text-[var(--danger)]" : "text-faint",
          )}
        >
          {hint}
        </span>
      )}
    </label>
  );
}

/* ============================================================
   文本输入弹窗 / 确认弹窗
   替代 window.prompt 与 window.confirm：原生对话框带 localhost 标题、
   无法套用毛玻璃材质，视觉上和整个应用割裂
   ============================================================ */

interface PromptDialogProps {
  title: string;
  subtitle?: ReactNode;
  label: string;
  /** 初始值，打开时自动聚焦并全选，方便直接覆盖 */
  defaultValue?: string;
  placeholder?: string;
  hint?: ReactNode;
  /** 确认按钮文案 */
  confirmText?: string;
  /** 输入为空时的提示，用于禁用确认按钮 */
  emptyMessage?: string;
  /** 输入框左侧图标，默认标签图标 */
  icon?: IconName;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (value: string) => void;
}

/** 单行文本输入弹窗：用于重命名等场景 */
export function PromptDialog({
  title,
  subtitle,
  label,
  defaultValue = "",
  placeholder,
  hint,
  confirmText = "保存",
  emptyMessage = "请输入内容",
  icon = "tag",
  busy = false,
  onCancel,
  onConfirm,
}: PromptDialogProps) {
  const [value, setValue] = useState(defaultValue);
  const inputRef = useRef<HTMLInputElement>(null);
  const maxLength = 80;

  // 打开即聚焦并全选，用户可以直接输入新名字
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, []);

  const trimmed = value.trim();
  const canSubmit = trimmed !== "" && !busy;
  // 空值时优先提示必填，否则显示常规说明
  const hintText = trimmed === "" ? emptyMessage : hint;
  const unchanged = trimmed === defaultValue.trim();

  function submit() {
    if (!canSubmit) return;
    onConfirm(trimmed);
  }

  return (
    <Modal
      title={title}
      subtitle={subtitle}
      size="sm"
      onClose={() => !busy && onCancel()}
      dismissable={!busy}
      showClose={false}
      footer={
        <>
          <GlassButton size="sm" variant="ghost" onClick={onCancel} disabled={busy}>
            取消
          </GlassButton>
          <GlassButton
            size="sm"
            variant="primary"
            onClick={submit}
            disabled={!canSubmit || unchanged}
          >
            {busy ? (
              <>
                <Icon name="refresh" size={12} className="animate-spin" />
                保存中…
              </>
            ) : (
              confirmText
            )}
          </GlassButton>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {/* 输入区做成内嵌玻璃块：图标 + 输入 + 计数，比裸输入框更有层次 */}
        <div className="flex items-center gap-2.5 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-3 py-2 transition-colors focus-within:border-[color-mix(in_srgb,var(--accent)_55%,transparent)] focus-within:bg-[var(--card-bg)]">
          <Icon name={icon} size={14} className="shrink-0 text-faint" />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="text-[10px] tracking-[0.08em] text-faint uppercase">{label}</span>
            <input
              ref={inputRef}
              className="w-full border-0 bg-transparent p-0 text-[13px] font-medium text-ink outline-none placeholder:font-normal placeholder:text-faint"
              value={value}
              placeholder={placeholder}
              maxLength={maxLength}
              disabled={busy}
              onChange={(event) => setValue(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  submit();
                }
                if (event.key === "Escape") onCancel();
              }}
            />
          </div>
          <span className="shrink-0 font-mono text-[10px] text-faint/70">
            {value.length}/{maxLength}
          </span>
        </div>

        <p
          className={cx(
            "text-[11px] leading-relaxed",
            trimmed === "" ? "text-[var(--danger)]" : "text-faint",
          )}
        >
          {unchanged && trimmed !== "" ? "名称未修改" : hintText}
        </p>
      </div>
    </Modal>
  );
}

interface ConfirmDialogProps {
  title: string;
  /** 说明正文，可用多行 */
  message: ReactNode;
  /** 额外的注意点，用醒目样式的列表 */
  details?: string[];
  confirmText?: string;
  cancelText?: string;
  /** danger 用于删除等不可逆操作 */
  tone?: "danger" | "primary";
  icon?: IconName;
  busy?: boolean;
  /** 叠加在已有弹窗之上时使用更高层级，默认 40 */
  zIndex?: number;
  onCancel: () => void;
  onConfirm: () => void;
}

/** 确认弹窗：用于删除等需要二次确认的操作 */
export function ConfirmDialog({
  title,
  message,
  details,
  confirmText = "确认",
  cancelText = "取消",
  tone = "danger",
  icon = "alert",
  busy = false,
  zIndex,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  return (
    <Modal
      title={title}
      size="sm"
      zIndex={zIndex}
      onClose={() => !busy && onCancel()}
      dismissable={!busy}
      showClose={false}
      footer={
        <>
          <GlassButton size="sm" variant="ghost" onClick={onCancel} disabled={busy}>
            {cancelText}
          </GlassButton>
          <GlassButton
            size="sm"
            variant={tone === "danger" ? "danger" : "primary"}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? "处理中…" : confirmText}
          </GlassButton>
        </>
      }
    >
      <div className="flex gap-3">
        <span
          className={cx(
            "tile mt-0.5 h-9 w-9 shrink-0",
            tone === "danger" ? "text-[var(--danger)]" : "text-[var(--accent)]",
          )}
        >
          <Icon name={icon} size={17} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[12.5px] leading-relaxed text-dim">{message}</p>
          {details && details.length > 0 && (
            <ul className="mt-2 space-y-1">
              {details.map((item) => (
                <li key={item} className="flex gap-1.5 text-[11px] leading-relaxed text-faint">
                  <span className="shrink-0">·</span>
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** 图标操作按钮，用于行内操作 */
export function IconAction({
  icon,
  label,
  ...rest
}: { icon: IconName; label: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...rest}
      type="button"
      className={cx("btn btn-ghost btn-square btn-sm", rest.className)}
      title={label}
      aria-label={label}
    >
      <Icon name={icon} size={14} />
    </button>
  );
}

/**
 * 玻璃复选框。
 *
 * <p>外观由 index.css 的 .checkbox 统一绘制；这里补两件原生控件做不到的事：
 * 1. indeterminate（半选）—— React 没有对应属性，只能通过 ref 设置；
 * 2. 26×26 的点击热区 —— 原生 16px 方框在桌面端偏难点中。
 */
export function CheckBox({
  indeterminate = false,
  className,
  ...rest
}: { indeterminate?: boolean } & InputHTMLAttributes<HTMLInputElement>) {
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (ref.current) {
      ref.current.indeterminate = indeterminate;
    }
  }, [indeterminate]);

  return (
    <label className={cx("cb-hit", className)}>
      <input {...rest} ref={ref} type="checkbox" className="checkbox" />
    </label>
  );
}

/**
 * 玻璃开关。
 *
 * <p>用于筛选条这类紧凑场景：左侧文字 + 右侧拨动开关，
 * 与设置页的开关保持同一套尺寸与配色。
 */
export function Switch({
  checked,
  onChange,
  label,
  title,
  disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: ReactNode;
  title?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={title ?? (typeof label === "string" ? label : undefined)}
      title={title}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        "flex shrink-0 items-center gap-2 rounded-[9px] border px-2.5 py-[5px] text-[11.5px] transition-colors",
        checked
          ? "border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-[var(--accent-soft)] text-[var(--accent)]"
          : "border-line bg-[var(--card-bg-soft)] text-dim hover:text-ink",
        disabled && "pointer-events-none opacity-45",
      )}
    >
      <span className="whitespace-nowrap">{label}</span>
      <span
        className={cx(
          "relative h-[16px] w-[28px] shrink-0 rounded-full border transition-colors",
          checked
            ? "border-[color-mix(in_srgb,var(--accent)_60%,transparent)] bg-[var(--accent)]"
            : "border-line-strong bg-[var(--inset)]",
        )}
      >
        <span
          className={cx(
            "absolute top-1/2 h-[11px] w-[11px] -translate-y-1/2 rounded-full transition-all",
            checked
              ? "left-[14px] bg-[var(--accent-contrast)] shadow-[0_1px_2px_rgba(0,0,0,0.24)]"
              : "left-[2px] bg-[var(--text-faint)]",
          )}
        />
      </span>
    </button>
  );
}

/** 行内次级操作（文字 + 可选图标），children 可省略做成纯图标按钮 */
export function RowAction({
  icon,
  children,
  variant = "ghost",
  ...rest
}: {
  icon?: IconName;
  children?: ReactNode;
  variant?: "ghost" | "glass" | "primary" | "danger";
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <GlassButton {...rest} variant={variant} size="xs">
      {icon && <Icon name={icon} size={12} />}
      {children}
    </GlassButton>
  );
}
