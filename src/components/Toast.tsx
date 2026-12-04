import { useEffect } from "react";
import { Icon, type IconName } from "./Icon";
import { cx } from "../lib/cx";
import { useUiPrefs } from "../lib/uiPrefs";

export type ToastTone = "success" | "error" | "info" | "progress";

/** 一条提示：id 用于重播入场动画，同样的文案再次触发也会重新弹出 */
export interface ToastPayload {
  id: number;
  text: string;
}

/** 需要常驻、不能自动消失的提示（比如后端连不上） */
const PERSISTENT_PATTERN = /无法连接|请检查 Java/;

/**
 * 按文案推断提示语气。
 *
 * 现有各面板只传一句话，不区分类型，这里用关键词兜底，
 * 避免为了一个 toast 把 onNotify 的签名扩散到所有组件。
 */
export function toastTone(text: string): ToastTone {
  if (/失败|错误|出错|无法|不可用|非法|不能|不支持/.test(text)) {
    return "error";
  }
  if (/完成|已保存|已删除|已启用|已禁用|已创建|已改名|已安装|已导入|已还原|已调起|已请求|已取消/.test(text)) {
    return "success";
  }
  if (/正在|中…|中\.\.\./.test(text)) {
    return "progress";
  }
  return "info";
}

const TONE_ICON: Record<ToastTone, IconName> = {
  success: "check",
  error: "alert",
  info: "sparkle",
  progress: "clock",
};

/** 语气对应的图标底色，只用极淡的色块区分，不做整条染色 */
const TONE_TINT: Record<ToastTone, string> = {
  success: "text-[var(--ok)] border-[color-mix(in_srgb,var(--ok)_30%,transparent)] bg-[color-mix(in_srgb,var(--ok)_12%,transparent)]",
  error: "text-[var(--danger)] border-[color-mix(in_srgb,var(--danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--danger)_12%,transparent)]",
  info: "text-[var(--accent)] border-[color-mix(in_srgb,var(--accent)_30%,transparent)] bg-[var(--accent-soft)]",
  progress: "text-[var(--warn)] border-[color-mix(in_srgb,var(--warn)_30%,transparent)] bg-[color-mix(in_srgb,var(--warn)_12%,transparent)]",
};

interface Props {
  toast: ToastPayload | null;
  onDismiss: () => void;
  /** 默认停留时间（毫秒） */
  duration?: number;
}

/**
 * 顶部居中的毛玻璃胶囊提示。
 *
 * <p>只做淡入 + 轻微位移，底部细线表示剩余停留时间；
 * 错误与常驻消息停留更久，常驻消息需手动关闭。
 */
export function Toast({ toast, onDismiss, duration = 2800 }: Props) {
  const [prefs] = useUiPrefs();
  const navTop = prefs.navPosition === "top";
  const tone = toast ? toastTone(toast.text) : "info";
  const persistent = toast ? PERSISTENT_PATTERN.test(toast.text) : false;
  const delay = persistent ? 0 : tone === "error" ? duration + 1400 : tone === "progress" ? 4200 : duration;

  useEffect(() => {
    if (!toast || delay === 0) {
      return;
    }
    const timer = window.setTimeout(onDismiss, delay);
    return () => window.clearTimeout(timer);
  }, [toast, delay, onDismiss]);

  if (!toast) {
    return null;
  }

  return (
    <div
      className={cx(
        "pointer-events-none fixed inset-x-0 z-50 flex justify-center px-6",
        // 顶部导航时让开 52px 高的顶栏；左侧导航时让开 38px 的自绘标题栏，
        // 否则提示条会压在标题栏与内容区的交界处
        navTop ? "top-[72px]" : "top-[46px]",
      )}
      role="status"
      aria-live="polite"
    >
      <div
        key={toast.id}
        className="animate-toast-in pointer-events-auto relative flex max-w-[min(620px,90vw)] items-center gap-2.5 overflow-hidden rounded-full border border-line-strong bg-[var(--inset-2)] py-2 pr-2.5 pl-2.5 shadow-[var(--shadow-lg)]"
      >
        <span className={cx("grid h-6 w-6 shrink-0 place-items-center rounded-full border", TONE_TINT[tone])}>
          <Icon name={TONE_ICON[tone]} size={12} />
        </span>
        <span className="min-w-0 truncate text-[12.5px] text-ink">{toast.text}</span>
        <button
          className="grid h-5 w-5 shrink-0 place-items-center rounded-full text-faint transition-colors hover:bg-[var(--card-bg-soft)] hover:text-ink"
          onClick={onDismiss}
          aria-label="关闭提示"
        >
          <Icon name="close" size={10} />
        </button>
        {delay > 0 && (
          <span
            className="absolute bottom-0 left-0 h-[2px] bg-[var(--accent)] opacity-60"
            style={{
              animation: `toast-timer ${delay}ms linear forwards`,
              width: "100%",
              transformOrigin: "left",
            }}
          />
        )}
      </div>
    </div>
  );
}
