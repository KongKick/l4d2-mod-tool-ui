import { useState } from "react";
import {
  apiPost,
  transferMod,
  type ConflictGroup,
  type ConflictVpk,
} from "../api";
import { ModDetailDialog } from "./ModDetailDialog";
import { Icon } from "./Icon";
import { HighlightText } from "./HighlightText";
import { Modal, RowAction } from "./ui";

/* ============================================================
   冲突组涉及的全部 Mod
   折叠行只预览前 3 个，这里展示完整清单与路径，并提供与 Mod 库一致的行内操作
   ============================================================ */

interface Props {
  group: ConflictGroup;
  onClose: () => void;
  onNotify: (msg: string) => void;
  /** 条目状态变化后通知外层：关闭弹窗并重新检测冲突 */
  onChanged: () => void;
  /** 当前搜索关键词：在 Mod 名称与 VPK 文件名中高亮命中片段 */
  highlightTerms?: string[];
}

/** 进行中的操作，用于按钮文案与禁用 */
type BusyAction = { fileName: string; action: "toggle" | "transfer" };

/** 归属徽章：与 Mod 库一致，工坊用紫色、本地用中性色 */
const LOCATION_BADGE: Record<"root" | "workshop", { label: string; className: string }> = {
  workshop: { label: "创意工坊", className: "badge badge-violet" },
  root: { label: "本地", className: "badge badge-local" },
};

export function ConflictModsDialog({
  group,
  onClose,
  onNotify,
  onChanged,
  highlightTerms = [],
}: Props) {
  const [detailFile, setDetailFile] = useState<string | null>(null);
  const [busy, setBusy] = useState<BusyAction | null>(null);

  /** 本地 Mod 启用/禁用：与 Mod 库共用同一个接口，禁用后不再参与冲突检测 */
  async function toggle(vpk: ConflictVpk) {
    if (busy) return;
    setBusy({ fileName: vpk.name, action: "toggle" });
    try {
      await apiPost<boolean>("/api/v1/mods/toggle", { fileName: vpk.name });
      onNotify(`已禁用 ${vpk.name}`);
      onChanged();
    } catch (e) {
      onNotify("禁用失败：" + (e instanceof Error ? e.message : String(e)));
      setBusy(null);
    }
  }

  /** 创意工坊 Mod 转移到 addons 根目录：转移后即可启用/禁用 */
  async function transfer(vpk: ConflictVpk) {
    if (busy) return;
    setBusy({ fileName: vpk.name, action: "transfer" });
    try {
      await transferMod(vpk.name);
      onNotify(`已转移到 addons 根目录：${vpk.name}`);
      onChanged();
    } catch (e) {
      onNotify("转移失败：" + (e instanceof Error ? e.message : String(e)));
      setBusy(null);
    }
  }

  return (
    <>
      <Modal
        title="冲突涉及的 Mod"
        subtitle={`共 ${group.vpkFiles.length} 个 Mod · ${group.fileCount} 个冲突文件`}
        size="md"
        onClose={onClose}
      >
        <div className="flex max-h-[60vh] flex-col gap-1 overflow-y-auto">
          {group.vpkFiles.map((vpk, index) => {
            const badge = LOCATION_BADGE[vpk.location] ?? LOCATION_BADGE.root;
            const busyHere = busy?.fileName === vpk.name;
            return (
              <div
                key={vpk.path}
                className="flex min-w-0 items-center gap-2.5 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-3 py-2"
              >
                <span className="w-[2.2em] shrink-0 text-right font-mono text-[10.5px] text-faint/70">
                  {index + 1}
                </span>
                <Icon name="box" size={12} className="shrink-0 text-faint" />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span
                      className="truncate text-[12px] font-medium text-ink"
                      title={vpk.title || vpk.name}
                    >
                      <HighlightText text={vpk.title || vpk.name} terms={highlightTerms} />
                    </span>
                    <span className={`${badge.className} shrink-0`}>{badge.label}</span>
                  </span>
                  <span
                    className="mt-0.5 block truncate font-mono text-[10.5px] text-faint"
                    title={vpk.path}
                  >
                    <HighlightText text={vpk.name} terms={highlightTerms} />
                  </span>
                </span>
                {/* 行内操作与 Mod 库一致：详情常驻；本地可禁用，工坊先转移 */}
                <div className="flex shrink-0 items-center gap-1">
                  <RowAction
                    onClick={() => setDetailFile(vpk.name)}
                    disabled={!!busy}
                    title="查看详情"
                    className="px-1.5"
                  >
                    详情
                  </RowAction>
                  {vpk.location === "workshop" ? (
                    <RowAction
                      onClick={() => void transfer(vpk)}
                      disabled={!!busy}
                      title="转到 addons 根目录后即可启用/禁用"
                      className="px-1.5"
                    >
                      {busyHere && busy?.action === "transfer" ? "转移中…" : "转移"}
                    </RowAction>
                  ) : (
                    <RowAction
                      onClick={() => void toggle(vpk)}
                      disabled={!!busy}
                      title="禁用后游戏不再加载该 Mod"
                      className="px-1.5"
                    >
                      {busyHere && busy?.action === "toggle" ? "处理中…" : "禁用"}
                    </RowAction>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </Modal>

      {/* 详情弹窗叠在列表弹窗之上，关闭后回到 Mod 清单 */}
      {detailFile && (
        <ModDetailDialog fileName={detailFile} onClose={() => setDetailFile(null)} />
      )}
    </>
  );
}
