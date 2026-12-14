/**
 * 弹窗与触发按钮之间的共享元素动效。
 *
 * 这里不依赖每个业务弹窗改 props：
 * - 全局记录最后一次按下的按钮矩形；
 * - Modal / ImageViewer 打开时读取它，把面板从按钮位置展开；
 * - 面板被卸载时，MutationObserver 克隆一张“离场残影”，再缩回按钮位置。
 *
 * 这样新增普通 Modal 时不用逐个接动画，关闭按钮、确认按钮、Esc、点遮罩
 * 这些不同关闭路径也能统一处理。
 */

import { prefersReducedMotion } from "./motion";

export interface PopupOrigin {
  left: number;
  top: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
}

type StoredRect = { left: number; top: number; width: number; height: number };
type StoredBackdrop = { background: string; backdropFilter: string };

let lastOrigin: PopupOrigin | null = null;
let lastOriginAt = 0;
let exitObserver: MutationObserver | null = null;

function toOrigin(rect: DOMRect): PopupOrigin {
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    centerX: rect.left + rect.width / 2,
    centerY: rect.top + rect.height / 2,
  };
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  // 捕获阶段记录：即使按钮的 onClick 在 React 里 stopPropagation，也能拿到按钮位置。
  document.addEventListener(
    "pointerdown",
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) {
        lastOrigin = null;
        return;
      }
      const el = target.closest<HTMLElement>(
        'button, a, [role="button"], [role="menuitem"], [role="option"], [role="tab"], label, [data-popup-trigger]',
      );
      if (!el) {
        // 点遮罩 / 空白处不算触发器，避免把整个窗口当成起点
        lastOrigin = null;
        return;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return;
      lastOrigin = toOrigin(rect);
      lastOriginAt = performance.now();
    },
    true,
  );
}

/** 当前可用的触发矩形；不使用消费式状态，避免 StrictMode 双执行把动画吃掉 */
export function getPopupOrigin(maxAge = 1100): PopupOrigin | null {
  if (!lastOrigin) return null;
  if (performance.now() - lastOriginAt > maxAge) {
    lastOrigin = null;
    return null;
  }
  return lastOrigin;
}

/** 记录弹窗外层遮罩的实际材质，关闭残影才能和原遮罩无缝衔接 */
export function rememberPopupBackdrop(card: HTMLElement) {
  const overlay = card.parentElement;
  if (!overlay) return;
  const style = getComputedStyle(overlay);
  const backdrop: StoredBackdrop = {
    background: style.backgroundColor,
    backdropFilter:
      style.backdropFilter || style.getPropertyValue("-webkit-backdrop-filter") || "none",
  };
  card.dataset.popupBackdrop = JSON.stringify(backdrop);
}

/** 记录卡片的最终布局矩形。只在没有入场动画时调用，避免把动画中间态写进 dataset */
export function measurePopupCard(card: HTMLElement) {
  const rect = measureCardLayout(card);
  if (!rect) return;
  card.dataset.popupRect = JSON.stringify(rect);
}

/** 弹窗始终由 fixed inset-0 grid place-items-center 居中，用 offset 尺寸反推最终矩形，不受 transform 影响 */
function measureCardLayout(card: HTMLElement): StoredRect | null {
  const width = card.offsetWidth;
  const height = card.offsetHeight;
  if (width < 2 || height < 2) return null;
  const parent = card.parentElement;
  const parentRect = parent?.getBoundingClientRect();
  const left = parentRect ? parentRect.left + (parentRect.width - width) / 2 : (window.innerWidth - width) / 2;
  const top = parentRect ? parentRect.top + (parentRect.height - height) / 2 : (window.innerHeight - height) / 2;
  return { left, top, width, height };
}

function applyGeometry(card: HTMLElement, origin: PopupOrigin, rect: StoredRect) {
  const scale = Math.max(0.03, Math.min(0.6, origin.width / rect.width));
  const scaledHeight = rect.height * scale;
  const clipBottom =
    scaledHeight > origin.height
      ? Math.min(92, Math.max(0, (1 - origin.height / scaledHeight) * 100))
      : 0;
  card.style.setProperty("--popup-dx", `${origin.left - rect.left}px`);
  card.style.setProperty("--popup-dy", `${origin.top - rect.top}px`);
  card.style.setProperty("--popup-scale", `${scale}`);
  card.style.setProperty("--popup-clip-bottom", `${clipBottom}%`);
  card.dataset.popupRect = JSON.stringify(rect);
}

/** 异步内容把弹窗撑高时，边展开边修正几何，避免动画结束时卡片突然跳到新的居中位置 */
export function refreshPopupGeometry(card: HTMLElement) {
  const origin = readStored<PopupOrigin>(card.dataset.popupOrigin);
  const rect = measureCardLayout(card);
  if (!origin || !rect) return;
  applyGeometry(card, origin, rect);
}

/**
 * 面板关闭时的反向残影。
 *
 * <p>业务组件通常在 onConfirm/onCancel 里直接 setState(false)，Modal 内部无法
 * 阻止父组件卸载；所以监听 body 的移除记录，在 DOM 真正消失前克隆一份卡片，
 * 让它按打开时的反方向缩回触发按钮。
 */
export function ensurePopupExitObserver() {
  if (exitObserver || typeof document === "undefined" || !document.body) return;
  exitObserver = new MutationObserver((records) => {
    const cards = new Set<HTMLElement>();
    for (const record of records) {
      for (const node of record.removedNodes) {
        if (!(node instanceof Element)) continue;
        if (node instanceof HTMLElement && node.matches("[data-popup-card]")) {
          cards.add(node);
        }
        node.querySelectorAll<HTMLElement>("[data-popup-card]").forEach((card) => cards.add(card));
      }
    }
    cards.forEach((card) => animateExit(card));
  });
  exitObserver.observe(document.body, { childList: true, subtree: true });
}

function readStored<T>(value: string | undefined): T | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

function animateExit(card: HTMLElement) {
  if (prefersReducedMotion()) return;
  const origin = readStored<PopupOrigin>(card.dataset.popupOrigin);
  const rect = readStored<StoredRect>(card.dataset.popupRect);
  if (!origin || !rect || rect.width < 2 || rect.height < 2) return;

  const zIndex = Number(card.dataset.popupZ ?? 40) || 40;
  const storedBackdrop = readStored<StoredBackdrop>(card.dataset.popupBackdrop);
  const backdropBackground = storedBackdrop?.background || "rgba(8,12,20,0.34)";
  const backdropFilter = storedBackdrop?.backdropFilter || "blur(2px)";
  const scale = Math.max(0.03, Math.min(0.6, origin.width / rect.width));
  const scaledHeight = rect.height * scale;
  const clipBottom =
    scaledHeight > origin.height
      ? Math.min(92, Math.max(0, (1 - origin.height / scaledHeight) * 100))
      : 0;
  const dx = origin.left - rect.left;
  const dy = origin.top - rect.top;

  const backdrop = document.createElement("div");
  backdrop.dataset.popupGhostBackdrop = "true";
  backdrop.setAttribute("aria-hidden", "true");
  backdrop.style.cssText =
    `position:fixed;inset:0;pointer-events:none;background:${backdropBackground};` +
    `-webkit-backdrop-filter:${backdropFilter};backdrop-filter:${backdropFilter};z-index:${zIndex};`;
  document.body.appendChild(backdrop);

  const ghost = card.cloneNode(true) as HTMLElement;
  ghost.dataset.popupGhost = "true";
  ghost.removeAttribute("data-popup-card");
  ghost.removeAttribute("data-popup-origin");
  ghost.removeAttribute("data-popup-rect");
  ghost.removeAttribute("data-popup-z");
  ghost.removeAttribute("role");
  ghost.removeAttribute("aria-modal");
  ghost.setAttribute("aria-hidden", "true");
  ghost.classList.remove("popup-from-trigger", "animate-glass-in");
  ghost.style.cssText +=
    `position:fixed;left:${rect.left}px;top:${rect.top}px;` +
    `width:${rect.width}px;height:${rect.height}px;min-width:0;max-width:none;` +
    `max-height:none;margin:0;box-sizing:border-box;pointer-events:none;` +
    `background:var(--bg-a);` +
    `transform-origin:0 0;z-index:${zIndex + 1};will-change:transform,clip-path,opacity;`;
  document.body.appendChild(ghost);

  // 先把克隆层放到最终位置，再启动动画，避免出现一帧空白。
  void ghost.offsetWidth;

  const animation = ghost.animate(
    [
      {
        transform: "translate3d(0,0,0) scale(1)",
        clipPath: "inset(0 0 0 0 round var(--radius-lg))",
        opacity: 1,
        offset: 0,
      },
      {
        transform: `translate3d(${dx * 0.72}px,${dy * 0.72}px,0) scale(${1 - (1 - scale) * 0.72})`,
        clipPath: `inset(0 0 ${clipBottom * 0.72}% 0 round 14px)`,
        opacity: 1,
        offset: 0.72,
      },
      {
        transform: `translate3d(${dx}px,${dy}px,0) scale(${scale})`,
        clipPath: `inset(0 0 ${clipBottom}% 0 round 12px)`,
        opacity: 0,
        offset: 1,
      },
    ],
    {
      duration: 280,
      easing: "cubic-bezier(0.4, 0, 0.2, 1)",
      fill: "forwards",
    },
  );
  const backdropAnimation = backdrop.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: 220,
    easing: "ease-out",
    fill: "forwards",
  });

  let cleaned = false;
  const removeBackdrop = () => {
    if (backdrop.isConnected) backdrop.remove();
  };
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    ghost.remove();
    removeBackdrop();
  };
  animation.addEventListener("finish", cleanup);
  // 遮罩比卡片短，只移除自己，不能提前把还在收拢的卡片删掉。
  backdropAnimation.addEventListener("finish", removeBackdrop);
  window.setTimeout(cleanup, 600);
}
