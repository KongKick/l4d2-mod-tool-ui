/**
 * VPK 内部路径 → 目录树。
 *
 * <p>冲突文件列表是扁平的 VPK 相对路径（如 materials/models/props/xxx.vmt），
 * 树形展示需要按 "/" 拆成层级；同一目录下的文件合并到同一个节点。
 */

/** 目录树节点：文件节点 children 为空，file 指向完整路径 */
export interface PathNode {
  /** 单段名称，如 materials、xxx.vmt */
  name: string;
  /** 从根累计的完整路径，作为 React key 与折叠状态标识 */
  path: string;
  /** 文件节点的完整路径；目录节点为 null */
  file: string | null;
  /** 子节点：目录在前、文件在后，各自按名称排序 */
  children: PathNode[];
}

/**
 * 把扁平路径列表构建成目录树。
 *
 * @param files VPK 内部相对路径列表
 * @return 根节点的子节点；入参为空时返回空数组
 */
export function buildPathTree(files: string[]): PathNode[] {
  const root: PathNode = { name: "", path: "", file: null, children: [] };
  for (const file of files) {
    // 统一分隔符并去掉空段，避免 "materials//x.vmt" 这类脏数据产生空目录
    const segments = file.replace(/\\/g, "/").split("/").filter(Boolean);
    if (segments.length === 0) continue;
    let cursor = root;
    for (let i = 0; i < segments.length; i += 1) {
      const isLeaf = i === segments.length - 1;
      const name = segments[i];
      const path = cursor.path ? `${cursor.path}/${name}` : name;
      let next = cursor.children.find((child) => child.name === name && (child.file === null) === !isLeaf);
      if (!next) {
        next = { name, path, file: isLeaf ? file : null, children: [] };
        cursor.children.push(next);
      }
      cursor = next;
    }
  }
  sortNodes(root.children);
  return root.children;
}

/** 目录在前、文件在后，各自按名称不区分大小写排序 */
function sortNodes(nodes: PathNode[]): void {
  nodes.sort((a, b) => {
    const aDir = a.file === null ? 0 : 1;
    const bDir = b.file === null ? 0 : 1;
    if (aDir !== bDir) return aDir - bDir;
    return a.name.localeCompare(b.name, "zh-CN", { sensitivity: "base" });
  });
  for (const node of nodes) {
    if (node.children.length > 0) sortNodes(node.children);
  }
}

/**
 * 统计整棵子树里的文件数：目录行右侧用它提示规模，避免误以为只有一层。
 *
 * @param node 目录或文件节点
 * @return 文件总数；文件节点返回 1
 */
export function countFiles(node: PathNode): number {
  if (node.file !== null) return 1;
  let total = 0;
  for (const child of node.children) total += countFiles(child);
  return total;
}
