/**
 * 应用内动画策略。
 *
 * <p>Windows 的「动画效果」开关会通过 WebView2 映射为
 * `prefers-reduced-motion: reduce`。本模块把系统偏好与用户选择统一成
 * 一个 data-motion 属性：CSS 与 JS 都只看这个属性，不再各自读媒体查询。
 *
 * <p>模式：
 * - `on`：始终播放动画（默认，保证不同电脑表现一致）
 * - `system`：跟随系统「减少动态效果」
 * - `off`：始终关闭动画
 */

export type MotionMode = "on" | "system" | "off";

const REDUCE_QUERY = "(prefers-reduced-motion: reduce)";

let mode: MotionMode = "on";
let mediaQuery: MediaQueryList | null = null;
let systemReduced = false;

/** 懒加载系统媒体查询，并监听系统设置变化 */
function ensureMediaQuery(): void {
  if (mediaQuery || typeof window === "undefined") return;
  mediaQuery = window.matchMedia(REDUCE_QUERY);
  systemReduced = mediaQuery.matches;
  mediaQuery.addEventListener("change", (event) => {
    systemReduced = event.matches;
    applyMotionAttribute();
  });
}

/** 当前是否应该走减少动效分支 */
function reducedNow(): boolean {
  ensureMediaQuery();
  if (mode === "on") return false;
  if (mode === "off") return true;
  return systemReduced;
}

/** 把最终状态写到 <html data-motion="...">，CSS 只认这个标记 */
function applyMotionAttribute(): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.motion = reducedNow() ? "reduced" : "full";
}

/** 设置应用内动画模式；由 uiPrefs 初始化与更新时调用 */
export function setMotionMode(next: MotionMode): void {
  mode = next;
  ensureMediaQuery();
  applyMotionAttribute();
}

/** 业务代码判断是否关闭动画时统一走这里，避免直接读系统媒体查询 */
export function prefersReducedMotion(): boolean {
  ensureMediaQuery();
  return reducedNow();
}

// 模块加载时先给一个默认值，uiPrefs 会在读取存档后立刻覆盖
if (typeof document !== "undefined") {
  document.documentElement.dataset.motion = "full";
}
