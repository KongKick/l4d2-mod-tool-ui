import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { saveGameExe, type AppConfig } from "../api";
import { Icon, type IconName } from "./Icon";
import { GlassButton } from "./GlassButton";
import { BatchScriptEditorDialog } from "./BatchScriptEditorDialog";
import { Panel, PanelHeader, PageShell } from "./ui";
import { openFolder } from "../lib/openFolder";
import { launchGame } from "../lib/launchGame";
import { cx } from "../lib/cx";

interface Props {
  config: AppConfig | null;
  onNotify: (msg: string) => void;
  /** 打开设置页但保持当前启动页，关闭设置后回到这里 */
  onOpenSettings: () => void;
  /** 自定义启动程序保存成功后同步 App 级配置 */
  onConfigChanged: (config: AppConfig) => void;
}

type ExeState = "ready" | "missing" | "unknown" | "unset";

const STATE_META: Record<
  ExeState,
  { label: string; heroClass: string; dotClass: string; badgeClass: string }
> = {
  ready: {
    label: "已就绪",
    heroClass: "border-emerald-300/25 bg-emerald-300/10 text-emerald-100",
    dotClass: "bg-emerald-300 shadow-[0_0_10px_rgba(110,231,183,0.75)]",
    badgeClass: "badge badge-ok",
  },
  unknown: {
    label: "待校验",
    heroClass: "border-amber-300/25 bg-amber-300/10 text-amber-100",
    dotClass: "bg-amber-300 shadow-[0_0_10px_rgba(252,211,77,0.65)]",
    badgeClass: "badge badge-warn",
  },
  missing: {
    label: "未找到程序",
    heroClass: "border-red-300/25 bg-red-300/10 text-red-100",
    dotClass: "bg-red-300 shadow-[0_0_10px_rgba(252,165,165,0.65)]",
    badgeClass: "badge badge-off",
  },
  unset: {
    label: "未配置目录",
    heroClass: "border-white/15 bg-white/5 text-white/65",
    dotClass: "bg-white/35",
    badgeClass: "badge badge-off",
  },
};

function joinExePath(gameDir?: string | null): string | null {
  const root = gameDir?.trim().replace(/[\\/]+$/, "");
  return root ? `${root}\\left4dead2.exe` : null;
}

function fileNameOf(path?: string | null): string | null {
  const name = path?.trim().split(/[\\/]/).pop();
  return name || null;
}

function isTauri(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function resolveExeState(config: AppConfig | null): ExeState {
  if (!config?.gameDir?.trim()) return "unset";
  if (config.gameExeExists === true) return "ready";
  if (config.gameExeExists === false) return "missing";
  return "unknown";
}

function PathText({ path }: { path: string | null }) {
  if (!path) return <>尚未选择游戏根目录</>;
  return (
    <>
      {path.split(/([\\/])/).map((part, index) =>
        part === "\\" || part === "/" ? (
          <span key={index}>
            {part}
            <wbr />
          </span>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </>
  );
}

function PathRow({
  icon,
  label,
  path,
  badge,
}: {
  icon: IconName;
  label: string;
  path: string | null;
  badge?: string;
}) {
  return (
    <div className="flex items-start gap-3 px-3.5 py-3">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] border border-line bg-[var(--card-bg-soft)] text-faint">
        <Icon name={icon} size={15} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-[11.5px] font-semibold text-ink">{label}</span>
          {badge && <span className={badge}>{badge}</span>}
        </div>
        <p
          className="mt-1 break-words font-mono text-[10.5px] leading-[1.65] text-faint"
          title={path ?? undefined}
        >
          <PathText path={path} />
        </p>
      </div>
    </div>
  );
}

function CheckRow({
  tone,
  label,
  value,
}: {
  tone: "ok" | "warn" | "off";
  label: string;
  value: string;
}) {
  const icon: IconName = tone === "ok" ? "check" : tone === "warn" ? "clock" : "minus";
  return (
    <div className="flex items-center gap-2.5 rounded-[9px] px-2.5 py-2">
      <span
        className={cx(
          "grid h-5 w-5 shrink-0 place-items-center rounded-full border",
          tone === "ok" && "border-[color-mix(in_srgb,var(--ok)_30%,transparent)] bg-[color-mix(in_srgb,var(--ok)_12%,transparent)] text-[var(--ok)]",
          tone === "warn" && "border-[color-mix(in_srgb,var(--warn)_32%,transparent)] bg-[color-mix(in_srgb,var(--warn)_12%,transparent)] text-[var(--warn)]",
          tone === "off" && "border-line bg-[var(--card-bg-soft)] text-faint",
        )}
      >
        <Icon name={icon} size={11} />
      </span>
      <span className="min-w-0 flex-1 truncate text-[11.5px] text-dim">{label}</span>
      <span
        className={cx(
          "shrink-0 text-[10.5px] font-semibold",
          tone === "ok" ? "text-[var(--ok)]" : tone === "warn" ? "text-[var(--warn)]" : "text-faint",
        )}
      >
        {value}
      </span>
    </div>
  );
}

/**
 * 启动游戏页。
 *
 * <p>页面展示当前游戏根目录、当前启动程序（自动识别或用户自定义）、启动状态，
 * 并调用 Tauri 命令启动。启动前的真实文件与目录归属校验放在 Rust 侧，
 * 前端状态只用于提示，不会把“路径字符串”误当成“文件一定存在”。
 */
export function LaunchPanel({ config, onNotify, onOpenSettings, onConfigChanged }: Props) {
  const [launching, setLaunching] = useState(false);
  const [exeBusy, setExeBusy] = useState<"pick" | "reset" | null>(null);
  const [lastLaunch, setLastLaunch] = useState<number | null>(null);
  const [editorPath, setEditorPath] = useState<string | null>(null);

  const gameDir = config?.gameDir?.trim() || null;
  const addonDir = config?.addonDir?.trim() || null;
  const exePath = config?.gameExe?.trim() || joinExePath(gameDir);
  const exeName = fileNameOf(exePath) ?? "left4dead2.exe";
  const customExe = Boolean(config?.gameExeCustom);
  const exeLower = exeName.toLowerCase();
  const customScript = customExe && (exeLower.endsWith(".bat") || exeLower.endsWith(".cmd"));
  const exeState = resolveExeState(config);
  const meta = STATE_META[exeState];
  const modDirCount = config?.modDirs?.length ?? 0;
  const canLaunch = exeState === "ready" || exeState === "unknown";

  const launchLabel = launching
    ? "正在启动…"
    : exeState === "unset"
      ? "选择游戏目录"
      : exeState === "missing"
        ? "选择启动程序"
        : "启动游戏";

  const hint =
    exeState === "ready"
      ? customExe
        ? customScript
          ? "正在使用自定义批处理；工作目录为游戏根目录，脚本由系统 cmd 执行。可在右上角「编辑脚本」里直接修改。"
          : "正在使用自定义启动程序；如需恢复默认 left4dead2.exe，点「恢复自动」。"
        : "已自动定位 left4dead2.exe；也可以点「选择程序」换成目录内的其他 .exe 或 .bat。"
      : exeState === "missing"
        ? customExe
          ? "自定义启动程序不存在，请重新选择，或恢复自动识别 left4dead2.exe。"
          : "当前游戏根目录下没有 left4dead2.exe，可选择目录内其他 .exe / .bat，或重新选择游戏根目录。"
        : exeState === "unknown"
          ? "路径由当前配置推导；点击启动时由桌面端再次校验文件是否存在。"
          : "还没有选择游戏根目录。选择后会自动定位根目录下的 left4dead2.exe。";

  async function handleLaunch() {
    if (launching) return;
    if (!canLaunch) {
      if (exeState === "unset") {
        onOpenSettings();
      } else {
        void handlePickExe();
      }
      return;
    }
    if (!exePath || !gameDir) {
      onNotify("没有可启动的游戏程序路径");
      return;
    }
    setLaunching(true);
    try {
      const result = await launchGame(exePath, gameDir);
      setLastLaunch(Date.now());
      onNotify(result);
    } catch (error) {
      onNotify(errorText(error));
    } finally {
      setLaunching(false);
    }
  }

  /** 通过 Tauri 文件对话框选择当前游戏目录内的任意 .exe / .bat / .cmd，并写回后端配置 */
  async function handlePickExe() {
    if (exeBusy !== null) return;
    if (!gameDir) {
      onOpenSettings();
      return;
    }
    if (!isTauri()) {
      onNotify("当前在浏览器页面中，请用桌面应用选择启动程序");
      return;
    }
    setExeBusy("pick");
    try {
      const selected = await open({
        multiple: false,
        directory: false,
        defaultPath: gameDir,
        title: "选择游戏启动程序",
        filters: [{ name: "启动程序（EXE / BAT / CMD）", extensions: ["exe", "bat", "cmd"] }],
      });
      const path = Array.isArray(selected) ? selected[0] : selected;
      if (!path) return;
      const next = await saveGameExe(path);
      onConfigChanged(next);
      onNotify(`启动程序已切换为 ${fileNameOf(path) ?? "所选程序"}`);
      if (path.toLowerCase().endsWith(".bat") || path.toLowerCase().endsWith(".cmd")) {
        setEditorPath(path);
      }
    } catch (error) {
      onNotify(errorText(error));
    } finally {
      setExeBusy(null);
    }
  }

  /** 清除自定义启动程序，恢复自动识别 left4dead2.exe */
  async function handleResetExe() {
    if (exeBusy !== null) return;
    setExeBusy("reset");
    try {
      const next = await saveGameExe("");
      onConfigChanged(next);
      onNotify("已恢复自动识别 left4dead2.exe");
    } catch (error) {
      onNotify(errorText(error));
    } finally {
      setExeBusy(null);
    }
  }

  async function handleOpenFolder() {
    if (!gameDir) {
      onNotify("尚未选择游戏根目录");
      return;
    }
    try {
      await openFolder(gameDir);
    } catch (error) {
      onNotify(errorText(error));
    }
  }

  return (
    <PageShell className="overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[1080px] flex-col gap-3.5 pb-2">
        <Panel className="launch-hero relative overflow-hidden p-0 text-white">
          <div className="relative z-10 flex flex-col gap-6 p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-[9.5px] font-semibold tracking-[0.22em] text-white/45 uppercase">
                <span className={cx("h-1.5 w-1.5 rounded-full", meta.dotClass)} />
                Left 4 Dead 2
                <span className="text-white/20">/</span>
                Local Launch
              </div>
              <span
                className={cx(
                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10.5px] font-semibold",
                  meta.heroClass,
                )}
              >
                <span className={cx("h-1 w-1 rounded-full", meta.dotClass)} />
                {meta.label}
              </span>
            </div>

            <div className="grid items-center gap-6 md:grid-cols-[minmax(0,1fr)_auto]">
              <div className="min-w-0">
                <h2 className="font-display text-[28px] leading-[1.12] font-semibold tracking-[-0.01em] text-white sm:text-[31px]">
                  准备好，回到战场
                </h2>
                <p className="mt-2.5 max-w-[580px] text-[12px] leading-[1.85] text-pretty text-white/55">
                  直接运行当前选定的游戏启动程序，并以游戏目录作为工作目录，确保资源与 Mod
                  正常加载。默认自动识别 left4dead2.exe，也可以选择目录里的其他 .exe 或 .bat。
                </p>
                <div className="mt-5 flex flex-wrap items-center gap-2.5">
                  <GlassButton
                    variant="primary"
                    onClick={handleLaunch}
                    disabled={launching}
                    aria-busy={launching}
                    style={{ height: 42, paddingInline: 20, fontSize: 13 }}
                  >
                    <Icon
                      name={launching ? "refresh" : canLaunch ? "power" : "settings"}
                      size={16}
                      className={launching ? "animate-spin" : undefined}
                    />
                    {launchLabel}
                  </GlassButton>
                  <GlassButton
                    variant="glass"
                    onClick={handleOpenFolder}
                    style={{ height: 42, paddingInline: 16 }}
                  >
                    <Icon name="folder" size={15} />
                    打开游戏目录
                  </GlassButton>
                  {lastLaunch && (
                    <span className="ml-1 inline-flex items-center gap-1.5 text-[10.5px] text-white/35">
                      <Icon name="clock" size={12} />
                      最近启动 {new Date(lastLaunch).toLocaleTimeString("zh-CN", { hour12: false })}
                    </span>
                  )}
                </div>
              </div>

              <div className="launch-emblem relative hidden h-[150px] w-[150px] shrink-0 place-items-center md:grid">
                <span className="absolute inset-0 rounded-full border border-white/10" />
                <span className="launch-emblem-orbit absolute inset-[9px] rounded-full border border-dashed border-white/15" />
                <span className="absolute inset-[23px] rounded-full border border-white/10 bg-[radial-gradient(circle_at_35%_28%,rgba(255,255,255,0.13),rgba(120,32,32,0.3)_44%,rgba(10,12,15,0.82)_78%)] shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_18px_34px_-18px_rgba(0,0,0,0.9)]" />
                <div className="relative text-center">
                  <span className="block font-display text-[8.5px] tracking-[0.4em] text-white/40">
                    LEFT 4
                  </span>
                  <span className="block font-display text-[31px] leading-none font-bold tracking-[0.05em] text-white/90">
                    DEAD
                  </span>
                  <span className="mt-1 inline-grid h-5 min-w-5 place-items-center rounded-full border border-[#d05a4e]/45 bg-[#a52e27]/40 px-1.5 text-[10px] font-bold text-[#ffd9d3]">
                    2
                  </span>
                </div>
                <span className="absolute bottom-[18px] text-[7px] tracking-[0.3em] text-white/30">
                  LOCAL LAUNCH
                </span>
              </div>
            </div>
          </div>
        </Panel>

        <div className="grid gap-3.5 lg:grid-cols-[minmax(0,1.45fr)_minmax(290px,0.75fr)]">
          <Panel>
            <PanelHeader
              title="游戏程序"
              meta={customExe ? (customScript ? "自定义批处理" : "自定义启动程序") : "自动识别 left4dead2.exe"}
              actions={
                <div className="flex items-center gap-1.5">
                  {customScript && (
                    <GlassButton
                      size="xs"
                      variant="ghost"
                      onClick={() => exePath && setEditorPath(exePath)}
                      disabled={!exePath || !gameDir || exeBusy !== null || exeState === "missing"}
                      title="打开批处理脚本编辑器"
                    >
                      <Icon name="code" size={12} />
                      编辑脚本
                    </GlassButton>
                  )}
                  {customExe && (
                    <GlassButton
                      size="xs"
                      variant="ghost"
                      onClick={handleResetExe}
                      disabled={exeBusy !== null}
                      title="恢复自动识别 left4dead2.exe"
                    >
                      <Icon
                        name="refresh"
                        size={12}
                        className={exeBusy === "reset" ? "animate-spin" : undefined}
                      />
                      恢复自动
                    </GlassButton>
                  )}
                  <GlassButton
                    size="xs"
                    variant="glass"
                    onClick={() => void handlePickExe()}
                    disabled={!gameDir || exeBusy !== null}
                    title="选择 .exe / .bat / .cmd 启动程序"
                  >
                    <Icon
                      name="import"
                      size={12}
                      className={exeBusy === "pick" ? "animate-pulse" : undefined}
                    />
                    {exeBusy === "pick" ? "选择中…" : "选择程序"}
                  </GlassButton>
                </div>
              }
            />
            <div className="divide-y divide-line">
              <PathRow
                icon="folder"
                label="游戏根目录"
                path={gameDir}
                badge={gameDir ? "已配置" : "未配置"}
              />
              <PathRow
                icon="box"
                label={exeName}
                path={exePath}
                badge={
                  exeState === "ready"
                    ? "已找到"
                    : exeState === "missing"
                      ? "未找到"
                      : exeState === "unknown"
                        ? "待校验"
                        : "未生成"
                }
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2.5">
              <div className="flex min-w-0 flex-1 items-start gap-2 text-[11px] leading-relaxed text-faint">
                <Icon name="info" size={13} className="mt-0.5 shrink-0" />
                <span>{hint}</span>
              </div>
              <GlassButton size="xs" variant="ghost" onClick={onOpenSettings}>
                <Icon name="settings" size={12} />
                更换目录
              </GlassButton>
            </div>
          </Panel>

          <Panel>
            <PanelHeader title="启动检查" meta="4 项" />
            <div className="flex flex-col gap-0.5 p-2.5">
              <CheckRow
                tone={gameDir ? "ok" : "off"}
                label="游戏根目录"
                value={gameDir ? "已配置" : "未配置"}
              />
              <CheckRow
                tone={
                  exeState === "ready" ? "ok" : exeState === "unknown" ? "warn" : "off"
                }
                label="游戏主程序"
                value={
                  exeState === "ready"
                    ? "已找到"
                    : exeState === "missing"
                      ? "未找到"
                      : exeState === "unknown"
                        ? "待校验"
                        : "未生成"
                }
              />
              <CheckRow
                tone={gameDir ? "ok" : "off"}
                label="启动程序来源"
                value={customExe ? "自定义" : "自动识别"}
              />
              <CheckRow
                tone={addonDir ? "ok" : "off"}
                label="Mod 目录"
                value={addonDir ? `${modDirCount} 个已派生` : "未派生"}
              />
            </div>
            <div className="mt-auto flex items-center gap-2 border-t border-line px-4 py-3 text-[10.5px] text-faint">
              <Icon name="shield" size={12} />
              启动前会校验启动程序是否位于当前游戏根目录，避免误运行其他文件。
            </div>
          </Panel>
        </div>

        <p className="px-1 text-[10.5px] leading-relaxed text-faint">
          启动页只负责选择与运行游戏程序，不会修改 Mod 或游戏文件；启动程序选择会保存到本地配置。若游戏没有反应，请检查目录是否完整以及系统权限。
        </p>
      </div>

      {editorPath && gameDir ? (
        <BatchScriptEditorDialog
          path={editorPath}
          gameDir={gameDir}
          onClose={() => setEditorPath(null)}
          onNotify={onNotify}
        />
      ) : null}
    </PageShell>
  );
}
