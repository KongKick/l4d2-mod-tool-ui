import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  apiGet,
  apiPost,
  cancelDataDirChange,
  changeDataDir,
  formatSize,
  getDataDirStatus,
  saveRecycleRetention,
  type AppConfig,
  type DataDirStatus,
} from "../api";
import { Icon } from "./Icon";
import { GlassButton } from "./GlassButton";
import { MaintenanceCard } from "./MaintenanceCard";
import { ConfirmDialog, Panel } from "./ui";
import { cx } from "../lib/cx";
import {
  useUiPrefs,
  BACKGROUND_BLUR_DEFAULT,
  BACKGROUND_BLUR_MAX,
  BACKGROUND_BLUR_MIN,
  BACKGROUND_DIM_DEFAULT,
  BACKGROUND_DIM_MAX,
  BACKGROUND_DIM_MIN,
  GLASS_LEVEL_DEFAULT,
  GLASS_LEVEL_MAX,
  GLASS_LEVEL_MIN,
} from "../lib/uiPrefs";
import { useTheme } from "../theme/ThemeProvider";

/** 背景文件支持的扩展名，与 Rust 端白名单保持一致 */
const BACKGROUND_IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif", "bmp"];
const BACKGROUND_HTML_EXTENSIONS = ["html", "htm"];

/** 从绝对路径取文件名，兼容 Windows 与 POSIX 分隔符 */
function fileNameOf(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

interface Props {
  config: AppConfig;
  onSaved: (config: AppConfig) => void;
  onNotify: (msg: string) => void;
}

/** 数据目录模式的中文标签 */
const MODE_LABEL: Record<DataDirStatus["mode"], string> = {
  default: "默认位置",
  portable: "便携模式",
  custom: "自定义目录",
  legacy: "旧版目录",
};

export function SettingsCard({ config, onSaved, onNotify }: Props) {
  const [prefs, setPrefs] = useUiPrefs();
  const { themes } = useTheme();
  const lightThemes = themes.filter((theme) => theme.mode === "light");
  const darkThemes = themes.filter((theme) => theme.mode === "dark");
  // 数据目录：进入设置页时读取一次，切换只能登记请求、重启后生效
  const [dataDir, setDataDir] = useState<DataDirStatus | null>(null);
  const [dataDirBusy, setDataDirBusy] = useState(false);
  const [resetConfirm, setResetConfirm] = useState(false);
  // 回收站保留天数：0 表示永不自动清理
  const [retentionDays, setRetentionDays] = useState<number>(
    config.recycleRetentionDays ?? 0,
  );
  const [retentionBusy, setRetentionBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    getDataDirStatus()
      .then((status) => {
        if (alive) setDataDir(status);
      })
      .catch(() => {
        // 后端未就绪时静默：卡片显示占位，不影响其他设置
      });
    return () => {
      alive = false;
    };
  }, []);

  async function refreshDataDir() {
    try {
      setDataDir(await getDataDirStatus());
    } catch {
      /* 刷新失败保留旧数据 */
    }
  }

  /** 选择新的数据目录：只登记请求，提示用户重启 */
  async function chooseDataDir() {
    if (!("__TAURI_INTERNALS__" in window)) {
      onNotify("当前在浏览器页面中，请用桌面应用切换数据目录");
      return;
    }
    if (dataDir?.portable) {
      onNotify("便携模式下数据目录跟随程序目录，不能修改");
      return;
    }
    const picked = await open({
      directory: true,
      multiple: false,
      title: "选择数据目录（SQLite、快照、回收站与日志都会迁移到这里）",
    });
    if (!picked || typeof picked !== "string") return;
    setDataDirBusy(true);
    try {
      await changeDataDir(picked);
      await refreshDataDir();
      onNotify("已登记新的数据目录，重启应用后自动迁移");
    } catch (e) {
      onNotify("切换失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setDataDirBusy(false);
    }
  }

  /** 恢复默认目录：同样需要重启后生效 */
  async function resetDataDir() {
    setDataDirBusy(true);
    try {
      await changeDataDir("");
      await refreshDataDir();
      setResetConfirm(false);
      onNotify("已登记恢复默认目录，重启应用后自动迁移");
    } catch (e) {
      onNotify("恢复默认失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setDataDirBusy(false);
    }
  }

  async function cancelDataDir() {
    setDataDirBusy(true);
    try {
      await cancelDataDirChange();
      await refreshDataDir();
      onNotify("已取消数据目录切换");
    } catch (e) {
      onNotify("取消失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setDataDirBusy(false);
    }
  }

  /** 保存回收站保留天数：0 表示永不自动清理 */
  async function saveRetention(days: number) {
    setRetentionBusy(true);
    try {
      await saveRecycleRetention(days);
      setRetentionDays(days);
      onNotify(days > 0 ? `回收站将保留 ${days} 天` : "已关闭回收站自动清理");
    } catch (e) {
      onNotify("保存失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setRetentionBusy(false);
    }
  }

  /** 选择背景文件：图片与 HTML 走同一个选择框，按扩展名决定背景类型 */
  async function chooseBackground() {
    if (!("__TAURI_INTERNALS__" in window)) {
      onNotify("当前在浏览器页面中，请用桌面应用设置背景");
      return;
    }
    try {
      const picked = await open({
        multiple: false,
        title: "选择背景文件（图片或 HTML）",
        filters: [
          { name: "背景文件", extensions: [...BACKGROUND_IMAGE_EXTENSIONS, ...BACKGROUND_HTML_EXTENSIONS] },
          { name: "图片", extensions: BACKGROUND_IMAGE_EXTENSIONS },
          { name: "网页", extensions: BACKGROUND_HTML_EXTENSIONS },
        ],
      });
      if (!picked || typeof picked !== "string") return;
      const ext = picked.split(".").pop()?.toLowerCase() ?? "";
      const kind = BACKGROUND_HTML_EXTENSIONS.includes(ext) ? "html" : "image";
      setPrefs({ backgroundKind: kind, backgroundPath: picked });
      onNotify(kind === "html" ? "已应用 HTML 背景" : "已应用图片背景");
    } catch (e) {
      onNotify("选择背景失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** 清除背景，回到主题渐变底色 */
  function clearBackground() {
    setPrefs({ backgroundKind: "none", backgroundPath: "" });
    onNotify("已恢复默认背景");
  }

  async function chooseDir() {    if (!("__TAURI_INTERNALS__" in window)) {
      onNotify("当前在浏览器页面中。请用 pnpm tauri dev 启动，并在弹出的原生窗口里操作");
      return;
    }
    onNotify("正在打开目录选择框…");
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: "选择 L4D2 的 addons 目录",
      });
      if (picked === null) {
        onNotify("已取消");
        return;
      }
      await apiPost("/api/v1/toolConfig/addonDir", { path: picked });
      onSaved({ addonDir: picked });
      onNotify("已保存");
    } catch (e) {
      onNotify("出错：" + String(e));
    }
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[680px] flex-col gap-3.5 py-4">
        <Panel padded className="gap-5 p-6">
          <div className="flex items-start gap-3">
            <span className="tile h-10 w-10 text-[var(--accent)]">
              <Icon name="folder" size={19} />
            </span>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-ink">游戏目录</h2>
              <p className="mt-1 text-[12px] leading-relaxed text-dim">
                选择 Left 4 Dead 2 的 addons 文件夹，通常位于
                <code className="mx-1 rounded-[5px] border border-line bg-[var(--inset)] px-1.5 py-0.5 font-mono text-[11px] text-ink">
                  .../left4dead2/addons
                </code>
                设置后即可扫描、启停与导入 Mod。
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-semibold tracking-[0.06em] text-dim uppercase">当前目录</span>
            <div className="flex items-center gap-2 rounded-[10px] border border-line bg-[var(--inset)] px-3 py-2.5">
              <Icon name="folder" size={14} className="shrink-0 text-faint" />
              <span
                className={
                  "min-w-0 flex-1 truncate font-mono text-[11.5px] " +
                  (config.addonDir ? "text-ink" : "text-faint")
                }
                title={config.addonDir ?? ""}
              >
                {config.addonDir ?? "尚未设置"}
              </span>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2">
            <GlassButton variant="primary" onClick={chooseDir}>
              <Icon name="folder" size={14} />
              选择目录
            </GlassButton>
          </div>

          <p className="note">
            目录仅保存在本地。扫描范围包含 addons 根目录、workshop 子目录与 disabled 子目录；
            创意工坊目录下的 Mod 只读，需要先转移到根目录才能启停。
          </p>
        </Panel>

        {/* 数据目录：SQLite、快照、回收站、日志统一存放，可切到其他盘 */}
        <Panel padded className="gap-4 p-6">
          <div className="flex items-start gap-3">
            <span className="tile h-10 w-10 text-[var(--violet)]">
              <Icon name="database" size={19} />
            </span>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-ink">数据目录</h2>
              <p className="mt-1 text-[12px] leading-relaxed text-dim">
                数据库、快照、回收站与日志都存放在这里。换到其他盘可避免占满系统盘；
                切换后需要重启应用，启动时会自动迁移现有数据。
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-semibold tracking-[0.06em] text-dim uppercase">
              当前目录
            </span>
            <div className="flex items-center gap-2 rounded-[10px] border border-line bg-[var(--inset)] px-3 py-2.5">
              <Icon name="folder" size={14} className="shrink-0 text-faint" />
              <span
                className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-ink"
                title={dataDir?.dataDir ?? ""}
              >
                {dataDir?.dataDir ?? "读取中…"}
              </span>
              {dataDir && (
                <span className="shrink-0 rounded-[5px] border border-line px-1.5 py-0.5 text-[10px] text-faint">
                  {MODE_LABEL[dataDir.mode]}
                </span>
              )}
            </div>
            {dataDir && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pl-0.5 text-[11px] text-faint">
                <span>数据库 {formatSize(dataDir.databaseBytes)}</span>
                <span>快照 {formatSize(dataDir.snapshotBytes)}</span>
                <span>回收站 {formatSize(dataDir.recycleBytes)}</span>
              </div>
            )}
          </div>

          {dataDir?.warning && (
            <p className="rounded-[10px] border border-[color-mix(in_srgb,var(--danger)_28%,transparent)] bg-[color-mix(in_srgb,var(--danger)_9%,transparent)] px-3 py-2 text-[11px] leading-relaxed text-[var(--danger)]">
              {dataDir.warning}
            </p>
          )}

          {dataDir?.pendingDir && (
            <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-[color-mix(in_srgb,var(--warn)_32%,transparent)] bg-[color-mix(in_srgb,var(--warn)_10%,transparent)] px-3 py-2">
              <Icon name="clock" size={13} className="shrink-0 text-[var(--warn)]" />
              <span className="min-w-0 flex-1 text-[11px] leading-relaxed text-dim">
                下次启动将迁移到
                <code className="mx-1 break-all font-mono text-[11px] text-ink">
                  {dataDir.pendingDir}
                </code>
              </span>
              <GlassButton
                size="sm"
                variant="ghost"
                onClick={cancelDataDir}
                disabled={dataDirBusy}
              >
                取消切换
              </GlassButton>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <GlassButton
              variant="glass"
              onClick={() => setResetConfirm(true)}
              disabled={dataDirBusy || !dataDir || dataDir.portable || dataDir.mode === "default"}
              title="恢复为系统默认目录"
            >
              恢复默认
            </GlassButton>
            <GlassButton
              variant="primary"
              onClick={chooseDataDir}
              disabled={dataDirBusy || !dataDir || dataDir.portable}
            >
              <Icon name="folder" size={14} />
              选择目录
            </GlassButton>
          </div>

          <p className="note">
            {dataDir?.portable
              ? `便携模式：程序目录下检测到 data 文件夹，数据固定跟随程序位置，不可在此修改。`
              : `切换只登记请求，重启后由启动引导迁移；迁移只复制数据库、快照、回收站与备份，日志重新生成。默认目录：${dataDir?.defaultDir ?? "—"}`}
          </p>

          {/* 清理冗余数据：放在目录操作按钮与说明之后，作为独立的维护区块，避免混在「切换目录」流程里 */}
          <div className="border-t border-line pt-4">
            <MaintenanceCard onNotify={onNotify} onCleaned={() => void refreshDataDir()} />
          </div>
        </Panel>

        {/* 回收站：保留天数默认关闭，避免误删；清理在打开回收站时执行 */}
        <Panel padded className="gap-4 p-6">
          <div className="flex items-start gap-3">
            <span className="tile h-10 w-10 text-[var(--warn)]">
              <Icon name="trash" size={19} />
            </span>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-ink">回收站</h2>
              <p className="mt-1 text-[12px] leading-relaxed text-dim">
                删除的 Mod 与快照会先移入回收站，可随时恢复；只有彻底删除才会释放磁盘。
                自动清理默认关闭，开启后只在打开回收站时检查过期条目。
              </p>
            </div>
          </div>

          <ChoiceRow
            title="自动清理"
            desc="按条目移入回收站的时间计算保留期，过期条目会被永久删除。"
            value={retentionDays > 0 ? "on" : "off"}
            options={[
              { value: "off", label: "关闭", hint: "永不自动清理" },
              { value: "on", label: "开启", hint: "保留指定天数" },
            ]}
            onChange={(next) => {
              if (retentionBusy) return;
              void saveRetention(next === "on" ? (retentionDays > 0 ? retentionDays : 30) : 0);
            }}
          />

          {retentionDays > 0 && (
            <div className="flex items-center gap-3 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3">
              <span className="min-w-0 flex-1">
                <span className="block text-[12.5px] font-semibold text-ink">保留天数</span>
                <span className="mt-0.5 block text-[11px] leading-relaxed text-faint">
                  默认 30 天；设为 0 或关闭开关即不自动清理。
                </span>
              </span>
              <input
                type="number"
                min={1}
                max={3650}
                className="field w-[96px] shrink-0 text-right"
                value={retentionDays}
                disabled={retentionBusy}
                onChange={(event) => setRetentionDays(Number(event.currentTarget.value) || 0)}
                onBlur={() => {
                  const next = Math.max(1, Math.min(3650, retentionDays));
                  if (next !== retentionDays || next > 0) void saveRetention(next);
                }}
                aria-label="回收站保留天数"
              />
            </div>
          )}
        </Panel>

        {/* 下载管理：删除行为等下载模块的偏好，独立于界面设置 */}
        <Panel padded className="gap-4 p-6">
          <div className="flex items-start gap-3">
            <span className="tile h-10 w-10 text-[var(--accent)]">
              <Icon name="downloads" size={19} />
            </span>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-ink">下载管理</h2>
              <p className="mt-1 text-[12px] leading-relaxed text-dim">
                下载任务的删除行为，偏好保存在本地，切换页面与重启后仍生效。
              </p>
            </div>
          </div>

          <ToggleRow
            title="删除文件时同时删除记录"
            desc="在下载管理中删除文件时，「同时删除这条下载记录」的勾选默认状态。关闭时默认只删文件、保留记录并标记为「文件已删除」。"
            checked={prefs.deleteDownloadRecord}
            onChange={(next) => {
              setPrefs({ deleteDownloadRecord: next });
              onNotify(next ? "删除文件时将默认同时删除记录" : "删除文件时将默认保留记录");
            }}
          />
        </Panel>

        {/* 界面设置：只影响前端显示，不写后端配置 */}
        <Panel padded className="gap-4 p-6">
          <div className="flex items-start gap-3">
            <span className="tile h-10 w-10 text-[var(--info)]">
              <Icon name="palette" size={19} />
            </span>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-ink">界面</h2>
              <p className="mt-1 text-[12px] leading-relaxed text-dim">
                调整列表的显示方式，偏好保存在本地，切换页面与重启后仍生效。
              </p>
            </div>
          </div>

          <ToggleRow
            title="显示勾选框"
            desc="在 Mod 库与回收站列表左侧显示勾选框列，用于批量操作。关闭后列表更紧凑，仍可用鼠标拖拽框选、Shift 连选多个数据行。"
            checked={prefs.showSelection}
            onChange={(next) => {
              setPrefs({ showSelection: next });
              onNotify(next ? "已显示勾选框" : "已隐藏勾选框，仍可框选批量操作");
            }}
          />

          <ToggleRow
            title="跟随系统深浅色"
            desc="开启后根据系统的浅色 / 深色模式，在白天使用浅色主题、夜晚使用深色主题。"
            checked={prefs.followSystem}
            onChange={(next) => {
              setPrefs({ followSystem: next });
              onNotify(next ? "已跟随系统深浅色" : "已停止跟随系统");
            }}
          />

          {prefs.followSystem && (
            <div className="rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3">
              <p className="text-[12.5px] font-medium text-ink">跟随使用的主题</p>
              <p className="mt-0.5 text-[11.5px] leading-relaxed text-faint">
                分别指定系统浅色、深色模式下套用的主题。
              </p>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <label className="flex min-w-0 flex-col gap-1.5">
                  <span className="text-[10.5px] font-semibold tracking-[0.08em] text-faint uppercase">
                    浅色模式
                  </span>
                  <select
                    className="field"
                    value={
                      lightThemes.some((theme) => theme.id === prefs.lightTheme)
                        ? prefs.lightTheme
                        : (lightThemes[0]?.id ?? "")
                    }
                    onChange={(event) => setPrefs({ lightTheme: event.currentTarget.value })}
                  >
                    {lightThemes.map((theme) => (
                      <option key={theme.id} value={theme.id}>
                        {theme.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex min-w-0 flex-col gap-1.5">
                  <span className="text-[10.5px] font-semibold tracking-[0.08em] text-faint uppercase">
                    深色模式
                  </span>
                  <select
                    className="field"
                    value={
                      darkThemes.some((theme) => theme.id === prefs.darkTheme)
                        ? prefs.darkTheme
                        : (darkThemes[0]?.id ?? "")
                    }
                    onChange={(event) => setPrefs({ darkTheme: event.currentTarget.value })}
                  >
                    {darkThemes.map((theme) => (
                      <option key={theme.id} value={theme.id}>
                        {theme.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>
          )}

          <ChoiceRow
            title="导航栏位置"
            desc="左侧竖排适合宽屏，顶部横排能为列表腾出更多横向空间。"
            value={prefs.navPosition}
            options={[
              { value: "left", label: "左侧竖排", hint: "侧边栏" },
              { value: "top", label: "顶部横排", hint: "顶栏" },
            ]}
            onChange={(next) => {
              setPrefs({ navPosition: next });
              onNotify(next === "top" ? "导航已移到顶部" : "导航已移到左侧");
            }}
          />

          <SliderRow
            title="毛玻璃浓度"
            desc="统一调整卡片、浮层与下拉的玻璃底色浓度。越低越通透，越高越接近实色。"
            value={prefs.glassLevel}
            min={GLASS_LEVEL_MIN}
            max={GLASS_LEVEL_MAX}
            step={5}
            suffix="%"
            defaultValue={GLASS_LEVEL_DEFAULT}
            onChange={(next) => setPrefs({ glassLevel: next })}
          />

          {/* 软件背景：图片按 cover 铺满，HTML 放在沙箱 iframe 里渲染 */}
          <div className="flex flex-col gap-3 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3">
            <div className="flex items-start gap-4">
              <div className="min-w-0 flex-1">
                <p className="text-[12.5px] font-semibold text-ink">软件背景</p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-faint">
                  用本地图片或 HTML 文件铺满整个窗口。HTML 建议把样式与脚本内联，外部相对路径的资源不会加载；脚本在沙箱中运行，无法访问应用数据。
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {prefs.backgroundKind !== "none" && (
                  <GlassButton size="sm" variant="ghost" onClick={clearBackground}>
                    清除
                  </GlassButton>
                )}
                <GlassButton size="sm" variant="glass" onClick={chooseBackground}>
                  <Icon name="image" size={13} />
                  选择文件
                </GlassButton>
              </div>
            </div>

            {prefs.backgroundKind === "none" || !prefs.backgroundPath ? (
              <div className="flex items-center gap-2 rounded-[10px] border border-dashed border-line-strong bg-[var(--inset)] px-3 py-2.5">
                <Icon name="image" size={14} className="shrink-0 text-faint" />
                <span className="text-[11.5px] text-faint">
                  当前使用主题渐变背景，支持 png / jpg / webp / gif / bmp / html
                </span>
              </div>
            ) : (
              <div className="flex items-center gap-2 rounded-[10px] border border-line bg-[var(--inset)] px-3 py-2.5">
                <Icon name="image" size={14} className="shrink-0 text-[var(--accent)]" />
                <span className="shrink-0 rounded-[5px] border border-line px-1.5 py-0.5 text-[10px] text-dim">
                  {prefs.backgroundKind === "html" ? "HTML" : "图片"}
                </span>
                <span
                  className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-ink"
                  title={prefs.backgroundPath}
                >
                  {fileNameOf(prefs.backgroundPath)}
                </span>
              </div>
            )}

            {prefs.backgroundKind !== "none" && prefs.backgroundPath && (
              <>
                <SliderRow
                  bare
                  title="背景虚化"
                  desc="对背景图片或网页做模糊处理，数值越大越柔和，也更容易看清前景文字。"
                  value={prefs.backgroundBlur}
                  min={BACKGROUND_BLUR_MIN}
                  max={BACKGROUND_BLUR_MAX}
                  step={2}
                  suffix="px"
                  defaultValue={BACKGROUND_BLUR_DEFAULT}
                  onChange={(next) => setPrefs({ backgroundBlur: next })}
                />
                <SliderRow
                  bare
                  title="背景遮罩"
                  desc="在背景上叠加一层主题色。浓度越高背景越淡、文字越清晰；0% 时完全露出背景。"
                  value={prefs.backgroundDim}
                  min={BACKGROUND_DIM_MIN}
                  max={BACKGROUND_DIM_MAX}
                  step={5}
                  suffix="%"
                  defaultValue={BACKGROUND_DIM_DEFAULT}
                  onChange={(next) => setPrefs({ backgroundDim: next })}
                />
              </>
            )}
          </div>
        </Panel>
      </div>

      {resetConfirm && dataDir && (
        <ConfirmDialog
          title="恢复默认数据目录"
          message={
            <>
              重启后会把当前数据迁移回默认目录
              <code className="mx-1 break-all font-mono text-[11px] text-ink">
                {dataDir.defaultDir}
              </code>
              ，并切换为该目录。
            </>
          }
          details={[
            "迁移会复制数据库、快照、回收站与备份",
            "旧目录中的数据不会被删除，确认无误后可手动清理",
            "需要重启应用后才会生效",
          ]}
          confirmText="登记切换"
          tone="primary"
          icon="database"
          busy={dataDirBusy}
          onCancel={() => setResetConfirm(false)}
          onConfirm={() => void resetDataDir()}
        />
      )}
    </div>
  );
}

/** 设置项开关：整行可点，右侧是玻璃质感开关 */
function ToggleRow({
  title,
  desc,
  checked,
  onChange,
}: {
  title: string;
  desc: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      className="flex items-start gap-4 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3 text-left transition-colors hover:bg-[var(--card-bg)]"
      onClick={() => onChange(!checked)}
      role="switch"
      aria-checked={checked}
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[12.5px] font-semibold text-ink">{title}</span>
        <span className="mt-0.5 block text-[11px] leading-relaxed text-faint">{desc}</span>
      </span>
      <span
        className={cx(
          "relative mt-0.5 h-[22px] w-[38px] shrink-0 rounded-full border transition-colors",
          checked
            ? "border-[color-mix(in_srgb,var(--accent)_60%,transparent)] bg-[var(--accent)]"
            : "border-line-strong bg-[var(--inset)]",
        )}
      >
        <span
          className={cx(
            "absolute top-1/2 h-[16px] w-[16px] -translate-y-1/2 rounded-full transition-all",
            checked
              ? "left-[19px] bg-[var(--accent-contrast)] shadow-[0_1px_3px_rgba(0,0,0,0.28)]"
              : "left-[2px] bg-[var(--text-faint)]",
          )}
        />
      </span>
    </button>
  );
}

/** 设置项单选：两个及以上互斥选项时用分段控件表达 */
function ChoiceRow<T extends string>({
  title,
  desc,
  value,
  options,
  onChange,
}: {
  title: string;
  desc: string;
  value: T;
  options: { value: T; label: string; hint?: string }[];
  onChange: (next: T) => void;
}) {
  return (
    <div className="flex items-start gap-4 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-[12.5px] font-semibold text-ink">{title}</p>
        <p className="mt-0.5 text-[11px] leading-relaxed text-faint">{desc}</p>
      </div>
      <div
        className="flex shrink-0 items-center gap-0.5 rounded-[10px] border border-line bg-[var(--inset)] p-0.5"
        role="radiogroup"
        aria-label={title}
      >
        {options.map((option) => {
          const active = option.value === value;
          return (
            <button
              key={option.value}
              role="radio"
              aria-checked={active}
              className={cx(
                "rounded-[8px] px-3 py-1.5 text-[11.5px] font-medium transition-colors",
                active
                  ? "bg-[var(--card-bg)] text-ink shadow-[var(--shadow-sm)]"
                  : "text-dim hover:text-ink",
              )}
              onClick={() => onChange(option.value)}
              title={option.hint}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 滑块设置项：范围参数（如毛玻璃浓度）用滑块表达，右侧实时显示数值。
 *
 * <p>拖动过程只更新状态不弹提示，避免 Toast 刷屏；松手后由调用方落盘。
 */
function SliderRow({
  title,
  desc,
  value,
  min,
  max,
  step,
  suffix = "",
  defaultValue,
  bare = false,
  onChange,
}: {
  title: string;
  desc: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  defaultValue: number;
  /** 嵌在其它设置卡片里时不再画自己的边框与底色 */
  bare?: boolean;
  onChange: (next: number) => void;
}) {
  const percent = ((value - min) / (max - min)) * 100;
  return (
    <div
      className={cx(
        "flex flex-col gap-2",
        bare
          ? "pt-1"
          : "rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3",
      )}
    >
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <p className="text-[12.5px] font-semibold text-ink">{title}</p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-faint">{desc}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="font-mono text-[13px] font-semibold text-[var(--accent)]">
            {value}
            {suffix}
          </span>
          <button
            type="button"
            className="rounded-[6px] border border-line px-1.5 py-0.5 text-[10.5px] text-faint transition-colors hover:border-[color-mix(in_srgb,var(--accent)_45%,transparent)] hover:text-[var(--accent)]"
            onClick={() => onChange(defaultValue)}
            title={`恢复默认（${defaultValue}${suffix}）`}
          >
            默认
          </button>
        </div>
      </div>

      {/* 进度条用主题渐变填充，滑块本体保持原生以保留键盘与无障碍能力 */}
      <div className="relative">
        <div className="pointer-events-none absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 overflow-hidden rounded-full bg-[var(--inset)]">
          <div
            className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-75"
            style={{ width: `${Math.max(2, percent)}%` }}
          />
        </div>
        <input
          type="range"
          className="range-glass relative w-full"
          min={min}
          max={max}
          step={step}
          value={value}
          aria-label={title}
          onChange={(event) => onChange(Number(event.currentTarget.value))}
        />
      </div>
    </div>
  );
}

// 保留命名导出以便测试或复用；页面初始化加载配置由 App 负责
export async function loadConfig(): Promise<AppConfig> {
  return apiGet<AppConfig>("/api/v1/toolConfig");
}