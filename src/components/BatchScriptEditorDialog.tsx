import { CodeEditorDialog } from "./CodeEditorDialog";
import type { ScriptFileContent } from "../lib/scriptFile";
import { readScriptFile, writeScriptFile } from "../lib/scriptFile";

interface Props {
  path: string;
  gameDir: string;
  onClose: () => void;
  onNotify?: (message: string) => void;
}

/**
 * 启动页的批处理脚本编辑入口。
 *
 * <p>文件读写走 Tauri 自定义命令：只允许当前游戏根目录内的 .bat / .cmd，
 * 读取时识别 UTF-8 / UTF-16 / GB18030，保存时按原编码与换行写回。
 */
export function BatchScriptEditorDialog({ path, gameDir, onClose, onNotify }: Props) {
  async function load(currentPath: string): Promise<ScriptFileContent> {
    return readScriptFile(currentPath, gameDir);
  }

  async function save(
    currentPath: string,
    content: string,
    file: ScriptFileContent,
  ): Promise<void> {
    await writeScriptFile(currentPath, gameDir, content, file.encoding, file.newline);
  }

  const scriptExtension = path.toLowerCase().endsWith(".cmd") ? ".cmd" : ".bat";

  return (
    <CodeEditorDialog
      title="编辑批处理脚本"
      subtitle={`保存即写回 ${scriptExtension} 原文件 · 启动页用最新脚本 · 由系统 cmd 在游戏根目录执行`}
      path={path}
      language="bat"
      load={load}
      save={save}
      onClose={onClose}
      onNotify={onNotify}
    />
  );
}
