import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "../lib/cx";

type Variant = "primary" | "glass" | "ghost" | "danger";
type Size = "md" | "sm" | "xs";

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  /** 仅图标：正方形按钮 */
  square?: boolean;
  children?: ReactNode;
}

const VARIANT_CLASS: Record<Variant, string> = {
  primary: "btn-primary",
  glass: "btn-glass",
  ghost: "btn-ghost",
  danger: "btn-danger",
};

const SIZE_CLASS: Record<Size, string> = {
  md: "",
  sm: "btn-sm",
  xs: "btn-xs",
};

/**
 * 毛玻璃按钮。
 *
 * <p>四种语气共用同一套高度与圆角：primary 用于主操作，glass 用于次级操作，
 * ghost 用于工具栏，danger 用于删除类不可逆操作。
 */
export function GlassButton({
  variant = "glass",
  size = "md",
  square = false,
  className,
  type = "button",
  children,
  ...rest
}: Props) {
  return (
    <button
      {...rest}
      type={type}
      className={cx("btn", VARIANT_CLASS[variant], SIZE_CLASS[size], square && "btn-square", className)}
    >
      {children}
    </button>
  );
}
