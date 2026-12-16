import Prism from "prismjs";
import "prismjs/components/prism-batch";
import "prismjs/components/prism-clike";
import "prismjs/components/prism-squirrel";
import type { Grammar } from "prismjs";

/**
 * 代码编辑器的语言定义。
 *
 * <p>编辑器本体只依赖这份注册表：新增语言时补充一个定义（以及对应的 Prism 语法），
 * 不需要改 CodeEditor 或文件弹窗。当前内置 BAT 与 Squirrel（.nut / 解密后的 .nuc）；`plaintext` 作为无高亮兜底。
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
   单独注册一门语言后，浏览内容页的编辑器会按 .nut 后缀自动切换高亮。
   .nuc 是加密后的同一份源码，后端读取时会自动解密，编辑器与只读预览直接复用 Squirrel 高亮。 */
registerCodeLanguage({
  id: "squirrel",
  label: "Squirrel",
  description: "Squirrel 脚本，支持关键字、字符串、数字、注释与函数名高亮",
  extensions: ["nut", "nuc"],
  grammar: Prism.languages.squirrel,
});

/**
 * 起源引擎的 Valve KeyValues 文本语法，L4D2 的 `.res` 界面资源清单、`.vmt` 材质定义、`.vdf` 配置都用它。
 *
 * <p>没有现成的 Prism 官方语法组件，这里按实际文件结构手写：
 * 键和值都是双引号字符串，靠位置区分——行首那一个（含缩进）是键 / 块名，
 * 同一行后面的字符串是值；`//` 为行注释；`[$WIN32]`、`[!$X360]` 这类是平台条件标签；
 * `#base`、`#include` 是文件预处理指令。
 *
 * <p>注意：Prism 会把已匹配 token 之后的残余文本当作新字符串，所以不能用行首锚点 `^` 判断键，
 * 这里改为向后看——字符串后面紧跟另一个引号，或（可跨行）紧跟左花括号的才是键，
 * 其余带引号的都是值。
 */
const VALVE_KEYVALUES_GRAMMAR = {
  // `//` 只在其前面不是引号（或字符串内容）时才算注释，避免把 `"//WorkingAnim"` 这类键名切成注释；
  // 真正的行注释与行尾注释前面是空白或行首，能正常命中。
  comment: /(?<![^\s])\/\/[^\r\n]*/,
  keyword: /^[ \t]*#(?:base|include|import|insert)\b[^\r\n]*/m,
  important:
    /\[[ \t]*!?\$[A-Za-z0-9_]+(?:[ \t]*(?:\|\||&&)[ \t]*!?\$[A-Za-z0-9_]+)*[ \t]*\]/,
  property: /"(?:\\.|[^"\\\r\n])*"(?=[ \t]*"|[ \t\r\n]*\{)/,
  string: /"(?:\\.|[^"\\\r\n])*"/,
  punctuation: /[{}]/,
} satisfies Grammar;

registerCodeLanguage({
  id: "keyvalues",
  label: "Valve KeyValues",
  description: "起源引擎 KeyValues 文本（.res 界面清单 / .vmt 材质 / .vdf 配置），支持键、字符串、注释与条件标签高亮",
  extensions: ["res", "vmt", "vdf"],
  grammar: VALVE_KEYVALUES_GRAMMAR,
});

/**
 * L4D2 的 `.vcd` 是文本 Choreo 场景脚本（文件头 `// Choreo version 1`），不是 KeyValues：
 * 语句以未加引号的关键字开头（`actor "Producer"`、`channel "gestures"`、`event speak "..."`、
 * `time 0.072917 5.250000`、`fps 60`、`snap off`），值可以是带引号字符串、数值或 `on/off`、`combo` 等常量；
 * 注释用 `//`。这里手写 Prism 语法：注释只认行首（避免把字符串里的 `//` 切断），
 * 字符串排在关键字前，确保引号内的 actor / event 名称不会被当成语法关键字。
 */
const VALVE_CHOREO_GRAMMAR = {
  comment: /(?<![^\n])[ \t]*\/\/[^\r\n]*/,
  string: /"(?:\\.|[^"\\\r\n])*"/,
  keyword:
    /\b(?:actor|channel|event|scalesettings|time|param2?|loopcount|flexanimations|absolutetags|sequenceduration|fps|snap|ignorePhonemes|fixedlength|cctype|cctoken|active)\b/,
  function:
    /\b(?:speak|expression|gesture|stoppoint|loop|flexanimation|firetrigger|sequence)\b/,
  important: /defaultcurvetype=\S+/,
  constant: /\b(?:playback_time|shifted_time|samples_use_time|combo|range|on|off|true|false)\b/,
  number: /-?(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?/,
  punctuation: /[{}]/,
} satisfies Grammar;

registerCodeLanguage({
  id: "choreo",
  label: "Valve Choreo",
  description: "起源引擎 Choreo 场景脚本（.vcd），支持 actor / channel / event 关键字、事件类型、字符串、数值与注释高亮",
  extensions: ["vcd"],
  grammar: VALVE_CHOREO_GRAMMAR,
});

registerCodeLanguage(PLAIN_TEXT);
