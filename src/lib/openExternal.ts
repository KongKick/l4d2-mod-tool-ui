import { openUrl } from "@tauri-apps/plugin-opener";

/**
 * 打开外部链接。
 *
 * <p>桌面端交给系统浏览器；纯浏览器预览（没有 Tauri 运行时）时回退到新标签页。
 * 关于页与侧栏的检查更新都要用，抽出来避免两处各写一份。
 */
export async function openExternal(url: string): Promise<void> {
  try {
    await openUrl(url);
  } catch {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}
