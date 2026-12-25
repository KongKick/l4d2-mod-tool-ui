// Java 后端 API 封装：地址 + 统一响应体处理
export const API_BASE = "http://127.0.0.1:8091";

// 对应 net.kick.bis.api.response.Response
export interface ApiResult<T> {
  code: string; // "0000" = 成功
  info: string;
  data: T | null;
}

export class ApiError extends Error {}

export async function apiGet<T>(path: string): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`);
  const result: ApiResult<T> = await res.json();
  if (result.code !== "0000") throw new ApiError(result.info);
  return result.data as T;
}

export async function apiPost<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result: ApiResult<T> = await res.json();
  if (result.code !== "0000") throw new ApiError(result.info);
  return result.data as T;
}

export async function apiPut<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result: ApiResult<T> = await res.json();
  if (result.code !== "0000") throw new ApiError(result.info);
  return result.data as T;
}

export async function apiDelete<T>(path: string): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, { method: "DELETE" });
  const result: ApiResult<T> = await res.json();
  if (result.code !== "0000") throw new ApiError(result.info);
  return result.data as T;
}

export type GameModDirKey = "root" | "disabled" | "workshop";

/** 游戏目录下自动定位的 Mod 目录；root / disabled / workshop 与后端契约一致 */
export interface GameModDir {
  key: GameModDirKey;
  path: string;
}

/** 游戏根目录历史记录；由后端 app_config.game_dir_history 持久化 */
export interface GameDirHistoryEntry {
  path: string;
  /** 选择时间，epoch 毫秒 */
  selectedAt: number;
}

export interface AppConfig {
  /** Left 4 Dead 2 游戏根目录（包含 left4dead2 文件夹） */
  gameDir?: string | null;
  /** 由游戏根目录派生的 addons 目录 */
  addonDir: string | null;
  /** 当前启用的启动程序路径（自定义优先，否则自动 left4dead2.exe） */
  gameExe?: string | null;
  /** 当前是否使用用户自定义启动程序 */
  gameExeCustom?: boolean | null;
  /** 当前启动程序是否真实存在；旧后端可能不返回该字段 */
  gameExeExists?: boolean | null;
  /** 最近选择的游戏根目录，最新的在前 */
  gameDirHistory?: GameDirHistoryEntry[];
  /** 游戏目录下自动定位的 Mod 目录：根目录、disabled、workshop */
  modDirs?: GameModDir[];
  /** 回收站自动清理保留天数：0 表示永不自动清理 */
  recycleRetentionDays?: number;
  /** 是否开启全局 HTTP 代理 */
  networkProxyEnabled?: boolean;
  /** HTTP 代理主机 */
  networkProxyHost?: string;
  /** HTTP 代理端口 */
  networkProxyPort?: number;
  /** 是否开启 Steam CDN 优选 IP 加速 */
  workshopIpEnabled?: boolean;
  /** 优选模式：自动测速 / 手动固定 */
  workshopIpMode?: "auto" | "manual";
  /** 手动模式固定的 IP；空表示未固定 */
  workshopFixedIp?: string | null;
  /** 工坊数据源：老唐镜像 / ZHR 镜像 */
  workshopDataSource?: WorkshopDataSource;
  /** 工坊 DNS 模式：系统 / 腾讯 / 阿里 / 自定义 */
  workshopDnsMode?: WorkshopDnsMode;
  /** 自定义工坊 DNS 地址；仅 custom 模式使用 */
  workshopDnsCustomAddress?: string | null;
  /** 是否开启工坊信息存储：下载工坊 Mod 时在 VPK 旁写 .meta */
  workshopMetaEnabled?: boolean;
  /** 是否开启 Mod 更新检测：按 24 小时周期检查带 .meta 的工坊 Mod */
  workshopUpdateCheckEnabled?: boolean;
  /** 上次成功更新检测时间，epoch 毫秒；null 表示从未检查 */
  workshopLastUpdateCheck?: number | null;
  /** 是否开启工坊翻译：打开工坊详情时自动翻译标题与描述 */
  workshopTranslateEnabled?: boolean;
  /** 工坊翻译服务商 */
  workshopTranslateProvider?: WorkshopTranslateProvider;
  /** 源语言：auto 表示自动检测 */
  workshopTranslateSourceLang?: WorkshopTranslateLanguage;
  /** 目标语言 */
  workshopTranslateTargetLang?: WorkshopTranslateLanguage;
  /** 自定义 AI 翻译 Base URL */
  workshopTranslateCustomBaseUrl?: string | null;
  /** 自定义 AI 翻译模型 ID */
  workshopTranslateCustomModelId?: string | null;
  /** 是否已保存自定义 AI API Key；后端不回传 Key */
  workshopTranslateCustomApiKeySet?: boolean;
}

/** 保存自定义启动程序，返回完整配置；path 为空表示恢复自动识别 */
export async function saveGameExe(path: string): Promise<AppConfig> {
  return apiPost<AppConfig>("/api/v1/toolConfig/gameExe", { path });
}

/** 删除一条游戏目录历史记录，返回删除后的完整配置 */
export async function deleteGameDirHistory(path: string): Promise<AppConfig> {
  return apiPost<AppConfig>("/api/v1/toolConfig/gameDirHistory/delete", { path });
}

/** 工坊翻译服务商；值与后端 WorkshopTranslateProviderEnum 保持一致 */
export type WorkshopTranslateProvider = "microsoft" | "yandex" | "custom";

/** 工坊翻译语言；值与后端 WorkshopTranslateLanguageEnum 保持一致 */
export type WorkshopTranslateLanguage =
  | "auto"
  | "zh-Hans"
  | "en"
  | "ja"
  | "ko"
  | "ru"
  | "fr"
  | "de"
  | "es";

/** 工坊数据源；值与后端 WorkshopDataSourceEnum 保持一致 */
export type WorkshopDataSource = "laoyutang" | "zhrradiant";

/** 工坊 DNS 模式；值与后端 WorkshopDnsModeEnum 保持一致 */
export type WorkshopDnsMode = "system" | "dnspod" | "alidns" | "custom";

/** 网络加速模式：auto 自动测速 / manual 手动固定 */
export type NetworkAccelerationMode = "auto" | "manual";

/** 全局 HTTP 代理状态 */
export interface NetworkProxyStatus {
  enabled: boolean;
  host: string;
  port: number;
}

/** 代理连通性测试结果 */
export interface NetworkProxyTestResult {
  ok: boolean;
  latencyMs: number | null;
  message: string;
}

/** 一条 Steam CDN 候选 IP 的测速结果 */
export interface NetworkIpOption {
  ip: string;
  category: string;
  latencyMs: number | null;
  speedBytesPerSec: number | null;
}

/** 网络加速当前状态 */
export interface NetworkAccelerationStatus {
  enabled: boolean;
  mode: NetworkAccelerationMode;
  fixedIp: string | null;
  currentIp: string | null;
  currentCategory: string | null;
  selecting: boolean;
  lastError: string | null;
  candidates: NetworkIpOption[];
}

/** 数据目录模式：default 默认 / portable 便携 / custom 自定义 / legacy 旧版 */
export type DataDirMode = "default" | "portable" | "custom" | "legacy";

/** 数据目录状态：设置页展示与切换请求的返回值 */
export interface DataDirStatus {
  dataDir: string;
  databaseFile: string;
  snapshotDir: string;
  recycleDir: string;
  logDir: string;
  mode: DataDirMode;
  portable: boolean;
  defaultDir: string;
  portableDir: string;
  portableAvailable: boolean;
  pendingDir: string | null;
  warning: string | null;
  databaseBytes: number;
  snapshotBytes: number;
  recycleBytes: number;
}

export function getDataDirStatus(): Promise<DataDirStatus> {
  return apiGet<DataDirStatus>("/api/v1/dataDir");
}

/** 登记切换请求：重启后迁移数据并切换；path 留空表示恢复默认目录 */
export function changeDataDir(path: string): Promise<boolean> {
  return apiPost<boolean>("/api/v1/dataDir/change", { path });
}

export function cancelDataDirChange(): Promise<boolean> {
  return apiPost<boolean>("/api/v1/dataDir/cancel", {});
}

// ==================== 数据清理 ====================

/** 可清理类别：新增类型只加值，后端枚举同步扩展 */
export type MaintenanceCategoryKey =
  | "db_logical_deleted"
  | "download_temp"
  | "snapshot_temp"
  | "recycle_bin";

export interface MaintenanceCategory {
  key: MaintenanceCategoryKey;
  label: string;
  description: string;
  count: number;
  bytes: number;
  cleanable: boolean;
  /** 示例条目名称，最多几条 */
  samples: string[];
}

export interface MaintenanceScanResult {
  categories: MaintenanceCategory[];
  totalBytes: number;
  totalCount: number;
}

export interface MaintenanceCleanResult {
  removedCount: number;
  freedBytes: number;
  cleanedCategories: string[];
  failures: string[];
}

/** 扫描可清理的残留；只读，不修改数据 */
export function scanMaintenance(): Promise<MaintenanceScanResult> {
  return apiGet<MaintenanceScanResult>("/api/v1/maintenance/scan");
}

/** 按类别清理；返回逐类结果，失败的类别在 failures 中 */
export function cleanMaintenance(categories: MaintenanceCategoryKey[]): Promise<MaintenanceCleanResult> {
  return apiPost<MaintenanceCleanResult>("/api/v1/maintenance/clean", { categories });
}

/** Mod 列表排序字段；与后端 /api/v1/mods?sort= 契约一致 */
export type ModSortMode = "filename" | "title" | "updated" | "loadOrder";

export interface ModInfo {
  fileName: string;
  filePath: string;
  sizeBytes: number;
  enabled: boolean;
  /** 是否禁用：由后端按文件所在目录写入 mod_meta.disabled，与 enabled 互为反值 */
  disabled: boolean;
  location: "root" | "disabled" | "workshop";
  lastModified: number;
  vpkVersion: number; // 0 = 解析失败
  fileCount: number; // -1 = 解析失败
  primaryTag: string; // 一级标签：地图/人物/武器/其他
  secondaryTags: string[]; // 二级标签：角色名/武器类型/战役名
  hidden: boolean; // 是否隐藏：仅折叠列表，不影响游戏加载
  title: string; // addoninfo 中的 Mod 名称
  author: string;
  version: string;
  desc: string;
  /** 工坊 ID；没有 .meta 时为 null */
  workshopId?: string | null;
  /** 是否有工坊新版本；更新检测关闭或没有 .meta 时为 false */
  hasUpdate?: boolean;
  /** VPK 解析失败原因；解析成功或未解析时为 null */
  parseError: string | null;
}

/** 地图章节：与后端 ModChapterDTO 字段一致 */
export interface ModChapter {
  code: string;
  title: string;
  modes: string[];
}

/** Mod 详情：列表字段 + 预览图与地图信息 */
export interface ModDetail extends ModInfo {
  /** 预览图 data URL；没有可用图片或原图过大时为 null */
  previewImage: string | null;
  /** 预览图流式接口（相对后端）；存在预览图时返回，previewImage 为 null 时前端优先使用 */
  previewUrl?: string | null;
  /** 地图战役名（多个用 " / " 分隔）；非地图为 null */
  campaign: string | null;
  /** 地图章节；非地图为空数组 */
  chapters: ModChapter[];
  /** 创意工坊页面链接；没有时为 null */
  workshopUrl: string | null;
  /** VPK 解析失败原因；解析成功或未解析时为 null */
  parseError: string | null;
}

export function getModDetail(fileName: string): Promise<ModDetail> {
  return apiGet<ModDetail>(`/api/v1/mods/detail?fileName=${encodeURIComponent(fileName)}`);
}

// ==================== VPK 浏览内容 / 编辑 ====================

/** VPK 内部单个条目；path 已包含完整目录，前端据此建树 */
export interface VpkEntry {
  path: string;
  /** 条目完整大小（preload + 数据段） */
  sizeBytes: number;
  /** 是否位于外部卷（xxx_001.vpk），外部条目当前只读展示 */
  external: boolean;
}

/** 一次浏览请求的目录树摘要 */
export interface VpkContent {
  version: number;
  fileCount: number;
  totalBytes: number;
  /** 是否允许进入编辑会话；v2 / 多卷为 false */
  editable: boolean;
  editBlockedReason: string | null;
  /** 条目过多时后端只返回前一部分 */
  truncated: boolean;
  entries: VpkEntry[];
}

/** VPK 文本条目；encoding/newline 用于保存时按原格式写回 */
export interface VpkTextFile {
  path: string;
  content: string;
  encoding: "utf-8" | "utf-8-bom" | "utf-16le" | "utf-16be" | "gb18030" | string;
  newline: "crlf" | "lf" | string;
  sizeBytes: number;
  truncated: boolean;
}

/** 写时复制编辑会话；不可编辑时 sessionId 为 null */
export interface VpkEditSession {
  sessionId: string | null;
  fileName: string;
  editable: boolean;
  editBlockedReason: string | null;
  dirtyCount: number;
}

/** 写入工作区后的文件状态 */
export interface VpkEditFile {
  path: string;
  sizeBytes: number;
  dirtyCount: number;
}

/** .vtf 贴图预览：元信息 + 最高分辨率 mipmap 解码后的 PNG（base64） */
export interface VpkVtfPreview {
  path: string;
  width: number;
  height: number;
  formatCode: number;
  formatName: string;
  mipmapCount: number;
  frames: number;
  flags: number;
  /** 是否成功解码；false 时 imageBase64 为 null 且 reason 说明原因 */
  decodable: boolean;
  reason: string | null;
  imageBase64: string | null;
}

/** .pcf 粒子文件只读结构预览：属性键值对 */
export interface VpkPcfProperty {
  name: string;
  value: string;
}

/** .pcf 粒子组件（渲染器 / 初始化器 / 操作符 / 发射器 / 子粒子等） */
export interface VpkPcfComponent {
  name: string;
  type: string;
  functionName: string;
  properties: VpkPcfProperty[];
}

/** .pcf 粒子系统定义 */
export interface VpkPcfSystem {
  name: string;
  type: string;
  material: string | null;
  properties: VpkPcfProperty[];
  renderers: VpkPcfComponent[];
  initializers: VpkPcfComponent[];
  operators: VpkPcfComponent[];
  emitters: VpkPcfComponent[];
  children: VpkPcfComponent[];
  constraints: VpkPcfComponent[];
  forces: VpkPcfComponent[];
}

/** .pcf 粒子文件预览结果 */
export interface VpkPcfPreview {
  path: string;
  encodingVersion: number;
  formatLabel: string;
  elementCount: number;
  systemCount: number;
  decodable: boolean;
  reason: string | null;
  systems: VpkPcfSystem[];
}

/** .bsp 地图 worldspawn / 实体键值属性 */
export interface VpkBspProperty {
  name: string;
  value: string;
}

/** .bsp 地图实体类型统计 */
export interface VpkBspClassCount {
  className: string;
  count: number;
}

/** .bsp 地图实体详情 */
export interface VpkBspEntity {
  className: string;
  targetName: string;
  origin: string;
  properties: VpkBspProperty[];
}

/** .bsp 地图引用的材质/贴图 */
export interface VpkBspTexture {
  name: string;
  width: number;
  height: number;
}

/** .bsp 地图世界模型包围盒 */
export interface VpkBspBounds {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

/** .bsp 非空 lump 概览 */
export interface VpkBspLump {
  index: number;
  name: string;
  offset: number;
  length: number;
  version: number;
}

/** .bsp 地图文件只读结构预览 */
export interface VpkBspPreview {
  path: string;
  fileSize: number;
  formatVersion: number;
  decodable: boolean;
  reason: string | null;
  entityCount: number;
  entityClassCount: number;
  textureTotalCount: number;
  texturesTruncated: boolean;
  entityListTruncated: boolean;
  planeCount: number;
  vertexCount: number;
  faceCount: number;
  modelCount: number;
  brushCount: number;
  leafCount: number;
  nodeCount: number;
  areaCount: number;
  cubemapCount: number;
  overlayCount: number;
  bounds: VpkBspBounds | null;
  mapProperties: VpkBspProperty[];
  entityClasses: VpkBspClassCount[];
  entities: VpkBspEntity[];
  textures: VpkBspTexture[];
  lumps: VpkBspLump[];
}

/** .nav 导航网格包围盒 */
export interface VpkNavBounds {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

/** .nav 单个导航区域摘要 */
export interface VpkNavArea {
  id: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  z: number;
  attributes: number;
  spawnFlags: number;
  connectionCount: number;
  connectionMask: number;
  hidingSpotCount: number;
  placeId: number;
}

/** .nav 梯子摘要 */
export interface VpkNavLadder {
  id: number;
  width: number;
  length: number;
  topX: number;
  topY: number;
  topZ: number;
  bottomX: number;
  bottomY: number;
  bottomZ: number;
  direction: number;
  topForwardArea: number;
  topLeftArea: number;
  topRightArea: number;
  topBehindArea: number;
  bottomArea: number;
}

/** .nav 导航网格文件只读预览 */
export interface VpkNavPreview {
  path: string;
  fileSize: number;
  formatVersion: number;
  subVersion: number;
  decodable: boolean;
  reason: string | null;
  analyzed: boolean;
  navName: string | null;
  places: string[];
  areaCount: number;
  ladderCount: number;
  hidingSpotCount: number;
  connectionCount: number;
  isolatedAreaCount: number;
  areasTruncated: boolean;
  bounds: VpkNavBounds | null;
  areas: VpkNavArea[];
  ladders: VpkNavLadder[];
}

/** 保存回 VPK 的结果 */
export interface VpkCommitResult {
  fileName: string;
  fileCount: number;
  dirtyCount: number;
  sizeBytes: number;
  backupPath: string | null;
}

/** 读取 VPK 目录树摘要；不读取文件正文 */
export function getVpkContent(fileName: string): Promise<VpkContent> {
  return apiGet<VpkContent>(`/api/v1/mods/vpk/entries?fileName=${encodeURIComponent(fileName)}`);
}

/** 图片/二进制预览地址；img 直接使用，避免 JSON base64 膨胀 */
export function getVpkFileUrl(fileName: string, path: string, maxBytes = 32 * 1024 * 1024): string {
  return `${API_BASE}/api/v1/mods/vpk/file?fileName=${encodeURIComponent(fileName)}&path=${encodeURIComponent(path)}&maxBytes=${maxBytes}`;
}

/** 读取 .vtf 贴图并解码为 PNG 预览 */
export function getVpkVtfPreview(fileName: string, path: string): Promise<VpkVtfPreview> {
  return apiGet<VpkVtfPreview>(
    `/api/v1/mods/vpk/vtf?fileName=${encodeURIComponent(fileName)}&path=${encodeURIComponent(path)}`,
  );
}

/** 读取编辑会话中的 .vtf 预览（工作区有替换时返回替换后的贴图） */
export function getVpkEditVtfPreview(sessionId: string, path: string): Promise<VpkVtfPreview> {
  return apiGet<VpkVtfPreview>(
    `/api/v1/mods/vpk/edit-session/${encodeURIComponent(sessionId)}/vtf?path=${encodeURIComponent(path)}`,
  );
}

/** 读取 .pcf 粒子文件并返回只读结构预览 */
export function getVpkPcfPreview(fileName: string, path: string): Promise<VpkPcfPreview> {
  return apiGet<VpkPcfPreview>(
    `/api/v1/mods/vpk/pcf?fileName=${encodeURIComponent(fileName)}&path=${encodeURIComponent(path)}`,
  );
}

/** 读取编辑会话中的 .pcf 结构预览（工作区有替换时返回替换后的文件） */
export function getVpkEditPcfPreview(sessionId: string, path: string): Promise<VpkPcfPreview> {
  return apiGet<VpkPcfPreview>(
    `/api/v1/mods/vpk/edit-session/${encodeURIComponent(sessionId)}/pcf?path=${encodeURIComponent(path)}`,
  );
}

/** 读取 .bsp 地图文件并返回只读结构预览 */
export function getVpkBspPreview(fileName: string, path: string): Promise<VpkBspPreview> {
  return apiGet<VpkBspPreview>(
    `/api/v1/mods/vpk/bsp?fileName=${encodeURIComponent(fileName)}&path=${encodeURIComponent(path)}`,
  );
}

/** 读取编辑会话中的 .bsp 结构预览（工作区有替换时返回替换后的文件） */
export function getVpkEditBspPreview(sessionId: string, path: string): Promise<VpkBspPreview> {
  return apiGet<VpkBspPreview>(
    `/api/v1/mods/vpk/edit-session/${encodeURIComponent(sessionId)}/bsp?path=${encodeURIComponent(path)}`,
  );
}

/** 读取 .nav 导航网格文件并返回只读预览 */
export function getVpkNavPreview(fileName: string, path: string): Promise<VpkNavPreview> {
  return apiGet<VpkNavPreview>(
    `/api/v1/mods/vpk/nav?fileName=${encodeURIComponent(fileName)}&path=${encodeURIComponent(path)}`,
  );
}

/** 读取编辑会话中的 .nav 预览（工作区有替换时返回替换后的文件） */
export function getVpkEditNavPreview(sessionId: string, path: string): Promise<VpkNavPreview> {
  return apiGet<VpkNavPreview>(
    `/api/v1/mods/vpk/edit-session/${encodeURIComponent(sessionId)}/nav?path=${encodeURIComponent(path)}`,
  );
}

/** 模型骨骼（绑定姿势的世界坐标，Source 坐标系：X 前 / Y 左 / Z 上） */
export interface VpkModelBone {
  index: number;
  name: string;
  /** 父骨骼下标；-1 表示根骨骼 */
  parent: number;
  x: number;
  y: number;
  z: number;
}

/** 模型网格在二进制网格数据中的位置 */
export interface VpkModelMesh {
  bodypartIndex: number;
  modelIndex: number;
  meshIndex: number;
  /** 材质下标，对应 VpkModelPreview.materials */
  materialIndex: number;
  materialName: string;
  /** 顶点在二进制数据中的起始下标（单位：顶点） */
  vertexOffset: number;
  vertexCount: number;
  /** 索引在二进制数据中的起始下标（单位：索引） */
  indexOffset: number;
  indexCount: number;
  triangleCount: number;
}

/** 模型部件：Body 部件与模型变体的组合 */
export interface VpkModelPart {
  bodypartIndex: number;
  bodypartName: string;
  modelIndex: number;
  modelName: string;
  vertexCount: number;
  triangleCount: number;
  meshes: VpkModelMesh[];
}

/** 模型材质：MDL 贴图槽位与 .vmt/.vtf 查找结果 */
export interface VpkModelMaterial {
  index: number;
  name: string;
  vmtPath: string | null;
  texturePath: string | null;
  /** ready / vmt-missing / vtf-missing */
  status: "ready" | "vmt-missing" | "vtf-missing" | string;
  /** 基础贴图所在位置（如“当前 VPK”“addons/xxx.vpk”）；贴图找不到时为 null */
  textureSource: string | null;
  tintR: number;
  tintG: number;
  tintB: number;
  translucent: boolean;
  alphaTest: boolean;
}

/** .mdl / .vvd / .vtx 三件套的只读预览元信息（LOD0） */
export interface VpkModelPreview {
  decodable: boolean;
  reason: string | null;
  path: string;
  mdlPath: string;
  vvdPath: string | null;
  vtxPath: string | null;
  phyPath: string | null;
  mdlSize: number;
  formatVersion: number;
  checksum: number;
  modelName: string;
  flags: number;
  warnings: string[];
  vertexCount: number;
  triangleCount: number;
  skippedTriangleCount: number;
  boneCount: number;
  bones: VpkModelBone[];
  parts: VpkModelPart[];
  materials: VpkModelMaterial[];
  sequenceCount: number;
  sequences: string[];
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

/** .phy 物理碰撞体摘要 */
export interface VpkPhySolid {
  index: number;
  name: string;
  dataLength: number;
  mass: number;
  surfaceProp: string;
  damping: number;
  rotDamping: number;
  inertia: number;
  volume: number;
}

/** .phy 物理碰撞文件只读信息（文件头 + 碰撞体参数 + 编辑参数） */
export interface VpkPhyInfo {
  path: string;
  fileSize: number;
  headerSize: number;
  id: number;
  solidCount: number;
  checksum: number;
  decodable: boolean;
  reason: string | null;
  totalMass: number;
  rootName: string | null;
  solids: VpkPhySolid[];
}

/** 读取模型三件套元信息与 LOD0 网格布局 */
export function getVpkModelPreview(fileName: string, path: string): Promise<VpkModelPreview> {
  return apiGet<VpkModelPreview>(
    `/api/v1/mods/vpk/model?fileName=${encodeURIComponent(fileName)}&path=${encodeURIComponent(path)}`,
  );
}

/** 读取编辑会话中的模型预览（工作区有替换时优先替换后的版本） */
export function getVpkEditModelPreview(sessionId: string, path: string): Promise<VpkModelPreview> {
  return apiGet<VpkModelPreview>(
    `/api/v1/mods/vpk/edit-session/${encodeURIComponent(sessionId)}/model?path=${encodeURIComponent(path)}`,
  );
}

/** 模型网格二进制数据地址（L4MM 格式：44 字节头 + 顶点 + uint32 索引） */
export function getVpkModelMeshUrl(fileName: string, path: string): string {
  return `${API_BASE}/api/v1/mods/vpk/model/mesh?fileName=${encodeURIComponent(fileName)}&path=${encodeURIComponent(path)}`;
}

/** 编辑会话中的模型网格二进制数据地址 */
export function getVpkEditModelMeshUrl(sessionId: string, path: string): string {
  return `${API_BASE}/api/v1/mods/vpk/edit-session/${encodeURIComponent(sessionId)}/model/mesh?path=${encodeURIComponent(path)}`;
}

/** 拉取模型网格二进制；后端返回 JSON 错误体时转成 ApiError */
export async function fetchVpkModelMesh(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url);
  const contentType = res.headers.get("content-type") ?? "";
  if (!res.ok || !contentType.includes("application/octet-stream")) {
    let info = `读取模型网格失败（HTTP ${res.status}）`;
    try {
      const parsed = (await res.json()) as ApiResult<unknown>;
      if (parsed.info) info = parsed.info;
    } catch {
      // 非 JSON 错误体时沿用上面的通用提示
    }
    throw new ApiError(info);
  }
  return res.arrayBuffer();
}

/** 读取模型材质引用的贴图（非 VPK 条目，由后端跨 VPK 查找并解码为 PNG） */
export function getVpkModelTexture(fileName: string, path: string): Promise<VpkVtfPreview> {
  return apiGet<VpkVtfPreview>(
    `/api/v1/mods/vpk/model/texture?fileName=${encodeURIComponent(fileName)}&path=${encodeURIComponent(path)}`,
  );
}

/** 读取编辑会话中的模型贴图 */
export function getVpkEditModelTexture(sessionId: string, path: string): Promise<VpkVtfPreview> {
  return apiGet<VpkVtfPreview>(
    `/api/v1/mods/vpk/edit-session/${encodeURIComponent(sessionId)}/model/texture?path=${encodeURIComponent(path)}`,
  );
}

/** 读取 .phy 物理碰撞文件信息 */
export function getVpkPhyInfo(fileName: string, path: string): Promise<VpkPhyInfo> {
  return apiGet<VpkPhyInfo>(
    `/api/v1/mods/vpk/phy?fileName=${encodeURIComponent(fileName)}&path=${encodeURIComponent(path)}`,
  );
}

/** 读取编辑会话中的 .phy 信息（工作区有替换时优先替换后的版本） */
export function getVpkEditPhyInfo(sessionId: string, path: string): Promise<VpkPhyInfo> {
  return apiGet<VpkPhyInfo>(
    `/api/v1/mods/vpk/edit-session/${encodeURIComponent(sessionId)}/phy?path=${encodeURIComponent(path)}`,
  );
}

/**
 * 把模型（LOD0 · 绑定姿势）导出为 OBJ 文本文件，返回写入的绝对路径。
 *
 * @param targetPath 桌面端保存对话框选定的绝对路径，必须以 .obj 结尾
 * @param sessionId  可选编辑会话 ID；工作区有修改时导出修改后的版本
 */
export function exportVpkObj(
  fileName: string,
  path: string,
  targetPath: string,
  sessionId?: string,
): Promise<string> {
  return apiPost<string>("/api/v1/mods/vpk/export-obj", {
    fileName,
    path,
    targetPath,
    sessionId: sessionId ?? null,
  });
}

/** 读取文本预览；maxBytes 默认 256KB */
export function getVpkText(
  fileName: string,
  path: string,
  maxBytes = 256 * 1024,
): Promise<VpkTextFile> {
  return apiGet<VpkTextFile>(
    `/api/v1/mods/vpk/text?fileName=${encodeURIComponent(fileName)}&path=${encodeURIComponent(path)}&maxBytes=${maxBytes}`,
  );
}

/** 创建编辑会话；不可编辑时返回 editable=false 与原因 */
export function beginVpkEdit(fileName: string): Promise<VpkEditSession> {
  return apiPost<VpkEditSession>("/api/v1/mods/vpk/edit-session", { fileName });
}

/** 读取编辑会话中的文本（优先返回工作区版本） */
export function getVpkEditText(sessionId: string, path: string): Promise<VpkTextFile> {
  return apiGet<VpkTextFile>(
    `/api/v1/mods/vpk/edit-session/${encodeURIComponent(sessionId)}/text?path=${encodeURIComponent(path)}`,
  );
}

/** 编辑会话中的原始字节预览地址；工作区有替换时返回替换后的内容 */
export function getVpkEditFileUrl(
  sessionId: string,
  path: string,
  version = 0,
  maxBytes = 32 * 1024 * 1024,
): string {
  return `${API_BASE}/api/v1/mods/vpk/edit-session/${encodeURIComponent(sessionId)}/file?path=${encodeURIComponent(path)}&maxBytes=${maxBytes}&v=${version}`;
}

/** 单个导入替换文件的体积上限，与后端 MAX_REPLACE_BYTES 保持一致 */
export const VPK_MAX_REPLACE_BYTES = 256 * 1024 * 1024;

/** 用本地文件替换 VPK 内已有条目；只写入编辑工作区，不立即修改原 VPK */
export async function uploadVpkBinary(
  sessionId: string,
  path: string,
  file: File,
): Promise<VpkEditFile> {
  const form = new FormData();
  form.append("file", file, file.name || "replacement.bin");
  const res = await fetch(
    `${API_BASE}/api/v1/mods/vpk/edit-session/${encodeURIComponent(sessionId)}/binary?path=${encodeURIComponent(path)}`,
    { method: "POST", body: form },
  );
  const text = await res.text();
  let result: ApiResult<VpkEditFile> | null = null;
  try {
    result = JSON.parse(text) as ApiResult<VpkEditFile>;
  } catch {
    result = null;
  }
  if (!res.ok) {
    throw new ApiError(result?.info || `上传失败（HTTP ${res.status}）`);
  }
  if (!result) throw new ApiError("上传响应格式异常");
  if (result.code !== "0000") throw new ApiError(result.info);
  return result.data as VpkEditFile;
}

/** 把编辑器内容写回会话工作区，不立即改原 VPK */
export function saveVpkEditText(
  sessionId: string,
  path: string,
  content: string,
  encoding: string,
  newline: string,
): Promise<VpkEditFile> {
  return apiPut<VpkEditFile>(
    `/api/v1/mods/vpk/edit-session/${encodeURIComponent(sessionId)}/text?path=${encodeURIComponent(path)}`,
    { content, encoding, newline },
  );
}

/** 把工作区脏文件重建回 VPK */
export function commitVpkEdit(sessionId: string): Promise<VpkCommitResult> {
  return apiPost<VpkCommitResult>(
    `/api/v1/mods/vpk/edit-session/${encodeURIComponent(sessionId)}/commit`,
    {},
  );
}

/** 放弃编辑会话并删除临时工作区 */
export function cancelVpkEdit(sessionId: string): Promise<boolean> {
  return apiDelete<boolean>(`/api/v1/mods/vpk/edit-session/${encodeURIComponent(sessionId)}`);
}

/**
 * 把 VPK 内的 .nuc 脚本解密后另存为 .nut 源码文件，返回写入的绝对路径。
 *
 * @param targetPath 桌面端保存对话框选定的绝对路径，必须以 .nut 结尾
 * @param sessionId  可选编辑会话 ID；工作区已有修改时导出修改后的版本
 */
export function exportVpkNut(
  fileName: string,
  path: string,
  targetPath: string,
  sessionId?: string,
): Promise<string> {
  return apiPost<string>("/api/v1/mods/vpk/export-nut", {
    fileName,
    path,
    targetPath,
    sessionId: sessionId ?? null,
  });
}

/** 拉取 Mod 列表；排序由后端完成，前端只负责传字段与方向 */
export function listMods(sort: ModSortMode, asc: boolean): Promise<ModInfo[]> {
  return apiGet<ModInfo[]>(`/api/v1/mods?sort=${encodeURIComponent(sort)}&asc=${asc}`);
}

/** 扫描时检测到的外部改名：文件身份不变但文件名变了 */
export interface ModRenameNotice {
  oldFileName: string;
  newFileName: string;
  migrated: boolean;
}

/** 取走并清空改名提示；取走即清空，不会重复提示 */
export function getModRenameNotices(): Promise<ModRenameNotice[]> {
  return apiGet<ModRenameNotice[]>("/api/v1/mods/rename-notices");
}

/** addonlist.txt 当前状态：条目顺序即游戏加载顺序 */
export interface ModLoadOrder {
  exists: boolean;
  order: string[];
}

export function getModLoadOrder(): Promise<ModLoadOrder> {
  return apiGet<ModLoadOrder>("/api/v1/mods/load-order");
}

export function saveModLoadOrder(fileNames: string[]): Promise<boolean> {
  return apiPost<boolean>("/api/v1/mods/load-order", { fileNames });
}

export interface BatchOpResult {
  fileName: string;
  status: "success" | "failed";
  message: string;
}

export function batchOps(
  action: "enable" | "disable",
  fileNames: string[],
): Promise<BatchOpResult[]> {
  return apiPost<BatchOpResult[]>("/api/v1/mods/batch", { action, fileNames });
}

/** 将创意工坊目录中的 Mod 转移到 addons 根目录（转移后即启用） */
export function transferMod(fileName: string): Promise<boolean> {
  return apiPost<boolean>("/api/v1/mods/transfer", { fileName });
}

/** 重命名 Mod 文件：后端同步标签索引与 addonlist 条目，工坊文件会被拒绝 */
export function renameMod(fileName: string, newFileName: string): Promise<boolean> {
  return apiPost<boolean>("/api/v1/mods/rename", { fileName, newFileName });
}

/** 隐藏/取消隐藏：只写本地索引，不改文件名，不影响游戏加载 */
export function setModHidden(fileName: string, hidden: boolean): Promise<boolean> {
  return apiPost<boolean>("/api/v1/mods/hidden", { fileName, hidden });
}

/** 删除 Mod：移入回收站，可在回收站恢复 */
export function deleteMod(fileName: string): Promise<boolean> {
  return apiPost<boolean>("/api/v1/mods/delete", { fileName });
}

// ==================== 回收站 ====================

export type RecycleKind = "mod" | "snapshot" | "backup";
export type RecycleConflictStrategy = "skip" | "overwrite" | "rename";

/** 回收站条目 */
export interface RecycleItem {
  id: string;
  kind: RecycleKind;
  title: string;
  originalName: string;
  originalPath: string;
  originalLocation: string | null;
  originalRoot: string | null;
  sizeBytes: number;
  fileCount: number;
  payloadDir: string;
  deletedAt: string;
  /** 记录创建时间（ISO-8601），用于排序 */
  createdAt?: string | null;
  /** 记录最后更新时间（ISO-8601），用于排序 */
  updatedAt?: string | null;
  corrupt?: boolean;
  error?: string | null;
}

export interface RecycleRestorePlanItem {
  id: string;
  kind: RecycleKind;
  title: string;
  targetPath: string | null;
  conflict: boolean;
  restorable: boolean;
  detail: string | null;
}

export interface RecycleRestorePlan {
  items: RecycleRestorePlanItem[];
  targetRoot: string | null;
  hasConflict: boolean;
  restorableCount: number;
  conflictCount: number;
  blockedCount: number;
}

export interface RecycleRestoreResult {
  restored: number;
  skipped: number;
  failed: number;
  messages: string[];
}

/** 回收站条目内文件 */
export interface RecyclePayloadFile {
  name: string;
  size: number;
  sidecar: boolean;
}

/** 回收站 Mod 清单信息 */
export interface RecycleModInfo {
  primaryTag: string;
  secondaryTags: string[];
  hidden: boolean;
  loadOrderValue: string | null;
  loadOrderIndex: number | null;
}

/** 回收站快照清单信息 */
export interface RecycleSnapshotInfo {
  snapshotId: string;
  name: string;
  type: string | null;
  createdAt: string | null;
  itemCount: number;
  hasAddonList: boolean;
}

/** 回收站条目详情：基础字段同列表，额外携带清单内专属数据 */
export interface RecycleItemDetail extends RecycleItem {
  files: RecyclePayloadFile[] | null;
  mod: RecycleModInfo | null;
  snapshot: RecycleSnapshotInfo | null;
}

/** 回收站条目排序字段；与后端 /api/v1/recycle?sort= 契约一致 */
export type RecycleSortMode = "filename" | "title" | "createdAt" | "updatedAt";

export function listRecycle(
  kind?: RecycleKind,
  sort?: RecycleSortMode,
  asc?: boolean,
): Promise<RecycleItem[]> {
  const params = new URLSearchParams();
  if (kind) params.set("kind", kind);
  if (sort) params.set("sort", sort);
  if (asc !== undefined) params.set("asc", String(asc));
  const query = params.toString();
  return apiGet<RecycleItem[]>(`/api/v1/recycle${query ? `?${query}` : ""}`);
}

/** 读取单个条目详情 */
export function getRecycleDetail(id: string): Promise<RecycleItemDetail> {
  return apiGet<RecycleItemDetail>(`/api/v1/recycle/${encodeURIComponent(id)}`);
}

/** 恢复预检：只计算目标位置与冲突，不改动磁盘 */
export function planRecycleRestore(
  ids: string[],
  targetRoot?: string | null,
): Promise<RecycleRestorePlan> {
  return apiPost<RecycleRestorePlan>("/api/v1/recycle/plan", { ids, targetRoot: targetRoot ?? null });
}

export function restoreRecycle(
  ids: string[],
  strategy: RecycleConflictStrategy,
  targetRoot?: string | null,
): Promise<RecycleRestoreResult> {
  return apiPost<RecycleRestoreResult>("/api/v1/recycle/restore", {
    ids,
    targetRoot: targetRoot ?? null,
    strategy,
  });
}

/** 彻底删除：不可恢复 */
export function purgeRecycle(ids: string[]): Promise<number> {
  return apiPost<number>("/api/v1/recycle/purge", { ids });
}

export function emptyRecycle(): Promise<number> {
  return apiPost<number>("/api/v1/recycle/empty", {});
}

/** 保存回收站自动清理保留天数；0 表示永不清理 */
export function saveRecycleRetention(days: number): Promise<boolean> {
  return apiPost<boolean>("/api/v1/toolConfig/recycleRetention", { days });
}

/** 保存工坊数据源；切换后下一次列表/解析请求立即生效 */
export function saveWorkshopDataSource(source: WorkshopDataSource): Promise<boolean> {
  return apiPost<boolean>("/api/v1/toolConfig/workshopDataSource", { source });
}

/** 保存工坊 DNS；保存后下一次工坊列表/详情/链接解析请求立即使用新 DNS */
export function saveWorkshopDns(mode: WorkshopDnsMode, customAddress = ""): Promise<boolean> {
  return apiPost<boolean>("/api/v1/toolConfig/workshopDns", { mode, customAddress });
}

/** 保存工坊数据设置：信息存储与 Mod 更新检测 */
export function saveWorkshopData(metaEnabled: boolean, updateCheckEnabled: boolean): Promise<boolean> {
  return apiPost<boolean>("/api/v1/toolConfig/workshopData", { metaEnabled, updateCheckEnabled });
}

/** 保存工坊翻译设置；customApiKey 留空表示保留已保存的 Key */
export function saveWorkshopTranslate(payload: {
  enabled: boolean;
  provider: WorkshopTranslateProvider;
  sourceLang: WorkshopTranslateLanguage;
  targetLang: WorkshopTranslateLanguage;
  customBaseUrl: string;
  customModelId: string;
  customApiKey: string;
}): Promise<boolean> {
  return apiPost<boolean>("/api/v1/toolConfig/workshopTranslate", payload);
}

/** Mod 更新检测结果；与后端 WorkshopUpdateCheckResponseDTO 一致 */
export interface WorkshopUpdateCheckResult {
  checked: boolean;
  checkedCount: number;
  updateCount: number;
  unavailableCount: number;
  failedCount: number;
  files: string[];
  checkedAt?: string | null;
  checkedAtMillis?: number | null;
  message?: string | null;
}

/** 立即执行一次 Mod 更新检测 */
export function checkWorkshopUpdates(): Promise<WorkshopUpdateCheckResult> {
  return apiPost<WorkshopUpdateCheckResult>("/api/v1/workshop/updates/check", {});
}

/** 读取 Steam CDN 优选 IP 当前状态与候选列表 */
export function getNetworkAcceleration(): Promise<NetworkAccelerationStatus> {
  return apiGet<NetworkAccelerationStatus>("/api/v1/network/acceleration");
}

/** 读取全局 HTTP 代理设置 */
export function getNetworkProxy(): Promise<NetworkProxyStatus> {
  return apiGet<NetworkProxyStatus>("/api/v1/network/proxy");
}

/** 保存全局 HTTP 代理设置；保存后下一次出站请求立即使用新代理 */
export function saveNetworkProxy(payload: {
  enabled: boolean;
  host: string;
  port: number;
}): Promise<NetworkProxyStatus> {
  return apiPost<NetworkProxyStatus>("/api/v1/network/proxy", payload);
}

/** 测试候选代理是否能连通；不会修改已保存设置 */
export function testNetworkProxy(payload: {
  host: string;
  port: number;
}): Promise<NetworkProxyTestResult> {
  return apiPost<NetworkProxyTestResult>("/api/v1/network/proxy/test", payload);
}

/** 保存网络加速设置；保存后后端会按新设置重新优选或切换固定 IP */
export function saveNetworkAcceleration(payload: {
  enabled: boolean;
  mode: NetworkAccelerationMode;
  fixedIp?: string | null;
}): Promise<NetworkAccelerationStatus> {
  return apiPost<NetworkAccelerationStatus>("/api/v1/network/acceleration", payload);
}

/** 重新拉取 IP 池并测速优选 */
export function refreshNetworkAcceleration(): Promise<NetworkAccelerationStatus> {
  return apiPost<NetworkAccelerationStatus>("/api/v1/network/acceleration/refresh", {});
}

/** Steam 图片 CDN 域名：只有这些域名才走本地代理 */
const STEAM_IMAGE_HOSTS = new Set(["cdn.steamusercontent.com", "images.steamusercontent.com"]);

/** zhrradiant 的图片已经由它的加速器处理，但加速器要求 ZHR Referer，需由本地后端透明转发 */
const ZHR_IMAGE_ACCELERATOR_SUFFIX = ".zhrradiantcos.top";

/** 工坊图片代理的缓存版本号：图片处理逻辑变更时递增，避免浏览器继续用旧的失败响应 */
const WORKSHOP_IMAGE_CACHE_REV = "4";

/**
 * 把 Steam 图片和 ZHR 加速图片换成后端代理地址。
 *
 * <p>Steam 图片由后端按当前优选 IP 拨号，但保留原域名 Host 与 TLS SNI；
 * ZHR 图片由后端补 Referer 后直连转发，不使用优选 IP；其他域名原样返回。
 */
export function workshopImageUrl(url: string | null | undefined): string {
  if (!url) return "";
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    // ZHR 的图片加速器拒绝无 Referer 的浏览器请求，交给本地后端补 Referer 透明转发；
    // 后端对该域名不读取优选 IP，只做直连，不会二次加速。
    if (host.endsWith(ZHR_IMAGE_ACCELERATOR_SUFFIX)) {
      return `${API_BASE}/api/v1/workshop/image?url=${encodeURIComponent(url)}&rev=${WORKSHOP_IMAGE_CACHE_REV}`;
    }
    if (parsed.protocol !== "https:" || !STEAM_IMAGE_HOSTS.has(host)) {
      return url;
    }
    return `${API_BASE}/api/v1/workshop/image?url=${encodeURIComponent(url)}&rev=${WORKSHOP_IMAGE_CACHE_REV}`;
  } catch {
    return url;
  }
}

export function setTags(
  fileName: string,
  primaryTag: string,
  secondaryTags: string[],
): Promise<boolean> {
  return apiPost<boolean>("/api/v1/mods/tags", { fileName, primaryTag, secondaryTags });
}

/** 导出 ZIP 结果：输出路径与写入统计 */
export interface ExportZipResult {
  outputPath: string;
  totalFiles: number;
  exportedFiles: number;
}

/** 导出 ZIP 进度：字段与后端 ModExportProgress 一致 */
export interface ModExportProgress {
  stage: "preparing" | "packing" | "done" | "failed";
  message: string;
  current: number;
  total: number;
  percent: number;
  processedBytes: number;
  totalBytes: number;
  currentFile: string | null;
  error: string | null;
}

/** 导出进度 SSE 端点 */
export const EXPORT_ZIP_STREAM_URL = `${API_BASE}/api/v1/mods/export-zip/stream`;

/** 把选中的 Mod 打包为 ZIP；includeExtra 附带预览图与 .meta，renameToTitle 按标题重命名 */
export function exportZip(
  fileNames: string[],
  outputPath: string,
  includeExtra: boolean,
  renameToTitle: boolean,
): Promise<ExportZipResult> {
  return apiPost<ExportZipResult>("/api/v1/mods/export-zip", {
    fileNames,
    outputPath,
    includeExtra,
    renameToTitle,
  });
}

/** 移动 Mod 文件的汇总结果 */
export interface MoveModsResult {
  successCount: number;
  failCount: number;
  errors: string[];
}

/** 把选中的 Mod 移到指定目录（移出 addons，游戏不再加载） */
export function moveMods(fileNames: string[], targetDir: string): Promise<MoveModsResult> {
  return apiPost<MoveModsResult>("/api/v1/mods/move", { fileNames, targetDir });
}

export interface ModImportResult {
  source: string;
  fileName: string;
  status: "imported" | "skipped" | "failed";
  message: string;
}

export function importMods(paths: string[]): Promise<ModImportResult[]> {
  return apiPost<ModImportResult[]>("/api/v1/mods/import", { paths });
}

export function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return (bytes / 1024 / 1024 / 1024).toFixed(2) + " GB";
  if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + " MB";
  return Math.max(1, Math.round(bytes / 1024)) + " KB";
}

// ==================== 快照 ====================

export type SnapshotType = "filename" | "full";

/** 快照列表排序字段；与后端 /api/v1/snapshots?sort= 契约一致 */
export type SnapshotSortMode = "name" | "createdAt" | "updatedAt";

export interface SnapshotSummary {
  id: string;
  name: string;
  type: SnapshotType;
  createdAt: string;
  /** 最后更新时间（epoch 毫秒）；后端读取失败时为 null */
  updatedAt?: number | null;
  sourceRoot: string;
  itemCount: number;
  totalBytes: number;
  directory: string;
  hasAddonList: boolean;
  corrupt?: boolean;
  error?: string;
}

export interface SnapshotRestoreAction {
  kind: "enable" | "disable" | "restore" | "skip" | "missing";
  modName: string;
  fileName: string;
  detail: string;
  sizeBytes: number;
}

export interface SnapshotRestorePlan {
  snapshotId: string;
  type: SnapshotType;
  actions: SnapshotRestoreAction[];
  blockers: string[];
  warnings: string[];
  executable: boolean;
  enableCount: number;
  disableCount: number;
  restoreCount: number;
  skipCount: number;
  missingCount: number;
}

export interface SnapshotRestoreResult {
  snapshotId: string;
  enabled: number;
  disabled: number;
  restored: number;
  missing: number;
  messages: string[];
}

export function listSnapshots(sort?: SnapshotSortMode, asc?: boolean): Promise<SnapshotSummary[]> {
  const params = new URLSearchParams();
  if (sort) params.set("sort", sort);
  if (asc !== undefined) params.set("asc", String(asc));
  const query = params.toString();
  return apiGet<SnapshotSummary[]>(`/api/v1/snapshots${query ? `?${query}` : ""}`);
}

export function createSnapshot(name: string, type: SnapshotType): Promise<SnapshotSummary> {
  return apiPost<SnapshotSummary>("/api/v1/snapshots", { name, type });
}

/** 快照创建进度：与后端 SnapshotProgress 字段一致 */
export interface SnapshotProgress {
  stage: "planned" | "preparing" | "collecting" | "packing" | "writing" | "done" | "failed";
  message: string;
  current: number;
  total: number;
  percent: number;
  processedBytes: number;
  totalBytes: number;
  error?: string | null;
}

/** 快照进度 SSE 端点 */
export const SNAPSHOT_STREAM_URL = `${API_BASE}/api/v1/snapshots/stream`;

export function renameSnapshot(id: string, name: string): Promise<boolean> {
  return apiPost<boolean>("/api/v1/snapshots/rename", { id, name });
}

export function deleteSnapshot(id: string): Promise<boolean> {
  return apiPost<boolean>("/api/v1/snapshots/delete", { id });
}

export function getRestorePlan(id: string): Promise<SnapshotRestorePlan> {
  return apiGet<SnapshotRestorePlan>(`/api/v1/snapshots/${id}/plan`);
}

export function restoreSnapshot(id: string): Promise<SnapshotRestoreResult> {
  return apiPost<SnapshotRestoreResult>(`/api/v1/snapshots/${id}/restore`, {});
}

// ==================== 服务器 ====================

export interface SavedServer {
  id: string;
  name: string;
  address: string;
  weight: number;
  /** 创建时间（ISO-8601）；仅列表接口返回 */
  createdAt?: string | null;
  /** 最后更新时间（ISO-8601）；仅列表接口返回 */
  updatedAt?: string | null;
}

export interface RecentServer {
  name: string;
  address: string;
  lastConnectedAt: number;
}

export interface ServerStorage {
  servers: SavedServer[];
  recent: RecentServer[];
}

export interface ServerStatus {
  address: string;
  online: boolean;
  name: string;
  map: string;
  players: number;
  maxPlayers: number;
  pingMs: number;
  error?: string;
}

/** 服务器配置批量导入的统计结果 */
export interface ServerImportResult {
  /** 新增条数 */
  imported: number;
  /** 覆盖更新条数 */
  updated: number;
  /** 跳过条数 */
  skipped: number;
  /** 失败条数 */
  failed: number;
  /** 失败原因（中文），成功时为空列表 */
  messages: string[];
}

/** 服务器收藏列表排序字段；与后端 /api/v1/servers?sort= 契约一致 */
export type ServerSortMode = "name" | "createdAt" | "updatedAt";

export function getServers(sort?: ServerSortMode, asc?: boolean): Promise<ServerStorage> {
  const params = new URLSearchParams();
  if (sort) params.set("sort", sort);
  if (asc !== undefined) params.set("asc", String(asc));
  const query = params.toString();
  return apiGet<ServerStorage>(`/api/v1/servers${query ? `?${query}` : ""}`);
}

export function saveServer(server: Partial<SavedServer>): Promise<SavedServer> {
  return apiPost<SavedServer>("/api/v1/servers", server);
}

export function deleteServer(id: string): Promise<boolean> {
  return apiPost<boolean>("/api/v1/servers/delete", { id });
}

export function joinServer(name: string, address: string): Promise<RecentServer> {
  return apiPost<RecentServer>("/api/v1/servers/join", { name, address });
}

export function getServerStatus(address: string): Promise<ServerStatus> {
  return apiGet<ServerStatus>(`/api/v1/servers/status?address=${encodeURIComponent(address)}`);
}

/** 导出收藏为 JSON 文本，供「复制配置」写入剪贴板；不传 ids 时导出全部 */
export function exportServerConfig(ids?: string[]): Promise<string> {
  if (!ids || ids.length === 0) {
    return apiGet<string>("/api/v1/servers/config");
  }
  return apiPost<string>("/api/v1/servers/config/export-text", { ids });
}

/** 把收藏导出为本地 JSON 文件，返回写入的绝对路径；不传 ids 时导出全部 */
export function exportServerConfigFile(path: string, ids?: string[]): Promise<string> {
  return apiPost<string>("/api/v1/servers/config/export", { path, ids });
}

/** 粘贴导入：把 JSON 文本交给后端批量写入收藏 */
export function importServerConfigText(json: string): Promise<ServerImportResult> {
  return apiPost<ServerImportResult>("/api/v1/servers/config/import-text", { json });
}

/** 文件导入：读取本地 JSON 文件并批量写入收藏 */
export function importServerConfigFile(path: string): Promise<ServerImportResult> {
  return apiPost<ServerImportResult>("/api/v1/servers/config/import-file", { path });
}

// ==================== 冲突检测 ====================

export interface ConflictVpk {
  name: string;
  path: string;
  title: string;
  location: "root" | "workshop";
}

export interface ConflictGroup {
  vpkFiles: ConflictVpk[];
  files: string[];
  fileCount: number;
  filesTruncated: boolean;
  severity: "critical" | "warning" | "info";
}

export interface ConflictResult {
  totalConflicts: number;
  scannedVpks: number;
  conflictGroups: ConflictGroup[];
}

export function getConflicts(): Promise<ConflictResult> {
  return apiGet<ConflictResult>("/api/v1/conflicts");
}

/** 单个冲突文件的文本预览：VPK 内条目解码后的内容与编码信息 */
export interface ConflictTextPreview {
  vpkName: string;
  vpkPath: string;
  /** VPK 内实际条目路径（保留原始大小写） */
  filePath: string;
  content: string;
  /** 编码展示名，如 UTF-8 / UTF-8 BOM / GB18030 */
  encoding: string;
  /** 保存回写使用的编码标识：utf-8 / utf-8-bom / utf-16le / utf-16be / gb18030 */
  encodingId?: string;
  /** 原始换行方式：crlf / lf */
  newline?: "crlf" | "lf" | string;
  sizeBytes: number;
  lineCount: number;
}

/**
 * 读取某个 Mod（VPK）中冲突文件的文本内容。
 *
 * <p>路径必须位于 addons 根目录或 workshop 子目录，其他位置后端会直接拒绝。
 */
export function getConflictTextPreview(
  vpkPath: string,
  filePath: string,
): Promise<ConflictTextPreview> {
  return apiPost<ConflictTextPreview>("/api/v1/conflicts/text-preview", { vpkPath, filePath });
}

/**
 * 把编辑后的文本写回某个 Mod（VPK）中的冲突文件。
 *
 * <p>后端按传入的编码与换行写回后立即重建 VPK，并在同目录生成 .bak 备份；
 * 返回重建结果（含备份路径）。失败时原 VPK 保持不变。
 */
export function saveConflictText(
  vpkPath: string,
  filePath: string,
  content: string,
  encoding: string,
  newline: string,
): Promise<VpkCommitResult> {
  return apiPost<VpkCommitResult>("/api/v1/conflicts/text-save", {
    vpkPath,
    filePath,
    content,
    encoding,
    newline,
  });
}

/** 冲突文件在某个 Mod（VPK）中的条目基础信息 */
export interface ConflictFileInfo {
  vpkName: string;
  vpkPath: string;
  /** VPK 内实际条目路径（保留原始大小写） */
  filePath: string;
  sizeBytes: number;
  /** 位于外部卷时当前不支持直接预览/替换 */
  external: boolean;
}

/** 拼接冲突文件预览接口查询串（vpkPath 精确定位到冲突组里的某个 Mod） */
function conflictFileQuery(vpkPath: string, filePath: string): string {
  return `vpkPath=${encodeURIComponent(vpkPath)}&filePath=${encodeURIComponent(filePath)}`;
}

/** 读取指定 Mod 中冲突条目的基础信息 */
export function getConflictFileInfo(vpkPath: string, filePath: string): Promise<ConflictFileInfo> {
  return apiGet<ConflictFileInfo>(`/api/v1/conflicts/file-info?${conflictFileQuery(vpkPath, filePath)}`);
}

/** 冲突文件原始字节地址（图片/音频直接用标签加载，避免 base64 膨胀） */
export function getConflictFileUrl(
  vpkPath: string,
  filePath: string,
  version = 0,
  maxBytes = 32 * 1024 * 1024,
): string {
  return `${API_BASE}/api/v1/conflicts/file?${conflictFileQuery(vpkPath, filePath)}&maxBytes=${maxBytes}&v=${version}`;
}

/** 读取冲突文件 .vtf 贴图并解码为 PNG 预览 */
export function getConflictVtfPreview(vpkPath: string, filePath: string): Promise<VpkVtfPreview> {
  return apiGet<VpkVtfPreview>(`/api/v1/conflicts/vtf?${conflictFileQuery(vpkPath, filePath)}`);
}

/** 读取冲突文件 .pcf 粒子结构预览 */
export function getConflictPcfPreview(vpkPath: string, filePath: string): Promise<VpkPcfPreview> {
  return apiGet<VpkPcfPreview>(`/api/v1/conflicts/pcf?${conflictFileQuery(vpkPath, filePath)}`);
}

/** 读取冲突文件 .bsp 地图结构预览 */
export function getConflictBspPreview(vpkPath: string, filePath: string): Promise<VpkBspPreview> {
  return apiGet<VpkBspPreview>(`/api/v1/conflicts/bsp?${conflictFileQuery(vpkPath, filePath)}`);
}

/** 读取冲突文件 .nav 导航网格预览 */
export function getConflictNavPreview(vpkPath: string, filePath: string): Promise<VpkNavPreview> {
  return apiGet<VpkNavPreview>(`/api/v1/conflicts/nav?${conflictFileQuery(vpkPath, filePath)}`);
}

/** 读取冲突文件模型（.mdl/.vvd/.vtx）预览元信息 */
export function getConflictModelPreview(vpkPath: string, filePath: string): Promise<VpkModelPreview> {
  return apiGet<VpkModelPreview>(`/api/v1/conflicts/model?${conflictFileQuery(vpkPath, filePath)}`);
}

/** 冲突文件模型网格二进制地址（L4MM 格式） */
export function getConflictModelMeshUrl(vpkPath: string, filePath: string): string {
  return `${API_BASE}/api/v1/conflicts/model/mesh?${conflictFileQuery(vpkPath, filePath)}`;
}

/** 读取冲突文件模型材质引用的贴图 */
export function getConflictModelTexture(vpkPath: string, texturePath: string): Promise<VpkVtfPreview> {
  return apiGet<VpkVtfPreview>(`/api/v1/conflicts/model/texture?${conflictFileQuery(vpkPath, texturePath)}`);
}

/** 读取冲突文件 .phy 物理碰撞信息 */
export function getConflictPhyInfo(vpkPath: string, filePath: string): Promise<VpkPhyInfo> {
  return apiGet<VpkPhyInfo>(`/api/v1/conflicts/phy?${conflictFileQuery(vpkPath, filePath)}`);
}

/**
 * 用本地文件替换指定 Mod 中的冲突条目并立即保存回 VPK。
 *
 * <p>后端复用 VPK 编辑会话的备份与原子替换流程，只改写传入 vpkPath 对应的 VPK。
 */
export async function replaceConflictFile(
  vpkPath: string,
  filePath: string,
  file: File,
): Promise<VpkCommitResult> {
  const form = new FormData();
  form.append("file", file, file.name || "replacement.bin");
  const res = await fetch(
    `${API_BASE}/api/v1/conflicts/file-replace?${conflictFileQuery(vpkPath, filePath)}`,
    { method: "POST", body: form },
  );
  const text = await res.text();
  let result: ApiResult<VpkCommitResult> | null = null;
  try {
    result = JSON.parse(text) as ApiResult<VpkCommitResult>;
  } catch {
    result = null;
  }
  if (!res.ok) {
    throw new ApiError(result?.info || `替换失败（HTTP ${res.status}）`);
  }
  if (!result) throw new ApiError("替换响应格式异常");
  if (result.code !== "0000") throw new ApiError(result.info);
  return result.data as VpkCommitResult;
}

/** 把冲突文件中的 .nuc 解密后导出为 .nut 源码文件 */
export function exportConflictNut(
  vpkPath: string,
  filePath: string,
  targetPath: string,
): Promise<string> {
  return apiPost<string>("/api/v1/conflicts/export-nut", { vpkPath, filePath, targetPath });
}

/** 把冲突文件中的模型导出为 OBJ 文件 */
export function exportConflictObj(
  vpkPath: string,
  filePath: string,
  targetPath: string,
): Promise<string> {
  return apiPost<string>("/api/v1/conflicts/export-obj", { vpkPath, filePath, targetPath });
}

// ==================== 创意工坊 ====================

export interface WorkshopItem {
  publishedFileId: string;
  title: string;
  filename: string;
  fileSize: number;
  fileUrl: string;
  previewUrl: string;
  creator: string;
  description: string;
  fileType: number; // 2 = 合集
  downloadable: boolean;
}

export interface WorkshopGroup {
  rootId: string;
  main: WorkshopItem;
  items: WorkshopItem[];
  downloadableCount: number;
}

export interface WorkshopParseResult {
  groups: WorkshopGroup[];
}

export function parseWorkshop(input: string): Promise<WorkshopParseResult> {
  return apiPost<WorkshopParseResult>("/api/v1/workshop/parse", { input });
}

export function downloadWorkshopItems(items: WorkshopItem[]): Promise<string[]> {
  return apiPost<string[]>("/api/v1/workshop/download", { items });
}

export interface WorkshopListItem {
  publishedFileId: string;
  title: string;
  previewUrl: string;
  creator: string;
  fileType: number;
  views: number;
  subscriptions: number;
  favorited: number;
  tags: string[];
}

export interface WorkshopListResult {
  items: WorkshopListItem[];
  total: number;
}

export interface WorkshopDetailView {
  rootId: string;
  main: WorkshopItem;
  items: WorkshopItem[];
  downloadableCount: number;
  previews: string[];
  tags: string[];
}

export interface WorkshopListParams {
  page: number;
  q?: string;
  sort?: string;
  filetype?: string;
  tags?: string[];
}

export function listWorkshop(params: WorkshopListParams): Promise<WorkshopListResult> {
  const search = new URLSearchParams();
  search.set("page", String(params.page));
  if (params.q) search.set("q", params.q);
  if (params.sort) search.set("sort", params.sort);
  if (params.filetype) search.set("filetype", params.filetype);
  if (params.tags && params.tags.length > 0) search.set("tags", params.tags.join(","));
  return apiGet<WorkshopListResult>(`/api/v1/workshop/list?${search.toString()}`);
}

export function getWorkshopDetail(id: string): Promise<WorkshopDetailView> {
  return apiGet<WorkshopDetailView>(`/api/v1/workshop/detail?id=${encodeURIComponent(id)}`);
}

/** 工坊翻译结果；translated=false 时 text 为原文 */
export interface WorkshopTranslateResult {
  text: string;
  translated: boolean;
  provider: string;
  sourceLang: string;
  targetLang: string;
  error?: string | null;
}

/** 按设置页的服务商与语言翻译一段工坊文本；失败时后端返回原文 */
export function translateWorkshopText(text: string): Promise<WorkshopTranslateResult> {
  return apiPost<WorkshopTranslateResult>("/api/v1/workshop/translate", { text });
}

// ==================== 创意工坊：稍后再看 ====================

/**
 * 稍后再看的工坊物品快照。
 *
 * <p>加入时把卡片上可见的信息一并存到后端 SQLite，之后即使工坊接口不可用，
 * 列表也能展示标题、封面与统计；打开详情仍以工坊实时接口为准。
 */
export interface WatchLaterItem {
  publishedFileId: string;
  title: string;
  previewUrl: string;
  creator: string;
  /** 0=社区物品，2=收藏集 */
  fileType: number;
  views: number;
  subscriptions: number;
  favorited: number;
  /** 加入时间（ISO-8601），服务端返回 */
  addedAt: string;
}

/** 新增请求：addedAt 由服务端维护，不需要前端传入 */
export type WatchLaterDraft = Omit<WatchLaterItem, "addedAt">;

export interface WatchLaterListResult {
  items: WatchLaterItem[];
  total: number;
}

/** 读取全部稍后再看条目（按加入时间倒序） */
export function listWatchLater(): Promise<WatchLaterListResult> {
  return apiGet<WatchLaterListResult>("/api/v1/workshop/watch-later");
}

/** 加入稍后再看；已存在时只刷新快照，保留原加入时间 */
export function addWatchLater(item: WatchLaterDraft): Promise<WatchLaterItem> {
  return apiPost<WatchLaterItem>("/api/v1/workshop/watch-later", item);
}

/** 按工坊 ID 移出稍后再看 */
export function removeWatchLater(publishedFileId: string): Promise<boolean> {
  return apiPost<boolean>("/api/v1/workshop/watch-later/delete", { publishedFileId });
}

/** 清空稍后再看，返回移出的条数 */
export function clearWatchLater(): Promise<number> {
  return apiPost<number>("/api/v1/workshop/watch-later/clear", {});
}

// ==================== 下载管理（公共模块） ====================

/** 下载来源：工坊 / 直链 / 其他，后续新增来源只加值不改结构 */
export type DownloadSource = "workshop" | "direct" | "other";

export type DownloadTaskStatus = "pending" | "downloading" | "completed" | "failed" | "cancelled";

export interface DownloadTask {
  id: string;
  source: DownloadSource;
  sourceId: string;
  title: string;
  filename: string;
  filePath: string;
  /** 文件是否已被删除（含移入回收站） */
  fileDeleted?: boolean;
  status: DownloadTaskStatus;
  progress: number;
  totalBytes: number;
  downloadedBytes: number;
  speedBytesPerSec: number;
  error?: string;
  createdAt: string;
  /** 创建时间 epoch 毫秒，用于排序 */
  createdAtMillis?: number | null;
  /** 最后更新时间 epoch 毫秒，用于排序 */
  updatedAtMillis?: number | null;
}

/** 删除时定位到的候选文件 */
export interface DownloadDeleteCandidate {
  path: string;
  fileName: string;
  sizeBytes: number;
  /** 命中方式：记录路径 / 同名文件 / 身份指纹 / 来源匹配 */
  reason: string;
  confident: boolean;
}

export interface DownloadDeleteResult {
  deleted: boolean;
  needChoose: boolean;
  candidates: DownloadDeleteCandidate[];
  message: string;
}

/**
 * 删除任务对应的磁盘文件。
 *
 * @param taskId       任务 ID
 * @param path         用户在候选列表中选择的路径；不传表示自动定位
 * @param removeRecord 文件删除后是否同时移除任务记录
 */
export function deleteDownloadFile(
  taskId: string,
  path: string | null,
  removeRecord: boolean,
): Promise<DownloadDeleteResult> {
  return apiPost<DownloadDeleteResult>("/api/v1/downloads/delete", { taskId, path, removeRecord });
}

/**
 * 只移除任务记录，不删除磁盘文件。
 *
 * <p>用于「文件已删除」或失败 / 已取消的任务：没有可删文件，只需把记录从列表里清掉。
 */
export function removeDownloadRecord(taskId: string): Promise<boolean> {
  return apiPost<boolean>("/api/v1/downloads/remove", { taskId });
}

/** 下载进度 SSE 端点 */export const DOWNLOAD_STREAM_URL = `${API_BASE}/api/v1/downloads/stream`;

/** 全部下载任务（库中历史 + 当前运行中） */
/** 下载任务列表排序字段；与后端 /api/v1/downloads?sort= 契约一致 */
export type DownloadSortMode = "filename" | "title" | "createdAt" | "updatedAt";

export function getDownloadTasks(
  sort?: DownloadSortMode,
  asc?: boolean,
): Promise<DownloadTask[]> {
  const params = new URLSearchParams();
  if (sort) params.set("sort", sort);
  if (asc !== undefined) params.set("asc", String(asc));
  const query = params.toString();
  return apiGet<DownloadTask[]>(`/api/v1/downloads${query ? `?${query}` : ""}`);
}

export function cancelDownloadTask(taskId: string): Promise<boolean> {
  return apiPost<boolean>("/api/v1/downloads/cancel", { taskId });
}

/** 下载任务详情：任务快照 + 本地文件信息 + Mod 元数据 + 工坊信息 */
export interface DownloadTaskDetail {
  task: DownloadTask;
  /** 实际取到的补充信息来源：mod_meta / vpk / workshop */
  sources: string[];
  /** 磁盘文件是否存在 */
  fileExists: boolean;
  /** 磁盘文件当前字节数；文件不存在时为 null */
  diskSizeBytes: number | null;
  /** 磁盘文件最后修改时间（epoch 毫秒）；文件不存在时为 null */
  diskLastModified: number | null;
  /** 是否取到 Mod 元数据 */
  metaAvailable: boolean;
  modTitle: string;
  author: string;
  version: string;
  description: string;
  primaryTag: string;
  secondaryTags: string[];
  vpkVersion: number;
  fileCount: number;
  parseError: string | null;
  /** 预览图：本地 VPK 的 data URL 或工坊封面 URL */
  previewImage: string | null;
  /** 工坊图集 */
  previews: string[];
  /** 工坊标签 */
  workshopTags: string[];
  /** 工坊页面链接 */
  workshopUrl: string | null;
}

/** 读取单个下载任务的详情 */
export function getDownloadTaskDetail(taskId: string): Promise<DownloadTaskDetail> {
  return apiGet<DownloadTaskDetail>(`/api/v1/downloads/detail?id=${encodeURIComponent(taskId)}`);
}

/** 清理已完成 / 失败 / 已取消的任务，返回清理条数 */
export function clearFinishedDownloads(): Promise<number> {
  return apiPost<number>("/api/v1/downloads/clear-finished", {});
}

/**
 * 重试失败 / 已取消的任务。
 *
 * <p>不续传：后端按原下载地址新建任务从 0 开始，旧记录会被移除，返回新任务 ID。
 */
export function retryDownloadTask(taskId: string): Promise<string> {
  return apiPost<string>("/api/v1/downloads/retry", { taskId });
}

// ==================== 工具箱：VPK ====================

export interface VpkUnpackResult {
  sourcePath: string;
  outputDir: string;
  totalFiles: number;
  extractedFiles: number;
  skippedFiles: number;
}

export interface VpkPackResult {
  sourceDir: string;
  outputPath: string;
  totalFiles: number;
  packedFiles: number;
}

export function unpackVpk(vpkPath: string, targetRoot: string): Promise<VpkUnpackResult> {
  return apiPost<VpkUnpackResult>("/api/v1/tools/vpk/unpack", { vpkPath, targetRoot });
}

export function packVpk(
  sourceDir: string,
  outputDir: string,
  outputName?: string,
): Promise<VpkPackResult> {
  return apiPost<VpkPackResult>("/api/v1/tools/vpk/pack", { sourceDir, outputDir, outputName });
}

export interface ModelStat {
  path: string;
  vvdPath: string;
  vtxPath: string;
  vertices: number;
  triangles: number;
  message: string | null;
}

export interface ModModelStats {
  fileName: string;
  filePath: string;
  title: string;
  location: string;
  modelCount: number;
  totalVertices: number;
  totalTriangles: number;
  models: ModelStat[];
  message: string | null;
}

export interface ModelStatsResult {
  totalMods: number;
  totalModels: number;
  totalVertices: number;
  totalTriangles: number;
  durationMs: number;
  items: ModModelStats[];
}

export function scanModelStats(): Promise<ModelStatsResult> {
  return apiGet<ModelStatsResult>("/api/v1/tools/model-stats/scan");
}

export interface SprayPreview {
  name: string;
  dataUrl: string;
  width: number;
  height: number;
}

export interface SprayExportResult {
  outputDir: string;
  fileName: string;
  vtfPath: string;
  vmtPath: string;
}

export interface SprayInstallResult {
  packageName: string;
  outputPath: string;
  totalFiles: number;
  packedFiles: number;
}

export function previewSpray(path: string): Promise<SprayPreview> {
  return apiPost<SprayPreview>("/api/v1/tools/spray/preview", { path });
}

export function exportSpray(
  sourcePath: string,
  size: number,
  name: string,
  targetDir: string,
): Promise<SprayExportResult> {
  return apiPost<SprayExportResult>("/api/v1/tools/spray/export", {
    sourcePath,
    size,
    name,
    targetDir,
  });
}

export function installSpray(
  sourcePath: string,
  size: number,
  name: string,
  packageName: string,
): Promise<SprayInstallResult> {
  return apiPost<SprayInstallResult>("/api/v1/tools/spray/install", {
    sourcePath,
    size,
    name,
    packageName,
  });
}

// ==================== 崩溃转储 ====================

export interface MinidumpSystem {
  processorArchitecture: number;
  architecture: string;
  numberOfProcessors: number;
  majorVersion: number;
  minorVersion: number;
  buildNumber: number;
  platformId: number;
  osVersion: string;
}

export interface MinidumpException {
  threadId: number;
  code: number;
  codeName: string;
  flags: number;
  address: number;
  moduleName: string | null;
  moduleOffset: number;
  parameters: number[];
}

export interface MinidumpThread {
  threadId: number;
  suspendCount: number;
  priorityClass: number;
  priority: number;
  teb: number;
  stackStart: number;
  stackSize: number;
}

export interface MinidumpModule {
  baseAddress: number;
  size: number;
  timeDateStamp: number;
  name: string;
  version: string | null;
}

export interface MinidumpMemoryRange {
  start: number;
  size: number;
}

export interface MinidumpRawStream {
  type: number;
  name: string;
  size: number;
  rva: number;
}

export interface MinidumpResult {
  fileName: string;
  fileSize: number;
  valid: boolean;
  signature: string;
  version: number;
  streamCount: number;
  timeDateStamp: number;
  system: MinidumpSystem | null;
  exception: MinidumpException | null;
  threads: MinidumpThread[];
  modules: MinidumpModule[];
  memoryRanges: MinidumpMemoryRange[];
  rawStreams: MinidumpRawStream[];
  warnings: string[];
}

export function parseMinidump(path: string): Promise<MinidumpResult> {
  return apiPost<MinidumpResult>("/api/v1/tools/minidump/parse", { path });
}

// ==================== 问题 Mod 查找 ====================

export interface ProblemScanItem {
  name: string;
  path: string;
  size: number | null;
  lastModified: number | null;
  title: string;
  primaryTag: string;
  secondaryTags: string[];
}

export interface ProblemScanSession {
  active: boolean;
  status: "none" | "active" | "found" | "restored";
  rootDir: string;
  round: number;
  originalEnabled: ProblemScanItem[];
  currentCandidates: ProblemScanItem[];
  currentDisabled: ProblemScanItem[];
  currentEnabled: ProblemScanItem[];
  appliedDisabled: ProblemScanItem[];
  suspiciousMod: ProblemScanItem | null;
  startedAt: string;
  updatedAt: string;
  message: string | null;
}

export function getProblemScanSession(): Promise<ProblemScanSession> {
  return apiGet<ProblemScanSession>("/api/v1/tools/problem-scan/session");
}

export function startProblemScan(): Promise<ProblemScanSession> {
  return apiPost<ProblemScanSession>("/api/v1/tools/problem-scan/start", {});
}

export function submitProblemScan(
  result: "still_exists" | "gone",
): Promise<ProblemScanSession> {
  return apiPost<ProblemScanSession>("/api/v1/tools/problem-scan/submit", { result });
}

export function restoreProblemScan(): Promise<ProblemScanSession> {
  return apiPost<ProblemScanSession>("/api/v1/tools/problem-scan/restore", {});
}

export function launchL4D2(): Promise<boolean> {
  return apiPost<boolean>("/api/v1/tools/problem-scan/launch", {});
}

// ==================== 版本检查 ====================

/** 后端版本检查状态：pending 线程仍在请求 / ok 已拿到版本号 / error 网络不可达或超时 */
export type UpdateCheckState = "pending" | "ok" | "error";

export interface UpdateCheckResult {
  state: UpdateCheckState;
  latestVersion: string | null;
  releaseUrl: string | null;
  /** 安装包文件名；Release 未上传安装包时为 null */
  assetName: string | null;
  /** 安装包下载直链；Release 未上传安装包时为 null */
  assetUrl: string | null;
  /** 安装包字节数；未知时为 null */
  assetSize: number | null;
  /** Release 说明正文（Markdown 原文）；为空时为 null */
  notes: string | null;
  /** Release 发布时间（ISO-8601）；未知时为 null */
  publishedAt: string | null;
  message: string | null;
}

/** 读取后端启动时自动检查的结果，不触发网络请求 */
export function getUpdateCheckResult(): Promise<UpdateCheckResult> {
  return apiGet<UpdateCheckResult>("/api/v1/update/check");
}

/** 让后端立即重新检查（最长约 8 秒超时，超时返回 error） */
export function refreshUpdateCheck(): Promise<UpdateCheckResult> {
  return apiPost<UpdateCheckResult>("/api/v1/update/refresh", {});
}

/** 安装包下载源：direct=true 时 url 是完整地址；false 时 url 是镜像前缀；latencyMs 为 -1 表示超时 */
export interface UpdateMirror {
  /** 展示名，如「GitCode 国内」「GitHub 直连」「ghfast 镜像」 */
  label?: string;
  url: string;
  /** true 表示 url 是完整安装包地址；false 表示镜像前缀 */
  direct?: boolean;
  latencyMs: number;
}

/** 读取可选下载源（不测速，latencyMs 全部为 0） */
export function getUpdateMirrors(): Promise<UpdateMirror[]> {
  return apiGet<UpdateMirror[]>("/api/v1/update/mirrors");
}

/** 让后端并行测速全部下载源，返回带延迟的列表 */
export function probeUpdateMirrors(): Promise<UpdateMirror[]> {
  return apiPost<UpdateMirror[]>("/api/v1/update/mirrors/probe", {});
}

/** 安装包下载阶段：idle 未开始 / downloading 下载中 / done 已完成 / failed 失败 */
export type UpdateDownloadStage = "idle" | "downloading" | "done" | "failed";

/** 安装包下载进度：接口返回值与 SSE 事件载荷共用 */
export interface UpdateProgress {
  stage: UpdateDownloadStage;
  message: string;
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  fileName: string;
  version: string;
  /** 下载完成后的安装包绝对路径；未完成时为 null */
  filePath: string | null;
  error: string | null;
}

/** 安装包下载进度 SSE 端点 */
export const UPDATE_STREAM_URL = `${API_BASE}/api/v1/update/stream`;

/** 让后端在应用内下载最新安装包（mirror 为空表示自动选择当前主源） */
export function startUpdateDownload(mirror: string): Promise<UpdateProgress> {
  return apiPost<UpdateProgress>("/api/v1/update/download", { mirror });
}

/** 读取当前安装包下载进度，不触发下载 */
export function getUpdateProgress(): Promise<UpdateProgress> {
  return apiGet<UpdateProgress>("/api/v1/update/download");
}

/** 取消正在进行的安装包下载 */
export function cancelUpdateDownload(): Promise<boolean> {
  return apiPost<boolean>("/api/v1/update/download/cancel", {});
}

/* ============================================================
   AI 智能体（后端 AgentServiceController）
   接口：/api/v1/queryAiAgentConfigList、/createSession、/chat、/chatStream、
        /listChatSessions、/listSessionTurns、/renameChatSession、/deleteChatSession、/rewindChatSession
   ============================================================ */

/** 智能体配置项；对应 AiAgentConfigResponseDTO */
export interface AgentConfigItem {
  agentId: string;
  agentName: string;
  /** 智能体描述；后端可能返回 null */
  agentDesc?: string | null;
  /** 当前运行实例对应的配置版本号；变更后前端需要重建会话 */
  configRevision?: number | null;
}

/** 对话请求体；对应 ChatRequestDTO */
export interface AgentChatPayload {
  agentId: string;
  userId: string;
  sessionId?: string;
  message: string;
}

/** 查询已装配的智能体列表；后端 data 为空（数据为空）时返回空数组 */
export async function queryAiAgentConfigList(): Promise<AgentConfigItem[]> {
  const list = await apiGet<AgentConfigItem[] | null>("/api/v1/queryAiAgentConfigList");
  return list ?? [];
}

/**
 * 创建会话并返回 sessionId。
 *
 * <p>后端每次调用都会新建一个持久化会话（SQLite），并把 agentId 绑定到会话，不再按 userId 复用。
 */
export async function createAgentSession(agentId: string, userId: string): Promise<string> {
  const data = await apiPost<{ sessionId: string } | null>("/api/v1/createSession", {
    agentId,
    userId,
  });
  if (!data?.sessionId) throw new ApiError("后端未返回会话 ID");
  return data.sessionId;
}

/** 普通（非流式）对话：一次返回完整回复。 */
export async function chatAgent(payload: AgentChatPayload): Promise<string> {
  const data = await apiPost<{ content?: string | null } | null>("/api/v1/chat", payload);
  return data?.content ?? "";
}

/** 历史会话摘要；对应 ChatSessionSummaryDTO */
export interface ChatSessionSummary {
  sessionId: string;
  title?: string | null;
  eventCount?: number | null;
  /** 最后消息时间，epoch 毫秒 */
  lastMessageAt?: number | null;
  /** 会话创建时间，epoch 毫秒 */
  createdAt?: number | null;
}

/** 单轮对话投影；对应 ChatTurnDTO */
export interface ChatTurnItem {
  turnId: string;
  userText?: string | null;
  assistantText?: string | null;
  thinkingText?: string | null;
  /** streaming / completed / failed / cancelled */
  status?: string | null;
  errorMessage?: string | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  createdAt?: number | null;
  finishTime?: number | null;
}

/** 查询某智能体下某用户的历史会话列表（只含已有消息的会话，按最后消息时间倒序）。 */
export async function listChatSessions(agentId: string, userId: string): Promise<ChatSessionSummary[]> {
  const list = await apiPost<ChatSessionSummary[] | null>("/api/v1/listChatSessions", { agentId, userId });
  return list ?? [];
}

/** 查询某会话的全部对话轮次（按时间升序，需传 userId 做归属校验），用于切换历史会话时回填消息。 */
export async function listSessionTurns(sessionId: string, userId: string): Promise<ChatTurnItem[]> {
  const list = await apiPost<ChatTurnItem[] | null>("/api/v1/listSessionTurns", { sessionId, userId });
  return list ?? [];
}

/** 重命名会话标题。 */
export function renameChatSession(sessionId: string, title: string): Promise<boolean> {
  return apiPost<boolean>("/api/v1/renameChatSession", { sessionId, title });
}

/** 逻辑删除会话（需传 userId 做归属校验）。 */
export function deleteChatSession(sessionId: string, userId: string): Promise<boolean> {
  return apiPost<boolean>("/api/v1/deleteChatSession", { sessionId, userId });
}

/** 会话回滚模式：edit=编辑重发；regenerate=重新生成；rollbackTo=保留目标轮及之前（回滚到此） */
export type ChatRewindMode = "edit" | "regenerate" | "rollbackTo";

/** 会话回滚请求体；对应 RewindChatSessionRequestDTO */
export interface RewindChatSessionPayload {
  sessionId: string;
  userId: string;
  turnId: string;
  mode: ChatRewindMode;
  /** 是否同时按写前快照恢复被删除轮次中 AI 写工具改动的本地文件；默认 false */
  restoreFiles?: boolean;
}

/** 文件恢复冲突明细；对应 FileRestoreConflictDTO */
export interface FileRestoreConflict {
  path: string;
  reason?: string | null;
}

/** 文件恢复结果摘要；对应 RewindFileRestoreDTO */
export interface RewindFileRestoreSummary {
  restoredCount?: number | null;
  deletedCount?: number | null;
  skippedCount?: number | null;
  failedCount?: number | null;
  metadataRestoredCount?: number | null;
  metadataFailedCount?: number | null;
  unsupportedCount?: number | null;
  warnings?: string[] | null;
  conflicts?: FileRestoreConflict[] | null;
  errorMessage?: string | null;
}

/** 会话回滚结果；对应 RewindChatSessionResponseDTO */
export interface RewindChatSessionResult {
  sessionId: string;
  userText?: string | null;
  removedEventCount?: number | null;
  removedTurnCount?: number | null;
  /** 仅请求 restoreFiles=true 时返回 */
  fileRestore?: RewindFileRestoreSummary | null;
}

/**
 * 回滚会话到指定轮次（POST /api/v1/rewindChatSession）。
 *
 * <p>默认只回滚对话层（事件、轮次、session.state）；传 restoreFiles=true 时，
 * 后端会按写前快照恢复被删除轮次中 AI 写工具修改过的文件，并删除 AI 新建的文件（冲突项跳过并返回明细）。
 */
export function rewindChatSession(payload: RewindChatSessionPayload): Promise<RewindChatSessionResult | null> {
  return apiPost<RewindChatSessionResult | null>("/api/v1/rewindChatSession", payload);
}

/* ============================================================
   AI 智能体配置管理（后端 AiAgentConfigController）
   接口：/api/v1/aiAgent/configs、/configs/{id}、/apply、/options
   ============================================================ */

/** 远程 MCP：SSE 协议参数 */
export interface AgentMcpSseConfig {
  name?: string | null;
  baseUri?: string | null;
  sseEndpoint?: string | null;
  requestTimeout?: number | null;
  [key: string]: unknown;
}

/** 远程 MCP：Streamable HTTP 协议参数 */
export interface AgentMcpStreamableHttpConfig {
  name?: string | null;
  baseUri?: string | null;
  headers?: string | null;
  requestTimeout?: number | null;
  [key: string]: unknown;
}

/** 远程 MCP：stdio 子进程参数（commend 字段名沿用后端既有拼写） */
export interface AgentMcpStdioConfig {
  name?: string | null;
  requestTimeout?: number | null;
  serverParameters?: {
    commend?: string | null;
    args?: string[] | null;
    env?: Record<string, string> | null;
  } | null;
  [key: string]: unknown;
}

/** 智能体 MCP 工具配置（local 与远程字段互斥，保留未知字段透传） */
export interface AgentToolMcp {
  local?: { name?: string } | null;
  sse?: AgentMcpSseConfig | null;
  stdio?: AgentMcpStdioConfig | null;
  streamableHttp?: AgentMcpStreamableHttpConfig | null;
  [key: string]: unknown;
}

/** 智能体技能配置 */
export interface AgentSkill {
  type?: string | null;
  path?: string | null;
}

/** 子智能体定义 */
export interface AgentSubAgentConfig {
  name?: string | null;
  instruction?: string | null;
  description?: string | null;
  outputKey?: string | null;
  /** 该子智能体提示词是否隐藏（YAML / 继承隐藏来源）；为 true 时 instruction 为脱敏占位，保存由后端回填 */
  promptHidden?: boolean | null;
}

/** 工作流内部连线（from 为 null 表示工作流入口 → 子节点） */
export interface AgentWorkflowConnection {
  from?: string | null;
  to?: string | null;
}

/** 工作流定义 */
export interface AgentWorkflowConfig {
  type?: string | null;
  name?: string | null;
  description?: string | null;
  maxIterations?: number | null;
  subAgents?: string[] | null;
  /** 显式连线；未设置/null 表示按 subAgents 顺序隐式完整连接（旧配置兼容） */
  connections?: AgentWorkflowConnection[] | null;
}

/** 智能体完整配置；对应后端 AiAgentConfigDTO（apiKey 对外恒为 null） */
export interface AgentConfigData {
  isEnabled?: boolean | null;
  appName?: string | null;
  agent?: {
    agentId?: string | null;
    agentName?: string | null;
    agentDesc?: string | null;
  } | null;
  module?: {
    aiApi?: {
      /** 引用的模型配置主表 ID；null/未设置表示手动填写模式 */
      modelProviderId?: number | null;
      baseUrl?: string | null;
      apiKey?: string | null;
      completionsPath?: string | null;
      embeddingsPath?: string | null;
    } | null;
    chatModel?: {
      model?: string | null;
      toolMcpList?: AgentToolMcp[] | null;
      skillList?: AgentSkill[] | null;
    } | null;
    agents?: AgentSubAgentConfig[] | null;
    agentWorkflows?: AgentWorkflowConfig[] | null;
    runner?: {
      agentName?: string | null;
      pluginNameList?: string[] | null;
    } | null;
  } | null;
}

/** 配置列表项；对应 AiAgentConfigSummaryDTO */
export interface AgentConfigSummary {
  agentId: string;
  agentName?: string | null;
  agentDesc?: string | null;
  enabled?: boolean | null;
  /** 配置来源：YAML（只读）/ CUSTOM（可编辑） */
  source?: string | null;
  /** 提示词是否隐藏（YAML 智能体或继承自隐藏提示词的智能体） */
  promptHidden?: boolean | null;
  model?: string | null;
  revision?: number | null;
  /** READY / FAILED / DISABLED / NOT_LOADED */
  status?: string | null;
  error?: string | null;
}

/** 配置编辑详情；对应 AiAgentConfigDetailDTO */
export interface AgentConfigDetail {
  agentId: string;
  agentName?: string | null;
  agentDesc?: string | null;
  enabled?: boolean | null;
  /** 配置来源：YAML（只读，仅可启停）/ CUSTOM（可编辑） */
  source?: string | null;
  /** 提示词是否隐藏（YAML 或继承自隐藏提示词的配置：instruction 为脱敏占位） */
  promptHidden?: boolean | null;
  revision?: number | null;
  status?: string | null;
  error?: string | null;
  apiKeySet?: boolean | null;
  config: AgentConfigData;
}

/** 保存配置请求；对应 AiAgentConfigSaveRequestDTO */
export interface SaveAgentConfigPayload {
  config: AgentConfigData;
  /** 留空或 null 表示不修改已保存的密钥 */
  apiKey?: string | null;
  clearApiKey?: boolean;
  expectedRevision?: number | null;
  /** 新建时继承隐藏提示词的来源智能体 ID（仅来源提示词被脱敏时需要，由后端回填真实提示词） */
  inheritFromAgentId?: string | null;
}

/** 保存 YAML 智能体自定义项请求；对应 AiAgentConfigCustomRequestDTO。null 字段表示不修改该项 */
export interface SaveAgentCustomPayload {
  /** 展示名称；留空或 null 表示保持不变 */
  agentName?: string | null;
  /** 模型接口 Base URL；null 表示保持不变 */
  baseUrl?: string | null;
  /** 新的 API Key；null/留空表示沿用已保存密钥 */
  apiKey?: string | null;
  /** true 表示清除已保存的 API Key */
  clearApiKey?: boolean | null;
  /** Completions 路径；null 表示保持不变 */
  completionsPath?: string | null;
  /** Embeddings 路径；null 表示保持不变 */
  embeddingsPath?: string | null;
  /** 模型名称；null 表示保持不变 */
  model?: string | null;
  /** 引用的模型配置主表 ID；非 null 表示切换到模型配置库 */
  modelProviderId?: number | null;
  /** true 表示解除模型配置库引用，切换回手动填写模式 */
  clearModelProvider?: boolean | null;
  /** 完整 MCP 列表（本地 + 远程） */
  toolMcpList: AgentToolMcp[];
  /** 技能目录列表 */
  skillList: AgentSkill[];
  /** 前端读取到的版本号，用于乐观并发保护 */
  expectedRevision?: number | null;
}

/** 内置 MCP 工具候选项 */
export interface McpServiceOption {
  /** Bean 名（后端 local.name 标识） */
  name: string;
  /** 后端 @McpServiceMeta 提供的中文展示名，未配置时退回 Bean 名 */
  displayName?: string | null;
  /** 后端 @McpServiceMeta 提供的一句话主题摘要 */
  summary?: string | null;
  tools: { name?: string | null; description?: string | null }[];
}

/** 配置候选项；对应 AiAgentConfigOptionsDTO */
export interface AgentConfigOptions {
  localMcpServices: McpServiceOption[];
  pluginNames: string[];
}

/** 查询全部智能体配置摘要 */
export async function listAgentConfigs(): Promise<AgentConfigSummary[]> {
  const list = await apiGet<AgentConfigSummary[] | null>("/api/v1/aiAgent/configs");
  return list ?? [];
}

/** 查询单个智能体配置详情（不含密钥明文） */
export function getAgentConfig(agentId: string): Promise<AgentConfigDetail> {
  return apiGet<AgentConfigDetail>(`/api/v1/aiAgent/configs/${encodeURIComponent(agentId)}`);
}

/** 保存并立即应用配置；成功即热更新运行实例 */
export function saveAgentConfig(agentId: string, payload: SaveAgentConfigPayload): Promise<AgentConfigDetail> {
  return apiPut<AgentConfigDetail>(`/api/v1/aiAgent/configs/${encodeURIComponent(agentId)}`, payload);
}

/** 重新应用数据库中已保存的配置 */
export function applyAgentConfig(agentId: string): Promise<AgentConfigDetail> {
  return apiPost<AgentConfigDetail>(`/api/v1/aiAgent/configs/${encodeURIComponent(agentId)}/apply`, {});
}

/** 仅修改展示名称：agentId 与其余配置不变，YAML 只读配置也允许调用 */
export function renameAgentConfig(
  agentId: string,
  payload: { agentName: string; expectedRevision?: number | null },
): Promise<AgentConfigDetail> {
  return apiPost<AgentConfigDetail>(
    `/api/v1/aiAgent/configs/${encodeURIComponent(agentId)}/name`,
    payload,
  );
}

/** 保存 YAML 智能体的展示名称、模型接入、MCP 与技能；提示词/工作流/Runner 等基础结构保持只读 */
export function saveAgentCustomConfig(
  agentId: string,
  payload: SaveAgentCustomPayload,
): Promise<AgentConfigDetail> {
  return apiPut<AgentConfigDetail>(
    `/api/v1/aiAgent/configs/${encodeURIComponent(agentId)}/custom`,
    payload,
  );
}

/** 切换启用状态：只改启用标记并立即热更新，不修改配置内容（YAML 只读配置也通过此接口启停） */
export function setAgentConfigEnabled(
  agentId: string,
  payload: { enabled: boolean; expectedRevision?: number | null },
): Promise<AgentConfigDetail> {
  return apiPost<AgentConfigDetail>(
    `/api/v1/aiAgent/configs/${encodeURIComponent(agentId)}/enabled`,
    payload,
  );
}

/** 删除自定义智能体配置（YAML 配置不可删除）：逻辑删除记录并立即释放运行实例；expectedRevision 非空时校验版本 */
export function deleteAgentConfig(agentId: string, expectedRevision?: number | null): Promise<boolean> {
  const query =
    expectedRevision === null || expectedRevision === undefined
      ? ""
      : `?expectedRevision=${encodeURIComponent(String(expectedRevision))}`;
  return apiDelete<boolean>(`/api/v1/aiAgent/configs/${encodeURIComponent(agentId)}${query}`);
}

/** 智能体配置导出格式：json=完整配置 JSON，yaml=可直接载入的配置文件，draw=高级配置拓扑画布 JSON */
export type AgentConfigExportFormat = "json" | "yaml" | "draw";

/** 读取智能体配置导出文本（复制配置时写入剪贴板） */
export function exportAgentConfigText(
  agentId: string,
  format: AgentConfigExportFormat,
): Promise<string> {
  return apiGet<string>(
    `/api/v1/aiAgent/configs/${encodeURIComponent(agentId)}/export?format=${encodeURIComponent(format)}`,
  );
}

/** 把智能体配置导出到本地文件，返回写入的绝对路径 */
export function exportAgentConfigFile(
  agentId: string,
  path: string,
  format: AgentConfigExportFormat,
): Promise<string> {
  return apiPost<string>(
    `/api/v1/aiAgent/configs/${encodeURIComponent(agentId)}/export/file`,
    { path, format },
  );
}

/** 智能体配置导入格式：auto=自动识别（复制导入），其余对应 JSON / YAML / draw 拓扑 JSON */
export type AgentConfigImportFormat = "auto" | "json" | "yaml" | "draw";

/** 智能体配置导入解析结果：json/yaml 返回完整 config + apiKey；draw 返回拓扑片段 */
export interface AgentConfigImportResult {
  format: "json" | "yaml" | "draw";
  config?: AgentConfigData | null;
  apiKey?: string | null;
  entry?: string | null;
  agents?: AgentSubAgentConfig[] | null;
  agentWorkflows?: AgentWorkflowConfig[] | null;
  runner?: {
    agentName?: string | null;
    pluginNameList?: string[] | null;
  } | null;
}

/** 解析待导入文本（复制导入用 auto；浏览器文件导入按指定格式传） */
export function importAgentConfigText(
  text: string,
  format: AgentConfigImportFormat = "auto",
): Promise<AgentConfigImportResult> {
  return apiPost<AgentConfigImportResult>("/api/v1/aiAgent/configs/import", { text, format });
}

/** 读取并解析本地导入文件（桌面端由后端直接读取路径） */
export function importAgentConfigFile(
  path: string,
  format: Exclude<AgentConfigImportFormat, "auto">,
): Promise<AgentConfigImportResult> {
  return apiPost<AgentConfigImportResult>("/api/v1/aiAgent/configs/import/file", {
    path,
    format,
  });
}

/* ============================================================
   模型配置库（后端 AiModelProviderController）
   接口：/api/v1/aiAgent/modelProviders；主表 URL+Key，子表模型 ID
   ============================================================ */

/** 模型配置主表；apiKeySet 仅表示是否已配置密钥，接口不返回密钥明文 */
export interface AgentModelProvider {
  id: number;
  name: string;
  baseUrl: string;
  apiKeySet: boolean;
  completionsPath: string;
  embeddingsPath: string;
  /** 子表模型 ID 列表 */
  models: string[];
  /** 写入后重新应用引用智能体的失败说明；读取接口为空 */
  warnings?: string[];
}

/** 新建/修改模型配置主表请求 */
export interface SaveAgentModelProviderPayload {
  name: string;
  baseUrl: string;
  /** 空白表示不修改/不设置密钥；显式清除请传 clearApiKey */
  apiKey?: string | null;
  clearApiKey?: boolean | null;
  completionsPath?: string | null;
  embeddingsPath?: string | null;
  /** 新建时随主表一起入库的模型 ID 列表；修改接口忽略 */
  models?: string[] | null;
}

/** 查询模型配置库全部主表及子表模型 */
export async function listAgentModelProviders(): Promise<AgentModelProvider[]> {
  const list = await apiGet<AgentModelProvider[] | null>("/api/v1/aiAgent/modelProviders");
  return list ?? [];
}

/** 新建模型配置主表 */
export function createAgentModelProvider(
  payload: SaveAgentModelProviderPayload,
): Promise<AgentModelProvider> {
  return apiPost<AgentModelProvider>("/api/v1/aiAgent/modelProviders", payload);
}

/** 修改模型配置主表：apiKey 留空保持旧密钥，clearApiKey=true 显式清除 */
export function updateAgentModelProvider(
  id: number,
  payload: SaveAgentModelProviderPayload,
): Promise<AgentModelProvider> {
  return apiPut<AgentModelProvider>(`/api/v1/aiAgent/modelProviders/${id}`, payload);
}

/** 删除模型配置主表及其全部模型；被智能体引用时后端拒绝 */
export function deleteAgentModelProvider(id: number): Promise<boolean> {
  return apiDelete<boolean>(`/api/v1/aiAgent/modelProviders/${id}`);
}

/** 向模型配置主表添加模型 ID */
export function addAgentModelProviderModel(id: number, modelName: string): Promise<AgentModelProvider> {
  return apiPost<AgentModelProvider>(`/api/v1/aiAgent/modelProviders/${id}/models`, { modelName });
}

/** 从模型配置主表删除模型 ID；被智能体引用时后端拒绝（query 参数兼容模型名中的斜杠） */
export function deleteAgentModelProviderModel(
  id: number,
  modelName: string,
): Promise<AgentModelProvider> {
  return apiDelete<AgentModelProvider>(
    `/api/v1/aiAgent/modelProviders/${id}/models?modelName=${encodeURIComponent(modelName)}`,
  );
}

/** 查询可挂载的内置 MCP 工具与插件候选项 */
export async function getAgentConfigOptions(): Promise<AgentConfigOptions> {
  const data = await apiGet<AgentConfigOptions | null>("/api/v1/aiAgent/options");
  return {
    localMcpServices: data?.localMcpServices ?? [],
    pluginNames: data?.pluginNames ?? [],
  };
}

/** 流式对话 SSE 数据帧类型：thinking=思考过程增量，content=正式回答增量，done=结束，error=错误 */
export interface AgentStreamEvent {
  type: "thinking" | "content" | "done" | "error";
  delta?: string;
  message?: string;
}

/**
 * 流式对话：POST /api/v1/chatStream。
 *
 * <p>后端通过 SSE 帧逐条推送：`data: {"type":"thinking|content|done|error","delta":"...","message":"..."}\n\n`。
 * thinking 与 content 分别累加，前端据此把「思考过程」与正式回答分开展示；error 帧按 ApiError 抛出。
 * 若请求在建立流之前就被 Spring 拦截（如参数解析失败），会走普通 JSON 响应，这里按 ApiResult 解析并抛 ApiError。
 *
 * @param payload 对话请求体（sessionId 必填，需先调用 createAgentSession）
 * @param onEvent 收到增量/结束事件时回调
 * @param signal 中止信号；中止时 fetch/read 会抛 AbortError，由调用方识别
 */
export async function chatAgentStream(
  payload: AgentChatPayload,
  onEvent: (event: AgentStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`${API_BASE}/api/v1/chatStream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) throw new ApiError(`流式对话请求失败（HTTP ${res.status}）`);

  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    const result: ApiResult<unknown> = await res.json();
    if (result.code !== "0000") throw new ApiError(result.info || "流式对话失败");
    return;
  }
  if (!res.body) throw new ApiError("当前环境不支持流式读取响应体");

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let dataLines: string[] = [];

  const flushEvent = () => {
    if (dataLines.length === 0) return;
    const raw = dataLines.join("\n");
    dataLines = [];
    if (!raw.trim()) return;
    let event: AgentStreamEvent;
    try {
      event = JSON.parse(raw) as AgentStreamEvent;
    } catch {
      return;
    }
    if (!event || typeof event.type !== "string") return;
    if (event.type === "done") return;
    if (event.type === "error") {
      throw new ApiError(event.message || "流式对话失败");
    }
    onEvent(event);
  };

  const consumeText = (text: string) => {
    buffer += text;
    let lineEnd = buffer.indexOf("\n");
    while (lineEnd >= 0) {
      const line = buffer.slice(0, lineEnd).replace(/\r$/, "");
      buffer = buffer.slice(lineEnd + 1);
      if (line === "") {
        flushEvent();
      } else if (line.startsWith("data:")) {
        // SSE 规范：冒号后最多去掉一个可选空格
        dataLines.push(line.slice(5).replace(/^ /, ""));
      }
      lineEnd = buffer.indexOf("\n");
    }
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.length > 0) consumeText(decoder.decode(value, { stream: true }));
    }
    // 冲掉解码器内部可能残留的半个多字节字符
    const tail = decoder.decode();
    if (tail) consumeText(tail);
    // 处理末尾没有换行的残留行/帧
    if (buffer) consumeText("\n");
    flushEvent();
  } finally {
    reader.releaseLock();
  }
}
