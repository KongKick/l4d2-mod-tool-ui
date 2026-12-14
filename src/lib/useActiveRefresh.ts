import { useEffect, useRef } from "react";

/**
 * 常驻缓存页面的「切回可见」刷新。
 *
 * <p>为了保留滚动位置与共享元素动画，App 不会在切页时卸载页面，而是用
 * visibility 隐藏；因此各页面挂载时的 useEffect 不会重跑，列表数据也不会自己更新。
 * 这里只监听 active 的 false → true，在用户切回该页时补一次刷新。
 *
 * <p>首次挂载时 active 已经是 true，不重复触发，仍由各页面自己的加载逻辑负责。
 *
 * @param active 页面当前是否可见
 * @param run    切回可见时要执行的刷新动作，内部自行处理 async
 */
export function useActiveRefresh(active: boolean, run: () => void) {
  const wasActiveRef = useRef(active);
  useEffect(() => {
    const wasActive = wasActiveRef.current;
    wasActiveRef.current = active;
    if (active && !wasActive) run();
  }, [active, run]);
}
