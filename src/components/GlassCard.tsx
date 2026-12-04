import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "../lib/cx";

type Tone = "default" | "soft" | "raised";

interface Props extends HTMLAttributes<HTMLDivElement> {
  /** 玻璃层次：default 主卡片 / soft 内嵌区块 / raised 浮层 */
  tone?: Tone;
  /** 是否使用内置内边距 */
  padded?: boolean;
  children?: ReactNode;
}

const TONE_CLASS: Record<Tone, string> = {
  default: "glass-card",
  soft: "glass-soft",
  raised: "glass-raised",
};

/**
 * 毛玻璃卡片。
 *
 * <p>材质由 .glass-card 等类提供（原生 backdrop-filter: blur(10px)），
 * 这里只负责层次与内边距，避免每个页面重复写模糊参数。
 */
export function GlassCard({ tone = "default", padded = true, className, children, ...rest }: Props) {
  return (
    <div
      {...rest}
      className={cx(TONE_CLASS[tone], padded && "p-4", "relative min-w-0", className)}
    >
      {children}
    </div>
  );
}
