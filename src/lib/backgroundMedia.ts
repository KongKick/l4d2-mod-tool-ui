/**
 * 当前生效的软件背景媒体。
 *
 * <p>BackgroundLayer 负责加载并渲染背景，这里只做一次发布/订阅：
 * 设置页的吸顶过渡区需要「同一张图、同一套几何」才能截到与背景完全重合的像素，
 * 各自再读一遍文件会得到两个互相独立的 Blob URL 与加载时序。
 */

import { useSyncExternalStore } from "react";

export interface BackgroundMedia {
  kind: "image" | "html";
  /** 图片的 Blob URL；HTML 背景为 null */
  url: string | null;
  /** 图片原始像素宽高，HTML 背景为 0；用于还原 object-cover 之后的绘制矩形 */
  naturalWidth: number;
  naturalHeight: number;
}

let current: BackgroundMedia | null = null;
const listeners = new Set<() => void>();

/** BackgroundLayer 加载完成或卸载背景时调用；传 null 表示回落到主题渐变 */
export function publishBackgroundMedia(media: BackgroundMedia | null): void {
  current = media;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): BackgroundMedia | null {
  return current;
}

/** 读取当前生效的背景媒体；尚未加载完成或未启用背景时为 null */
export function useBackgroundMedia(): BackgroundMedia | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * 读图片的原始像素尺寸。
 *
 * <p>失败时返回 0×0：调用方据此回落到毛玻璃方案，不会用错误的比例去裁切。
 */
export function readNaturalSize(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const probe = new Image();
    probe.onload = () => resolve({ width: probe.naturalWidth, height: probe.naturalHeight });
    probe.onerror = () => resolve({ width: 0, height: 0 });
    probe.src = url;
  });
}
