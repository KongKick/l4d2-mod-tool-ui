import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { API_BASE, formatSize, getModDetail, type ModChapter, type ModDetail } from "../api";
import { cx } from "../lib/cx";
import { GlassButton } from "./GlassButton";
import { Icon } from "./Icon";
import { Modal } from "./ui";

/* ============================================================
   Mod 详情弹窗
   参考 lytvpk 的详情能力（预览图 / VPK 信息 / 地图章节 / 基本信息 / 标签），
   视觉全部沿用本项目毛玻璃材质与主题变量
   ============================================================ */

interface Props {
  fileName: string;
  onClose: () => void;
  /** 关闭详情并进入独立的 VPK 浏览页 */
  onOpenContent?: (title?: string) => void;
}

/** 一级标签配色与列表保持一致 */
const PRIMARY_CHIP: Record<string, string> = {
  地图: "chip-map",
  人物: "chip-character",
  武器: "chip-weapon",
};

/** 归属：本地 = 根目录 + disabled，创意工坊 = workshop */
const OWNER_LABEL: Record<ModDetail["location"], string> = {
  root: "本地",
  disabled: "本地",
  workshop: "创意工坊",
};

/** mission 文件里的模式原始值 → 中文 */
const MODE_LABEL: Record<string, string> = {
  coop: "战役",
  versus: "对抗",
  survival: "生存",
  scavenge: "清道夫",
  realism: "写实",
  mutation: "突变",
  halftank: "突变",
  brawler: "突变",
};

function translateMode(mode: string): string {
  return MODE_LABEL[mode.toLowerCase()] ?? mode;
}

function formatTime(ms: number): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleString("zh-CN", { hour12: false });
}

/** 外部链接：桌面端交给系统浏览器；纯浏览器预览时回退到新标签页 */
async function openExternal(url: string) {
  try {
    await openUrl(url);
  } catch {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export function ModDetailDialog({ fileName, onClose, onOpenContent }: Props) {
  const [detail, setDetail] = useState<ModDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    getModDetail(fileName)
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
  }, [fileName, reloadKey]);

  return (
    <Modal
      title={detail?.title?.trim() || "Mod 详情"}
      subtitle={fileName}
      size="lg"
      onClose={onClose}
      extra={
        onOpenContent ? (
          <GlassButton
            size="xs"
            variant="glass"
            className="inline-flex items-center gap-1"
            onClick={() => onOpenContent(detail?.title?.trim() || undefined)}
            title="打开独立的 VPK 浏览页"
          >
            <Icon name="folder" size={12} />
            浏览内容
          </GlassButton>
        ) : undefined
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

function DetailBody({ detail }: { detail: ModDetail }) {
  const hasMapInfo = detail.chapters.length > 0 || Boolean(detail.campaign);
  const workshopUrl = detail.workshopUrl;
  // 小图直接用 data URL；native 后端无法缩放超大图时 previewImage 为 null，改走流式接口。
  const previewSrc = detail.previewImage
    || (detail.previewUrl ? `${API_BASE}${detail.previewUrl}` : "");
  return (
    <div className="flex flex-col gap-4">
      {/* 预览图 + VPK 信息 */}
      <div className="grid grid-cols-[minmax(0,300px)_minmax(0,1fr)] gap-4">
        <div className="overflow-hidden rounded-[var(--radius)] border border-line bg-[var(--inset)]">
          {previewSrc ? (
            <img
              src={previewSrc}
              alt={`${detail.title || detail.fileName} 预览图`}
              className="h-[196px] w-full object-contain"
            />
          ) : (
            <div className="flex h-[196px] flex-col items-center justify-center gap-2 text-center">
              <Icon name="image" size={22} className="text-faint" />
              <span className="text-[11px] text-faint">未找到可用预览图</span>
            </div>
          )}
        </div>

        <section className="flex min-w-0 flex-col">
          <SectionTitle title="VPK 信息" />
          <div className="flex min-h-0 flex-1 flex-col gap-2.5 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] p-3">
            <InfoRow label="标题" value={detail.title || "无标题"} />
            {detail.hasUpdate && (
              <InfoRow
                label="工坊更新"
                value={
                  <span className="inline-flex items-center gap-1 text-[var(--warn)]">
                    <Icon name="alert" size={12} />
                    工坊有新版本，当前仍是本地版本
                  </span>
                }
              />
            )}
            <div className="grid grid-cols-2 gap-3">
              <InfoRow label="作者" value={detail.author || "—"} />
              <InfoRow label="版本" value={detail.version || "—"} />
            </div>
            {workshopUrl && (
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[10px] font-semibold tracking-[0.08em] text-faint uppercase">链接</span>
                <button
                  type="button"
                  className="flex w-fit items-center gap-1 text-[11.5px] font-medium text-[var(--accent)] transition-colors hover:text-[var(--accent-hi)] hover:underline"
                  onClick={() => void openExternal(workshopUrl)}
                  title={workshopUrl}
                >
                  <Icon name="external" size={12} />
                  在 Steam 工坊查看
                </button>
              </div>
            )}
            <div className="flex min-h-0 flex-col gap-1">
              <span className="text-[10px] font-semibold tracking-[0.08em] text-faint uppercase">描述</span>
              <p className="max-h-[72px] overflow-y-auto whitespace-pre-wrap break-words text-[12px] leading-relaxed text-dim">
                {detail.desc || "—"}
              </p>
            </div>
          </div>
        </section>
      </div>

      {/* 地图信息：仅当 VPK 内解析到 mission 时展示 */}
      {hasMapInfo && (
        <section>
          <SectionTitle
            title="地图信息"
            meta={detail.chapters.length > 0 ? `${detail.chapters.length} 个章节` : undefined}
          />
          <div className="rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] p-3">
            <div className="mb-2 flex items-center gap-1.5">
              <Icon name="layers" size={13} className="text-faint" />
              <span className="text-[12px] font-medium text-ink">{detail.campaign || "未知战役"}</span>
            </div>
            {detail.chapters.length > 0 ? (
              <div className="grid grid-cols-2 gap-1.5">
                {detail.chapters.map((chapter) => (
                  <ChapterItem key={chapter.code} chapter={chapter} />
                ))}
              </div>
            ) : (
              <p className="text-[11px] text-faint">VPK 内没有章节块，仅能识别战役名</p>
            )}
          </div>
        </section>
      )}

      {/* 基本信息 */}
      <section>
        <SectionTitle title="基本信息" />
        <div className="rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] p-3">
          <div className="grid grid-cols-3 gap-x-4 gap-y-3">
            <InfoRow label="文件大小" value={formatSize(detail.sizeBytes)} mono />
            <InfoRow
              label="内部文件数"
              value={detail.fileCount < 0 ? "解析失败" : `${detail.fileCount} 个`}
              mono
            />
            <InfoRow
              label="VPK 版本"
              value={detail.vpkVersion > 0 ? `v${detail.vpkVersion}` : "解析失败"}
              mono
            />
            <InfoRow label="最后修改" value={formatTime(detail.lastModified)} mono />
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[10px] font-semibold tracking-[0.08em] text-faint uppercase">归属</span>
              {/* 与列表保持一致的徽章样式：本地 = 根目录 + disabled，创意工坊 = workshop */}
              <span
                className={cx("badge w-fit", detail.location === "workshop" ? "badge-violet" : "badge-local")}
                title={
                  detail.location === "workshop"
                    ? "文件位于 addons/workshop"
                    : "文件位于 addons 根目录或 disabled 子目录"
                }
              >
                {OWNER_LABEL[detail.location]}
              </span>
            </div>
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[10px] font-semibold tracking-[0.08em] text-faint uppercase">状态</span>
              {/* 工坊 Mod 由游戏直接加载，视为启用；归属由上面的「归属」一行体现 */}
              <span
                className={cx("badge w-fit", detail.enabled ? "badge-ok" : "badge-off")}
                title={
                  detail.location === "workshop"
                    ? "工坊 Mod 由游戏加载，需先转移到 addons 根目录才能启停"
                    : undefined
                }
              >
                <span className="status-dot" />
                {detail.enabled ? "启用" : "禁用"}
              </span>
            </div>
          </div>
          <div className="mt-3 flex flex-col gap-0.5 border-t border-line pt-2.5">
            <span className="text-[10px] font-semibold tracking-[0.08em] text-faint uppercase">文件路径</span>
            <span className="break-all font-mono text-[11px] leading-relaxed text-dim select-text">
              {detail.filePath}
            </span>
          </div>
        </div>
      </section>

      {/* 标签 */}
      <section>
        <SectionTitle title="标签" />
        <div className="flex flex-wrap items-center gap-1.5 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] p-3">
          {detail.primaryTag && (
            <span className={cx("chip", PRIMARY_CHIP[detail.primaryTag] ?? "chip-other")}>
              {detail.primaryTag}
            </span>
          )}
          {detail.secondaryTags.map((tag) => (
            <span key={tag} className="chip chip-tag">
              {tag}
            </span>
          ))}
          {!detail.primaryTag && detail.secondaryTags.length === 0 && (
            <span className="text-[11.5px] text-faint">未设置标签</span>
          )}
        </div>
      </section>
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

/** 单个章节：显示名 + 代码 + 模式小徽章 */
function ChapterItem({ chapter }: { chapter: ModChapter }) {
  return (
    <div className="min-w-0 rounded-[10px] border border-line bg-[var(--card-bg)] px-2.5 py-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-[12px] font-medium text-ink" title={chapter.title}>
          {chapter.title}
        </span>
        <span className="shrink-0 font-mono text-[10px] text-faint">{chapter.code}</span>
      </div>
      {chapter.modes.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1">
          {chapter.modes.map((mode) => (
            <span
              key={mode}
              className="rounded-[5px] border border-line bg-[var(--card-bg-soft)] px-1.5 text-[10px] leading-[16px] text-dim"
            >
              {translateMode(mode)}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** 加载骨架：保持与正文相同的分块节奏，避免弹窗高度跳变 */
function DetailSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="正在读取 Mod 详情">
      <div className="grid grid-cols-[minmax(0,300px)_minmax(0,1fr)] gap-4">
        <span className="skeleton h-[196px] rounded-[var(--radius)]" />
        <div className="flex flex-col gap-2.5 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] p-3">
          <span className="skeleton h-2 w-16" />
          <span className="skeleton h-3 w-3/4" />
          <span className="skeleton h-2 w-20" />
          <span className="skeleton h-3 w-1/2" />
          <span className="skeleton mt-2 h-2 w-16" />
          <span className="skeleton h-3 w-full" />
          <span className="skeleton h-3 w-2/3" />
        </div>
      </div>
      <span className="skeleton h-[88px] rounded-[var(--radius)]" />
      <span className="skeleton h-[132px] rounded-[var(--radius)]" />
    </div>
  );
}
