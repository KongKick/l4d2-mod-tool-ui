import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";
import { GlassButton } from "./GlassButton";
import { cx } from "../lib/cx";
import {
  ensurePopupExitObserver,
  getPopupOrigin,
  measurePopupCard,
  refreshPopupGeometry,
  rememberPopupBackdrop,
} from "../lib/popupMotion";

/* ============================================================
   通用图片浏览器
   下载详情、Mod 详情等任何需要看多张大图的页面都可以直接复用。
   通过 portal 挂到 body，避免父级毛玻璃的 backdrop-filter 成为
   fixed 包含块，也避免被详情弹窗的 overflow 裁切。
   ============================================================ */

export interface ImageViewerProps {
  /** 已解析好的图片地址；组件只负责展示，不关心数据来自哪里 */
  images: string[];
  /** 首次打开的图片下标，越界会自动夹取 */
  initialIndex?: number;
  /** 顶部标题，例如「工坊图集」 */
  title?: string;
  /** 图片替代文本前缀，默认「图片」 */
  imageAlt?: string;
  /** 关闭查看器；焦点会还给打开它的元素 */
  onClose: () => void;
  /** 多弹窗叠加时的层级，默认 100 */
  zIndex?: number;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 4;
const ZOOM_STEP = 0.1;
/** Ctrl+滚轮每累积这么多像素，缩放一步，兼顾普通滚轮与触控板 */
const WHEEL_ZOOM_DELTA = 80;
/** 缩放画布四周留白，保证 100% 适应窗口时不会刚好顶出滚动条 */
const VIEWPORT_PADDING = 24;

/** 缩放锚点：x/y 是内容比例，offset 是鼠标/视口中心在可视区内的偏移 */
interface ZoomAnchor {
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
}

/** 把索引夹在有效范围内；空列表返回 0 */
function clampIndex(value: number, count: number): number {
  if (count <= 0) return 0;
  const safeValue = Number.isFinite(value) ? Math.trunc(value) : 0;
  return Math.min(Math.max(0, safeValue), count - 1);
}

/**
 * 图片浏览器。
 *
 * <p>支持上一张/下一张、缩略图跳转、左右方向键、缩放滑块与 Ctrl+滚轮缩放、
 * 放大后滚动查看、Esc 关闭和 Tab 焦点循环。图片加载失败时留在当前层重试，不再把用户甩到系统浏览器。
 */
export function ImageViewer({
  images,
  initialIndex = 0,
  title = "图片浏览",
  imageAlt = "图片",
  onClose,
  zIndex = 100,
}: ImageViewerProps) {
  const count = images.length;
  const [index, setIndex] = useState(() => clampIndex(initialIndex, count));
  const currentIndex = clampIndex(index, count);
  const currentSrc = images[currentIndex] ?? "";

  // 用「当前下标 + 图片长度 + 重试次数」判断当前图是否已加载，切图/重试时自然回到骨架。
  // 不把整段 base64/长 URL 放进 React key，避免大图 data URI 撑大内部键。
  const [reloadToken, setReloadToken] = useState(0);
  const imageKey = `${currentIndex}\u0000${currentSrc.length}\u0000${reloadToken}`;
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null);
  const loaded = loadedKey === imageKey;
  const failed = failedKey === imageKey;

  const [zoom, setZoom] = useState(1);
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
  const zoomPercent = Math.round(zoom * 100);
  const zoomTrackPercent = Math.max(
    0,
    Math.min(
      100,
      ((zoomPercent - ZOOM_MIN * 100) / (ZOOM_MAX * 100 - ZOOM_MIN * 100)) * 100,
    ),
  );

  const rootRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const thumbRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  // 图片查看器同样是按钮弹出的全屏面板；复用 Modal 的按钮 → 面板共享元素动效。
  // 它不经过 ui.tsx 的 Modal，所以这里单独挂同一套 origin / 离场残影逻辑。
  useLayoutEffect(() => {
    const card = rootRef.current;
    if (!card) return;
    if (card.dataset.popupBound === "true") return;
    card.dataset.popupBound = "true";
    ensurePopupExitObserver();
    card.dataset.popupCard = "true";
    card.dataset.popupZ = String(zIndex);
    rememberPopupBackdrop(card);
    measurePopupCard(card);

    const origin = getPopupOrigin();
    if (!origin) return;
    card.classList.remove("animate-glass-in");
    const rect = card.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    const scale = Math.max(0.03, Math.min(0.6, origin.width / rect.width));
    const scaledHeight = rect.height * scale;
    const clipBottom =
      scaledHeight > origin.height
        ? Math.min(92, Math.max(0, (1 - origin.height / scaledHeight) * 100))
        : 0;

    card.dataset.popupOrigin = JSON.stringify(origin);
    card.style.setProperty("--popup-dx", `${origin.left - rect.left}px`);
    card.style.setProperty("--popup-dy", `${origin.top - rect.top}px`);
    card.style.setProperty("--popup-scale", `${scale}`);
    card.style.setProperty("--popup-clip-bottom", `${clipBottom}%`);
    card.dataset.popupOpening = "true";
    card.classList.add("popup-from-trigger");

    let openingTimer = 0;
    const finishOpen = () => {
      if (card.dataset.popupOpening !== "true") return;
      delete card.dataset.popupOpening;
      if (openingTimer) window.clearTimeout(openingTimer);
      if (card.isConnected) measurePopupCard(card);
    };
    const onAnimationEnd = (event: AnimationEvent) => {
      if (event.target !== card) return;
      card.classList.remove("popup-from-trigger");
      finishOpen();
    };
    card.addEventListener("animationend", onAnimationEnd);
    openingTimer = window.setTimeout(finishOpen, 420);
  }, [zIndex]);

  useEffect(() => {
    const card = rootRef.current;
    if (!card) return;
    const observer = new ResizeObserver(() => {
      if (card.dataset.popupOpening === "true") {
        refreshPopupGeometry(card);
        return;
      }
      measurePopupCard(card);
    });
    observer.observe(card);
    const onResize = () => {
      if (card.dataset.popupOpening === "true") {
        refreshPopupGeometry(card);
        return;
      }
      measurePopupCard(card);
    };
    window.addEventListener("resize", onResize);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, []);
  /** 缩放前记录滚动位置比例，缩放后按新内容尺寸恢复，避免放大时总是跳回中心 */
  const zoomAnchorRef = useRef<ZoomAnchor | null>(null);
  /** Ctrl+滚轮累计量，避免触控板每个小 delta 都跳 10% */
  const wheelAccumulatorRef = useRef(0);
  const titleId = useId();
  const countId = useId();

  /** 切到指定下标，越界夹取；换图时缩放回到 100% 并回到画布起点 */
  const goTo = useCallback(
    (next: number) => {
      setIndex(clampIndex(next, count));
      setZoom(1);
      wheelAccumulatorRef.current = 0;
      zoomAnchorRef.current = null;
      const viewport = viewportRef.current;
      if (viewport) {
        viewport.scrollLeft = 0;
        viewport.scrollTop = 0;
      }
    },
    [count],
  );

  /** 读取画布可视区尺寸；滚动条出现后 clientWidth/Height 会变小，也要同步 */
  const measureViewport = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const width = viewport.clientWidth;
    const height = viewport.clientHeight;
    setViewportSize((previous) =>
      previous.width === width && previous.height === height
        ? previous
        : { width, height },
    );
  }, []);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    measureViewport();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measureViewport);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [measureViewport]);

  /** 调整缩放：默认锚定视口中心；Ctrl+滚轮可传入鼠标位置，缩放后仍停在原内容点 */
  const applyZoom = useCallback(
    (next: number | ((value: number) => number), anchorOverride?: ZoomAnchor) => {
      const viewport = viewportRef.current;
      if (anchorOverride) {
        zoomAnchorRef.current = anchorOverride;
      } else if (viewport) {
        const offsetX = viewport.clientWidth / 2;
        const offsetY = viewport.clientHeight / 2;
        zoomAnchorRef.current = {
          x:
            (viewport.scrollLeft + offsetX) /
            Math.max(1, viewport.scrollWidth),
          y:
            (viewport.scrollTop + offsetY) /
            Math.max(1, viewport.scrollHeight),
          offsetX,
          offsetY,
        };
      } else {
        zoomAnchorRef.current = null;
      }
      setZoom((previous) => {
        const requested = typeof next === "function" ? next(previous) : next;
        return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(requested * 10) / 10));
      });
    },
    [],
  );

  useLayoutEffect(() => {
    const anchor = zoomAnchorRef.current;
    if (!anchor) return;
    zoomAnchorRef.current = null;
    const viewport = viewportRef.current;
    if (!viewport) return;

    viewport.scrollLeft = anchor.x * viewport.scrollWidth - anchor.offsetX;
    viewport.scrollTop = anchor.y * viewport.scrollHeight - anchor.offsetY;
  }, [zoom]);

  // Ctrl+滚轮缩放：必须用原生非 passive 监听，才能拦掉 WebView 的页面缩放/滚动
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      event.stopPropagation();

      const rect = viewport.getBoundingClientRect();
      const offsetX = Math.min(
        Math.max(0, event.clientX - rect.left),
        viewport.clientWidth,
      );
      const offsetY = Math.min(
        Math.max(0, event.clientY - rect.top),
        viewport.clientHeight,
      );
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      wheelAccumulatorRef.current += delta;
      if (Math.abs(wheelAccumulatorRef.current) < WHEEL_ZOOM_DELTA) return;

      const direction = wheelAccumulatorRef.current < 0 ? 1 : -1;
      wheelAccumulatorRef.current = 0;
      applyZoom(
        (value) => value + direction * ZOOM_STEP,
        {
          x: (viewport.scrollLeft + offsetX) / Math.max(1, viewport.scrollWidth),
          y: (viewport.scrollTop + offsetY) / Math.max(1, viewport.scrollHeight),
          offsetX,
          offsetY,
        },
      );
    };

    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [applyZoom]);

  // 打开时锁滚动、记录来源焦点；关闭时把焦点还给原来的缩略图/按钮
  useEffect(() => {
    const active = document.activeElement;
    restoreFocusRef.current = active instanceof HTMLElement ? active : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    rootRef.current?.focus({ preventScroll: true });

    return () => {
      document.body.style.overflow = previousOverflow;
      const target = restoreFocusRef.current;
      if (target && target !== document.body && target.isConnected) {
        target.focus({ preventScroll: true });
      }
    };
  }, []);

  // 键盘：Esc 关闭、左右切换、Tab 在查看器内部循环；capture 避免父级列表抢键
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }

      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        // 焦点在缩放滑块上时把左右键留给原生 range，否则会一边调缩放一边切图
        const onRange =
          event.target instanceof HTMLInputElement && event.target.type === "range";
        if (onRange) return;
        event.preventDefault();
        event.stopPropagation();
        goTo(currentIndex + (event.key === "ArrowLeft" ? -1 : 1));
        return;
      }

      if (event.key !== "Tab") return;

      const root = rootRef.current;
      if (!root) return;
      const focusables = Array.from(
        root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((element) => element.getClientRects().length > 0);

      if (focusables.length === 0) {
        event.preventDefault();
        root.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;

      if (active === root || !root.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [currentIndex, goTo, onClose]);

  // 预取相邻图片：点下一张时尽量直接从浏览器缓存出图，避免每张都等后端代理
  useEffect(() => {
    if (count < 2) return;
    for (const neighbor of [currentIndex - 1, currentIndex + 1]) {
      if (neighbor < 0 || neighbor >= count) continue;
      const preload = new Image();
      preload.decoding = "async";
      preload.src = images[neighbor];
    }
  }, [count, currentIndex, images]);

  // 缩略图跟随当前图片滚到可视区域中间，图片多时也能看到当前项
  useEffect(() => {
    const strip = stripRef.current;
    const thumb = thumbRefs.current[currentIndex];
    if (!strip || !thumb) return;

    const stripRect = strip.getBoundingClientRect();
    const thumbRect = thumb.getBoundingClientRect();
    const target =
      strip.scrollLeft +
      thumbRect.left -
      stripRect.left -
      (stripRect.width - thumbRect.width) / 2;
    const max = Math.max(0, strip.scrollWidth - strip.clientWidth);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    strip.scrollTo({
      left: Math.min(Math.max(0, target), max),
      behavior: reduced ? "auto" : "smooth",
    });
  }, [currentIndex]);

  const previous = currentIndex > 0;
  const next = currentIndex < count - 1;

  const hasViewport = viewportSize.width > 0 && viewportSize.height > 0;
  const fitScale =
    dimensions && hasViewport
      ? Math.min(
          Math.max(1, viewportSize.width - VIEWPORT_PADDING * 2) / dimensions.width,
          Math.max(1, viewportSize.height - VIEWPORT_PADDING * 2) / dimensions.height,
          1,
        )
      : 1;
  const sized = Boolean(dimensions && hasViewport);
  const renderWidth = dimensions && sized
    ? Math.max(1, Math.round(dimensions.width * fitScale * zoom))
    : undefined;
  const renderHeight = dimensions && sized
    ? Math.max(1, Math.round(dimensions.height * fitScale * zoom))
    : undefined;

  return createPortal(
    <div
      className="image-viewer-backdrop fixed inset-0 grid place-items-center bg-[color-mix(in_srgb,var(--bg-a)_58%,transparent)] p-4 backdrop-blur-[var(--blur-lg)]"
      style={{ zIndex }}
      onClick={(event) => {
        // 查看器是 portal 出来的，React 事件仍会往父级 Modal 冒泡；这里一并截断
        event.stopPropagation();
        onClose();
      }}
    >
      <div
        ref={rootRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={countId}
        className="glass-raised animate-glass-in flex h-[min(88vh,860px)] max-h-full w-[min(1180px,94vw)] max-w-full flex-col overflow-hidden rounded-[var(--radius-lg)] outline-none motion-reduce:animate-none"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-3">
          <span className="tile h-8 w-8 text-[var(--accent)]">
            <Icon name="image" size={15} />
          </span>
          <div className="min-w-0 flex-1">
            <h3 id={titleId} className="truncate text-[13.5px] font-semibold text-ink">
              {title}
            </h3>
            <p
              id={countId}
              className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-dim"
            >
              <span className="shrink-0">
                {count > 0 ? `第 ${currentIndex + 1} / ${count} 张` : "暂无图片"}
              </span>
              {loaded && dimensions && (
                <>
                  <span className="text-faint">·</span>
                  <span className="truncate font-mono text-[10.5px] text-faint">
                    {dimensions.width} × {dimensions.height}
                  </span>
                </>
              )}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1" role="group" aria-label="图片缩放控制">
            <GlassButton
              variant="ghost"
              size="xs"
              square
              aria-label="缩小图片"
              title="缩小图片"
              disabled={zoom <= ZOOM_MIN}
              onClick={() => applyZoom((value) => value - ZOOM_STEP)}
            >
              <Icon name="minus" size={12} />
            </GlassButton>
            <div className="relative h-[18px] w-20 shrink-0 sm:w-24">
              <div className="pointer-events-none absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 overflow-hidden rounded-full bg-[var(--inset)]">
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-75 motion-reduce:transition-none"
                  style={{ width: `${Math.max(2, zoomTrackPercent)}%` }}
                />
              </div>
              <input
                type="range"
                className="range-glass relative w-full"
                min={ZOOM_MIN * 100}
                max={ZOOM_MAX * 100}
                step={ZOOM_STEP * 100}
                value={zoomPercent}
                aria-label="图片缩放"
                aria-valuetext={`${zoomPercent}%`}
                title={`图片缩放 ${zoomPercent}%`}
                onChange={(event) => applyZoom(Number(event.currentTarget.value) / 100)}
              />
            </div>
            <GlassButton
              variant="ghost"
              size="xs"
              square
              aria-label="放大图片"
              title="放大图片"
              disabled={zoom >= ZOOM_MAX}
              onClick={() => applyZoom((value) => value + ZOOM_STEP)}
            >
              <Icon name="plus" size={12} />
            </GlassButton>
            <button
              type="button"
              className="w-11 shrink-0 rounded-[var(--radius-sm)] px-1 py-0.5 text-right font-mono text-[10.5px] text-faint transition-colors hover:text-ink focus-visible:outline-none focus-visible:shadow-[var(--glow)]"
              aria-label={`恢复适应窗口，当前缩放 ${zoomPercent}%`}
              title="恢复适应窗口（100%）"
              onClick={() => applyZoom(1)}
            >
              {zoomPercent}%
            </button>
          </div>
          <GlassButton
            variant="ghost"
            size="sm"
            square
            aria-label="关闭图片浏览"
            title="关闭图片浏览"
            onClick={onClose}
          >
            <Icon name="close" size={15} />
          </GlassButton>
        </header>

        <main className="relative min-h-0 flex-1 overflow-hidden bg-[var(--card-bg-soft)]">
          {/* 缩放画布：内容小于视口时居中，放大后由原生滚动条平移查看 */}
          <div
            ref={viewportRef}
            className="absolute inset-0 overflow-auto overscroll-contain"
          >
            {!failed && currentSrc && (
              <div className="flex min-h-full w-max min-w-full items-center justify-center p-6">
                <img
                  key={imageKey}
                  src={currentSrc}
                  alt={`${imageAlt} ${currentIndex + 1}`}
                  draggable={false}
                  style={
                    sized && renderWidth !== undefined && renderHeight !== undefined
                      ? { width: renderWidth, height: renderHeight }
                      : undefined
                  }
                  className={cx(
                    "block shrink-0 rounded-[var(--radius)] object-contain shadow-[var(--shadow-lg)] transition-opacity duration-200 motion-reduce:transition-none",
                    sized ? "max-h-none max-w-none" : "max-h-full max-w-full",
                    loaded ? "opacity-100" : "opacity-0",
                  )}
                  onLoad={(event) => {
                    setLoadedKey(imageKey);
                    setFailedKey(null);
                    setDimensions({
                      width: event.currentTarget.naturalWidth,
                      height: event.currentTarget.naturalHeight,
                    });
                  }}
                  onError={() => {
                    setFailedKey(imageKey);
                    setLoadedKey(null);
                  }}
                  onClick={(event) => event.stopPropagation()}
                />
              </div>
            )}
          </div>

          {!loaded && !failed && count > 0 && (
            <div className="glass-soft absolute inset-4 grid place-items-center rounded-[var(--radius)]" aria-hidden="true">
              <div className="flex flex-col items-center gap-2 text-faint">
                <Icon name="image" size={24} className="opacity-45" />
                <span className="text-[11px]">正在加载原图…</span>
              </div>
            </div>
          )}

          {failed && (
            <div className="absolute inset-0 grid place-items-center p-4">
              <div className="glass-soft flex max-w-[min(520px,80%)] flex-col items-center gap-2 px-8 py-9 text-center">
                <span className="tile h-10 w-10 text-[var(--danger)]">
                  <Icon name="alert" size={18} />
                </span>
                <p className="text-[12.5px] font-medium text-dim">图片加载失败</p>
                <p className="max-w-[46ch] break-all text-[10.5px] leading-relaxed text-faint">
                  {currentSrc || "图片地址为空"}
                </p>
                <GlassButton
                  size="sm"
                  variant="glass"
                  onClick={() => setReloadToken((token) => token + 1)}
                >
                  重试
                </GlassButton>
              </div>
            </div>
          )}

          {count > 1 && (
            <>
              <button
                type="button"
                className="btn btn-glass btn-square absolute top-1/2 left-3 z-20 h-10 w-10 -translate-y-1/2 rounded-full shadow-[var(--shadow-md)]"
                aria-label="上一张"
                title="上一张"
                disabled={!previous}
                onClick={() => goTo(currentIndex - 1)}
              >
                <Icon name="chevron" size={18} className="rotate-180" />
              </button>
              <button
                type="button"
                className="btn btn-glass btn-square absolute top-1/2 right-3 z-20 h-10 w-10 -translate-y-1/2 rounded-full shadow-[var(--shadow-md)]"
                aria-label="下一张"
                title="下一张"
                disabled={!next}
                onClick={() => goTo(currentIndex + 1)}
              >
                <Icon name="chevron" size={18} />
              </button>
            </>
          )}
        </main>

        {count > 1 && (
          <footer className="flex shrink-0 items-center gap-3 border-t border-line px-4 py-3">
            <div
              ref={stripRef}
              className="relative flex min-w-0 flex-1 gap-2 overflow-x-auto pb-0.5"
            >
              {images.map((src, itemIndex) => {
                const active = itemIndex === currentIndex;
                return (
                  <button
                    key={itemIndex}
                    ref={(element) => {
                      thumbRefs.current[itemIndex] = element;
                    }}
                    type="button"
                    className={cx(
                      "relative h-12 w-[72px] shrink-0 overflow-hidden rounded-[var(--radius-sm)] border bg-[var(--inset)] transition-all motion-reduce:transition-none",
                      active
                        ? "border-[var(--accent)] opacity-100 shadow-[var(--glow)]"
                        : "border-line opacity-65 hover:border-line-strong hover:opacity-100",
                      "focus-visible:outline-none focus-visible:shadow-[var(--glow)]",
                    )}
                    aria-label={`查看第 ${itemIndex + 1} 张图片`}
                    aria-current={active ? "true" : undefined}
                    title={`第 ${itemIndex + 1} 张`}
                    onClick={() => goTo(itemIndex)}
                  >
                    <img
                      src={src}
                      alt=""
                      loading="lazy"
                      draggable={false}
                      className="h-full w-full object-cover"
                    />
                  </button>
                );
              })}
            </div>
            <span className="hidden shrink-0 text-[10.5px] text-faint lg:block">
              Ctrl+滚轮 缩放 · ← → 切换 · Esc 关闭
            </span>
          </footer>
        )}
      </div>
    </div>,
    document.body,
  );
}
