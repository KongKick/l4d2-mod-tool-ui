import { useCallback, useEffect, useMemo, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  deleteServer,
  exportServerConfig,
  exportServerConfigFile,
  getServers,
  getServerStatus,
  importServerConfigFile,
  importServerConfigText,
  joinServer,
  saveServer,
  type RecentServer,
  type SavedServer,
  type ServerImportResult,
  type ServerStatus,
} from "../api";
import { Icon } from "./Icon";
import { GlassButton } from "./GlassButton";
import { readClipboardText, writeClipboardText } from "../lib/clipboard";
import { EmptyState, Modal, ModalField, ConfirmDialog, Panel, PanelHeader, RowAction } from "./ui";

interface Props {
  onNotify: (msg: string) => void;
}

type StatusMap = Record<string, ServerStatus | "loading">;

interface EditingState {
  id?: string;
  name: string;
  address: string;
}

/** 导入结果转成一句中文提示：「新增 2 台，更新 1 台，跳过 1 台」 */
function describeImport(result: ServerImportResult): string {
  const parts: string[] = [];
  if (result.imported > 0) parts.push(`新增 ${result.imported} 台`);
  if (result.updated > 0) parts.push(`更新 ${result.updated} 台`);
  if (result.skipped > 0) parts.push(`跳过 ${result.skipped} 台`);
  if (result.failed > 0) parts.push(`失败 ${result.failed} 台`);
  return parts.length === 0 ? "配置里没有可导入的服务器" : parts.join("，");
}

export function ServerPanel({ onNotify }: Props) {
  const [servers, setServers] = useState<SavedServer[]>([]);
  const [recent, setRecent] = useState<RecentServer[]>([]);
  const [statuses, setStatuses] = useState<StatusMap>({});
  const [address, setAddress] = useState("");
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState<EditingState | null>(null);
  const [saving, setSaving] = useState(false);
  // 删除确认改用应用内弹窗
  const [deleting, setDeleting] = useState<SavedServer | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  // 名称/地址搜索：只过滤收藏列表，不影响最近连接
  const [search, setSearch] = useState("");
  // 粘贴导入弹窗与数据管理的忙碌标记
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [importBusy, setImportBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);

  /** 收藏过滤：名称或地址不区分大小写包含匹配 */
  const visibleServers = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) return servers;
    return servers.filter(
      (server) =>
        server.name.toLowerCase().includes(keyword) || server.address.toLowerCase().includes(keyword),
    );
  }, [servers, search]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const storage = await getServers();
      setServers(storage.servers);
      setRecent(storage.recent);
      void refreshStatuses(storage.servers);
    } catch (e) {
      onNotify("读取服务器列表失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    load();
  }, [load]);

  async function refreshStatuses(list: SavedServer[]) {
    for (const server of list) {
      setStatuses((prev) => ({ ...prev, [server.address]: "loading" }));
      try {
        const status = await getServerStatus(server.address);
        setStatuses((prev) => ({ ...prev, [server.address]: status }));
      } catch {
        setStatuses((prev) => ({
          ...prev,
          [server.address]: {
            address: server.address,
            online: false,
            name: "",
            map: "",
            players: 0,
            maxPlayers: 0,
            pingMs: 0,
            error: "查询失败",
          },
        }));
      }
    }
  }

  async function connect(name: string, target: string) {
    try {
      await joinServer(name, target);
      onNotify(`已调起 Steam 连接 ${target}`);
      const storage = await getServers();
      setRecent(storage.recent);
    } catch (e) {
      onNotify("连接失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  async function handleDirectConnect() {
    const target = address.trim();
    if (!target) {
      onNotify("请输入服务器地址，如 1.2.3.4:27015");
      return;
    }
    await connect(target, target);
    setAddress("");
  }

  async function handleSave() {
    if (!editing) return;
    setSaving(true);
    try {
      await saveServer({ id: editing.id, name: editing.name, address: editing.address, weight: 0 });
      onNotify("服务器已保存");
      setEditing(null);
      await load();
    } catch (e) {
      onNotify("保存失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setSaving(false);
    }
  }

  function handleDelete(server: SavedServer) {
    setDeleting(server);
  }

  async function confirmDelete() {
    if (!deleting) return;
    setDeletingBusy(true);
    try {
      await deleteServer(deleting.id);
      setDeleting(null);
      onNotify("已删除");
      await load();
    } catch (e) {
      onNotify("删除失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setDeletingBusy(false);
    }
  }

  /** 复制配置：把当前收藏导出为 JSON 并写入剪贴板 */
  async function handleCopyConfig() {
    if (servers.length === 0) {
      onNotify("还没有收藏服务器，没有可复制的配置");
      return;
    }
    try {
      const json = await exportServerConfig();
      await writeClipboardText(json);
      onNotify(`已复制 ${servers.length} 台服务器的配置，可粘贴到别处导入`);
    } catch (e) {
      onNotify("复制配置失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** 导出文件：选保存路径后由后端写入 JSON */
  async function handleExportFile() {
    if (exportBusy) return;
    if (servers.length === 0) {
      onNotify("还没有收藏服务器，没有可导出的配置");
      return;
    }
    if (!("__TAURI_INTERNALS__" in window)) {
      onNotify("导出文件需要在桌面应用中使用");
      return;
    }
    try {
      const target = await save({
        title: "导出服务器配置",
        defaultPath: "servers.json",
        filters: [{ name: "JSON 文件", extensions: ["json"] }],
      });
      if (!target) return;
      setExportBusy(true);
      const written = await exportServerConfigFile(target);
      onNotify(`已导出 ${servers.length} 台服务器 → ${written}`);
    } catch (e) {
      onNotify("导出失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setExportBusy(false);
    }
  }

  /** 粘贴导入：先读剪贴板填充弹窗，用户确认后再提交 */
  async function handlePasteImport() {
    try {
      const text = await readClipboardText();
      if (!text || !text.trim()) {
        onNotify("剪贴板为空，请先复制服务器配置");
        return;
      }
      setPasteText(text.trim());
      setPasteOpen(true);
    } catch (e) {
      // 读取失败时仍打开弹窗，让用户手动粘贴
      setPasteText("");
      setPasteOpen(true);
      onNotify("无法读取剪贴板，请手动粘贴配置：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** 提交导入：source 为 text 时用弹窗文本，为 file 时走文件选择 */
  async function submitImport(source: "text" | "file") {
    if (importBusy) return;
    if (source === "file" && !("__TAURI_INTERNALS__" in window)) {
      onNotify("文件导入需要在桌面应用中使用");
      return;
    }
    setImportBusy(true);
    try {
      let result: ServerImportResult;
      if (source === "file") {
        const picked = await open({
          multiple: false,
          title: "选择服务器配置文件",
          filters: [{ name: "JSON 文件", extensions: ["json"] }],
        });
        if (!picked || typeof picked !== "string") {
          setImportBusy(false);
          return;
        }
        result = await importServerConfigFile(picked);
      } else {
        if (!pasteText.trim()) {
          onNotify("配置内容为空");
          setImportBusy(false);
          return;
        }
        result = await importServerConfigText(pasteText.trim());
      }
      setPasteOpen(false);
      setPasteText("");
      await load();
      const summary = describeImport(result);
      const detail = result.messages.length > 0 ? `；${result.messages.slice(0, 3).join("；")}` : "";
      onNotify(`导入完成：${summary}${detail}`);
    } catch (e) {
      onNotify("导入失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setImportBusy(false);
    }
  }

  /** 在线状态：在线显示人数/地图/延迟，离线与未查询统一为弱化文本 */
  function renderStatus(target: string) {
    const status = statuses[target];
    if (!status) return <span className="text-[11px] text-faint">未查询</span>;
    if (status === "loading") return <span className="text-[11px] text-faint">查询中…</span>;
    if (!status.online) return <span className="text-[11px] text-[var(--danger)]">{status.error ?? "离线"}</span>;
    return (
      <span className="flex items-center gap-1.5 text-[11px] text-[var(--ok)]">
        <span className="status-dot" />
        {status.players}/{status.maxPlayers}
        <span className="text-faint">·</span>
        <span className="max-w-[132px] truncate text-dim">{status.map || "未知地图"}</span>
        <span className="text-faint">·</span>
        <span className="font-mono text-dim">{status.pingMs}ms</span>
      </span>
    );
  }

  return (
    <>
      <Panel className="h-full">
        <PanelHeader
          title="服务器"
          meta={<span>{servers.length} 个收藏</span>}
          actions={
            <>
              <GlassButton size="sm" onClick={() => refreshStatuses(servers)} disabled={loading}>
                <Icon name="refresh" size={13} />
                刷新状态
              </GlassButton>
              <GlassButton variant="primary" size="sm" onClick={() => setEditing({ name: "", address: "" })}>
                <Icon name="plus" size={13} />
                添加服务器
              </GlassButton>
            </>
          }
        />

        {/* 搜索 + 数据管理：搜索只过滤收藏列表；配置导入导出与列表筛选互不影响 */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
          <div className="relative min-w-[180px] flex-1">
            <Icon
              name="search"
              size={13}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint"
            />
            <input
              className="field pl-8"
              placeholder="搜索服务器名称"
              value={search}
              onChange={(e) => setSearch(e.currentTarget.value)}
            />
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <span className="mr-0.5 text-[10.5px] font-semibold tracking-[0.1em] text-faint uppercase">
              数据管理
            </span>
            <GlassButton size="sm" onClick={handleCopyConfig} title="复制当前收藏配置到剪贴板">
              <Icon name="share" size={13} />
              复制配置
            </GlassButton>
            <GlassButton size="sm" onClick={handleExportFile} disabled={exportBusy} title="导出为 JSON 文件">
              <Icon name="download" size={13} />
              {exportBusy ? "导出中…" : "导出文件"}
            </GlassButton>
            <GlassButton size="sm" onClick={handlePasteImport} disabled={importBusy} title="从剪贴板导入配置">
              <Icon name="import" size={13} />
              粘贴导入
            </GlassButton>
            <GlassButton
              size="sm"
              onClick={() => submitImport("file")}
              disabled={importBusy}
              title="从 JSON 文件导入配置"
            >
              <Icon name="folder" size={13} />
              文件导入
            </GlassButton>
          </div>
        </div>

        {/* 直连条：输入地址回车即调起 Steam */}
        <div className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-2.5">
          <div className="relative flex-1">
            <Icon
              name="server"
              size={13}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint"
            />
            <input
              className="field pl-8"
              placeholder="输入服务器地址并回车，如 1.2.3.4:27015"
              value={address}
              onChange={(e) => setAddress(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleDirectConnect();
              }}
            />
          </div>
          <GlassButton variant="primary" onClick={handleDirectConnect}>
            直接连接
          </GlassButton>
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-3">
          {servers.length === 0 && (
            <EmptyState
              icon="server"
              title="还没有收藏服务器"
              desc="添加后可以一键调起 Steam 直连，并实时查看在线人数、地图与延迟。"
              action={
                <GlassButton size="sm" onClick={() => setEditing({ name: "", address: "" })}>
                  <Icon name="plus" size={13} />
                  添加第一台服务器
                </GlassButton>
              }
            />
          )}

          <div className="space-y-2">
            {visibleServers.map((server) => (
              <div
                key={server.id}
                className="flex items-center gap-4 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3 transition-colors hover:bg-[var(--card-bg)]"
              >
                <span className="tile h-9 w-9 text-[var(--accent)]">
                  <Icon name="server" size={16} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-[12.5px] font-semibold text-ink">{server.name}</span>
                    {(() => {
                      const status = statuses[server.address];
                      const online = status && status !== "loading" ? status : null;
                      return online?.online && online.name && online.name !== server.name ? (
                        <span className="truncate text-[11px] text-faint">{online.name}</span>
                      ) : null;
                    })()}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[11px] text-dim">{server.address}</span>
                    <span className="text-faint/50">·</span>
                    {renderStatus(server.address)}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <RowAction variant="primary" onClick={() => connect(server.name, server.address)}>
                    加入
                  </RowAction>
                  <RowAction onClick={() => setEditing({ ...server })}>编辑</RowAction>
                  <RowAction variant="danger" icon="trash" onClick={() => handleDelete(server)} title="删除" />
                </div>
              </div>
            ))}
          </div>

          {servers.length > 0 && visibleServers.length === 0 && (
            <EmptyState
              icon="search"
              title="没有匹配的服务器"
              desc={`没有名称或地址包含「${search.trim()}」的收藏。`}
              action={
                <GlassButton size="sm" onClick={() => setSearch("")}>
                  <Icon name="close" size={13} />
                  清空搜索
                </GlassButton>
              }
            />
          )}

          {recent.length > 0 && (
            <div className="mt-5">
              <p className="mb-2 px-1 text-[10.5px] font-semibold tracking-[0.14em] text-faint uppercase">
                最近连接
              </p>
              <div className="flex flex-wrap gap-1.5">
                {recent.map((item) => (
                  <button
                    key={item.address}
                    className="group flex items-center gap-2 rounded-full border border-line bg-[var(--card-bg-soft)] px-3 py-1.5 text-left transition-colors hover:border-[color-mix(in_srgb,var(--accent)_40%,transparent)] hover:bg-[var(--accent-soft)]"
                    title={`再次连接 ${item.address}`}
                    onClick={() => connect(item.name, item.address)}
                  >
                    <Icon name="clock" size={12} className="text-faint" />
                    <span className="max-w-[150px] truncate text-[11.5px] text-ink">{item.name}</span>
                    <span className="font-mono text-[10.5px] text-faint">{item.address}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </Panel>

      {editing && (
        <Modal
          title={editing.id ? "编辑服务器" : "添加服务器"}
          subtitle={editing.id ? "修改名称或地址后会重新校验" : "地址支持域名、IPv4、IPv6 与 steam:// 链接"}
          size="sm"
          onClose={() => setEditing(null)}
          footer={
            <>
              <GlassButton size="sm" variant="ghost" onClick={() => setEditing(null)}>
                取消
              </GlassButton>
              <GlassButton size="sm" variant="primary" onClick={handleSave} disabled={saving}>
                {saving ? "保存中…" : "保存"}
              </GlassButton>
            </>
          }
        >
          <ModalField label="名称">
            <input
              className="field"
              value={editing.name}
              placeholder="如：我的服 / 某某社区服"
              onChange={(e) => setEditing({ ...editing, name: e.currentTarget.value })}
            />
          </ModalField>
          <ModalField label="地址" hint="省略端口默认 27015，保存时会规范化为 host:port">
            <input
              className="field"
              value={editing.address}
              placeholder="1.2.3.4:27015"
              onChange={(e) => setEditing({ ...editing, address: e.currentTarget.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSave();
              }}
            />
          </ModalField>
        </Modal>
      )}

      {pasteOpen && (
        <Modal
          title="粘贴导入服务器配置"
          subtitle="把导出的 JSON 粘贴到下面，按地址去重后写入收藏"
          onClose={() => setPasteOpen(false)}
          footer={
            <>
              <GlassButton size="sm" variant="ghost" onClick={() => setPasteOpen(false)}>
                取消
              </GlassButton>
              <GlassButton
                size="sm"
                variant="primary"
                onClick={() => submitImport("text")}
                disabled={importBusy || !pasteText.trim()}
              >
                {importBusy ? "导入中…" : "导入"}
              </GlassButton>
            </>
          }
        >
          <ModalField
            label="配置 JSON"
            hint="支持「复制配置 / 导出文件」生成的格式，也支持只含 servers 数组或裸数组"
          >
            <textarea
              className="field"
              style={{ height: 220, padding: "10px 12px", resize: "vertical", fontFamily: "var(--font-mono, monospace)", lineHeight: 1.55 }}
              value={pasteText}
              placeholder={'{\n  "servers": [\n    { "name": "我的服", "address": "1.2.3.4:27015" }\n  ]\n}'}
              onChange={(e) => setPasteText(e.currentTarget.value)}
              spellCheck={false}
            />
          </ModalField>
        </Modal>
      )}

      {deleting && (
        <ConfirmDialog
          title="删除收藏服务器"
          message={
            <>
              确定要从收藏中移除
              <strong className="mx-1 text-ink">「{deleting.name}」</strong>
              吗？
            </>
          }
          details={[deleting.address, "只删除本地收藏记录，不会影响服务器本身"]}
          confirmText="删除"
          tone="danger"
          icon="trash"
          busy={deletingBusy}
          onCancel={() => setDeleting(null)}
          onConfirm={confirmDelete}
        />
      )}
    </>
  );
}
