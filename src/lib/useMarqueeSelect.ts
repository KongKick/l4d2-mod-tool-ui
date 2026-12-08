/**
 * 列表行（表格行或卡片行）的「资源管理器式」多选。
 *
 * <p>交互对齐 Windows 桌面：
 * - 空白处按住左键拖拽 → 拉出选框，框到的行都被选中（按 Ctrl 时为追加）；
 * - 单击行 → 只选中该行；单击空白 → 清空；
 * - Shift + 单击 → 从上次点击处连选；
 * - Ctrl + 单击 → 反选单行；
 * - 拖拽中按 Esc → 还原成拖拽前的选择。
 *
 * <p>实现要点：
 * - 用 Pointer Events + setPointerCapture，鼠标拖出容器外也能持续收到事件；
 * - 位移小于 4px 视为点击，避免"手抖"变成框选；
 * - 靠近上下边缘时按帧自动滚动，方便跨屏选择；
 * - 选框只按行与矩形的纵向重叠判定，不要求完整包住行，符合 Windows 手感。
 * - 行可以是 tr，也可以是卡片 div，只要带 data-row-key 并匹配 rowSelector。
 */

import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

/** 选框在容器内容坐标系中的位置（容器需 position: relative） */
export interface MarqueeBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Options {
  /** 滚动容器：既是事件源，也是选框的定位父级 */
  containerRef: RefObject<HTMLElement | null>;
  /** 行选择器；行元素必须带 data-row-key */
  rowSelector: string;
  /** 当前可见行顺序，用于 Shift 连选 */
  orderedKeys: string[];
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  /** 关闭时完全不接管鼠标事件（例如隐藏了勾选列） */
  enabled: boolean;
}

/** 这些元素上的点击交给它们自己处理，不触发框选与行选中 */
const INTERACTIVE = 'button, a, input, label, select, textarea, [role="button"], [data-no-marquee]';
/** 超过这个位移才算拖拽 */
const DRAG_THRESHOLD = 4;
/** 距上下边缘多少像素开始自动滚动 */
const EDGE_ZONE = 28;
/** 每帧自动滚动的像素 */
const SCROLL_STEP = 14;

/**
 * 挂载行多选交互。
 *
 * @returns 当前选框位置；null 表示未在拖拽
 */
export function useMarqueeSelect({
  containerRef,
  rowSelector,
  orderedKeys,
  selected,
  onChange,
  enabled,
}: Options): MarqueeBox | null {
  const [box, setBox] = useState<MarqueeBox | null>(null);

  // 事件回调里要读最新值，用 ref 避免每次都重绑监听
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const keysRef = useRef(orderedKeys);
  keysRef.current = orderedKeys;
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  /** Shift 连选的锚点 */
  const anchorRef = useRef<string | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !enabled) {
      setBox(null);
      return;
    }

    let active = false;
    let pointerId = -1;
    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let lastY = 0;
    /** null = 尚未越过拖拽阈值 */
    let base: Set<string> | null = null;
    let pressedKey: string | null = null;
    let preDrag: Set<string> | null = null;
    let scrollDir = 0;
    let raf = 0;

    const rows = () => Array.from(el.querySelectorAll<HTMLElement>(rowSelector));

    /** 选框矩形：鼠标坐标先裁剪到容器可见区域内 */
    const clipped = () => {
      const elRect = el.getBoundingClientRect();
      const left = Math.min(startX, lastX);
      const top = Math.min(startY, lastY);
      const right = Math.max(startX, lastX);
      const bottom = Math.max(startY, lastY);
      return {
        elRect,
        left: Math.max(left, elRect.left),
        top: Math.max(top, elRect.top),
        right: Math.min(right, elRect.right),
        bottom: Math.min(bottom, elRect.bottom),
      };
    };

    /** 刷新选框位置并重算选中项（每次都从 base 重新推导，缩框能自动取消） */
    const paint = () => {
      if (!base) return;
      const { elRect, left, top, right, bottom } = clipped();
      setBox({
        left: left - elRect.left + el.scrollLeft,
        top: top - elRect.top + el.scrollTop,
        width: Math.max(0, right - left),
        height: Math.max(0, bottom - top),
      });
      const next = new Set(base);
      for (const row of rows()) {
        const key = row.dataset.rowKey;
        if (!key) continue;
        const rect = row.getBoundingClientRect();
        if (rect.bottom <= top || rect.top >= bottom) continue;
        next.add(key);
      }
      changeRef.current(next);
    };

    /** 进入拖拽态：禁用文本选择，并清掉可能已产生的选区 */
    const beginDrag = (append: boolean) => {
      el.classList.add("is-marquee");
      window.getSelection()?.removeAllRanges();
      base = append ? new Set(selectedRef.current) : new Set<string>();
      // 触屏滚动的场景由浏览器接管；鼠标/触控笔拉框时才禁用文本选择
      if (!raf) raf = requestAnimationFrame(tick);
    };

    /** 拖到边缘时的自动滚动，滚动后再重算一次选框 */
    const tick = () => {
      raf = 0;
      if (!active) return;
      if (scrollDir !== 0) {
        const before = el.scrollTop;
        el.scrollTop = before + scrollDir * SCROLL_STEP;
        if (el.scrollTop !== before) paint();
      }
      raf = requestAnimationFrame(tick);
    };

    /** 结束本次交互并清掉所有临时状态 */
    const stop = () => {
      active = false;
      pointerId = -1;
      base = null;
      pressedKey = null;
      preDrag = null;
      scrollDir = 0;
      el.classList.remove("is-marquee");
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      setBox(null);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const target = event.target as Element | null;
      if (!target) return;
      if (target.closest(INTERACTIVE)) return;
      // 表头不参与选择；卡片式列表没有表头，此判断自然不命中
      if (target.closest("thead")) return;

      // 点在滚动条上时不介入，否则拖动滚动条会被误判成框选
      const elRect = el.getBoundingClientRect();
      if (event.clientX - elRect.left > el.clientWidth) return;
      if (event.clientY - elRect.top > el.clientHeight) return;

      // 阻止原生文本选择，否则拖拽时会划出一片蓝色选字
      event.preventDefault();

      active = true;
      pointerId = event.pointerId;
      startX = lastX = event.clientX;
      startY = lastY = event.clientY;
      base = null;
      scrollDir = 0;
      preDrag = new Set(selectedRef.current);
      const row = target.closest<HTMLElement>(rowSelector);
      pressedKey = row?.dataset.rowKey ?? null;
      el.setPointerCapture(event.pointerId);
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!active || event.pointerId !== pointerId) return;
      lastX = event.clientX;
      lastY = event.clientY;

      if (base === null) {
        if (Math.abs(lastX - startX) < DRAG_THRESHOLD && Math.abs(lastY - startY) < DRAG_THRESHOLD) return;
        // Ctrl / Cmd 按住时为追加选择，否则以空集重新开始
        beginDrag(event.ctrlKey || event.metaKey);
      }

      const elRect = el.getBoundingClientRect();
      if (lastY < elRect.top + EDGE_ZONE) scrollDir = -1;
      else if (lastY > elRect.bottom - EDGE_ZONE) scrollDir = 1;
      else scrollDir = 0;

      paint();
    };

    const onPointerUp = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      const dragged = base !== null;
      const key = pressedKey;
      const previous = preDrag;
      const keys = keysRef.current;

      if (el.hasPointerCapture(event.pointerId)) {
        el.releasePointerCapture(event.pointerId);
      }
      stop();

      // 已经框选过就不再按单击处理
      if (dragged) return;

      // 单击空白：清空选择
      if (!key) {
        if (!event.ctrlKey && !event.metaKey && !event.shiftKey) changeRef.current(new Set());
        return;
      }

      // Shift 连选：锚点到当前行（含两端）
      if (event.shiftKey && anchorRef.current) {
        const from = keys.indexOf(anchorRef.current);
        const to = keys.indexOf(key);
        if (from >= 0 && to >= 0) {
          const [lo, hi] = from <= to ? [from, to] : [to, from];
          changeRef.current(new Set(keys.slice(lo, hi + 1)));
          return;
        }
      }

      // Ctrl 反选单行
      if (event.ctrlKey || event.metaKey) {
        const next = new Set(selectedRef.current);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        changeRef.current(next);
        anchorRef.current = key;
        return;
      }

      // 普通单击：只保留这一行；已只选中它时不重复 setState
      if (!previous || previous.size !== 1 || !previous.has(key)) {
        changeRef.current(new Set([key]));
      }
      anchorRef.current = key;
    };

    const onPointerCancel = () => stop();

    /**
     * 拖拽时浏览器仍可能从文本节点起选（尤其在 td 内按下时）。
     * 只在选框生效期间拦截 selectstart，不影响正常的双击选词。
     */
    const onSelectStart = (event: Event) => {
      if (base !== null) event.preventDefault();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || base === null || !preDrag) return;
      const previous = preDrag;
      stop();
      changeRef.current(previous);
    };

    el.addEventListener("pointerdown", onPointerDown);
    el.addEventListener("pointermove", onPointerMove);
    el.addEventListener("pointerup", onPointerUp);
    el.addEventListener("pointercancel", onPointerCancel);
    el.addEventListener("selectstart", onSelectStart);
    window.addEventListener("keydown", onKeyDown);

    return () => {
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("pointermove", onPointerMove);
      el.removeEventListener("pointerup", onPointerUp);
      el.removeEventListener("pointercancel", onPointerCancel);
      el.removeEventListener("selectstart", onSelectStart);
      window.removeEventListener("keydown", onKeyDown);
      el.classList.remove("is-marquee");
      if (raf) cancelAnimationFrame(raf);
    };
  }, [containerRef, enabled, rowSelector]);

  return box;
}
