/**
 * 剪贴板读写。
 *
 * <p>桌面端走 Rust 侧的原生命令：WebView2 会拒绝页面的
 * `navigator.clipboard.readText()`（Read permission denied），页面侧无法放行。
 * 浏览器调试时没有 Tauri 运行时，退回标准 Web API。
 */

import { invoke } from "@tauri-apps/api/core";

/** 是否运行在 Tauri 桌面壳内 */
function inTauri(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

/** 读取剪贴板纯文本；无内容返回空串 */
export async function readClipboardText(): Promise<string> {
  if (inTauri()) {
    return invoke<string>("read_clipboard_text");
  }
  if (!navigator.clipboard?.readText) {
    throw new Error("当前环境不支持读取剪贴板");
  }
  return navigator.clipboard.readText();
}

/** 写入剪贴板纯文本 */
export async function writeClipboardText(text: string): Promise<void> {
  if (inTauri()) {
    await invoke("write_clipboard_text", { text });
    return;
  }
  if (!navigator.clipboard?.writeText) {
    throw new Error("当前环境不支持写入剪贴板");
  }
  await navigator.clipboard.writeText(text);
}
