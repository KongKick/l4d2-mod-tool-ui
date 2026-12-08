/**
 * 下载活动：进行中任务数 + 总体进度。
 *
 * <p>侧栏角标与底部进度条需要在任意页面实时展示，因此这里独立订阅下载管理的 SSE，
 * 维护一份内存中的任务表：角标显示「排队 + 下载中」条数，进度按字节加权汇总。
 */

import { useEffect, useState } from "react";
import { DOWNLOAD_STREAM_URL, getDownloadTasks, type DownloadTask } from "../api";

export interface DownloadActivity {
  /** 排队中 + 下载中的任务数 */
  activeCount: number;
  /** 总体进度 0~1；没有进行中的任务时为 null */
  progress: number | null;
}

const IDLE: DownloadActivity = { activeCount: 0, progress: null };

/**
 * 汇总进行中（含排队中）任务的总体进度。
 *
 * <p>按字节加权才能反映整体完成度，但排队中的任务还没拿到文件总大小（totalBytes 为 0），
 * 若直接跳过会让分母只剩当前下载的那条，进度虚高。
 * 这里给未知大小的任务一个「已知任务平均大小」的权重（都未知时按 1 计），
 * 让排队任务以 0% 计入整体进度，与「还剩多少任务没下」的直觉一致。
 */
function summarize(tasks: Map<string, DownloadTask>): DownloadActivity {
  let activeCount = 0;
  // 先收集每条任务的完成比例与权重，未知大小稍后用平均值回填
  const entries: { ratio: number; size: number }[] = [];
  let knownBytes = 0;
  let knownCount = 0;
  for (const task of tasks.values()) {
    if (task.status !== "pending" && task.status !== "downloading") continue;
    activeCount += 1;
    const percent = Number.isFinite(task.progress) ? Math.min(100, Math.max(0, task.progress)) : 0;
    const size = task.totalBytes > 0 ? task.totalBytes : 0;
    const ratio = size > 0
      ? Math.min(1, Math.max(0, task.downloadedBytes / size))
      : Math.min(1, Math.max(0, percent / 100));
    entries.push({ ratio, size });
    if (size > 0) {
      knownBytes += size;
      knownCount += 1;
    }
  }
  if (activeCount === 0) return IDLE;

  // 未知大小的任务按已知任务的平均字节数估权；全部未知时每条按 1 等权
  const fallback = knownCount > 0 ? knownBytes / knownCount : 1;
  let weightSum = 0;
  let weighted = 0;
  for (const entry of entries) {
    const weight = entry.size > 0 ? entry.size : fallback;
    weightSum += weight;
    weighted += weight * entry.ratio;
  }
  const ratio = weightSum > 0 ? weighted / weightSum : 0;
  return { activeCount, progress: Math.min(1, Math.max(0, ratio)) };
}

export function useDownloadActivity(): DownloadActivity {
  const [activity, setActivity] = useState<DownloadActivity>(IDLE);

  useEffect(() => {
    let disposed = false;
    // 与 SSE 推送合并的任务表：key 为任务 ID
    const tasks = new Map<string, DownloadTask>();
    const publish = () => setActivity(summarize(tasks));

    getDownloadTasks()
      .then((list) => {
        if (disposed) return;
        for (const task of list) tasks.set(task.id, task);
        publish();
      })
      .catch(() => {
        /* 后端未就绪时静默，SSE 连上后会补齐 */
      });

    const source = new EventSource(DOWNLOAD_STREAM_URL);
    source.addEventListener("task", (event) => {
      try {
        const task = JSON.parse((event as MessageEvent).data) as DownloadTask;
        tasks.set(task.id, task);
        publish();
      } catch {
        /* 忽略无法解析的事件 */
      }
    });

    return () => {
      disposed = true;
      source.close();
    };
  }, []);

  return activity;
}
