import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { GameDirHistoryEntry } from "../api";
import { Icon } from "./Icon";
import { cx } from "../lib/cx";

interface Props {
  /** 当前正在使用的游戏根目录 */
  currentPath: string | null;
  /** 无目录或配置未就绪时的展示文案 */
  label: string;
  /** 后端保存的游戏目录历史，组件内部只取最近 10 条 */
  entries: GameDirHistoryEntry[];
  /** 选择一条历史目录；返回是否切换成功 */
  onSelect: (path: string) => Promise<boolean>;
  /** 打开设置页同款完整历史弹窗 */
  onOpenHistory: () => void;
}

const PANEL_WIDTH = 460;
const PANEL_MAX_HEIGHT = 420;
const EDGE_GAP = 8;
const MAX_ITEMS = 10;

function normalizePath(path: string): string {
  return path.trim().replace(/[\\/]+$/, "").toLowerCase();
}

/** 路径太长时保留盘符/开头和最后的目录名，避免顶栏只看到一串相同的父目录 */
function shortenPath(path: string, maxLength = 40): string {
  if (path.length <= maxLength) return path;
  const headLength = 8;
  const tailLength = maxLength - headLength - 1;
  return `${path.slice(0, headLength)}…${path.slice(-tailLength)}`;
}

/** 历史弹层的主标题取最后一级目录，父目录放在第二行做区分 */
function lastSegment(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

function formatSelectedAt(timestamp: number | null | undefined): string {
  if (!timestamp) return "时间未知";
  const date = new Date(timestamp);
  const now = new Date();
  const time = date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) return `今天 ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return `昨天 ${time}`;
  }
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${time}`;
}

/**
 * 页面标题右侧的游戏目录快捷切换器。
 *
 * <p>顶栏只展示当前路径太浪费空间；这里把胶囊做成触发器，点开列出最近 10 条
 * 成功选择过的游戏根目录，选中后直接切目录，不需要再进设置。
 * 浮层用 portal + fixed 定位，避免被页面层的 overflow 或吸顶栏裁剪。
 */
export function GameDirQuickSwitch({
  currentPath,
  label,
  entries,
  onSelect,
  onOpenHistory,
}: Props) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  // pos 记录浮层定位与展开方向；openUp 决定缩放原点在底部还是顶部
  const [pos, setPos] = useState<{ left: number; top: number; openUp: boolean } | null>(null);
  const [selectingPath, setSelectingPath] = useState<string | null>(null);

  const recent = [...entries]
    .sort((a, b) => (b.selectedAt ?? 0) - (a.selectedAt ?? 0))
    .slice(0, MAX_ITEMS);
  const current = currentPath ? normalizePath(currentPath) : "";

  // 打开时按触发器右对齐；下方空间不够时向上展开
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
    setPos({
      left,
      top: openUp ? Math.max(EDGE_GAP, rect.top - height - 6) : below,
      openUp,
    });
  }, [open, recent.length]);

  // 点击外部 / Esc / 任意滚动 / 缩放都关闭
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

  async function choose(path: string) {
    if (selectingPath) return;
    if (currentPath && normalizePath(path) === current) {
      setOpen(false);
      return;
    }
    setSelectingPath(path);
    try {
      if (await onSelect(path)) setOpen(false);
    } catch {
      // 具体错误由父组件统一提示，浮层保留以便重试
    } finally {
      setSelectingPath(null);
    }
  }

  const disabled = !currentPath && recent.length === 0;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={currentPath ?? label}
        className={cx(
          "flex h-[30px] max-w-[320px] shrink-0 items-center gap-2 rounded-full border px-3 text-[11.5px] transition-colors duration-200",
          open
            ? "border-[color-mix(in_srgb,var(--accent)_38%,transparent)] bg-[var(--card-bg)] text-ink"
            : "border-line bg-[var(--card-bg-soft)] text-dim",
          disabled
            ? "cursor-default opacity-60"
            : !open && "hover:border-[color-mix(in_srgb,var(--accent)_32%,transparent)] hover:text-ink",
        )}
      >
        <Icon name="folder" size={13} className="shrink-0 text-faint" />
        <span className={cx("min-w-0 flex-1 truncate text-left", !currentPath && "text-faint")}>
          {currentPath ? shortenPath(currentPath) : label}
        </span>
        <Icon
          name="chevron"
          size={11}
          className={cx("shrink-0 opacity-65 transition-transform duration-200", open && "rotate-90")}
        />
      </button>

      {/* 浮层常驻挂载，由 data-open 驱动 CSS 过渡，收起时也能完整播放淡出缩放 */}
      {createPortal(
        <div
          ref={panelRef}
          role="listbox"
          aria-label="最近游戏目录"
          aria-hidden={!open || undefined}
          data-open={open ? "true" : "false"}
          data-placement={pos?.openUp ? "up" : "down"}
          className="game-dir-panel glass-float fixed z-[46] flex max-h-[420px] w-[460px] max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-[12px] p-1.5"
          style={{
            left: pos?.left ?? 0,
            top: pos?.top ?? 0,
          }}
        >
            <div className="flex shrink-0 items-center justify-between gap-2 px-2 pt-1 pb-1.5">
              <span className="text-[10px] font-semibold tracking-[0.08em] text-faint uppercase">
                最近游戏目录
              </span>
              <span className="text-[10px] text-faint">
                {recent.length > 0 ? `最近 ${recent.length} 条` : "暂无记录"}
              </span>
            </div>

            <div className="min-h-0 overflow-y-auto">
              {recent.length === 0 ? (
                <div className="px-4 py-7 text-center">
                  <span className="tile mx-auto mb-2 flex h-8 w-8 items-center justify-center text-faint">
                    <Icon name="clock" size={15} />
                  </span>
                  <p className="text-[12px] text-dim">还没有游戏目录历史</p>
                  <p className="mt-1 text-[10.5px] text-faint">
                    在设置中选择一次游戏根目录后，会自动记录在这里
                  </p>
                </div>
              ) : (
                recent.map((entry, index) => {
                  const isCurrent = normalizePath(entry.path) === current;
                  const isSelecting = selectingPath === entry.path;
                  return (
                    <button
                      key={entry.path}
                      type="button"
                      role="option"
                      aria-selected={isCurrent}
                      disabled={selectingPath !== null}
                      onClick={() => {
                        if (isCurrent) {
                          setOpen(false);
                          return;
                        }
                        void choose(entry.path);
                      }}
                      title={entry.path}
                      style={{ "--dir-delay": `${12 + Math.min(index, 6) * 10}ms` } as CSSProperties}
                      className={cx(
                        "game-dir-item flex w-full items-start gap-2 rounded-[8px] px-2.5 py-2 text-left transition-colors",
                        isCurrent
                          ? "bg-[color-mix(in_srgb,var(--accent)_10%,transparent)] text-ink"
                          : "text-dim hover:bg-[color-mix(in_srgb,var(--accent)_8%,transparent)] hover:text-ink",
                        selectingPath !== null && !isSelecting && "opacity-55",
                      )}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 items-center gap-2">
                          <span className="truncate text-[12px] font-medium text-ink">
                            {lastSegment(entry.path)}
                          </span>
                          <span className="shrink-0 text-[10px] text-faint">
                            {formatSelectedAt(entry.selectedAt)}
                          </span>
                        </span>
                        <span
                          className="mt-0.5 block truncate font-mono text-[10px] leading-relaxed text-faint"
                          title={entry.path}
                        >
                          {entry.path}
                        </span>
                      </span>
                      {isCurrent ? (
                        <span className="badge badge-accent mt-0.5 shrink-0">当前</span>
                      ) : isSelecting ? (
                        <span className="mt-0.5 shrink-0 text-[10px] text-[var(--accent)]">
                          切换中…
                        </span>
                      ) : null}
                    </button>
                  );
                })
              )}
            </div>

            {recent.length > 0 && (
              <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line px-2.5 pt-1.5 pb-0.5 text-[10px] text-faint">
                <span>点击目录即可切换；最多展示最近 {MAX_ITEMS} 条</span>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpenHistory();
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded-[6px] border border-line px-1.5 py-1 text-[10px] text-faint transition-colors hover:border-[color-mix(in_srgb,var(--accent)_32%,transparent)] hover:text-ink"
                  title="查看完整游戏目录历史"
                  aria-haspopup="dialog"
                  aria-label="查看完整游戏目录历史"
                >
                  <Icon name="clock" size={11} />
                  全部历史
                </button>
              </div>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
