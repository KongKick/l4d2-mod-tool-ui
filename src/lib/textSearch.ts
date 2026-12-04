/**
 * 文本搜索：声明式字段清单 + 多关键词 AND 匹配 + 命中位置切分。
 *
 * 页面只声明「哪些字段可搜」，匹配与高亮规则集中在这里：
 * 新增可搜字段只需在页面加一行配置，新增匹配策略（前缀、拼音等）只改本文件。
 */

/** 可搜字段：label 用于自动生成 placeholder，text 取该条目的文本 */
export interface SearchField<T> {
  /** 字段展示名，用于拼接搜索框提示 */
  label: string;
  /** 返回 null / undefined / 空数组表示该条目不参与此字段匹配 */
  text: (item: T) => string | string[] | null | undefined;
}

/** 高亮片段：hit 为 true 表示该段命中关键词 */
export interface TextSegment {
  text: string;
  hit: boolean;
}

/**
 * 单字符归一化：全角转半角 + 小写。
 *
 * 逐码位映射、长度保持不变，命中位置才能回填到原始文本做高亮。
 */
function normalizeChar(ch: string): string {
  const code = ch.charCodeAt(0);
  // 全角 ASCII（U+FF01–U+FF5E）与半角只差 0xFEE0
  if (code >= 0xff01 && code <= 0xff5e) return String.fromCharCode(code - 0xfee0).toLowerCase();
  // 全角空格
  if (code === 0x3000) return " ";
  const lower = ch.toLowerCase();
  // 少数语言的小写会展开成多个码位（如土耳其语 İ），保留原字符以保证下标对齐
  return lower.length === ch.length ? lower : ch;
}

/** 归一化文本：全角转半角 + 小写，长度与原文本一致（按 UTF-16 码元逐位处理） */
export function normalize(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) out += normalizeChar(value[i]);
  return out;
}

/** 关键词切分：空格分隔，已归一化，空词丢弃 */
function tokenize(query: string): string[] {
  return normalize(query)
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * 多关键词 AND 匹配：每个关键词都要命中至少一个可搜字段。
 *
 * @param item   被搜索的条目
 * @param query  用户输入，空格分隔多关键词；为空表示不过滤
 * @param fields 该条目的可搜字段清单
 * @return 是否命中；query 为空时恒为 true
 */
export function matchText<T>(item: T, query: string, fields: SearchField<T>[]): boolean {
  const words = tokenize(query);
  if (words.length === 0) return true;
  const haystack: string[] = [];
  for (const field of fields) {
    const value = field.text(item);
    if (!value) continue;
    if (Array.isArray(value)) {
      for (const text of value) if (text) haystack.push(normalize(text));
    } else {
      haystack.push(normalize(value));
    }
  }
  return words.every((word) => haystack.some((text) => text.includes(word)));
}

/**
 * 按关键词把文本切成命中 / 非命中片段，供高亮渲染。
 *
 * 重叠命中会合并成一段，不会重复包裹。
 *
 * @param text  原始文本
 * @param query 用户输入；为空或文本为空时返回整段非命中
 * @return 片段列表，按原顺序拼接即可还原文本
 */
export function splitHighlight(text: string, query: string): TextSegment[] {
  if (!text) return [];
  const words = tokenize(query);
  if (words.length === 0) return [{ text, hit: false }];

  const haystack = normalize(text);
  const marks = new Array<boolean>(text.length).fill(false);
  for (const word of words) {
    let from = 0;
    while (from <= haystack.length - word.length) {
      const index = haystack.indexOf(word, from);
      if (index < 0) break;
      for (let i = index; i < index + word.length; i += 1) marks[i] = true;
      from = index + word.length;
    }
  }

  const segments: TextSegment[] = [];
  let start = 0;
  for (let i = 1; i <= text.length; i += 1) {
    if (i === text.length || marks[i] !== marks[start]) {
      segments.push({ text: text.slice(start, i), hit: marks[start] });
      start = i;
    }
  }
  return segments;
}
