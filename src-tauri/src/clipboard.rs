// 原生剪贴板读写：WebView2 对 navigator.clipboard.readText() 会直接拒绝（Read permission denied），
// 页面侧无法通过设置放行，因此改用 Win32 剪贴板 API 由 Rust 侧代劳。
// 非 Windows 平台退化为不支持，前端会提示用户手动粘贴。

use tauri::command;

/// 读取剪贴板文本（UTF-16 → String）。
///
/// # 返回
/// 剪贴板中的纯文本；剪贴板为空或没有文本格式时返回空串。
///
/// # 异常
/// 剪贴板被其它进程占用时返回错误信息。
#[cfg(windows)]
#[command]
pub fn read_clipboard_text() -> Result<String, String> {
    use windows::Win32::Foundation::HGLOBAL;
    use windows::Win32::System::DataExchange::{
        CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
    };
    use windows::Win32::System::Ole::CF_UNICODETEXT;

    unsafe {
        if IsClipboardFormatAvailable(CF_UNICODETEXT.0 as u32).is_err() {
            return Ok(String::new());
        }
        // 其它进程可能正持有剪贴板，短暂重试几次
        let mut opened = false;
        for _ in 0..10 {
            if OpenClipboard(None).is_ok() {
                opened = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        if !opened {
            return Err("剪贴板被其它程序占用，请稍后重试".to_string());
        }

        let result = (|| -> Result<String, String> {
            let handle = GetClipboardData(CF_UNICODETEXT.0 as u32)
                .map_err(|error| format!("读取剪贴板失败：{error}"))?;
            let hglobal = HGLOBAL(handle.0);
            let ptr = windows::Win32::System::Memory::GlobalLock(hglobal) as *const u16;
            if ptr.is_null() {
                return Err("锁定剪贴板内存失败".to_string());
            }
            // 逐 UTF-16 码元读到 0 结尾
            let mut len = 0usize;
            while *ptr.add(len) != 0 {
                len += 1;
            }
            let slice = std::slice::from_raw_parts(ptr, len);
            let text = String::from_utf16_lossy(slice);
            let _ = windows::Win32::System::Memory::GlobalUnlock(hglobal);
            Ok(text)
        })();

        let _ = CloseClipboard();
        result
    }
}

/// 写入剪贴板文本。
///
/// # 参数
/// - `text`：要写入的纯文本，内部转成 UTF-16 并以 0 结尾。
///
/// # 异常
/// 分配内存或写入剪贴板失败时返回错误信息。
#[cfg(windows)]
#[command]
pub fn write_clipboard_text(text: String) -> Result<(), String> {
    use windows::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData};
    use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
    use windows::Win32::System::Ole::CF_UNICODETEXT;

    // 追加 0 结尾的 UTF-16 缓冲区
    let mut units: Vec<u16> = text.encode_utf16().collect();
    units.push(0);
    let bytes = units.len() * std::mem::size_of::<u16>();

    unsafe {
        let mut opened = false;
        for _ in 0..10 {
            if OpenClipboard(None).is_ok() {
                opened = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        if !opened {
            return Err("剪贴板被其它程序占用，请稍后重试".to_string());
        }

        let result = (|| -> Result<(), String> {
            EmptyClipboard().map_err(|error| format!("清空剪贴板失败：{error}"))?;
            let hglobal = GlobalAlloc(GMEM_MOVEABLE, bytes)
                .map_err(|error| format!("分配剪贴板内存失败：{error}"))?;
            let ptr = GlobalLock(hglobal) as *mut u16;
            if ptr.is_null() {
                return Err("锁定剪贴板内存失败".to_string());
            }
            std::ptr::copy_nonoverlapping(units.as_ptr(), ptr, units.len());
            let _ = GlobalUnlock(hglobal);
            // 成功后所有权交给系统，不能再释放
            SetClipboardData(CF_UNICODETEXT.0 as u32, Some(windows::Win32::Foundation::HANDLE(hglobal.0)))
                .map_err(|error| format!("写入剪贴板失败：{error}"))?;
            Ok(())
        })();

        let _ = CloseClipboard();
        result
    }
}

/// 非 Windows 平台没有 Win32 剪贴板，返回明确错误让前端提示手动粘贴。
#[cfg(not(windows))]
#[command]
pub fn read_clipboard_text() -> Result<String, String> {
    Err("当前系统不支持原生剪贴板读取，请手动粘贴".to_string())
}

/// 非 Windows 平台没有 Win32 剪贴板。
#[cfg(not(windows))]
#[command]
pub fn write_clipboard_text(_text: String) -> Result<(), String> {
    Err("当前系统不支持原生剪贴板写入".to_string())
}

