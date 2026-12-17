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
/** 与 index.css 中 .select-popover 的退出动画时长保持一致 */
const CLOSE_MS = 130;

type Phase = "closed" | "open" | "closing";

interface PanelPos {
  left: number;
  top: number;
  placement: "down" | "up";
}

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
  const [phase, setPhase] = useState<Phase>("closed");
  const phaseRef = useRef<Phase>("closed");
  const timerRef = useRef<number | null>(null);
  const [query, setQuery] = useState("");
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

  const searching = query.trim().length > 0;
  const visibleOptions = useMemo(() => {
    const kw = query.trim().toLowerCase();
    if (!kw) return options;
    return options.filter((tag) => tag.toLowerCase().includes(kw));
  }, [options, query]);

  // 打开时先算位置，再聚焦搜索框：面板宽度固定，高度按实际内容限制
  useLayoutEffect(() => {
    if (phase !== "open") return;
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const height = Math.min(PANEL_MAX_HEIGHT, panelRef.current?.offsetHeight ?? PANEL_MAX_HEIGHT);
    const left = Math.min(
      Math.max(EDGE_GAP, rect.right - PANEL_WIDTH),
      Math.max(EDGE_GAP, window.innerWidth - PANEL_WIDTH - EDGE_GAP),
    );
    const below = rect.bottom + 6;
    const openUp = window.innerHeight - below < height + EDGE_GAP;
    setPos({
      left,
      top: openUp ? Math.max(EDGE_GAP, rect.top - height - 6) : below,
      placement: openUp ? "up" : "down",
    });
    searchRef.current?.focus();
  }, [phase]);

  // 点击外部 / Esc / 外层滚动 / 缩放都关闭；面板自身滚动不算，否则滚轮翻标签会让浮层消失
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
    // 面板内滚动（选项列表 / 搜索框）不关闭：事件目标落在面板内时直接忽略
    const onScroll = (event: Event) => {
      const target = event.target;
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

  // 完全关闭后再清除搜索词，避免收起动画期间列表突然跳回全部标签
  useEffect(() => {
    if (phase === "closed") setQuery("");
  }, [phase]);

  useEffect(
    () => () => {
      clearCloseTimer();
    },
    [],
  );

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
        onClick={() => (phaseRef.current === "open" ? closePanel() : openPanel())}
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
          className={cx("shrink-0 opacity-70 transition-transform duration-150", open && "rotate-90")}
        />
      </button>

      {phase !== "closed" &&
        createPortal(
          <div
            ref={panelRef}
            role="listbox"
            aria-multiselectable="true"
            aria-label={title}
            data-placement={pos?.placement ?? "down"}
            data-closing={phase === "closing" ? "true" : "false"}
            className="glass-float select-popover fixed z-[46] flex flex-col rounded-[12px] p-1.5"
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
                  {visibleOptions.map((tag, index) => {
                    const checked = selected.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        role="option"
                        aria-selected={checked}
                        onClick={() => toggle(tag)}
                        style={searching ? undefined : { animationDelay: `${12 + Math.min(index, 6) * 10}ms` }}
                        className={cx(
                          !searching && "select-popover-item",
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
