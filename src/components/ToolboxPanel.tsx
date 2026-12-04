import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  packVpk,
  scanModelStats,
  unpackVpk,
  type ModelStatsResult,
  type VpkPackResult,
  type VpkUnpackResult,
} from "../api";
import { SprayDialog } from "./SprayDialog";
import { MinidumpDialog } from "./MinidumpDialog";
import { ProblemScanDialog } from "./ProblemScanDialog";
import { ModelStatsDialog } from "./ModelStatsDialog";
import { Icon, type IconName } from "./Icon";
import { GlassButton } from "./GlassButton";
import { Panel, PanelHeader } from "./ui";
import { cx } from "../lib/cx";

interface Props {
  onNotify: (msg: string) => void;
  onChanged?: () => void;
}

function isTauri(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 单个工具卡的元信息，集中在一处便于统一排版 */
interface ToolMeta {
  title: string;
  icon: IconName;
  tone: string;
  desc: string;
}

const TOOL_META: Record<string, ToolMeta> = {
  unpack: {
    title: "VPK 解包",
    icon: "download",
    tone: "text-[var(--info)]",
    desc: "选择一个 .vpk 文件与输出位置，按内部目录结构解包到同名文件夹；同名文件夹自动加序号，不覆盖已有内容。",
  },
  pack: {
    title: "VPK 打包",
    icon: "layers",
    tone: "text-[var(--accent)]",
    desc: "选择 VPK 根目录（materials、scripts 等的父目录），输出单文件 v1 VPK；文件名默认取目录名，重名自动加序号。",
  },
  problem: {
    title: "问题 Mod 查找",
    icon: "alert",
    tone: "text-[var(--warn)]",
    desc: "按二分法保留当前测试半区，逐轮禁用一半候选，快速定位导致崩溃或卡顿的单个 Mod。",
  },
  spray: {
    title: "喷漆制作",
    icon: "sparkle",
    tone: "text-[var(--violet)]",
    desc: "导入一张图片，居中裁剪并缩放为 128/256/512 正方形，生成 VTF 与 VMT，可导出到文件夹或直接打包成 addons 下的 VPK。",
  },
  dump: {
    title: "崩溃转储查看器",
    icon: "shield",
    tone: "text-[var(--danger)]",
    desc: "选择 .mdmp 或 .dmp 文件，查看异常、线程、模块、内存范围和原始 stream 信息。",
  },
  stats: {
    title: "模型面数检测",
    icon: "grid",
    tone: "text-[var(--ok)]",
    desc: "扫描 addons 根目录与 workshop 下所有 VPK，读取 models/ 内的 .mdl、.vvd、.dx90.vtx，统计 LOD0 顶点与三角面数。",
  },
};

/** 工具卡：图标 + 标题 + 说明 + 主操作 + 结果区 */
function ToolCard({
  meta,
  actionLabel,
  busy,
  onAction,
  children,
}: {
  meta: ToolMeta;
  actionLabel: string;
  busy?: boolean;
  onAction: () => void;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2.5 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] p-3.5 transition-colors hover:bg-[var(--card-bg)]">
      <div className="flex items-start gap-2">
        <span className={cx("tile h-7 w-7", meta.tone)}>
          <Icon name={meta.icon} size={14} />
        </span>
        <h3 className="min-w-0 truncate py-1 text-[12.5px] font-semibold text-ink">{meta.title}</h3>
      </div>
      <p className="text-[11px] leading-relaxed text-dim">{meta.desc}</p>
      <div className="mt-auto pt-0.5">
        <GlassButton size="sm" variant="glass" onClick={onAction} disabled={busy}>
          {busy ? "处理中…" : actionLabel}
        </GlassButton>
      </div>
      {children}
    </div>
  );
}

/** 工具执行结果提示 */
function ToolResult({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-[9px] border border-[color-mix(in_srgb,var(--ok)_28%,transparent)] bg-[color-mix(in_srgb,var(--ok)_9%,transparent)] px-3 py-2 font-mono text-[10.5px] leading-relaxed break-all text-dim">
      {children}
    </div>
  );
}

export function ToolboxPanel({ onNotify, onChanged = () => {} }: Props) {
  const [unpacking, setUnpacking] = useState(false);
  const [packing, setPacking] = useState(false);
  const [unpackResult, setUnpackResult] = useState<VpkUnpackResult | null>(null);
  const [packResult, setPackResult] = useState<VpkPackResult | null>(null);
  const [scanning, setScanning] = useState(false);
  const [sprayOpen, setSprayOpen] = useState(false);
  const [dumpOpen, setDumpOpen] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [stats, setStats] = useState<ModelStatsResult | null>(null);
  // 结果弹窗：扫描完成后打开；关闭后结果保留，可再次打开
  const [statsOpen, setStatsOpen] = useState(false);

  async function pickAndUnpack() {
    if (!isTauri()) {
      onNotify("当前在浏览器页面中，文件选择不可用");
      return;
    }
    const picked = await open({
      multiple: false,
      title: "选择要解包的 VPK 文件",
      filters: [{ name: "VPK 文件", extensions: ["vpk"] }],
    });
    if (!picked || Array.isArray(picked)) return;

    const target = await open({
      directory: true,
      multiple: false,
      title: "选择解包输出位置",
    });
    if (!target || Array.isArray(target)) return;

    setUnpacking(true);
    try {
      const result = await unpackVpk(picked, target);
      setUnpackResult(result);
      onNotify(
        result.skippedFiles > 0
          ? `解包完成：${result.extractedFiles}/${result.totalFiles}，跳过外部归档 ${result.skippedFiles} 个`
          : `解包完成：${result.extractedFiles}/${result.totalFiles} 个文件`,
      );
    } catch (e) {
      onNotify("解包失败：" + errorText(e));
    } finally {
      setUnpacking(false);
    }
  }

  async function pickAndPack() {
    if (!isTauri()) {
      onNotify("当前在浏览器页面中，文件夹选择不可用");
      return;
    }
    const source = await open({
      directory: true,
      multiple: false,
      title: "选择打包目录（materials / scripts 等的父目录）",
    });
    if (!source || Array.isArray(source)) return;

    const target = await open({
      directory: true,
      multiple: false,
      title: "选择 VPK 输出位置",
    });
    if (!target || Array.isArray(target)) return;

    setPacking(true);
    try {
      const result = await packVpk(source, target);
      setPackResult(result);
      onNotify(`打包完成：${result.packedFiles} 个文件`);
    } catch (e) {
      onNotify("打包失败：" + errorText(e));
    } finally {
      setPacking(false);
    }
  }

  async function runModelStats() {
    setScanning(true);
    try {
      const result = await scanModelStats();
      setStats(result);
      setStatsOpen(true);
      onNotify(
        `面数检测完成：${result.totalMods} 个 Mod，${result.totalModels} 个模型，${result.totalTriangles.toLocaleString()} 个三角面`,
      );
    } catch (e) {
      onNotify("面数检测失败：" + errorText(e));
    } finally {
      setScanning(false);
    }
  }

  return (
    <>
      <Panel className="h-full">
        <PanelHeader
          title="工具箱"
          meta="VPK 解包 / 打包 · 问题查找 · 喷漆 · 崩溃转储 · 模型面数"
        />

        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
            <ToolCard meta={TOOL_META.unpack} actionLabel="选择并解包" busy={unpacking} onAction={pickAndUnpack}>
              {unpackResult && (
                <ToolResult>
                  <strong className="text-[var(--ok)]">完成</strong> {unpackResult.extractedFiles}/
                  {unpackResult.totalFiles} 个文件
                  {unpackResult.skippedFiles > 0 && `（跳过 ${unpackResult.skippedFiles}）`}
                  <br />
                  输出：{unpackResult.outputDir}
                </ToolResult>
              )}
            </ToolCard>

            <ToolCard meta={TOOL_META.pack} actionLabel="选择并打包" busy={packing} onAction={pickAndPack}>
              {packResult && (
                <ToolResult>
                  <strong className="text-[var(--ok)]">完成</strong> {packResult.packedFiles} 个文件
                  <br />
                  输出：{packResult.outputPath}
                </ToolResult>
              )}
            </ToolCard>

            <ToolCard meta={TOOL_META.problem} actionLabel="打开查找工具" onAction={() => setScanOpen(true)} />

            <ToolCard meta={TOOL_META.spray} actionLabel="打开制作工具" onAction={() => setSprayOpen(true)} />

            <ToolCard meta={TOOL_META.dump} actionLabel="选择并查看" onAction={() => setDumpOpen(true)} />

            <ToolCard meta={TOOL_META.stats} actionLabel={stats ? "查看结果" : "开始扫描"} busy={scanning} onAction={stats ? () => setStatsOpen(true) : runModelStats}>
              {scanning && <p className="text-[10.5px] text-faint">Mod 较多时可能需要几十秒，请稍候。</p>}
              {stats && (
                <ToolResult>
                  <strong className="text-[var(--ok)]">完成</strong> {stats.totalMods} 个 Mod /{" "}
                  {stats.totalModels} 个模型
                  <br />
                  {stats.totalVertices.toLocaleString()} 顶点 ·{" "}
                  {stats.totalTriangles.toLocaleString()} 三角面 · 耗时{" "}
                  {(stats.durationMs / 1000).toFixed(2)}s
                </ToolResult>
              )}
            </ToolCard>
          </div>

          <p className="note mt-2.5">
            当前版本只处理单文件 VPK（Mod 场景常见格式）；外部归档 xxx_001.vpk、多档案 VPK 暂不解包。
          </p>
        </div>
      </Panel>

      {sprayOpen && <SprayDialog onClose={() => setSprayOpen(false)} onNotify={onNotify} />}
      {dumpOpen && <MinidumpDialog onClose={() => setDumpOpen(false)} onNotify={onNotify} />}
      {scanOpen && (
        <ProblemScanDialog
          onClose={() => setScanOpen(false)}
          onNotify={onNotify}
          onChanged={onChanged}
        />
      )}
      {statsOpen && stats && (
        <ModelStatsDialog
          result={stats}
          scanning={scanning}
          onClose={() => setStatsOpen(false)}
          onRescan={runModelStats}
        />
      )}
    </>
  );
}
