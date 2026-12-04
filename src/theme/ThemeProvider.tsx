/**
 * 主题状态管理。
 *
 * 机制：
 * 1. 主题 token 全部写到 <html> 的 style 上（CSS 变量优先级高于样式表，切换零重排）；
 * 2. extraCss 注入到独立 <style data-theme-extra>，切主题时整体替换；
 * 3. 主题插件存放在 localStorage，后续 AI 生成的主题只需写入同一结构即可安装。
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { BUILTIN_IDS, BUILTIN_THEMES, DEFAULT_THEME_ID, mergeThemes, resolveTokens } from "./builtin";
import { parseThemePlugin, type ThemeDefinition } from "./types";
import { useUiPrefs } from "../lib/uiPrefs";

const ACTIVE_KEY = "l4d2-mod-tool:theme:active";
const PLUGIN_KEY = "l4d2-mod-tool:theme:plugins";

/** 订阅系统深浅色（Windows 的“应用模式”会同步到 prefers-color-scheme） */
function useSystemDark(): boolean {
  const [dark, setDark] = useState(() => {
    try {
      return window.matchMedia("(prefers-color-scheme: dark)").matches;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    if (!window.matchMedia) return;
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (event: MediaQueryListEvent) => setDark(event.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return dark;
}

/** 应用主题到 DOM */
function applyTheme(theme: ThemeDefinition) {
  const root = document.documentElement;
  const tokens = resolveTokens(theme);
  for (const [key, value] of Object.entries(tokens)) {
    root.style.setProperty(key, value);
  }
  root.dataset.theme = theme.id;
  root.dataset.mode = theme.mode;
  root.style.colorScheme = theme.mode;
  applyExtraCss(theme.extraCss);
}

function applyExtraCss(css: string | undefined) {
  const id = "l4d2-theme-extra";
  let el = document.getElementById(id) as HTMLStyleElement | null;
  if (!css) {
    if (el) el.textContent = "";
    return;
  }
  if (!el) {
    el = document.createElement("style");
    el.id = id;
    document.head.appendChild(el);
  }
  el.textContent = css;
}

function readInstalled(): ThemeDefinition[] {
  try {
    const raw = localStorage.getItem(PLUGIN_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is ThemeDefinition => {
      return typeof item === "object" && item !== null && typeof (item as ThemeDefinition).id === "string";
    });
  } catch {
    return [];
  }
}

function writeInstalled(themes: ThemeDefinition[]) {
  try {
    localStorage.setItem(PLUGIN_KEY, JSON.stringify(themes));
  } catch {
    // 存储不可用时忽略，主题仍可在当前会话使用
  }
}

export interface ThemeContextValue {
  /** 全部可选主题（内置 + 插件） */
  themes: ThemeDefinition[];
  /** 当前主题 */
  active: ThemeDefinition;
  /** 已安装的主题插件（不含内置） */
  installed: ThemeDefinition[];
  setTheme: (id: string) => void;
  /** 安装主题包，返回新增主题数；校验失败抛出可直接展示的错误 */
  installPlugin: (json: string) => number;
  /** 卸载单个插件主题 */
  uninstall: (id: string) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [installed, setInstalled] = useState<ThemeDefinition[]>(() => readInstalled());
  const [activeId, setActiveId] = useState<string>(() => {
    try {
      return localStorage.getItem(ACTIVE_KEY) ?? DEFAULT_THEME_ID;
    } catch {
      return DEFAULT_THEME_ID;
    }
  });
  // 跟随系统开关放在界面偏好里，主题层只负责消费
  const [prefs, setPrefs] = useUiPrefs();
  const systemDark = useSystemDark();

  const themes = useMemo(() => mergeThemes(installed), [installed]);
  // selected 是用户手动选的主题（可能被跟随系统临时覆盖）
  const selected = useMemo(
    () => themes.find((theme) => theme.id === activeId) ?? themes[0] ?? BUILTIN_THEMES[0],
    [themes, activeId],
  );
  // active 是真正应用的主题：跟随系统时取用户设置好的浅色 / 深色默认主题
  const active = useMemo(() => {
    if (!prefs.followSystem) return selected;
    const targetMode = systemDark ? "dark" : "light";
    const targetId = systemDark ? prefs.darkTheme : prefs.lightTheme;
    return (
      themes.find((theme) => theme.id === targetId) ??
      themes.find((theme) => theme.mode === targetMode) ??
      selected
    );
  }, [selected, prefs.followSystem, prefs.lightTheme, prefs.darkTheme, systemDark, themes]);

  useEffect(() => {
    applyTheme(active);
    try {
      // 持久化用户选择的主题，而不是临时生效的对侧主题，关掉跟随后可恢复
      localStorage.setItem(ACTIVE_KEY, selected.id);
    } catch {
      // 忽略存储失败
    }
  }, [active, selected.id]);

  const setTheme = useCallback(
    (id: string) => {
      if (themes.some((theme) => theme.id === id)) {
        setActiveId(id);
        // 手动选主题视为退出跟随系统，否则系统模式相反时点击会“没有反应”
        setPrefs({ followSystem: false });
      }
    },
    [themes, setPrefs],
  );

  const installPlugin = useCallback(
    (json: string) => {
      const parsed = parseThemePlugin(json, BUILTIN_IDS);
      const existing = new Set(installed.map((theme) => theme.id));
      const fresh = parsed.filter((theme) => !existing.has(theme.id));
      if (fresh.length === 0) {
        throw new Error("主题包中的主题都已安装");
      }
      const next = [...installed, ...fresh];
      setInstalled(next);
      writeInstalled(next);
      return fresh.length;
    },
    [installed],
  );

  const uninstall = useCallback(
    (id: string) => {
      const next = installed.filter((theme) => theme.id !== id);
      setInstalled(next);
      writeInstalled(next);
      if (activeId === id) {
        setActiveId(DEFAULT_THEME_ID);
      }
    },
    [installed, activeId],
  );

  const value = useMemo<ThemeContextValue>(
    () => ({ themes, active, installed, setTheme, installPlugin, uninstall }),
    [themes, active, installed, setTheme, installPlugin, uninstall],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

/** 读取主题上下文；必须在 ThemeProvider 内使用 */
export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (!value) {
    throw new Error("useTheme 必须在 ThemeProvider 内使用");
  }
  return value;
}
