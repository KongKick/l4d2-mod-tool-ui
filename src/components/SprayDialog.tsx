import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  exportSpray,
  installSpray,
  previewSpray,
  type SprayExportResult,
  type SprayInstallResult,
  type SprayPreview,
} from "../api";
import { Icon } from "./Icon";
import { GlassButton } from "./GlassButton";
import { Modal, ModalField } from "./ui";

interface Props {
  onClose: () => void;
  onNotify: (msg: string) => void;
}

const SIZES = [128, 256, 512];

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toTextureName(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, "");
  const cleaned = base.replace(/[^A-Za-z0-9_-]/g, "_").replace(/_+/g, "_");
  return cleaned.slice(0, 64) || "spray";
}

export function SprayDialog({ onClose, onNotify }: Props) {
  const [sourcePath, setSourcePath] = useState("");
  const [preview, setPreview] = useState<SprayPreview | null>(null);
  const [size, setSize] = useState(256);
  const [name, setName] = useState("spray");
  const [busy, setBusy] = useState<"" | "preview" | "export" | "install">("");
  const [exportResult, setExportResult] = useState<SprayExportResult | null>(null);
  const [installResult, setInstallResult] = useState<SprayInstallResult | null>(null);

  async function pickImage() {
    if (!("__TAURI_INTERNALS__" in window)) {
      onNotify("当前在浏览器页面中，文件选择不可用");
      return;
    }
    const picked = await open({
      multiple: false,
      title: "选择喷漆图片",
      filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "bmp", "gif"] }],
    });
    if (typeof picked !== "string") return;

    setBusy("preview");
    try {
      const result = await previewSpray(picked);
      setSourcePath(picked);
      setPreview(result);
      setName(toTextureName(result.name));
      setExportResult(null);
      setInstallResult(null);
    } catch (e) {
      onNotify("读取图片失败：" + errorText(e));
    } finally {
      setBusy("");
    }
  }

  async function doExport() {
    if (!preview) return;
    const target = await open({
      directory: true,
      multiple: false,
      title: "选择 VTF / VMT 导出目录",
    });
    if (typeof target !== "string") return;

    setBusy("export");
    try {
      const result = await exportSpray(sourcePath, size, name, target);
      setExportResult(result);
      onNotify(`喷漆已导出：${result.fileName}.vtf / .vmt`);
    } catch (e) {
      onNotify("导出失败：" + errorText(e));
    } finally {
      setBusy("");
    }
  }

  async function doInstall() {
    if (!preview) return;
    setBusy("install");
    try {
      const result = await installSpray(sourcePath, size, name, name);
      setInstallResult(result);
      onNotify(`喷漆已安装：${result.outputPath}`);
    } catch (e) {
      onNotify("安装失败：" + errorText(e));
    } finally {
      setBusy("");
    }
  }

  return (
    <Modal
      title="喷漆制作"
      subtitle="图片居中裁剪为正方形，生成 VTF + VMT，可导出或直接打包进 addons"
      size="lg"
      onClose={onClose}
      dismissable={busy === ""}
      bodyClassName="grid gap-4 md:grid-cols-[240px_minmax(0,1fr)]"
      footer={
        <>
          <GlassButton size="sm" variant="ghost" onClick={onClose}>
            关闭
          </GlassButton>
          <div className="flex-1" />
          <GlassButton size="sm" onClick={doExport} disabled={!preview || busy !== ""}>
            {busy === "export" ? "导出中…" : "导出 VTF / VMT"}
          </GlassButton>
          <GlassButton size="sm" variant="primary" onClick={doInstall} disabled={!preview || busy !== ""}>
            {busy === "install" ? "安装中…" : "打包安装到 addons"}
          </GlassButton>
        </>
      }
    >
      {/* 预览：棋盘格底 + 正方形框，便于判断居中裁剪效果 */}
      <div className="flex flex-col gap-2">
        <div
          className="grid aspect-square w-full place-items-center overflow-hidden rounded-[var(--radius)] border border-line"
          style={{
            backgroundColor: "var(--inset)",
            backgroundImage:
              "linear-gradient(45deg, color-mix(in srgb, var(--text-faint) 12%, transparent) 25%, transparent 25%, transparent 75%, color-mix(in srgb, var(--text-faint) 12%, transparent) 75%), linear-gradient(45deg, color-mix(in srgb, var(--text-faint) 12%, transparent) 25%, transparent 25%, transparent 75%, color-mix(in srgb, var(--text-faint) 12%, transparent) 75%)",
            backgroundSize: "16px 16px",
            backgroundPosition: "0 0, 8px 8px",
          }}
        >
          {preview ? (
            <img className="h-full w-full object-cover" src={preview.dataUrl} alt="喷漆预览" />
          ) : (
            <div className="flex flex-col items-center gap-1 px-4 text-center">
              <Icon name="sparkle" size={22} className="text-faint" />
              <span className="text-[11.5px] text-dim">选择一张图片开始</span>
              <span className="text-[10px] text-faint">PNG / JPG / BMP / GIF（取第一帧）</span>
            </div>
          )}
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[10.5px] text-faint">
            {preview ? `${preview.width} × ${preview.height}` : "—"}
          </span>
          <GlassButton size="sm" onClick={pickImage} disabled={busy !== ""}>
            {busy === "preview" ? "读取中…" : preview ? "更换图片" : "选择图片"}
          </GlassButton>
        </div>
      </div>

      <div className="flex min-w-0 flex-col">
        <ModalField label="输出尺寸">
          <div className="grid grid-cols-3 gap-1.5">
            {SIZES.map((value) => (
              <button
                key={value}
                className={
                  "rounded-[9px] border px-2 py-2 font-mono text-[11px] transition-colors " +
                  (size === value
                    ? "border-[color-mix(in_srgb,var(--accent)_50%,transparent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "border-line bg-[var(--card-bg-soft)] text-dim hover:text-ink")
                }
                onClick={() => setSize(value)}
                disabled={busy !== ""}
              >
                {value} × {value}
              </button>
            ))}
          </div>
        </ModalField>

        <ModalField label="贴图名" hint="会写入 vgui/logos/custom/<贴图名>，仅保留字母、数字、_ 和 -">
          <input
            className="field"
            value={name}
            maxLength={64}
            onChange={(e) => setName(e.target.value)}
            placeholder="spray"
            disabled={busy !== ""}
          />
        </ModalField>

        {exportResult && (
          <div className="note note-accent mb-2 break-all">
            <strong className="text-[var(--ok)]">已导出</strong> {exportResult.fileName}.vtf / .vmt
            <br />
            目录：{exportResult.outputDir}
          </div>
        )}
        {installResult && (
          <div className="note note-accent break-all">
            <strong className="text-[var(--ok)]">已安装</strong> {installResult.packedFiles} 个文件
            <br />
            VPK：{installResult.outputPath}
          </div>
        )}
      </div>
    </Modal>
  );
}
