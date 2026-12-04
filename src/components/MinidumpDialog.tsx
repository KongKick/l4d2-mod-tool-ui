import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { parseMinidump, type MinidumpResult } from "../api";
import { Icon } from "./Icon";
import { GlassButton } from "./GlassButton";
import { Modal, Stat } from "./ui";
import { cx } from "../lib/cx";

interface Props {
  onClose: () => void;
  onNotify: (msg: string) => void;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function hex(value: number, width: number): string {
  if (value < 0) return "-0x" + Math.abs(value).toString(16).toUpperCase().padStart(width, "0");
  return "0x" + value.toString(16).toUpperCase().padStart(width, "0");
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return (bytes / 1024 / 1024 / 1024).toFixed(2) + " GB";
  if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + " MB";
  return Math.max(1, Math.round(bytes / 1024)) + " KB";
}

function formatTime(seconds: number): string {
  if (!seconds) return "—";
  return new Date(seconds * 1000).toLocaleString();
}

/** 表格行：四列等宽，表头与数据共用 */
function TableRow({
  children,
  head = false,
}: {
  children: React.ReactNode;
  head?: boolean;
}) {
  return (
    <div
      className={cx(
        "grid grid-cols-[minmax(0,1fr)_110px_120px_90px] items-center gap-2 px-3",
        head
          ? "sticky top-0 z-10 border-b border-line bg-[var(--inset-2)] py-1.5 text-[10px] font-semibold tracking-[0.08em] text-faint uppercase"
          : "border-b border-line py-1.5 text-[11px] text-dim last:border-0",
      )}
    >
      {children}
    </div>
  );
}

/** 区块：标题 + 计数 + 内容 */
function Section({
  title,
  count,
  children,
}: {
  title: string;
  count?: number;
  children: React.ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-[var(--radius)] border border-line">
      <div className="flex items-center gap-2 border-b border-line bg-[var(--card-bg-soft)] px-3 py-2">
        <h3 className="text-[11.5px] font-semibold text-ink">{title}</h3>
        {count !== undefined && <span className="font-mono text-[10.5px] text-faint">{count}</span>}
      </div>
      {children}
    </section>
  );
}

export function MinidumpDialog({ onClose, onNotify }: Props) {
  const [result, setResult] = useState<MinidumpResult | null>(null);
  const [busy, setBusy] = useState(false);

  async function pickAndParse() {
    if (!("__TAURI_INTERNALS__" in window)) {
      onNotify("当前在浏览器页面中，文件选择不可用");
      return;
    }
    const picked = await open({
      multiple: false,
      title: "选择崩溃转储文件",
      filters: [{ name: "崩溃转储", extensions: ["mdmp", "dmp"] }],
    });
    if (typeof picked !== "string") return;

    setBusy(true);
    try {
      const parsed = await parseMinidump(picked);
      setResult(parsed);
      onNotify(
        `解析完成：${parsed.streamCount} 个 stream，${parsed.modules.length} 个模块，${parsed.threads.length} 个线程`,
      );
    } catch (e) {
      onNotify("解析失败：" + errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="崩溃转储查看器"
      subtitle="解析 .mdmp / .dmp，查看异常、线程、模块、内存范围与原始 stream"
      size="xl"
      onClose={onClose}
      dismissable={!busy}
      extra={
        <GlassButton size="sm" onClick={pickAndParse} disabled={busy}>
          {busy ? "解析中…" : result ? "更换文件" : "选择文件"}
        </GlassButton>
      }
      footer={
        <>
          <GlassButton size="sm" variant="ghost" onClick={onClose}>
            关闭
          </GlassButton>
          <GlassButton size="sm" variant="glass" onClick={pickAndParse} disabled={busy}>
            {busy ? "解析中…" : result ? "更换文件" : "选择并解析"}
          </GlassButton>
        </>
      }
    >
      {!result ? (
        <div className="flex flex-col items-center gap-2.5 rounded-[var(--radius)] border border-dashed border-line-strong bg-[var(--card-bg-soft)] px-6 py-12 text-center">
          <span className="tile h-11 w-11 text-[var(--danger)]">
            <Icon name="shield" size={20} />
          </span>
          <p className="text-[12.5px] font-medium text-dim">尚未选择转储文件</p>
          <p className="text-[11px] text-faint">支持 Windows Minidump（.mdmp / .dmp）</p>
          <GlassButton size="sm" variant="primary" className="mt-1" onClick={pickAndParse} disabled={busy}>
            {busy ? "解析中…" : "选择并解析"}
          </GlassButton>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {/* 摘要 */}
          <div className="grid grid-cols-2 gap-3 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3 md:grid-cols-5">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[10px] tracking-[0.08em] text-faint uppercase">文件</span>
              <span className="truncate font-mono text-[11px] font-semibold text-ink" title={result.fileName}>
                {result.fileName}
              </span>
            </div>
            <Stat label="大小" value={formatBytes(result.fileSize)} />
            <Stat
              label="系统"
              value={result.system ? `${result.system.architecture} · ${result.system.osVersion}` : "未提供"}
            />
            <Stat label="Streams" value={result.streamCount} />
            <Stat label="崩溃时间" value={formatTime(result.timeDateStamp)} />
          </div>

          {result.exception && (
            <Section title="异常" count={result.exception.threadId}>
              <div className="px-3 py-2.5">
                <span className="badge badge-danger mb-2">{result.exception.codeName}</span>
                <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-1 font-mono text-[11px]">
                  <span className="text-faint">异常代码</span>
                  <span className="break-all text-ink">
                    {hex(result.exception.code, 8)} ({result.exception.codeName})
                  </span>
                  <span className="text-faint">异常地址</span>
                  <span className="break-all text-ink">
                    {hex(result.exception.address, 16)}
                    {result.exception.moduleName
                      ? ` · ${result.exception.moduleName}+${hex(result.exception.moduleOffset, 8)}`
                      : ""}
                  </span>
                  <span className="text-faint">线程 ID</span>
                  <span className="text-ink">{result.exception.threadId}</span>
                  <span className="text-faint">异常参数</span>
                  <span className="break-all text-ink">
                    {result.exception.parameters.length > 0
                      ? result.exception.parameters.map((value) => hex(value, 16)).join(", ")
                      : "—"}
                  </span>
                </div>
              </div>
            </Section>
          )}

          <Section title="线程" count={result.threads.length}>
            <div className="max-h-[190px] overflow-auto">
              <TableRow head>
                <span>Thread ID</span>
                <span>优先级</span>
                <span>栈起始</span>
                <span>栈大小</span>
              </TableRow>
              {result.threads.map((thread) => (
                <TableRow key={thread.threadId}>
                  <span className="font-mono">{thread.threadId}</span>
                  <span className="font-mono">
                    {thread.priorityClass} / {thread.priority}
                  </span>
                  <span className="font-mono">{hex(thread.stackStart, 16)}</span>
                  <span className="font-mono">{formatBytes(thread.stackSize)}</span>
                </TableRow>
              ))}
            </div>
          </Section>

          <Section title="模块" count={result.modules.length}>
            <div className="max-h-[240px] overflow-auto">
              <TableRow head>
                <span>模块</span>
                <span>基址</span>
                <span>大小</span>
                <span>版本</span>
              </TableRow>
              {result.modules.map((module) => (
                <TableRow key={`${module.baseAddress}-${module.name}`}>
                  <span className="truncate font-mono" title={module.name}>
                    {module.name}
                  </span>
                  <span className="font-mono">{hex(module.baseAddress, 12)}</span>
                  <span className="font-mono">{formatBytes(module.size)}</span>
                  <span className="truncate font-mono" title={module.version ?? ""}>
                    {module.version || "—"}
                  </span>
                </TableRow>
              ))}
            </div>
          </Section>

          <Section title="内存范围" count={result.memoryRanges.length}>
            <div className="flex max-h-[160px] flex-wrap gap-1 overflow-auto px-3 py-2">
              {result.memoryRanges.slice(0, 300).map((range) => (
                <span
                  key={`${range.start}-${range.size}`}
                  className="rounded-[5px] border border-line bg-[var(--card-bg-soft)] px-1.5 py-0.5 font-mono text-[10.5px] text-dim"
                >
                  {hex(range.start, 12)} · {formatBytes(range.size)}
                </span>
              ))}
              {result.memoryRanges.length === 0 && <span className="text-[11px] text-faint">无内存范围信息</span>}
              {result.memoryRanges.length > 300 && (
                <span className="text-[11px] text-faint">仅显示前 300 项</span>
              )}
            </div>
          </Section>

          <Section title="原始 Stream" count={result.rawStreams.length}>
            <div className="max-h-[190px] overflow-auto">
              <TableRow head>
                <span>类型</span>
                <span>名称</span>
                <span>大小</span>
                <span>RVA</span>
              </TableRow>
              {result.rawStreams.map((stream, index) => (
                <TableRow key={`${stream.type}-${index}`}>
                  <span className="font-mono">{stream.type}</span>
                  <span className="truncate font-mono" title={stream.name}>
                    {stream.name}
                  </span>
                  <span className="font-mono">{formatBytes(stream.size)}</span>
                  <span className="font-mono">{hex(stream.rva, 8)}</span>
                </TableRow>
              ))}
            </div>
          </Section>

          {result.warnings.length > 0 && (
            <div className="note note-warn">
              <strong className="mb-1 block text-[11px]">解析提示</strong>
              {result.warnings.map((warning, index) => (
                <div key={index}>· {warning}</div>
              ))}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
