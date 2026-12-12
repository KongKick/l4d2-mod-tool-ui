import { invoke } from "@tauri-apps/api/core";

/**
 * 启动当前游戏根目录中选定的启动程序（默认 left4dead2.exe，也支持自定义 .exe / .bat）。
 *
 * <p>走 Tauri 自定义命令 `launch_game`：Rust 侧会再次校验绝对路径、.exe / .bat 扩展名，
 * 并用规范化路径确认程序位于游戏根目录内，然后把工作目录固定到游戏根目录再启动。
 * .bat 会通过系统 cmd.exe 执行；纯浏览器预览没有 Tauri 运行时，调用会失败并给出可读提示。
 *
 * @param path 启动程序绝对路径
 * @param gameDir 当前游戏根目录绝对路径
 * @returns 启动结果文案（包含进程 PID）
 * @throws Error 路径非法、文件不存在、不是 .exe / .bat、不在游戏目录内、启动失败或没有 Tauri 运行时
 */
export async function launchGame(path: string, gameDir: string): Promise<string> {
  if (!path) {
    throw new Error("游戏程序路径为空");
  }
  if (!gameDir) {
    throw new Error("游戏根目录为空");
  }
  if (!("__TAURI_INTERNALS__" in window)) {
    throw new Error("当前在浏览器页面中，请用桌面应用启动游戏");
  }
  return invoke<string>("launch_game", { path, gameDir });
}
