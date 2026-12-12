// 启动脚本文件读写（Tauri 桌面端）。
//
// 只服务于游戏根目录内的 .bat / .cmd：前端传入绝对路径与当前游戏根目录，
// 这里再次做目录归属校验，读取时保留编码与换行，保存时按原格式写回。
// 这样把“能启动什么”和“能改什么”都限制在游戏目录内，避免前端传入任意文件。

use std::path::{Path, PathBuf};

use serde::Serialize;

const MAX_SCRIPT_BYTES: u64 = 2 * 1024 * 1024;
const BATCH_EXTENSIONS: [&str; 2] = ["bat", "cmd"];
const UTF8_BOM: [u8; 3] = [0xEF, 0xBB, 0xBF];
const UTF16LE_BOM: [u8; 2] = [0xFF, 0xFE];
const UTF16BE_BOM: [u8; 2] = [0xFE, 0xFF];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptFileContent {
    content: String,
    encoding: String,
    newline: String,
    size: u64,
}

/// 校验脚本路径：绝对路径、.bat/.cmd、真实存在、规范化后位于游戏根目录内。
fn canonical_script_target(path: &str, game_dir: &str) -> Result<PathBuf, String> {
    if path.trim().is_empty() {
        return Err("脚本路径为空".to_string());
    }
    if game_dir.trim().is_empty() {
        return Err("游戏根目录为空".to_string());
    }

    let target = PathBuf::from(path.trim());
    let game_root = PathBuf::from(game_dir.trim());
    if !target.is_absolute() || !game_root.is_absolute() {
        return Err("脚本与游戏目录都必须是绝对路径".to_string());
    }

    let extension = target
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !BATCH_EXTENSIONS.contains(&extension.as_str()) {
        return Err(format!(
            "只允许编辑 .bat 或 .cmd 脚本，当前为：{}",
            target.display()
        ));
    }
    if !target.is_file() {
        return Err(format!("脚本不存在：{}", target.display()));
    }
    if !game_root.is_dir() {
        return Err(format!("游戏目录不存在：{}", game_root.display()));
    }

    let canonical_target = target
        .canonicalize()
        .map_err(|error| format!("无法解析脚本路径：{error}"))?;
    let canonical_root = game_root
        .canonicalize()
        .map_err(|error| format!("无法解析游戏目录：{error}"))?;
    if !canonical_target.starts_with(&canonical_root) {
        return Err("脚本必须位于当前游戏根目录内".to_string());
    }
    Ok(canonical_target)
}

/// 解码脚本内容，并给出保存时要使用的编码标识。
fn decode_script(bytes: &[u8]) -> Result<(String, String), String> {
    if bytes.starts_with(&UTF8_BOM) {
        let text = std::str::from_utf8(&bytes[UTF8_BOM.len()..])
            .map_err(|_| "UTF-8 BOM 脚本内容不是合法 UTF-8".to_string())?;
        return Ok((text.to_string(), "utf-8-bom".to_string()));
    }

    if bytes.starts_with(&UTF16LE_BOM) {
        let (text, _, had_errors) = encoding_rs::UTF_16LE.decode(&bytes[UTF16LE_BOM.len()..]);
        if had_errors {
            return Err("UTF-16 LE 脚本包含无法解码的字符".to_string());
        }
        return Ok((text.into_owned(), "utf-16le".to_string()));
    }

    if bytes.starts_with(&UTF16BE_BOM) {
        let (text, _, had_errors) = encoding_rs::UTF_16BE.decode(&bytes[UTF16BE_BOM.len()..]);
        if had_errors {
            return Err("UTF-16 BE 脚本包含无法解码的字符".to_string());
        }
        return Ok((text.into_owned(), "utf-16be".to_string()));
    }

    match std::str::from_utf8(bytes) {
        Ok(text) => Ok((text.to_string(), "utf-8".to_string())),
        Err(_) => {
            // 中文 Windows 下 cmd 默认代码页是 936，历史 BAT 常见 GBK/GB18030；
            // GB18030 是 GBK 的超集，用它兼容旧脚本。
            let (text, _, had_errors) = encoding_rs::GB18030.decode(bytes);
            if had_errors {
                return Err("无法识别脚本编码，请先将文件保存为 UTF-8 或 GB18030".to_string());
            }
            Ok((text.into_owned(), "gb18030".to_string()))
        }
    }
}

/// 按指定编码和换行方式编码文本。
fn encode_script(text: &str, encoding: &str, newline: &str) -> Result<Vec<u8>, String> {
    let normalized = text.replace("\r\n", "\n");
    let text = if newline == "crlf" {
        normalized.replace('\n', "\r\n")
    } else {
        normalized
    };

    match encoding {
        "utf-8" => Ok(text.into_bytes()),
        "utf-8-bom" => {
            let mut bytes = Vec::with_capacity(UTF8_BOM.len() + text.len());
            bytes.extend_from_slice(&UTF8_BOM);
            bytes.extend_from_slice(text.as_bytes());
            Ok(bytes)
        }
        "utf-16le" => {
            let mut bytes = Vec::with_capacity(UTF16LE_BOM.len() + text.len() * 2);
            bytes.extend_from_slice(&UTF16LE_BOM);
            for unit in text.encode_utf16() {
                bytes.extend_from_slice(&unit.to_le_bytes());
            }
            Ok(bytes)
        }
        "utf-16be" => {
            let mut bytes = Vec::with_capacity(UTF16BE_BOM.len() + text.len() * 2);
            bytes.extend_from_slice(&UTF16BE_BOM);
            for unit in text.encode_utf16() {
                bytes.extend_from_slice(&unit.to_be_bytes());
            }
            Ok(bytes)
        }
        "gb18030" => {
            let (bytes, _, had_errors) = encoding_rs::GB18030.encode(&text);
            if had_errors {
                return Err("当前内容包含 GB18030 无法表示的字符，请改用 UTF-8".to_string());
            }
            Ok(bytes.into_owned())
        }
        other => Err(format!("不支持的脚本编码：{other}")),
    }
}

fn read_script_at(path: &Path) -> Result<ScriptFileContent, String> {
    let size = std::fs::metadata(path)
        .map_err(|error| format!("无法读取脚本信息：{error}"))?
        .len();
    if size > MAX_SCRIPT_BYTES {
        return Err("脚本过大（上限 2 MB）".to_string());
    }

    let bytes = std::fs::read(path).map_err(|error| format!("无法读取脚本：{error}"))?;
    if bytes.len() as u64 > MAX_SCRIPT_BYTES {
        return Err("脚本过大（上限 2 MB）".to_string());
    }
    let (content, encoding) = decode_script(&bytes)?;
    let newline = if content.contains("\r\n") {
        "crlf"
    } else {
        "lf"
    };
    Ok(ScriptFileContent {
        content,
        encoding,
        newline: newline.to_string(),
        size,
    })
}

fn write_script_at(
    path: &Path,
    content: &str,
    encoding: &str,
    newline: &str,
) -> Result<(), String> {
    if content.len() as u64 > MAX_SCRIPT_BYTES {
        return Err("脚本过大（上限 2 MB）".to_string());
    }
    let bytes = encode_script(content, encoding, newline)?;
    if bytes.len() as u64 > MAX_SCRIPT_BYTES {
        return Err("保存后的脚本过大（上限 2 MB）".to_string());
    }
    std::fs::write(path, bytes).map_err(|error| format!("无法写入脚本：{error}"))
}

/// 读取游戏目录内的批处理脚本，返回内容、编码、换行方式与原始大小。
#[tauri::command]
pub fn read_script_file(path: String, game_dir: String) -> Result<ScriptFileContent, String> {
    let target = canonical_script_target(&path, &game_dir)?;
    read_script_at(&target)
}

/// 将编辑后的内容写回游戏目录内的批处理脚本。
#[tauri::command]
pub fn write_script_file(
    path: String,
    game_dir: String,
    content: String,
    encoding: String,
    newline: String,
) -> Result<(), String> {
    let target = canonical_script_target(&path, &game_dir)?;
    write_script_at(&target, &content, &encoding, &newline)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(label: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "l4d2-script-test-{label}-{}-{stamp}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn reads_utf8_crlf_and_writes_with_same_format() {
        let root = temp_dir("utf8");
        let script = root.join("run.bat");
        std::fs::write(&script, b"@echo off\r\necho hello\r\n").expect("seed script");

        let file = read_script_file(
            script.to_string_lossy().into_owned(),
            root.to_string_lossy().into_owned(),
        )
        .expect("read script");
        assert_eq!(file.encoding, "utf-8");
        assert_eq!(file.newline, "crlf");
        assert_eq!(file.content, "@echo off\r\necho hello\r\n");

        write_script_file(
            script.to_string_lossy().into_owned(),
            root.to_string_lossy().into_owned(),
            "@echo off\necho updated\n".to_string(),
            file.encoding,
            file.newline,
        )
        .expect("write script");

        let bytes = std::fs::read(&script).expect("read back");
        assert_eq!(bytes, b"@echo off\r\necho updated\r\n");
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn preserves_gb18030_chinese_content() {
        let root = temp_dir("gb18030");
        let script = root.join("run.bat");
        let original = "@echo off\r\necho 中文脚本\r\n";
        let (bytes, _, had_errors) = encoding_rs::GB18030.encode(original);
        assert!(!had_errors);
        std::fs::write(&script, bytes).expect("seed gb18030 script");

        let file = read_script_file(
            script.to_string_lossy().into_owned(),
            root.to_string_lossy().into_owned(),
        )
        .expect("read gb18030");
        assert_eq!(file.encoding, "gb18030");
        assert_eq!(file.content, original);

        write_script_file(
            script.to_string_lossy().into_owned(),
            root.to_string_lossy().into_owned(),
            "@echo off\r\necho 修改后\r\n".to_string(),
            file.encoding,
            file.newline,
        )
        .expect("write gb18030");

        let written = std::fs::read(&script).expect("read back gb18030");
        let (decoded, _, had_errors) = encoding_rs::GB18030.decode(&written);
        assert!(!had_errors);
        assert_eq!(decoded, "@echo off\r\necho 修改后\r\n");
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn preserves_utf8_bom_and_utf16le() {
        let root = temp_dir("bom");
        let bom_script = root.join("bom.bat");
        let mut bom_bytes = UTF8_BOM.to_vec();
        bom_bytes.extend_from_slice(b"echo bom\r\n");
        std::fs::write(&bom_script, bom_bytes).expect("seed utf8 bom");

        let file = read_script_file(
            bom_script.to_string_lossy().into_owned(),
            root.to_string_lossy().into_owned(),
        )
        .expect("read utf8 bom");
        assert_eq!(file.encoding, "utf-8-bom");
        assert_eq!(file.content, "echo bom\r\n");

        write_script_file(
            bom_script.to_string_lossy().into_owned(),
            root.to_string_lossy().into_owned(),
            "echo bom updated\n".to_string(),
            file.encoding,
            file.newline,
        )
        .expect("write utf8 bom");
        let written = std::fs::read(&bom_script).expect("read back utf8 bom");
        assert!(written.starts_with(&UTF8_BOM));
        assert_eq!(&written[UTF8_BOM.len()..], b"echo bom updated\r\n");

        let utf16_script = root.join("utf16.bat");
        let mut utf16_bytes = UTF16LE_BOM.to_vec();
        for unit in "echo 中文\r\n".encode_utf16() {
            utf16_bytes.extend_from_slice(&unit.to_le_bytes());
        }
        std::fs::write(&utf16_script, utf16_bytes).expect("seed utf16");
        let file = read_script_file(
            utf16_script.to_string_lossy().into_owned(),
            root.to_string_lossy().into_owned(),
        )
        .expect("read utf16");
        assert_eq!(file.encoding, "utf-16le");
        assert_eq!(file.content, "echo 中文\r\n");

        write_script_file(
            utf16_script.to_string_lossy().into_owned(),
            root.to_string_lossy().into_owned(),
            "echo 修改\n".to_string(),
            file.encoding,
            file.newline,
        )
        .expect("write utf16");
        let written = std::fs::read(&utf16_script).expect("read back utf16");
        assert!(written.starts_with(&UTF16LE_BOM));
        let (decoded, _, had_errors) = encoding_rs::UTF_16LE.decode(&written[UTF16LE_BOM.len()..]);
        assert!(!had_errors);
        assert_eq!(decoded, "echo 修改\r\n");
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn rejects_files_outside_game_root_and_non_batch() {
        let root = temp_dir("validate");
        let outside = temp_dir("outside");
        let outside_script = outside.join("run.bat");
        std::fs::write(&outside_script, "@echo off").expect("seed outside script");

        let error = read_script_file(
            outside_script.to_string_lossy().into_owned(),
            root.to_string_lossy().into_owned(),
        )
        .expect_err("outside script must be rejected");
        assert!(error.contains("游戏根目录内"));

        let text = root.join("notes.txt");
        std::fs::write(&text, "hello").expect("seed text file");
        let error = read_script_file(
            text.to_string_lossy().into_owned(),
            root.to_string_lossy().into_owned(),
        )
        .expect_err("non-batch must be rejected");
        assert!(error.contains(".bat 或 .cmd"));

        std::fs::remove_dir_all(root).ok();
        std::fs::remove_dir_all(outside).ok();
    }
}
