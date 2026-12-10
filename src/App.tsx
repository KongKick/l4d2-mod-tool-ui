import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWebview, type DragDropEvent } from "@tauri-apps/api/webview";
import type { Event } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { apiGet, importMods, type AppConfig } from "./api";
import { SettingsCard } from "./components/SettingsCard";
import { ModList } from "./components/ModList";
import { SnapshotPanel } from "./components/SnapshotPanel";
import { ServerPanel } from "./components/ServerPanel";
import { ConflictPanel } from "./components/ConflictPanel";
import { RecyclePanel } from "./components/RecyclePanel";
import { WorkshopPanel } from "./components/WorkshopPanel";
import { DownloadPanel } from "./components/DownloadPanel";
import { ToolboxPanel } from "./components/ToolboxPanel";
import { AboutPanel } from "./components/AboutPanel";
import { ThemePanel } from "./components/ThemePanel";
import { Toast, type ToastPayload } from "./components/Toast";
import { BackgroundLayer } from "./components/BackgroundLayer";
import { Sidebar, TopbarMeta, TopNav, type SidebarSection, type NewerUpdate } from "./components/Sidebar";
import { UpdateDialog } from "./components/UpdateDialog";
import { TitleBar, ResizeHandles } from "./components/TitleBar";
import { Icon, type IconName } from "./components/Icon";
import { useUiPrefs } from "./lib/uiPrefs";
import { useDownloadActivity } from "./lib/useDownloadActivity";
import { APP_VERSION } from "./lib/appMeta";
import { syncStartupCheck } from "./lib/updateCheck";

type View =
  | "mods"
  | "snapshots"
  | "servers"
  | "workshop"
  | "downloads"
  | "conflicts"
  | "recycle"
  | "tools"
  | "about";

const TABS: { id: View; label: string; caption: string; icon: IconName }[] = [
  { id: "mods", label: "Mod 库", caption: "浏览、筛选与启停", icon: "grid" },
  { id: "snapshots", label: "快照", caption: "保存与还原配置", icon: "layers" },
  { id: "servers", label: "服务器", caption: "收藏与最近连接", icon: "server" },
  { id: "workshop", label: "工坊", caption: "浏览与解析内容", icon: "download" },
  { id: "downloads", label: "下载管理", caption: "统一管理下载任务", icon: "downloads" },
  { id: "conflicts", label: "冲突", caption: "检测重复资源", icon: "alert" },
  { id: "recycle", label: "回收站", caption: "恢复或彻底删除", icon: "trash" },
  { id: "tools", label: "工具箱", caption: "VPK 与诊断工具", icon: "wrench" },
];

/** 「关于」不进导航栏，只从设置页进入，但标题区仍需要它的标题文案 */
const ABOUT_TAB: { id: View; label: string; caption: string; icon: IconName } = {
  id: "about",
  label: "关于",
  caption: "版本信息与项目说明",
  icon: "info",
};

/** 侧栏分组：内容管理 / 诊断工具，减少单组条目数 */
const SECTIONS: SidebarSection[] = [
  { title: "资源", items: TABS.slice(0, 5) },
  { title: "维护", items: TABS.slice(5) },
];
function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  // ref 保存最新 config：拖拽监听只注册一次（空依赖），回调里不能直接读 state（会闭包过期）
  const configRef = useRef<AppConfig | null>(null);
  configRef.current = config;
  // 后端是否仍在启动：true 时首屏先渲染骨架/缓存，且禁用需要后端的操作
  const [booting, setBooting] = useState(true);
  // 提示用对象而不是字符串：同样的文案连续触发时 id 变化，动画能重播
  const [toast, setToast] = useState<ToastPayload | null>(null);
  const toastIdRef = useRef(0);

  /** 统一提示入口：各面板的 onNotify 都指向这里 */
  const notify = useCallback((text: string) => {
    if (!text) {
      setToast(null);
      return;
    }
    toastIdRef.current += 1;
    setToast({ id: toastIdRef.current, text });
  }, []);
  const dismissToast = useCallback(() => setToast(null), []);
  const [showSettings, setShowSettings] = useState(false);
  const [showTheme, setShowTheme] = useState(false);
  const [view, setView] = useState<View>("mods");
  // 从 Mod 列表跳转工坊时携带的工坊 ID；工坊面板消费后清空
  const [workshopFocus, setWorkshopFocus] = useState<string | null>(null);
  // 发现的新版本：非空时展示更新弹窗（应用内下载 + 安装）
  const [pendingUpdate, setPendingUpdate] = useState<NewerUpdate | null>(null);
  const [dragging, setDragging] = useState(false);
  // 自增触发 ModList 重新拉取列表（导入/其他操作完成后用）
  const [refreshKey, setRefreshKey] = useState(0);
  // 导航栏位置由界面设置决定
  const [prefs] = useUiPrefs();
  const navTop = prefs.navPosition === "top";
  // 侧栏「下载管理」：数字角标 + 底部总体进度条，任意页面实时更新
  const downloadActivity = useDownloadActivity();
  const sections = useMemo<SidebarSection[]>(
    () =>
      SECTIONS.map((section) => ({
        ...section,
        items: section.items.map((item) =>
          item.id === "downloads" && downloadActivity.activeCount > 0
            ? {
                ...item,
                badge: downloadActivity.activeCount,
                progress: downloadActivity.progress,
              }
            : item,
        ),
      })),
    [downloadActivity],
  );

  // 毛玻璃浓度：写到 <html> 的 CSS 变量上，所有玻璃材质按比例缩放底色
  useEffect(() => {
    document.documentElement.style.setProperty("--glass-level", `${prefs.glassLevel}%`);
  }, [prefs.glassLevel]);

  // 打包版由 Tauri 拉起后端，启动需要几秒。这里用 300ms 轮询尽快接上，
  // 等待期间页面已经渲染完整框架和缓存数据，不再显示空白等待页。
  useEffect(() => {
    let cancelled = false;
    let attempts = 0;
    const MAX_ATTEMPTS = 150; // 300ms × 150 ≈ 45s

    async function connect() {
      try {
        const next = await apiGet<AppConfig>("/api/v1/toolConfig");
        if (!cancelled) {
          setConfig(next);
          setBooting(false);
        }
      } catch {
        if (cancelled) return;
        attempts += 1;
        if (attempts < MAX_ATTEMPTS) {
          window.setTimeout(connect, 300);
        } else {
          setBooting(false);
          setToast({
            id: -1,
            text: "无法连接 Java 后端(127.0.0.1:8091)，请检查 Java 环境或日志",
          });
        }
      }
    }

    connect();
    return () => {
      cancelled = true;
    };
  }, []);

  // 启动后同步后端已经跑完的版本检查：后端在线程池里查 GitHub，
  // 前台只轮询结果，不在 WebView 里直连 GitHub（部分网络环境下会长时间卡住）
  useEffect(() => {
    let cancelled = false;
    void syncStartupCheck(APP_VERSION, (result) => {
      if (cancelled) return;
      if (result.status === "newer") {
        notify(`发现新版本 ${result.latest}（当前 ${result.current}）`);
        // 启动检查到新版本时直接弹更新窗，用户可一键下载安装
        setPendingUpdate(result);
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 监听原生拖拽：enter/over 显示遮罩，drop 拿绝对路径交给 Java 导入
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let unlisten: (() => void) | null = null;
    let disposed = false;
    getCurrentWebview()
      .onDragDropEvent((event: Event<DragDropEvent>) => {
        if (event.payload.type === "enter" || event.payload.type === "over") {
          setDragging(true);
        } else if (event.payload.type === "leave") {
          setDragging(false);
        } else if (event.payload.type === "drop") {
          setDragging(false);
          doImport(event.payload.paths);
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });
    // React 18 StrictMode 双挂载时正确解绑监听
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function doImport(paths: string[]) {
    if (!configRef.current?.addonDir) {
      notify("请先设置 addons 目录再导入");
      return;
    }
    notify(`正在导入 ${paths.length} 个文件…`);
    try {
      const results = await importMods(paths);
      const imported = results.filter((r) => r.status === "imported").length;
      const skipped = results.filter((r) => r.status === "skipped").length;
      const failed = results.filter((r) => r.status === "failed").length;
      notify(`导入完成：成功 ${imported}，跳过 ${skipped}，失败 ${failed}`);
      setRefreshKey((k) => k + 1);
    } catch (e) {
      notify("导入出错：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  async function pickAndImport() {
    if (!("__TAURI_INTERNALS__" in window)) {
      notify("当前在浏览器页面中，文件选择不可用");
      return;
    }
    const picked = await open({
      multiple: true,
      title: "选择要导入的文件（.vpk / .zip）",
      filters: [{ name: "Mod 文件", extensions: ["vpk", "zip"] }],
    });
    if (picked === null) return;
    doImport(Array.isArray(picked) ? picked : [picked]);
  }

  function handleSaved(patch: Partial<AppConfig>) {
    setConfig((prev) => (prev ? { ...prev, ...patch } : prev));
    setShowSettings(false);
  }

  /** 设置页内的局部配置变更（如网络加速）：只合并字段，不关闭设置页 */
  function handleConfigChange(patch: Partial<AppConfig>) {
    setConfig((prev) => (prev ? { ...prev, ...patch } : prev));
  }

  /** 切换菜单：设置页是覆盖层，切换时必须关掉，否则内容区一直停在设置卡片 */
  function selectView(id: View) {
    setView(id);
    setShowSettings(false);
  }

  /** 设置开关：处在关于页时点击只回到设置卡片，再点一次才真正关闭 */
  function toggleSettings() {
    if (showSettings && view === "about") {
      setView("mods");
      return;
    }
    setShowSettings((prev) => {
      const next = !prev;
      if (next) setView("mods");
      return next;
    });
  }

  /** 从 Mod 列表跳转到当前软件的工坊页，并打开对应工坊详情 */
  function openWorkshopPage(id: string) {
    setWorkshopFocus(id);
    selectView("workshop");
  }

  // 未设置目录，或用户主动点“设置”时，显示设置页
  const missingAddonDir = config !== null && !config.addonDir;
  // 关于页只能从设置页进入；目录缺失时不允许切走，否则会绕过引导
  const showAboutPage = !missingAddonDir && showSettings && view === "about";
  const showSettingsPage =
    missingAddonDir || (config !== null && showSettings && view !== "about");
  const currentTab =
    view === "about" ? ABOUT_TAB : (TABS.find((tab) => tab.id === view) ?? TABS[0]);

  /** 设置页标题区：关于页沿用同一套文案位置，只是换成「关于」 */
  const headerCaption = showAboutPage
    ? ABOUT_TAB.caption
    : showSettingsPage
      ? "本地存储与游戏目录"
      : currentTab.caption;
  const headerTitle = showAboutPage ? ABOUT_TAB.label : showSettingsPage ? "设置" : currentTab.label;

  /**
   * 页面标题区：用渲染函数而不是内部组件。
   *
   * <p>如果写成 App 内部的 <PageHeader />，每次 App 重渲染（例如弹 toast）都会生成
   * 新的组件类型，React 会卸载并重建整棵子树，导致面板里的输入、勾选、创建状态全部丢失。
   */
  function renderPageHeader() {
    return (
      <header className="flex shrink-0 items-end justify-between gap-4 px-1 pt-1">
        <div className="min-w-0">
          <p className="mb-1 text-[10.5px] font-semibold tracking-[0.16em] text-faint uppercase">
            {headerCaption}
          </p>
          <h1 className="truncate text-[22px] leading-tight font-semibold text-ink">
            {headerTitle}
          </h1>
        </div>
        <div className="flex min-w-0 items-center gap-2">
          {/* 关于页是从设置页钻进来的二级页面，必须给出显式返回入口 */}
          {showAboutPage && (
            <button
              className="btn btn-glass btn-sm shrink-0"
              onClick={() => setView("mods")}
              title="返回设置"
            >
              <Icon name="chevron" size={13} className="rotate-180" />
              返回设置
            </button>
          )}
          <TopbarMeta>
            <Icon name="folder" size={13} className="shrink-0 text-faint" />
            <span
              className={"truncate " + (config?.addonDir ? "" : "text-faint")}
              title={config?.addonDir ?? ""}
            >
              {config?.addonDir ?? "正在连接本地后端…"}
            </span>
          </TopbarMeta>
          {/* 顶部导航时，主题入口已在顶栏，这里不重复 */}
          {!navTop && (
            <button
              className="btn btn-glass btn-square btn-sm"
              onClick={() => setShowTheme(true)}
              title="主题"
              aria-label="主题"
            >
              <Icon name="palette" size={16} />
            </button>
          )}
        </div>
      </header>
    );
  }

  /** 页面主体：按当前 view 分发到各面板（同样用渲染函数，避免重挂） */
  function renderContent() {
    return (
      <div className="min-h-0 flex-1">
        {showAboutPage ? (
          <AboutPanel onNotify={notify} onUpdateFound={setPendingUpdate} />
        ) : showSettingsPage && config ? (
          /* 设置页的标题区要跟着内容一起滚并吸顶，所以传进去由滚动容器渲染 */
          <SettingsCard
            config={config}
            onSaved={handleSaved}
            onConfigChange={handleConfigChange}
            onNotify={notify}
            header={renderPageHeader()}
            onOpenAbout={() => setView("about")}
          />
        ) : view === "snapshots" ? (
          <SnapshotPanel onNotify={notify} onRestored={() => setRefreshKey((k) => k + 1)} />
        ) : view === "servers" ? (
          <ServerPanel onNotify={notify} />
        ) : view === "workshop" ? (
          <WorkshopPanel
            onNotify={notify}
            onDownloaded={() => setRefreshKey((k) => k + 1)}
            onOpenDownloads={() => selectView("downloads")}
            focusId={workshopFocus}
            onFocusHandled={() => setWorkshopFocus(null)}
            dataSource={config?.workshopDataSource ?? "laoyutang"}
            translateEnabled={config?.workshopTranslateEnabled ?? true}
          />
        ) : view === "downloads" ? (
          <DownloadPanel onNotify={notify} onDownloaded={() => setRefreshKey((k) => k + 1)} />
        ) : view === "conflicts" ? (
          <ConflictPanel onNotify={notify} />
        ) : view === "recycle" ? (
          <RecyclePanel onNotify={notify} onRestored={() => setRefreshKey((k) => k + 1)} />
        ) : view === "tools" ? (
          <ToolboxPanel onNotify={notify} onChanged={() => setRefreshKey((k) => k + 1)} />
        ) : (
          <ModList
            addonDir={config?.addonDir ?? ""}
            refreshKey={refreshKey}
            booting={booting}
            onNotify={notify}
            onImportFiles={pickAndImport}
            onOpenWorkshop={openWorkshopPage}
          />
        )}
      </div>
    );
  }

  return (
    <div className="app-canvas flex flex-col">
      {/* 软件背景层：位于画布渐变之上、内容之下，毛玻璃层会自然透出背景 */}
      <BackgroundLayer />

      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-50 grid place-items-center p-6">
          <div className="glass-raised flex flex-col items-center gap-3 rounded-[var(--radius-lg)] px-14 py-10 text-[var(--accent)]">
            <Icon name="import" size={28} />
            <strong className="font-display text-[15px] text-ink">松开以导入 Mod</strong>
            <span className="text-[11.5px] tracking-[0.1em] text-faint">VPK / ZIP</span>
          </div>
        </div>
      )}

      {/* 无边框窗口的自绘标题栏：拖动、双击最大化与窗口按钮都在这里 */}
      <TitleBar />
      <ResizeHandles />

      {/* 外壳：两种导航布局共用同一份内容区，仅外层排布方向不同
          - left：侧栏 + 右侧内容（纵向堆叠标题与页面）
          - top ：顶栏 + 下方内容（横向铺满，内容区更宽） */}
      <main className="relative flex min-h-0 flex-1 gap-3.5 p-3.5">
        {navTop ? (
          <div className="flex min-w-0 flex-1 flex-col gap-3.5">
            <TopNav
              sections={sections}
              activeId={showSettingsPage || showAboutPage ? null : view}
              disabled={config === null}
              onSelect={(id) => selectView(id as View)}
              onOpenTheme={() => setShowTheme(true)}
              onToggleSettings={toggleSettings}
              settingsActive={showSettingsPage || showAboutPage}
              backendReady={config !== null}
              onNotify={notify}
              onUpdateFound={setPendingUpdate}
            />
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3.5">
              {/* 设置页的标题区在滚动容器内吸顶，这里不再重复渲染 */}
              {!showSettingsPage && renderPageHeader()}
              {renderContent()}
            </div>
          </div>
        ) : (
          <>
            <Sidebar
              sections={sections}
              activeId={showSettingsPage || showAboutPage ? null : view}
              disabled={config === null}
              onSelect={(id) => selectView(id as View)}
              onOpenTheme={() => setShowTheme(true)}
              onToggleSettings={toggleSettings}
              settingsActive={showSettingsPage || showAboutPage}
              backendReady={config !== null}
              onNotify={notify}
              onUpdateFound={setPendingUpdate}
            />
            <div className="flex min-w-0 flex-1 flex-col gap-3.5">
              {/* 设置页的标题区在滚动容器内吸顶，这里不再重复渲染 */}
              {!showSettingsPage && renderPageHeader()}
              {renderContent()}
            </div>
          </>
        )}
      </main>

      <ThemePanel open={showTheme} onClose={() => setShowTheme(false)} />
      {/* 更新弹窗：检查到新版本后由侧栏/顶栏/关于页触发，应用内下载并安装 */}
      <UpdateDialog
        update={pendingUpdate}
        onClose={() => setPendingUpdate(null)}
        onNotify={notify}
      />
      <Toast toast={toast} onDismiss={dismissToast} />
    </div>
  );
}

export default App;
