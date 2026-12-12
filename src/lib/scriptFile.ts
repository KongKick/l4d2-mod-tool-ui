import { invoke } from "@tauri-apps/api/core";

/** 脚本文件读取后保留的编码；保存时按同一编码写回 */
export type ScriptEncoding = "utf-8" | "utf-8-bom" | "utf-16le" | "utf-16be" | "gb18030";

/** 文件原始换行；BAT 在 Windows 下通常使用 CRLF */
export type ScriptNewline = "crlf" | "lf";

export interface ScriptFileContent {
  content: string;
  encoding: ScriptEncoding;
  newline: ScriptNewline;
  /** 读取时的原始字节数，仅用于状态展示 */
  size: number;
}

function isTauri(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

/**
 * 读取当前游戏根目录内的批处理脚本。
 *
 * <p>Tauri 侧会校验绝对路径、`.bat` / `.cmd` 扩展名和规范化后的目录归属；
 * 读取阶段会按 BOM、UTF-8、GB18030 的顺序识别编码，并保留原换行方式。
 */
export async function readScriptFile(
  path: string,
  gameDir: string,
): Promise<ScriptFileContent> {
  if (!path.trim()) throw new Error("脚本路径为空");
  if (!gameDir.trim()) throw new Error("游戏根目录为空");
  if (!isTauri()) throw new Error("当前在浏览器页面中，请用桌面应用编辑启动脚本");
  return invoke<ScriptFileContent>("read_script_file", { path, gameDir });
}

/**
 * 将编辑后的内容写回批处理脚本。
 *
 * <p>调用方应传入读取时返回的 `encoding` 与 `newline`，避免中文脚本被保存成
 * 当前 cmd 代码页无法识别的编码。Tauri 侧会再次校验文件归属与扩展名。
 */
export async function writeScriptFile(
  path: string,
  gameDir: string,
  content: string,
  encoding: ScriptEncoding,
  newline: ScriptNewline,
): Promise<void> {
  if (!path.trim()) throw new Error("脚本路径为空");
  if (!gameDir.trim()) throw new Error("游戏根目录为空");
  if (!isTauri()) throw new Error("当前在浏览器页面中，请用桌面应用保存启动脚本");
  await invoke("write_script_file", {
    path,
    gameDir,
    content,
    encoding,
    newline,
  });
}
