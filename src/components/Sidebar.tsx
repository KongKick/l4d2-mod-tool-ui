import type { ReactNode } from "react";
import { BrandMark } from "./BrandMark";
import { Icon, type IconName } from "./Icon";
import { cx } from "../lib/cx";

/** 侧栏导航项定义 */
export interface SidebarItem {
  id: string;
  label: string;
  caption: string;
  icon: IconName;
  /** 右上角数字角标：>0 时显示，例如进行中的下载数 */
  badge?: number;
}

/** 导航分组：桌面客户端把 6 个页面按用途分簇，比一条长列表更好扫读 */
export interface SidebarSection {
  title: string;
  items: SidebarItem[];
}

interface Props {
  sections: SidebarSection[];
  /** 当前选中的导航 id；处于设置页时可传 null */
  activeId: string | null;
  /** 后端尚未就绪时禁止切换页面 */
  disabled: boolean;
  onSelect: (id: string) => void;
  /** 底部主操作：主题、设置 */
  onOpenTheme: () => void;
  onToggleSettings: () => void;
  settingsActive: boolean;
  /** 后端就绪状态：null 表示连接中 */
  backendReady: boolean;
}

/**
 * 左侧侧边导航栏。
 *
 * <p>整块是一层毛玻璃面板（.glass-panel），内部按钮不叠 blur——
 * 多层半透明叠加会让文字发灰，这里用「底色 + 左侧高亮条」表达选中态。
 */
export function Sidebar({
  sections,
  activeId,
  disabled,
  onSelect,
  onOpenTheme,
  onToggleSettings,
  settingsActive,
  backendReady,
}: Props) {
  return (
    <aside className="glass-panel sidebar-edge relative flex h-full w-[218px] shrink-0 flex-col overflow-hidden rounded-[var(--radius-lg)]">
      {/* 品牌区 */}
      <div className="flex items-center gap-2.5 px-5 pt-5 pb-4">
        <BrandMark size={32} className="shrink-0" />
        <span className="min-w-0">
          <span className="block font-display text-[13px] leading-tight font-bold tracking-[0.14em] text-ink">
            L4D2
          </span>
          <span className="block text-[10px] leading-tight tracking-[0.16em] text-faint uppercase">
            Mod Toolkit
          </span>
        </span>
      </div>

      {/* 导航区：唯一可滚动部分，避免窄窗口下底部按钮被挤出 */}
      <nav className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-2" aria-label="主导航">
        {sections.map((section) => (
          <div key={section.title} className="mb-3 last:mb-0">
            <p className="px-2.5 pt-1 pb-1.5 text-[10px] font-semibold tracking-[0.14em] text-faint/80 uppercase">
              {section.title}
            </p>
            <ul className="space-y-0.5">
              {section.items.map((item) => {
                const active = activeId === item.id;
                return (
                  <li key={item.id}>
                    <button
                      className={cx(
                        "group relative flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition-colors",
                        active
                          ? "bg-[var(--accent-soft)] text-ink"
                          : "text-dim hover:bg-[var(--card-bg-soft)] hover:text-ink",
                        disabled && "cursor-not-allowed opacity-45 hover:bg-transparent",
                      )}
                      disabled={disabled}
                      onClick={() => onSelect(item.id)}
                      title={item.caption}
                      data-nav-id={item.id}
                    >
                      {/* 选中态左侧高亮条 */}
                      <span
                        className={cx(
                          "absolute top-1/2 left-0 h-4 w-[2px] -translate-y-1/2 rounded-full transition-opacity",
                          active ? "bg-accent opacity-100" : "opacity-0",
                        )}
                      />
                      <Icon
                        name={item.icon}
                        size={16}
                        className={active ? "text-[var(--accent)]" : "text-faint group-hover:text-dim"}
                      />
                      <span className="flex-1 truncate text-[12.5px] font-medium">{item.label}</span>
                      {item.badge && item.badge > 0 ? (
                        <span className="nav-badge" title={`${item.badge} 个正在下载`}>
                          {item.badge > 99 ? "99+" : item.badge}
                        </span>
                      ) : (
                        active && <span className="status-dot text-[var(--accent)]" />
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {/* 底部操作区 */}
      <div className="mt-auto space-y-0.5 border-t border-line px-2.5 py-3">
        <FooterAction icon="palette" label="主题" onClick={onOpenTheme} />
        {backendReady ? (
          <FooterAction icon="settings" label="设置" onClick={onToggleSettings} active={settingsActive} />
        ) : (
          <span className="flex items-center gap-2 px-2.5 py-2 text-[11.5px] text-faint">
            <span className="status-dot animate-pulse text-[var(--warn)]" />
            后端启动中…
          </span>
        )}
        <p className="px-2.5 pt-1.5 font-mono text-[10px] tracking-wider text-faint/70">v0.1.1</p>
      </div>
    </aside>
  );
}

function FooterAction({
  icon,
  label,
  onClick,
  active = false,
}: {
  icon: IconName;
  label: string;
  onClick: () => void;
  active?: boolean;
}) {
  return (
    <button
      className={cx(
        "flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition-colors",
        active
          ? "bg-[var(--accent-soft)] text-ink"
          : "text-dim hover:bg-[var(--card-bg-soft)] hover:text-ink",
      )}
      onClick={onClick}
      title={label}
    >
      <Icon name={icon} size={16} className={active ? "text-[var(--accent)]" : "text-faint"} />
      <span className="text-[12.5px] font-medium">{label}</span>
    </button>
  );
}

/** 顶栏右侧的环境信息胶囊（addons 目录 / 连接状态） */
export function TopbarMeta({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex min-w-0 max-w-[320px] items-center gap-2 rounded-full border border-line bg-[var(--card-bg-soft)] px-3 py-1.5 text-[11.5px] text-dim">
      {children}
    </span>
  );
}

/**
 * 顶部横向导航栏。
 *
 * <p>与左侧栏共用同一套数据与选中语义，只是排布方向不同：
 * 品牌在左、页面入口居中排开、主题与设置收在右端。
 * 选中态从「左侧竖条」改为「底部横条 + 淡金底」，横向排列下更符合视线方向。
 */
export function TopNav({
  sections,
  activeId,
  disabled,
  onSelect,
  onOpenTheme,
  onToggleSettings,
  settingsActive,
  backendReady,
}: Props) {
  // 横向空间有限，分组标题不渲染，仅把两组合并成一排；分组之间用细竖线隔开
  return (
    <header className="glass-panel flex h-[52px] shrink-0 items-center gap-2 rounded-[var(--radius-lg)] px-3">
      {/* 品牌区：横向布局下压缩副标题，只留主标 */}
      <div className="flex shrink-0 items-center gap-2 pr-1 pl-1">
        <BrandMark size={26} className="shrink-0" />
        <span className="font-display text-[12.5px] leading-none font-bold tracking-[0.14em] text-ink">
          L4D2
        </span>
      </div>

      <span className="h-5 w-px shrink-0 bg-[var(--border)]" />

      {/* 页面入口：窄窗口下横向滚动，不挤压右侧操作区 */}
      <nav
        className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto"
        aria-label="主导航"
      >
        {sections.map((section, index) => (
          <div key={section.title} className="flex shrink-0 items-center gap-0.5">
            {index > 0 && <span className="mx-1 h-5 w-px shrink-0 bg-[var(--border)]" />}
            {section.items.map((item) => {
              const active = activeId === item.id;
              return (
                <button
                  key={item.id}
                  className={cx(
                    "group relative flex shrink-0 items-center gap-1.5 rounded-[9px] px-2.5 py-1.5 transition-colors",
                    active
                      ? "bg-[var(--accent-soft)] text-ink"
                      : "text-dim hover:bg-[var(--card-bg-soft)] hover:text-ink",
                    disabled && "cursor-not-allowed opacity-45 hover:bg-transparent",
                  )}
                  disabled={disabled}
                  onClick={() => onSelect(item.id)}
                  title={item.caption}
                  data-nav-id={item.id}
                >
                  <Icon
                    name={item.icon}
                    size={15}
                    className={active ? "text-[var(--accent)]" : "text-faint group-hover:text-dim"}
                  />
                  <span className="truncate text-[12px] font-medium">{item.label}</span>
                  {item.badge && item.badge > 0 && (
                    <span className="nav-badge nav-badge--top" title={`${item.badge} 个正在下载`}>
                      {item.badge > 99 ? "99+" : item.badge}
                    </span>
                  )}
                  {/* 选中态横条：贴底居中对齐，替代竖排时的左侧竖条 */}
                  <span
                    className={cx(
                      "absolute bottom-0 left-1/2 h-[2px] w-5 -translate-x-1/2 rounded-full transition-opacity",
                      active ? "bg-accent opacity-100" : "opacity-0",
                    )}
                  />
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      {/* 右侧：主题 / 设置，与左侧栏底部操作等价 */}
      <div className="flex shrink-0 items-center gap-1">
        {!backendReady && (
          <span className="mr-1 flex items-center gap-1.5 px-1 text-[11px] text-faint">
            <span className="status-dot animate-pulse text-[var(--warn)]" />
            启动中
          </span>
        )}
        <IconActionButton icon="palette" label="主题" onClick={onOpenTheme} />
        {backendReady && (
          <IconActionButton icon="settings" label="设置" onClick={onToggleSettings} active={settingsActive} />
        )}
      </div>
    </header>
  );
}

/** 顶栏用的方形图标按钮 */
function IconActionButton({
  icon,
  label,
  onClick,
  active = false,
}: {
  icon: IconName;
  label: string;
  onClick: () => void;
  active?: boolean;
}) {
  return (
    <button
      className={cx(
        "btn btn-square btn-sm",
        active ? "btn-glass text-[var(--accent)]" : "btn-ghost",
      )}
      onClick={onClick}
      title={label}
      aria-label={label}
    >
      <Icon name={icon} size={16} />
    </button>
  );
}
