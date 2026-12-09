import pkg from "../../package.json";

/**
 * 应用元信息。
 *
 * <p>版本号直接取自 package.json，避免侧栏、关于页、安装包三处各写一份后不同步。
 * 仓库地址与协议在这里集中声明，关于页和侧栏共同引用。
 */

/** 当前应用版本（与 package.json / tauri.conf.json 保持一致） */
export const APP_VERSION: string = pkg.version;

/** 应用名称 */
export const APP_NAME = "L4D2 Mod 工具箱";

/** 应用副标题 */
export const APP_TAGLINE = "面向 Left 4 Dead 2 的 Mod 管理工具箱";

/** 作者 */
export const APP_AUTHOR = "KongKick";

/** 开源协议 */
export const APP_LICENSE = "GPL-3.0";

/** 界面仓库 */
export const REPO_UI = "https://github.com/KongKick/l4d2-mod-tool-ui";

/** 后端仓库 */
export const REPO_BACKEND = "https://github.com/KongKick/l4d2_mod_tool";

/** 问题反馈地址 */
export const ISSUES_URL = `${REPO_UI}/issues`;

/** Releases 页面：该版本没有安装包时作为手动下载入口 */
export const RELEASES_URL = `${REPO_UI}/releases`;

/** 开源协议正文 */
export const LICENSE_URL = `${REPO_UI}/blob/main/LICENSE`;
