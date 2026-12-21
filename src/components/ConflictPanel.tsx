import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type TransitionEvent,
} from "react";
import { getConflicts, type ConflictGroup, type ConflictResult } from "../api";
import { Icon } from "./Icon";
import { GlassButton } from "./GlassButton";
import { ConflictFileTree } from "./ConflictFileTree";
import { ConflictModsDialog } from "./ConflictModsDialog";
import { ConflictFilePreviewDialog } from "./ConflictFilePreviewDialog";
import { ConflictTextDialog } from "./ConflictTextDialog";
import { HighlightText } from "./HighlightText";
import { EmptyState, Panel, PanelHeader, Segmented } from "./ui";
import { cx } from "../lib/cx";
import { writeClipboardText } from "../lib/clipboard";
import { useActiveRefresh } from "../lib/useActiveRefresh";
import { conflictOpenActionTitle, conflictPreviewKind, fileKind } from "../lib/vpkFileKind";

interface Props {
  onNotify: (msg: string) => void;
  /** 页面是否可见：页面常驻缓存，切回时需要重新检测，避免扫描数停在旧值 */
  active?: boolean;
}

type Severity = "all" | "critical" | "warning" | "info";

/** 展开区的展示形态：逐条路径 / 按目录层级 */
type ViewMode = "list" | "tree";

const SEVERITY_LABEL: Record<string, string> = {
  critical: "严重",
  warning: "警告",
  info: "一般",
};

/** 冲突级别对应的头部说明：切换筛选时同步更新，文案按级别给出处理建议 */
const FILTER_HINT: Record<Severity, string> = {
  all: "同一文件被多个 Mod 提供时只有加载顺序靠后的生效；严重级冲突通常是地图、missions、scripts 等。",
  critical: "这类冲突容易造成游戏闪退，建议优先排查并尽快处理。",
  warning: "这类冲突可能引起功能异常，或出现贴图、模型与界面显示错误。",
  info: "这类冲突影响相对较小，通常不会妨碍正常游玩。",
};

/** 冲突组搜索：在 Mod 名称、VPK 文件名、冲突文件与目录路径中做忽略大小写的多关键词匹配 */
function matchesConflictQuery(group: ConflictGroup, terms: string[]): boolean {
  if (terms.length === 0) return true;
  const haystack = [
    ...group.vpkFiles.flatMap((vpk) => [vpk.title, vpk.name]),
    ...group.files,
  ]
    .join("\n")
    .toLowerCase()
    .replace(/\\/g, "/");
  return terms.every((term) => haystack.includes(term));
}

/** 严重级别对应的左侧强调色与徽章 */
const SEVERITY_STYLE: Record<string, { border: string; badge: string; text: string }> = {
  critical: {
    border: "border-l-[color-mix(in_srgb,var(--danger)_70%,transparent)]",
    badge: "badge-danger",
    text: "text-[var(--danger)]",
  },
  warning: {
    border: "border-l-[color-mix(in_srgb,var(--warn)_70%,transparent)]",
    badge: "badge-warn",
    text: "text-[var(--warn)]",
  },
  info: {
    border: "border-l-[color-mix(in_srgb,var(--info)_60%,transparent)]",
    badge: "badge-accent",
    text: "text-[var(--info)]",
  },
};

/** 折叠行里预览几个冲突文件：够看出冲突范围，又不至于把每行撑太高 */
const PREVIEW_COUNT = 2;

/** 折叠行里预览几个 Mod：超出后出现「查看全部 Mod」入口 */
const PREVIEW_MOD_COUNT = 3;

/** 展开区收起过渡的兜底卸载时长：略长于 index.css 中 0.3s 的高度过渡，防止 transitionend 丢失 */
const EXPAND_FALLBACK_MS = 360;

/** 展开区状态：收起后不保留 DOM，过渡期间保留内容播放动画 */
type ExpandStatus = "closed" | "entering" | "open" | "leaving";

/**
 * 冲突组详情展开区：0fr ↔ 1fr 高度过渡 + 内容淡入下滑，收起动画结束后再卸载内容。
 *
 * <p>只负责展开/收起的渐进过渡，不改变内容本身的滚动与交互；
 * 快速连续点击时会在当前高度折返，不会闪回 0 高度或锁住下一次点击。
 */
function ExpandRegion({ open, children }: { open: boolean; children: ReactNode }) {
  const [status, setStatus] = useState<ExpandStatus>(open ? "entering" : "closed");
  const prevOpenRef = useRef(open);

  // 跟随父级的展开状态切换：展开走 entering（下一帧再过渡到 open），收起走 leaving
  useEffect(() => {
    if (prevOpenRef.current === open) return;
    prevOpenRef.current = open;
    setStatus((previous) => {
      if (open) {
        // 收起途中重新展开：直接回到 open，从当前高度平滑折返
        if (previous === "leaving") return "open";
        if (previous === "closed") return "entering";
        return previous;
      }
      if (previous === "open" || previous === "entering") return "leaving";
      return previous;
    });
  }, [open]);

  // 新展开时先以 0fr 渲染一帧，再切到 open，保证高度过渡从收起态开始
  useEffect(() => {
    if (status !== "entering") return;
    let secondFrame = 0;
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => setStatus("open"));
    });
    return () => {
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
    };
  }, [status]);

  // 收起兜底：transitionend 未触发（或被中断）时也把内容卸载掉
  useEffect(() => {
    if (status !== "leaving") return;
    const reduced = document.documentElement.dataset.motion === "reduced";
    const timer = window.setTimeout(
      () => setStatus("closed"),
      reduced ? 0 : EXPAND_FALLBACK_MS,
    );
    return () => window.clearTimeout(timer);
  }, [status]);

  const handleTransitionEnd = (event: TransitionEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.propertyName !== "grid-template-rows") return;
    if (status === "leaving") setStatus("closed");
  };

  if (status === "closed") return null;
  const expanded = status === "open";
  return (
    <div
      className={cx("expand-region", expanded && "expand-region-open")}
      onTransitionEnd={handleTransitionEnd}
      aria-hidden={!expanded || undefined}
      data-state={status}
    >
      <div className="expand-region-inner">
        <div className="expand-region-content">{children}</div>
      </div>
    </div>
  );
}

export function ConflictPanel({ onNotify, active = true }: Props) {
  const [result, setResult] = useState<ConflictResult | null>(null);
  const [running, setRunning] = useState(false);
  const [filter, setFilter] = useState<Severity>("all");
  // 搜索关键词：匹配 Mod 名称、VPK 文件名、冲突文件全路径（同时覆盖文件名与目录名）
  const [search, setSearch] = useState("");
  // 允许多组同时展开：对比不同冲突范围时不用来回收起
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  // 展开区的形态：列表便于逐条核对，树形便于看目录聚集情况
  const [viewMode, setViewMode] = useState<ViewMode>("list");
  // 全部 Mod 弹窗：记录当前查看的冲突组
  const [modsGroup, setModsGroup] = useState<ConflictGroup | null>(null);
  // 文件弹窗：文本走可编辑弹窗，其余格式走复用 VPK 浏览预览组件的只读预览弹窗
  const [fileTarget, setFileTarget] = useState<{ group: ConflictGroup; file: string } | null>(null);

  const run = useCallback(async () => {
    setRunning(true);
    try {
      const data = await getConflicts();
      setResult(data);
      setExpanded(new Set());
      // 重新检测后旧分组已失效，关闭可能残留的弹窗
      setModsGroup(null);
      setFileTarget(null);
    } catch (e) {
      onNotify("冲突检测失败：" + (e instanceof Error ? e.message : String(e)));
      setResult({ totalConflicts: 0, scannedVpks: 0, conflictGroups: [] });
    } finally {
      setRunning(false);
    }
  }, [onNotify]);

  useEffect(() => {
    run();
  }, [run]);

  // 页面常驻缓存：从其他页面切回时重新检测，让「扫描 N 个 VPK」跟随当前的 Mod 启用情况
  useActiveRefresh(active, () => void run());

  const searchTerms = search.trim().toLowerCase().replace(/\\/g, "/").split(/\s+/).filter(Boolean);
  const searchedGroups = (result?.conflictGroups ?? []).filter((g) =>
    matchesConflictQuery(g, searchTerms),
  );
  const groups = searchedGroups.filter(
    (g) => filter === "all" || g.severity === filter,
  );
  const counts = {
    critical: searchedGroups.filter((g) => g.severity === "critical").length,
    warning: searchedGroups.filter((g) => g.severity === "warning").length,
    info: searchedGroups.filter((g) => g.severity === "info").length,
  };
  const searching = searchTerms.length > 0;
  const allOpen = groups.length > 0 && groups.every((g) => expanded.has(groupKey(g)));

  function groupKey(group: ConflictGroup): string {
    return group.vpkFiles.map((v) => v.path).join("|");
  }

  function toggle(key: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleAll() {
    setExpanded(allOpen ? new Set() : new Set(groups.map(groupKey)));
  }

  /** 复制整组冲突文件路径：排查时可以直接粘到搜索或脚本里 */
  async function copyFiles(group: ConflictGroup) {
    try {
      await writeClipboardText(group.files.join("\n"));
      onNotify(`已复制 ${group.files.length} 条冲突文件路径`);
    } catch (e) {
      onNotify("复制失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** 复制涉及冲突的 VPK 完整路径：方便定位到具体的 Mod 文件 */
  async function copyVpkPaths(group: ConflictGroup) {
    try {
      await writeClipboardText(group.vpkFiles.map((v) => v.path).join("\n"));
      onNotify(`已复制 ${group.vpkFiles.length} 条 Mod 路径`);
    } catch (e) {
      onNotify("复制失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  return (
    <Panel className="h-full">
      <PanelHeader
        title="冲突检测"
        meta={
          result && (
            <span>
              扫描 {result.scannedVpks} 个 VPK · {result.totalConflicts} 组冲突
            </span>
          )
        }
        hint={
          <span
            className="min-w-0 text-[11px] leading-relaxed text-faint"
            title={FILTER_HINT[filter]}
          >
            {FILTER_HINT[filter]}
          </span>
        }
        actions={
          <GlassButton size="sm" onClick={run} disabled={running}>
            <Icon name="refresh" size={13} />
            {running ? "检测中…" : "重新检测"}
          </GlassButton>
        }
      />

      {/* 搜索 + 级别筛选 + 展示形态：布局参考下载管理页，搜索框在左并占满剩余宽度 */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        {/* 搜索框占满剩余宽度；超宽窗口（2xl）封顶，避免输入条被拉得过长 */}
        <div className="relative min-w-[220px] flex-1 2xl:max-w-[560px]">
          <Icon
            name="search"
            size={13}
            className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint"
          />
          <input
            className={cx("field pl-8", search ? "pr-8" : "pr-3")}
            value={search}
            onChange={(e) => setSearch(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setSearch("");
            }}
            placeholder="搜索 Mod、文件名或目录…"
            aria-label="搜索冲突 Mod、文件名或目录"
            title="支持搜索冲突 Mod 名称、VPK 文件名、冲突文件路径或目录名"
          />
          {search && (
            <button
              type="button"
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded-[5px] p-0.5 text-faint transition-colors hover:text-ink"
              title="清空搜索"
              aria-label="清空搜索"
              onClick={() => setSearch("")}
            >
              <Icon name="close" size={12} />
            </button>
          )}
        </div>
        <Segmented
          variant="soft"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: "全部" },
            { value: "critical", label: `严重 ${counts.critical}` },
            { value: "warning", label: `警告 ${counts.warning}` },
            { value: "info", label: `一般 ${counts.info}` },
          ]}
        />
        {/* 展示形态切换：只影响展开区，两个视图共用同一份数据与折叠状态 */}
        <Segmented
          variant="soft"
          value={viewMode}
          onChange={setViewMode}
          options={[
            { value: "list", label: "列表" },
            { value: "tree", label: "树形" },
          ]}
        />
        <GlassButton size="xs" variant="ghost" onClick={toggleAll} disabled={groups.length === 0}>
          {allOpen ? "收起全部" : "展开全部"}
        </GlassButton>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-3">
        {running && !result && (
          <div className="space-y-2">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="glass-soft space-y-2 px-4 py-3.5">
                <span className="skeleton w-[46%]" />
                <span className="skeleton h-2 w-[68%]" />
              </div>
            ))}
          </div>
        )}

        {result && groups.length === 0 && (
          <EmptyState
            icon="shield"
            title={
              result.totalConflicts === 0
                ? "没有检测到冲突"
                : searching && searchedGroups.length === 0
                  ? "没有找到匹配的冲突"
                  : searching
                    ? "当前筛选下没有匹配的冲突"
                    : "当前筛选下没有冲突"
            }
            desc={
              result.totalConflicts === 0
                ? "当前 Mod 组合很干净，没有被多个 Mod 重复提供的文件。"
                : searching && searchedGroups.length === 0
                  ? "换个关键词试试，支持搜索 Mod 名称、VPK 文件名、冲突文件与目录名。"
                  : searching
                    ? "切换到「全部」或更换冲突级别查看匹配结果。"
                    : "切换到「全部」查看其他严重级别的冲突。"
            }
          />
        )}

        <div className="space-y-1.5">
          {groups.map((group) => {
            const key = groupKey(group);
            const open = expanded.has(key);
            const style = SEVERITY_STYLE[group.severity] ?? SEVERITY_STYLE.info;
            const previewFiles = group.files.slice(0, PREVIEW_COUNT);
            return (
              <div
                key={key}
                className={cx(
                  "conflict-group overflow-hidden rounded-[var(--radius)] border border-l-[3px] border-line bg-[var(--card-bg-soft)]",
                  style.border,
                  open && "bg-[var(--card-bg)]",
                )}
                data-open={open ? "true" : "false"}
              >
                {/* 行内拆成独立按钮：主区域展开文件，右侧单独查看全部 Mod，
                    避免 button 嵌套导致点击区域与键盘操作互相干扰。
                    悬停高亮放在整行容器上，保证覆盖主区域、按钮与箭头 */}
                <div className="flex w-full items-center transition-colors hover:bg-[var(--card-bg)]">
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-3 px-4 py-2.5 text-left"
                    onClick={() => toggle(key)}
                    title={open ? "收起文件列表" : "展开查看全部冲突文件"}
                    aria-expanded={open}
                  >
                    <span className={cx("badge shrink-0", style.badge)}>
                      {SEVERITY_LABEL[group.severity] ?? group.severity}
                    </span>
                    <span className="min-w-0 flex-1">
                      {/* 第一行：冲突规模 + 涉及的 Mod */}
                      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                        <span className={cx("shrink-0 text-[11.5px] font-semibold", style.text)}>
                          {group.fileCount} 个文件冲突
                        </span>
                        <span className="shrink-0 text-[10.5px] text-faint">
                          {group.vpkFiles.length} 个 Mod
                        </span>
                        {group.vpkFiles.slice(0, PREVIEW_MOD_COUNT).map((vpk) => (
                          <span
                            key={vpk.path}
                            className="inline-flex min-w-0 max-w-[168px] items-center gap-1 rounded-[6px] border border-line bg-[var(--inset)] px-1.5 py-0.5"
                            title={vpk.path}
                          >
                            <span className="truncate text-[10.5px] text-dim">
                              <HighlightText text={vpk.title || vpk.name} terms={searchTerms} />
                            </span>
                            {vpk.location === "workshop" && (
                              <em className="shrink-0 text-[9px] not-italic text-[var(--violet)]">工坊</em>
                            )}
                          </span>
                        ))}
                        {group.vpkFiles.length > PREVIEW_MOD_COUNT && (
                          <span className="shrink-0 font-mono text-[10.5px] text-faint">
                            +{group.vpkFiles.length - PREVIEW_MOD_COUNT}
                          </span>
                        )}
                      </span>
                      {/* 第二行：折叠时也能看到具体是哪些文件，不用逐组展开 */}
                      {group.files.length > 0 && (
                        <span className="mt-0.5 flex min-w-0 items-baseline gap-1.5">
                          <span className="truncate font-mono text-[10.5px] text-faint" title={group.files.join("\n")}>
                            {previewFiles.map((file, index) => (
                              <span key={file}>
                                {index > 0 ? "  ·  " : ""}
                                <HighlightText text={file} terms={searchTerms} />
                              </span>
                            ))}
                          </span>
                          {group.fileCount > PREVIEW_COUNT && (
                            <span className="shrink-0 font-mono text-[10.5px] text-faint/70">
                              等 {group.fileCount} 个
                            </span>
                          )}
                        </span>
                      )}
                    </span>
                  </button>
                  {/* 所有冲突组都提供完整 Mod 清单入口：2~3 个时与行内预览重复，
                      但能直接看到完整文件名与路径，行为保持一致 */}
                  <GlassButton
                    size="xs"
                    variant="ghost"
                    className="mr-1 shrink-0 whitespace-nowrap"
                    onClick={() => setModsGroup(group)}
                    title={`查看全部 ${group.vpkFiles.length} 个 Mod`}
                  >
                    查看全部 Mod
                  </GlassButton>
                  <button
                    type="button"
                    className="shrink-0 py-2.5 pr-3 pl-1 text-faint transition-colors hover:text-ink"
                    onClick={() => toggle(key)}
                    title={open ? "收起文件列表" : "展开查看全部冲突文件"}
                    aria-label={open ? "收起文件列表" : "展开文件列表"}
                    aria-expanded={open}
                  >
                    <Icon
                      name="chevron"
                      size={13}
                      className={cx("transition-transform duration-300", open && "rotate-90")}
                    />
                  </button>
                </div>

                <ExpandRegion open={open}>
                  <div className="border-t border-line bg-[var(--inset)]">
                    {/* 展开区头部：总数 + 复制入口，长列表也能一眼看清规模 */}
                    <div className="flex flex-wrap items-center gap-2 border-b border-[color-mix(in_srgb,var(--border)_70%,transparent)] px-4 py-1.5">
                      <span className="text-[10.5px] font-semibold text-dim">
                        共 {group.fileCount} 个冲突文件
                      </span>
                      <span className="text-[10px] text-faint">
                        {group.vpkFiles.length} 个 Mod 提供同名文件，加载顺序靠后的生效
                      </span>
                      <div className="ml-auto flex items-center gap-1">
                        <GlassButton size="xs" variant="ghost" onClick={() => copyFiles(group)}>
                          复制文件列表
                        </GlassButton>
                        <GlassButton size="xs" variant="ghost" onClick={() => copyVpkPaths(group)}>
                          复制 Mod 路径
                        </GlassButton>
                      </div>
                    </div>
                    {/* 两种形态共用同一个容器：切换时不会重新计算树或丢失滚动位置 */}
                    {viewMode === "tree" ? (
                      <ConflictFileTree
                        files={group.files}
                        highlightTerms={searchTerms}
                        onOpenFile={(file) => setFileTarget({ group, file })}
                      />
                    ) : (
                      <ol className="max-h-[320px] overflow-auto px-4 py-1">
                        {group.files.map((file, index) => {
                          const kind = fileKind(file);
                          return (
                            <li
                              key={file}
                              className="flex gap-2.5 border-b border-dashed border-[color-mix(in_srgb,var(--border)_60%,transparent)] py-1 last:border-0"
                            >
                              <span className="w-[2.4em] shrink-0 text-right font-mono text-[10px] leading-[1.6] text-faint/70">
                                {index + 1}
                              </span>
                              {/* 类型标签与树形视图同源，切换视图时标签保持一致 */}
                              {kind && (
                                <span className={cx("chip mt-px shrink-0 text-[9.5px]", kind.className)}>
                                  {kind.label}
                                </span>
                              )}
                              <span className="min-w-0 flex-1 font-mono text-[11px] leading-[1.6] break-all text-dim">
                                <HighlightText text={file} terms={searchTerms} />
                              </span>
                              {/* 所有文件都可打开：文本可编辑保存，模型/贴图/音频等复用 VPK 浏览页的预览能力 */}
                              <GlassButton
                                size="xs"
                                variant="ghost"
                                className="conflict-open-action shrink-0 self-center"
                                title={conflictOpenActionTitle(file)}
                                onClick={() => setFileTarget({ group, file })}
                              >
                                <Icon
                                  name={conflictPreviewKind(file) === "text" ? "code" : "box"}
                                  size={10}
                                />
                                打开
                              </GlassButton>
                            </li>
                          );
                        })}
                      </ol>
                    )}
                    {group.filesTruncated && (
                      <p className="px-4 pb-2 text-[10.5px] text-faint">
                        … 仅展示前 {group.files.length} 个文件
                      </p>
                    )}
                  </div>
                </ExpandRegion>
              </div>
            );
          })}
        </div>
      </div>

      {/* 文件弹窗：左侧切换冲突组内的 Mod；文本复用可编辑 CodeEditor，其他格式复用 VPK 预览组件 */}
      {fileTarget &&
        (conflictPreviewKind(fileTarget.file) === "text" ? (
          <ConflictTextDialog
            group={fileTarget.group}
            file={fileTarget.file}
            onClose={() => setFileTarget(null)}
            onNotify={onNotify}
          />
        ) : (
          <ConflictFilePreviewDialog
            group={fileTarget.group}
            file={fileTarget.file}
            onClose={() => setFileTarget(null)}
            onNotify={onNotify}
          />
        ))}

      {/* 全部 Mod 弹窗：折叠行只预览 3 个，这里展示该冲突组涉及的全部 VPK */}
      {modsGroup && (
        <ConflictModsDialog
          group={modsGroup}
          highlightTerms={searchTerms}
          onClose={() => setModsGroup(null)}
          onNotify={onNotify}
          onChanged={() => {
            // 禁用/转移会改变冲突构成：先关闭弹窗，再重新检测
            setModsGroup(null);
            void run();
          }}
        />
      )}
    </Panel>
  );
}
