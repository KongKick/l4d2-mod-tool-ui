/**
 * 轻量 className 拼接。
 *
 * 只做真值过滤，不引入 clsx 依赖；条件类名直接写 `cond && "class"`。
 */
export function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(" ");
}
