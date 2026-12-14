/**
 * 下载飞入动效：从下载按钮抛出一颗玻璃小球，沿抛物线飞向导航栏的「下载管理」，落点闪一下。
 *
 * <p>纯 DOM + Web Animations，不依赖 React：小球挂在 body 上，
 * 面板切换、列表重渲染都不会打断它；导航项通过 data-nav-id 查找，
 * 侧栏与顶栏两种布局共用同一份实现。
 */

import { prefersReducedMotion } from "./motion";

/** 导航项定位标记：Sidebar / TopNav 的按钮都带这个属性 */
const TARGET_SELECTOR = '[data-nav-id="downloads"]';

/** 小球直径，用于把坐标换算成元素左上角（与 CSS 的 .download-flight 尺寸一致） */
const BALL_SIZE = 30;

/** 单次飞行时长 */
const DURATION = 620;

/** 一次最多抛几颗球：批量下载时给多个小球，但不至于糊成一片 */
const MAX_BALLS = 3;

/** 每颗球身后跟几段残影，形成彗尾，让弧线轨迹更容易被看到 */
const TAIL_COUNT = 3;

/** 残影之间的出发间隔 */
const TAIL_STEP = 42;

/** 残影直径：比主球小一圈 */
const TAIL_SIZE = 18;

/** 小球内的下载图标，与 Icon 组件的 download 路径保持一致 */
const BALL_ICON =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" ' +
  'stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M12 4v10m0 0 4-4m-4 4-4-4M4.5 18.5h15"/></svg>';

/**
 * 播放「飞入下载管理」动效。
 *
 * @param origin 触发下载的按钮位置（getBoundingClientRect 结果）
 * @param count  本次加入的任务数：2 个以上会多抛几颗球，最多 3 颗
 * 副作用：临时向 body 插入动画元素，动画结束后自行移除；给落点导航项加一次性高亮类
 */
export function flyToDownloads(origin: DOMRect, count = 1): void {
  const target = document.querySelector<HTMLElement>(TARGET_SELECTOR);
  if (!target) {
    return;
  }
  // 用户在应用设置里关闭动效时只闪落点，不做飞行
  if (prefersReducedMotion()) {
    pulse(target);
    return;
  }
  const targetRect = target.getBoundingClientRect();
  const balls = Math.max(1, Math.min(count, MAX_BALLS));
  for (let index = 0; index < balls; index += 1) {
    // 错开出发时间，形成连续抛出的观感
    window.setTimeout(() => launch(origin, targetRect, index, index === 0 ? target : null), index * 90);
  }
}

/** 单颗小球：按二次贝塞尔采样关键帧，落点由调用方事先算好 */
function launch(origin: DOMRect, targetRect: DOMRect, index: number, pulseTarget: HTMLElement | null): void {
  // 同一批小球起点略微错开，避免完全重叠
  const startX = origin.left + origin.width / 2 + index * 6;
  const startY = origin.top + origin.height / 2 - index * 4;
  const endX = targetRect.left + targetRect.width / 2;
  const endY = targetRect.top + targetRect.height / 2;

  // 控制点：从起点上方拱起，横向稍超前，形成向前抛掷的弧线
  const controlX = startX + (endX - startX) * 0.62;
  const controlY = Math.min(startY, endY) - Math.max(80, Math.abs(endY - startY) * 0.45);

  const frames = buildFrames(startX, startY, controlX, controlY, endX, endY);

  // 彗尾：只有第一颗主球带尾巴，避免批量时画面过密
  if (index === 0) {
    for (let tail = 1; tail <= TAIL_COUNT; tail += 1) {
      spawnTail(startX, startY, controlX, controlY, endX, endY, tail);
    }
  }

  const ball = document.createElement("div");
  ball.className = "download-flight";
  ball.innerHTML = BALL_ICON;
  ball.style.left = `${startX - BALL_SIZE / 2}px`;
  ball.style.top = `${startY - BALL_SIZE / 2}px`;
  document.body.appendChild(ball);

  const animation = ball.animate(frames, {
    duration: DURATION,
    easing: "cubic-bezier(.34,.05,.28,1)",
    fill: "forwards",
  });
  animation.onfinish = () => {
    ball.remove();
    if (pulseTarget) {
      pulse(pulseTarget);
    }
  };
}

/**
 * 沿同一路径生成关键帧：越飞越小、最后一段淡出，落进导航项时像被「吸」进去。
 *
 * @param maxOpacity 不透明度上限：残影用它把自己压淡，主球传 1
 * @param fadeIn     是否在起步阶段淡入：残影延迟出发时避免在起点堆成一坨
 */
function buildFrames(
  startX: number,
  startY: number,
  controlX: number,
  controlY: number,
  endX: number,
  endY: number,
  maxOpacity = 1,
  fadeIn = false,
): Keyframe[] {
  const frames: Keyframe[] = [];
  const steps = 26;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const rest = 1 - t;
    const x = rest * rest * startX + 2 * rest * t * controlX + t * t * endX;
    const y = rest * rest * startY + 2 * rest * t * controlY + t * t * endY;
    // 尾部淡出与头部淡入合并成一个 opacity 曲线
    const headFade = fadeIn ? Math.min(1, t / 0.12) : 1;
    const tailFade = t < 0.82 ? 1 : Math.max(0, (1 - t) / 0.18);
    frames.push({
      transform: `translate3d(${x - startX}px, ${y - startY}px, 0) scale(${1 - t * 0.6})`,
      opacity: Math.min(headFade, tailFade) * maxOpacity,
      offset: t,
    });
  }
  return frames;
}

/**
 * 残影：延迟出发、没有图标、更小更淡，跟在主球后面拉出一条可见的弧线。
 *
 * @param startX    主球起点横坐标
 * @param startY    主球起点纵坐标
 * @param controlX  弧线控制点横坐标
 * @param controlY  弧线控制点纵坐标
 * @param endX      落点横坐标
 * @param endY      落点纵坐标
 * @param order     第几段尾巴，越大越靠后、越淡
 */
function spawnTail(
  startX: number,
  startY: number,
  controlX: number,
  controlY: number,
  endX: number,
  endY: number,
  order: number,
): void {
  const dot = document.createElement("div");
  dot.className = "download-flight__tail";
  dot.style.left = `${startX - TAIL_SIZE / 2}px`;
  dot.style.top = `${startY - TAIL_SIZE / 2}px`;
  document.body.appendChild(dot);
  const animation = dot.animate(
    buildFrames(startX, startY, controlX, controlY, endX, endY, 0.9 - order * 0.22, true),
    {
      duration: DURATION,
      delay: order * TAIL_STEP,
      easing: "cubic-bezier(.34,.05,.28,1)",
      fill: "both",
    },
  );
  animation.onfinish = () => dot.remove();
}

/** 落点提示：导航项亮一下，角标弹一下 */
function pulse(target: HTMLElement): void {
  target.classList.remove("nav-flash");
  // 强制重排：连续点击时同一个类名也能重播动画
  void target.offsetWidth;
  target.classList.add("nav-flash");
  window.setTimeout(() => target.classList.remove("nav-flash"), 700);
}
