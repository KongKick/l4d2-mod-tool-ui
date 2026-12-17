import { Fragment } from "react";

/** 转义正则特殊字符，避免关键词里的 . * ( 等符号被当作正则语法 */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 搜索关键词高亮：忽略大小写保留原文大小写，命中片段用主题强调色标记。
 *
 * <p>支持多关键词，按最长关键词优先匹配，避免短词把长词拆成多段。
 * 路径统一按 "/" 比较，兼容用户输入反斜杠。
 */
export function HighlightText({ text, terms }: { text: string; terms: string[] }) {
  const normalized = Array.from(
    new Set(terms.map((term) => term.replace(/\\/g, "/")).filter(Boolean)),
  );
  if (normalized.length === 0 || !text) return <>{text}</>;

  const source = text.replace(/\\/g, "/");
  const pattern = normalized
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|");
  const parts = source.split(new RegExp(`(${pattern})`, "gi"));

  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <mark
            key={index}
            data-search-hit="true"
            className="rounded-[3px] bg-[color-mix(in_srgb,var(--accent)_32%,transparent)] px-px text-ink"
          >
            {part}
          </mark>
        ) : (
          <Fragment key={index}>{part}</Fragment>
        ),
      )}
    </>
  );
}