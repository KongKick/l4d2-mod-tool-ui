/**
 * 回收站条目展示元数据：类型 / 原位置的文案与徽章样式。
 *
 * <p>列表与详情弹窗共用；新增回收站类型时在这里补一条（Record<RecycleKind> 会强制补齐）。
 */
import type { RecycleKind } from "../api";

/** 类型标签 */
export const RECYCLE_KIND_LABEL: Record<RecycleKind, string> = {
  mod: "Mod",
  snapshot: "快照",
  backup: "备份",
};

/** 类型徽章样式 */
export const RECYCLE_KIND_CLASS: Record<RecycleKind, string> = {
  mod: "badge",
  snapshot: "badge badge-violet",
  backup: "badge badge-warn",
};

/** 原位置文案 */
export const RECYCLE_LOCATION_LABEL: Record<string, string> = {
  root: "addons 根目录",
  disabled: "disabled 目录",
  workshop: "创意工坊",
};

/**
 * 原位置展示文案。
 *
 * @param kind     条目类型
 * @param location Mod 原位置；快照为 null
 * @return 可直接展示的文本
 */
export function recycleLocationLabel(kind: RecycleKind, location: string | null): string {
  if (kind === "mod") {
    return RECYCLE_LOCATION_LABEL[location ?? ""] ?? location ?? "—";
  }
  if (kind === "snapshot") {
    return "快照目录";
  }
  return "—";
}
