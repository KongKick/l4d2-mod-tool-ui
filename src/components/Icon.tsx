/**
 * 线性图标集合。
 *
 * 统一使用 24×24 视窗、1.6 描边、圆角端点，颜色继承 currentColor，
 * 避免各组件各自内联 svg 导致线条粗细不一致。
 */

export type IconName =
  | "grid"
  | "layers"
  | "server"
  | "download"
  | "alert"
  | "wrench"
  | "folder"
  | "settings"
  | "palette"
  | "search"
  | "refresh"
  | "import"
  | "tag"
  | "check"
  | "power"
  | "trash"
  | "plus"
  | "minus"
  | "close"
  | "maximize"
  | "restore"
  | "chevron"
  | "clock"
  | "shield"
  | "sparkle"
  | "info"
  | "image"
  | "external"
  | "more"
  | "hash"
  | "edit"
  | "code"
  | "eye"
  | "eyeOff"
  | "share"
  | "box"
  | "database"
  | "downloads"
  | "sort"
  | "copy"
  | "globe"
  | "storefront";

interface Props {
  name: IconName;
  size?: number;
  className?: string;
}

const PATHS: Record<IconName, string> = {
  grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  layers: "M12 3 3.5 7.5 12 12l8.5-4.5zM3.5 12.5 12 17l8.5-4.5M3.5 17 12 21.5 20.5 17",
  server: "M4 5h16v5H4zM4 14h16v5H4zM7.5 7.5h.01M7.5 16.5h.01",
  download: "M12 4v10m0 0 4-4m-4 4-4-4M4.5 18.5h15",
  alert: "M12 4.5 3.5 19h17zM12 10v4m0 2.5h.01",
  wrench: "M15.5 4.5a4.5 4.5 0 1 0 4 6.6L21 9.6l-2.4-2.4-1.5 1.5a4.5 4.5 0 0 0-1.6-4.2zM12.3 11.7 4 20l1.5 1.5 8.3-8.3",
  folder: "M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2.2h8.5A1.5 1.5 0 0 1 21 9.7v8.3a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18z",
  settings:
    "M21 4H14M10 4H3M14 2v4M21 12H12M8 12H3M8 10v4M21 20H16M12 20H3M16 18v4",
  palette:
    "M12 20.5a8.5 8.5 0 1 1 8.5-8.5c0 2-1.6 2.8-3 2.8h-1.4a2 2 0 0 0-1.7 3c.4.7 0 1.4-.9 1.4zM8.2 9.6h.01M11 7.2h.01M14.4 8h.01M7 13h.01",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-3.6-3.6",
  refresh: "M20 11a8 8 0 1 0-2.6 6M20 5v6h-6",
  import: "M12 19V8m0 0 4 4m-4-4-4 4M4.5 4.5h15",
  tag: "M4.5 10.8V5.3a.8.8 0 0 1 .8-.8h5.5c.2 0 .4.1.6.3l8 8a.8.8 0 0 1 0 1.2l-5.3 5.3a.8.8 0 0 1-1.2 0l-8-8a.8.8 0 0 1-.4-.5zM8.4 8.4h.01",
  check: "M5 12.5l4.5 4.5L19 7.5",
  power: "M12 4v7M7.5 6.8a7 7 0 1 0 9 0",
  trash: "M4.5 7h15M9.5 7V4.8h5V7M6.5 7l.9 12.2h9.2L17.5 7M10.5 10.5v6M13.5 10.5v6",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  close: "M6 6l12 12M18 6 6 18",
  maximize: "M9 4H4v5M15 4h5v5M20 15v5h-5M4 15v5h5",
  restore: "M9 4v5H4M15 4v5h5M20 15h-5v5M4 15h5v5",
  chevron: "M9 6l6 6-6 6",
  clock: "M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM12 7.8V12l3 1.8",
  shield: "M12 3.5l7 3v5.3c0 4-3 7-7 8.7-4-1.7-7-4.7-7-8.7V6.5zM9 12l2.2 2.2L15.5 10",
  sparkle: "M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9zM18.5 15.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z",
  info: "M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM12 11v5.5M12 7.6h.01",
  image: "M4.5 5.5h15a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1zM4 15.5l4.2-4.2a1 1 0 0 1 1.4 0l3.1 3.1M13.5 13l2.3-2.3a1 1 0 0 1 1.4 0l3 3M9 9.6h.01",
  external: "M14 4h6v6M20 4l-9 9M18 13.5V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5.5",
  more: "M6 12h.01M12 12h.01M18 12h.01",
  hash: "M9.5 4 7.5 20M16.5 4l-2 16M4.5 9h15M3.5 15h15",
  sort: "M4 6.5h13M4 12h9M4 17.5h5M18 9v8m0 0 2.5-2.5M18 17l-2.5-2.5",
  edit: "M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3zM13.5 6.5l3 3",
  code: "M8.5 7 4 12l4.5 5M15.5 7l4.5 5-4.5 5M13.5 4l-3 16",
  eye: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  eyeOff:
    "M4 4l16 16M10.6 6.1A9.7 9.7 0 0 1 12 6c6 0 9.5 6 9.5 6a16 16 0 0 1-3 3.4M6.3 7.7A16 16 0 0 0 2.5 12S6 18 12 18c1.6 0 3-.4 4.3-1.1M9.9 9.9a3 3 0 0 0 4.2 4.2",
  database:
    "M12 3.5c4.1 0 7.5 1.2 7.5 2.8S16.1 9 12 9 4.5 7.8 4.5 6.3 7.9 3.5 12 3.5zM4.5 6.3v11.4c0 1.6 3.4 2.8 7.5 2.8s7.5-1.2 7.5-2.8V6.3M4.5 12c0 1.6 3.4 2.8 7.5 2.8s7.5-1.2 7.5-2.8",
  share: "M9 15l6-6M8.5 13.5 4.9 17.1a2 2 0 1 1-2.8-2.8L5.7 10.7a4 4 0 0 1 0-5.7l.4-.4a4 4 0 0 1 5.7 0M15.5 10.5l3.6-3.6a2 2 0 1 1 2.8 2.8l-3.6 3.6a4 4 0 0 1 0 5.7l-.4.4a4 4 0 0 1-5.7 0",
  box: "M12 3 3.5 7.5v9L12 21l8.5-4.5v-9zM3.5 7.5 12 12l8.5-4.5M12 12v9",
  downloads:
    "M12 3.5v9m0 0 3.5-3.5M12 12.5 8.5 9M4.5 15.5v2.5a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-2.5",
  copy: "M9 9V6a1.5 1.5 0 0 1 1.5-1.5H19A1.5 1.5 0 0 1 20.5 6v8.5A1.5 1.5 0 0 1 19 16h-3M5 9.5h8.5A1.5 1.5 0 0 1 15 11v8.5A1.5 1.5 0 0 1 13.5 21H5a1.5 1.5 0 0 1-1.5-1.5V11A1.5 1.5 0 0 1 5 9.5z",
  globe:
    "M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM3.8 9h16.4M3.8 15h16.4M12 3.5c2.1 2.3 3.2 5.2 3.2 8.5s-1.1 6.2-3.2 8.5c-2.1-2.3-3.2-5.2-3.2-8.5S9.9 5.8 12 3.5z",
  storefront:
    "M4 9.5V19a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V9.5M3 9.5 4.3 5.6a1 1 0 0 1 .9-.6h13.6a1 1 0 0 1 .9.6L21 9.5M3 9.5a2.25 2.25 0 0 0 4.5 0 2.25 2.25 0 0 0 4.5 0 2.25 2.25 0 0 0 4.5 0 2.25 2.25 0 0 0 4.5 0M9.5 20v-4.2a1.4 1.4 0 0 1 1.4-1.4h2.2a1.4 1.4 0 0 1 1.4 1.4V20",
};

/**
 * 渲染一个线性图标。
 *
 * @param props 图标名、尺寸与额外 class
 * @returns 内联 svg
 */
export function Icon({ name, size = 16, className }: Props) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === "more" ? 3 : 1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
