/**
 * 界面偏好（仅前端生效，与主题一样存在 localStorage）。
 *
 * <p>用模块级 store + useSyncExternalStore 而不是 Context：
 * 设置页负责写、列表页负责读，两边在不同分支里，用外部 store 比穿 props 更干净。
 */

import { useCallback, useSyncExternalStore } from "react";
import type {
  DownloadSortMode,
  ModSortMode,
  RecycleSortMode,
  ServerSortMode,
  SnapshotSortMode,
} from "../api";
import { setMotionMode, type MotionMode } from "./motion";

/** 软件背景类型：不启用 / 本地图片 / 本地 HTML */
export type BackgroundKind = "none" | "image" | "html";

export interface UiPrefs {
  /** 是否在 Mod 列表显示勾选框列 */
  showSelection: boolean;
  /** Mod 库列表顺序：切换页面后仍沿用上次选择 */
  modSortMode: ModSortMode;
  /** Mod 库排序方向：true 正序、false 倒序 */
  modSortAsc: boolean;
  /** 快照列表顺序：切换页面后仍沿用上次选择 */
  snapshotSortMode: SnapshotSortMode;
  /** 快照排序方向：true 正序、false 倒序 */
  snapshotSortAsc: boolean;
  /** 服务器收藏列表顺序：切换页面后仍沿用上次选择 */
  serverSortMode: ServerSortMode;
  /** 服务器排序方向：true 正序、false 倒序 */
  serverSortAsc: boolean;
  /** 下载管理列表顺序：切换页面后仍沿用上次选择 */
  downloadSortMode: DownloadSortMode;
  /** 下载管理排序方向：true 正序、false 倒序 */
  downloadSortAsc: boolean;
  /** 回收站列表顺序：切换页面后仍沿用上次选择 */
  recycleSortMode: RecycleSortMode;
  /** 回收站排序方向：true 正序、false 倒序 */
  recycleSortAsc: boolean;
  /** 导航栏位置：左侧竖排 / 顶部横排 */
  navPosition: "left" | "top";
  /** 动画效果：应用内强制开启 / 跟随系统 / 强制关闭 */
  motionMode: MotionMode;
  /** 是否跟随系统深浅色自动切换主题 */
  followSystem: boolean;
  /** 跟随系统时，浅色模式使用的主题 id */
  lightTheme: string;
  /** 跟随系统时，深色模式使用的主题 id */
  darkTheme: string;
  /** 毛玻璃浓度（40-140，100 为设计默认）：越低越通透，越高越实 */
  glassLevel: number;
  /** true = 浅色与深色模式各用一张背景；false = 两种模式共用浅色那一张 */
  backgroundSplit: boolean;
  /** 浅色模式下的软件背景类型；不分开设置时也是统一背景 */
  backgroundLightKind: BackgroundKind;
  /** 浅色模式背景文件的绝对路径；类型为 none 时为空串 */
  backgroundLightPath: string;
  /** 深色模式下的软件背景类型 */
  backgroundDarkKind: BackgroundKind;
  /** 深色模式背景文件的绝对路径；类型为 none 时为空串 */
  backgroundDarkPath: string;
  /** 背景遮罩浓度（0-100，100 为完全遮住背景） */
  backgroundDim: number;
  /** 背景虚化半径（0-40px） */
  backgroundBlur: number;
  /** 删除下载文件时，是否默认同时删除任务记录 */
  deleteDownloadRecord: boolean;
}

const STORAGE_KEY = "l4d2-mod-tool:ui-prefs:v1";
/** 默认值变更后的一次性迁移标记：老存档里的值只在标记缺失时被覆盖一次 */
const MIGRATION_FLAGS = {
  showSelection: "l4d2-mod-tool:ui-prefs:selection-default-off",
  followSystem: "l4d2-mod-tool:ui-prefs:follow-system-default-on",
  backgroundSplit: "l4d2-mod-tool:ui-prefs:background-split-default-off",
  snapshotSort: "l4d2-mod-tool:ui-prefs:snapshot-sort-default-createdat",
};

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
  showSelection: false,
  // 默认按 addonlist 加载顺序正序展示 Mod 列表
  modSortMode: "loadOrder",
  modSortAsc: true,
  // 快照默认按创建时间倒序：新建的快照排在前面
  snapshotSortMode: "createdAt",
  snapshotSortAsc: false,
  // 服务器默认按创建时间倒序：新收藏的排前面
  serverSortMode: "createdAt",
  serverSortAsc: false,
  // 下载管理与回收站默认按创建时间倒序：最新记录在前
  downloadSortMode: "createdAt",
  downloadSortAsc: false,
  recycleSortMode: "createdAt",
  recycleSortAsc: false,
  navPosition: "left",
  // 默认始终开启动画：不同电脑上保持一致的视觉体验；
  // 对动效敏感的用户可在设置里切到「跟随系统」或「关闭」。
  motionMode: "on",
  followSystem: true,
  lightTheme: "mist",
  darkTheme: "midnight",
  glassLevel: GLASS_LEVEL_DEFAULT,
  // 默认不分开设置：一张背景同时用于浅色与深色，简化首次使用
  backgroundSplit: false,
  backgroundLightKind: "none",
  backgroundLightPath: "",
  backgroundDarkKind: "none",
  backgroundDarkPath: "",
  backgroundDim: BACKGROUND_DIM_DEFAULT,
  backgroundBlur: BACKGROUND_BLUR_DEFAULT,
  deleteDownloadRecord: false,
};

/** 把任意输入收敛到合法动画模式；非法值回到默认的始终开启 */
function readMotionMode(value: unknown): MotionMode {
  return value === "on" || value === "off" || value === "system"
    ? value
    : DEFAULT_PREFS.motionMode;
}

/** 把任意输入收敛到合法排序模式；非法值回到默认的加载顺序 */
function readModSortMode(value: unknown): ModSortMode {
  return value === "filename" || value === "title" || value === "updated" || value === "loadOrder"
    ? value
    : DEFAULT_PREFS.modSortMode;
}

/** 把任意输入收敛到合法快照排序模式；非法值回到默认的创建时间 */
function readSnapshotSortMode(value: unknown): SnapshotSortMode {
  return value === "name" || value === "createdAt" || value === "updatedAt"
    ? value
    : DEFAULT_PREFS.snapshotSortMode;
}

/** 布尔偏好读取：非布尔值回到默认 */
function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** 把任意输入收敛到合法服务器排序模式；非法值回到默认的创建时间 */
function readServerSortMode(value: unknown): ServerSortMode {
  return value === "name" || value === "createdAt" || value === "updatedAt"
    ? value
    : DEFAULT_PREFS.serverSortMode;
}

/** 把任意输入收敛到合法下载排序模式；非法值回到默认的创建时间 */
function readDownloadSortMode(value: unknown): DownloadSortMode {
  return value === "filename" || value === "title" || value === "createdAt" || value === "updatedAt"
    ? value
    : DEFAULT_PREFS.downloadSortMode;
}

/** 把任意输入收敛到合法回收站排序模式；非法值回到默认的创建时间 */
function readRecycleSortMode(value: unknown): RecycleSortMode {
  return value === "filename" || value === "title" || value === "createdAt" || value === "updatedAt"
    ? value
    : DEFAULT_PREFS.recycleSortMode;
}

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

/**
 * 默认值变更的一次性迁移。
 *
 * <p>老存档里存着上一版默认值，直接沿用会让新默认看起来没生效；
 * 因此第一次读到旧值时强制按新默认处理，并把修正后的偏好写回存档，
 * 之后就完全尊重用户在设置页里的显式选择。
 *
 * @param key 迁移标记的 localStorage key
 * @param saved 存档里的值
 * @param fallback 新默认值
 * @returns 生效值，以及本次是否发生了迁移（需要回写存档）
 */
function migrateOnce(
  key: string,
  saved: unknown,
  fallback: boolean,
): { value: boolean; migrated: boolean } {
  if (typeof saved !== "boolean") return { value: fallback, migrated: false };
  try {
    if (localStorage.getItem(key) === "1") return { value: saved, migrated: false };
    localStorage.setItem(key, "1");
  } catch {
    // 存储不可用（隐私模式/配额满）：本次按新默认值处理
  }
  return { value: fallback, migrated: true };
}

/**
 * 默认值变更的一次性迁移（非布尔值）。
 *
 * <p>与 {@link migrateOnce} 同理：老存档里存着上一版默认值（例如快照排序的 updatedAt），
 * 首次升级时强制按新默认覆盖一次，之后完全尊重用户的选择。
 *
 * @param key      迁移标记的 localStorage key
 * @param saved    存档里的值
 * @param fallback 新默认值
 * @returns 生效值，以及本次是否发生了迁移（需要回写存档）
 */
function migrateOnceValue<T>(
  key: string,
  saved: unknown,
  fallback: T,
): { value: T; migrated: boolean } {
  if (saved === undefined) {
    // 全新安装没有旧值：标记视为已消费，避免之后用户显式选择又被下次启动覆盖
    try {
      localStorage.setItem(key, "1");
    } catch {
      // 存储不可用时忽略
    }
    return { value: fallback, migrated: false };
  }
  try {
    if (localStorage.getItem(key) === "1") return { value: saved as T, migrated: false };
    localStorage.setItem(key, "1");
  } catch {
    // 存储不可用（隐私模式/配额满）：本次按新默认值处理
  }
  return { value: fallback, migrated: true };
}

/**
 * 读取一组背景配置。
 *
 * @returns 类型与路径；路径为空时类型强制回落 none，避免残留一个指向空文件的背景
 */
function readBackground(kindRaw: unknown, pathRaw: unknown) {
  const path = typeof pathRaw === "string" ? pathRaw : "";
  const kind: BackgroundKind =
    kindRaw === "image" || kindRaw === "html" ? kindRaw : "none";
  return { kind: path ? kind : ("none" as BackgroundKind), path };
}

function read(): UiPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<UiPrefs> & {
      backgroundKind?: unknown;
      backgroundPath?: unknown;
    };
    // 旧版本只有一套背景，升级后并入浅色模式，深色模式保持未设置
    const legacy = readBackground(parsed.backgroundKind, parsed.backgroundPath);
    const light = readBackground(
      parsed.backgroundLightKind ?? legacy.kind,
      parsed.backgroundLightPath ?? legacy.path,
    );
    const dark = readBackground(parsed.backgroundDarkKind, parsed.backgroundDarkPath);
    const selection = migrateOnce(
      MIGRATION_FLAGS.showSelection,
      parsed.showSelection,
      DEFAULT_PREFS.showSelection,
    );
    const followSystem = migrateOnce(
      MIGRATION_FLAGS.followSystem,
      parsed.followSystem,
      DEFAULT_PREFS.followSystem,
    );
    const backgroundSplit = migrateOnce(
      MIGRATION_FLAGS.backgroundSplit,
      parsed.backgroundSplit,
      DEFAULT_PREFS.backgroundSplit,
    );
    // 快照排序默认值从「更新时间」改为「创建时间」：老存档只有一次机会被纠正
    const snapshotSortModeRaw = migrateOnceValue(
      MIGRATION_FLAGS.snapshotSort,
      parsed.snapshotSortMode,
      DEFAULT_PREFS.snapshotSortMode,
    );
    const prefs: UiPrefs = {
      showSelection: selection.value,
      modSortMode: readModSortMode(parsed.modSortMode),
      modSortAsc: readBoolean(parsed.modSortAsc, DEFAULT_PREFS.modSortAsc),
      snapshotSortMode: readSnapshotSortMode(snapshotSortModeRaw.value),
      snapshotSortAsc: readBoolean(
        snapshotSortModeRaw.migrated ? DEFAULT_PREFS.snapshotSortAsc : parsed.snapshotSortAsc,
        DEFAULT_PREFS.snapshotSortAsc,
      ),
      serverSortMode: readServerSortMode(parsed.serverSortMode),
      serverSortAsc: readBoolean(parsed.serverSortAsc, DEFAULT_PREFS.serverSortAsc),
      downloadSortMode: readDownloadSortMode(parsed.downloadSortMode),
      downloadSortAsc: readBoolean(parsed.downloadSortAsc, DEFAULT_PREFS.downloadSortAsc),
      recycleSortMode: readRecycleSortMode(parsed.recycleSortMode),
      recycleSortAsc: readBoolean(parsed.recycleSortAsc, DEFAULT_PREFS.recycleSortAsc),
      navPosition:
        parsed.navPosition === "top" || parsed.navPosition === "left"
          ? parsed.navPosition
          : DEFAULT_PREFS.navPosition,
      motionMode: readMotionMode(parsed.motionMode),
      followSystem: followSystem.value,
      lightTheme:
        typeof parsed.lightTheme === "string" && parsed.lightTheme
          ? parsed.lightTheme
          : DEFAULT_PREFS.lightTheme,
      darkTheme:
        typeof parsed.darkTheme === "string" && parsed.darkTheme
          ? parsed.darkTheme
          : DEFAULT_PREFS.darkTheme,
      glassLevel: clampGlassLevel(parsed.glassLevel),
      backgroundSplit: backgroundSplit.value,
      backgroundLightKind: light.kind,
      backgroundLightPath: light.path,
      backgroundDarkKind: dark.kind,
      backgroundDarkPath: dark.path,
      backgroundDim: clampBackgroundDim(parsed.backgroundDim),
      backgroundBlur: clampBackgroundBlur(parsed.backgroundBlur),
      deleteDownloadRecord:
        typeof parsed.deleteDownloadRecord === "boolean"
          ? parsed.deleteDownloadRecord
          : DEFAULT_PREFS.deleteDownloadRecord,
    };
    // 迁移时把修正后的值写回存档，避免每次启动都靠标记重新纠正
    if (
      selection.migrated ||
      followSystem.migrated ||
      backgroundSplit.migrated ||
      snapshotSortModeRaw.migrated
    ) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
      } catch {
        // 写不进去也不影响本次会话
      }
    }
    return prefs;
  } catch {
    // 存储损坏时回到默认值，不影响启动
    return DEFAULT_PREFS;
  }
}

// 快照必须是稳定引用，否则 useSyncExternalStore 会认为每帧都在变化
let current: UiPrefs = read();
// 在 React 首次渲染前把动画策略写到 <html>，避免先按系统偏好闪一下
setMotionMode(current.motionMode);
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
  if (patch.motionMode) {
    setMotionMode(patch.motionMode);
  }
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
