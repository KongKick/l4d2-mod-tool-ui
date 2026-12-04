/**
 * 下载活动计数。
 *
 * <p>侧栏角标需要在任意页面都显示「正在下载」数量，因此这里独立订阅下载管理的 SSE，
 * 维护一份内存中的任务状态表，只暴露进行中（排队 + 下载中）的条数。
 */

import { useEffect, useState } from "react";
import { DOWNLOAD_STREAM_URL, getDownloadTasks, type DownloadTask } from "../api";

/** 监听下载任务，返回当前排队中 + 下载中的任务数 */
export function useActiveDownloadCount(): number {
  const [count, setCount] = useState(0);

  useEffect(() => {
    let disposed = false;
    // 与 SSE 推送合并的状态表：key 为任务 ID
    const statuses = new Map<string, string>();

    const recount = () => {
      let active = 0;
      for (const status of statuses.values()) {
        if (status === "pending" || status === "downloading") active += 1;
      }
      setCount(active);
    };

    getDownloadTasks()
      .then((list) => {
        if (disposed) return;
        for (const task of list) statuses.set(task.id, task.status);
        recount();
      })
      .catch(() => {
        /* 后端未就绪时静默，SSE 连上后会补齐 */
      });

    const source = new EventSource(DOWNLOAD_STREAM_URL);
    source.addEventListener("task", (event) => {
      try {
        const task = JSON.parse((event as MessageEvent).data) as DownloadTask;
        statuses.set(task.id, task.status);
        recount();
      } catch {
        /* 忽略无法解析的事件 */
      }
    });

    return () => {
      disposed = true;
      source.close();
    };
  }, []);

  return count;
}
