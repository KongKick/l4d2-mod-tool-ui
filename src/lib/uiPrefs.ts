/**
 * 界面偏好（仅前端生效，与主题一样存在 localStorage）。
 *
 * <p>用模块级 store + useSyncExternalStore 而不是 Context：
 * 设置页负责写、列表页负责读，两边在不同分支里，用外部 store 比穿 props 更干净。
 */

import { useCallback, useSyncExternalStore } from "react";

/** 软件背景类型：不启用 / 本地图片 / 本地 HTML */
export type BackgroundKind = "none" | "image" | "html";

export interface UiPrefs {
  /** 是否在 Mod 列表显示勾选框列 */
  showSelection: boolean;
  /** 导航栏位置：左侧竖排 / 顶部横排 */
  navPosition: "left" | "top";
  /** 是否跟随系统深浅色自动切换主题 */
  followSystem: boolean;
  /** 跟随系统时，浅色模式使用的主题 id */
  lightTheme: string;
  /** 跟随系统时，深色模式使用的主题 id */
  darkTheme: string;
  /** 毛玻璃浓度（40-140，100 为设计默认）：越低越通透，越高越实 */
  glassLevel: number;
  /** 软件背景类型 */
  backgroundKind: BackgroundKind;
  /** 背景文件的绝对路径；类型为 none 时为空串 */
  backgroundPath: string;
  /** 背景遮罩浓度（0-100，100 为完全遮住背景） */
  backgroundDim: number;
  /** 背景虚化半径（0-40px） */
  backgroundBlur: number;
  /** 删除下载文件时，是否默认同时删除任务记录 */
  deleteDownloadRecord: boolean;
}

const STORAGE_KEY = "l4d2-mod-tool:ui-prefs:v1";

/** 毛玻璃浓度的取值范围与默认值 */
export const GLASS_LEVEL_MIN = 40;
export const GLASS_LEVEL_MAX = 140;
export const GLASS_LEVEL_DEFAULT = 100;

/** 背景遮罩浓度的取值范围与默认值 */
export const BACKGROUND_DIM_MIN = 0;
export const BACKGROUND_DIM_MAX = 100;
export const BACKGROUND_DIM_DEFAULT = 45;

/** 背景虚化半径的取值范围与默认值 */
export const BACKGROUND_BLUR_MIN = 0;
export const BACKGROUND_BLUR_MAX = 40;
export const BACKGROUND_BLUR_DEFAULT = 4;

const DEFAULT_PREFS: UiPrefs = {
  showSelection: true,
  navPosition: "left",
  followSystem: false,
  lightTheme: "mist",
  darkTheme: "midnight",
  glassLevel: GLASS_LEVEL_DEFAULT,
  backgroundKind: "none",
  backgroundPath: "",
  backgroundDim: BACKGROUND_DIM_DEFAULT,
  backgroundBlur: BACKGROUND_BLUR_DEFAULT,
  deleteDownloadRecord: false,
};

/** 把任意输入收敛到合法范围；非法值回到默认浓度 */
function clampGlassLevel(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return GLASS_LEVEL_DEFAULT;
  }
  return Math.min(GLASS_LEVEL_MAX, Math.max(GLASS_LEVEL_MIN, Math.round(value)));
}

/** 把任意输入收敛到合法范围；非法值回到默认遮罩浓度 */
function clampBackgroundDim(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return BACKGROUND_DIM_DEFAULT;
  }
  return Math.min(BACKGROUND_DIM_MAX, Math.max(BACKGROUND_DIM_MIN, Math.round(value)));
}

/** 把任意输入收敛到合法范围；非法值回到默认虚化半径 */
function clampBackgroundBlur(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return BACKGROUND_BLUR_DEFAULT;
  }
  return Math.min(BACKGROUND_BLUR_MAX, Math.max(BACKGROUND_BLUR_MIN, Math.round(value)));
}

function read(): UiPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<UiPrefs>;
    const backgroundKind: BackgroundKind =
      parsed.backgroundKind === "image" || parsed.backgroundKind === "html"
        ? parsed.backgroundKind
        : "none";
    const backgroundPath = typeof parsed.backgroundPath === "string" ? parsed.backgroundPath : "";
    return {
      showSelection:
        typeof parsed.showSelection === "boolean" ? parsed.showSelection : DEFAULT_PREFS.showSelection,
      navPosition:
        parsed.navPosition === "top" || parsed.navPosition === "left"
          ? parsed.navPosition
          : DEFAULT_PREFS.navPosition,
      followSystem:
        typeof parsed.followSystem === "boolean"
          ? parsed.followSystem
          : DEFAULT_PREFS.followSystem,
      lightTheme:
        typeof parsed.lightTheme === "string" && parsed.lightTheme
          ? parsed.lightTheme
          : DEFAULT_PREFS.lightTheme,
      darkTheme:
        typeof parsed.darkTheme === "string" && parsed.darkTheme
          ? parsed.darkTheme
          : DEFAULT_PREFS.darkTheme,
      glassLevel: clampGlassLevel(parsed.glassLevel),
      // 路径为空时视为未启用，避免残留一个指向空文件的背景类型
      backgroundKind: backgroundPath ? backgroundKind : "none",
      backgroundPath,
      backgroundDim: clampBackgroundDim(parsed.backgroundDim),
      backgroundBlur: clampBackgroundBlur(parsed.backgroundBlur),
      deleteDownloadRecord:
        typeof parsed.deleteDownloadRecord === "boolean"
          ? parsed.deleteDownloadRecord
          : DEFAULT_PREFS.deleteDownloadRecord,
    };
  } catch {
    // 存储损坏时回到默认值，不影响启动
    return DEFAULT_PREFS;
  }
}

// 快照必须是稳定引用，否则 useSyncExternalStore 会认为每帧都在变化
let current: UiPrefs = read();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): UiPrefs {
  return current;
}

/** 更新偏好并广播；写入失败时仍保留本次会话内的效果 */
function update(patch: Partial<UiPrefs>): void {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    // 存储不可用（隐私模式/配额满）时忽略，仅当前会话生效
  }
  listeners.forEach((listener) => listener());
}

/**
 * 读取界面偏好。
 *
 * @returns 当前偏好与更新方法
 */
export function useUiPrefs(): [UiPrefs, (patch: Partial<UiPrefs>) => void] {
  const prefs = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const setPrefs = useCallback((patch: Partial<UiPrefs>) => update(patch), []);
  return [prefs, setPrefs];
}
