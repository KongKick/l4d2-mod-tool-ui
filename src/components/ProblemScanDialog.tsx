import { useEffect, useState } from "react";
import {
  getProblemScanSession,
  launchL4D2,
  restoreProblemScan,
  startProblemScan,
  submitProblemScan,
  type ProblemScanItem,
  type ProblemScanSession,
} from "../api";
import { GlassButton } from "./GlassButton";
import { Modal, Stat } from "./ui";
import { cx } from "../lib/cx";

interface Props {
  onClose: () => void;
  onNotify: (msg: string) => void;
  onChanged: () => void;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 候选清单：禁用以暖色点，保持启用以绿色点 */
function ItemRows({ items, tone }: { items: ProblemScanItem[]; tone: "disabled" | "enabled" }) {
  if (items.length === 0) {
    return <p className="px-2 py-3 text-[11px] text-faint">无</p>;
  }
  return (
    <div className="max-h-[190px] space-y-0.5 overflow-y-auto pr-1">
      {items.map((item) => (
        <div
          key={item.name}
          className="flex items-center gap-2 rounded-[7px] px-2 py-1 transition-colors hover:bg-[var(--card-bg-soft)]"
        >
          <span
            className={cx(
              "status-dot shrink-0",
              tone === "disabled" ? "text-[var(--warn)]" : "text-[var(--ok)]",
            )}
          />
          <div className="flex min-w-0 flex-col">
            <span className="truncate text-[11.5px] text-ink" title={item.title || item.name}>
              {item.title || item.name}
            </span>
            <span className="truncate font-mono text-[10px] text-faint" title={item.name}>
              {item.name}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

export function ProblemScanDialog({ onClose, onNotify, onChanged }: Props) {
  const [session, setSession] = useState<ProblemScanSession | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getProblemScanSession()
      .then(setSession)
      .catch((e) => onNotify("读取查找状态失败：" + errorText(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function run(action: () => Promise<ProblemScanSession>, success: string) {
    setBusy(true);
    try {
      const next = await action();
      setSession(next);
      onNotify(success);
      onChanged();
    } catch (e) {
      onNotify("操作失败：" + errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function doRestore() {
    setBusy(true);
    try {
      const next = await restoreProblemScan();
      setSession(next);
      onNotify("已恢复所有 Mod 的原始启用状态");
      onChanged();
    } catch (e) {
      onNotify("恢复失败：" + errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function doLaunch() {
    try {
      await launchL4D2();
      onNotify("正在通过 Steam 启动 L4D2…");
    } catch (e) {
      onNotify("启动失败：" + errorText(e));
    }
  }

  async function doStart() {
    await run(startProblemScan, "已开始查找，请启动游戏测试本轮状态");
  }

  async function submit(result: "still_exists" | "gone") {
    await run(
      () => submitProblemScan(result),
      result === "still_exists" ? "已保留启用的一半候选" : "已保留被禁用的一半候选",
    );
  }

  const active = session?.active && session.status === "active";
  const found = session?.status === "found" && session.suspiciousMod;
  const restored = session?.status === "restored";

  return (
    <Modal
      title="问题 Mod 查找"
      subtitle="按二分法保留当前测试半区，逐轮缩小单个问题 Mod 的范围"
      size="lg"
      onClose={onClose}
      dismissable={!busy}
      footer={
        active ? (
          <>
            <GlassButton size="sm" variant="ghost" onClick={doLaunch} disabled={busy}>
              启动 L4D2
            </GlassButton>
            <GlassButton size="sm" variant="ghost" onClick={doRestore} disabled={busy}>
              退出并恢复
            </GlassButton>
            <div className="flex-1" />
            <GlassButton size="sm" variant="danger" onClick={() => submit("still_exists")} disabled={busy}>
              仍有问题
            </GlassButton>
            <GlassButton size="sm" variant="primary" onClick={() => submit("gone")} disabled={busy}>
              已经正常
            </GlassButton>
          </>
        ) : found ? (
          <>
            <GlassButton size="sm" variant="ghost" onClick={doRestore} disabled={busy}>
              再恢复一次
            </GlassButton>
            <div className="flex-1" />
            <GlassButton size="sm" onClick={doStart} disabled={busy}>
              重新开始
            </GlassButton>
            <GlassButton size="sm" variant="primary" onClick={onClose}>
              完成
            </GlassButton>
          </>
        ) : restored ? (
          <GlassButton size="sm" variant="primary" onClick={doStart} disabled={busy}>
            开始查找
          </GlassButton>
        ) : (
          <GlassButton size="sm" variant="primary" onClick={doStart} disabled={busy}>
            {busy ? "准备中…" : "开始查找"}
          </GlassButton>
        )
      }
    >
      {!session ? (
        <p className="py-8 text-center text-[12px] text-faint">正在读取查找状态…</p>
      ) : active ? (
        <>
          <div className="mb-3 grid grid-cols-3 gap-3 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3">
            <Stat label="当前轮次" value={`第 ${session.round} 轮`} tone="accent" />
            <Stat label="候选" value={session.currentCandidates.length} />
            <Stat label="本轮禁用" value={session.currentDisabled.length} tone="warn" />
          </div>

          <div className="grid gap-2.5 md:grid-cols-2">
            <section className="rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] p-2.5">
              <h4 className="mb-1 flex items-center gap-1.5 px-1 text-[11px] font-semibold tracking-[0.06em] text-[var(--warn)] uppercase">
                本轮禁用 <span className="text-faint">({session.currentDisabled.length})</span>
              </h4>
              <ItemRows items={session.currentDisabled} tone="disabled" />
            </section>
            <section className="rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] p-2.5">
              <h4 className="mb-1 flex items-center gap-1.5 px-1 text-[11px] font-semibold tracking-[0.06em] text-[var(--ok)] uppercase">
                保持启用 <span className="text-faint">({session.currentEnabled.length})</span>
              </h4>
              <ItemRows items={session.currentEnabled} tone="enabled" />
            </section>
          </div>

          <div className="note note-accent mt-3">
            启动游戏进入一局测试：问题仍在就点「仍有问题」，恢复正常就点「已经正常」。
            {session.appliedDisabled.length > session.currentDisabled.length && (
              <> 本轮共禁用 {session.appliedDisabled.length} 个（含前几轮已排除的 Mod）。</>
            )}
          </div>
        </>
      ) : found ? (
        <>
          <div className="flex flex-col items-center gap-1.5 rounded-[var(--radius)] border border-[color-mix(in_srgb,var(--ok)_28%,transparent)] bg-[color-mix(in_srgb,var(--ok)_8%,transparent)] px-5 py-6 text-center">
            <span className="badge badge-ok mb-1">找到可疑 Mod</span>
            <h3 className="text-[15px] font-semibold text-ink">
              {session.suspiciousMod?.title || session.suspiciousMod?.name}
            </h3>
            <p className="font-mono text-[11px] text-dim">{session.suspiciousMod?.name}</p>
            <p className="max-w-full truncate font-mono text-[10.5px] text-faint" title={session.suspiciousMod?.path}>
              {session.suspiciousMod?.path}
            </p>
            <p className="mt-1 text-[11px] text-faint">查找结束，已恢复所有 Mod 的原始启用状态。</p>
          </div>
        </>
      ) : restored ? (
        <p className="note note-accent">已恢复所有 Mod 的原始启用状态，可以重新开始查找。</p>
      ) : (
        <>
          <div className="space-y-2.5 text-[12px] leading-relaxed text-dim">
            <p>
              工具会把当前<strong className="text-ink">已启用的根目录 Mod</strong>排序后一刀两半：一半禁用、一半保留启用。
            </p>
            <ol className="ml-1 space-y-1.5 border-l border-line pl-4">
              <li className="relative">
                <span className="absolute top-[7px] -left-[21px] h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
                启动游戏，进入能复现问题的一局。
              </li>
              <li className="relative">
                <span className="absolute top-[7px] -left-[21px] h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
                问题仍在 → 保留启用的一半；问题消失 → 保留被禁用的一半。
              </li>
              <li className="relative">
                <span className="absolute top-[7px] -left-[21px] h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
                重复以上步骤，直到只剩一个可疑 Mod。
              </li>
            </ol>
            <p className="note">查找过程中可以随时点「退出并恢复」，所有 Mod 会回到原始启用状态。</p>
          </div>
        </>
      )}
    </Modal>
  );
}
