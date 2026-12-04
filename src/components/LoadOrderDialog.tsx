import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { getModLoadOrder, saveModLoadOrder, type ModInfo } from "../api";
import { cx } from "../lib/cx";
import { GlassButton } from "./GlassButton";
import { Icon } from "./Icon";
import { Modal, ModalField } from "./ui";

/* ============================================================
   Mod 加载顺序编辑
   功能对齐 lytvpk：读取 addonlist.txt，拖动 / 置顶 / 置底排序后保存；
   已禁用或文件缺失的旧条目置底展示，保存时自动清理
   ============================================================ */

interface Props {
  mods: ModInfo[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (msg: string) => void;
  /** 打开时定位并高亮的文件名（从行内菜单进入时传入） */
  focusFile?: string | null;
}

type EntryStatus = "existing" | "added" | "disabled" | "missing";

interface OrderEntry {
  name: string;
  title: string;
  location: "root" | "workshop" | "disabled" | "missing";
  status: EntryStatus;
}

const LOCATION_LABEL: Record<OrderEntry["location"], string> = {
  root: "addons",
  workshop: "工坊",
  disabled: "已禁用",
  missing: "文件缺失",
};

const LOCATION_CLASS: Record<OrderEntry["location"], string> = {
  root: "badge",
  workshop: "badge badge-violet",
  disabled: "badge badge-off",
  missing: "badge badge-warn",
};

/** 只有仍在加载位置的条目可排序 */
function isEditable(entry: OrderEntry): boolean {
  return entry.status === "existing" || entry.status === "added";
}

/**
 * 合并 Mod 列表与 addonlist：
 * - 文件里已有且仍可加载的 → existing（保持文件顺序）
 * - 文件里没有的新文件 → added（按文件名排序追加）
 * - 文件里有但已禁用/已删除的 → 置底展示，保存时清理
 */
function buildEntries(mods: ModInfo[], order: string[]): OrderEntry[] {
  const active = new Map<string, ModInfo>();
  const disabled = new Map<string, ModInfo>();
  mods.forEach((mod) => {
    const key = mod.fileName.toLowerCase();
    if (mod.location === "disabled") {
      disabled.set(key, mod);
    } else {
      active.set(key, mod);
    }
  });

  const entries: OrderEntry[] = [];
  const invalid: OrderEntry[] = [];
  const seen = new Set<string>();
  order.forEach((name) => {
    const key = name.toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    const mod = active.get(key);
    if (mod) {
      entries.push({
        name: mod.fileName,
        title: mod.title || mod.fileName,
        location: mod.location,
        status: "existing",
      });
      return;
    }
    const disabledMod = disabled.get(key);
    invalid.push({
      name,
      title: disabledMod?.title || name,
      location: disabledMod ? "disabled" : "missing",
      status: disabledMod ? "disabled" : "missing",
    });
  });

  const added = [...active.entries()]
    .filter(([key]) => !seen.has(key))
    .map(([, mod]) => ({
      name: mod.fileName,
      title: mod.title || mod.fileName,
      location: mod.location,
      status: "added" as const,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "zh-CN", { numeric: true, sensitivity: "base" }));

  return [...entries, ...added, ...invalid];
}

/** 节点内可拖拽的行数量（失效条目固定在底部，不参与排序） */
function editableCount(entries: OrderEntry[]): number {
  let count = 0;
  while (count < entries.length && isEditable(entries[count])) {
    count += 1;
  }
  return count;
}

export function LoadOrderDialog({ mods, onClose, onSaved, onNotify, focusFile }: Props) {
  const [entries, setEntries] = useState<OrderEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [saving, setSaving] = useState(false);
  // 设置序号：记录目标行下标与输入值
  const [indexEdit, setIndexEdit] = useState<{ index: number; value: string } | null>(null);
  const [indexError, setIndexError] = useState<string | null>(null);
  const indexInputRef = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState<{
    from: number;
    to: number;
    offset: number;
    pitch: number;
  } | null>(null);

  const listRef = useRef<HTMLDivElement>(null);
  // 从行内菜单进入时，把匹配行滚动到可视区中间并保持高亮
  const focusRef = useRef<HTMLDivElement | null>(null);
  const focusKey = focusFile ? focusFile.toLowerCase() : null;
  const dragRef = useRef<{
    from: number;
    to: number;
    startY: number;
    lastY: number;
    startScroll: number;
    pitch: number;
    pointerId: number;
    active: boolean;
    count: number;
  } | null>(null);
  const autoScrollRef = useRef<number | null>(null);

  useEffect(() => {
    let alive = true;
    setEntries(null);
    setError(null);
    getModLoadOrder()
      .then((data) => {
        if (alive) setEntries(buildEntries(mods, data.order ?? []));
      })
      .catch((e) => {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
    };
  }, [mods, reloadKey]);

  // 条目渲染完成后再滚动，避免高度未就绪时定位偏移
  useEffect(() => {
    if (!entries || !focusKey) return;
    const frame = requestAnimationFrame(() => {
      focusRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
    return () => cancelAnimationFrame(frame);
  }, [entries, focusKey]);

  // 设置序号弹窗打开后聚焦并全选，直接输入即可覆盖当前序号
  useEffect(() => {
    if (!indexEdit) return;
    const el = indexInputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, [indexEdit]);

  // 拖动中的行要跟随指针，卸载时清理自动滚动
  useEffect(
    () => () => {
      if (autoScrollRef.current) cancelAnimationFrame(autoScrollRef.current);
    },
    [],
  );

  function stopAutoScroll() {
    if (autoScrollRef.current) {
      cancelAnimationFrame(autoScrollRef.current);
      autoScrollRef.current = null;
    }
  }

  /** 根据指针位置更新被拖动行的目标位置；滚动距离也计入位移 */
  function updateDrag(clientY: number) {
    const state = dragRef.current;
    const list = listRef.current;
    if (!state || !list) return;
    const offset = clientY - state.startY + (list.scrollTop - state.startScroll);
    if (!state.active) {
      if (Math.abs(offset) < 4) return;
      state.active = true;
    }
    const step = state.pitch > 0 ? Math.round(offset / state.pitch) : 0;
    const to = Math.max(0, Math.min(state.from + step, state.count - 1));
    state.to = to;
    setDrag({ from: state.from, to, offset, pitch: state.pitch });
  }

  function startAutoScroll() {
    if (autoScrollRef.current) return;
    const tick = () => {
      autoScrollRef.current = null;
      const state = dragRef.current;
      const list = listRef.current;
      if (!state || !state.active || !list) return;
      const rect = list.getBoundingClientRect();
      let delta = 0;
      if (state.lastY < rect.top + 28) delta = -10;
      else if (state.lastY > rect.bottom - 28) delta = 10;
      if (delta !== 0) {
        const before = list.scrollTop;
        list.scrollTop = before + delta;
        if (list.scrollTop !== before) updateDrag(state.lastY);
      }
      autoScrollRef.current = requestAnimationFrame(tick);
    };
    autoScrollRef.current = requestAnimationFrame(tick);
  }

  function handleRowPointerDown(event: ReactPointerEvent<HTMLDivElement>, index: number) {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest("button")) return;
    const list = listRef.current;
    if (!list) return;
    const rows = Array.from(list.querySelectorAll<HTMLElement>("[data-load-row]"));
    const pitch = rows.length >= 2 ? rows[1].offsetTop - rows[0].offsetTop : 0;
    dragRef.current = {
      from: index,
      to: index,
      startY: event.clientY,
      lastY: event.clientY,
      startScroll: list.scrollTop,
      pitch: pitch > 0 ? pitch : 0,
      pointerId: event.pointerId,
      active: false,
      count: entries ? editableCount(entries) : 0,
    };
    list.setPointerCapture(event.pointerId);
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const state = dragRef.current;
    if (!state || event.pointerId !== state.pointerId) return;
    state.lastY = event.clientY;
    if (!state.active) {
      if (Math.abs(event.clientY - state.startY) < 4) return;
      // 真正拖动时才启用边缘自动滚动
      startAutoScroll();
    }
    updateDrag(event.clientY);
  }

  function finishDrag(commit: boolean) {
    const state = dragRef.current;
    const list = listRef.current;
    dragRef.current = null;
    stopAutoScroll();
    if (state && list?.hasPointerCapture(state.pointerId)) {
      list.releasePointerCapture(state.pointerId);
    }
    if (commit && state?.active && state.to !== state.from) {
      setEntries((prev) => {
        if (!prev) return prev;
        const next = [...prev];
        const [moved] = next.splice(state.from, 1);
        next.splice(state.to, 0, moved);
        return next;
      });
    }
    setDrag(null);
  }

  function moveTo(index: number, target: number) {
    setEntries((prev) => {
      if (!prev) return prev;
      const limit = editableCount(prev) - 1;
      const to = Math.max(0, Math.min(target, limit));
      if (to === index) return prev;
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }

  /** 打开设置序号弹窗，默认填入当前序号 */
  function openIndexEdit(index: number) {
    setIndexError(null);
    setIndexEdit({ index, value: String(index + 1) });
  }

  /** 确认序号：校验 1 – 可排序总数后移动到对应位置 */
  function confirmIndexEdit() {
    if (!indexEdit || !entries) return;
    const target = Number(indexEdit.value.trim());
    const limit = editableCount(entries);
    if (!Number.isInteger(target) || target < 1 || target > limit) {
      setIndexError(`请输入 1 – ${limit} 之间的整数`);
      return;
    }
    moveTo(indexEdit.index, target - 1);
    setIndexEdit(null);
    setIndexError(null);
  }

  async function save() {
    if (!entries || saving) return;
    const names = entries.filter(isEditable).map((entry) => entry.name);
    if (names.length === 0) {
      onNotify("没有可保存的 Mod");
      return;
    }
    setSaving(true);
    try {
      await saveModLoadOrder(names);
      onSaved();
    } catch (e) {
      onNotify("保存加载顺序失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setSaving(false);
    }
  }

  const validTotal = entries ? editableCount(entries) : 0;
  const invalidTotal = entries ? entries.length - validTotal : 0;

  return (
    <Modal
      title="编辑加载顺序"
      subtitle={
        entries
          ? `越靠上越先加载 · 共 ${validTotal} 个可排序${invalidTotal > 0 ? ` · ${invalidTotal} 个失效条目将在保存时清理` : ""}`
          : "正在读取 addonlist.txt…"
      }
      size="lg"
      onClose={() => !saving && onClose()}
      dismissable={!saving}
      footer={
        <>
          <GlassButton size="sm" variant="ghost" onClick={onClose} disabled={saving}>
            取消
          </GlassButton>
          <GlassButton
            size="sm"
            variant="primary"
            onClick={save}
            disabled={saving || !entries || validTotal === 0}
          >
            {saving ? "保存中…" : "保存"}
          </GlassButton>
        </>
      }
    >
      {error ? (
        <div className="flex flex-col items-center gap-2 py-10 text-center">
          <span className="grid h-10 w-10 place-items-center rounded-[12px] border border-line bg-[var(--card-bg-soft)] text-[var(--danger)]">
            <Icon name="alert" size={18} />
          </span>
          <p className="text-[12.5px] font-medium text-dim">读取加载顺序失败</p>
          <p className="max-w-[46ch] text-[11px] leading-relaxed text-faint">{error}</p>
          <GlassButton size="sm" variant="glass" onClick={() => setReloadKey((key) => key + 1)}>
            重试
          </GlassButton>
        </div>
      ) : !entries ? (
        <div className="flex flex-col gap-1.5" aria-busy="true" aria-label="正在读取加载顺序">
          {Array.from({ length: 6 }).map((_, i) => (
            <span key={i} className="skeleton h-[46px] rounded-[var(--radius)]" />
          ))}
        </div>
      ) : (
        <>
          <p className="mb-2.5 rounded-[10px] border border-line bg-[var(--card-bg-soft)] px-3 py-2 text-[11px] leading-relaxed text-faint">
            addonlist.txt 位于 addons 上一级目录。拖动行或使用右侧箭头调整顺序；保存会保留原有启用状态，并清除已禁用、已删除的旧条目。
          </p>
          <div
            ref={listRef}
            className="relative flex max-h-[54vh] flex-col gap-1.5 overflow-y-auto pr-0.5"
            onPointerMove={handlePointerMove}
            onPointerUp={() => finishDrag(true)}
            onPointerCancel={() => finishDrag(false)}
          >
            {entries.map((entry, index) => {
              const editable = isEditable(entry);
              const dragging = drag?.from === index;
              const focused = focusKey !== null && entry.name.toLowerCase() === focusKey;
              // 被拖动行让开原位，中间的行按拖动方向整体平移一格
              let shift = 0;
              if (drag && editable && !dragging) {
                if (drag.from < drag.to && index > drag.from && index <= drag.to) {
                  shift = -drag.pitch;
                } else if (drag.from > drag.to && index >= drag.to && index < drag.from) {
                  shift = drag.pitch;
                }
              }
              return (
                <div
                  key={`${entry.status}-${entry.name}-${index}`}
                  ref={focused ? focusRef : undefined}
                  data-load-row
                  className={cx(
                    "flex select-none items-center gap-2.5 rounded-[var(--radius)] border px-2.5 py-2",
                    editable
                      ? "cursor-grab border-line bg-[var(--card-bg-soft)] hover:bg-[var(--card-bg)]"
                      : "border-line bg-[var(--inset)] opacity-65",
                    focused && "load-row-focus",
                    dragging && "z-10 cursor-grabbing border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-[var(--card-bg)] shadow-[var(--shadow-md)]",
                  )}
                  style={{
                    transform: dragging
                      ? `translate3d(0, ${drag?.offset ?? 0}px, 0)`
                      : shift !== 0
                        ? `translate3d(0, ${shift}px, 0)`
                        : undefined,
                    transition: dragging ? "none" : "transform 0.12s ease",
                  }}
                  onPointerDown={editable ? (event) => handleRowPointerDown(event, index) : undefined}
                >
                  <span
                    className="grid shrink-0 grid-cols-2 gap-[3px] text-faint"
                    aria-hidden="true"
                    title={editable ? "拖动排序" : "失效条目不可排序"}
                  >
                    {[0, 1, 2, 3, 4, 5].map((dot) => (
                      <span key={dot} className="h-[2px] w-[2px] rounded-full bg-current opacity-70" />
                    ))}
                  </span>
                  <span className="w-6 shrink-0 text-right font-mono text-[11px] text-faint tabular-nums">
                    {editable ? index + 1 : "—"}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12.5px] font-medium text-ink" title={entry.title}>
                      {entry.title}
                    </div>
                    <div className="truncate font-mono text-[10.5px] text-faint" title={entry.name}>
                      {entry.name}
                    </div>
                  </div>
                  <span className={cx("shrink-0", LOCATION_CLASS[entry.location])}>
                    {LOCATION_LABEL[entry.location]}
                  </span>
                  {editable ? (
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        className="grid h-6 w-6 place-items-center rounded-[7px] text-faint transition-colors hover:bg-[var(--card-bg)] hover:text-ink disabled:pointer-events-none disabled:opacity-30"
                        onClick={() => moveTo(index, 0)}
                        disabled={index === 0}
                        title="置顶"
                        aria-label={`置顶 ${entry.title}`}
                      >
                        <Icon name="chevron" size={13} className="-rotate-90" />
                      </button>
                      <button
                        type="button"
                        className="grid h-6 w-6 place-items-center rounded-[7px] text-faint transition-colors hover:bg-[var(--card-bg)] hover:text-ink disabled:pointer-events-none disabled:opacity-30"
                        onClick={() => moveTo(index, validTotal - 1)}
                        disabled={index === validTotal - 1}
                        title="置底"
                        aria-label={`置底 ${entry.title}`}
                      >
                        <Icon name="chevron" size={13} className="rotate-90" />
                      </button>
                      <button
                        type="button"
                        className="grid h-6 w-6 place-items-center rounded-[7px] text-faint transition-colors hover:bg-[var(--card-bg)] hover:text-ink disabled:pointer-events-none disabled:opacity-30"
                        onClick={() => openIndexEdit(index)}
                        title="设置序号"
                        aria-label={`设置 ${entry.title} 的序号`}
                      >
                        <Icon name="hash" size={13} />
                      </button>
                    </div>
                  ) : (
                    <span className="shrink-0 font-mono text-[10px] text-faint">保存时清理</span>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* 设置序号：portal 到 body，父弹窗的 backdrop-filter 会改变 fixed 定位并裁切内容 */}
      {indexEdit &&
        createPortal(
          <Modal
            title="设置序号"
            subtitle={entries?.[indexEdit.index]?.name}
            size="sm"
            onClose={() => setIndexEdit(null)}
            footer={
              <>
                <GlassButton size="sm" variant="ghost" onClick={() => setIndexEdit(null)}>
                  取消
                </GlassButton>
                <GlassButton size="sm" variant="primary" onClick={confirmIndexEdit}>
                  确定
                </GlassButton>
              </>
            }
          >
            <ModalField
              label="序号"
              hint={indexError ?? `输入 1 – ${validTotal} 之间的序号，确认后移动到对应位置`}
              hintTone={indexError ? "danger" : "faint"}
            >
              <div className="flex items-center gap-2">
                <Icon name="hash" size={14} className="shrink-0 text-faint" />
                <input
                  ref={indexInputRef}
                  className="field"
                  inputMode="numeric"
                  value={indexEdit.value}
                  onChange={(event) => {
                    setIndexEdit({ ...indexEdit, value: event.currentTarget.value });
                    setIndexError(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      confirmIndexEdit();
                    }
                    if (event.key === "Escape") setIndexEdit(null);
                  }}
                  aria-label="新序号"
                />
              </div>
            </ModalField>
          </Modal>,
          document.body,
        )}
    </Modal>
  );
}
