import { useRef, useState } from "react";
import { useTheme } from "../theme/ThemeProvider";
import { Icon } from "./Icon";
import { GlassButton } from "./GlassButton";
import { Modal } from "./ui";
import { cx } from "../lib/cx";
import { writeClipboardText } from "../lib/clipboard";

interface Props {
  open: boolean;
  onClose: () => void;
}

/**
 * 主题包模板：复制给 AI 或手工改，导入即生效。
 *
 * 只写需要覆盖的变量，未写的键自动回落到同 mode 的基底。
 */
const THEME_TEMPLATE = `{
  "schemaVersion": 1,
  "name": "我的主题包",
  "themes": [
    {
      "id": "my-theme",
      "name": "我的主题",
      "mode": "light",
      "description": "一句话说明",
      "preview": ["#ece5d9", "#fffdf8", "#96701f", "#857963"],
      "tokens": {
        "--bg-a": "#ece5d9",
        "--bg-b": "#f8f5ee",
        "--bg-c": "#ddd4c5",
        "--accent": "#96701f",
        "--accent-hi": "#b58a35",
        "--accent-deep": "#7b5a15",
        "--text": "#231d14",
        "--text-dim": "#574c3b",
        "--text-faint": "#857963",
        "--border": "rgba(54, 43, 26, 0.10)",
        "--border-strong": "rgba(54, 43, 26, 0.20)"
      },
      "extraCss": ".app-canvas::before { opacity: 0.8; }"
    }
  ]
}`;

/**
 * 主题面板：切换内置主题、导入 / 卸载主题插件。
 *
 * 主题插件格式见 theme/types.ts。导入成功后立即出现在列表中，
 * 后续接入 AI 时只需把生成的 JSON 交给同一入口。
 */
export function ThemePanel({ open, onClose }: Props) {
  const { themes, active, installed, setTheme, installPlugin, uninstall } = useTheme();
  const [message, setMessage] = useState("");
  const [error, setError] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  if (!open) {
    return null;
  }

  function notify(text: string, isError = false) {
    setMessage(text);
    setError(isError);
  }

  async function copyTemplate() {
    try {
      await writeClipboardText(THEME_TEMPLATE);
      notify("主题模板已复制，可交给 AI 按模板生成");
    } catch {
      notify("剪贴板不可用，请手动复制", true);
    }
  }

  async function handleFile(file: File | undefined) {
    if (!file) return;
    try {
      const text = await file.text();
      const count = installPlugin(text);
      notify(`已安装 ${count} 个主题`);
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), true);
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  return (
    <Modal
      title="主题"
      subtitle="切换配色，或导入主题插件包（JSON）"
      size="lg"
      onClose={onClose}
      footer={
        <>
          <GlassButton size="sm" variant="ghost" onClick={copyTemplate}>
            <Icon name="sparkle" size={12} />
            复制 AI 模板
          </GlassButton>
          <GlassButton size="sm" variant="ghost" onClick={() => fileRef.current?.click()}>
            导入主题包
          </GlassButton>
          <div className="flex-1" />
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(e) => handleFile(e.currentTarget.files?.[0])}
          />
          <GlassButton size="sm" variant="primary" onClick={onClose}>
            完成
          </GlassButton>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
        {themes.map((theme) => {
          const isActive = theme.id === active.id;
          return (
            <button
              key={theme.id}
              className={cx(
                "group relative flex flex-col gap-2 rounded-[var(--radius)] border bg-[var(--card-bg)] p-2.5 text-left transition-colors",
                isActive
                  ? "border-[color-mix(in_srgb,var(--accent)_50%,transparent)]"
                  : "border-line hover:border-line-strong",
              )}
              // 选中态用半透明主题色叠在卡片底色上：比直接把背景换成 accent-soft 更不透底
              style={
                isActive
                  ? { backgroundImage: "linear-gradient(var(--accent-soft), var(--accent-soft))" }
                  : undefined
              }
              onClick={() => setTheme(theme.id)}
            >
              {/* 色板：四色横条，直接展示主题气质 */}
              <span className="flex h-9 w-full overflow-hidden rounded-[7px] border border-line">
                {theme.preview.slice(0, 4).map((color, index) => (
                  <i key={index} className="flex-1" style={{ background: color }} />
                ))}
              </span>
              <span className="flex items-center justify-between gap-2">
                <span className="truncate text-[12px] font-semibold text-ink">{theme.name}</span>
                <span className="shrink-0 text-[10px] text-faint">
                  {theme.mode === "dark" ? "暗色" : "浅色"}
                </span>
              </span>
              {theme.description && (
                <span className="line-clamp-2 text-[10.5px] leading-snug text-faint">
                  {theme.description}
                </span>
              )}
              {isActive && (
                <span className="absolute top-2 right-2 grid h-4 w-4 place-items-center rounded-full bg-[var(--accent)] text-[var(--accent-contrast)]">
                  <Icon name="check" size={10} />
                </span>
              )}
            </button>
          );
        })}
      </div>

      {installed.length > 0 && (
        <div className="mt-4">
          <p className="mb-1.5 text-[10.5px] font-semibold tracking-[0.12em] text-faint uppercase">
            已安装插件主题
          </p>
          <div className="divide-y divide-[var(--border)] rounded-[var(--radius)] border border-line">
            {installed.map((theme) => (
              <div key={theme.id} className="flex items-center gap-3 px-3 py-1.5">
                <span className="min-w-0 flex-1 truncate text-[11.5px] text-ink">{theme.name}</span>
                <span className="shrink-0 font-mono text-[10.5px] text-faint">{theme.id}</span>
                <GlassButton
                  size="xs"
                  variant="danger"
                  onClick={() => uninstall(theme.id)}
                >
                  卸载
                </GlassButton>
              </div>
            ))}
          </div>
        </div>
      )}

      {message && (
        <p
          className={cx(
            "mt-3 text-[11px]",
            error ? "text-[var(--danger)]" : "text-[var(--ok)]",
          )}
        >
          {message}
        </p>
      )}
    </Modal>
  );
}
