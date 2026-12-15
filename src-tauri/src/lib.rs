// Tauri 壳：创建窗口、注册原生能力，并在启动时自动拉起随包携带的后端。
// 后端使用随包 native 可执行文件（启动约 0.5s），不携带 jar 与 JRE。
use std::io::Write;
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tauri::{Manager, RunEvent};

mod clipboard;
mod script_file;
mod updater;

const BACKEND_ADDRESS: &str = "127.0.0.1:8091";

/// 关闭 WebView2 自带的右键菜单（返回/刷新/另存为/打印…）。
///
/// 本项目在 Mod 列表上提供自绘的业务右键菜单，原生菜单会遮挡并抢走鼠标右键。
/// 设置项挂在 ICoreWebView2Settings 上，必须在 WebView 创建后、页面加载前后执行一次；
/// 非 Windows 平台没有 WebView2，直接跳过。
#[cfg(windows)]
fn disable_default_context_menu(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(|webview| unsafe {
        let controller = webview.controller();
        match controller.CoreWebView2() {
            Ok(core) => match core.Settings() {
                Ok(settings) => {
                    if let Err(error) = settings.SetAreDefaultContextMenusEnabled(false) {
                        launcher_log(&format!("关闭 WebView2 原生右键菜单失败: {error}"));
                    }
                }
                Err(error) => launcher_log(&format!("读取 WebView2 设置失败: {error}")),
            },
            Err(error) => launcher_log(&format!("获取 CoreWebView2 失败: {error}")),
        }
    });
}

#[cfg(not(windows))]
fn disable_default_context_menu(_window: &tauri::WebviewWindow) {}

/// 读取界面背景文件（图片或 HTML）的原始字节。
///
/// <p>只允许图片与网页两类扩展名，并限制单文件体积，避免把任意文件读进内存。
/// 走自定义命令而不是 asset 协议：背景路径由用户随时选择，开放 asset 协议需要把整个磁盘目录加进作用域。
#[tauri::command]
fn read_ui_background(path: String) -> Result<tauri::ipc::Response, String> {
    const ALLOWED: [&str; 8] = ["png", "jpg", "jpeg", "webp", "gif", "bmp", "html", "htm"];
    const MAX_BYTES: u64 = 64 * 1024 * 1024;

    let file = PathBuf::from(&path);
    let ext = file
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !ALLOWED.contains(&ext.as_str()) {
        return Err(format!("不支持的背景文件类型：.{ext}"));
    }
    let size = std::fs::metadata(&file)
        .map_err(|error| format!("无法读取背景文件：{error}"))?
        .len();
    if size > MAX_BYTES {
        return Err("背景文件过大（上限 64 MB）".to_string());
    }
    let bytes = std::fs::read(&file).map_err(|error| format!("无法读取背景文件：{error}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// 在系统文件管理器中打开指定目录（资源管理器 / Finder / 文件管理器）。
///
/// <p>只接受已存在的目录，路径为空或不是文件夹时返回可读错误，由前端提示。
/// 走 opener 插件的 Rust API 而不是前端 `open_path` 命令：后者受 capability 路径白名单限制，
/// 而游戏目录与数据目录可以由用户选到任意盘符，白名单无法预先枚举。
#[tauri::command]
fn open_folder(path: String) -> Result<(), String> {
    if path.trim().is_empty() {
        return Err("目录为空".to_string());
    }
    let dir = PathBuf::from(&path);
    if !dir.is_dir() {
        return Err(format!("目录不存在或不是文件夹：{path}"));
    }
    tauri_plugin_opener::open_path(&dir, None::<&str>)
        .map_err(|error| format!("打开文件夹失败：{error}"))
}

/// 通过系统 cmd.exe 执行批处理启动脚本。
///
/// <p>用 `call` 而不是直接把 .bat 交给 cmd：`call` 对含空格、`&`、`%` 等字符的脚本路径
/// 仍能正确解析；工作目录由调用方固定为游戏根目录。
/// 保留批处理自己的控制台窗口，脚本里的 echo / pause / 报错信息仍然可见；
/// 不需要输出时可在脚本里使用 `@echo off`。
#[cfg(windows)]
fn spawn_batch(script: &Path, cwd: &Path) -> Result<Child, String> {
    let system_root = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    let system_cmd = system_root.join("System32").join("cmd.exe");
    let cmd = if system_cmd.is_file() {
        system_cmd
    } else {
        PathBuf::from("cmd.exe")
    };

    Command::new(cmd)
        .args(["/D", "/C", "call"])
        .arg(script)
        .current_dir(cwd)
        .spawn()
        .map_err(|error| format!("启动批处理失败：{error}"))
}

/// 启动当前游戏目录中选定的启动程序（默认 left4dead2.exe，也允许自定义 .exe / .bat）。
///
/// <p>只接受绝对路径、.exe / .bat 扩展名，并要求文件位于传入的游戏根目录内：
/// 自定义启动器由后端保存，但桌面端仍做一次目录归属校验，避免前端传入任意程序。
/// 工作目录固定在游戏根目录：L4D2 启动时会按相对路径读取 left4dead2 资源目录，
/// 若沿用工具自身的工作目录或 exe 所在子目录会找不到游戏文件。
#[tauri::command]
fn launch_game(path: String, game_dir: String) -> Result<String, String> {
    let target = PathBuf::from(path.trim());
    let game_root = PathBuf::from(game_dir.trim());
    if !target.is_absolute() || !game_root.is_absolute() {
        return Err("启动程序与游戏目录都必须是绝对路径".to_string());
    }
    let extension = target
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let batch = extension == "bat";
    if extension != "exe" && !batch {
        return Err(format!(
            "只允许启动 .exe 或 .bat 程序，当前为：{}",
            target.display()
        ));
    }
    if !target.is_file() {
        return Err(format!("未找到启动程序：{}", target.display()));
    }
    if !game_root.is_dir() {
        return Err(format!("游戏目录不存在：{}", game_root.display()));
    }
    let canonical_target = target
        .canonicalize()
        .map_err(|error| format!("无法解析启动程序路径：{error}"))?;
    let canonical_root = game_root
        .canonicalize()
        .map_err(|error| format!("无法解析游戏目录：{error}"))?;
    if !canonical_target.starts_with(&canonical_root) {
        return Err("启动程序必须位于当前游戏根目录内".to_string());
    }
    launcher_log(&format!(
        "launch {}: {} (cwd {})",
        if batch { "batch" } else { "exe" },
        target.display(),
        game_root.display()
    ));
    let child = if batch {
        #[cfg(windows)]
        {
            // 必须传原始路径而不是 canonicalize 的结果：Rust 在 Windows 上返回 \\?\ 扩展前缀，
            // cmd.exe 不认这种路径（会报“系统找不到指定的路径”后直接退出），.exe 则不受影响。
            spawn_batch(&target, &game_root)?
        }
        #[cfg(not(windows))]
        {
            return Err("批处理启动仅支持 Windows".to_string());
        }
    } else {
        Command::new(&target)
            .current_dir(&game_root)
            .spawn()
            .map_err(|error| format!("启动游戏失败：{error}"))?
    };
    Ok(format!(
        "{}已启动（PID {}）",
        if batch { "批处理" } else { "游戏" },
        child.id()
    ))
}

/// 保存由本进程启动的后端子进程，应用退出时负责结束它。
struct BackendProcess(Mutex<Option<Child>>);

/// 单实例锁：进程存活期间持有锁文件句柄，句柄随进程退出由系统自动释放。
///
/// <p>Windows 下以独占方式（不共享读写删除）打开锁文件，第二个实例 open 会失败，据此判定“已有实例在运行”。
/// 句柄必须一直持有到进程结束，因此存进全局静态变量；故意不读取，只为延长句柄生命周期。
static INSTANCE_LOCK: Mutex<Option<std::fs::File>> = Mutex::new(None);

/// 尝试获取单实例锁；返回 true 表示本进程是第一个实例。
fn acquire_instance_lock() -> bool {
    let dir = runtime_dir();
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("l4d2-mod-tool.lock");

    let mut options = std::fs::OpenOptions::new();
    options.create(true).write(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // share_mode(0)：不与其他进程共享读写与删除，第二个实例 open 会直接失败
        options.share_mode(0);
    }

    match options.open(&path) {
        Ok(mut file) => {
            let _ = file.set_len(0);
            let _ = file.write_all(std::process::id().to_string().as_bytes());
            *INSTANCE_LOCK.lock().unwrap() = Some(file);
            launcher_log(&format!("instance lock acquired pid={}", std::process::id()));
            true
        }
        Err(error) => {
            launcher_log(&format!("instance lock busy: {error}"));
            false
        }
    }
}

/// 第二个实例启动时的处理：把已运行实例的主窗口切到前台。
///
/// <p>不能读锁文件拿 PID：锁文件被第一个实例以独占方式打开，本进程读不了。
/// 改为按窗口标题查找顶层窗口（标题与 `tauri.conf.json` 的 window.title 一致），
/// 还原并置顶，效果等同于用户点击任务栏。
#[cfg(windows)]
fn focus_existing_window_from_lock() {
    use windows::core::PCWSTR;
    use windows::Win32::UI::WindowsAndMessaging::{
        FindWindowW, SetForegroundWindow, ShowWindow, SW_RESTORE,
    };

    let title: Vec<u16> = "L4D2 Mod 工具箱\0".encode_utf16().collect();
    unsafe {
        let Ok(hwnd) = FindWindowW(PCWSTR::null(), PCWSTR(title.as_ptr())) else {
            launcher_log("second instance: existing window not found");
            return;
        };
        let _ = ShowWindow(hwnd, SW_RESTORE);
        let _ = SetForegroundWindow(hwnd);
    }
    launcher_log("second instance: focused existing window");
}

#[cfg(not(windows))]
fn focus_existing_window_from_lock() {}

/// 打包版没有控制台，启动诊断统一写到 LOCALAPPDATA 下的 launcher.log。
fn launcher_log(message: &str) {
    let dir = runtime_dir();
    let _ = std::fs::create_dir_all(&dir);
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_secs())
        .unwrap_or(0);
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("launcher.log"))
    {
        let _ = writeln!(file, "[{stamp}] {message}");
    }
}

/// 运行数据目录：%LOCALAPPDATA%\l4d2-mod-tool
fn runtime_dir() -> PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("l4d2-mod-tool")
}

/// 后端端口是否已经可以连接（用户自己在 IDEA 启动时会命中这里）。
fn backend_port_open() -> bool {
    let Ok(address) = BACKEND_ADDRESS.parse() else {
        return false;
    };
    TcpStream::connect_timeout(&address, Duration::from_millis(250)).is_ok()
}

/// 在资源目录 / 可执行文件目录下查找随包文件，兼容开发与安装后的目录结构。
fn find_resource(app: &tauri::AppHandle, segments: &[&str]) -> Option<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(dir) = app.path().resource_dir() {
        roots.push(dir);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            roots.push(parent.to_path_buf());
        }
    }

    for root in roots {
        let mut with_prefix = root.clone();
        with_prefix.push("resources");
        for segment in segments {
            with_prefix.push(segment);
        }
        if with_prefix.is_file() {
            return Some(with_prefix);
        }

        let mut plain = root;
        for segment in segments {
            plain.push(segment);
        }
        if plain.is_file() {
            return Some(plain);
        }
    }
    None
}

/// Tauri 返回的资源路径带 Windows 扩展长度前缀（\\?\），Java 无法识别，需要去掉。
fn normalize_path(path: PathBuf) -> PathBuf {
    let text = path.as_os_str().to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        if let Some(unc) = rest.strip_prefix(r"UNC\") {
            return PathBuf::from(format!(r"\\{unc}"));
        }
        return PathBuf::from(rest);
    }
    path
}

/// 程序目录：后端据此检测便携模式（同级存在 data 文件夹时数据跟随程序）。
fn app_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|parent| parent.to_path_buf()))
        .unwrap_or_else(|| std::env::temp_dir())
}

/// 启动后端：只使用随包 native 可执行文件（启动约 0.5s，无需 JVM）。
fn spawn_backend(app: &tauri::AppHandle) -> Result<Child, String> {
    let work_dir = runtime_dir();
    let _ = std::fs::create_dir_all(&work_dir);

    let native = find_resource(app, &["backend", "native", "l4d2_mod_tool-app.exe"])
        .ok_or_else(|| "安装包中缺少后端程序 l4d2_mod_tool-app.exe".to_string())?;
    let exe = normalize_path(native);
    launcher_log(&format!("mode=native exe={}", exe.display()));
    launcher_log(&format!("work_dir={}", work_dir.display()));

    let mut command = Command::new(&exe);
    // 固定堆上限，避免 native 默认按物理内存 80% 预留
    command.arg("-Xmx512m").current_dir(&work_dir);
    command.env("L4D2_APP_DIR", app_dir());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }

    command
        .spawn()
        .map_err(|error| format!("无法启动 native 后端（{}）：{}", exe.display(), error))
}

/// 在后台等待端口就绪；超时或进程提前退出时写日志并提示用户。
fn watch_backend(app: tauri::AppHandle) {
    let deadline = Instant::now() + Duration::from_secs(20);
    while Instant::now() < deadline {
        if backend_port_open() {
            launcher_log("backend ready on 8091");
            return;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    // 截止时间与后端就绪可能只差几十毫秒，再确认一次
    if backend_port_open() {
        launcher_log("backend ready on 8091");
        return;
    }

    launcher_log("backend did not open 8091 within 20s");
    let exited = {
        let state = app.state::<BackendProcess>();
        let mut guard = state.0.lock().unwrap();
        match guard.as_mut() {
            Some(child) => match child.try_wait() {
                Ok(Some(status)) => Some(status.to_string()),
                Ok(None) => None,
                Err(error) => Some(error.to_string()),
            },
            None => None,
        }
    };
    if let Some(status) = exited {
        launcher_log(&format!("backend exited early: {status}"));
    }

    use tauri_plugin_dialog::DialogExt;
    app.dialog()
        .message(format!(
            "本地后端未能启动。\n请查看日志：{}\\launcher.log",
            runtime_dir().display()
        ))
        .title("L4D2 Mod 工具箱")
        .show(|_| {});
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 单实例：已经有一个进程在运行时，本次启动只负责把它的窗口拉到前台，然后立即退出，
    // 不再创建第二个窗口、也不会再拉起一份后端。
    let first_instance = acquire_instance_lock();
    if !first_instance {
        focus_existing_window_from_lock();
        return;
    }

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            read_ui_background,
            open_folder,
            launch_game,
            script_file::read_script_file,
            script_file::write_script_file,
            clipboard::read_clipboard_text,
            clipboard::write_clipboard_text,
            updater::run_installer
        ])
        .manage(BackendProcess(Mutex::new(None)))
        .setup(|app| {
            let handle = app.handle().clone();
            // 自绘右键菜单需要彻底屏蔽 WebView2 的原生菜单（返回/刷新/另存为/检查…）。
            // with_webview 要求 WebView 已创建，这里挂到页面加载完成后执行，避免时序过早拿不到 CoreWebView2；
            // 若页面已完成加载（回调不触发），延迟再设一次兜底。
            if let Some(window) = app.get_webview_window("main") {
                disable_default_context_menu(&window);
                // 页面加载完成后再设一次：极少数环境首次调用时 CoreWebView2 尚未就绪
                let late = window.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(1200));
                    disable_default_context_menu(&late);
                });
            }
            // 启动流程放到后台线程，窗口立即显示，由前端轮询等待后端。
            std::thread::spawn(move || {
                if backend_port_open() {
                    launcher_log("port 8091 already open, reuse existing backend");
                    return;
                }
                match spawn_backend(&handle) {
                    Ok(child) => {
                        launcher_log(&format!("spawned backend pid={}", child.id()));
                        *handle.state::<BackendProcess>().0.lock().unwrap() = Some(child);
                        watch_backend(handle);
                    }
                    Err(error) => {
                        launcher_log(&format!("spawn failed: {error}"));
                        use tauri_plugin_dialog::DialogExt;
                        handle
                            .dialog()
                            .message(format!(
                                "{error}\n请查看日志：{}\\launcher.log",
                                runtime_dir().display()
                            ))
                            .title("L4D2 Mod 工具箱")
                            .show(|_| {});
                    }
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(mut child) = app_handle.state::<BackendProcess>().0.lock().unwrap().take() {
                launcher_log("app exit, killing backend");
                let _ = child.kill();
            }
        }
    });
}
