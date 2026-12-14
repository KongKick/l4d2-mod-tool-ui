import { useEffect, useMemo, useRef, useState } from "react";
import {
  getConflictTextPreview,
  type ConflictGroup,
  type ConflictTextPreview,
} from "../api";
import { CodeEditor } from "./code-editor/CodeEditor";
import { EmptyState, Modal } from "./ui";
import { GlassButton } from "./GlassButton";
import { Icon } from "./Icon";
import { cx } from "../lib/cx";

/* ============================================================
   冲突文件文本预览
   - 左侧列出该冲突组的全部 Mod，点击切换同一文件在不同 VPK 里的内容
   - 右侧复用 CodeEditor 的只读模式：行号、滚动与高亮容器现成，仅额外展示编码/行数
   - 预览不修改 VPK，因此没有保存与脏数据逻辑
   ============================================================ */

interface Props {
  group: ConflictGroup;
  file: string;
  onClose: () => void;
}

/** 空操作：CodeEditor 要求受控组件提供 onChange，只读预览不会被触发 */
const NOOP = () => {};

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

export function ConflictTextDialog({ group, file, onClose }: Props) {
  const [selectedPath, setSelectedPath] = useState(group.vpkFiles[0]?.path ?? "");
  const [preview, setPreview] = useState<ConflictTextPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [maximized, setMaximized] = useState(false);
  // 左侧 Mod 列表可折叠：折叠后只留一条窄栏，横向空间全给编辑器
  const [menuCollapsed, setMenuCollapsed] = useState(false);
  // 同一个 Mod 来回切换时不必重复读 VPK；关闭弹窗即丢弃缓存
  const cacheRef = useRef(new Map<string, ConflictTextPreview>());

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

  function retry() {
    cacheRef.current.delete(selectedPath);
    setReloadKey((value) => value + 1);
  }

  const badge = useMemo(() => extensionBadge(preview?.filePath ?? file), [preview?.filePath, file]);
  const currentIndex = Math.max(
    0,
    group.vpkFiles.findIndex((vpk) => vpk.path === current?.path),
  );

  return (
    <Modal
      title="文本预览"
      subtitle={
        <span className="font-mono text-[10.5px] break-all">{preview?.filePath ?? file}</span>
      }
      size="xl"
      maximizable
      maximized={maximized}
      onMaximizedChange={setMaximized}
      onClose={onClose}
      bodyClassName={cx(maximized && "flex min-h-0 flex-col")}
    >
      <div
        className={cx(
          "flex min-h-0 gap-3",
          maximized ? "min-h-0 flex-1" : "h-[min(62vh,560px)]",
        )}
      >
        {/* 左侧切换菜单：几个 Mod 就有几项，点击即换同一文件的另一份内容。
            可折叠成一条窄栏，把 172px 横向空间让给编辑器；折叠态仍保留当前是第几个 */}
        <aside
          className={cx(
            "flex shrink-0 flex-col overflow-hidden rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)]",
            "transition-[width] duration-200 ease-out motion-reduce:transition-none",
            menuCollapsed
              ? "w-10 items-center gap-2 px-1 py-1.5"
              : "w-[212px] gap-1 overflow-y-auto p-2",
          )}
        >
          {menuCollapsed ? (
            <>
              <button
                type="button"
                onClick={() => setMenuCollapsed(false)}
                className="grid h-7 w-7 shrink-0 place-items-center rounded-[7px] text-faint transition-colors hover:bg-[var(--card-bg)] hover:text-ink"
                title="展开 Mod 列表"
                aria-label="展开 Mod 列表"
                aria-expanded={false}
              >
                <Icon name="chevron" size={13} />
              </button>
              <span className="font-mono text-[10px] text-faint">{group.vpkFiles.length}</span>
              <span
                className="mt-0.5 text-[10px] font-semibold tracking-[0.12em] text-faint uppercase"
                style={{ writingMode: "vertical-rl" }}
              >
                冲突的 Mod
              </span>
              <span
                className="mt-auto grid h-6 w-6 shrink-0 place-items-center rounded-[6px] border border-[color-mix(in_srgb,var(--accent)_45%,transparent)] font-mono text-[10px] font-semibold text-[var(--accent)]"
                title={`当前第 ${currentIndex + 1} 个，共 ${group.vpkFiles.length} 个`}
              >
                {currentIndex + 1}
              </span>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between gap-1 px-1 pb-1">
                <span className="text-[10px] font-semibold tracking-[0.08em] text-faint uppercase">
                  冲突的 Mod
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  <span className="font-mono text-[10px] text-faint">{group.vpkFiles.length}</span>
                  <button
                    type="button"
                    onClick={() => setMenuCollapsed(true)}
                    className="grid h-6 w-6 place-items-center rounded-[6px] text-faint transition-colors hover:bg-[var(--card-bg)] hover:text-ink"
                    title="收起 Mod 列表"
                    aria-label="收起 Mod 列表"
                    aria-expanded
                  >
                    <Icon name="chevron" size={12} className="rotate-180" />
                  </button>
                </span>
              </div>
              {group.vpkFiles.map((vpk, index) => {
                const active = vpk.path === current?.path;
                return (
                  <button
                    key={vpk.path}
                    type="button"
                    onClick={() => setSelectedPath(vpk.path)}
                    className={cx(
                      "w-full rounded-[8px] border px-2 py-1.5 text-left transition-colors",
                      active
                        ? "border-[color-mix(in_srgb,var(--accent)_55%,transparent)] bg-[var(--card-bg)]"
                        : "border-transparent hover:border-line hover:bg-[var(--card-bg-soft)]",
                    )}
                    title={vpk.path}
                    aria-pressed={active}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="w-[1.8em] shrink-0 text-right font-mono text-[9.5px] text-faint/70">
                        {index + 1}
                      </span>
                      <Icon
                        name="box"
                        size={11}
                        className={cx("shrink-0", active ? "text-[var(--accent)]" : "text-faint")}
                      />
                      <span
                        className={cx(
                          "min-w-0 flex-1 truncate text-[11.5px] font-medium",
                          active ? "text-ink" : "text-dim",
                        )}
                      >
                        {vpk.title || vpk.name}
                      </span>
                    </span>
                    <span className="mt-0.5 flex min-w-0 items-center gap-1.5 pl-[calc(1.8em+17px)]">
                      <span className="min-w-0 flex-1 truncate font-mono text-[9.5px] text-faint">
                        {vpk.name}
                      </span>
                      {vpk.location === "workshop" && (
                        <em className="shrink-0 text-[9px] not-italic text-[var(--violet)]">工坊</em>
                      )}
                    </span>
                  </button>
                );
              })}
            </>
          )}
        </aside>

        {/* 右侧内容：顶部是当前 Mod 与编码信息，下面是只读编辑器 */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-[var(--radius-sm)] border border-line bg-[var(--card-bg-soft)] px-3 py-2">
            <Icon name="box" size={12} className="shrink-0 text-faint" />
            <span className="min-w-0 truncate text-[11.5px] font-medium text-ink" title={current?.title || current?.name}>
              {current?.title || current?.name || "未知 Mod"}
            </span>
            {current?.location === "workshop" && <span className="badge badge-violet shrink-0">工坊</span>}
            {/* 只读状态从底部提示行移到信息条：与 Mod 归属同排，一眼能看出这里不能改 */}
            <span className="badge shrink-0 text-faint" title="只读预览，不会修改 VPK 内容">
              只读
            </span>
            <span className="ml-auto shrink-0 font-mono text-[10px] text-faint">
              {loading
                ? "读取中…"
                : preview
                  ? `${preview.encoding} · ${formatSize(preview.sizeBytes)} · ${preview.lineCount} 行`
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
                title="这个 Mod 无法预览"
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
              value={preview.content}
              onChange={NOOP}
              language="plaintext"
              badge={badge}
              readOnly
              fill
              ariaLabel={`${current?.name ?? "VPK"} 文本预览`}
            />
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
