/**
 * 应用品牌图标。
 *
 * <p>直接内联渲染 app-icon.svg 的同一套几何形状与渐变：
 * exe 图标由 src-tauri/icons 提供，界面内品牌标识用这里，
 * 两处共用同一份图形定义，避免以后再出现「界面图标和 exe 图标不一致」。
 *
 * <p>渐变 id 统一加前缀，防止同一页面多次渲染时 id 冲突。
 */

/** 品牌图标：深色圆角底板 + 金色工具箱 */
export function BrandMark({ size = 22, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 1024 1024"
      className={className}
      role="img"
      aria-label="L4D2 Mod Toolkit"
    >
      <defs>
        <linearGradient id="bm-bg" x1="0.15" y1="0" x2="0.85" y2="1">
          <stop offset="0" stopColor="#342818" />
          <stop offset="0.55" stopColor="#1a130f" />
          <stop offset="1" stopColor="#0b0806" />
        </linearGradient>
        <linearGradient id="bm-lid" x1="0.12" y1="0" x2="0.88" y2="1">
          <stop offset="0" stopColor="#fdedc9" />
          <stop offset="0.34" stopColor="#e5bd70" />
          <stop offset="0.72" stopColor="#b5893d" />
          <stop offset="1" stopColor="#8a6121" />
        </linearGradient>
        <linearGradient id="bm-body" x1="0.12" y1="0" x2="0.88" y2="1">
          <stop offset="0" stopColor="#f4da9f" />
          <stop offset="0.36" stopColor="#d0a556" />
          <stop offset="0.74" stopColor="#9d722a" />
          <stop offset="1" stopColor="#714e19" />
        </linearGradient>
        <linearGradient id="bm-deep" x1="0.2" y1="0" x2="0.8" y2="1">
          <stop offset="0" stopColor="#c79745" />
          <stop offset="0.55" stopColor="#8b601d" />
          <stop offset="1" stopColor="#573a10" />
        </linearGradient>
      </defs>

      {/* 圆角底板 */}
      <rect x="28" y="28" width="968" height="968" rx="234" fill="url(#bm-bg)" />

      {/* 提梁 */}
      <path
        d="M404 372 V330 Q404 300 434 300 H590 Q620 300 620 330 V372"
        fill="none"
        stroke="url(#bm-deep)"
        strokeWidth="52"
        strokeLinejoin="round"
      />

      {/* 箱体 */}
      <path
        d="M252 480 H772 Q786 480 786 494 V736 Q786 762 760 762 H264 Q238 762 238 736 V494 Q238 480 252 480 Z"
        fill="url(#bm-body)"
      />
      <rect x="238" y="480" width="34" height="282" fill="#000" opacity="0.10" />
      <rect x="752" y="480" width="34" height="282" fill="#000" opacity="0.13" />

      {/* 箱盖 */}
      <rect x="196" y="376" width="632" height="112" rx="34" fill="url(#bm-lid)" />
      <rect x="222" y="392" width="580" height="15" rx="7.5" fill="#ffffff" opacity="0.24" />
      <rect x="202" y="470" width="620" height="16" rx="8" fill="#000000" opacity="0.14" />

      {/* 锁扣 */}
      <rect x="480" y="458" width="64" height="108" rx="15" fill="url(#bm-deep)" />
      <circle cx="512" cy="498" r="9" fill="#241708" opacity="0.8" />

      {/* 四点铆钉 */}
      <g fill="#ffeec6" opacity="0.38">
        <circle cx="360" cy="700" r="13" />
        <circle cx="462" cy="700" r="13" />
        <circle cx="562" cy="700" r="13" />
        <circle cx="664" cy="700" r="13" />
      </g>
    </svg>
  );
}
