/**
 * 运行下载好的安装包。
 *
 * <p>桌面端交给 Rust 侧的 run_installer 命令：它会在本进程退出后拉起安装程序，
 * 避免 NSIS 安装器因为主程序仍在运行而要求用户手动关闭。
 * 纯浏览器预览没有该能力，直接抛出可展示的错误。
 */

import { invoke } from "@tauri-apps/api/core";

/** 是否运行在 Tauri 桌面壳内 */
function inTauri(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

/**
 * 启动安装程序并退出当前应用。
 *
 * @param path 后端返回的安装包绝对路径（.exe / .msi）
 * @returns 启动成功后应用会被关闭，正常不会返回
 */
export async function runInstaller(path: string): Promise<void> {
  if (!inTauri()) {
    throw new Error("应用内安装需要在桌面应用中使用");
  }
  await invoke("run_installer", { path });
}
