/**
 * 数据清理：扫描并清理数据目录里的冗余残留。
 *
 * <p>入口是设置页「数据目录」卡片里的一个按钮，扫描结果在弹窗中展示：
 * 逐类列出条数与占用，用户勾选后清理；默认只勾选「回收站之外」的安全项，
 * 回收站需要用户主动勾选，因为清理不可恢复。
 */

import { useCallback, useState } from "react";
import {
  cleanMaintenance,
  formatSize,
  scanMaintenance,
  type MaintenanceCategoryKey,
  type MaintenanceScanResult,
} from "../api";
import { Icon } from "./Icon";
import { GlassButton } from "./GlassButton";
import { CheckBox, Modal } from "./ui";
import { cx } from "../lib/cx";

interface Props {
  onNotify: (msg: string) => void;
  /** 清理后通知外层刷新占用统计 */
  onCleaned?: () => void;
}

/** 默认勾选的类别：其余都可能涉及用户数据，需要主动勾选 */
const SAFE_KEYS: MaintenanceCategoryKey[] = ["db_logical_deleted", "download_temp", "snapshot_temp"];

/** 类别的图标与配色 */
const CATEGORY_STYLE: Record<string, { icon: "database" | "download" | "layers" | "trash"; tone: string }> = {
  db_logical_deleted: { icon: "database", tone: "text-[var(--info)]" },
  download_temp: { icon: "download", tone: "text-[var(--accent)]" },
  snapshot_temp: { icon: "layers", tone: "text-[var(--violet)]" },
  recycle_bin: { icon: "trash", tone: "text-[var(--danger)]" },
};

export function MaintenanceCard({ onNotify, onCleaned }: Props) {
  const [result, setResult] = useState<MaintenanceScanResult | null>(null);
  const [scanning, setScanning] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [picked, setPicked] = useState<Set<MaintenanceCategoryKey>>(new Set());
  const [open, setOpen] = useState(false);

  /** 扫描：结果回来后默认只勾选安全项，并打开弹窗 */
  const scan = useCallback(async () => {
    setScanning(true);
    try {
      const data = await scanMaintenance();
      setResult(data);
      setPicked(
        new Set(
          data.categories
            .filter((item) => item.cleanable && SAFE_KEYS.includes(item.key))
            .map((item) => item.key),
        ),
      );
      // 没有可清理项时也打开弹窗，让用户看到「很干净」的结论，而不是点了没反应
      setOpen(true);
      if (data.totalCount === 0) {
        onNotify("没有发现可清理的数据");
      }
    } catch (e) {
      onNotify("扫描失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setScanning(false);
    }
  }, [onNotify]);

  function toggle(key: MaintenanceCategoryKey) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleAll() {
    if (!result) return;
    const cleanable = result.categories.filter((item) => item.cleanable);
    const allPicked = cleanable.every((item) => picked.has(item.key));
    setPicked(allPicked ? new Set() : new Set(cleanable.map((item) => item.key)));
  }

  async function clean() {
    if (picked.size === 0) {
      onNotify("请先勾选要清理的类别");
      return;
    }
    setCleaning(true);
    try {
      const outcome = await cleanMaintenance([...picked]);
      const parts = [`清理 ${outcome.removedCount} 项`];
      if (outcome.freedBytes > 0) parts.push(`释放 ${formatSize(outcome.freedBytes)}`);
      onNotify(
        outcome.failures.length > 0
          ? `清理完成：${parts.join(" · ")}；${outcome.failures.length} 项失败`
          : `清理完成：${parts.join(" · ")}`,
      );
      // 失败项逐条提示，避免只看数量不知道原因
      for (const failure of outcome.failures) {
        onNotify(failure);
      }
      // 清理后重新扫描，让弹窗里的列表反映真实剩余
      const data = await scanMaintenance();
      setResult(data);
      setPicked(
        new Set(
          data.categories
            .filter((item) => item.cleanable && SAFE_KEYS.includes(item.key))
            .map((item) => item.key),
        ),
      );
      onCleaned?.();
    } catch (e) {
      onNotify("清理失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setCleaning(false);
    }
  }

  const cleanableCount = result?.categories.filter((item) => item.cleanable).length ?? 0;
  const pickedBytes = result
    ? result.categories.filter((item) => picked.has(item.key)).reduce((sum, item) => sum + item.bytes, 0)
    : 0;
  const allPicked =
    !!result &&
    cleanableCount > 0 &&
    result.categories.filter((item) => item.cleanable).every((item) => picked.has(item.key));

  return (
    <>
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-2">
          <div className="min-w-0">
            <p className="text-[12.5px] font-semibold text-ink">清理冗余数据</p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-faint">
              扫描数据库中逻辑删除的记录、下载与快照的临时残留、回收站条目。正式快照与启用中的 Mod 不会被清理。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <GlassButton size="sm" onClick={scan} disabled={scanning || cleaning}>
              <Icon name="search" size={13} className={scanning ? "animate-pulse" : undefined} />
              {scanning ? "扫描中…" : "扫描"}
            </GlassButton>
            {result && (
              <span className="text-[10.5px] text-faint">
                上次扫描：{result.totalCount} 项
                {result.totalBytes > 0 ? ` · ${formatSize(result.totalBytes)}` : ""}
              </span>
            )}
          </div>
        </div>
      </div>

      {open && (
        <Modal
          title="清理冗余数据"
          subtitle={
            result
              ? `共 ${result.totalCount} 项 · 可释放 ${formatSize(result.totalBytes)}`
              : "正在读取扫描结果…"
          }
          size="lg"
          dismissable={!cleaning}
          onClose={() => !cleaning && setOpen(false)}
          footer={
            <>
              <GlassButton size="sm" variant="ghost" onClick={scan} disabled={scanning || cleaning}>
                <Icon name="refresh" size={13} className={scanning ? "animate-pulse" : undefined} />
                {scanning ? "扫描中…" : "重新扫描"}
              </GlassButton>
              <GlassButton
                size="sm"
                variant="primary"
                onClick={clean}
                disabled={cleaning || picked.size === 0 || cleanableCount === 0}
              >
                <Icon name="trash" size={13} />
                {cleaning
                  ? "清理中…"
                  : pickedBytes > 0
                    ? `清理所选 · ${formatSize(pickedBytes)}`
                    : "清理所选"}
              </GlassButton>
            </>
          }
        >
          {!result ? (
            <p className="py-8 text-center text-[12px] text-faint">正在读取扫描结果…</p>
          ) : cleanableCount === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
              <span className="grid h-11 w-11 place-items-center rounded-[12px] border border-line bg-[var(--card-bg-soft)] text-[var(--ok)]">
                <Icon name="shield" size={20} />
              </span>
              <p className="text-[13px] font-medium text-dim">没有发现可清理的数据</p>
              <p className="max-w-[46ch] text-[11.5px] leading-relaxed text-faint">
                数据库没有逻辑删除记录，也没有下载或快照的临时残留，数据目录很干净。
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2 rounded-[9px] border border-line bg-[var(--card-bg-soft)] px-3 py-2 text-[10.5px] text-faint">
                <span>勾选要清理的类别，清理后不可恢复。</span>
                <button
                  type="button"
                  className="ml-auto rounded-[6px] px-1.5 py-0.5 text-dim transition-colors hover:text-ink"
                  onClick={toggleAll}
                >
                  {allPicked ? "取消全选" : "全选"}
                </button>
              </div>

              <ul className="flex flex-col gap-1.5">
                {result.categories.map((category) => {
                  const style = CATEGORY_STYLE[category.key] ?? { icon: "database" as const, tone: "text-faint" };
                  const disabled = !category.cleanable || cleaning;
                  return (
                    <li
                      key={category.key}
                      className={cx(
                        "flex items-start gap-2.5 rounded-[9px] border border-line px-3 py-2.5 transition-colors",
                        category.cleanable
                          ? picked.has(category.key)
                            ? "bg-[var(--accent-soft)]"
                            : "bg-[var(--inset)]"
                          : "bg-transparent opacity-60",
                      )}
                    >
                      <span className="mt-0.5 shrink-0">
                        <CheckBox
                          checked={picked.has(category.key)}
                          disabled={disabled}
                          onChange={() => toggle(category.key)}
                          aria-label={`选择 ${category.label}`}
                        />
                      </span>
                      <span className={cx("mt-0.5 shrink-0", style.tone)}>
                        <Icon name={style.icon} size={14} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-baseline gap-x-2">
                          <span className="text-[12px] font-medium text-ink">{category.label}</span>
                          <span className="font-mono text-[10.5px] text-faint">
                            {category.count} 项
                            {category.bytes > 0 ? ` · ${formatSize(category.bytes)}` : ""}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[10.5px] leading-relaxed text-faint">
                          {category.description}
                        </p>
                        {category.samples.length > 0 && (
                          <p
                            className="mt-0.5 truncate font-mono text-[10px] text-faint/80"
                            title={category.samples.join("、")}
                          >
                            {category.samples.join("、")}
                          </p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </Modal>
      )}
    </>
  );
}
