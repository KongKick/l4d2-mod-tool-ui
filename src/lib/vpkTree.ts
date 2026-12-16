import type { VpkEntry } from "../api";

/*
 * 文件职责：把后端返回的 VPK 扁平条目列表构建成前端目录树，并提供搜索过滤/展开路径计算。
 * 所属层：前端纯数据工具，不依赖 React 或样式。
 * 数据流：VpkEntry[] → VpkTreeNode（目录优先、文件在后）→ VpkContentPanel 渲染。
 * 边界：只处理路径与大小，不读取文件内容。
 */

export interface VpkTreeNode {
  /** 节点名；根节点为空串 */
  name: string;
  /** 完整内部路径；目录没有尾部 / */
  path: string;
  type: "dir" | "file";
  /** 文件为自身大小；目录为所有子孙文件大小之和 */
  sizeBytes: number;
  /** 目录下文件总数；文件为 1 */
  fileCount: number;
  /** 是否包含外部卷条目 */
  external: boolean;
  children: VpkTreeNode[];
}

/** 构建目录树；目录在前，文件按名称自然排序 */
export function buildVpkTree(entries: VpkEntry[]): VpkTreeNode {
  const root: VpkTreeNode = {
    name: "",
    path: "",
    type: "dir",
    sizeBytes: 0,
    fileCount: 0,
    external: false,
    children: [],
  };
  const dirs = new Map<string, VpkTreeNode>([["", root]]);

  for (const entry of entries) {
    const normalized = entry.path.replace(/\\/g, "/").replace(/^\/+/, "");
    const parts = normalized.split("/").filter(Boolean);
    if (parts.length === 0) continue;

    let current = root;
    let currentPath = "";
    for (let i = 0; i < parts.length - 1; i += 1) {
      currentPath = currentPath ? `${currentPath}/${parts[i]}` : parts[i];
      let dir = dirs.get(currentPath);
      if (!dir) {
        dir = {
          name: parts[i],
          path: currentPath,
          type: "dir",
          sizeBytes: 0,
          fileCount: 0,
          external: false,
          children: [],
        };
        dirs.set(currentPath, dir);
        current.children.push(dir);
      }
      current = dir;
    }

    const name = parts[parts.length - 1];
    current.children.push({
      name,
      path: normalized,
      type: "file",
      sizeBytes: entry.sizeBytes,
      fileCount: 1,
      external: entry.external,
      children: [],
    });
  }

  aggregate(root);
  sortChildren(root);
  return root;
}

/** 搜索过滤：保留命中文件的祖先目录；没有命中返回 null */
export function filterVpkTree(node: VpkTreeNode, query: string): VpkTreeNode | null {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return node;

  if (node.type === "file") {
    return node.path.toLowerCase().includes(keyword) ? node : null;
  }

  const children = node.children
    .map((child) => filterVpkTree(child, keyword))
    .filter((child): child is VpkTreeNode => child !== null);
  if (children.length === 0) return null;
  return { ...node, children };
}

/** 搜索时自动展开的目录路径：包含命中文件的所有祖先目录 */
export function collectAncestorDirs(node: VpkTreeNode, query: string): Set<string> {
  const keyword = query.trim().toLowerCase();
  const result = new Set<string>();
  if (!keyword) return result;

  const visit = (current: VpkTreeNode): boolean => {
    if (current.type === "file") {
      return current.path.toLowerCase().includes(keyword);
    }
    let matched = false;
    for (const child of current.children) {
      if (visit(child)) {
        matched = true;
      }
    }
    if (matched && current.path) {
      result.add(current.path);
    }
    return matched;
  };
  visit(node);
  return result;
}

/** 全部目录路径，用于“全部展开” */
export function collectAllDirPaths(node: VpkTreeNode): Set<string> {
  const result = new Set<string>();
  const visit = (current: VpkTreeNode) => {
    if (current.type !== "dir") return;
    if (current.path) result.add(current.path);
    current.children.forEach(visit);
  };
  visit(node);
  return result;
}

function aggregate(node: VpkTreeNode): { sizeBytes: number; fileCount: number; external: boolean } {
  if (node.type === "file") {
    return { sizeBytes: node.sizeBytes, fileCount: 1, external: node.external };
  }
  let sizeBytes = 0;
  let fileCount = 0;
  let external = false;
  for (const child of node.children) {
    const summary = aggregate(child);
    sizeBytes += summary.sizeBytes;
    fileCount += summary.fileCount;
    external = external || summary.external;
  }
  node.sizeBytes = sizeBytes;
  node.fileCount = fileCount;
  node.external = external;
  return { sizeBytes, fileCount, external };
}

function sortChildren(node: VpkTreeNode): void {
  node.children.sort((left, right) => {
    if (left.type !== right.type) return left.type === "dir" ? -1 : 1;
    return left.name.localeCompare(right.name, "zh-CN", {
      numeric: true,
      sensitivity: "base",
    });
  });
  node.children.forEach(sortChildren);
}