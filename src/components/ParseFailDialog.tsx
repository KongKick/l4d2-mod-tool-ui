import { formatSize, type ModInfo } from "../api";
import { GlassButton } from "./GlassButton";
import { Modal } from "./ui";

interface Props {
  mod: ModInfo;
  onClose: () => void;
}

/**
 * VPK 解析失败原因弹窗。
 *
 * <p>列表只显示一个「解析失败」徽章，具体报错（魔数/版本非法、目录树越界、IO 异常等）
 * 放在弹窗里展示，避免长文本把「文件数」列撑开。
 *
 * <p>失败原因来自后端 mod_meta 缓存的 parse_error 字段；缓存缺失时给出兜底说明。
 */
export function ParseFailDialog({ mod, onClose }: Props) {
  const reason = (mod.parseError ?? "").trim();

  return (
    <Modal
      title="解析失败"
      subtitle={mod.fileName}
      size="sm"
      onClose={onClose}
      footer={
        <GlassButton size="sm" variant="primary" onClick={onClose}>
          知道了
        </GlassButton>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex gap-3">
          <span className="tile mt-0.5 h-9 w-9 shrink-0 text-[var(--warn)]">
            <svg
              width={17}
              height={17}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.6}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 4.5 3.5 19h17zM12 10v4m0 2.5h.01" />
            </svg>
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[12.5px] leading-relaxed text-dim">
              这个 VPK 无法按标准格式读取，文件数、标签与元数据都无法获取。
            </p>
          </div>
        </div>

        {/* 失败原因用等宽字体，报错里的偏移量/魔数更易读 */}
        <div className="rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-3 py-2.5">
          <p className="mb-1 text-[10px] font-semibold tracking-[0.08em] text-faint uppercase">
            失败原因
          </p>
          <p className="font-mono text-[11.5px] leading-relaxed break-words whitespace-pre-wrap text-ink">
            {reason === "" ? "后端未记录具体原因，可能是读取时文件被占用或已损坏。" : reason}
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div className="min-w-0">
            <p className="text-[10px] tracking-[0.08em] text-faint uppercase">文件大小</p>
            <p className="truncate font-mono text-[12px] text-ink">{formatSize(mod.sizeBytes)}</p>
          </div>
          <div className="min-w-0">
            <p className="text-[10px] tracking-[0.08em] text-faint uppercase">归属</p>
            <p className="truncate text-[12px] text-ink">
              {mod.location === "workshop" ? "创意工坊" : "本地"}
            </p>
          </div>
        </div>

        <div className="min-w-0">
          <p className="text-[10px] tracking-[0.08em] text-faint uppercase">完整路径</p>
          <p className="font-mono text-[11px] leading-relaxed break-all text-faint">{mod.filePath}</p>
        </div>

        <p className="rounded-[10px] border border-line bg-[var(--card-bg-soft)] px-3 py-2 text-[11px] leading-relaxed text-faint">
          常见原因：文件下载不完整、被其他程序占用、扩展名与实际格式不符（如把 .zip 改成 .vpk）。
          重新下载或重新导入通常可以修复。
        </p>
      </div>
    </Modal>
  );
}
