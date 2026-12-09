import { useSyncExternalStore } from "react";
import { getUpdateCheckResult, refreshUpdateCheck } from "../api";
import { RELEASES_URL } from "./appMeta";

/**
 * 版本检查。
 *
 * <p>真正的网络请求由 Java 后端发起：后端启动后在线程池里自动查一次 GitHub，
 * 前端只读取缓存结果，避免 WebView 直连 GitHub 受网络策略影响，
 * 也保证「自动检查」在软件未打开任何页面时就已经完成。
 *
 * <p>侧栏、顶栏、关于页三处共用本 store 的检查结果与红点状态。
 */

/** 检查结果：已是最新 / 有新版本 / 请求失败 */
export type UpdateCheckResult =
  | { status: "latest"; current: string }
  | {
      status: "newer";
      current: string;
      latest: string;
      /** Release 页面地址：没有安装包时的兜底入口 */
      url: string;
      /** 安装包文件名；Release 未上传时为 null */
      assetName: string | null;
      /** 安装包下载直链；Release 未上传时为 null */
      assetUrl: string | null;
      /** 安装包字节数；未知时为 null */
      assetSize: number | null;
      /** Release 说明正文（Markdown 原文） */
      notes: string | null;
      /** Release 发布时间（ISO-8601） */
      publishedAt: string | null;
    }
  | { status: "error"; message: string };

/** 已发现的新版本号；存在即代表界面要标红点 */
const LATEST_KEY = "l4d2-mod-tool:update-latest";

function readLatest(): string | null {
  try {
    return localStorage.getItem(LATEST_KEY);
  } catch {
    return null;
  }
}

let latestVersion: string | null = readLatest();
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): string | null {
  return latestVersion;
}

/** 记录 / 清除已发现的新版本；侧栏与关于页通过 hook 同步红点 */
export function setLatestVersion(version: string | null): void {
  if (latestVersion === version) return;
  latestVersion = version;
  try {
    if (version) localStorage.setItem(LATEST_KEY, version);
    else localStorage.removeItem(LATEST_KEY);
  } catch {
    // 存储不可用时只在本次会话生效
  }
  emit();
}

/** 版本比较：把 v1.2.3 拆成数字段，返回 latest 是否比 current 新 */
export function isNewer(latest: string, current: string): boolean {
  const parse = (value: string) =>
    value.replace(/^v/i, "").split(".").map((part) => Number.parseInt(part, 10) || 0);
  const a = parse(latest);
  const b = parse(current);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const left = a[i] ?? 0;
    const right = b[i] ?? 0;
    if (left !== right) return left > right;
  }
  return false;
}

/**
 * 是否需要在版本号旁标红点。
 *
 * <p>存档里记的是一个具体版本号而不是布尔值：应用升级后当前版本追平，
 * 判断结果自动变回 false，红点不会残留。
 */
export function useUpdateNotice(current: string): boolean {
  const latest = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return latest !== null && isNewer(latest, current);
}

/**
 * 把后端检查结果同步到红点状态。
 *
 * <p>只有拿到明确版本号时才更新标记：error / pending 一律保持原状，
 * 避免网络抖动把已发现的新版本红点误清掉。
 *
 * @param current 当前应用版本
 * @returns 本次结果；pending 时返回 null（调用方可继续等待）
 */
function applyBackendResult(
  current: string,
  data: Awaited<ReturnType<typeof getUpdateCheckResult>>,
): UpdateCheckResult | null {
  if (data.state === "ok" && data.latestVersion) {
    if (isNewer(data.latestVersion, current)) {
      setLatestVersion(data.latestVersion);
      return {
        status: "newer",
        current,
        latest: data.latestVersion,
        url: data.releaseUrl ?? RELEASES_URL,
        assetName: data.assetName,
        assetUrl: data.assetUrl,
        assetSize: data.assetSize,
        notes: data.notes,
        publishedAt: data.publishedAt,
      };
    }
    setLatestVersion(null);
    return { status: "latest", current };
  }
  if (data.state === "error") {
    return { status: "error", message: data.message ?? "检查更新失败" };
  }
  return null;
}

/**
 * 读取后端已经跑完的检查结果，尚未完成时按间隔轮询。
 *
 * <p>软件启动时调用一次即可：后端在线程池里查 GitHub，最坏情况（超时）约 8 秒，
 * 这里最多等 20 秒，仍无结果就静默放弃 —— 用户还能手动点刷新。
 *
 * @param current 当前应用版本
 * @param onSettled 拿到最终结果时回调一次，用于页面提示；无结果时不回调
 */
export async function syncStartupCheck(
  current: string,
  onSettled?: (result: UpdateCheckResult) => void,
): Promise<void> {
  const MAX_ATTEMPTS = 25;
  const INTERVAL_MS = 800;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    try {
      const data = await getUpdateCheckResult();
      const result = applyBackendResult(current, data);
      if (result) {
        onSettled?.(result);
        return;
      }
    } catch {
      // 后端还没起来：继续等，不打断
    }
    await new Promise((resolve) => window.setTimeout(resolve, INTERVAL_MS));
  }
}

/**
 * 让后端立即重新检查一次。
 *
 * <p>若后端启动时的自动检查仍在进行，refresh 会立即返回 pending；此时改为轮询结果，
 * 避免按钮刚点就提示失败。
 *
 * @param current 当前应用版本
 * @returns 检查结果；请求本身失败时折算成 error，由调用方决定如何提示
 */
export async function checkForUpdate(current: string): Promise<UpdateCheckResult> {
  try {
    const data = await refreshUpdateCheck();
    let result = applyBackendResult(current, data);
    for (let attempt = 0; !result && attempt < 12; attempt += 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 800));
      result = applyBackendResult(current, await getUpdateCheckResult());
    }
    return result ?? { status: "error", message: "检查超时，请稍后再试" };
  } catch (e) {
    return { status: "error", message: e instanceof Error ? e.message : String(e) };
  }
}
