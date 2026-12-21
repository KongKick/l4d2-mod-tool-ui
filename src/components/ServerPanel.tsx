import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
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
  type ServerSortMode,
  type ServerStatus,
} from "../api";
import { Icon } from "./Icon";
import { GlassButton } from "./GlassButton";
import { FilterSelect } from "./FilterSelect";
import { readClipboardText, writeClipboardText } from "../lib/clipboard";
import { useUiPrefs } from "../lib/uiPrefs";
import { useActiveRefresh } from "../lib/useActiveRefresh";
import { useMarqueeSelect } from "../lib/useMarqueeSelect";
import { cx } from "../lib/cx";
import { EmptyState, Modal, ModalField, ConfirmDialog, Panel, PanelHeader, RowAction } from "./ui";
import { BatchEditServerDialog } from "./BatchEditServerDialog";
import { ContextMenu, type ContextMenuEntry } from "./ContextMenu";
import { useHoverCard, type HoverCardContent } from "./HoverCard";

interface Props {
  onNotify: (msg: string) => void;
  /** 页面是否可见：页面常驻缓存，切回时需要重新读取收藏与在线状态 */
  active?: boolean;
}

/** 服务器收藏列表顺序 */
const SERVER_SORT_OPTIONS: { value: ServerSortMode; label: string }[] = [
  { value: "name", label: "名称排序" },
  { value: "createdAt", label: "创建时间排序" },
  { value: "updatedAt", label: "更新时间排序" },
];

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

/** 名称区域悬浮卡片：在线状态、实际上报名称、地图、人数与延迟 */
function serverCardContent(
  server: SavedServer,
  status: ServerStatus | "loading" | undefined,
): HoverCardContent {
  const live = status && status !== "loading" ? status : null;
  return {
    icon: "server",
    title: server.name || server.address,
    subtitle: server.name ? server.address : undefined,
    rows: [
      {
        label: "状态",
        value: !status ? "未查询" : status === "loading" ? "查询中…" : status.online ? "在线" : "离线",
      },
      ...(live && live.online
        ? [
            ...(live.name && live.name !== server.name
              ? [{ label: "实际名称", value: live.name }]
              : []),
            { label: "地图", value: live.map || "未知地图" },
            { label: "玩家", value: `${live.players} / ${live.maxPlayers}` },
            { label: "延迟", value: `${live.pingMs} ms` },
          ]
        : []),
    ],
    desc: live && !live.online ? live.error || "服务器当前离线" : undefined,
  };
}

export function ServerPanel({ onNotify, active = true }: Props) {
  const [prefs, setPrefs] = useUiPrefs();
  // 列表顺序保存在界面偏好里：切换页面再回来仍沿用上次选择
  const sortMode = prefs.serverSortMode;
  const sortAsc = prefs.serverSortAsc;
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
  // 多选：与快照页一致，支持框选 / 单击 / Shift 连选 / Ctrl 反选 / Esc 还原
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const listRef = useRef<HTMLDivElement>(null);
  // 右键菜单：选中多行时弹批量菜单，否则弹该行的单条菜单
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    server: SavedServer | null;
  } | null>(null);
  // 导入方式下拉：合并「粘贴导入 / 文件导入」两个入口
  const [importMenu, setImportMenu] = useState<{ x: number; y: number } | null>(null);
  // 服务器直连弹窗：原先的直连条改为弹窗入口
  const [connectOpen, setConnectOpen] = useState(false);
  // 批量删除目标：打开确认弹窗时冻结，避免操作期间选择变化
  const [batchTargets, setBatchTargets] = useState<SavedServer[]>([]);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  // 批量编辑弹窗与提交中的忙碌态
  const [batchEditOpen, setBatchEditOpen] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  // 名称区域悬浮卡片：与 Mod 库 / 回收站 / 下载管理共用同一套毛玻璃组件
  const nameCard = useHoverCard();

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
      const storage = await getServers(sortMode, sortAsc);
      setServers(storage.servers);
      setRecent(storage.recent);
      void refreshStatuses(storage.servers);
    } catch (e) {
      onNotify("读取服务器列表失败：" + (e instanceof Error ? e.message : String(e)));
    } finally {
      setLoading(false);
    }
  }, [onNotify, sortMode, sortAsc]);

  useEffect(() => {
    load();
  }, [load]);

  // 从其他页面切回服务器页时重新读取配置表并刷新在线状态
  useActiveRefresh(active, () => void load());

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

  /** 调起 Steam 连接；返回是否成功，供直连弹窗决定是否关闭 */
  async function connect(name: string, target: string): Promise<boolean> {
    try {
      await joinServer(name, target);
      onNotify(`已调起 Steam 连接 ${target}`);
      const storage = await getServers();
      setRecent(storage.recent);
      return true;
    } catch (e) {
      onNotify("连接失败：" + (e instanceof Error ? e.message : String(e)));
      return false;
    }
  }

  async function handleDirectConnect() {
    const target = address.trim();
    if (!target) {
      onNotify("请输入服务器地址，如 1.2.3.4:27015");
      return;
    }
    const ok = await connect(target, target);
    if (!ok) return;
    setAddress("");
    // 成功后关闭弹窗；失败时保留输入方便重试
    setConnectOpen(false);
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

  /** 复制配置：有选中时只复制选中项，否则复制全部收藏 */
  async function handleCopyConfig(targets?: SavedServer[]) {
    const list = targets ?? [];
    const scoped = list.length > 0;
    const count = scoped ? list.length : servers.length;
    if (count === 0) {
      onNotify("还没有收藏服务器，没有可复制的配置");
      return;
    }
    try {
      const json = await exportServerConfig(scoped ? list.map((server) => server.id) : undefined);
      await writeClipboardText(json);
      onNotify(
        scoped
          ? `已复制选中 ${count} 台服务器的配置，可粘贴到别处导入`
          : `已复制全部 ${count} 台服务器的配置，可粘贴到别处导入`,
      );
    } catch (e) {
      onNotify("复制配置失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** 导出文件：有选中时只导出选中项，否则导出全部；选保存路径后由后端写入 JSON */
  async function handleExportFile(targets?: SavedServer[]) {
    if (exportBusy) return;
    const list = targets ?? [];
    const scoped = list.length > 0;
    const count = scoped ? list.length : servers.length;
    if (count === 0) {
      onNotify("还没有收藏服务器，没有可导出的配置");
      return;
    }
    if (!("__TAURI_INTERNALS__" in window)) {
      onNotify("导出文件需要在桌面应用中使用");
      return;
    }
    try {
      const target = await save({
        title: scoped ? "导出选中服务器配置" : "导出全部服务器配置",
        defaultPath: "servers.json",
        filters: [{ name: "JSON 文件", extensions: ["json"] }],
      });
      if (!target) return;
      setExportBusy(true);
      const written = await exportServerConfigFile(
        target,
        scoped ? list.map((server) => server.id) : undefined,
      );
      onNotify(
        scoped
          ? `已导出选中 ${count} 台服务器 → ${written}`
          : `已导出全部 ${count} 台服务器 → ${written}`,
      );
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

  // 当前可见顺序供 Shift 连选用；搜索变化后清掉已不可见的选中项
  const visibleIds = useMemo(() => visibleServers.map((server) => server.id), [visibleServers]);
  useEffect(() => {
    setSelected((prev) => {
      const alive = new Set(visibleIds);
      const next = new Set([...prev].filter((id) => alive.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [visibleIds]);

  // 与快照页同一套交互：空白拖拽框选、Shift 连选、Ctrl 反选、Esc 还原
  const marquee = useMarqueeSelect({
    containerRef: listRef,
    rowSelector: ".card-row[data-row-key]",
    orderedKeys: visibleIds,
    selected,
    onChange: setSelected,
    enabled: true,
  });

  function toggleSelectAll() {
    // 有任意选中时整体取消，否则选中当前可见的全部服务器
    setSelected(selected.size > 0 ? new Set() : new Set(visibleIds));
  }

  /** 选中集对应的服务器，按当前列表顺序；批量操作统一按这个顺序执行 */
  const selectedServers = useMemo(
    () => visibleServers.filter((server) => selected.has(server.id)),
    [visibleServers, selected],
  );

  /** 右键：落在未选中行上先把它设为唯一选中项；已多选时弹批量菜单 */
  function handleRowContextMenu(event: ReactMouseEvent<HTMLDivElement>, server: SavedServer) {
    event.preventDefault();
    if (!selected.has(server.id)) {
      setSelected(new Set([server.id]));
      setContextMenu({ x: event.clientX, y: event.clientY, server });
      return;
    }
    const multi = selected.size > 1;
    setContextMenu({ x: event.clientX, y: event.clientY, server: multi ? null : server });
  }

  /** 服务器实时上报的名称（A2S 查询结果）；未查到、离线或与收藏名一致时返回空串 */
  function liveNameOf(server: SavedServer): string {
    const status = statuses[server.address];
    if (!status || status === "loading") return "";
    if (!status.online || !status.name || status.name === server.name) return "";
    return status.name;
  }

  /** 复制单台服务器的名称、IP（含端口）或实时上报名称 */
  async function copyServerField(server: SavedServer, field: "name" | "address" | "liveName") {
    const text =
      field === "name" ? server.name : field === "address" ? server.address : liveNameOf(server);
    if (!text) {
      onNotify("该服务器暂未上报名称");
      return;
    }
    const label = field === "name" ? "名称" : field === "address" ? "IP" : "实际名称";
    try {
      await writeClipboardText(text);
      onNotify(`已复制${label}：${text}`);
    } catch (e) {
      onNotify("复制失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** 单条右键菜单 */
  function singleMenuEntries(): ContextMenuEntry[] {
    const target = contextMenu?.server ?? null;
    const liveName = target ? liveNameOf(target) : "";
    return [
      { id: "join", label: "加入服务器", icon: "power" },
      { id: "edit", label: "编辑", icon: "edit" },
      { id: "copyName", label: "复制名称", icon: "copy" },
      { id: "copyAddress", label: "复制 IP", icon: "copy" },
      // 行内灰色文字是服务器实时上报的名称，与收藏名不同才出现
      ...(liveName
        ? [{ id: "copyLiveName", label: "复制实际名称", icon: "copy" as const }]
        : []),
      "divider",
      { id: "delete", label: "删除收藏", icon: "trash", tone: "danger" },
    ];
  }

  /** 批量复制选中服务器的某一字段：按列表顺序换行拼接；实际名称只取已上报的条目 */
  async function copySelectedField(field: "name" | "address" | "liveName") {
    if (selectedServers.length === 0) {
      onNotify("请先选中服务器");
      return;
    }
    const all = selectedServers.map((server) =>
      field === "name" ? server.name : field === "address" ? server.address : liveNameOf(server),
    );
    // 只有实际名称允许缺省：未查询到或离线时跳过，其余字段原样复制
    const values = field === "liveName" ? all.filter((text) => text !== "") : all;
    const label = field === "name" ? "名称" : field === "address" ? "IP" : "实际名称";
    if (values.length === 0) {
      onNotify("选中的服务器都没有上报实际名称");
      return;
    }
    try {
      await writeClipboardText(values.join("\n"));
      const skipped = all.length - values.length;
      onNotify(
        skipped > 0
          ? `已复制 ${values.length} 个${label}，跳过 ${skipped} 个未上报名称的服务器`
          : `已复制 ${values.length} 个${label}`,
      );
    } catch (e) {
      onNotify("复制失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** 批量右键菜单：只列出对当前选中集有意义的动作 */
  function batchMenuEntries(): ContextMenuEntry[] {
    return [
      { id: "batchEdit", label: `批量编辑（${selected.size}）`, icon: "edit", disabled: batchBusy },
      "divider",
      { id: "copySelectedNames", label: `复制选中名称（${selected.size}）`, icon: "copy" },
      { id: "copySelectedAddresses", label: `复制选中 IP（${selected.size}）`, icon: "copy" },
      { id: "copySelectedLiveNames", label: `复制选中实际名称（${selected.size}）`, icon: "copy" },
      "divider",
      { id: "copySelected", label: `复制选中配置（${selected.size}）`, icon: "share" },
      { id: "exportSelected", label: `导出选中配置（${selected.size}）`, icon: "export", disabled: exportBusy },
      "divider",
      { id: "batchDelete", label: `批量删除（${selected.size}）`, icon: "trash", tone: "danger", disabled: batchBusy },
    ];
  }

  function handleContextMenuSelect(id: string) {
    const target = contextMenu?.server ?? null;
    setContextMenu(null);
    if (id === "join") {
      if (target) void connect(target.name, target.address);
    } else if (id === "edit") {
      if (target) setEditing({ ...target });
    } else if (id === "copyName") {
      if (target) void copyServerField(target, "name");
    } else if (id === "copyAddress") {
      if (target) void copyServerField(target, "address");
    } else if (id === "copyLiveName") {
      if (target) void copyServerField(target, "liveName");
    } else if (id === "delete") {
      if (target) handleDelete(target);
    } else if (id === "batchEdit") {
      if (selectedServers.length === 0) return;
      setBatchTargets(selectedServers);
      setBatchEditOpen(true);
    } else if (id === "copySelectedNames") {
      void copySelectedField("name");
    } else if (id === "copySelectedAddresses") {
      void copySelectedField("address");
    } else if (id === "copySelectedLiveNames") {
      void copySelectedField("liveName");
    } else if (id === "copySelected") {
      if (selectedServers.length === 0) return;
      void handleCopyConfig(selectedServers);
    } else if (id === "exportSelected") {
      if (selectedServers.length === 0) return;
      void handleExportFile(selectedServers);
    } else if (id === "batchDelete") {
      if (selectedServers.length === 0) return;
      setBatchTargets(selectedServers);
      setBatchDeleteOpen(true);
    }
  }

  /** 批量编辑：逐条保存，失败逐条计数后统一提示 */
  async function submitBatchEdit(updates: { id: string; name: string; address: string }[]) {
    setBatchBusy(true);
    let ok = 0;
    const failed: string[] = [];
    for (const update of updates) {
      const origin = batchTargets.find((server) => server.id === update.id);
      if (!origin) continue;
      if (origin.name === update.name && origin.address === update.address) continue;
      try {
        await saveServer({
          id: update.id,
          name: update.name,
          address: update.address,
          weight: origin.weight,
        });
        ok += 1;
      } catch (e) {
        failed.push(`${origin.name}：${e instanceof Error ? e.message : String(e)}`);
      }
    }
    setBatchBusy(false);
    setBatchEditOpen(false);
    setBatchTargets([]);
    if (failed.length > 0) {
      onNotify(`保存完成 ${ok} 台，失败 ${failed.length} 台：${failed[0]}`);
    } else if (ok === 0) {
      onNotify("没有需要修改的服务器");
    } else {
      onNotify(`已更新 ${ok} 台服务器`);
    }
    await load();
  }

  /** 批量删除：逐个删除收藏，失败逐条计数后统一提示 */
  async function confirmBatchDelete() {
    setBatchBusy(true);
    let ok = 0;
    const failed: string[] = [];
    for (const target of batchTargets) {
      try {
        await deleteServer(target.id);
        ok += 1;
      } catch (e) {
        failed.push(`${target.name}：${e instanceof Error ? e.message : String(e)}`);
      }
    }
    setBatchBusy(false);
    setBatchDeleteOpen(false);
    setBatchTargets([]);
    setSelected(new Set());
    if (failed.length > 0) {
      onNotify(`删除完成 ${ok} 个，失败 ${failed.length} 个：${failed[0]}`);
    } else {
      onNotify(`已删除 ${ok} 台收藏服务器`);
    }
    await load();
  }

  return (
    <>
      <Panel className="h-full">
        <PanelHeader
          title="服务器"
          meta={
            <span className="flex items-center gap-2.5 whitespace-nowrap">
              <span>{servers.length} 个收藏</span>
              {selected.size > 0 && (
                <span className="text-[var(--accent)]">已选 {selected.size}</span>
              )}
            </span>
          }
          actions={
            <>
              {/* 复制 / 导出：有选中时只作用于选中项，无选中时作用于全部收藏 */}
              <GlassButton
                size="sm"
                onClick={() => handleCopyConfig(selectedServers.length > 0 ? selectedServers : undefined)}
                title={
                  selected.size > 0
                    ? `复制选中的 ${selected.size} 台服务器配置到剪贴板`
                    : "复制全部收藏配置到剪贴板"
                }
              >
                <Icon name="share" size={13} />
                {selected.size > 0 ? "复制选中配置" : "复制全部配置"}
              </GlassButton>
              <GlassButton
                size="sm"
                onClick={() => handleExportFile(selectedServers.length > 0 ? selectedServers : undefined)}
                disabled={exportBusy}
                title={
                  selected.size > 0
                    ? `把选中的 ${selected.size} 台服务器导出为 JSON 文件`
                    : "把全部收藏导出为 JSON 文件"
                }
              >
                <Icon name="export" size={13} />
                {exportBusy ? "导出中…" : selected.size > 0 ? "导出选中配置" : "导出全部配置"}
              </GlassButton>
              {/* 导入合并为一个下拉按钮：粘贴 / 文件两种来源 */}
              <GlassButton
                size="sm"
                disabled={importBusy}
                title="导入服务器配置"
                onClick={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  setImportMenu({ x: rect.left, y: rect.bottom });
                }}
              >
                <Icon name="import" size={13} />
                {importBusy ? "导入中…" : "导入"}
                <Icon name="chevron" size={11} className="rotate-90 text-faint" />
              </GlassButton>
              <FilterSelect
                value={sortMode}
                onChange={(value) => setPrefs({ serverSortMode: value })}
                icon="sort"
                label={
                  SERVER_SORT_OPTIONS.find((option) => option.value === sortMode)?.label ??
                  "创建时间排序"
                }
                title="列表顺序"
                active={false}
                options={SERVER_SORT_OPTIONS}
              />
              <GlassButton
                size="sm"
                onClick={() => setPrefs({ serverSortAsc: !sortAsc })}
                title={sortAsc ? "当前正序，点击切换为倒序" : "当前倒序，点击切换为正序"}
              >
                <Icon name="sort" size={13} className={sortAsc ? undefined : "rotate-180"} />
                {sortAsc ? "正序" : "倒序"}
              </GlassButton>
              <GlassButton size="sm" onClick={() => refreshStatuses(servers)} disabled={loading}>
                <Icon name="refresh" size={13} />
                刷新状态
              </GlassButton>
            </>
          }
        />

        {/* 搜索 + 数据管理 + 添加：搜索只过滤收藏列表；导入导出与列表筛选互不影响 */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
          <div className="relative min-w-[180px] flex-1 2xl:max-w-[560px]">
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
              onKeyDown={(e) => {
                if (e.key === "Escape") setSearch("");
              }}
            />
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {/* 固定按四个字的宽度，切换「全选 / 取消选中」时搜索框宽度不跳动；
                已选中时用主题色高亮，避免和旁边的按钮抢视觉时被忽略 */}
            {visibleIds.length > 0 && (
              <button
                type="button"
                className={cx(
                  "flex h-[30px] w-[70px] shrink-0 items-center justify-center rounded-[9px] border text-[12px] font-semibold transition-colors",
                  selected.size > 0
                    ? "border-[color-mix(in_srgb,var(--accent)_55%,transparent)] bg-[var(--accent-soft)] text-[var(--accent)] hover:border-[color-mix(in_srgb,var(--accent)_80%,transparent)] hover:bg-[color-mix(in_srgb,var(--accent)_18%,transparent)]"
                    : "border-line bg-[var(--card-bg-soft)] text-dim hover:text-ink",
                )}
                onClick={toggleSelectAll}
                title={selected.size > 0 ? "取消全部选中" : "全选当前筛选结果"}
              >
                {selected.size > 0 ? "取消选中" : "全选"}
              </button>
            )}
            <GlassButton size="sm" onClick={() => setConnectOpen(true)}>
              <Icon name="power" size={13} />
              服务器直连
            </GlassButton>
            <GlassButton
              variant="primary"
              size="sm"
              onClick={() => setEditing({ name: "", address: "" })}
            >
              <Icon name="plus" size={13} />
              添加服务器
            </GlassButton>
          </div>
        </div>

        {/* 导入方式下拉：粘贴剪贴板内容或选择 JSON 文件 */}
        {importMenu && (
          <ContextMenu
            x={importMenu.x}
            y={importMenu.y}
            entries={[
              { id: "paste", label: "粘贴导入", icon: "import" },
              { id: "file", label: "文件导入", icon: "folder" },
            ]}
            onSelect={(id) => {
              setImportMenu(null);
              if (id === "paste") void handlePasteImport();
              else if (id === "file") void submitImport("file");
            }}
            onClose={() => setImportMenu(null)}
          />
        )}

        {/* 直连已改为弹窗：页面只保留「服务器直连」入口按钮 */}
        <div ref={listRef} className="relative min-h-0 flex-1 overflow-auto p-3">
          {marquee && <div className="marquee-box" style={marquee} />}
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
                data-row-key={server.id}
                onContextMenu={(event) => handleRowContextMenu(event, server)}
                className={cx(
                  "card-row group flex items-center gap-4 rounded-[var(--radius)] border border-line bg-[var(--card-bg-soft)] px-4 py-3 transition-colors hover:bg-[var(--card-bg)]",
                  selected.has(server.id) && "is-selected",
                )}
              >
                <span className="tile h-9 w-9 text-[var(--accent)]">
                  <Icon name="server" size={16} />
                </span>
                {/* 悬浮卡片挂在名称区域：只在名称/地址上触发，不干扰右侧操作 */}
                <div
                  className="min-w-0 flex-1"
                  {...nameCard.bind(serverCardContent(server, statuses[server.address]))}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-[12.5px] font-semibold text-ink">{server.name}</span>
                    {liveNameOf(server) && (
                      <span className="truncate text-[11px] text-faint">{liveNameOf(server)}</span>
                    )}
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

      {/* 卡片右键菜单：单条与批量共用 Mod 库那套毛玻璃浮层 */}
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          entries={contextMenu.server ? singleMenuEntries() : batchMenuEntries()}
          onSelect={handleContextMenuSelect}
          onClose={() => setContextMenu(null)}
        />
      )}

      {/* 批量编辑：弹窗内实时预览，提交时逐条保存 */}
      {batchEditOpen && (
        <BatchEditServerDialog
          servers={batchTargets}
          busy={batchBusy}
          onClose={() => {
            if (batchBusy) return;
            setBatchEditOpen(false);
            setBatchTargets([]);
          }}
          onSubmit={(updates) => void submitBatchEdit(updates)}
        />
      )}

      {/* 批量删除确认：逐个移除收藏，失败逐条提示 */}
      {batchDeleteOpen && (
        <ConfirmDialog
          title="删除所选服务器"
          message={`确定从收藏中移除选中的 ${batchTargets.length} 台服务器？`}
          details={[
            "只删除本地收藏记录，不会影响服务器本身",
            "逐个删除，遇到异常会跳过并在完成后提示",
          ]}
          confirmText="删除"
          tone="danger"
          icon="trash"
          busy={batchBusy}
          onCancel={() => {
            if (batchBusy) return;
            setBatchDeleteOpen(false);
            setBatchTargets([]);
          }}
          onConfirm={() => void confirmBatchDelete()}
        />
      )}

      {/* 服务器直连弹窗：输入地址回车或点按钮即调起 Steam */}
      {connectOpen && (
        <Modal
          title="服务器直连"
          subtitle="输入地址后会调起 Steam 连接该服务器，不写入收藏"
          size="sm"
          onClose={() => setConnectOpen(false)}
          footer={
            <>
              <GlassButton size="sm" variant="ghost" onClick={() => setConnectOpen(false)}>
                取消
              </GlassButton>
              <GlassButton
                size="sm"
                variant="primary"
                onClick={handleDirectConnect}
                disabled={address.trim() === ""}
              >
                <Icon name="power" size={13} />
                直接连接
              </GlassButton>
            </>
          }
        >
          <ModalField
            label="服务器地址"
            hint="支持域名、IPv4、IPv6 与 steam:// 链接；省略端口默认 27015"
          >
            <input
              className="field font-mono"
              placeholder="如 1.2.3.4:27015"
              value={address}
              autoFocus
              spellCheck={false}
              onChange={(e) => setAddress(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleDirectConnect();
              }}
            />
          </ModalField>
        </Modal>
      )}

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
      {/* 名称悬浮卡片：portal 到 body，避免被列表滚动容器裁掉 */}
      {nameCard.node}
    </>
  );
}
