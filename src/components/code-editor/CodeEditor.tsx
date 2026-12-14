import { useId, useMemo } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import EditorImport from "react-simple-code-editor";
import Prism from "prismjs";
import { cx } from "../../lib/cx";
import { Icon } from "../Icon";
import {
  getCodeLanguage,
  languageExtensionLabel,
  type CodeLanguageId,
} from "./languages";

// react-simple-code-editor 的 CJS 默认导出在 Vite 开发态可能被包成 { default }；
// 这里做一次兼容，生产构建与开发服务器都能拿到组件本身。
const Editor =
  (EditorImport as unknown as { default?: typeof EditorImport }).default ?? EditorImport;

export interface CodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  /** 语言 id；通过 languages.ts 注册，未知值回退纯文本 */
  language?: CodeLanguageId;
  /** 编辑区高度 */
  height?: number | string;
  /** 撑满父级剩余高度；用于弹窗放大后让编辑区跟随窗口 */
  fill?: boolean;
  readOnly?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  ariaLabel?: string;
  /** 顶部右侧额外操作，例如重新加载 */
  headerActions?: ReactNode;
  /** 覆盖顶部格式徽章；预览弹窗用它显示真实扩展名，而不是语言的默认后缀 */
  badge?: string;
  /** Ctrl/Cmd+S 时触发；不传则不拦截快捷键 */
  onSave?: () => void;
  className?: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * 通用代码编辑器。
 *
 * <p>用原生 textarea 承担输入、选择、撤销与输入法，Prism 只负责在背后渲染高亮层；
 * 这样既保留系统文本编辑行为，又能按语言注册表扩展语法。当前内置 BAT。
 *
 * <p>行号与代码使用同一组字体、字号和行高；编辑器关闭自动换行，由外层容器承担
 * 横向滚动，避免逻辑行换行后行号错位。
 */
export function CodeEditor({
  value,
  onChange,
  language: languageId = "plaintext",
  height = 420,
  fill = false,
  readOnly = false,
  autoFocus = false,
  placeholder,
  ariaLabel,
  headerActions,
  badge,
  onSave,
  className,
}: CodeEditorProps) {
  const editorId = useId();
  const language = getCodeLanguage(languageId);
  const lineCount = useMemo(() => Math.max(1, value.split("\n").length), [value]);

  const highlighted = useMemo(() => {
    if (!language.grammar) return escapeHtml(value);
    try {
      return Prism.highlight(value, language.grammar, language.id);
    } catch {
      // 语法定义异常时仍让用户能继续编辑，不因高亮失败阻断输入
      return escapeHtml(value);
    }
  }, [language, value]);

  const lineNumbers = useMemo(
    () => Array.from({ length: lineCount }, (_, index) => index + 1),
    [lineCount],
  );

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (!onSave || readOnly) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      onSave();
    }
  }

  return (
    <div className={cx("code-editor", fill && "code-editor-fill", className)}>
      <label htmlFor={editorId} className="sr-only">
        {ariaLabel ?? `${language.label} 代码编辑器`}
      </label>

      <div className="flex shrink-0 items-center gap-2.5 border-b border-line px-3 py-2">
        <span className="tile h-7 w-7 text-[var(--accent)]">
          <Icon name="code" size={14} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-[11.5px] font-semibold text-ink">{language.label}</span>
            <span className="badge badge-accent shrink-0">{badge ?? languageExtensionLabel(language)}</span>
          </div>
          <p className="truncate text-[10px] leading-[1.4] text-faint">{language.description}</p>
        </div>
        {headerActions && <div className="flex shrink-0 items-center gap-1.5">{headerActions}</div>}
      </div>

      <div className="code-editor-scroll" style={fill ? undefined : { height }}>
        <div className="code-editor-stage">
          <div className="code-editor-gutter" aria-hidden="true">
            {lineNumbers.map((line) => (
              <span key={line}>{line}</span>
            ))}
          </div>
          <Editor
            value={value}
            onValueChange={onChange}
            highlight={() => highlighted}
            padding={12}
            tabSize={2}
            insertSpaces
            textareaId={editorId}
            textareaClassName="code-editor-textarea"
            preClassName="code-editor-pre"
            placeholder={placeholder}
            readOnly={readOnly}
            autoFocus={autoFocus}
            onKeyDown={handleKeyDown}
            className="code-editor-input"
            style={{
              width: "max-content",
              minWidth: "100%",
              overflow: "visible",
              fontFamily: "var(--font-mono)",
              fontSize: 12.5,
              lineHeight: 1.7,
            }}
          />
        </div>
      </div>

      <div className="flex shrink-0 items-center justify-between gap-3 border-t border-line px-3 py-1.5 text-[10.5px] text-faint">
        <span className="font-mono">
          {lineCount} 行 · {value.length} 字符
        </span>
        <span>{readOnly ? "只读" : onSave ? "Ctrl+S 保存" : "编辑中"}</span>
      </div>
    </div>
  );
}
