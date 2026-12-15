# L4D2 Mod 工具箱 — 桌面客户端

> 求生之路 2（Left 4 Dead 2）Mod 管理工具箱。用 Tauri 2 打包成桌面应用，界面为 React + TypeScript，业务逻辑全部由本地 Java 后端提供。

- 后端仓库：[l4d2_mod_tool](https://github.com/KongKick/l4d2_mod_tool)
- 开源协议：GPL-3.0

## 界面

| Mod 库 | 创意工坊 |
| --- | --- |
| ![](docs/images/mod-library-light.png) | ![](docs/images/workshop.png) |

| 快照 | 工具箱 |
| --- | --- |
| ![](docs/images/snapshot.png) | ![](docs/images/toolbox.png) |

## 主题

内置 10 套主题（暖砂、樱雾、青瓷、海雾蓝、丁香紫、云灰、深夜鎏金、深海、幽林、暗梅），全部为真实毛玻璃材质。支持导入自定义主题包（JSON），也可开启「跟随系统」后分别为浅色与深色模式指定默认主题。

![主题](docs/images/themes.png)

## 功能

- **启动游戏**：从游戏根目录启动 L4D2，默认自动定位 `left4dead2.exe`，也可选择目录内其他 `.exe` / `.bat` / `.cmd`；支持在内置代码编辑器里直接修改并保存启动脚本，保存时保留原编码（UTF-8 / UTF-8 BOM / UTF-16 / GB18030）与换行方式
- **Mod 库**：扫描 `addons` 及 `workshop`、`disabled` 子目录，显示大小、文件数、来源与启停状态；支持拖拽导入 `.vpk` / `.zip`、批量启停、两层标签、鼠标框选、隐藏与「⋯」行内菜单（详情 / 设置标签 / 加载顺序 / 解包）；带 `.meta` 的工坊 Mod 会标出「可更新」
- **快照**：保存与还原某套 Mod 组合，还原前预览动作清单，有阻断项时禁止执行；支持按名称搜索、框选多选与批量改名 / 批量删除
- **服务器**：收藏服务器并一键 `steam://connect` 直连，附带在线人数、地图与延迟；支持多选后批量编辑（IP / 端口 / 查找替换）、复制或导出选中配置
- **工坊**：浏览、搜索、解析创意工坊内容并下载到本地；支持「老唐镜像 / ZHR 镜像」两种数据源，预览图经本地后端统一转发，可按优选 IP 加速；详情页支持封面共享元素过渡与标题 / 描述自动翻译（微软 / Yandex / 自定义 AI）；「稍后再看」保存物品快照，工坊不可用时也能查看与下载
- **下载管理**：统一查看下载任务进度、速度，可取消；支持查看单条任务详情（元数据、预览图、VPK 信息）与批量取消 / 重试 / 删除；预览图与图集可在内置图片浏览器中缩放浏览
- **冲突**：检测多个 Mod 之间的重复资源文件，可按严重级别筛选并以列表或树形展开；支持直接预览同一文件在不同 VPK 中的文本内容并对比
- **回收站**：还原或彻底删除，支持类型筛选、搜索、多选与右键菜单批量恢复 / 删除
- **工具箱**：VPK 解包 / 打包、喷漆制作、崩溃转储查看、模型面数统计、问题 Mod 二分查找
- **设置**：管理游戏根目录（含最近目录历史与切换）、启动程序、addons 与数据目录、回收站保留天数、工坊数据源、工坊 DNS（系统 / 腾讯 / 阿里 / 自定义）、工坊信息存储与更新检测、工坊翻译，以及 Steam CDN 优选 IP、HTTP 代理两类网络加速与动画效果（始终开启 / 跟随系统 / 关闭）

## 架构

```
l4d2-mod-tool-ui
├── src                 React + TypeScript 界面
│   ├── components      面板与通用组件
│   ├── lib             工具函数与 hooks
│   └── theme           主题定义与 Provider
└── src-tauri           Tauri 2 外壳（Rust）
    ├── src/lib.rs      窗口创建、后端进程拉起、自定义命令
    ├── capabilities    权限配置
    └── icons           应用图标
```

Rust 侧只承担三件事：创建无边框窗口、注册原生能力（目录选择、剪贴板、背景图读取）、启动并守护随包携带的 Java 后端。所有业务逻辑通过 `http://127.0.0.1:8091` 调用。

前端统一走 `src/api.ts` 封装，响应格式 `{ code, info, data }`，`code === "0000"` 视为成功。

## 环境要求

- Node.js 20+
- pnpm
- Rust 稳定版（MSVC 工具链，Windows 需要 Visual Studio C++ 生成工具）
- 后端服务（见后端仓库）

## 开发

```bash
pnpm install
pnpm tauri dev
```

`pnpm tauri dev` 会同时启动 Vite 与 Tauri 窗口。窗口需要后端在 8091 端口就绪；开发期请先单独启动后端：

```bash
cd ../l4d2_mod_tool/l4d2_mod_tool-app
mvn spring-boot:run
```

> 调试必须在 Tauri 原生窗口内进行。直接用浏览器打开 `localhost:1420` 时，页面没有 Tauri 运行时，所有 `invoke` 调用都会失败。

## 构建

```bash
pnpm build          # 仅构建前端资源
pnpm tauri build    # 打包成安装程序
```

打包需要先把后端构建好的可执行文件放到 `src-tauri/resources/backend/native/`（该目录已加入 .gitignore，不入库）。安装包目标为 NSIS。

## 界面约定

- 所有可见组件必须使用真实毛玻璃效果，禁止用近不透明纯色冒充玻璃材质；浮层通过 portal 挂载到 `body`，保证 `backdrop-filter` 能模糊到背后的内容
- 窗口关闭原生标题栏，使用自绘玻璃标题栏，保留拖动、双击最大化与边缘缩放
- 页面固定视口高度，只有表格主体可滚动，表头粘性固定
- 纵向滚动列表的子项必须显式设置 `flex-shrink: 0`
- 批量操作条为底部浮动胶囊，不占表格布局空间

## 关于

本项目参考了开源项目 [LytVPK](https://github.com/LaoYutang/lytvpk) 的功能设计与交互思路（GPL-3.0），界面与实现均为独立开发。

## 更新

启动后自动检查最新 Release（优先 GitCode 国内，失败回退 GitHub），侧栏版本号或检查按钮出现红点即表示有新版本。发现新版本会弹出更新窗：安装包由本地后端下载到数据目录，完成后点击「立即安装并重启」，由 Tauri 侧退出应用、运行安装程序并在安装结束后重新打开，全程不跳转浏览器。

更新窗提供「下载源选择」：GitCode 国内、GitHub 直连与多个 ghproxy 镜像会并行测速并标注延迟，默认选中延迟最低的源；也可以手动切换或重新测速。检查更新时 GitCode 失败会回退 GitHub 直连，再失败则用前两个镜像转发 Release API 兜底。

## 许可证

[GNU General Public License v3.0](LICENSE)
