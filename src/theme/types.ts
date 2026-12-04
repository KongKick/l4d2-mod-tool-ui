/**
 * 主题系统契约。
 *
 * 设计目标：
 * - 主题只是一组 CSS 变量，组件样式全部引用变量，换主题不用改组件；
 * - 支持外部 JSON 主题包（主题插件），后续可由 AI 生成后直接导入；
 * - 内置主题与插件主题共用同一套校验逻辑。
 */

export type ThemeMode = "light" | "dark";

/** 主题定义：tokens 中的键必须以 -- 开头，值必须是合法 CSS 值 */
export interface ThemeDefinition {
  /** 全局唯一 id，内置主题与插件主题不能重名 */
  id: string;
  /** 展示名称 */
  name: string;
  mode: ThemeMode;
  /** 一句话说明，可空 */
  description?: string;
  author?: string;
  version?: string;
  /** 主题面板里的色板预览（3~4 个颜色） */
  preview: string[];
  /** CSS 变量覆盖表 */
  tokens: Record<string, string>;
  /**
   * 可选附加样式：AI 生成的主题可以用它加纹理、光斑、渐变边框等。
   * 只注入到根节点作用域，不要写全局选择器覆盖布局。
   */
  extraCss?: string;
}

/** 主题包（主题插件）文件格式 */
export interface ThemePlugin {
  /** 目前固定为 1 */
  schemaVersion: number;
  /** 主题包名称，仅用于展示 */
  name?: string;
  themes: ThemeDefinition[];
}

export const THEME_PLUGIN_SCHEMA_VERSION = 1;

const TOKEN_KEY_PATTERN = /^--[a-zA-Z0-9-_]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 校验单个主题定义。
 *
 * @param value 待校验对象
 * @returns 校验通过的主题
 * @throws Error 字段缺失或类型不符时抛出（消息可直接展示给用户）
 */
export function parseTheme(value: unknown): ThemeDefinition {
  if (!isRecord(value)) {
    throw new Error("主题定义必须是对象");
  }
  const id = value.id;
  const name = value.name;
  const mode = value.mode;
  if (typeof id !== "string" || id.trim() === "") {
    throw new Error("主题缺少 id");
  }
  if (!/^[a-z0-9][a-z0-9-_]*$/i.test(id)) {
    throw new Error(`主题 id 只能包含字母、数字、中划线和下划线：${id}`);
  }
  if (typeof name !== "string" || name.trim() === "") {
    throw new Error(`主题 ${id} 缺少名称`);
  }
  if (mode !== "light" && mode !== "dark") {
    throw new Error(`主题 ${id} 的 mode 只能是 light 或 dark`);
  }
  if (!isRecord(value.tokens)) {
    throw new Error(`主题 ${id} 缺少 tokens`);
  }
  const tokens: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value.tokens)) {
    if (!TOKEN_KEY_PATTERN.test(key)) {
      throw new Error(`主题 ${id} 的变量名不合法：${key}（必须以 -- 开头）`);
    }
    if (typeof raw !== "string" && typeof raw !== "number") {
      throw new Error(`主题 ${id} 的变量 ${key} 必须是字符串或数字`);
    }
    tokens[key] = String(raw);
  }
  if (Object.keys(tokens).length === 0) {
    throw new Error(`主题 ${id} 的 tokens 不能为空`);
  }
  const preview = Array.isArray(value.preview)
    ? value.preview.filter((item): item is string => typeof item === "string")
    : [];
  return {
    id: id.trim(),
    name: name.trim(),
    mode,
    description: typeof value.description === "string" ? value.description : undefined,
    author: typeof value.author === "string" ? value.author : undefined,
    version: typeof value.version === "string" ? value.version : undefined,
    preview: preview.length > 0 ? preview : ["#dfe6f5", "#ffffff", "#8b98f8"],
    tokens,
    extraCss: typeof value.extraCss === "string" ? value.extraCss : undefined,
  };
}

/**
 * 解析主题包 JSON 文本。
 *
 * @param raw JSON 字符串
 * @returns 校验通过的主题列表
 * @throws Error JSON 非法或结构不符时抛出
 */
export function parseThemePlugin(raw: string, builtinIds: ReadonlySet<string>): ThemeDefinition[] {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error("主题包不是合法 JSON");
  }
  if (!isRecord(data)) {
    throw new Error("主题包必须是对象");
  }
  if (data.schemaVersion !== THEME_PLUGIN_SCHEMA_VERSION) {
    throw new Error(`不支持的主题包版本：${String(data.schemaVersion)}（当前为 1）`);
  }
  if (!Array.isArray(data.themes) || data.themes.length === 0) {
    throw new Error("主题包缺少 themes 数组");
  }
  const themes = data.themes.map(parseTheme);
  const seen = new Set<string>();
  for (const theme of themes) {
    if (builtinIds.has(theme.id) || seen.has(theme.id)) {
      throw new Error(`主题 id 重复：${theme.id}`);
    }
    seen.add(theme.id);
  }
  return themes;
}
