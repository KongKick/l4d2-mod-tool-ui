import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { CodeEditor } from "./code-editor/CodeEditor";
import type { CodeLanguageId } from "./code-editor/languages";
import { EmptyState, ConfirmDialog, Modal } from "./ui";
import { GlassButton } from "./GlassButton";
import { Icon } from "./Icon";
import { cx } from "../lib/cx";
import type { ScriptFileContent } from "../lib/scriptFile";

export interface CodeEditorDialogLabels {
  /** 编辑器的无障碍名称 */
  ariaLabel: string;
  /** 读取中的占位文字 */
  loadingText: string;
  /** 读取失败的标题 */
  errorTitle: string;
  /** 保存成功的通知 */
  savedText: string;
  /** 保存失败通知的前缀，后面接具体原因 */
  saveFailedText: string;
  /** 关闭时放弃未保存修改的确认说明 */
  discardMessage: string;
}

/** 默认文案面向启动脚本的 .bat / .cmd；其他文件类型（如 VPK 内文本）由调用方覆写 */
const DEFAULT_LABELS: CodeEditorDialogLabels = {
  ariaLabel: "批处理脚本编辑器",
  loadingText: "正在读取脚本内容…",
  errorTitle: "脚本读取失败",
  savedText: "脚本已保存",
  saveFailedText: "保存脚本失败",
  discardMessage: "当前脚本还有未保存的内容，关闭后这些修改会丢失。",
};

export interface CodeEditorDialogProps {
  title: string;
  /**
   * 标题下方的一行说明。
   *
   * <p>弹窗底部不再有操作栏与提示行，文件级说明（保存写回哪、谁执行、在哪执行）
   * 统一并进这一行，与右侧编码徽章同排，避免正文上下各挂一条碎信息。
   */
  subtitle?: ReactNode;
  /** 被编辑文件的绝对路径；用于展示和传给 load/save */
  path: string;
  language: CodeLanguageId;
  height?: number | string;
  /**
   * 读取文件。弹窗只会在打开和点击「重新读取」时调用。
   * 调用方负责把路径限制在当前游戏目录内。
   */
  load: (path: string) => Promise<ScriptFileContent>;
  /**
   * 写回文件。`file` 保留打开时的编码与换行方式，避免保存后改变 BAT 的执行语义。
   */
  save: (path: string, content: string, file: ScriptFileContent) => Promise<void>;
  onClose: () => void;
  onNotify?: (message: string) => void;
  /** 覆写弹窗内的提示文案；不传时使用批处理脚本的默认措辞 */
  labels?: Partial<CodeEditorDialogLabels>;
}

const ENCODING_LABEL: Record<string, string> = {
  "utf-8": "UTF-8",
  "utf-8-bom": "UTF-8 BOM",
  "utf-16le": "UTF-16 LE",
  "utf-16be": "UTF-16 BE",
  gb18030: "GB18030",
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 通用文本文件编辑弹窗。
 *
 * <p>负责加载/保存、脏数据保护和状态反馈；具体语言与文件读写由调用方注入。
 * 这样启动页的 .bat 编辑可以直接复用，后续 Lua、CFG 等文本文件也可以复用同一个弹窗。
 */
export function CodeEditorDialog({
  title,
  subtitle,
  path,
  language,
  height = "min(44vh, 460px)",
  load,
  save,
  onClose,
  onNotify,
  labels,
}: CodeEditorDialogProps) {
  const text: CodeEditorDialogLabels = { ...DEFAULT_LABELS, ...labels };
  const [file, setFile] = useState<ScriptFileContent | null>(null);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [maximized, setMaximized] = useState(false);

  const loadRef = useRef(load);
  const savingRef = useRef(false);

  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSaved(false);
    setFile(null);
    setDraft("");

    void (async () => {
      try {
        const next = await loadRef.current(path);
        if (cancelled) return;
        // textarea 统一使用 LF 编辑；保存时由 Tauri 按文件原始的 CRLF/LF 写回
        const normalized = next.content.replace(/\r\n?/g, "\n");
        setFile({ ...next, content: normalized });
        setDraft(normalized);
      } catch (reason) {
        if (!cancelled) setError(errorText(reason));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [path, reloadKey]);

  const dirty = useMemo(() => Boolean(file && draft !== file.content), [draft, file]);

  useEffect(() => {
    setSaved(false);
  }, [draft]);

  async function handleSave() {
    if (!file || !dirty || loading || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await save(path, draft, file);
      setFile({ ...file, content: draft });
      setSaved(true);
      onNotify?.(text.savedText);
    } catch (reason) {
      onNotify?.(`${text.saveFailedText}：${errorText(reason)}`);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function requestClose() {
    if (savingRef.current) return;
    if (dirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  }

  const status = loading
    ? "正在读取…"
    : error
      ? "读取失败"
      : saving
        ? "正在保存…"
        : dirty
          ? "有未保存修改"
          : saved
            ? "已保存"
            : "已加载";

  const statusClass = error
    ? "text-[var(--danger)]"
    : dirty
      ? "text-[var(--warn)]"
      : saved
        ? "text-[var(--ok)]"
        : "text-faint";

  // 编码与换行属于「这份文件的固有属性」，和底部的加载/保存状态是两类信息：
  // 放到标题下方单独成徽章，切页、保存、变脏时都不会跟着状态文案一起跳动
  const fileMeta =
    file && !error
      ? {
          encoding: ENCODING_LABEL[file.encoding] ?? file.encoding,
          newline: file.newline === "crlf" ? "CRLF" : "LF",
        }
      : null;

  return (
    <>
      <Modal
        title={title}
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {subtitle}
            {fileMeta && (
              <span
                className="inline-flex h-[18px] shrink-0 items-center gap-1.5 rounded-full border border-line bg-[var(--card-bg-soft)] px-2 font-mono text-[9.5px] tracking-[0.04em] text-dim"
                title="保存时会按原编码与换行方式写回"
              >
                {fileMeta.encoding}
                <span className="text-faint" aria-hidden="true">
                  ·
                </span>
                {fileMeta.newline}
              </span>
            )}
          </span>
        }
        size="xl"
        maximizable
        maximized={maximized}
        onMaximizedChange={setMaximized}
        onClose={requestClose}
        dismissable={!saving}
        extra={
          /* 状态与保存整体上移进标题栏：底部不再有操作栏，
             编辑区和提示行直接贴到弹窗底边，纵向空间全留给代码 */
          <div className="flex items-center gap-2">
            <span className={cx("flex items-center gap-1.5 text-[10.5px]", statusClass)}>
              {saving && <Icon name="refresh" size={11} className="animate-spin" />}
              <span className="font-medium">{status}</span>
            </span>
            <GlassButton
              size="xs"
              variant="primary"
              className="px-3"
              onClick={() => void handleSave()}
              disabled={!dirty || loading || Boolean(error) || saving}
            >
              {saving ? "保存中…" : "保存"}
            </GlassButton>
            {/* 与放大/关闭之间留一道分隔，避免把「保存」误点成「关闭」 */}
            <span className="mx-0.5 h-3.5 w-px bg-[var(--border)]" aria-hidden="true" />
          </div>
        }
      >
        <div className={cx("flex flex-col gap-3", maximized && "min-h-0 flex-1")}>
          <div className="flex shrink-0 items-center gap-2.5 rounded-[var(--radius-sm)] border border-line bg-[var(--card-bg-soft)] px-3 py-2">
            <Icon name="folder" size={13} className="shrink-0 text-faint" />
            <span
              className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-dim"
              title={path}
            >
              {path}
            </span>
          </div>

          {loading ? (
            <div
              className={cx(
                "flex flex-col items-center justify-center gap-2 rounded-[var(--radius)] border border-line bg-[var(--inset)]",
                maximized && "min-h-0 flex-1",
              )}
              style={maximized ? undefined : { height }}
            >
              <Icon name="refresh" size={20} className="animate-spin text-[var(--accent)]" />
              <p className="text-[11.5px] text-faint">{text.loadingText}</p>
            </div>
          ) : error ? (
            <div
              className={cx(
                "flex flex-col items-center justify-center rounded-[var(--radius)] border border-line bg-[var(--inset)]",
                maximized && "min-h-0 flex-1",
              )}
              style={maximized ? undefined : { height }}
            >
              <EmptyState
                icon="alert"
                title={text.errorTitle}
                desc={error}
                action={
                  <GlassButton
                    size="xs"
                    variant="glass"
                    onClick={() => setReloadKey((value) => value + 1)}
                  >
                    <Icon name="refresh" size={12} />
                    重试
                  </GlassButton>
                }
              />
            </div>
          ) : (
            <CodeEditor
              value={draft}
              onChange={setDraft}
              language={language}
              height={height}
              fill={maximized}
              autoFocus
              ariaLabel={text.ariaLabel}
              onSave={() => void handleSave()}
              headerActions={
                <GlassButton
                  size="xs"
                  variant="ghost"
                  onClick={() => setReloadKey((value) => value + 1)}
                  disabled={dirty || saving}
                  title="放弃当前未保存内容并重新读取文件"
                >
                  <Icon name="refresh" size={12} />
                  重新读取
                </GlassButton>
              }
            />
          )}
        </div>
      </Modal>

      {confirmDiscard && (
        <ConfirmDialog
          title="放弃未保存的修改？"
          message={text.discardMessage}
          confirmText="放弃修改"
          cancelText="继续编辑"
          tone="danger"
          zIndex={60}
          onCancel={() => setConfirmDiscard(false)}
          onConfirm={() => {
            setConfirmDiscard(false);
            onClose();
          }}
        />
      )}
    </>
  );
}
