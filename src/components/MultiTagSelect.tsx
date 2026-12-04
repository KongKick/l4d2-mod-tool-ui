import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";
import { cx } from "../lib/cx";

interface Props {
  /** 全部可选标签（已由调用方排序） */
  options: string[];
  /** 当前已选标签 */
  selected: string[];
  onChange: (next: string[]) => void;
  /** 未选中任何项时的按钮文案 */
  placeholder?: string;
  /** 浮层标题 */
  title?: string;
  /** 触发器宽度；筛选条变挤时可调小 */
  width?: number;
}

const PANEL_WIDTH = 252;
const PANEL_MAX_HEIGHT = 320;
const EDGE_GAP = 8;

/**
 * 多选标签下拉。
 *
 * <p>替代原生 select：原生下拉无法多选、也无法套用毛玻璃材质，和白玻璃主题割裂。
 * 面板 portal 到 body，用 `.glass-raised` 绘制，点击外部 / Esc / 滚动都会关闭。
 *
 * <p>选择语义为「或」：命中任一已选标签即通过筛选，由调用方在过滤逻辑中实现。
 */
export function MultiTagSelect({
  options,
  selected,
  onChange,
  placeholder = "全部标签",
  title = "选择标签",
  width,
}: Props) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  const visibleOptions = useMemo(() => {
    const kw = query.trim().toLowerCase();
    if (!kw) return options;
    return options.filter((tag) => tag.toLowerCase().includes(kw));
  }, [options, query]);

  // 打开时先算位置，再聚焦搜索框：面板宽度固定，高度按实际内容限制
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
    searchRef.current?.focus();
  }, [open]);

  // 点击外部 / Esc / 外层滚动 / 缩放都关闭；面板自身滚动不算，否则滚轮翻标签会让浮层消失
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
    // 面板内滚动（选项列表 / 搜索框）不关闭：事件目标落在面板内时直接忽略
    const onScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onViewportChange);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onViewportChange);
    };
  }, [open]);

  // 关闭后清除搜索词，下次打开是完整列表
  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  function toggle(tag: string) {
    onChange(selected.includes(tag) ? selected.filter((t) => t !== tag) : [...selected, tag]);
  }

  const active = selected.length > 0;
  const triggerText = active
    ? selected.length === 1
      ? selected[0]
      : `已选 ${selected.length} 个标签`
    : placeholder;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={cx(
          "flex h-[30px] shrink-0 items-center gap-1.5 rounded-[9px] border px-2.5 text-[11.5px] transition-colors",
          active
            ? "border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-[var(--accent-soft)] text-[var(--accent)]"
            : "border-line bg-[var(--card-bg-soft)] text-dim hover:text-ink",
        )}
        style={width ? { width } : undefined}
      >
        <Icon name="tag" size={12} className="shrink-0 opacity-80" />
        <span className="min-w-0 flex-1 truncate text-left">{triggerText}</span>
        {active && (
          <span className="shrink-0 rounded-[4px] bg-[color-mix(in_srgb,var(--accent)_22%,transparent)] px-1 font-mono text-[10px] leading-[14px]">
            {selected.length}
          </span>
        )}
        <Icon
          name="chevron"
          size={12}
          className={cx("shrink-0 opacity-70 transition-transform", open && "rotate-90")}
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            role="listbox"
            aria-multiselectable="true"
            aria-label={title}
            className="glass-float fixed z-[46] flex flex-col rounded-[12px] p-1.5"
            style={{
              left: pos?.left ?? 0,
              top: pos?.top ?? 0,
              width: PANEL_WIDTH,
              maxHeight: PANEL_MAX_HEIGHT,
              visibility: pos ? "visible" : "hidden",
            }}
          >
            <div className="flex shrink-0 items-center gap-1.5 px-1 pb-1.5">
              <span className="text-[10px] font-semibold tracking-[0.08em] text-faint uppercase">
                {title}
              </span>
              <span className="flex-1" />
              {active && (
                <button
                  type="button"
                  className="rounded-[5px] px-1.5 py-0.5 text-[10.5px] text-faint transition-colors hover:bg-[var(--card-bg-soft)] hover:text-[var(--danger)]"
                  onClick={() => onChange([])}
                >
                  清空
                </button>
              )}
            </div>

            <div className="relative mb-1.5 shrink-0">
              <Icon
                name="search"
                size={11}
                className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-faint"
              />
              <input
                ref={searchRef}
                className="field h-[26px] border-[var(--border)] bg-[color-mix(in_srgb,var(--glass-hi)_22%,transparent)] pl-7 text-[11.5px]"
                placeholder="筛选标签…"
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
              />
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-0.5">
              {visibleOptions.length === 0 ? (
                <p className="px-2 py-4 text-center text-[11px] text-faint">没有匹配的标签</p>
              ) : (
                // 标签云：用可点胶囊代替多选框，选中态靠主题色填充与内高光表达
                <div className="flex flex-wrap gap-1.5 pb-1">
                  {visibleOptions.map((tag) => {
                    const checked = selected.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        role="option"
                        aria-selected={checked}
                        onClick={() => toggle(tag)}
                        className={cx(
                          "max-w-full shrink-0 truncate rounded-full border px-2.5 py-[3px] text-[11.5px] transition-all",
                          checked
                            ? "border-[color-mix(in_srgb,var(--accent)_62%,transparent)] bg-[color-mix(in_srgb,var(--accent)_16%,transparent)] font-medium text-[var(--accent)] shadow-[inset_0_1px_0_color-mix(in_srgb,var(--glass-hi)_70%,transparent)]"
                            : "border-[color-mix(in_srgb,var(--glass-hi)_55%,var(--border))] text-dim hover:border-[color-mix(in_srgb,var(--accent)_40%,transparent)] hover:bg-[color-mix(in_srgb,var(--accent)_10%,transparent)] hover:text-ink",
                        )}
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {active && (
              <p className="mt-1 shrink-0 border-t border-line px-1 pt-1.5 text-[10.5px] leading-relaxed text-faint">
                命中任一已选标签即显示
              </p>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
