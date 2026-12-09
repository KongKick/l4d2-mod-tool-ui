// 应用内更新：运行下载好的安装包，并在安装完成后重新打开应用。
//
// 安装包由 Java 后端下载到数据目录的 updates 子目录，这里只负责「退出当前进程 → 启动安装程序 → 重新启动应用」。
// NSIS 安装器会检测同名进程是否仍在运行，若应用没退出会卡在「请关闭 L4D2 Mod 工具箱」的提示上，
// 因此这里用一段独立脚本等本进程退出后再拉起安装程序，安装完成后再把应用重新打开。
use std::path::PathBuf;
use std::process::Command;

use tauri::AppHandle;

/// 启动安装包、等待安装完成，然后重新打开应用。
///
/// 参数 `path` 是后端返回的安装包绝对路径，只允许 .exe / .msi，避免把任意文件当安装程序执行。
/// 安装过程由独立 PowerShell 脚本负责：先等本进程退出，再运行安装程序（-Wait），最后重新启动应用。
#[tauri::command]
pub fn run_installer(app: AppHandle, path: String) -> Result<(), String> {
    let installer = PathBuf::from(&path);
    if !installer.is_file() {
        return Err(format!("安装包不存在：{path}"));
    }
    let ext = installer
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext != "exe" && ext != "msi" {
        return Err(format!("不支持的安装包类型：.{ext}"));
    }

    #[cfg(windows)]
    {
        let pid = std::process::id();
        let installer_path = escape_powershell(&installer.to_string_lossy());
        // 当前程序路径：安装完成后用它把应用重新打开
        let app_path = std::env::current_exe()
            .map(|exe| escape_powershell(&exe.to_string_lossy()))
            .unwrap_or_default();

        // NSIS 安装包用 /P 进入被动模式（只显示进度条）；MSI 走 msiexec 静默进度界面
        let install_step = if ext == "exe" {
            format!("Start-Process -FilePath '{installer_path}' -ArgumentList '/P' -Wait")
        } else {
            format!("Start-Process -FilePath 'msiexec.exe' -ArgumentList '/i','\"{installer_path}\"','/qb' -Wait")
        };
        let restart_step = if app_path.is_empty() {
            String::new()
        } else {
            format!("; Start-Process -FilePath '{app_path}'")
        };

        // Wait-Process 让脚本等到本进程真正退出后再安装，避免文件被占用导致安装失败
        let script = format!(
            "Wait-Process -Id {pid} -ErrorAction SilentlyContinue; {install_step}{restart_step}"
        );
        Command::new("powershell")
            .args(["-NoProfile", "-WindowStyle", "Hidden", "-Command", &script])
            .spawn()
            .map_err(|error| format!("无法启动更新脚本：{error}"))?;
    }

    #[cfg(not(windows))]
    {
        return Err("当前平台暂不支持应用内安装更新".to_string());
    }

    // 立刻退出：脚本会等本进程结束后再启动安装程序
    app.exit(0);
    Ok(())
}

/// 转义 PowerShell 单引号字符串里的路径（单引号写成两个）。
#[cfg(windows)]
fn escape_powershell(value: &str) -> String {
    value.replace('\'', "''")
}
