import type { GameDirHistoryEntry } from "../api";
import { GlassButton } from "./GlassButton";
import { Icon } from "./Icon";
import { Modal } from "./ui";
import { cx } from "../lib/cx";

interface Props {
  entries: GameDirHistoryEntry[];
  currentPath: string | null;
  /** 正在处理的路径；按钮据此禁用，避免重复提交 */
  busyPath: string | null;
  /** 正在处理的动作，用于区分“切换中”和“删除中” */
  busyAction: "use" | "delete" | null;
  onClose: () => void;
  /** 使用某条历史记录切换游戏目录 */
  onUse: (path: string) => void;
  /** 删除某条历史记录 */
  onDelete: (path: string) => void;
  /** 在资源管理器中打开该目录 */
  onOpen: (path: string) => void;
}

/** 历史时间尽量贴近用户认知：今天 / 昨天优先，其余显示完整日期 */
function formatSelectedAt(timestamp: number | null | undefined): string {
  if (!timestamp || timestamp <= 0) return "时间未知";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "时间未知";
  const now = new Date();
  const time = date.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();
  if (sameDay(date, now)) return `今天 ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return `昨天 ${time}`;
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日 ${time}`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${time}`;
}

/**
 * 游戏根目录历史弹窗。
 *
 * <p>数据由后端 app_config.game_dir_history 提供；当前目录用徽标标出，
 * 非当前项可以直接切换、单独在资源管理器中打开，或删除其历史记录。
 * 删除只清理历史列表，不会删除磁盘上的游戏目录。
 */
export function GameDirHistoryDialog({
  entries,
  currentPath,
  busyPath,
  busyAction,
  onClose,
  onUse,
  onDelete,
  onOpen,
}: Props) {
  const sorted = [...entries].sort((a, b) => (b.selectedAt ?? 0) - (a.selectedAt ?? 0));
  const normalizePath = (path: string) => path.trim().replace(/[\\/]+$/, "").toLowerCase();
  const current = currentPath ? normalizePath(currentPath) : "";

  return (
    <Modal
      title="游戏目录历史"
      subtitle={
        sorted.length > 0
          ? `共 ${sorted.length} 条，最近选择的在最上面`
          : "记录每次成功选择的游戏根目录"
      }
      onClose={onClose}
      size="lg"
      footer={
        <GlassButton variant="glass" onClick={onClose}>
          关闭
        </GlassButton>
      }
    >
      {sorted.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-10 text-center">
          <span className="tile h-11 w-11 text-faint">
            <Icon name="clock" size={20} />
          </span>
          <p className="text-[12.5px] font-medium text-dim">还没有历史记录</p>
          <p className="max-w-[340px] text-[11px] leading-relaxed text-faint">
            选择一次游戏根目录后，这里会保留最近 20 条记录；同一路径再次选择只更新时间并置顶。
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {sorted.map((entry) => {
            const isCurrent = normalizePath(entry.path) === current;
            const isUseBusy = busyPath === entry.path && busyAction === "use";
            const isDeleteBusy = busyPath === entry.path && busyAction === "delete";
            return (
              <div
                key={entry.path}
                className={cx(
                  "rounded-[10px] border px-3.5 py-3",
                  isCurrent
                    ? "border-[color-mix(in_srgb,var(--accent)_32%,transparent)] bg-[var(--card-bg-soft)]"
                    : "border-line bg-[var(--inset)]",
                )}
              >
                <div className="flex items-start gap-2.5">
                  <span
                    className={cx(
                      "tile mt-0.5 h-8 w-8 shrink-0",
                      isCurrent ? "text-[var(--accent)]" : "text-faint",
                    )}
                  >
                    <Icon name="folder" size={15} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className="break-all font-mono text-[11.5px] leading-relaxed text-ink"
                        title={entry.path}
                      >
                        {entry.path}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-2">
                      <span className="text-[10.5px] text-faint">
                        {formatSelectedAt(entry.selectedAt)}
                      </span>
                      {isCurrent && <span className="badge badge-accent">当前</span>}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <GlassButton
                      size="xs"
                      variant="ghost"
                      onClick={() => onOpen(entry.path)}
                      title={`在资源管理器中打开 ${entry.path}`}
                    >
                      <Icon name="external" size={12} />
                      打开
                    </GlassButton>
                    {!isCurrent && (
                      <>
                        <GlassButton
                          size="xs"
                          variant="primary"
                          disabled={busyPath !== null}
                          onClick={() => onUse(entry.path)}
                          title={`切换到 ${entry.path}`}
                        >
                          {isUseBusy ? "切换中…" : "使用"}
                        </GlassButton>
                        <GlassButton
                          size="xs"
                          variant="danger"
                          disabled={busyPath !== null}
                          onClick={() => onDelete(entry.path)}
                          title={`从历史记录中移除（不会删除磁盘目录）${entry.path}`}
                        >
                          <Icon name="trash" size={12} />
                          {isDeleteBusy ? "删除中…" : "删除"}
                        </GlassButton>
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Modal>
  );
}
