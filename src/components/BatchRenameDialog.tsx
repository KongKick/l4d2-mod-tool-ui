import { useMemo, useState } from "react";
import { GlassButton } from "./GlassButton";
import { Icon } from "./Icon";
import { Modal, ModalField, Segmented } from "./ui";
import { cx } from "../lib/cx";

export type BatchRenameMode = "append" | "replace";

interface Props {
  /** 待改名的快照名，按列表顺序；提交结果的顺序与它一一对应 */
  names: string[];
  busy: boolean;
  onClose: () => void;
  onSubmit: (nextNames: string[]) => void;
}

/** 与后端 sanitizeName 的 80 字符上限保持一致 */
const MAX_NAME = 80;

/**
 * 批量改名弹窗。
 *
 * <p>两种命名方式：
 * - 追加编号：原名 + 分隔符 + (起始编号 + 序号)，得到「原名 (1)」「原名 (2)」；
 * - 查找替换：把名称中的指定文字替换为目标文字，留空即删除。
 *
 * <p>弹窗内实时预览最终名称，超长会被截断到 80 字符，避免逐条提交时才报错。
 */
export function BatchRenameDialog({ names, busy, onClose, onSubmit }: Props) {
  const [mode, setMode] = useState<BatchRenameMode>("append");
  // 默认用空格分隔编号，得到「原名 (1)」这种资源管理器风格
  const [separator, setSeparator] = useState(" ");
  const [startText, setStartText] = useState("1");
  const [find, setFind] = useState("");
  const [replacement, setReplacement] = useState("");

  const start = Number.parseInt(startText, 10);
  const startValid = Number.isInteger(start) && start >= 0;

  const nextNames = useMemo(
    () =>
      names.map((name, index) => {
        let next = name;
        if (mode === "append") {
          if (startValid) next = `${name}${separator}(${start + index})`;
        } else if (find !== "") {
          next = name.split(find).join(replacement);
        }
        return next.slice(0, MAX_NAME);
      }),
    [names, mode, separator, start, startValid, find, replacement],
  );

  const changed = nextNames.some((name, index) => name !== names[index]);
  const canSubmit = !busy && changed && nextNames.every((name) => name.trim() !== "");

  return (
    <Modal
      title="批量改名"
      subtitle={`将对选中的 ${names.length} 个快照生效`}
      size="md"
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
            onClick={() => onSubmit(nextNames)}
          >
            {busy ? "改名中…" : "应用"}
          </GlassButton>
        </>
      }
    >
      <ModalField label="命名方式">
        <Segmented
          value={mode}
          onChange={setMode}
          options={[
            { value: "append", label: "追加编号" },
            { value: "replace", label: "查找替换" },
          ]}
        />
      </ModalField>

      {mode === "append" ? (
        <ModalField
          label="编号"
          hint={
            startValid
              ? `示例：${names[0] ?? "原名"}${separator}(${start})，按当前列表顺序编号`
              : "起始编号需为不小于 0 的整数"
          }
          hintTone={startValid ? "faint" : "danger"}
        >
          <div className="flex gap-2">
            <input
              className="field w-20 shrink-0"
              value={separator}
              maxLength={4}
              placeholder="分隔符"
              onChange={(event) => setSeparator(event.currentTarget.value)}
            />
            <input
              className="field flex-1"
              value={startText}
              inputMode="numeric"
              placeholder="起始编号"
              onChange={(event) => setStartText(event.currentTarget.value.replace(/[^\d]/g, ""))}
            />
          </div>
        </ModalField>
      ) : (
        <>
          <ModalField label="查找">
            <input
              className="field"
              value={find}
              placeholder="原名称中的文字"
              onChange={(event) => setFind(event.currentTarget.value)}
            />
          </ModalField>
          <ModalField label="替换为" hint="留空表示删除查找到的文字">
            <input
              className="field"
              value={replacement}
              placeholder="新文字"
              onChange={(event) => setReplacement(event.currentTarget.value)}
            />
          </ModalField>
        </>
      )}

      <div className="rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-3 py-2">
        <span className="mb-1.5 block text-[10px] font-semibold tracking-[0.06em] text-faint uppercase">
          预览
        </span>
        <ul className="max-h-[168px] space-y-1.5 overflow-auto">
          {names.map((name, index) => {
            const after = nextNames[index];
            const same = after === name;
            return (
              <li
                key={`${name}-${index}`}
                className="rounded-[8px] bg-[var(--card-bg)] px-2 py-1.5"
              >
                {/* 原名与结果分两行摆放，长名称都能完整看到，不会互相挤压 */}
                <div className="flex min-w-0 items-center gap-1.5 text-[11px]">
                  <span className="shrink-0 text-faint/70">{index + 1}.</span>
                  <span
                    className={cx(
                      "min-w-0 truncate font-mono",
                      same ? "text-dim" : "text-faint line-through",
                    )}
                    title={name}
                  >
                    {name}
                  </span>
                </div>
                {!same && (
                  <div className="mt-0.5 flex min-w-0 items-center gap-1.5 pl-4 text-[11px]">
                    <Icon name="chevron" size={11} className="shrink-0 text-[var(--accent)]" />
                    <span className="min-w-0 flex-1 truncate font-mono font-semibold text-ink" title={after}>
                      {after}
                    </span>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </Modal>
  );
}
