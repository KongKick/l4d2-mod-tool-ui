import { useCallback, useEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./Icon";

/**
 * 通用悬浮信息卡。
 *
 * <p>表格里的原生 title 会弹出系统黄框，和毛玻璃界面完全割裂；这里用 portal +
 * fixed 定位画一张毛玻璃卡片，横向自动收进视口、纵向按可用空间上下翻转。
 *
 * <p>用法：`const hover = useHoverCard()`，单元格上 `{...hover.bind({...})}`，
 * 最后把 `hover.node` 放到组件树末尾即可。锚点用鼠标进入时的元素矩形计算，
 * 因此滚动、缩放后需要自动收起。
 */

/** 卡片内容：所有字段可选，按传入了什么决定渲染哪几块 */
export interface HoverCardContent {
  icon?: IconName;
  /** 主标题 */
  title: ReactNode;
  /** 标题下的等宽副标题，一般是文件名 */
  subtitle?: ReactNode;
  /** 键值行，如 作者 / 版本 */
  rows?: Array<{ label: string; value: ReactNode }>;
  /** 描述段落，超长按行数截断 */
  desc?: ReactNode;
  /** 底部弱化文字，一般是完整路径 */
  footer?: ReactNode;
}

interface HoverCardState {
  content: HoverCardContent;
  left: number;
  /** 向下展开时用 top，向上展开时改用 bottom，省去量高度的两趟渲染 */
  top?: number;
  bottom?: number;
}

const DEFAULT_WIDTH = 340;
/** 卡片与鼠标之间的偏移：落在光标右下方 */
const OFFSET_X = 14;
const OFFSET_Y = 18;
/** 估算卡片高度：光标下方空间不够时改为向上展开 */
const ESTIMATED_HEIGHT = 210;

export function useHoverCard(options?: { delay?: number; width?: number }) {
  const { delay = 450, width = DEFAULT_WIDTH } = options ?? {};
  const [card, setCard] = useState<HoverCardState | null>(null);
  const timer = useRef<number | null>(null);
  const cursor = useRef({ x: 0, y: 0 });

  const clearTimer = useCallback(() => {
    if (timer.current) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  const close = useCallback(() => {
    clearTimer();
    setCard(null);
  }, [clearTimer]);

  /** 绑定到任意单元格：记录光标位置，延迟后再出卡片，扫过表格时不乱闪 */
  const bind = useCallback(
    (content: HoverCardContent) => ({
      onMouseEnter(event: ReactMouseEvent<HTMLElement>) {
        cursor.current = { x: event.clientX, y: event.clientY };
        clearTimer();
        timer.current = window.setTimeout(() => {
          const { x, y } = cursor.current;
          const viewportW = window.innerWidth;
          const viewportH = window.innerHeight;
          // 右边缘放不下时翻到光标左侧，左边缘放不下时贴边
          const left = Math.max(
            8,
            Math.min(
              x + OFFSET_X + width + 12 > viewportW ? x - OFFSET_X - width : x + OFFSET_X,
              viewportW - width - 12,
            ),
          );
          // 下方放不下时改为向上展开：以光标为基准锚定底边
          setCard(
            y + OFFSET_Y + ESTIMATED_HEIGHT + 12 > viewportH
              ? { content, left, bottom: viewportH - y + OFFSET_Y }
              : { content, left, top: y + OFFSET_Y },
          );
        }, delay);
      },
      /** 鼠标在单元格内移动时更新参考点，出卡片时更贴近当前光标 */
      onMouseMove(event: ReactMouseEvent<HTMLElement>) {
        cursor.current = { x: event.clientX, y: event.clientY };
      },
      onMouseLeave: close,
    }),
    [clearTimer, close, delay, width],
  );

  // 滚动或缩放后锚点坐标失效，直接收起
  useEffect(() => {
    if (!card) return;
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [card, close]);

  // 卸载时清掉未触发的延迟定时器
  useEffect(() => () => clearTimer(), [clearTimer]);

  return {
    bind,
    /** 需要挂在组件树末尾的浮层节点 */
    node: card ? <HoverCard state={card} width={width} /> : null,
  };
}

function HoverCard({ state, width }: { state: HoverCardState; width: number }) {
  const { content } = state;
  return createPortal(
    <div
      className="hover-card"
      role="tooltip"
      style={{ left: state.left, top: state.top, bottom: state.bottom, width }}
    >
      <div className="hover-card-head">
        {content.icon && (
          <span className="hover-card-icon">
            <Icon name={content.icon} size={15} />
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="hover-card-title">{content.title}</span>
          {content.subtitle && <span className="hover-card-sub">{content.subtitle}</span>}
        </span>
      </div>

      {content.rows && content.rows.length > 0 && (
        <div className="hover-card-rows">
          {content.rows.map((row) => (
            <span key={row.label} className="contents">
              <span className="hover-card-label">{row.label}</span>
              <span className="hover-card-value">{row.value}</span>
            </span>
          ))}
        </div>
      )}

      {content.desc && <p className="hover-card-desc">{content.desc}</p>}
      {content.footer && <span className="hover-card-path">{content.footer}</span>}
    </div>,
    document.body,
  );
}
