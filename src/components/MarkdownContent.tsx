/**
 * AI 回复的 Markdown 渲染组件。
 *
 * <p>使用 react-markdown + remark-gfm（表格、任务列表、删除线等）+ remark-breaks（保留 AI 常见的单换行），
 * 默认不渲染原始 HTML，避免模型输出注入脚本；具体排版样式统一放在 index.css 的 .agent-md 下，跟随主题变量。
 */

import { memo } from "react";
import Markdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";

/** 自定义节点：链接新窗口打开；表格外包一层横向滚动容器，窄窗口下不撑破气泡 */
const COMPONENTS: Components = {
  a: ({ children, href }) => (
    <a href={href} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  ),
  table: ({ children }) => (
    <div className="agent-md-table-wrap">
      <table>{children}</table>
    </div>
  ),
};

function MarkdownContentImpl({
  text,
  streaming = false,
}: {
  text: string;
  streaming?: boolean;
}) {
  return (
    <div className={streaming ? "agent-md is-streaming" : "agent-md"}>
      <Markdown remarkPlugins={[remarkGfm, remarkBreaks]} components={COMPONENTS}>
        {normalizeAiMarkdown(text)}
      </Markdown>
    </div>
  );
}

/**
 * 修复 AI 常见输出里「加粗右边界紧贴中文标点 + 正文」导致 CommonMark 不识别加粗的问题。
 * 例如 `**先说结论：**有 3 组`：`**` 前是中文冒号（标点）、后紧跟汉字，按 CommonMark 规则不算右闭合；
 * 在闭合 `**` 后插入零宽实体 `&#8203;` 即可让标点规则成立，视觉上不产生空格。
 * 代码块（``` / ~~~）与行内 `code` 内部原样保留，避免破坏代码内容。
 */
function normalizeAiMarkdown(text: string): string {
  const lines = text.split("\n");
  let inFence = false;
  const fixed = lines.map((line) => {
    if (/^\s{0,3}(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      return line;
    }
    if (inFence) return line;
    return fixBoldDelimiters(line);
  });
  return fixed.join("\n");
}

function fixBoldDelimiters(line: string): string {
  let out = "";
  let i = 0;
  while (i < line.length) {
    // 行内代码整段跳过，内部的 ** 不处理
    if (line[i] === "`") {
      let run = 1;
      while (line[i + run] === "`") run++;
      const ticks = "`".repeat(run);
      const end = line.indexOf(ticks, i + run);
      if (end < 0) {
        out += line.slice(i);
        break;
      }
      out += line.slice(i, end + run);
      i = end + run;
      continue;
    }
    if (line.startsWith("**", i) && line[i - 1] !== "\\") {
      const close = line.indexOf("**", i + 2);
      if (close < 0) {
        out += line.slice(i);
        break;
      }
      const inner = line.slice(i + 2, close);
      if (!inner) {
        out += "**";
        i += 2;
        continue;
      }
      out += `**${inner}**`;
      i = close + 2;
      const next = line[i];
      if (next && !/\s/.test(next) && next !== "*" && next !== "`") {
        out += "&#8203;";
      }
      continue;
    }
    out += line[i];
    i += 1;
  }
  return out;
}

/** 消息列表每次增量都会重渲染，memo 避免历史消息里的长回答重复解析 Markdown */
export const MarkdownContent = memo(MarkdownContentImpl);