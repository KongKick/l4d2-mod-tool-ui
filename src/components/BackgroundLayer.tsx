import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useUiPrefs } from "../lib/uiPrefs";
import { useTheme } from "../theme/ThemeProvider";
import { publishBackgroundMedia, readNaturalSize } from "../lib/backgroundMedia";

/** 图片扩展名 -> MIME，用于把原始字节包成 Blob URL */
const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
};

interface LoadedBackground {
  kind: "image" | "html";
  /** 图片的 Blob URL */
  url?: string;
  /** 图片原始像素宽高，截取背景区域时要按它还原 object-cover 的绘制矩形 */
  naturalWidth?: number;
  naturalHeight?: number;
  /** HTML 源码，交给沙箱 iframe 渲染 */
  html?: string;
}

/**
 * 软件背景层：铺在画布渐变之上、所有内容之下。
 *
 * <p>图片与 HTML 都通过 Tauri 命令读原始字节，避免为壁纸开放 asset 协议的整个磁盘访问权限。
 * HTML 放在 sandbox="allow-scripts" 的 iframe 里：脚本可以继续做动画，
 * 但无法访问应用页面、localStorage 或父窗口。
 */
export function BackgroundLayer() {
  const [prefs] = useUiPrefs();
  const { active } = useTheme();
  const { backgroundDim, backgroundBlur } = prefs;
  // 按当前主题的实际深浅色取对应的那套背景。
  // 未开启「分开设置」时两种模式共用浅色槽位里的那一张；未设置则回落到主题渐变
  const useDark = prefs.backgroundSplit && active.mode === "dark";
  const backgroundKind = useDark ? prefs.backgroundDarkKind : prefs.backgroundLightKind;
  const backgroundPath = useDark ? prefs.backgroundDarkPath : prefs.backgroundLightPath;
  const [loaded, setLoaded] = useState<LoadedBackground | null>(null);

  useEffect(() => {
    setLoaded(null);
    publishBackgroundMedia(null);
    if (backgroundKind === "none" || !backgroundPath) return;
    // 浏览器里没有 Tauri 命令，背景功能只在桌面应用中生效
    if (!isTauri()) return;

    let disposed = false;
    let objectUrl: string | null = null;

    async function load() {
      try {
        const bytes = await invoke<ArrayBuffer>("read_ui_background", { path: backgroundPath });
        if (disposed) return;
        if (backgroundKind === "image") {
          const ext = backgroundPath.split(".").pop()?.toLowerCase() ?? "";
          const type = IMAGE_MIME[ext] ?? "image/png";
          objectUrl = URL.createObjectURL(new Blob([bytes], { type }));
          // 原始尺寸必须先读到才能发布：过渡区要靠它算截取位置，尺寸未知时截出来是错位的
          const size = await readNaturalSize(objectUrl);
          if (disposed) return;
          setLoaded({ kind: "image", url: objectUrl, ...size });
          publishBackgroundMedia({
            kind: "image",
            url: objectUrl,
            naturalWidth: size.width,
            naturalHeight: size.height,
          });
        } else {
          const html = new TextDecoder("utf-8").decode(bytes);
          setLoaded({ kind: "html", html });
          publishBackgroundMedia({ kind: "html", url: null, naturalWidth: 0, naturalHeight: 0 });
        }
      } catch {
        // 文件被移动或删除时静默回落到主题底色，设置页仍显示原路径便于排查
        if (!disposed) {
          setLoaded(null);
          publishBackgroundMedia(null);
        }
      }
    }

    void load();
    return () => {
      disposed = true;
      publishBackgroundMedia(null);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [backgroundKind, backgroundPath]);

  if (!loaded) return null;

  // 虚化时先把媒体层放大一圈再裁掉，抹掉 blur 在画面边缘的透明毛边。
  // 这里刻意不用 transform: scale —— 带 transform 的整窗媒体层会让 WebView2 采样
  // backdrop-filter 时错位，侧栏右缘会出现一条贯穿窗口的竖向暗带。
  const mediaStyle = backgroundBlur > 0 ? { filter: `blur(${backgroundBlur}px)` } : undefined;

  return (
    <div className="pointer-events-none absolute inset-0 z-[-1] overflow-hidden" aria-hidden="true">
      <div
        className="absolute overflow-hidden"
        style={{ inset: backgroundBlur > 0 ? `-${backgroundBlur * 2}px` : 0 }}
      >
        {loaded.kind === "image" ? (
          <img src={loaded.url} alt="" className="h-full w-full object-cover" style={mediaStyle} />
        ) : (
          <iframe
            title="软件背景"
            tabIndex={-1}
            sandbox="allow-scripts"
            srcDoc={loaded.html}
            className="h-full w-full border-0"
            style={mediaStyle}
          />
        )}
      </div>

      {/* 主题色遮罩：浓度越高背景越淡，保证前景文字始终可读 */}
      <div
        className="absolute inset-0"
        style={{
          background: "linear-gradient(152deg, var(--bg-a) 0%, var(--bg-b) 46%, var(--bg-c) 100%)",
          opacity: backgroundDim / 100,
        }}
      />
    </div>
  );
}
