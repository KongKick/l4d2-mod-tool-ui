import { invoke } from "@tauri-apps/api/core";

/**
 * 在系统文件管理器中打开目录。
 *
 * <p>走 Tauri 自定义命令 `open_folder`：只接受已存在的目录，错误消息可直接展示给用户。
 * 纯浏览器预览没有 Tauri 运行时，调用会失败并给出可读提示。
 *
 * @param path 目录绝对路径
 * @throws Error 目录为空、不是文件夹或没有 Tauri 运行时
 */
export async function openFolder(path: string): Promise<void> {
  if (!path) {
    throw new Error("目录为空");
  }
  if (!("__TAURI_INTERNALS__" in window)) {
    throw new Error("当前在浏览器页面中，请用桌面应用打开文件夹");
  }
  await invoke("open_folder", { path });
}
