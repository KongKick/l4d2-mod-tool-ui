import Prism from "prismjs";
import "prismjs/components/prism-batch";
import "prismjs/components/prism-clike";
import "prismjs/components/prism-squirrel";
import type { Grammar } from "prismjs";

/**
 * 代码编辑器的语言定义。
 *
 * <p>编辑器本体只依赖这份注册表：新增语言时补充一个定义（以及对应的 Prism 语法），
 * 不需要改 CodeEditor 或文件弹窗。当前内置 BAT 与 Squirrel（.nut）；`plaintext` 作为无高亮兜底。
 */
export interface CodeLanguageDefinition {
  /** 稳定的语言 id，作为组件属性与 Prism 语法键使用 */
  id: string;
  /** 展示名称 */
  label: string;
  /** 编辑器左上角的简短说明 */
  description: string;
  /** 识别的文件后缀，不带点；用于路径推导和文件选择提示 */
  extensions: readonly string[];
  /** Prism 语法；不传表示纯文本 */
  grammar?: Grammar;
}

export type CodeLanguageId = string;

const LANGUAGE_REGISTRY = new Map<string, CodeLanguageDefinition>();

/**
 * 注册或覆盖一门语言。
 *
 * <p>调用方可以在模块加载时追加定义；后注册的同 id 定义会覆盖之前的定义。
 * 需要在渲染前完成注册，避免同一文件在切换语言时闪烁。
 *
 * <p>新增语言只需要两步，例如 Lua：
 * <pre>
 * import "prismjs/components/prism-lua";
 * registerCodeLanguage({
 *   id: "lua", label: "Lua", description: "Lua 脚本",
 *   extensions: ["lua"], grammar: Prism.languages.lua,
 * });
 * </pre>
 * 不需要修改 CodeEditor 本身。
 */
export function registerCodeLanguage(definition: CodeLanguageDefinition): void {
  LANGUAGE_REGISTRY.set(definition.id, {
    ...definition,
    extensions: definition.extensions.map((extension) => extension.replace(/^\./, "").toLowerCase()),
  });
}

/** 按 id 取语言定义；未知语言回退到纯文本 */
export function getCodeLanguage(id: CodeLanguageId): CodeLanguageDefinition {
  return LANGUAGE_REGISTRY.get(id) ?? PLAIN_TEXT;
}

/** 按文件名或路径推导语言；未知后缀回退到纯文本 */
export function getCodeLanguageForPath(path: string): CodeLanguageDefinition {
  const extension = path.split(/[\\/]/).pop()?.split(".").pop()?.toLowerCase();
  if (!extension) return PLAIN_TEXT;
  for (const language of LANGUAGE_REGISTRY.values()) {
    if (language.extensions.includes(extension)) return language;
  }
  return PLAIN_TEXT;
}

/** 给文件选择器或状态栏用的后缀文案 */
export function languageExtensionLabel(language: CodeLanguageDefinition): string {
  if (language.extensions.length === 0) return "TXT";
  return language.extensions.map((extension) => extension.toUpperCase()).join(" / ");
}

const PLAIN_TEXT: CodeLanguageDefinition = {
  id: "plaintext",
  label: "纯文本",
  description: "无语法高亮的文本内容",
  extensions: [],
};

registerCodeLanguage({
  id: "bat",
  label: "Windows Batch",
  description: "批处理脚本，支持命令、变量、标签与注释高亮",
  extensions: ["bat", "cmd"],
  grammar: Prism.languages.batch,
});

/* L4D2 的 VScript 使用 Squirrel 3（.nut）。VPK 里的脚本数量多、函数调用密集，
   单独注册一门语言后，浏览内容页的编辑器会按 .nut 后缀自动切换高亮。 */
registerCodeLanguage({
  id: "squirrel",
  label: "Squirrel",
  description: "Squirrel 脚本，支持关键字、字符串、数字、注释与函数名高亮",
  extensions: ["nut"],
  grammar: Prism.languages.squirrel,
});

registerCodeLanguage(PLAIN_TEXT);
