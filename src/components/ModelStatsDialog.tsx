/**
 * 模型面数结果弹窗。
 *
 * <p>扫描结果从工具箱页面底部挪到弹窗：卡片区保持整齐，结果列表有独立滚动区域，
 * 几十个 Mod 也不会把页面撑长；关闭后结果仍保留，再次打开无需重新扫描。
 */

import { useMemo, useState } from "react";
import type { ModModelStats, ModelStatsResult } from "../api";
import { Icon } from "./Icon";
import { GlassButton } from "./GlassButton";
import { EmptyState, Modal } from "./ui";
import { cx } from "../lib/cx";

interface Props {
  result: ModelStatsResult;
  onClose: () => void;
  /** 重新扫描：弹窗内提供入口，避免关掉再点卡片 */
  onRescan: () => void;
  scanning: boolean;
}

/** 三角面数配色：越高越容易被引擎卡住 */
function triangleClass(value: number): string {
  if (value >= 500000) return "text-[var(--danger)]";
  if (value >= 200000) return "text-[var(--warn)]";
  return "text-dim";
}

/** 排序字段：面数 / 顶点 / 模型数 */
type SortKey = "triangles" | "vertices" | "models";

const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: "triangles", label: "三角面" },
  { value: "vertices", label: "顶点" },
  { value: "models", label: "模型数" },
];

/** 表格列宽：表头与数据行共用，保证纵向对齐 */
const GRID = "grid grid-cols-[minmax(0,1fr)_56px_84px_92px_24px] items-center gap-2";

/**
 * 结果弹窗。
 *
 * <p>默认按三角面降序（最可能是性能瓶颈的排最前），可切到顶点或模型数。
 */
export function ModelStatsDialog({ result, onClose, onRescan, scanning }: Props) {
  const [sortKey, setSortKey] = useState<SortKey>("triangles");
  const [expanded, setExpanded] = useState<string | null>(null);

  const items = useMemo(() => {
    const sorted = result.items.slice().sort((a, b) => {
      if (sortKey === "vertices") return b.totalVertices - a.totalVertices;
      if (sortKey === "models") return b.modelCount - a.modelCount;
      return b.totalTriangles - a.totalTriangles;
    });
    return sorted;
  }, [result.items, sortKey]);

  return (
    <Modal
      title="模型面数检测"
      subtitle={`${result.totalMods} 个 Mod / ${result.totalModels} 个模型 · ${result.totalVertices.toLocaleString()} 顶点 · ${result.totalTriangles.toLocaleString()} 三角面 · 耗时 ${(result.durationMs / 1000).toFixed(2)}s`}
      size="xl"
      onClose={onClose}
      footer={
        <>
          <GlassButton size="sm" variant="ghost" onClick={onClose}>
            关闭
          </GlassButton>
          <GlassButton size="sm" onClick={onRescan} disabled={scanning}>
            <Icon name="refresh" size={13} className={scanning ? "animate-spin" : undefined} />
            {scanning ? "扫描中…" : "重新扫描"}
          </GlassButton>
        </>
      }
    >
      {items.length === 0 ? (
        <EmptyState
          icon="layers"
          title="没有找到包含模型的 Mod"
          desc="扫描范围内的 VPK 里没有 models/ 下的 .mdl 文件。"
        />
      ) : (
        <div className="overflow-hidden rounded-[var(--radius)] border border-line">
          {/* 工具条：排序方式 + 结果说明 */}
          <div className="flex flex-wrap items-center gap-2 border-b border-line bg-[var(--card-bg-soft)] px-3.5 py-2">
            <span className="text-[11px] text-faint">排序</span>
            <div className="flex items-center gap-0.5 rounded-[8px] border border-line p-0.5">
              {SORT_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={cx(
                    "rounded-[6px] px-2 py-0.5 text-[11px] transition-colors",
                    sortKey === option.value
                      ? "bg-[var(--accent-soft)] text-ink"
                      : "text-dim hover:text-ink",
                  )}
                  onClick={() => setSortKey(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <span className="ml-auto text-[10.5px] text-faint">点击一行查看模型明细</span>
          </div>

          {/* 表头 */}
          <div
            className={cx(
              GRID,
              "border-b border-line bg-[var(--inset)] px-3.5 py-1.5 text-[10px] font-semibold tracking-[0.08em] text-faint uppercase",
            )}
          >
            <span>Mod</span>
            <span className="text-right">模型</span>
            <span className="text-right">顶点</span>
            <span className="text-right">三角面</span>
            <span />
          </div>

          <div className="max-h-[52vh] overflow-auto">
            {items.map((item) => (
              <StatRow
                key={item.filePath}
                item={item}
                open={expanded === item.filePath}
                onToggle={() => setExpanded(expanded === item.filePath ? null : item.filePath)}
              />
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}

/** 单个 Mod 行：折叠时一行汇总，展开后列出每个模型 */
function StatRow({ item, open, onToggle }: { item: ModModelStats; open: boolean; onToggle: () => void }) {
  return (
    <div className="border-b border-line last:border-0">
      <button
        className={cx(GRID, "w-full px-3.5 py-2 text-left transition-colors hover:bg-[var(--card-bg-soft)]")}
        onClick={onToggle}
        title={open ? "收起模型明细" : "展开模型明细"}
      >
        <div className="min-w-0">
          <p className="truncate text-[11.5px] font-medium text-ink" title={item.title}>
            {item.title}
          </p>
          <p className="truncate font-mono text-[10.5px] text-faint" title={item.fileName}>
            {item.fileName}
            {item.location === "workshop" ? " · 工坊" : ""}
          </p>
        </div>
        <span className="num text-right">{item.modelCount}</span>
        <span className="num text-right">{item.totalVertices.toLocaleString()}</span>
        <span
          className={cx(
            "text-right font-mono text-[11.5px] font-semibold",
            triangleClass(item.totalTriangles),
          )}
        >
          {item.totalTriangles.toLocaleString()}
        </span>
        <Icon
          name="chevron"
          size={12}
          className={cx("text-faint transition-transform", open && "rotate-90")}
        />
      </button>

      {item.message && <p className="px-3.5 pb-2 text-[10.5px] text-[var(--warn)]">{item.message}</p>}

      {open && (
        <div className="border-t border-line bg-[var(--inset)] px-3.5 py-1.5">
          {item.models.length === 0 && (
            <p className="py-2 text-[10.5px] text-faint">没有可显示的模型</p>
          )}
          {item.models.map((model) => (
            <div
              key={model.path}
              className="flex items-center gap-3 border-b border-dashed border-[color-mix(in_srgb,var(--border)_70%,transparent)] py-1.5 last:border-0"
            >
              <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-dim" title={model.path}>
                {model.path}
              </span>
              <span className="shrink-0 font-mono text-[10.5px] text-faint">
                {model.vertices.toLocaleString()} 顶点
              </span>
              <span className={cx("shrink-0 font-mono text-[10.5px]", triangleClass(model.triangles))}>
                {model.triangles.toLocaleString()} 面
              </span>
              {model.message && (
                <span className="shrink-0 text-[10.5px] text-[var(--warn)]">{model.message}</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
