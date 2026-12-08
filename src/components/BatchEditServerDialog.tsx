import { useMemo, useState } from "react";
import type { SavedServer } from "../api";
import { GlassButton } from "./GlassButton";
import { Icon } from "./Icon";
import { Modal, ModalField, Segmented } from "./ui";
import { cx } from "../lib/cx";

export type ServerNameMode = "keep" | "append" | "replace";
export type ServerHostMode = "keep" | "set" | "replace";
export type ServerPortMode = "keep" | "set";

interface Props {
  /** 待编辑的服务器，按列表顺序；提交结果的顺序与它一一对应 */
  servers: SavedServer[];
  busy: boolean;
  onClose: () => void;
  onSubmit: (updates: { id: string; name: string; address: string }[]) => void;
}

/** 与后端 normalizeAddress 的端口范围保持一致 */
const MIN_PORT = 1;
const MAX_PORT = 65535;

/** 拆分已规范化的地址为 host 与 port；解析失败返回 null 表示不改动 */
function splitAddress(address: string): { host: string; port: string } | null {
  if (address.startsWith("[")) {
    const closing = address.indexOf("]");
    if (closing < 0) return null;
    const rest = address.slice(closing + 1);
    return {
      host: address.slice(1, closing),
      port: rest.startsWith(":") ? rest.slice(1) : "",
    };
  }
  const index = address.lastIndexOf(":");
  if (index <= 0) return { host: address, port: "" };
  const maybePort = address.slice(index + 1);
  if (!/^\d+$/.test(maybePort)) return { host: address, port: "" };
  return { host: address.slice(0, index), port: maybePort };
}

/** 组合 host 与 port；含冒号的主机按 IPv6 加方括号 */
function joinAddress(host: string, port: string): string {
  const wrapped = host.includes(":") ? `[${host}]` : host;
  return port ? `${wrapped}:${port}` : wrapped;
}

/** 主机合法性：对齐后端 validateHost 的 HOST_PATTERN，另允许 IPv6 字面量 */
function isValidHost(host: string): boolean {
  if (!host || host.length > 253) return false;
  if (/^[0-9A-Fa-f:]+$/.test(host)) return true;
  return /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(host);
}

/**
 * 批量编辑服务器弹窗。
 *
 * <p>名称与地址分开设置，各项都可以「保持原样」：
 * - 名称：保持 / 追加编号 / 查找替换；
 * - 主机：保持 / 统一设为某个 IP 或域名（IPv6 自动加方括号）/ 查找替换主机片段；
 * - 端口：保持 / 统一设为某一端口。
 *
 * <p>只在对应项真正变化时才重组地址，避免把无端口或特殊格式的地址改坏。
 * 弹窗内实时预览每条的名称与地址变化，未变化的条目用弱化色展示。
 */
export function BatchEditServerDialog({ servers, busy, onClose, onSubmit }: Props) {
  const [nameMode, setNameMode] = useState<ServerNameMode>("keep");
  const [separator, setSeparator] = useState(" ");
  const [startText, setStartText] = useState("1");
  const [find, setFind] = useState("");
  const [replacement, setReplacement] = useState("");
  const [hostMode, setHostMode] = useState<ServerHostMode>("keep");
  const [hostText, setHostText] = useState("");
  const [hostFind, setHostFind] = useState("");
  const [hostReplacement, setHostReplacement] = useState("");
  const [portMode, setPortMode] = useState<ServerPortMode>("keep");
  const [portText, setPortText] = useState("27015");

  const start = Number.parseInt(startText, 10);
  const startValid = Number.isInteger(start) && start >= 0;
  const host = hostText.trim();
  const hostValid = isValidHost(host);
  const port = Number.parseInt(portText, 10);
  const portValid = Number.isInteger(port) && port >= MIN_PORT && port <= MAX_PORT;

  const next = useMemo(
    () =>
      servers.map((server, index) => {
        let name = server.name;
        if (nameMode === "append") {
          if (startValid) name = `${server.name}${separator}(${start + index})`;
        } else if (nameMode === "replace") {
          if (find !== "") name = server.name.split(find).join(replacement);
        }

        // 只有主机或端口确实要变化时才重组，未改动的地址保持原样
        let address = server.address;
        const parts = splitAddress(server.address);
        if (parts) {
          // 主机三种模式：保持 / 整段替换 / 替换其中的片段
          let nextHost = parts.host;
          if (hostMode === "set" && hostValid) {
            nextHost = host;
          } else if (hostMode === "replace" && hostFind !== "") {
            nextHost = parts.host.split(hostFind).join(hostReplacement);
          }
          const hostChanged = nextHost !== parts.host;
          const portChanged = portMode === "set" && portValid && parts.port !== String(port);
          if (hostChanged || portChanged) {
            address = joinAddress(
              nextHost,
              portMode === "set" && portValid ? String(port) : parts.port,
            );
          }
        }
        return { id: server.id, name, address };
      }),
    [
      servers,
      nameMode,
      separator,
      start,
      startValid,
      find,
      replacement,
      hostMode,
      host,
      hostValid,
      hostFind,
      hostReplacement,
      portMode,
      port,
      portValid,
    ],
  );

  const nameChanged = next.some((item, index) => item.name !== servers[index].name);
  const addressChanged = next.some((item, index) => item.address !== servers[index].address);
  const changed = nameChanged || addressChanged;

  const nameOk =
    nameMode === "keep" ||
    (nameMode === "append" && startValid) ||
    (nameMode === "replace" && find !== "");
  const hostOk =
    hostMode === "keep" ||
    (hostMode === "set" && hostValid) ||
    (hostMode === "replace" && hostFind !== "");
  const portOk = portMode === "keep" || portValid;
  const canSubmit =
    !busy && changed && nameOk && hostOk && portOk && next.every((item) => item.name.trim() !== "");

  return (
    <Modal
      title="批量编辑服务器"
      subtitle={`将对选中的 ${servers.length} 台服务器生效`}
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
            onClick={() => onSubmit(next)}
          >
            {busy ? "保存中…" : "应用"}
          </GlassButton>
        </>
      }
    >
      <ModalField label="名称">
        <div className="flex flex-col gap-2">
          <Segmented
            value={nameMode}
            onChange={setNameMode}
            options={[
              { value: "keep", label: "保持原样" },
              { value: "append", label: "追加编号" },
              { value: "replace", label: "查找替换" },
            ]}
          />
          {nameMode === "append" && (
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
          )}
          {nameMode === "replace" && (
            <div className="flex flex-col gap-2">
              <input
                className="field"
                value={find}
                placeholder="原名称中的文字"
                onChange={(event) => setFind(event.currentTarget.value)}
              />
              <input
                className="field"
                value={replacement}
                placeholder="替换为（留空表示删除）"
                onChange={(event) => setReplacement(event.currentTarget.value)}
              />
            </div>
          )}
        </div>
      </ModalField>

      {/* 主机：保持 / 整段替换 / 局部查找替换；三项选项较宽，独占一行 */}
      <ModalField
        label="主机（IP / 域名）"
        hint={
          hostMode === "set" && !hostValid
            ? "请输入合法的 IPv4、域名或 IPv6 地址"
            : hostMode === "replace"
              ? "只替换主机里的文字片段，端口保持不变"
              : "只替换主机部分，端口保持不变"
        }
        hintTone={hostMode === "set" && !hostValid ? "danger" : "faint"}
      >
        <div className="flex flex-col gap-2">
          <Segmented
            value={hostMode}
            onChange={setHostMode}
            options={[
              { value: "keep", label: "保持原样" },
              { value: "set", label: "统一设置" },
              { value: "replace", label: "查找替换" },
            ]}
          />
          {hostMode === "set" && (
            <input
              className="field font-mono"
              value={hostText}
              placeholder="如 103.45.143.13"
              spellCheck={false}
              onChange={(event) => setHostText(event.currentTarget.value)}
            />
          )}
          {hostMode === "replace" && (
            <div className="flex gap-2">
              <input
                className="field min-w-0 flex-1 font-mono"
                value={hostFind}
                placeholder="查找，如 103.45."
                spellCheck={false}
                onChange={(event) => setHostFind(event.currentTarget.value)}
              />
              <input
                className="field min-w-0 flex-1 font-mono"
                value={hostReplacement}
                placeholder="替换为（留空表示删除）"
                spellCheck={false}
                onChange={(event) => setHostReplacement(event.currentTarget.value)}
              />
            </div>
          )}
        </div>
      </ModalField>

      <ModalField
        label="端口"
        hint={
          portMode === "set" && !portValid
            ? `${MIN_PORT} – ${MAX_PORT} 之间的整数`
            : "只替换端口号，主机部分保持不变"
        }
        hintTone={portMode === "set" && !portValid ? "danger" : "faint"}
      >
        <div className="flex flex-col gap-2">
          <Segmented
            value={portMode}
            onChange={setPortMode}
            options={[
              { value: "keep", label: "保持原样" },
              { value: "set", label: "统一设置" },
            ]}
          />
          {portMode === "set" && (
            <input
              className="field font-mono"
              value={portText}
              inputMode="numeric"
              placeholder={`${MIN_PORT} – ${MAX_PORT}`}
              onChange={(event) => setPortText(event.currentTarget.value.replace(/[^\d]/g, ""))}
            />
          )}
        </div>
      </ModalField>

      <div className="rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-3 py-2">
        <span className="mb-1.5 block text-[10px] font-semibold tracking-[0.06em] text-faint uppercase">
          预览
        </span>
        <ul className="max-h-[168px] space-y-2 overflow-auto">
          {servers.map((server, index) => {
            const after = next[index];
            const nameSame = after.name === server.name;
            const addressSame = after.address === server.address;
            return (
              <li key={server.id} className="rounded-[8px] bg-[var(--card-bg)] px-2 py-1.5">
                {/* 名称一行：原名与改名结果纵向排列，避免长名称被挤断 */}
                <div className="flex min-w-0 items-center gap-1.5 text-[11px]">
                  <span className="shrink-0 text-faint/70">{index + 1}.</span>
                  <span
                    className={cx(
                      "min-w-0 truncate",
                      nameSame ? "text-dim" : "text-faint line-through",
                    )}
                    title={server.name}
                  >
                    {server.name}
                  </span>
                  {!nameSame && (
                    <>
                      <Icon name="chevron" size={11} className="shrink-0 text-[var(--accent)]" />
                      <span
                        className="min-w-0 flex-1 truncate font-semibold text-ink"
                        title={after.name}
                      >
                        {after.name}
                      </span>
                    </>
                  )}
                </div>
                {/* 地址一行：端口改动单独标色 */}
                <div className="mt-0.5 flex min-w-0 items-center gap-1.5 pl-4">
                  <span className="shrink-0 font-mono text-[10.5px] text-faint">地址</span>
                  {addressSame ? (
                    <span className="min-w-0 truncate font-mono text-[10.5px] text-dim" title={server.address}>
                      {server.address}
                    </span>
                  ) : (
                    <>
                      <span className="min-w-0 truncate font-mono text-[10.5px] text-faint line-through" title={server.address}>
                        {server.address}
                      </span>
                      <Icon name="chevron" size={10} className="shrink-0 text-[var(--accent)]" />
                      <span
                        className="min-w-0 truncate font-mono text-[10.5px] text-[var(--accent)]"
                        title={after.address}
                      >
                        {after.address}
                      </span>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </Modal>
  );
}
