/**
 * VPK 内部文件的类型标签。
 *
 * <p>冲突页的列表视图与树形视图共用这份映射：同一份文件在两个视图里
 * 必须显示同一个标签，否则来回切换会像换了套数据。
 */

/** 标签文案与 chip 配色类 */
export interface FileKind {
  label: string;
  className: string;
}

/** 扩展名 → 标签；未登记的类型返回 null，调用方只显示文件名 */
const FILE_KIND: Record<string, FileKind> = {
  vmt: { label: "材质", className: "chip-accent" },
  vtf: { label: "贴图", className: "chip-map" },
  vvd: { label: "模型", className: "chip-weapon" },
  vtx: { label: "模型", className: "chip-weapon" },
  mdl: { label: "模型", className: "chip-weapon" },
  vcd: { label: "动画", className: "chip-character" },
  wav: { label: "音频", className: "chip-tag" },
  mp3: { label: "音频", className: "chip-tag" },
  txt: { label: "文本", className: "chip-other" },
  nut: { label: "脚本", className: "chip-character" },
  vbsp: { label: "地图", className: "chip-map" },
  bsp: { label: "地图", className: "chip-map" },
  pcf: { label: "粒子", className: "chip-tag" },
};

/**
 * 按文件名（或完整路径）取类型标签。
 *
 * @param path 文件名或 VPK 内部路径
 * @return 标签与配色；扩展名未登记或没有扩展名时返回 null
 */
export function fileKind(path: string): FileKind | null {
  const index = path.lastIndexOf(".");
  if (index < 0) return null;
  return FILE_KIND[path.slice(index + 1).toLowerCase()] ?? null;
}

/**
 * 可以在冲突页「打开」预览的文本类扩展名。
 *
 * <p>只列出 Valve 资源里确定按纯文本存储的后缀：脚本、配置与 KeyValues
 * （.txt/.cfg/.nut/.vmt/.res 等）。模型、贴图、音频不在此列，避免给二进制文件
 * 提供必然失败的入口。
 */
const TEXT_EXTENSIONS = new Set([
  "txt",
  "cfg",
  "ini",
  "nut",
  "vscript",
  "vdf",
  "res",
  "vmt",
  "lst",
  "json",
  "xml",
  "md",
  "yaml",
  "yml",
  "lua",
]);

/** 判断冲突文件是否值得提供文本预览入口 */
export function isTextPreviewable(path: string): boolean {
  const index = path.lastIndexOf(".");
  if (index < 0) return false;
  return TEXT_EXTENSIONS.has(path.slice(index + 1).toLowerCase());
}
