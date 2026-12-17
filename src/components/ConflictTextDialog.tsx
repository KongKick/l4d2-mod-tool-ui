import { useEffect, useMemo, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import {
  exportConflictNut,
  getConflictTextPreview,
  saveConflictText,
  type ConflictGroup,
  type ConflictTextPreview,
} from "../api";
import { CodeEditor } from "./code-editor/CodeEditor";
import { getCodeLanguageForPath } from "./code-editor/languages";
import { ConfirmDialog, EmptyState, Modal } from "./ui";
import { GlassButton } from "./GlassButton";
import { Icon } from "./Icon";
import { ConflictModSidebar } from "./ConflictModSidebar";
import { cx } from "../lib/cx";

/* ============================================================
   冲突文件文本编辑
   - 左侧列出该冲突组的全部 Mod，点击切换同一文件在不同 VPK 里的内容
   - 右侧复用 CodeEditor 的编辑模式：按后缀启用 Squirrel / KeyValues 等高亮
   - 每个 Mod 的未保存草稿各自保留在弹窗内；保存时只写回当前 Mod 的 VPK，
     按原编码与换行还原并自动备份原文件
   ============================================================ */

interface Props {
  group: ConflictGroup;
  file: string;
  onClose: () => void;
  onNotify?: (message: string) => void;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 文件扩展名徽章：CodeEditor 的语言后缀不一定等于真实后缀（例如 cfg 也用纯文本） */
function extensionBadge(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  const index = name.lastIndexOf(".");
  return index >= 0 ? name.slice(index + 1).toUpperCase() : "TEXT";
}

function countLines(text: string): number {
  return 1 + (text.match(/\n/g)?.length ?? 0);
}

/**
 * 保存成功后重新读取失败时的兜底体积估算：按原编码与原换行粗略还原字节数，
 * 避免因为一次刷新失败把刚保存的内容显示回旧版本。
 */
function estimateBytes(text: string, encoding: string, newline: string): number {
  const normalized = newline === "crlf" ? text.replace(/\n/g, "\r\n") : text;
  if (encoding === "utf-16le" || encoding === "utf-16be") return normalized.length * 2 + 2;
  const utf8 = new TextEncoder().encode(normalized).length;
  return encoding === "utf-8-bom" ? utf8 + 3 : utf8;
}

export function ConflictTextDialog({ group, file, onClose, onNotify }: Props) {
  const [selectedPath, setSelectedPath] = useState(group.vpkFiles[0]?.path ?? "");
  const [preview, setPreview] = useState<ConflictTextPreview | null>(null);
  // 每个 Mod（按 VPK 路径）各自的未保存草稿；切换 Mod 不丢失，关闭弹窗才丢弃
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [maximized, setMaximized] = useState(false);
  // 左侧 Mod 列表可折叠：折叠后只留一条窄栏，横向空间全给编辑器
  const [menuCollapsed, setMenuCollapsed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // 同一个 Mod 来回切换时不必重复读 VPK；保存成功后用最新预览覆盖缓存
  const cacheRef = useRef(new Map<string, ConflictTextPreview>());
  const savingRef = useRef(false);
  const selectedPathRef = useRef(selectedPath);
  selectedPathRef.current = selectedPath;

  const current = group.vpkFiles.find((vpk) => vpk.path === selectedPath) ?? group.vpkFiles[0];

  useEffect(() => {
    if (!selectedPath) {
      setLoading(false);
      setPreview(null);
      setError("该冲突组没有可读取的 Mod");
      return;
    }

    const cached = cacheRef.current.get(selectedPath);
    if (cached) {
      setPreview(cached);
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setPreview(null);

    void getConflictTextPreview(selectedPath, file)
      .then((next) => {
        cacheRef.current.set(selectedPath, next);
        if (!cancelled) setPreview(next);
      })
      .catch((reason) => {
        if (!cancelled) setError(errorText(reason));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedPath, file, reloadKey]);

  // 当前 Mod 的草稿；未编辑时直接展示预览原文
  const draft = preview ? (drafts[selectedPath] ?? preview.content) : "";
  const dirty = preview !== null && draft !== preview.content;

  // 已加载过的 Mod 中仍有未保存修改的列表：用于关闭确认、侧栏角标与顶部状态
  const dirtyPaths = useMemo(() => {
    const paths: string[] = [];
    cacheRef.current.forEach((cached, path) => {
      const value = drafts[path];
      if (value !== undefined && value !== cached.content) paths.push(path);
    });
    return paths;
  }, [drafts, preview]);
  const otherDirtyCount = dirtyPaths.filter((path) => path !== selectedPath).length;

  // 切换目标或继续编辑后，不再显示上一次的「已保存」提示
  useEffect(() => {
    setSavedFlash(false);
  }, [selectedPath, draft]);

  function retry() {
    cacheRef.current.delete(selectedPath);
    setReloadKey((value) => value + 1);
  }

  async function handleSave() {
    if (!preview || !dirty || loading || savingRef.current) return;
    const targetPath = selectedPath;
    const targetFile = preview.filePath;
    const targetEncoding = preview.encodingId ?? "utf-8";
    const targetNewline = preview.newline === "crlf" ? "crlf" : "lf";
    const content = draft;
    savingRef.current = true;
    setSaving(true);
    try {
      const result = await saveConflictText(
        targetPath,
        targetFile,
        content,
        targetEncoding,
        targetNewline,
      );
      // 保存已提交：重新读取权威元信息（体积/行数/编码）；刷新失败时用本地内容兜底
      let fresh: ConflictTextPreview;
      try {
        fresh = await getConflictTextPreview(targetPath, file);
      } catch {
        fresh = {
          ...preview,
          content,
          encodingId: targetEncoding,
          newline: targetNewline,
          sizeBytes: estimateBytes(content, targetEncoding, targetNewline),
          lineCount: countLines(content),
        };
      }
      if (selectedPathRef.current === targetPath) {
        cacheRef.current.set(targetPath, fresh);
        setPreview(fresh);
        setDrafts((prev) => {
          if (!(targetPath in prev)) return prev;
          const next = { ...prev };
          delete next[targetPath];
          return next;
        });
        setSavedFlash(true);
      }
      const name = result?.fileName || current?.name || "VPK";
      onNotify?.(
        result?.backupPath
          ? `已保存到 ${name}，原文件备份在 ${result.backupPath}`
          : `已保存到 ${name}`,
      );
    } catch (reason) {
      // 保存失败保留草稿与脏状态，方便修正后重试
      onNotify?.(`保存失败：${errorText(reason)}`);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  /** 把当前 Mod 中的 .nuc 解密后另存为 .nut（只读 VPK，不修改原归档） */
  async function handleExportNut() {
    if (exporting || saving) return;
    if (!("__TAURI_INTERNALS__" in window)) {
      onNotify?.("导出 .nut 需要在桌面应用中使用");
      return;
    }
    try {
      const target = await save({
        title: "导出 .nut 源码",
        defaultPath: (preview?.filePath ?? file).split(/[\\/]/).pop()!.replace(/\.nuc$/i, ".nut"),
        filters: [{ name: "Squirrel 脚本", extensions: ["nut"] }],
      });
      if (!target) return;
      setExporting(true);
      const written = await exportConflictNut(selectedPath, preview?.filePath ?? file, target);
      onNotify?.(`已导出解密后的源码 → ${written}`);
    } catch (reason) {
      onNotify?.(`导出 .nut 失败：${errorText(reason)}`);
    } finally {
      setExporting(false);
    }
  }

  function requestClose() {
    if (savingRef.current) return;
    if (dirtyPaths.length > 0) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  }

  const badge = useMemo(() => extensionBadge(preview?.filePath ?? file), [preview?.filePath, file]);
  const languageId = useMemo(
    () => getCodeLanguageForPath(preview?.filePath ?? file).id,
    [preview?.filePath, file],
  );
  const status = loading
    ? "正在读取…"
    : error
      ? "读取失败"
      : saving
        ? "正在保存…"
        : dirty
          ? "有未保存修改"
          : savedFlash
            ? "已保存"
            : otherDirtyCount > 0
              ? `${otherDirtyCount} 个 Mod 有未保存修改`
              : "已加载";
  const statusClass = error
    ? "text-[var(--danger)]"
    : saving
      ? "text-[var(--accent)]"
      : dirty
        ? "text-[var(--warn)]"
        : savedFlash
          ? "text-[var(--ok)]"
          : otherDirtyCount > 0
            ? "text-[var(--warn)]"
            : "text-faint";

  return (
    <>
      <Modal
        title="文本编辑"
        subtitle={
          <span className="font-mono text-[10.5px] break-all">{preview?.filePath ?? file}</span>
        }
        size="xl"
        maximizable
        maximized={maximized}
        onMaximizedChange={setMaximized}
        onClose={requestClose}
        dismissable={!saving}
        bodyClassName={cx(maximized && "flex min-h-0 flex-col")}
        extra={
          /* 与启动脚本编辑器一致：状态与「保存」收进标题栏，正文只放 Mod 列表与编辑器 */
          <div className="flex items-center gap-2">
            {badge === "NUC" && (
              <GlassButton
                size="xs"
                variant="glass"
                onClick={() => void handleExportNut()}
                disabled={exporting || loading || Boolean(error)}
                title="把解密后的 .nuc 源码另存为 .nut 文件"
              >
                <Icon name="download" size={12} />
                {exporting ? "导出中…" : "导出 .nut"}
              </GlassButton>
            )}
            <span className={cx("flex items-center gap-1.5 text-[10.5px]", statusClass)}>
              {saving && <Icon name="refresh" size={11} className="animate-spin" />}
              <span className="font-medium">{status}</span>
            </span>
            <GlassButton
              size="xs"
              variant="primary"
              className="px-3"
              onClick={() => void handleSave()}
              disabled={!dirty || loading || Boolean(error) || saving || !preview}
            >
              {saving ? "保存中…" : "保存"}
            </GlassButton>
            <span className="mx-0.5 h-3.5 w-px bg-[var(--border)]" aria-hidden="true" />
          </div>
        }
      >
        <div
          className={cx(
            "flex min-h-0 gap-3",
            maximized ? "min-h-0 flex-1" : "h-[min(62vh,560px)]",
          )}
        >
          {/* 左侧切换菜单：复用冲突 Mod 侧栏，有未保存草稿的 Mod 带琥珀色圆点 */}
          <ConflictModSidebar
            vpks={group.vpkFiles}
            selectedPath={selectedPath}
            dirtyPaths={dirtyPaths}
            disabled={saving}
            collapsed={menuCollapsed}
            onCollapsedChange={setMenuCollapsed}
            onSelect={setSelectedPath}
          />

          {/* 右侧内容：顶部是当前 Mod 与编码信息，下面是可编辑的代码编辑器 */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-[var(--radius-sm)] border border-line bg-[var(--card-bg-soft)] px-3 py-2">
              <Icon name="box" size={12} className="shrink-0 text-faint" />
              <span className="min-w-0 truncate text-[11.5px] font-medium text-ink" title={current?.title || current?.name}>
                {current?.title || current?.name || "未知 Mod"}
              </span>
              {current?.location === "workshop" && <span className="badge badge-violet shrink-0">工坊</span>}
              {badge === "NUC" && (
                <span className="badge badge-accent shrink-0" title=".nuc 是 ICE 加密的 .nut 源码，预览时自动解密，保存时按原密钥重新加密">
                  已解密
                </span>
              )}
              <span
                className="badge shrink-0 text-[var(--accent)]"
                title="修改后点击「保存」只写回当前 Mod 的 VPK；保存前会自动备份原文件"
              >
                可编辑
              </span>
              <span className="ml-auto shrink-0 font-mono text-[10px] text-faint">
                {loading
                  ? "读取中…"
                  : preview
                    ? `${preview.encoding} · ${preview.newline === "crlf" ? "CRLF" : "LF"} · ${formatSize(preview.sizeBytes)} · ${preview.lineCount} 行`
                    : error
                      ? "读取失败"
                      : ""}
              </span>
            </div>

            {loading ? (
              <div className="grid min-h-0 flex-1 place-items-center rounded-[var(--radius)] border border-line bg-[var(--inset)]">
                <div className="flex flex-col items-center gap-2 text-faint">
                  <Icon name="refresh" size={20} className="animate-spin text-[var(--accent)]" />
                  <span className="text-[11.5px]">正在从 VPK 读取文本…</span>
                </div>
              </div>
            ) : error ? (
              <div className="grid min-h-0 flex-1 place-items-center rounded-[var(--radius)] border border-line bg-[var(--inset)]">
                <EmptyState
                  icon="alert"
                  title="这个 Mod 无法读取"
                  desc={error}
                  action={
                    <GlassButton size="xs" variant="glass" onClick={retry}>
                      <Icon name="refresh" size={12} />
                      重试
                    </GlassButton>
                  }
                />
              </div>
            ) : preview ? (
              <CodeEditor
                value={draft}
                onChange={(next) => setDrafts((prev) => ({ ...prev, [selectedPath]: next }))}
                language={languageId}
                badge={badge}
                readOnly={saving}
                fill
                autoFocus
                onSave={() => void handleSave()}
                ariaLabel={`${current?.name ?? "VPK"} 文本编辑`}
              />
            ) : null}
          </div>
        </div>
      </Modal>

      {confirmDiscard && (
        <ConfirmDialog
          title="放弃未保存的修改？"
          message={`有 ${dirtyPaths.length} 个 Mod 的修改尚未保存到 VPK，关闭后这些修改会丢失。`}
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