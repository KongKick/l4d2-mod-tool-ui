import { useCallback, useEffect, useState } from "react";
import {
  createSnapshot,
  deleteSnapshot,
  formatSize,
  getRestorePlan,
  listSnapshots,
  openSnapshotDirectory,
  renameSnapshot,
  restoreSnapshot,
  SNAPSHOT_STREAM_URL,
  type SnapshotProgress,
  type SnapshotRestorePlan,
  type SnapshotSummary,
  type SnapshotType,
} from "../api";
import { Icon } from "./Icon";
import { GlassButton } from "./GlassButton";
import { EmptyState, Modal, Panel, PanelHeader, PromptDialog, ConfirmDialog, RowAction, Segmented, Stat } from "./ui";
import { cx } from "../lib/cx";

interface Props {
  onNotify: (msg: string) => void;
  /** 恢复完成后通知外层刷新 Mod 列表 */
  onRestored: () => void;
}

const TYPE_LABEL: Record<SnapshotType, string> = {
  filename: "文件名快照",
  full: "完整备份",
};

const ACTION_LABEL: Record<string, string> = {
  enable: "启用",
  disable: "禁用",
  restore: "还原",
  skip: "跳过",
  missing: "缺失",
};

/** 恢复动作对应的徽章配色 */
const ACTION_BADGE: Record<string, string> = {
  enable: "badge-ok",
  disable: "badge-off",
  restore: "badge-accent",
  skip: "badge-warn",
  missing: "badge-danger",
};

function formatTime(value: string): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 进度条 + 阶段文案：创建快照、检查恢复计划、执行恢复共用同一套展示 */
function ProgressBody({ progress, fallback }: { progress: SnapshotProgress | null; fallback: string }) {
  // 逐条推进时按条目算百分比；有总字节时优先用字节
  const percent = (() => {
    if (!progress) return 0;
    if (progress.percent > 0) return progress.percent;
    if (progress.total > 0) return Math.round((progress.current * 100) / progress.total);
    return 0;
  })();
  // 还没拿到总数（读取目录 / 统计文件阶段）时用不确定态动画，避免进度条卡在 0%
  const indeterminate = !progress || (progress.totalBytes === 0 && progress.percent === 0 && progress.total === 0);

  const text = (() => {
    if (!progress) return "准备中…";
    if (progress.stage === "failed") return "失败";
    if (progress.stage === "done") {
      return progress.totalBytes > 0 ? formatSize(progress.totalBytes) : `${progress.total} 项`;
    }
    if (progress.stage === "planned") return `${progress.total} 项`;
    if (progress.totalBytes > 0) {
      return `${formatSize(progress.processedBytes)} / ${formatSize(progress.totalBytes)}`;
    }
    if (progress.total > 0) return `${progress.current} / ${progress.total}`;
    return "准备中…";
  })();

  return (
    <div className="flex items-center gap-3">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] border border-[color-mix(in_srgb,var(--accent)_30%,transparent)] bg-[var(--accent-soft)] text-[var(--accent)]">
        <Icon name="layers" size={16} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="mb-1.5 flex items-baseline justify-between gap-3">
          <span className="min-w-0 truncate text-[12px] font-medium text-ink">
            {progress?.message ?? fallback}
          </span>
          <span className="shrink-0 font-mono text-[11px] text-faint">{text}</span>
        </div>
        <div
          className="relative h-1.5 overflow-hidden rounded-full bg-[var(--inset)]"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={indeterminate ? undefined : percent}
          aria-label="进度"
        >
          <div
            className={cx(
              "absolute inset-y-0 left-0 rounded-full bg-[var(--accent)] transition-[width] duration-300 ease-out",
              indeterminate && "animate-progress-indeterminate",
            )}
            style={indeterminate ? undefined : { width: `${Math.max(3, percent)}%` }}
          />
        </div>
      </div>
    </div>
  );
}

export function SnapshotPanel({ onNotify, onRestored }: Props) {
  const [snapshots, setSnapshots] = useState<SnapshotSummary[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [name, setName] = useState("");
  const [type, setType] = useState<SnapshotType>("filename");
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [plan, setPlan] = useState<SnapshotRestorePlan | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  // 重命名 / 删除改用应用内弹窗，不用 window.prompt / confirm
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [renamingBusy, setRenamingBusy] = useState(false);
  const [deleting, setDeleting] = useState<SnapshotSummary | null>(null);
  // 后端通过 SSE 推送进度；创建 / 检查计划 / 执行恢复共用一个进度快照
  const [progress, setProgress] = useState<SnapshotProgress | null>(null);
  // 检查恢复计划（读取清单 + 逐个校验 SHA-256，完整备份时很慢）也走弹窗进度
  const [checkingPlan, setCheckingPlan] = useState<SnapshotSummary | null>(null);
  // 执行恢复期间的弹窗进度
  const [restoring, setRestoring] = useState<SnapshotSummary | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setSnapshots(await listSnapshots());
    } catch (e) {
      onNotify("读取快照失败：" + (e instanceof Error ? e.message : String(e)));
      setSnapshots([]);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    load();
  }, [load]);

  // 订阅进度事件：EventSource 在 Tauri WebView（Chromium）中可用，与工坊下载共用同一套写法
  useEffect(() => {
    const source = new EventSource(SNAPSHOT_STREAM_URL);
    source.addEventListener("progress", (event) => {
      try {
        setProgress(JSON.parse((event as MessageEvent).data) as SnapshotProgress);
      } catch {
        /* 忽略无法解析的事件 */
      }
    });
    return () => source.close();
  }, []);

  async function handleCreate() {
    const cleaned = name.trim();
    if (!cleaned) {
      onNotify("请输入快照名称");
      return;
    }
    setCreating(true);
    setProgress(null);
    onNotify(type === "full" ? "正在创建完整备份，文件较多时请稍候…" : "正在创建快照…");
    try {
      const created = await createSnapshot(cleaned, type);
      setName("");
      onNotify(`快照已创建：${created.name}（${created.itemCount} 个文件）`);
      await load();
    } catch (e) {
      onNotify("创建失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setCreating(false);
      setProgress(null);
    }
  }

  async function previewRestore(snapshot: SnapshotSummary) {
    setBusyId(snapshot.id);
    setPlanLoading(true);
    setCheckingPlan(snapshot);
    setProgress(null);
    try {
      const next = await getRestorePlan(snapshot.id);
      setPlan(next);
    } catch (e) {
      onNotify("生成恢复计划失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setPlanLoading(false);
      setBusyId(null);
      setCheckingPlan(null);
      setProgress(null);
    }
  }

  async function executeRestore() {
    if (!plan) return;
    const target = snapshots?.find((s) => s.id === plan.snapshotId) ?? null;
    setBusyId(plan.snapshotId);
    setRestoring(target);
    setProgress(null);
    try {
      const result = await restoreSnapshot(plan.snapshotId);
      onNotify(
        `恢复完成：启用 ${result.enabled}，禁用 ${result.disabled}，还原 ${result.restored}，缺失 ${result.missing}`,
      );
      setPlan(null);
      await load();
      onRestored();
    } catch (e) {
      onNotify("恢复失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusyId(null);
      setRestoring(null);
      setProgress(null);
    }
  }

  /** 打开重命名弹窗；实际提交在 submitRename 里做，方便显示保存中状态 */
  function handleRename(snapshot: SnapshotSummary) {
    setRenaming({ id: snapshot.id, name: snapshot.name });
  }

  async function submitRename(nextName: string) {
    if (!renaming) return;
    const target = snapshots?.find((s) => s.id === renaming.id);
    if (target && nextName === target.name) {
      setRenaming(null);
      return;
    }
    setRenamingBusy(true);
    try {
      await renameSnapshot(renaming.id, nextName);
      setRenaming(null);
      onNotify("已改名");
      await load();
    } catch (e) {
      onNotify("改名失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setRenamingBusy(false);
    }
  }

  function handleDelete(snapshot: SnapshotSummary) {
    setDeleting(snapshot);
  }

  async function confirmDelete() {
    if (!deleting) return;
    setBusyId(deleting.id);
    try {
      await deleteSnapshot(deleting.id);
      setDeleting(null);
      onNotify("快照已删除");
      await load();
    } catch (e) {
      onNotify("删除失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusyId(null);
    }
  }

  async function handleOpenDirectory() {
    try {
      await openSnapshotDirectory();
    } catch (e) {
      onNotify("打开目录失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  const totalBytes = (snapshots ?? []).reduce((sum, s) => sum + (s.totalBytes || 0), 0);

  return (
    <>
      <Panel className="h-full">
        <PanelHeader
          title="快照"
          meta={
            snapshots && (
              <span>
                {snapshots.length} 个 · {formatSize(totalBytes)}
              </span>
            )
          }
          hint={
            <span className="min-w-0 text-[11px] leading-relaxed text-faint">
              {type === "filename"
                ? "文件名快照只记录根目录 VPK 名称与启停状态，不复制文件，秒级完成。"
                : "完整备份会把根目录 VPK、同名图片和 addonlist.txt 打包成 zip，带 SHA-256 校验。"}
            </span>
          }
          actions={
            <>
              <GlassButton size="sm" onClick={handleOpenDirectory}>
                <Icon name="folder" size={13} />
                快照目录
              </GlassButton>
              <GlassButton size="sm" onClick={load} disabled={loading}>
                <Icon name="refresh" size={13} />
                {loading ? "刷新中…" : "刷新"}
              </GlassButton>
            </>
          }
        />

        {/* 创建条：名称 + 类型 + 创建，单行完成最常见操作 */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
          <div className="relative min-w-[220px] flex-1">
            <Icon
              name="plus"
              size={13}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint"
            />
            <input
              className="field pl-8"
              placeholder="快照名称，如：全开档 / 纯净档"
              value={name}
              maxLength={80}
              onChange={(e) => setName(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleCreate();
              }}
            />
          </div>
          <Segmented
            value={type}
            onChange={setType}
            options={[
              { value: "filename", label: "文件名快照" },
              { value: "full", label: "完整备份" },
            ]}
          />
          <GlassButton variant="primary" size="sm" onClick={handleCreate} disabled={creating}>
            <Icon name="plus" size={13} />
            {creating ? "创建中…" : "创建快照"}
          </GlassButton>
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-3">
          {snapshots === null && (
            <div className="space-y-2">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="glass-soft flex items-center gap-4 px-4 py-3.5">
                  <div className="flex-1 space-y-2">
                    <span className="skeleton w-[34%]" />
                    <span className="skeleton h-2 w-[56%]" />
                  </div>
                  <span className="skeleton h-6 w-24 rounded-[8px]" />
                </div>
              ))}
            </div>
          )}

          {snapshots !== null && snapshots.length === 0 && (
            <EmptyState
              icon="layers"
              title="还没有快照"
              desc="给当前 Mod 配置起个名字，创建第一个快照。之后可一键还原启停状态。"
            />
          )}

          {snapshots && snapshots.length > 0 && (
            <div className="space-y-2">
              {snapshots.map((snapshot) => (
                <div
                  key={snapshot.id}
                  className={cx(
                    "group flex items-center gap-4 rounded-[var(--radius)] border px-4 py-3 transition-colors",
                    snapshot.corrupt
                      ? "border-[color-mix(in_srgb,var(--danger)_26%,transparent)] bg-[color-mix(in_srgb,var(--danger)_7%,transparent)]"
                      : "border-line bg-[var(--card-bg-soft)] hover:bg-[var(--card-bg)]",
                  )}
                >
                  <span
                    className={cx(
                      "tile h-9 w-9",
                      snapshot.type === "full" ? "text-[var(--accent)]" : "text-[var(--info)]",
                    )}
                  >
                    <Icon name={snapshot.type === "full" ? "shield" : "layers"} size={16} />
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-[12.5px] font-semibold text-ink">{snapshot.name}</span>
                      <span className="chip">{TYPE_LABEL[snapshot.type] ?? snapshot.type}</span>
                      {snapshot.hasAddonList && <span className="chip chip-tag">含 addonlist</span>}
                      {snapshot.corrupt && <span className="badge badge-warn">已损坏</span>}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-faint">
                      <span className="font-mono">{formatTime(snapshot.createdAt)}</span>
                      <span className="text-faint/50">·</span>
                      <span>{snapshot.itemCount} 个 Mod</span>
                      <span className="text-faint/50">·</span>
                      <span>{formatSize(snapshot.totalBytes)}</span>
                      {snapshot.corrupt && snapshot.error && (
                        <>
                          <span className="text-faint/50">·</span>
                          <span className="text-[var(--danger)]">{snapshot.error}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <RowAction
                      variant="glass"
                      onClick={() => previewRestore(snapshot)}
                      disabled={snapshot.corrupt || busyId === snapshot.id}
                    >
                      {planLoading && busyId === snapshot.id ? "检查中…" : "恢复"}
                    </RowAction>
                    <RowAction onClick={() => handleRename(snapshot)} disabled={snapshot.corrupt}>
                      改名
                    </RowAction>
                    <RowAction
                      variant="danger"
                      icon="trash"
                      onClick={() => handleDelete(snapshot)}
                      disabled={busyId === snapshot.id}
                    >
                      删除
                    </RowAction>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Panel>

      {/* 创建进度弹窗：创建期间展示，完成后自动关闭并刷新列表 */}
      {creating && (
        <Modal
          title="正在创建快照"
          subtitle={type === "filename" ? "文件名快照" : "完整备份"}
          size="sm"
          onClose={() => undefined}
          dismissable={false}
          showClose={false}
          footer={
            <span className="text-[11px] text-faint">
              创建期间请勿关闭应用，文件较多时会持续一段时间。
            </span>
          }
        >
          <ProgressBody progress={progress} fallback="正在准备…" />

          <p className="mt-3 text-[11px] leading-relaxed text-faint">
            {type === "filename"
              ? "文件名快照只记录根目录 VPK 名称与启停状态，不复制文件。"
              : "完整备份会把根目录 VPK、同名图片和 addonlist.txt 打包成 zip，带 SHA-256 校验。"}
          </p>
        </Modal>
      )}

      {/* 检查恢复计划进度弹窗：完整备份要逐个校验 SHA-256，文件大时会持续一段时间 */}
      {checkingPlan && (
        <Modal
          title="正在检查恢复计划"
          subtitle={checkingPlan.name}
          size="sm"
          onClose={() => undefined}
          dismissable={false}
          showClose={false}
          footer={
            <span className="text-[11px] text-faint">检查只读取文件，不会改动 addons。</span>
          }
        >
          <ProgressBody progress={progress} fallback="正在准备检查…" />
        </Modal>
      )}

      {/* 执行恢复进度弹窗：解压校验 + 逐个还原文件。
          此时「恢复预览」弹窗仍挂在页面上，必须用更高层级才能盖住它 */}
      {restoring && (
        <Modal
          title="正在恢复快照"
          subtitle={restoring.name}
          size="sm"
          zIndex={60}
          onClose={() => undefined}
          dismissable={false}
          showClose={false}
          footer={
            <span className="text-[11px] text-faint">
              恢复期间请勿关闭应用，失败会自动回滚。
            </span>
          }
        >
          <ProgressBody progress={progress} fallback="正在准备恢复…" />
        </Modal>
      )}

      {plan && (
        <Modal
          title="恢复预览"
          subtitle={`${TYPE_LABEL[plan.type]} · ${plan.actions.length} 项操作`}
          size="lg"
          onClose={() => setPlan(null)}
          footer={
            <>
              <GlassButton size="sm" variant="ghost" onClick={() => setPlan(null)}>
                取消
              </GlassButton>
              <GlassButton
                size="sm"
                variant="primary"
                onClick={executeRestore}
                disabled={!plan.executable || busyId === plan.snapshotId}
              >
                {busyId === plan.snapshotId ? "恢复中…" : "确认恢复"}
              </GlassButton>
            </>
          }
        >
          <div className="mb-4 grid grid-cols-5 gap-3 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3">
            <Stat label="启用" value={plan.enableCount} tone="ok" />
            <Stat label="禁用" value={plan.disableCount} />
            <Stat label="还原" value={plan.restoreCount} tone="accent" />
            <Stat label="跳过" value={plan.skipCount} tone="warn" />
            <Stat label="缺失" value={plan.missingCount} tone={plan.missingCount > 0 ? "danger" : "default"} />
          </div>

          {plan.blockers.length > 0 && (
            <div className="note note-danger mb-3">
              <strong className="mb-1 block text-[11.5px]">存在阻断项，无法执行恢复</strong>
              {plan.blockers.map((b) => (
                <div key={b}>· {b}</div>
              ))}
            </div>
          )}

          {plan.warnings.length > 0 && (
            <div className="note note-warn mb-3">
              {plan.warnings.map((w) => (
                <div key={w}>· {w}</div>
              ))}
            </div>
          )}

          <div className="space-y-1">
            {plan.actions.length === 0 && <p className="py-6 text-center text-[12px] text-faint">没有需要执行的操作。</p>}
            {plan.actions.map((action, index) => (
              <div
                key={`${action.fileName}-${index}`}
                className="flex items-center gap-3 rounded-[9px] border border-line bg-[var(--card-bg-soft)] px-3 py-2"
              >
                <span className={cx("badge shrink-0", ACTION_BADGE[action.kind] ?? "badge-off")}>
                  {ACTION_LABEL[action.kind] ?? action.kind}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-ink" title={action.fileName}>
                  {action.fileName}
                </span>
                <span className="shrink-0 text-[11px] text-faint">{action.detail}</span>
              </div>
            ))}
          </div>
        </Modal>
      )}

      {renaming && (
        <PromptDialog
          title="重命名快照"
          subtitle="只改显示名称，不影响快照内容与目录"
          label="快照名称"
          defaultValue={renaming.name}
          placeholder="如：全开档 / 纯净档"
          hint="最多 80 个字符，名称在列表中唯一即可"
          confirmText="保存"
          busy={renamingBusy}
          onCancel={() => setRenaming(null)}
          onConfirm={submitRename}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title="删除快照"
          message={
            <>
              确定要删除快照
              <strong className="mx-1 text-ink">「{deleting.name}」</strong>
              吗？快照会移入回收站，可在回收站恢复。
            </>
          }
          details={[
            `${deleting.itemCount} 个 Mod · ${formatSize(deleting.totalBytes)}`,
            "快照会移入回收站，可随时恢复或彻底删除",
          ]}
          confirmText="删除快照"
          tone="danger"
          icon="trash"
          busy={busyId === deleting.id}
          onCancel={() => setDeleting(null)}
          onConfirm={confirmDelete}
        />
      )}
    </>
  );
}
