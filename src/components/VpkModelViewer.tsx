import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { VpkModelMesh, VpkModelPreview, VpkVtfPreview } from "../api";
import { cx } from "../lib/cx";
import { GlassButton } from "./GlassButton";
import { Icon } from "./Icon";
import { EmptyState } from "./ui";

/*
 * 文件职责：Source 模型（.mdl/.vvd/.vtx）的 three.js 只读 3D 预览，含贴图/线框/骨架/部件开关与信息面板。
 * 所属层：前端组件层。
 * 数据流：父组件传入 /model 预览元信息 → 本组件拉取 /model/mesh 二进制与 /model/texture 贴图 →
 *         three.js 渲染；网格切换/销毁时释放 GPU 资源，过期请求结果直接丢弃。
 * 边界：只读；不提供编辑与动画播放，OBJ 导出按钮由父组件在顶部操作区提供。
 */

/** 已解码的单个网格：顶点属性与索引已按 VpkModelMesh 偏移切好 */
interface DecodedMesh {
  mesh: VpkModelMesh;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
}

/** 场景里一个可切换显示/隐藏的网格对象 */
interface MeshEntry {
  mesh: VpkModelMesh;
  /** 部件键：`${bodypartIndex}:${modelIndex}`，对应 parts 列表 */
  partKey: string;
  material: THREE.MeshStandardMaterial;
  object: THREE.Mesh;
}

/** three.js 场景句柄：建场景时生成，卸载或网格变化时整体销毁 */
interface ViewState {
  renderer: THREE.WebGLRenderer;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  meshEntries: MeshEntry[];
  skeleton: THREE.Group;
  /** 按材质下标缓存的 GPU 贴图，场景销毁时统一释放 */
  texturesByIndex: Map<number, THREE.Texture>;
  dispose: () => void;
}

interface UiState {
  showTextured: boolean;
  showWireframe: boolean;
  showBones: boolean;
  hiddenParts: Set<string>;
  textures: Map<number, HTMLImageElement>;
}

export interface VpkModelViewerProps {
  preview: VpkModelPreview;
  /** 拉取 L4MM 二进制网格数据 */
  loadMesh: () => Promise<ArrayBuffer>;
  /** 读取材质贴图（返回后端解码后的 PNG） */
  loadTexture: (texturePath: string) => Promise<VpkVtfPreview>;
  /**
   * 撑满父容器高度（弹窗最大化时开启）：3D 画布改为 flex-1 吸收多余高度，
   * 底部材质 / 部件卡片自然贴底，不再出现"画布固定 420px + 下方大片空白"。
   * 默认 false 保持原有随内容高度的布局（VPK 浏览页、冲突预览等场景不受影响）。
   */
  fill?: boolean;
}

const MESH_MAGIC = "L4MM";
const MESH_HEADER_BYTES = 44;
const MESH_VERSION = 1;
const VERTEX_STRIDE = 32;
const TEXTURE_CONCURRENCY = 4;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 解析 L4MM 网格二进制。
 *
 * <p>布局见后端 VpkModelMeshCodec：44 字节头 → 每顶点 8 个 float（位置、法线、UV）→ uint32 索引；
 * 每个网格的顶点块由 mesh.vertexOffset/vertexCount 给出，索引值相对本网格自己的顶点块。
 */
function decodeModelMesh(buffer: ArrayBuffer, preview: VpkModelPreview): DecodedMesh[] {
  if (buffer.byteLength < MESH_HEADER_BYTES) {
    throw new Error("模型网格数据不完整");
  }
  const view = new DataView(buffer);
  const magic = String.fromCharCode(
    view.getUint8(0),
    view.getUint8(1),
    view.getUint8(2),
    view.getUint8(3),
  );
  if (magic !== MESH_MAGIC) {
    throw new Error("模型网格数据格式不受支持");
  }
  const version = view.getUint16(4, true);
  const stride = view.getUint16(6, true);
  if (version !== MESH_VERSION || stride !== VERTEX_STRIDE) {
    throw new Error(`模型网格数据版本不受支持（v${version} / ${stride} 字节）`);
  }
  const totalVertices = view.getUint32(8, true);
  const totalIndices = view.getUint32(12, true);
  const vertexBase = MESH_HEADER_BYTES;
  const indexBase = vertexBase + totalVertices * stride;
  if (buffer.byteLength < indexBase + totalIndices * 4) {
    throw new Error("模型网格数据长度不足");
  }

  const meshes: DecodedMesh[] = [];
  for (const part of preview.parts) {
    for (const mesh of part.meshes) {
      if (
        mesh.vertexOffset < 0 ||
        mesh.vertexOffset + mesh.vertexCount > totalVertices ||
        mesh.indexOffset < 0 ||
        mesh.indexOffset + mesh.indexCount > totalIndices
      ) {
        continue;
      }
      const vertexCount = mesh.vertexCount;
      const positions = new Float32Array(vertexCount * 3);
      const normals = new Float32Array(vertexCount * 3);
      const uvs = new Float32Array(vertexCount * 2);
      for (let i = 0; i < vertexCount; i++) {
        const offset = vertexBase + (mesh.vertexOffset + i) * stride;
        positions[i * 3] = view.getFloat32(offset, true);
        positions[i * 3 + 1] = view.getFloat32(offset + 4, true);
        positions[i * 3 + 2] = view.getFloat32(offset + 8, true);
        normals[i * 3] = view.getFloat32(offset + 12, true);
        normals[i * 3 + 1] = view.getFloat32(offset + 16, true);
        normals[i * 3 + 2] = view.getFloat32(offset + 20, true);
        uvs[i * 2] = view.getFloat32(offset + 24, true);
        uvs[i * 2 + 1] = view.getFloat32(offset + 28, true);
      }
      const indices = new Uint32Array(mesh.indexCount);
      for (let i = 0; i < mesh.indexCount; i++) {
        indices[i] = view.getUint32(indexBase + (mesh.indexOffset + i) * 4, true);
      }
      meshes.push({ mesh, positions, normals, uvs, indices });
    }
  }
  if (meshes.length === 0) {
    throw new Error("模型没有可显示的网格");
  }
  return meshes;
}

/** 从容器元素计算出的主题变量读取颜色（WebGL 内部颜色也跟随明暗主题） */
function cssColor(styles: CSSStyleDeclaration, name: string, fallback: string): string {
  const value = styles.getPropertyValue(name).trim();
  return value || fallback;
}

/** 把 base64 PNG 解码成可交给 THREE.Texture 的图片元素 */
function decodeBase64Image(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("贴图图片解码失败"));
    image.src = dataUrl;
  });
}

/** 轴对齐包围盒（Source 坐标系） */
interface ModelBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

/** 合并两个包围盒（原地扩展到包含 other） */
function expandBounds(target: ModelBounds, other: ModelBounds): void {
  if (other.minX < target.minX) target.minX = other.minX;
  if (other.maxX > target.maxX) target.maxX = other.maxX;
  if (other.minY < target.minY) target.minY = other.minY;
  if (other.maxY > target.maxY) target.maxY = other.maxY;
  if (other.minZ < target.minZ) target.minZ = other.minZ;
  if (other.maxZ > target.maxZ) target.maxZ = other.maxZ;
}

/** 两个轴对齐包围盒之间的最短距离（相交或接触时为 0） */
function boundsGap(a: ModelBounds, b: ModelBounds): number {
  const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
  const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
  const dz = Math.max(0, a.minZ - b.maxZ, b.minZ - a.maxZ);
  return Math.hypot(dx, dy, dz);
}

/**
 * 计算用于相机取景的包围盒。
 *
 * <p>只统计被三角形索引引用的顶点：MDL 头里的 hull 常与实际网格不一致，部分 Mod 的顶点块里
 * 还会有未被引用的哨兵顶点；没有有效三角形顶点时回退到元信息里的包围盒。
 * 另外从顶点最多的主体网格出发，把相邻的部件逐层并入取景范围，跳过远离主体的独立附件
 * （例如悬在远处的光环 / 挂件），避免主体枪身被缩得很小；独立附件仍会正常渲染，可缩放查看。
 */
function computeMeshBounds(decoded: DecodedMesh[], preview: VpkModelPreview): ModelBounds {
  const meshBounds: ModelBounds[] = [];
  const meshVertexCounts: number[] = [];
  for (const item of decoded) {
    const positions = item.positions;
    const vertexCount = positions.length / 3;
    const indices = item.indices;
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    let count = 0;
    for (let i = 0; i < indices.length; i++) {
      const index = indices[i];
      if (index >= vertexCount) continue;
      const base = index * 3;
      const x = positions[base];
      const y = positions[base + 1];
      const z = positions[base + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
      count++;
    }
    if (count === 0) continue;
    meshBounds.push({ minX, maxX, minY, maxY, minZ, maxZ });
    meshVertexCounts.push(count);
  }
  if (meshBounds.length === 0) {
    return {
      minX: preview.minX,
      maxX: preview.maxX,
      minY: preview.minY,
      maxY: preview.maxY,
      minZ: preview.minZ,
      maxZ: preview.maxZ,
    };
  }

  let seedIndex = 0;
  for (let i = 1; i < meshBounds.length; i++) {
    if (meshVertexCounts[i] > meshVertexCounts[seedIndex]) seedIndex = i;
  }
  const seed = meshBounds[seedIndex];
  const cluster: ModelBounds = { ...seed };
  const included = new Set<number>([seedIndex]);
  const seedSize = Math.max(seed.maxX - seed.minX, seed.maxY - seed.minY, seed.maxZ - seed.minZ, 0.001);
  const mergeGap = seedSize * 1.25;
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < meshBounds.length; i++) {
      if (included.has(i)) continue;
      if (boundsGap(cluster, meshBounds[i]) <= mergeGap) {
        expandBounds(cluster, meshBounds[i]);
        included.add(i);
        changed = true;
      }
    }
  }
  return cluster;
}

/**
 * 建立 three.js 场景：相机按实际网格包围盒自动取景，模型组绕 X 轴 -90° 把 Source 的 Z-up 转成 three 的 Y-up。
 *
 * <p>坐标换算与 OBJ 导出保持一致：位置 (x, y, z) → (x, z, −y)。
 */
function createScene(mount: HTMLDivElement, preview: VpkModelPreview, decoded: DecodedMesh[]): ViewState {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.domElement.style.display = "block";
  renderer.domElement.style.width = "100%";
  renderer.domElement.style.height = "100%";
  mount.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const styles = getComputedStyle(mount);
  const accent = new THREE.Color(cssColor(styles, "--accent-hi", "#b58a35"));
  const gridMajor = new THREE.Color(cssColor(styles, "--border-strong", "#9a9a9a"));
  const gridMinor = new THREE.Color(cssColor(styles, "--border", "#cccccc"));

  const bounds = computeMeshBounds(decoded, preview);
  const sizeX = Math.max(bounds.maxX - bounds.minX, 0.001);
  const sizeY = Math.max(bounds.maxY - bounds.minY, 0.001);
  const sizeZ = Math.max(bounds.maxZ - bounds.minZ, 0.001);
  const radius = Math.max(0.5 * Math.hypot(sizeX, sizeY, sizeZ), 0.01);
  // Source 坐标经 (x, z, −y) 映射到 three.js 后的包围盒中心与底面高度
  const center = new THREE.Vector3(
    (bounds.minX + bounds.maxX) / 2,
    (bounds.minZ + bounds.maxZ) / 2,
    -(bounds.minY + bounds.maxY) / 2,
  );
  const bottomY = center.y - sizeZ / 2;

  const cameraFov = 38;
  const cameraDir = new THREE.Vector3(0.55, 0.38, 1).normalize();
  const camera = new THREE.PerspectiveCamera(cameraFov, 1, radius * 0.01, radius * 80);
  // 把包围盒投影到相机右/上方向，结合当前画布宽高比计算刚好容纳模型的观察距离，留 16% 边距
  const initialAspect = Math.max(mount.clientWidth / Math.max(mount.clientHeight, 1), 0.1);
  const tanV = Math.tan(THREE.MathUtils.degToRad(cameraFov / 2));
  const tanH = tanV * initialAspect;
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), cameraDir).normalize();
  const up = new THREE.Vector3().crossVectors(cameraDir, right).normalize();
  // three 坐标系尺寸：x = sizeX，y = sizeZ（Source 的 Z 变成竖直方向），z = sizeY
  const halfWidth =
    0.5 * (sizeX * Math.abs(right.x) + sizeZ * Math.abs(right.y) + sizeY * Math.abs(right.z));
  const halfHeight =
    0.5 * (sizeX * Math.abs(up.x) + sizeZ * Math.abs(up.y) + sizeY * Math.abs(up.z));
  const halfDepth =
    0.5 * (sizeX * Math.abs(cameraDir.x) + sizeZ * Math.abs(cameraDir.y) + sizeY * Math.abs(cameraDir.z));
  const fitDistance = Math.max(
    (Math.max(halfWidth / tanH, halfHeight / tanV) + halfDepth) * 1.16,
    radius * 0.8,
  );
  camera.position.copy(center).addScaledVector(cameraDir, fitDistance);
  camera.updateProjectionMatrix();

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(center);
  controls.enableDamping = true;
  controls.dampingFactor = 0.09;
  controls.minDistance = radius * 0.12;
  controls.maxDistance = fitDistance * 6;
  controls.update();

  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, 1.35));
  const keyLight = new THREE.DirectionalLight(0xffffff, 2.1);
  keyLight.position.copy(center).add(new THREE.Vector3(radius * 1.4, radius * 2.0, radius * 1.6));
  scene.add(keyLight);
  const fillLight = new THREE.DirectionalLight(0xffffff, 0.75);
  fillLight.position.copy(center).add(new THREE.Vector3(-radius * 1.5, radius * 0.4, -radius * 1.2));
  scene.add(fillLight);

  const grid = new THREE.GridHelper(radius * 3.2, 16, gridMajor, gridMinor);
  grid.position.set(center.x, bottomY, center.z);
  const gridMaterials = Array.isArray(grid.material) ? grid.material : [grid.material];
  for (const gridMaterial of gridMaterials) {
    gridMaterial.transparent = true;
    gridMaterial.opacity = 0.35;
  }
  scene.add(grid);

  const modelGroup = new THREE.Group();
  modelGroup.rotation.x = -Math.PI / 2;
  scene.add(modelGroup);

  const materialInfoByIndex = new Map(preview.materials.map((item) => [item.index, item]));
  const meshEntries: MeshEntry[] = [];
  for (const item of decoded) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(item.positions, 3));
    geometry.setAttribute("normal", new THREE.BufferAttribute(item.normals, 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(item.uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(item.indices, 1));
    const info = materialInfoByIndex.get(item.mesh.materialIndex);
    const material = new THREE.MeshStandardMaterial({
      color: 0xb4b9c2,
      roughness: 0.78,
      metalness: 0.08,
      // Source 模型的三角形绕序与 three.js 默认正面相反，双面渲染避免出现背面剔除后的空洞
      side: THREE.DoubleSide,
      transparent: Boolean(info?.translucent),
      opacity: info?.translucent ? 0.94 : 1,
      alphaTest: info?.alphaTest ? 0.5 : 0,
    });
    const object = new THREE.Mesh(geometry, material);
    modelGroup.add(object);
    meshEntries.push({
      mesh: item.mesh,
      partKey: `${item.mesh.bodypartIndex}:${item.mesh.modelIndex}`,
      material,
      object,
    });
  }

  // 绑定姿势骨架：父骨骼连线段 + 关节圆点，与网格同处一个旋转组，坐标系一致
  const skeleton = new THREE.Group();
  const boneSegments: number[] = [];
  for (const bone of preview.bones) {
    if (bone.parent < 0 || bone.parent >= preview.bones.length) continue;
    const parent = preview.bones[bone.parent];
    boneSegments.push(bone.x, bone.y, bone.z, parent.x, parent.y, parent.z);
  }
  const skeletonResources: { dispose: () => void }[] = [];
  if (boneSegments.length > 0) {
    const lineGeometry = new THREE.BufferGeometry();
    lineGeometry.setAttribute("position", new THREE.Float32BufferAttribute(boneSegments, 3));
    const lineMaterial = new THREE.LineBasicMaterial({
      color: accent,
      depthTest: false,
      transparent: true,
      opacity: 0.95,
    });
    const lines = new THREE.LineSegments(lineGeometry, lineMaterial);
    lines.renderOrder = 10;
    skeleton.add(lines);
    skeletonResources.push(lineGeometry, lineMaterial);
  }
  if (preview.bones.length > 0) {
    const jointGeometry = new THREE.BufferGeometry();
    const jointPositions = new Float32Array(preview.bones.length * 3);
    preview.bones.forEach((bone, index) => {
      jointPositions[index * 3] = bone.x;
      jointPositions[index * 3 + 1] = bone.y;
      jointPositions[index * 3 + 2] = bone.z;
    });
    jointGeometry.setAttribute("position", new THREE.BufferAttribute(jointPositions, 3));
    const jointMaterial = new THREE.PointsMaterial({
      color: accent,
      size: 5,
      sizeAttenuation: false,
      depthTest: false,
      transparent: true,
    });
    const joints = new THREE.Points(jointGeometry, jointMaterial);
    joints.renderOrder = 11;
    skeleton.add(joints);
    skeletonResources.push(jointGeometry, jointMaterial);
  }
  skeleton.visible = false;
  modelGroup.add(skeleton);

  const resize = () => {
    const width = mount.clientWidth;
    const height = mount.clientHeight;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  };
  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(mount);

  let frameId = 0;
  let disposed = false;
  const renderFrame = () => {
    if (disposed) return;
    frameId = requestAnimationFrame(renderFrame);
    controls.update();
    renderer.render(scene, camera);
  };
  renderFrame();

  const texturesByIndex = new Map<number, THREE.Texture>();
  const dispose = () => {
    disposed = true;
    cancelAnimationFrame(frameId);
    observer.disconnect();
    controls.dispose();
    for (const entry of meshEntries) {
      entry.object.geometry.dispose();
      entry.material.dispose();
    }
    for (const resource of skeletonResources) resource.dispose();
    grid.geometry.dispose();
    for (const gridMaterial of gridMaterials) gridMaterial.dispose();
    texturesByIndex.forEach((texture) => texture.dispose());
    texturesByIndex.clear();
    renderer.dispose();
    renderer.forceContextLoss();
    if (renderer.domElement.parentElement === mount) {
      mount.removeChild(renderer.domElement);
    }
  };

  return { renderer, camera, controls, meshEntries, skeleton, texturesByIndex, dispose };
}

/** 把当前 UI 状态同步到场景：贴图开关、线框、骨架、部件显隐 */
function applyViewState(view: ViewState, preview: VpkModelPreview, ui: UiState) {
  const materialInfoByIndex = new Map(preview.materials.map((item) => [item.index, item]));
  const anisotropy = view.renderer.capabilities.getMaxAnisotropy();
  for (const entry of view.meshEntries) {
    const info = materialInfoByIndex.get(entry.mesh.materialIndex);
    const tintR = info?.tintR ?? 1;
    const tintG = info?.tintG ?? 1;
    const tintB = info?.tintB ?? 1;
    const image = ui.showTextured ? ui.textures.get(entry.mesh.materialIndex) : undefined;
    let map: THREE.Texture | null = null;
    if (image) {
      let texture = view.texturesByIndex.get(entry.mesh.materialIndex);
      if (!texture) {
        texture = new THREE.Texture(image);
        // VTF 的 UV 原点在左上角，与 three.js 默认的 flipY 相反
        texture.flipY = false;
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = anisotropy;
        texture.needsUpdate = true;
        view.texturesByIndex.set(entry.mesh.materialIndex, texture);
      }
      map = texture;
    }
    const material = entry.material;
    material.map = map;
    if (map) {
      material.color.setRGB(tintR, tintG, tintB);
    } else {
      // 没有贴图或关闭贴图时用中性灰，让几何轮廓仍可辨认
      const gray = ui.showTextured ? 0.62 : 0.72;
      material.color.setRGB(tintR * gray, tintG * gray, tintB * gray);
    }
    material.wireframe = ui.showWireframe;
    material.needsUpdate = true;
    entry.object.visible = !ui.hiddenParts.has(entry.partKey);
  }
  view.skeleton.visible = ui.showBones;
}

function materialStatusLabel(status: string): string {
  if (status === "ready") return "贴图就绪";
  if (status === "vtf-missing") return "缺少 .vtf 贴图";
  if (status === "vmt-missing") return "缺少 .vmt 材质";
  return status;
}

function materialStatusColor(status: string): string {
  if (status === "ready") return "var(--ok)";
  if (status === "vtf-missing") return "var(--warn)";
  return "var(--text-faint)";
}

/**
 * 模型只读 3D 预览。
 *
 * <p>父组件用 key 绑定「当前路径 + 重载计数 + 会话状态」，换文件时直接重新挂载，组件内部不处理跨文件状态。
 */
export function VpkModelViewer({ preview, loadMesh, loadTexture, fill = false }: VpkModelViewerProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<ViewState | null>(null);
  const loadMeshRef = useRef(loadMesh);
  const loadTextureRef = useRef(loadTexture);
  loadMeshRef.current = loadMesh;
  loadTextureRef.current = loadTexture;

  const [meshData, setMeshData] = useState<DecodedMesh[] | null>(null);
  const [meshLoading, setMeshLoading] = useState(true);
  const [meshError, setMeshError] = useState<string | null>(null);
  const [meshReload, setMeshReload] = useState(0);
  const [textures, setTextures] = useState<Map<number, HTMLImageElement>>(new Map());
  const [textureProgress, setTextureProgress] = useState({ done: 0, total: 0, failed: 0 });
  const [showTextured, setShowTextured] = useState(true);
  const [showWireframe, setShowWireframe] = useState(false);
  const [showBones, setShowBones] = useState(false);
  const [hiddenParts, setHiddenParts] = useState<Set<string>>(new Set());
  const [sceneReady, setSceneReady] = useState(false);
  const [sceneError, setSceneError] = useState<string | null>(null);

  const uiStateRef = useRef<UiState>({ showTextured, showWireframe, showBones, hiddenParts, textures });
  uiStateRef.current = { showTextured, showWireframe, showBones, hiddenParts, textures };

  const readyMaterials = useMemo(
    () => preview.materials.filter((item) => item.status === "ready" && Boolean(item.texturePath)),
    [preview.materials],
  );

  // 1) 拉取并解码网格二进制；换模型或点重试都重新发起
  useEffect(() => {
    let active = true;
    setMeshData(null);
    setMeshError(null);
    setMeshLoading(true);
    loadMeshRef.current()
      .then((buffer) => {
        if (!active) return;
        setMeshData(decodeModelMesh(buffer, preview));
        setMeshLoading(false);
      })
      .catch((error) => {
        if (!active) return;
        setMeshLoading(false);
        setMeshError(errorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [preview, meshReload]);

  // 2) 按有限并发拉取材质贴图并解码成图片元素；贴图失败只计数，不影响 3D 预览
  useEffect(() => {
    let active = true;
    const total = readyMaterials.length;
    setTextures(new Map());
    setTextureProgress({ done: 0, total, failed: 0 });
    if (total === 0) return;
    let cursor = 0;
    let done = 0;
    let failed = 0;
    const worker = async () => {
      while (active) {
        const index = cursor;
        cursor += 1;
        const material = readyMaterials[index];
        if (!material || !material.texturePath) return;
        try {
          const response = await loadTextureRef.current(material.texturePath);
          if (!active) return;
          if (response.decodable && response.imageBase64) {
            const image = await decodeBase64Image(`data:image/png;base64,${response.imageBase64}`);
            if (!active) return;
            setTextures((previous) => new Map(previous).set(material.index, image));
          } else {
            failed += 1;
          }
        } catch {
          if (!active) return;
          failed += 1;
        }
        done += 1;
        if (active) setTextureProgress({ done, total, failed });
      }
    };
    void Promise.all(
      Array.from({ length: Math.min(TEXTURE_CONCURRENCY, total) }, () => worker()),
    );
    return () => {
      active = false;
    };
  }, [readyMaterials]);

  // 3) 网格就绪后建立 three.js 场景；网格变化或卸载时整体销毁并释放 GPU 资源
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount || !meshData) {
      setSceneReady(false);
      return;
    }
    setSceneReady(false);
    let view: ViewState;
    try {
      view = createScene(mount, preview, meshData);
    } catch (error) {
      setSceneError(errorMessage(error));
      return;
    }
    viewRef.current = view;
    setSceneError(null);
    applyViewState(view, preview, uiStateRef.current);
    setSceneReady(true);
    return () => {
      if (viewRef.current === view) viewRef.current = null;
      view.dispose();
    };
  }, [meshData, preview]);

  // 4) UI 开关与贴图到达后只更新材质属性，不重建场景
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !sceneReady) return;
    applyViewState(view, preview, { showTextured, showWireframe, showBones, hiddenParts, textures });
  }, [showTextured, showWireframe, showBones, hiddenParts, textures, preview, sceneReady]);

  const togglePart = (partKey: string) => {
    setHiddenParts((previous) => {
      const next = new Set(previous);
      if (next.has(partKey)) next.delete(partKey);
      else next.add(partKey);
      return next;
    });
  };

  if (!preview.decodable) {
    return (
      <EmptyState
        icon="box"
        title="暂无法预览此模型"
        desc={preview.reason ?? "模型数据结构不符合预期"}
      />
    );
  }

  const stats: { label: string; value: string }[] = [
    { label: "顶点", value: preview.vertexCount.toLocaleString() },
    { label: "三角面", value: preview.triangleCount.toLocaleString() },
    { label: "骨骼", value: preview.boneCount.toLocaleString() },
    { label: "部件变体", value: preview.parts.length.toLocaleString() },
    { label: "材质", value: preview.materials.length.toLocaleString() },
    { label: "动画序列", value: preview.sequenceCount.toLocaleString() },
  ];
  const checksumText = (preview.checksum >>> 0).toString(16).toUpperCase().padStart(8, "0");
  const sizeText = `${(preview.maxX - preview.minX).toFixed(1)} × ${(preview.maxY - preview.minY).toFixed(1)} × ${(preview.maxZ - preview.minZ).toFixed(1)}`;
  const texturesPending = textureProgress.total > 0 && textureProgress.done < textureProgress.total;
  const sceneFailed = Boolean(meshError) || Boolean(sceneError);
  const overlayMessage = meshLoading
    ? "正在读取模型网格…"
    : !sceneReady && !sceneFailed
      ? "正在构建 3D 场景…"
      : null;
  const visibleSequences = preview.sequences.slice(0, 24);
  const restSequences = preview.sequenceCount - visibleSequences.length;

  return (
    <div className={cx(fill ? "flex h-full min-h-0 flex-col gap-2" : "space-y-2")}>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-[10px] text-faint">
        <span className="badge badge-accent">MDL v{preview.formatVersion}</span>
        <span className="badge">只读 · 3D</span>
        <span className="font-mono">{preview.modelName}</span>
        <span>·</span>
        <span>LOD0 · 绑定姿势</span>
        <span>·</span>
        <span>checksum {checksumText}</span>
        <span>·</span>
        <span>尺寸 {sizeText}</span>
      </div>

      {preview.warnings.length > 0 && (
        <div className="shrink-0 rounded-[7px] border border-[color-mix(in_srgb,var(--warn)_28%,transparent)] bg-[color-mix(in_srgb,var(--warn)_8%,transparent)] px-2.5 py-1.5 text-[10px] leading-relaxed text-[var(--warn)]">
          {preview.warnings.map((warning) => (
            <div key={warning}>{warning}</div>
          ))}
        </div>
      )}

      <div className="grid shrink-0 grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-6">
        {stats.map((stat) => (
          <div
            key={stat.label}
            className="rounded-[7px] border border-line bg-[color-mix(in_srgb,var(--card-bg-soft)_65%,transparent)] px-2.5 py-1.5"
          >
            <div className="font-mono text-[12.5px] font-semibold leading-tight text-ink">
              {stat.value}
            </div>
            <div className="mt-0.5 text-[9.5px] text-faint">{stat.label}</div>
          </div>
        ))}
      </div>

      {/* fill 模式（弹窗最大化）：画布 flex-1 吃满剩余高度，保底 420px，窗口过矮时退回外层滚动 */}
      <div
        className={cx(
          "relative overflow-hidden rounded-[8px] border border-line bg-[color-mix(in_srgb,var(--card-bg-soft)_65%,transparent)]",
          fill ? "min-h-[420px] flex-1" : "h-[420px]",
        )}
      >
        <div ref={mountRef} className="absolute inset-0" />

        <div className="absolute left-2 top-2 flex flex-wrap items-center gap-1">
          <GlassButton
            size="xs"
            variant={showTextured ? "primary" : "glass"}
            onClick={() => setShowTextured((value) => !value)}
            title={showTextured ? "关闭贴图，改用灰色材质显示" : "显示材质贴图"}
            aria-pressed={showTextured}
          >
            <Icon name="image" size={11} />
            贴图
          </GlassButton>
          <GlassButton
            size="xs"
            variant={showWireframe ? "primary" : "glass"}
            onClick={() => setShowWireframe((value) => !value)}
            title={showWireframe ? "关闭线框渲染" : "切换线框渲染"}
            aria-pressed={showWireframe}
          >
            <Icon name="grid" size={11} />
            线框
          </GlassButton>
          <GlassButton
            size="xs"
            variant={showBones ? "primary" : "glass"}
            onClick={() => setShowBones((value) => !value)}
            disabled={preview.bones.length === 0}
            title={preview.bones.length === 0 ? "该模型没有骨骼信息" : "显示/隐藏绑定姿势骨架"}
            aria-pressed={showBones}
          >
            <Icon name="share" size={11} />
            骨架
          </GlassButton>
        </div>

        {texturesPending && (
          <div className="absolute right-2 top-2 rounded-[6px] border border-line bg-[var(--card-bg)] px-2 py-1 font-mono text-[9.5px] text-dim">
            贴图 {textureProgress.done}/{textureProgress.total}
            {textureProgress.failed > 0 ? ` · 失败 ${textureProgress.failed}` : ""}
          </div>
        )}

        {overlayMessage && !sceneFailed && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center bg-[color-mix(in_srgb,var(--card-bg)_55%,transparent)] text-[11px] text-dim">
            {overlayMessage}
          </div>
        )}

        {sceneFailed && (
          <div className="absolute inset-0 grid place-items-center bg-[color-mix(in_srgb,var(--card-bg)_72%,transparent)] p-4">
            <div className="flex flex-col items-center gap-2 text-center">
              <div className="text-[12px] font-semibold text-ink">3D 预览加载失败</div>
              <div className="max-w-[420px] text-[10.5px] leading-relaxed text-dim">
                {meshError ?? sceneError}
              </div>
              <GlassButton size="xs" onClick={() => setMeshReload((value) => value + 1)}>
                <Icon name="refresh" size={11} />
                重试
              </GlassButton>
            </div>
          </div>
        )}

        {!sceneFailed && sceneReady && (
          <div className="pointer-events-none absolute bottom-2 left-2 rounded-[5px] bg-[color-mix(in_srgb,var(--card-bg)_70%,transparent)] px-1.5 py-0.5 text-[9.5px] text-faint">
            左键旋转 · 滚轮缩放 · 右键平移
          </div>
        )}
      </div>

      <div className="grid shrink-0 gap-2 lg:grid-cols-2">
        <div className="overflow-hidden rounded-[8px] border border-line bg-[var(--card-bg-soft)]">
          <div className="flex items-center gap-2 border-b border-line px-3 py-2">
            <Icon name="palette" size={12} className="shrink-0 text-faint" />
            <span className="text-[11.5px] font-semibold text-ink">材质</span>
            <span className="ml-auto rounded-[4px] bg-[color-mix(in_srgb,var(--ink)_6%,transparent)] px-1.5 py-0.5 font-mono text-[9px] text-faint">
              {preview.materials.length}
            </span>
          </div>
          <div className="max-h-[180px] space-y-1 overflow-auto p-2">
            {preview.materials.length === 0 && (
              <div className="px-1 py-2 text-[10.5px] text-faint">该模型没有材质槽位</div>
            )}
            {preview.materials.map((material) => (
              <div
                key={material.index}
                className="flex items-center gap-2 rounded-[6px] px-1.5 py-1 hover:bg-[color-mix(in_srgb,var(--accent)_7%,transparent)]"
                title={[
                  material.name,
                  material.vmtPath ? `VMT：${material.vmtPath}` : null,
                  material.texturePath ? `贴图：${material.texturePath}` : null,
                  material.textureSource ? `来源：${material.textureSource}` : null,
                ]
                  .filter(Boolean)
                  .join("\n")}
              >
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ background: materialStatusColor(material.status) }}
                />
                <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-text">
                  {material.name}
                </span>
                <span className="shrink-0 text-[9.5px] text-faint">
                  {materialStatusLabel(material.status)}
                  {material.status === "ready" &&
                  material.textureSource &&
                  material.textureSource !== "当前 VPK"
                    ? ` · ${material.textureSource}`
                    : ""}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="overflow-hidden rounded-[8px] border border-line bg-[var(--card-bg-soft)]">
          <div className="flex items-center gap-2 border-b border-line px-3 py-2">
            <Icon name="box" size={12} className="shrink-0 text-faint" />
            <span className="text-[11.5px] font-semibold text-ink">部件与变体</span>
            <span className="ml-auto rounded-[4px] bg-[color-mix(in_srgb,var(--ink)_6%,transparent)] px-1.5 py-0.5 font-mono text-[9px] text-faint">
              {preview.parts.length}
            </span>
          </div>
          <div className="max-h-[180px] space-y-0.5 overflow-auto p-2">
            {preview.parts.length === 0 && (
              <div className="px-1 py-2 text-[10.5px] text-faint">该模型没有可显示的部件</div>
            )}
            {preview.parts.map((part) => {
              const partKey = `${part.bodypartIndex}:${part.modelIndex}`;
              const visible = !hiddenParts.has(partKey);
              return (
                <label
                  key={partKey}
                  className={cx(
                    "flex cursor-pointer items-center gap-2 rounded-[6px] px-1.5 py-1 hover:bg-[color-mix(in_srgb,var(--accent)_7%,transparent)]",
                    !visible && "opacity-55",
                  )}
                  title={`部件 ${part.bodypartIndex} · 变体 ${part.modelIndex} · ${part.vertexCount.toLocaleString()} 顶点 · ${part.triangleCount.toLocaleString()} 面`}
                >
                  <input
                    type="checkbox"
                    className="checkbox"
                    checked={visible}
                    onChange={() => togglePart(partKey)}
                  />
                  <span className="min-w-0 flex-1 truncate text-[10.5px] text-text">
                    <span className="font-mono">{part.bodypartName}</span>
                    <span className="text-faint"> / </span>
                    <span className="font-mono text-dim">{part.modelName}</span>
                  </span>
                  <span className="shrink-0 font-mono text-[9.5px] text-faint">
                    {part.triangleCount.toLocaleString()} 面
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      </div>

      {preview.sequences.length > 0 && (
        <div className="shrink-0 overflow-hidden rounded-[8px] border border-line bg-[var(--card-bg-soft)]">
          <div className="flex items-center gap-2 border-b border-line px-3 py-2">
            <Icon name="clock" size={12} className="shrink-0 text-faint" />
            <span className="text-[11.5px] font-semibold text-ink">动画序列</span>
            <span className="ml-auto rounded-[4px] bg-[color-mix(in_srgb,var(--ink)_6%,transparent)] px-1.5 py-0.5 font-mono text-[9px] text-faint">
              {preview.sequenceCount}
            </span>
          </div>
          <div className="flex max-h-[92px] flex-wrap gap-1 overflow-auto p-2.5">
            {visibleSequences.map((name, index) => (
              <span
                key={`${name}:${index}`}
                className="inline-flex items-center rounded-[4px] border border-line bg-[color-mix(in_srgb,var(--card-bg-soft)_65%,transparent)] px-1.5 py-0.5 font-mono text-[9.5px] text-dim"
              >
                {name || "(未命名)"}
              </span>
            ))}
            {restSequences > 0 && (
              <span className="inline-flex items-center px-1 text-[9.5px] text-faint">
                +{restSequences} 个
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}