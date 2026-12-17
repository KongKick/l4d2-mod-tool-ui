import { Icon } from "./Icon";
import { cx } from "../lib/cx";
import type { ConflictVpk } from "../api";

/**
 * 冲突文件弹窗左侧的 Mod 切换栏。
 *
 * <p>文本编辑弹窗与只读预览弹窗共用：几个 Mod 就有几项，点击即切换同一文件的另一份内容；
 * 可折叠成窄栏把横向空间让给编辑区/预览区；有未保存修改的 Mod 带琥珀色圆点。
 */
interface ConflictModSidebarProps {
  vpks: ConflictVpk[];
  selectedPath: string;
  /** 有未保存草稿的 VPK 路径列表；预览弹窗不传 */
  dirtyPaths?: readonly string[];
  /** 保存/替换进行中时禁止切换 */
  disabled?: boolean;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  onSelect: (path: string) => void;
}

export function ConflictModSidebar({
  vpks,
  selectedPath,
  dirtyPaths,
  disabled = false,
  collapsed,
  onCollapsedChange,
  onSelect,
}: ConflictModSidebarProps) {
  const currentIndex = Math.max(
    0,
    vpks.findIndex((vpk) => vpk.path === selectedPath),
  );
  const dirtySet = new Set(dirtyPaths ?? []);
  const currentDirty = dirtySet.has(selectedPath);

  return (
    <aside
      className={cx(
        "flex shrink-0 flex-col overflow-hidden rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)]",
        "transition-[width] duration-200 ease-out motion-reduce:transition-none",
        collapsed
          ? "w-10 items-center gap-2 px-1 py-1.5"
          : "w-[212px] gap-1 overflow-y-auto p-2",
      )}
      aria-label="冲突的 Mod 列表"
    >
      {collapsed ? (
        <>
          <button
            type="button"
            onClick={() => onCollapsedChange(false)}
            className="grid h-7 w-7 shrink-0 place-items-center rounded-[7px] text-faint transition-colors hover:bg-[var(--card-bg)] hover:text-ink"
            title="展开 Mod 列表"
            aria-label="展开 Mod 列表"
            aria-expanded={false}
          >
            <Icon name="chevron" size={13} />
          </button>
          <span className="font-mono text-[10px] text-faint">{vpks.length}</span>
          <span
            className="mt-0.5 text-[10px] font-semibold tracking-[0.12em] text-faint uppercase"
            style={{ writingMode: "vertical-rl" }}
          >
            冲突的 Mod
          </span>
          <span
            className={cx(
              "mt-auto grid h-6 w-6 shrink-0 place-items-center rounded-[6px] border font-mono text-[10px] font-semibold",
              currentDirty
                ? "border-[color-mix(in_srgb,var(--warn)_55%,transparent)] text-[var(--warn)]"
                : "border-[color-mix(in_srgb,var(--accent)_45%,transparent)] text-[var(--accent)]",
            )}
            title={`当前第 ${currentIndex + 1} 个，共 ${vpks.length} 个${currentDirty ? "，有未保存修改" : ""}`}
          >
            {currentIndex + 1}
          </span>
        </>
      ) : (
        <>
          <div className="flex items-center justify-between gap-1 px-1 pb-1">
            <span className="text-[10px] font-semibold tracking-[0.08em] text-faint uppercase">
              冲突的 Mod
            </span>
            <span className="flex shrink-0 items-center gap-1">
              <span className="font-mono text-[10px] text-faint">{vpks.length}</span>
              <button
                type="button"
                onClick={() => onCollapsedChange(true)}
                className="grid h-6 w-6 place-items-center rounded-[6px] text-faint transition-colors hover:bg-[var(--card-bg)] hover:text-ink"
                title="收起 Mod 列表"
                aria-label="收起 Mod 列表"
                aria-expanded
              >
                <Icon name="chevron" size={12} className="rotate-180" />
              </button>
            </span>
          </div>
          {vpks.map((vpk, index) => {
            const active = vpk.path === selectedPath;
            const hasDraft = dirtySet.has(vpk.path);
            return (
              <button
                key={vpk.path}
                type="button"
                disabled={disabled}
                onClick={() => onSelect(vpk.path)}
                className={cx(
                  "w-full rounded-[8px] border px-2 py-1.5 text-left transition-colors disabled:cursor-default",
                  active
                    ? "border-[color-mix(in_srgb,var(--accent)_55%,transparent)] bg-[var(--card-bg)]"
                    : "border-transparent hover:border-line hover:bg-[var(--card-bg-soft)]",
                  disabled && !active && "opacity-55",
                )}
                title={vpk.path}
                aria-pressed={active}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="w-[1.8em] shrink-0 text-right font-mono text-[9.5px] text-faint/70">
                    {index + 1}
                  </span>
                  <Icon
                    name="box"
                    size={11}
                    className={cx("shrink-0", active ? "text-[var(--accent)]" : "text-faint")}
                  />
                  <span
                    className={cx(
                      "min-w-0 flex-1 truncate text-[11.5px] font-medium",
                      active ? "text-ink" : "text-dim",
                    )}
                  >
                    {vpk.title || vpk.name}
                  </span>
                  {hasDraft && (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--warn)]"
                      title="有未保存的修改"
                      aria-label="有未保存的修改"
                    />
                  )}
                </span>
                <span className="mt-0.5 flex min-w-0 items-center gap-1.5 pl-[calc(1.8em+17px)]">
                  <span className="min-w-0 flex-1 truncate font-mono text-[9.5px] text-faint">
                    {vpk.name}
                  </span>
                  {vpk.location === "workshop" && (
                    <em className="shrink-0 text-[9px] not-italic text-[var(--violet)]">工坊</em>
                  )}
                </span>
              </button>
            );
          })}
        </>
      )}
    </aside>
  );
}