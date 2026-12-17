/**
 * 冲突文件的树形视图：按 VPK 内部目录层级展开。
 *
 * <p>列表视图适合快速扫读平铺路径；树形视图适合判断「冲突集中在哪个目录」，
 * 例如整个 materials/models/props 都被覆盖时一眼能看出来。
 */

import { useMemo, useState } from "react";
import { Icon } from "./Icon";
import { HighlightText } from "./HighlightText";
import { cx } from "../lib/cx";
import { buildPathTree, countFiles, type PathNode } from "../lib/pathTree";
import { conflictOpenActionTitle, fileKind } from "../lib/vpkFileKind";

interface Props {
  /** 该组全部冲突文件路径 */
  files: string[];
  /** 文件打开入口（文本可编辑，其他格式预览/替换）；不传则不显示「打开」 */
  onOpenFile?: (file: string) => void;
  /** 搜索关键词：在目录名与文件名中高亮命中片段 */
  highlightTerms?: string[];
}

/**
 * 冲突文件树。
 *
 * <p>默认展开前两层，深层目录折叠，避免几百个文件一次性铺满屏幕。
 */
export function ConflictFileTree({ files, onOpenFile, highlightTerms = [] }: Props) {
  const tree = useMemo(() => buildPathTree(files), [files]);
  // 树形节点按单段展示：带 "/" 的路径关键词拆成目录段，才能命中对应的目录行
  const treeTerms = useMemo(() => {
    if (highlightTerms.length === 0) return [];
    const terms = new Set<string>();
    for (const term of highlightTerms) {
      terms.add(term);
      if (term.includes("/")) {
        for (const part of term.split("/")) {
          if (part) terms.add(part);
        }
      }
    }
    return [...terms];
  }, [highlightTerms]);
  // 折叠集合：记录「被收起」的目录路径，默认空 = 全部展开
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  function toggle(path: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  if (tree.length === 0) {
    return <p className="px-4 py-2 text-[11px] text-faint">没有可展示的文件</p>;
  }

  return (
    <div className="max-h-[320px] overflow-auto px-4 py-1.5">
      <ul className="font-mono text-[11px]">
        {tree.map((node) => (
          <TreeItem
            key={node.path}
            node={node}
            depth={0}
            collapsed={collapsed}
            onToggle={toggle}
            onOpenFile={onOpenFile}
            highlightTerms={treeTerms}
          />
        ))}
      </ul>
    </div>
  );
}

function TreeItem({
  node,
  depth,
  collapsed,
  onToggle,
  onOpenFile,
  highlightTerms,
}: {
  node: PathNode;
  depth: number;
  collapsed: Set<string>;
  onToggle: (path: string) => void;
  onOpenFile?: (file: string) => void;
  highlightTerms: string[];
}) {
  const isDir = node.file === null;
  const open = isDir && !collapsed.has(node.path);
  const kind = isDir ? null : fileKind(node.name);

  return (
    <li>
      <div
        className={cx(
          "group flex items-center gap-1.5 rounded-[5px] py-[3px] pr-1 transition-colors",
          isDir ? "cursor-pointer hover:bg-[var(--card-bg)]" : "hover:bg-[var(--card-bg-soft)]",
        )}
        // 目录整行可点：命中区域比小箭头大得多
        onClick={isDir ? () => onToggle(node.path) : undefined}
        // 层级缩进用 padding 而不是 margin，让悬停底色从缩进处开始，视觉更整齐
        style={{ paddingLeft: `${depth * 14 + 2}px` }}
        title={isDir ? (open ? "收起目录" : "展开目录") : node.file ?? node.name}
      >
        {isDir ? (
          <>
            <Icon
              name="chevron"
              size={10}
              className={cx("shrink-0 text-faint transition-transform", open && "rotate-90")}
            />
            <Icon name="folder" size={11} className="shrink-0 text-[var(--accent)]/70" />
            <span className="truncate font-medium text-dim">
              <HighlightText text={node.name} terms={highlightTerms} />
            </span>
            <span className="shrink-0 font-mono text-[10px] text-faint/70">
              {countFiles(node)}
            </span>
          </>
        ) : (
          <>
            {/* 文件没有折叠箭头，用占位保持与目录同列对齐 */}
            <span className="w-[10px] shrink-0" />
            {kind && <span className={cx("chip shrink-0 text-[9.5px]", kind.className)}>{kind.label}</span>}
            <span className="min-w-0 flex-1 truncate text-dim" title={node.file ?? node.name}>
              <HighlightText text={node.name} terms={highlightTerms} />
            </span>
            {onOpenFile && (
              <button
                type="button"
                className="ml-auto shrink-0 rounded-[6px] border border-line px-1.5 py-0.5 text-[9.5px] leading-[1.3] text-dim transition-colors hover:border-[color-mix(in_srgb,var(--accent)_55%,transparent)] hover:text-ink"
                title={conflictOpenActionTitle(node.file ?? node.name)}
                onClick={(event) => {
                  event.stopPropagation();
                  onOpenFile(node.file ?? node.name);
                }}
              >
                打开
              </button>
            )}
          </>
        )}
      </div>
      {isDir && open && node.children.length > 0 && (
        <ul>
          {node.children.map((child) => (
            <TreeItem
              key={child.path}
              node={child}
              depth={depth + 1}
              collapsed={collapsed}
              onToggle={onToggle}
              onOpenFile={onOpenFile}
              highlightTerms={highlightTerms}
            />
          ))}
        </ul>
      )}
    </li>
  );
}
