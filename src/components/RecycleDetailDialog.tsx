import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { formatSize, getRecycleDetail, type RecycleItemDetail } from "../api";
import { cx } from "../lib/cx";
import {
  RECYCLE_KIND_CLASS,
  RECYCLE_KIND_LABEL,
  recycleLocationLabel,
} from "../lib/recycleMeta";
import { GlassButton } from "./GlassButton";
import { Icon } from "./Icon";
import { Modal } from "./ui";

/* ============================================================
   回收站条目详情弹窗
   基础信息来自索引，标签 / addonlist / 快照元数据 / 文件清单来自条目 manifest
   ============================================================ */

interface Props {
  id: string;
  onClose: () => void;
}

/** 快照类型文案 */
const SNAPSHOT_TYPE_LABEL: Record<string, string> = {
  filename: "文件名快照",
  full: "完整快照",
};

/** addonlist 记录文案：启用值与原始位置 */
function formatLoadOrder(value: string | null, index: number | null): string {
  if (value == null) return "无记录";
  const state = value === "1" ? "启用" : value === "0" ? "禁用" : value;
  return index == null ? state : `${state} · 第 ${index + 1} 项`;
}

/** ISO 时间格式化；解析失败时原样返回 */
function formatTime(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function RecycleDetailDialog({ id, onClose }: Props) {
  const [detail, setDetail] = useState<RecycleItemDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    getRecycleDetail(id)
      .then((data) => {
        if (active) setDetail(data);
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    // 弹窗关闭后丢弃迟到的响应
    return () => {
      active = false;
    };
  }, [id, reloadKey]);

  const subtitle =
    detail && detail.originalName !== detail.title ? detail.originalName : undefined;

  return (
    <Modal
      title={detail?.title?.trim() || "回收站条目详情"}
      subtitle={subtitle}
      size="lg"
      onClose={onClose}
      footer={
        <GlassButton size="sm" variant="ghost" onClick={onClose}>
          关闭
        </GlassButton>
      }
    >
      {loading && !detail ? (
        <DetailSkeleton />
      ) : error ? (
        <div className="flex flex-col items-center gap-2 py-10 text-center">
          <span className="grid h-10 w-10 place-items-center rounded-[12px] border border-line bg-[var(--card-bg-soft)] text-[var(--danger)]">
            <Icon name="alert" size={18} />
          </span>
          <p className="text-[12.5px] font-medium text-dim">读取详情失败</p>
          <p className="max-w-[46ch] text-[11px] leading-relaxed text-faint">{error}</p>
          <GlassButton size="sm" variant="glass" onClick={() => setReloadKey((key) => key + 1)}>
            重试
          </GlassButton>
        </div>
      ) : detail ? (
        <DetailBody detail={detail} />
      ) : null}
    </Modal>
  );
}

/* ============================================================
   正文
   ============================================================ */

function DetailBody({ detail }: { detail: RecycleItemDetail }) {
  return (
    <div className="flex flex-col gap-4">
      {detail.corrupt && (
        <div className="flex items-start gap-2 rounded-[var(--radius)] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--danger)_7%,transparent)] px-3 py-2.5">
          <Icon name="alert" size={14} className="mt-px shrink-0 text-[var(--danger)]" />
          <div className="min-w-0">
            <p className="text-[12px] font-medium text-[var(--danger)]">条目已损坏</p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-faint">
              {detail.error ?? "回收站目录或清单缺失，只能彻底删除。"}
            </p>
          </div>
        </div>
      )}

      {/* 基础信息 */}
      <section>
        <SectionTitle title="基本信息" />
        <div className="rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] p-3">
          <div className="grid grid-cols-3 gap-x-4 gap-y-3">
            <InfoRow
              label="类型"
              value={
                <span className={RECYCLE_KIND_CLASS[detail.kind] ?? "badge"}>
                  {RECYCLE_KIND_LABEL[detail.kind] ?? detail.kind}
                </span>
              }
            />
            <InfoRow
              label="状态"
              value={
                <span className={detail.corrupt ? "text-[var(--danger)]" : "text-ink"}>
                  {detail.corrupt ? "已损坏" : "正常"}
                </span>
              }
            />
            <InfoRow label="文件大小" value={formatSize(detail.sizeBytes)} mono />
            <InfoRow label="条目文件数" value={`${detail.fileCount} 个`} mono />
            <InfoRow label="删除时间" value={formatTime(detail.deletedAt)} mono />
            <InfoRow
              label="原位置"
              value={recycleLocationLabel(detail.kind, detail.originalLocation)}
            />
          </div>
          {detail.kind === "mod" && (
            <div className="mt-3 border-t border-line pt-3">
              <PathRow label="原 addons 根目录" value={detail.originalRoot || "—"} />
            </div>
          )}
          <div className="mt-3 flex flex-col gap-2.5 border-t border-line pt-3">
            <PathRow label="原始路径" value={detail.originalPath || "—"} />
            <PathRow label="回收站目录" value={detail.payloadDir || "—"} />
          </div>
        </div>
      </section>

      {/* Mod 专属：标签与 addonlist 恢复信息 */}
      {detail.kind === "mod" && detail.mod && (
        <section>
          <SectionTitle title="Mod 信息" />
          <div className="rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] p-3">
            <div className="grid grid-cols-3 gap-x-4 gap-y-3">
              <InfoRow label="一级标签" value={detail.mod.primaryTag || "—"} />
              <InfoRow label="删除前状态" value={detail.mod.hidden ? "已隐藏" : "未隐藏"} />
              <InfoRow
                label="addonlist 记录"
                value={formatLoadOrder(detail.mod.loadOrderValue, detail.mod.loadOrderIndex)}
              />
            </div>
            <div className="mt-3 flex flex-col gap-1 border-t border-line pt-3">
              <span className="text-[10px] font-semibold tracking-[0.08em] text-faint uppercase">
                二级标签
              </span>
              {detail.mod.secondaryTags.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {detail.mod.secondaryTags.map((tag) => (
                    <span key={tag} className="chip chip-tag">
                      {tag}
                    </span>
                  ))}
                </div>
              ) : (
                <span className="text-[11.5px] text-faint">未设置</span>
              )}
            </div>
          </div>
        </section>
      )}

      {/* 快照专属：快照元数据 */}
      {detail.kind === "snapshot" && detail.snapshot && (
        <section>
          <SectionTitle title="快照信息" />
          <div className="rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] p-3">
            <div className="grid grid-cols-3 gap-x-4 gap-y-3">
              <InfoRow label="快照 ID" value={detail.snapshot.snapshotId} mono />
              <InfoRow
                label="快照类型"
                value={
                  detail.snapshot.type
                    ? (SNAPSHOT_TYPE_LABEL[detail.snapshot.type] ?? detail.snapshot.type)
                    : "—"
                }
              />
              <InfoRow label="创建时间" value={formatTime(detail.snapshot.createdAt)} mono />
              <InfoRow label="条目数" value={`${detail.snapshot.itemCount} 个`} mono />
              <InfoRow label="含 addonlist" value={detail.snapshot.hasAddonList ? "是" : "否"} />
            </div>
          </div>
        </section>
      )}

      {/* 条目内文件：快照以目录整体为单位，不展示逐文件清单 */}
      {detail.kind !== "snapshot" && (
        <section>
          <SectionTitle
            title="条目文件"
            meta={detail.files ? `${detail.files.length} 个` : undefined}
          />
          <div className="rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)]">
            {detail.files && detail.files.length > 0 ? (
              <div className="flex max-h-[180px] flex-col gap-1 overflow-y-auto p-2">
                {detail.files.map((file) => (
                  <div
                    key={file.name}
                    className="flex min-w-0 items-center gap-2 rounded-[8px] px-2 py-1.5"
                  >
                    <Icon name="box" size={12} className="shrink-0 text-faint" />
                    <span
                      className="min-w-0 flex-1 truncate font-mono text-[11px] text-dim"
                      title={file.name}
                    >
                      {file.name}
                    </span>
                    {file.sidecar && <span className="badge shrink-0">伴随文件</span>}
                    <span className="shrink-0 font-mono text-[10.5px] text-faint">
                      {formatSize(file.size)}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="px-3 py-3 text-[11.5px] text-faint">清单缺失或未记录条目文件</p>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

/* ============================================================
   局部基元
   ============================================================ */

/** 小标题：左侧用主题色短竖条呼应页面层级 */
function SectionTitle({ title, meta }: { title: string; meta?: string }) {
  return (
    <div className="mb-1.5 flex items-baseline gap-2">
      <span className="h-3 w-[3px] shrink-0 self-center rounded-full bg-[var(--accent)]" />
      <h4 className="text-[12px] font-semibold tracking-[0.02em] text-ink">{title}</h4>
      {meta && <span className="text-[10.5px] text-faint">{meta}</span>}
    </div>
  );
}

/** 键值行：标签小字 + 单行值 */
function InfoRow({ label, value, mono = false }: { label: string; value: ReactNode; mono?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-[10px] font-semibold tracking-[0.08em] text-faint uppercase">{label}</span>
      <span
        className={cx(
          "truncate text-[12.5px] text-ink",
          mono && "font-mono text-[11.5px] text-dim",
        )}
        title={typeof value === "string" ? value : undefined}
      >
        {value}
      </span>
    </div>
  );
}

/** 路径行：整段换行，可选中复制 */
function PathRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-[10px] font-semibold tracking-[0.08em] text-faint uppercase">{label}</span>
      <span className="break-all font-mono text-[11px] leading-relaxed text-dim select-text">
        {value}
      </span>
    </div>
  );
}

/** 加载骨架：保持与正文相同的分块节奏 */
function DetailSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="正在读取回收站条目详情">
      <span className="skeleton h-[152px] rounded-[var(--radius)]" />
      <span className="skeleton h-[104px] rounded-[var(--radius)]" />
      <span className="skeleton h-[88px] rounded-[var(--radius)]" />
    </div>
  );
}
