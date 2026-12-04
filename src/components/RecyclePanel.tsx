import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  emptyRecycle,
  formatSize,
  listRecycle,
  planRecycleRestore,
  purgeRecycle,
  restoreRecycle,
  type RecycleConflictStrategy,
  type RecycleItem,
  type RecycleKind,
  type RecycleRestorePlan,
} from "../api";
import { Icon } from "./Icon";
import { GlassButton } from "./GlassButton";
import { useHoverCard, type HoverCardContent } from "./HoverCard";
import {
  CheckBox,
  ConfirmDialog,
  EmptyState,
  Modal,
  ModalField,
  Panel,
  PanelHeader,
  RowAction,
  Segmented,
} from "./ui";
import { cx } from "../lib/cx";
import { useMarqueeSelect } from "../lib/useMarqueeSelect";
import { useUiPrefs } from "../lib/uiPrefs";

interface Props {
  onNotify: (msg: string) => void;
  /** 恢复完成后通知外层刷新 Mod 列表 */
  onRestored: () => void;
}

/** 类型徽章与文案 */
const KIND_LABEL: Record<RecycleKind, string> = {
  mod: "Mod",
  snapshot: "快照",
  backup: "备份",
};

const KIND_CLASS: Record<RecycleKind, string> = {
  mod: "badge",
  snapshot: "badge badge-violet",
  backup: "badge badge-warn",
};

/** 原位置文案 */
const LOCATION_LABEL: Record<string, string> = {
  root: "addons 根目录",
  disabled: "disabled 目录",
  workshop: "创意工坊",
};

/** 冲突策略选项 */
const STRATEGY_OPTIONS: { value: RecycleConflictStrategy; label: string; hint: string }[] = [
  { value: "skip", label: "跳过冲突项", hint: "只恢复不冲突的条目" },
  { value: "overwrite", label: "覆盖同名文件", hint: "删除目标位置的同名文件后恢复" },
  { value: "rename", label: "改名后恢复", hint: "自动追加 (1)、(2) 避免冲突" },
];

/** 把 ISO 时间转成易读文案 */
function formatTime(value: string): string {
  if (!value) return "—";
  const text = value.replace("T", " ");
  return text.length > 16 ? text.slice(0, 16) : text;
}

/** 名称单元格悬浮卡片内容：类型、原名、原位置、大小、删除时间、完整路径 */
function recycleCardContent(item: RecycleItem): HoverCardContent {
  const location =
    item.kind === "mod"
      ? (LOCATION_LABEL[item.originalLocation ?? ""] ?? item.originalLocation ?? "—")
      : "快照目录";
  return {
    icon: item.kind === "snapshot" ? "layers" : "trash",
    title: item.title,
    subtitle: item.originalName !== item.title ? item.originalName : undefined,
    rows: [
      { label: "类型", value: KIND_LABEL[item.kind] ?? item.kind },
      { label: "原位置", value: location },
      { label: "大小", value: formatSize(item.sizeBytes) },
      { label: "删除时间", value: formatTime(item.deletedAt) },
      ...(item.corrupt ? [{ label: "状态", value: item.error ?? "条目已损坏" }] : []),
    ],
    footer: item.originalPath,
  };
}

export function RecyclePanel({ onNotify, onRestored }: Props) {
  const [items, setItems] = useState<RecycleItem[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [kindFilter, setKindFilter] = useState<"" | RecycleKind>("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  // 表格滚动容器：既是框选的定位父级，也是事件源
  const scrollRef = useRef<HTMLDivElement>(null);
  // 与 Mod 库共用「显示勾选框」偏好：关闭后仍可框选，只是不渲染勾选列
  const [prefs] = useUiPrefs();
  const showSelection = prefs.showSelection;
  // 名称单元格悬浮卡片：与 Mod 库共用同一套毛玻璃组件
  const nameCard = useHoverCard();

  // 恢复流程：先 plan，再按冲突情况弹窗
  const [restoreTargets, setRestoreTargets] = useState<string[]>([]);
  const [plan, setPlan] = useState<RecycleRestorePlan | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [strategy, setStrategy] = useState<RecycleConflictStrategy>("skip");
  const [customRoot, setCustomRoot] = useState<string | null>(null);
  const [restoreOpen, setRestoreOpen] = useState(false);

  // 彻底删除 / 清空确认
  const [purgeTargets, setPurgeTargets] = useState<string[]>([]);
  const [emptyConfirm, setEmptyConfirm] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setItems(await listRecycle(kindFilter === "" ? undefined : kindFilter));
    } catch (e) {
      onNotify("读取回收站失败：" + (e instanceof Error ? e.message : String(e)));
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [kindFilter, onNotify]);

  useEffect(() => {
    void load();
  }, [load]);

  // 筛选或刷新后清理已不存在的选中项
  const filtered = items ?? [];
  useEffect(() => {
    setSelected((prev) => {
      const alive = new Set(filtered.map((item) => item.id));
      const next = new Set([...prev].filter((id) => alive.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [filtered]);

  const totals = useMemo(() => {
    const bytes = filtered.reduce((sum, item) => sum + (item.sizeBytes || 0), 0);
    return { count: filtered.length, bytes };
  }, [filtered]);

  const allSelected = filtered.length > 0 && filtered.every((item) => selected.has(item.id));

  // 与 Mod 库同一套交互：空白拖拽框选、Shift 连选、Ctrl 反选、Esc 还原
  const marquee = useMarqueeSelect({
    containerRef: scrollRef,
    rowSelector: "tbody tr[data-row-key]",
    orderedKeys: filtered.map((item) => item.id),
    selected,
    onChange: setSelected,
    enabled: true,
  });

  function toggleSelect(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAll() {
    setSelected(allSelected ? new Set() : new Set(filtered.map((item) => item.id)));
  }

  /** 打开恢复流程：先算计划，再决定是否提示冲突 */
  async function startRestore(ids: string[]) {
    if (ids.length === 0) return;
    setPlanLoading(true);
    setRestoreTargets(ids);
    setPlan(null);
    setStrategy("skip");
    setCustomRoot(null);
    setRestoreOpen(true);
    try {
      setPlan(await planRecycleRestore(ids));
    } catch (e) {
      onNotify("恢复预检失败：" + (e instanceof Error ? e.message : String(e)));
      setRestoreOpen(false);
    } finally {
      setPlanLoading(false);
    }
  }

  /** 重新预检（切换自定义目录后调用） */
  async function refreshPlan(targetRoot: string | null) {
    if (restoreTargets.length === 0) return;
    setPlanLoading(true);
    try {
      setPlan(await planRecycleRestore(restoreTargets, targetRoot));
    } catch (e) {
      onNotify("恢复预检失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setPlanLoading(false);
    }
  }

  /** 选择自定义恢复目录 */
  async function chooseRestoreRoot() {
    if (!("__TAURI_INTERNALS__" in window)) {
      onNotify("当前在浏览器页面中，请用桌面应用选择目录");
      return;
    }
    const picked = await open({
      directory: true,
      multiple: false,
      title: "选择恢复目录（Mod 会按原位置放到该目录下）",
    });
    if (!picked || typeof picked !== "string") return;
    setCustomRoot(picked);
    await refreshPlan(picked);
  }

  async function confirmRestore() {
    if (restoreTargets.length === 0) return;
    setBusy(true);
    try {
      const result = await restoreRecycle(restoreTargets, strategy, customRoot);
      const parts = [`恢复 ${result.restored}`];
      if (result.skipped > 0) parts.push(`跳过 ${result.skipped}`);
      if (result.failed > 0) parts.push(`失败 ${result.failed}`);
      onNotify("回收站恢复：" + parts.join(" · "));
      setRestoreOpen(false);
      setSelected(new Set());
      await load();
      if (result.restored > 0) onRestored();
    } catch (e) {
      onNotify("恢复失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  }

  async function confirmPurge() {
    if (purgeTargets.length === 0) return;
    setBusy(true);
    try {
      const removed = await purgeRecycle(purgeTargets);
      onNotify(`已彻底删除 ${removed} 项`);
      setPurgeTargets([]);
      setSelected(new Set());
      await load();
    } catch (e) {
      onNotify("彻底删除失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  }

  async function confirmEmpty() {
    setBusy(true);
    try {
      const removed = await emptyRecycle();
      onNotify(`回收站已清空，删除 ${removed} 项`);
      setEmptyConfirm(false);
      setSelected(new Set());
      await load();
    } catch (e) {
      onNotify("清空失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel className="relative h-full">
      <PanelHeader
        title="回收站"
        meta={
          items && (
            <span className="flex h-[18px] items-center gap-2.5 whitespace-nowrap">
              <span>共 {totals.count} 项</span>
              <span className="text-faint/60">|</span>
              <span>占用 {formatSize(totals.bytes)}</span>
              {selected.size > 0 && (
                <span className="text-[var(--accent)]">已选 {selected.size}</span>
              )}
            </span>
          )
        }
        actions={
          <>
            {loading && (
              <span className="mr-1 flex items-center gap-1.5 text-[11px] text-faint">
                <Icon name="refresh" size={12} className="animate-spin" />
                读取中
              </span>
            )}
            <GlassButton
              size="sm"
              onClick={() => startRestore([...selected])}
              disabled={selected.size === 0 || busy}
            >
              <Icon name="refresh" size={13} />
              恢复所选
            </GlassButton>
            <GlassButton
              size="sm"
              onClick={() => setPurgeTargets([...selected])}
              disabled={selected.size === 0 || busy}
            >
              <Icon name="trash" size={13} />
              彻底删除
            </GlassButton>
            <GlassButton
              size="sm"
              onClick={() => setEmptyConfirm(true)}
              disabled={filtered.length === 0 || busy}
            >
              清空回收站
            </GlassButton>
            <GlassButton size="sm" onClick={() => void load()} disabled={loading}>
              <Icon name="refresh" size={13} />
              刷新
            </GlassButton>
          </>
        }
      />

      {/* 筛选条 */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        <Segmented
          value={kindFilter}
          onChange={(value) => setKindFilter(value as "" | RecycleKind)}
          options={[
            { value: "", label: "全部" },
            { value: "mod", label: "Mod" },
            { value: "snapshot", label: "快照" },
          ]}
        />
        <span className="ml-auto text-[11px] text-faint">
          删除的数据先进入回收站，只有彻底删除才会释放磁盘空间
        </span>
        {/* 关闭勾选列后表头没有全选入口，在筛选条补一个，作用于当前筛选结果 */}
        {!showSelection && filtered.length > 0 && (
          <button
            type="button"
            className={cx(
              "flex h-[26px] shrink-0 items-center gap-1.5 rounded-[8px] border px-2 text-[11px] transition-colors",
              allSelected
                ? "border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                : "border-line bg-[var(--card-bg-soft)] text-dim hover:text-ink",
            )}
            onClick={toggleSelectAll}
            title={allSelected ? "取消全选" : "全选当前筛选结果"}
          >
            <Icon name={allSelected ? "check" : "grid"} size={11} />
            {allSelected ? "取消全选" : "全选"}
          </button>
        )}
      </div>

      <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-auto">
        {marquee && <div className="marquee-box" style={marquee} />}
        {items === null && (
          <div className="flex flex-col gap-1.5 px-4 py-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <span key={i} className="skeleton h-[46px] rounded-[var(--radius)]" />
            ))}
          </div>
        )}

        {items !== null && filtered.length === 0 && (
          <EmptyState
            icon="trash"
            title="回收站是空的"
            desc="在 Mod 库删除文件或在快照页删除快照后，会先进入这里，可随时恢复或彻底删除。"
          />
        )}

        {filtered.length > 0 && (
          <table className={cx("data-table", marquee && "is-marquee")}>
            <colgroup>
              {showSelection && <col className="w-8" />}
              <col />
              <col className="w-[72px]" />
              <col className="w-[128px]" />
              <col className="w-[92px]" />
              <col className="w-[140px]" />
              <col className="w-[150px]" />
            </colgroup>
            <thead>
              <tr>
                {showSelection && (
                  <th className="col-select">
                    <CheckBox
                      checked={allSelected}
                      onChange={toggleSelectAll}
                      title={allSelected ? "取消全选" : "全选"}
                      aria-label="全选回收站条目"
                    />
                  </th>
                )}
                <th className={cx("col-first", showSelection && "with-select")}>名称</th>
                <th>类型</th>
                <th>原位置</th>
                <th className="text-right">大小</th>
                <th>删除时间</th>
                <th className="pr-4 text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((item) => {
                const isSelected = selected.has(item.id);
                const kind = item.kind;
                return (
                  <tr
                    key={item.id}
                    data-row-key={item.id}
                    className={cx(isSelected && "row-selected", item.corrupt && "opacity-70")}
                  >
                    {showSelection && (
                      <td className="col-select">
                        <CheckBox
                          checked={isSelected}
                          onChange={() => toggleSelect(item.id)}
                          aria-label={`选择 ${item.title}`}
                        />
                      </td>
                    )}
                    <td
                      className={cx("col-first", showSelection && "with-select")}
                      {...nameCard.bind(recycleCardContent(item))}
                    >
                      <div className="flex min-w-0 flex-col">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate text-[12.5px] font-medium text-ink">{item.title}</span>
                          {item.corrupt && (
                            <span className="shrink-0 rounded-[4px] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] px-1 py-px text-[9.5px] leading-none text-[var(--danger)]">
                              已损坏
                            </span>
                          )}
                        </div>
                        <span className="truncate font-mono text-[10.5px] text-faint">
                          {item.error ?? item.originalName}
                        </span>
                      </div>
                    </td>
                    <td>
                      <span className={KIND_CLASS[kind] ?? "badge"}>{KIND_LABEL[kind] ?? kind}</span>
                    </td>
                    <td className="text-[11.5px] text-dim">
                      {kind === "mod"
                        ? (LOCATION_LABEL[item.originalLocation ?? ""] ?? item.originalLocation ?? "—")
                        : "快照目录"}
                    </td>
                    <td className="num">{formatSize(item.sizeBytes)}</td>
                    <td className="text-[11.5px] text-dim">{formatTime(item.deletedAt)}</td>
                    <td className="pr-4">
                      <div className="flex items-center justify-end gap-1">
                        <RowAction
                          onClick={() => void startRestore([item.id])}
                          disabled={busy || item.corrupt}
                          title={item.corrupt ? "条目已损坏，无法恢复" : "恢复到原位置"}
                          className="px-1.5"
                        >
                          恢复
                        </RowAction>
                        <RowAction
                          onClick={() => setPurgeTargets([item.id])}
                          disabled={busy}
                          title="彻底删除，不可恢复"
                          className="px-1.5 text-[var(--danger)]"
                        >
                          彻底删除
                        </RowAction>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <div className="h-14" aria-hidden="true" />
      </div>

      {/* 名称悬浮卡片：portal 到 body，避免被表格滚动容器裁掉 */}
      {nameCard.node}

      {/* 恢复弹窗：计划 + 冲突策略 + 可选自定义目录 */}
      {restoreOpen && (
        <Modal
          title="恢复回收站条目"
          subtitle={`共 ${restoreTargets.length} 项`}
          size="lg"
          onClose={() => !busy && setRestoreOpen(false)}
          dismissable={!busy}
          footer={
            <>
              <GlassButton size="sm" variant="ghost" onClick={() => setRestoreOpen(false)} disabled={busy}>
                取消
              </GlassButton>
              <GlassButton
                size="sm"
                variant="primary"
                onClick={() => void confirmRestore()}
                disabled={busy || planLoading || !plan || plan.restorableCount + plan.conflictCount === 0}
              >
                {busy ? "恢复中…" : "开始恢复"}
              </GlassButton>
            </>
          }
        >
          {planLoading ? (
            <div className="flex flex-col gap-1.5" aria-busy="true">
              {Array.from({ length: 3 }).map((_, i) => (
                <span key={i} className="skeleton h-[42px] rounded-[var(--radius)]" />
              ))}
            </div>
          ) : plan ? (
            <>
              <p className="mb-3 rounded-[10px] border border-line bg-[var(--card-bg-soft)] px-3 py-2 text-[11px] leading-relaxed text-faint">
                可恢复 {plan.restorableCount} 项
                {plan.conflictCount > 0 && ` · 冲突 ${plan.conflictCount} 项`}
                {plan.blockedCount > 0 && ` · 阻断 ${plan.blockedCount} 项`}
                。Mod 会按原位置（根目录 / disabled / 创意工坊）放回。
              </p>

              <div className="mb-3 flex flex-col gap-1.5">
                {plan.items.map((item) => (
                  <div
                    key={item.id}
                    className={cx(
                      "flex items-center gap-2.5 rounded-[var(--radius)] border px-2.5 py-2",
                      item.conflict
                        ? "border-[color-mix(in_srgb,var(--warn)_35%,transparent)] bg-[color-mix(in_srgb,var(--warn)_8%,transparent)]"
                        : item.restorable
                          ? "border-line bg-[var(--card-bg-soft)]"
                          : "border-[color-mix(in_srgb,var(--danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--danger)_7%,transparent)]",
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12px] font-medium text-ink">{item.title}</span>
                      <span className="block truncate font-mono text-[10.5px] text-faint">
                        {item.targetPath ?? item.detail ?? "—"}
                      </span>
                    </span>
                    <span className="shrink-0 text-[10.5px] text-faint">
                      {item.conflict ? "冲突" : item.restorable ? "可恢复" : (item.detail ?? "不可恢复")}
                    </span>
                  </div>
                ))}
              </div>

              {plan.conflictCount > 0 && (
                <ModalField label="冲突处理" hint="一次性应用到本次所有冲突条目">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {STRATEGY_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        className={cx(
                          "rounded-[8px] border px-2.5 py-1.5 text-[11.5px] transition-colors",
                          strategy === option.value
                            ? "border-[color-mix(in_srgb,var(--accent)_55%,transparent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "border-line text-dim hover:text-ink",
                        )}
                        onClick={() => setStrategy(option.value)}
                        title={option.hint}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </ModalField>
              )}

              <ModalField
                label="恢复目录（高级）"
                hint="留空还原到原位置；选择后 Mod 会按原位置子目录放到该目录下"
              >
                <div className="flex items-center gap-2">
                  <span
                    className="min-w-0 flex-1 truncate rounded-[8px] border border-line bg-[var(--inset)] px-2.5 py-2 font-mono text-[11px] text-dim"
                    title={customRoot ?? ""}
                  >
                    {customRoot ?? "原位置"}
                  </span>
                  <GlassButton size="sm" variant="glass" onClick={chooseRestoreRoot} disabled={busy}>
                    选择目录
                  </GlassButton>
                  {customRoot && (
                    <GlassButton
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setCustomRoot(null);
                        void refreshPlan(null);
                      }}
                      disabled={busy}
                    >
                      还原默认
                    </GlassButton>
                  )}
                </div>
              </ModalField>
            </>
          ) : (
            <p className="py-8 text-center text-[12px] text-faint">未生成恢复计划</p>
          )}
        </Modal>
      )}

      {purgeTargets.length > 0 && (
        <ConfirmDialog
          title="彻底删除"
          message={`确定彻底删除选中的 ${purgeTargets.length} 项？数据会从磁盘永久移除，无法恢复。`}
          details={["仅删除回收站中的这份数据，不影响其他条目"]}
          confirmText="彻底删除"
          tone="danger"
          icon="trash"
          busy={busy}
          onCancel={() => setPurgeTargets([])}
          onConfirm={() => void confirmPurge()}
        />
      )}

      {emptyConfirm && (
        <ConfirmDialog
          title="清空回收站"
          message="确定清空回收站？所有条目会从磁盘永久删除，无法恢复。"
          details={[`当前共 ${totals.count} 项，占用 ${formatSize(totals.bytes)}`]}
          confirmText="清空"
          tone="danger"
          icon="trash"
          busy={busy}
          onCancel={() => setEmptyConfirm(false)}
          onConfirm={() => void confirmEmpty()}
        />
      )}
    </Panel>
  );
}
