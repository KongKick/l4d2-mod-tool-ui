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
  // 模型与物理
  mdl: { label: "模型", className: "chip-weapon" },
  vvd: { label: "模型", className: "chip-weapon" },
  vtx: { label: "模型", className: "chip-weapon" },
  phy: { label: "模型", className: "chip-weapon" },

  // 动画
  vcd: { label: "动画", className: "chip-character" },
  ani: { label: "动画", className: "chip-character" },
  vta: { label: "动画", className: "chip-character" },
  seq: { label: "动画", className: "chip-character" },
  ik: { label: "动画", className: "chip-character" },

  // 材质与贴图
  vmt: { label: "材质", className: "chip-accent" },
  vtf: { label: "贴图", className: "chip-map" },
  wad: { label: "贴图", className: "chip-map" },
  tga: { label: "贴图", className: "chip-map" },

  // 常见图片资源
  jpg: { label: "图片", className: "chip-map" },
  jpeg: { label: "图片", className: "chip-map" },
  png: { label: "图片", className: "chip-map" },
  gif: { label: "图片", className: "chip-map" },
  bmp: { label: "图片", className: "chip-map" },

  // 音频
  wav: { label: "音频", className: "chip-tag" },
  mp3: { label: "音频", className: "chip-tag" },
  ogg: { label: "音频", className: "chip-tag" },
  snd: { label: "音频", className: "chip-tag" },

  // 脚本
  nut: { label: "脚本", className: "chip-character" },
  nuc: { label: "脚本", className: "chip-character" },
  lua: { label: "脚本", className: "chip-character" },
  vscript: { label: "脚本", className: "chip-character" },
  js: { label: "脚本", className: "chip-character" },
  bat: { label: "脚本", className: "chip-character" },
  script: { label: "脚本", className: "chip-character" },

  // 文本与配置
  txt: { label: "文本", className: "chip-other" },
  md: { label: "文本", className: "chip-other" },
  log: { label: "文本", className: "chip-other" },
  cfg: { label: "配置", className: "chip-other" },
  ini: { label: "配置", className: "chip-other" },
  res: { label: "配置", className: "chip-other" },
  vdf: { label: "配置", className: "chip-other" },
  lst: { label: "配置", className: "chip-other" },
  json: { label: "配置", className: "chip-other" },
  xml: { label: "配置", className: "chip-other" },
  yaml: { label: "配置", className: "chip-other" },
  yml: { label: "配置", className: "chip-other" },
  fgd: { label: "配置", className: "chip-other" },

  // 地图
  vbsp: { label: "地图", className: "chip-map" },
  bsp: { label: "地图", className: "chip-map" },
  nav: { label: "地图", className: "chip-map" },
  vmf: { label: "地图", className: "chip-map" },
  rad: { label: "地图", className: "chip-map" },
  ent: { label: "地图", className: "chip-map" },

  // 粒子与视频
  pcf: { label: "粒子", className: "chip-tag" },
  dem: { label: "录像", className: "chip-other" },

  // 归档与程序
  vpk: { label: "压缩包", className: "chip-other" },
  zip: { label: "压缩包", className: "chip-other" },
  rar: { label: "压缩包", className: "chip-other" },
  "7z": { label: "压缩包", className: "chip-other" },
  dll: { label: "程序", className: "chip-other" },
  exe: { label: "程序", className: "chip-other" },
  ttf: { label: "字体", className: "chip-other" },
  otf: { label: "字体", className: "chip-other" },
};

/** 未登记扩展名的兜底标签；浏览 VPK 时保证每个文件都有类型 */
const OTHER_KIND: FileKind = { label: "其他", className: "chip-other" };

/**
 * 按文件名（或完整路径）取类型标签。
 *
 * @param path 文件名或 VPK 内部路径
 * @param fallback 为 true 时，未登记扩展名返回“其他”；否则返回 null
 * @return 标签与配色
 */
export function fileKind(path: string, fallback = false): FileKind | null {
  const index = path.lastIndexOf(".");
  if (index < 0) return fallback ? OTHER_KIND : null;
  return FILE_KIND[path.slice(index + 1).toLowerCase()] ?? (fallback ? OTHER_KIND : null);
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
