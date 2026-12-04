import { useState } from "react";
import { GlassButton } from "./GlassButton";
import { Modal, ModalField, Segmented } from "./ui";

export type BatchPrimaryMode = "keep" | "set";
export type BatchSecondaryMode = "keep" | "append" | "set";

interface Props {
  count: number;
  primaryOptions: string[];
  busy: boolean;
  onClose: () => void;
  onSubmit: (
    primaryMode: BatchPrimaryMode,
    primaryTag: string,
    secondaryMode: BatchSecondaryMode,
    secondaryTags: string[],
  ) => void;
}

/**
 * 批量设置标签弹窗。
 *
 * <p>一级标签只支持「保持 / 统一设为某一类」；二级标签支持「保持 / 追加 / 覆盖」，
 * 与单条编辑共用同一套标签索引写入接口，不修改文件名。
 */
export function BatchTagDialog({ count, primaryOptions, busy, onClose, onSubmit }: Props) {
  const [primaryMode, setPrimaryMode] = useState<BatchPrimaryMode>("keep");
  const [primaryTag, setPrimaryTag] = useState(primaryOptions[0] ?? "");
  const [secondaryMode, setSecondaryMode] = useState<BatchSecondaryMode>("keep");
  const [secondaryText, setSecondaryText] = useState("");

  const parsedTags = secondaryText
    .split(/[\s,，+]+/)
    .map((tag) => tag.trim())
    .filter((tag) => tag !== "");

  const noChange = primaryMode === "keep" && secondaryMode === "keep";
  const canSubmit = !busy && !noChange && (secondaryMode === "keep" || parsedTags.length > 0);

  return (
    <Modal
      title="批量设置标签"
      subtitle={`将对选中的 ${count} 个 Mod 生效`}
      size="sm"
      onClose={() => !busy && onClose()}
      dismissable={!busy}
      footer={
        <>
          <GlassButton size="sm" variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </GlassButton>
          <GlassButton
            size="sm"
            variant="primary"
            disabled={!canSubmit}
            onClick={() => onSubmit(primaryMode, primaryTag, secondaryMode, parsedTags)}
          >
            {busy ? "应用中…" : "应用"}
          </GlassButton>
        </>
      }
    >
      <ModalField label="一级标签">
        <div className="flex flex-col gap-2">
          <Segmented
            value={primaryMode}
            onChange={setPrimaryMode}
            options={[
              { value: "keep", label: "保持原样" },
              { value: "set", label: "统一设置" },
            ]}
          />
          {primaryMode === "set" && (
            <select
              className="field"
              value={primaryTag}
              onChange={(event) => setPrimaryTag(event.currentTarget.value)}
            >
              {primaryOptions.map((tag) => (
                <option key={tag} value={tag}>
                  {tag}
                </option>
              ))}
            </select>
          )}
        </div>
      </ModalField>

      <ModalField label="二级标签" hint="多个用空格分隔，如：Ellis 写实包">
        <div className="flex flex-col gap-2">
          <Segmented
            value={secondaryMode}
            onChange={setSecondaryMode}
            options={[
              { value: "keep", label: "保持原样" },
              { value: "append", label: "追加" },
              { value: "set", label: "覆盖" },
            ]}
          />
          {secondaryMode !== "keep" && (
            <input
              className="field"
              value={secondaryText}
              placeholder="Ellis 写实包"
              onChange={(event) => setSecondaryText(event.currentTarget.value)}
            />
          )}
        </div>
      </ModalField>

      <p className="rounded-[10px] border border-line bg-[var(--card-bg-soft)] px-3 py-2 text-[11px] leading-relaxed text-faint">
        标签保存在本地数据库，不会修改文件名；「追加」保留原有标签并去重，「覆盖」用输入内容替换。
      </p>
    </Modal>
  );
}
