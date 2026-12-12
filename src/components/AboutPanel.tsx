import { useState } from "react";
import { BrandMark } from "./BrandMark";
import { Icon } from "./Icon";
import { GlassButton } from "./GlassButton";
import { Panel } from "./ui";
import {
  APP_AUTHOR,
  APP_LICENSE,
  APP_TAGLINE,
  APP_VERSION,
  ISSUES_URL,
  LICENSE_URL,
  REPO_BACKEND,
  REPO_UI,
} from "../lib/appMeta";
import { checkForUpdate, useUpdateNotice } from "../lib/updateCheck";
import { openExternal } from "../lib/openExternal";
import { cx } from "../lib/cx";
import type { NewerUpdate } from "./Sidebar";

interface Props {
  onNotify: (msg: string) => void;
  /** 发现新版本：交给外层弹出更新弹窗（应用内下载 + 安装） */
  onUpdateFound: (result: NewerUpdate) => void;
}

export function AboutPanel({ onNotify, onUpdateFound }: Props) {
  const [checking, setChecking] = useState(false);
  const hasUpdate = useUpdateNotice(APP_VERSION);

  /** 检查更新：有新版本时打开更新弹窗，全程不打开浏览器 */
  async function checkUpdate() {
    setChecking(true);
    try {
      const result = await checkForUpdate(APP_VERSION);
      if (result.status === "newer") {
        onNotify(`发现新版本 ${result.latest}（当前 ${result.current}）`);
        onUpdateFound(result);
      } else if (result.status === "latest") {
        onNotify(`已是最新版本（${result.current}）`);
      } else {
        onNotify("检查更新失败：" + result.message);
      }
    } finally {
      setChecking(false);
    }
  }

  return (
    /*
     * 不再单独渲染 PanelHeader：外层页面标题已经是「关于」，
     * 版本号在下方的「项目信息」里也有，重复一遍只是占高度。
     */
    <Panel className="h-full">
      <div className="min-h-0 flex-1 overflow-y-auto p-4 pt-5">
        <div className="mx-auto flex w-full max-w-[880px] flex-col gap-3.5">
          {/* 品牌区：与侧栏同源的图标，纵向排布突出产品身份 */}
          <section className="glass-soft flex items-center gap-4 px-5 py-4">
            <BrandMark size={52} className="shrink-0" />
            <div className="min-w-0">
              <p className="text-[10.5px] font-semibold tracking-[0.16em] text-[var(--accent)] uppercase">
                Left 4 Dead 2 Toolbox
              </p>
              <h2 className="mt-0.5 truncate font-display text-[19px] leading-tight font-semibold text-ink">
                L4D2 Mod 工具箱
              </h2>
              <p className="mt-1 text-[11.5px] leading-relaxed text-dim">{APP_TAGLINE}</p>
            </div>
          </section>

          <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
            {/* 项目信息 */}
            <section className="glass-soft flex flex-col gap-3 px-4 py-3.5">
              <p className="text-[12.5px] font-semibold text-ink">项目信息</p>
              <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2.5">
                <dt className="text-[11px] text-faint">作者</dt>
                <dd className="text-[11.5px] text-dim">{APP_AUTHOR}</dd>

                <dt className="text-[11px] text-faint">开源协议</dt>
                <dd className="text-[11.5px] text-dim">{APP_LICENSE}</dd>

                <dt className="text-[11px] text-faint">界面仓库</dt>
                <dd className="min-w-0">
                  <button
                    className="block max-w-full truncate text-left text-[11.5px] text-[var(--accent)] hover:underline"
                    onClick={() => void openExternal(REPO_UI)}
                    title={REPO_UI}
                  >
                    KongKick/l4d2-mod-tool-ui
                  </button>
                </dd>

                <dt className="text-[11px] text-faint">后端仓库</dt>
                <dd className="min-w-0">
                  <button
                    className="block max-w-full truncate text-left text-[11.5px] text-[var(--accent)] hover:underline"
                    onClick={() => void openExternal(REPO_BACKEND)}
                    title={REPO_BACKEND}
                  >
                    KongKick/l4d2_mod_tool
                  </button>
                </dd>

                <dt className="text-[11px] text-faint">当前版本</dt>
                <dd className="flex items-center gap-1.5">
                  <span className="relative font-mono text-[11.5px] text-ink">
                    v{APP_VERSION}
                    {hasUpdate && <span className="update-dot" title="发现新版本" />}
                  </span>
                  <button
                    className={cx(
                      "grid h-4 w-4 place-items-center rounded-[4px] text-faint transition-colors",
                      "hover:bg-[var(--card-bg-soft)] hover:text-[var(--accent)]",
                      checking && "pointer-events-none",
                    )}
                    onClick={() => void checkUpdate()}
                    title={checking ? "正在检查更新…" : "检查更新"}
                    aria-label="检查更新"
                    disabled={checking}
                  >
                    <Icon name="refresh" size={11} className={checking ? "animate-spin" : undefined} />
                  </button>
                </dd>
              </dl>
            </section>

            {/* 常用入口 */}
            <section className="glass-soft flex flex-col gap-2.5 px-4 py-3.5">
              <p className="text-[12.5px] font-semibold text-ink">操作</p>
              <div className="grid grid-cols-2 gap-2">
                <GlassButton size="sm" onClick={() => void openExternal(REPO_UI)}>
                  <Icon name="external" size={13} />
                  界面仓库
                </GlassButton>
                <GlassButton size="sm" onClick={() => void openExternal(REPO_BACKEND)}>
                  <Icon name="external" size={13} />
                  后端仓库
                </GlassButton>
                <GlassButton size="sm" onClick={() => void openExternal(LICENSE_URL)}>
                  <Icon name="shield" size={13} />
                  开源协议
                </GlassButton>
                <GlassButton size="sm" onClick={() => void openExternal(ISSUES_URL)}>
                  <Icon name="info" size={13} />
                  问题反馈
                </GlassButton>
              </div>
              <GlassButton
                size="sm"
                variant="primary"
                onClick={checkUpdate}
                disabled={checking}
                className="mt-0.5 w-full"
              >
                <Icon name="refresh" size={13} className={checking ? "animate-spin" : undefined} />
                {checking ? "检查中…" : "检查更新"}
              </GlassButton>
              <p className="text-[10.5px] leading-relaxed text-faint">
                更新通过 GitHub Releases 获取，发现新版本后可在软件内直接下载并安装，无需打开浏览器。
              </p>
            </section>
          </div>

          <p className="px-1 text-[10.5px] leading-relaxed text-faint">
            本工具不附带任何游戏本体或 Mod 内容，全部操作仅作用于本地游戏目录中的 addons 目录。Mod 版权归原作者所有。
          </p>
        </div>
      </div>
    </Panel>
  );
}
