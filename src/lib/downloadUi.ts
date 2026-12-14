import type { IconName } from "../components/Icon";

/**
 * 工坊下载按钮的状态与文案。
 *
 * <p>原先定义在 WorkshopPanel 内部，供列表卡片与详情按钮共用；
 * 「稍后再看」弹窗也要显示同样的下载进度，因此抽到 lib，避免在两处各写一份文案与图标映射。
 */
export type DownloadUiState = "idle" | "queued" | "pending" | "downloading" | "completed" | "failed";

/** 状态 → 按钮文案与图标，集中在一处便于调整 */
export const DOWNLOAD_UI: Record<DownloadUiState, { label: (progress: number) => string; icon: IconName }> = {
  idle: { label: () => "下载", icon: "download" },
  queued: { label: () => "正在加入…", icon: "refresh" },
  pending: { label: () => "排队中", icon: "clock" },
  downloading: { label: (p) => `下载中 ${p}%`, icon: "refresh" },
  completed: { label: () => "已下载", icon: "check" },
  failed: { label: () => "重试下载", icon: "refresh" },
};