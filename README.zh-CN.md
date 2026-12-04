<div align="center">

<img src="docs/assets/logo.png" width="92" alt="IslandAI logo" />

<h1>IslandAI</h1>

<p><strong>面向 Windows 与 macOS 的跨平台桌面 AI 灵动岛中枢 —— 集拖拽 AI 魔法槽、本地 MCP 高危审批网关、防录屏隐形提词器、离线 Whisper 会议纪要与会唱歌赛博搭子于一体。</strong></p>

<p>
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p>
  <a href="https://github.com/xiaoel/ldd/releases/latest">
    <img src="https://img.shields.io/github/v/release/xiaoel/ldd?style=flat-square&color=0ea5e9" alt="最新版本" />
  </a>
  <a href="#平台支持与下载">
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-18181b?style=flat-square" alt="支持平台：Windows 与 macOS" />
  </a>
  <a href="#开发环境配置">
    <img src="https://img.shields.io/badge/stack-Tauri%20v2%20%C2%B7%20Rust%20%C2%B7%20React%2019-f97316?style=flat-square" alt="技术栈：Tauri v2, Rust, React 19" />
  </a>
  <a href="https://xiaoel.github.io/ldd/">
    <img src="https://img.shields.io/badge/demo-GitHub%20Pages-10b981?style=flat-square" alt="在线 Web Demo" />
  </a>
</p>

<p>
  <a href="https://xiaoel.github.io/ldd/"><strong>在线体验 Web Demo</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/xiaoel/ldd/releases/latest"><strong>下载最新安装包</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/xiaoel/ldd/issues"><strong>问题反馈 (Issues)</strong></a>
</p>

</div>

---

> **在线互动演示 —— 无需安装，打开浏览器即可体验完整灵动岛交互：**
> 访问 **[https://xiaoel.github.io/ldd/](https://xiaoel.github.io/ldd/)**，直接在浏览器中试玩五态灵动岛（`COMPACT` / `SPLIT` / `EXPANDED` / `DRAG_MORPH` / `MODAL`）、三边停靠、AirShelf 与 AI 魔法槽、MCP 高危审批弹窗、防录屏提词器预览以及会唱歌的赛博搭子。

<div align="center">
  <img src="docs/assets/hero-showcase.png" width="100%" alt="IslandAI 五态桌面灵动岛全景展示" />
</div>

### 原生五态桌面灵动岛

基于 **Tauri v2**、**Rust**、**React 19**、**TypeScript**、**Framer Motion**、**Zustand** 与 **Tailwind CSS v4** 构建，打造轻量级原生桌面中枢（Windows NSIS 安装包约 ~7.2 MB；紧凑的 Rust 原生二进制体积）：

- **五态自适应切换（`COMPACT` / `SPLIT` / `EXPANDED` / `DRAG_MORPH` / `MODAL`）**：在极简胶囊、双翼分离胶囊、展开控制面板、拖拽热区变形态与聚焦审批/问答弹窗间流畅弹簧过渡。
- **点击穿透热区同步 & 零焦点抢占**：通过 `useHitBoxSync` 将前端可交互 DOM 区域实时同步给 Win32 / AppKit 原生点击测试，透明区域完全穿透鼠标点击；借助 `WS_EX_NOACTIVATE`（Windows）与非激活浮动面板（macOS），绝不打断代码编辑器或全屏游戏窗口焦点。
- **三边可移动停靠 & 全屏自动避让**：支持屏幕**顶部 / 左侧 / 右侧**三边自由停靠（自动适配 macOS 刘海与安全区），在全屏游戏、演示或视频播放时自动退避。

---

## 为什么选择 IslandAI？

| 核心能力 | IslandAI | 传统刘海 / 灵动岛小工具 | 单一剪贴板 / 提词器软件 |
| :--- | :--- | :--- | :--- |
| **跨平台覆盖** | **Windows 10/11 (x64) & macOS 10.15+ (Universal)** | 通常仅限 macOS | 多款独立软件拼凑 |
| **零打扰交互架构** | `useHitBoxSync` 点击穿透 + `WS_EX_NOACTIVATE` / AppKit 非激活窗 + 三边停靠 + 全屏避让 | 部分支持 | 呼出时常抢占窗口焦点 |
| **拖拽即 AI 工作流** | AirShelf 暂存（`CF_HDROP` / `NSDraggingSession` 原生拖出、ZIP 打包）+ Magic Slot 魔法槽 + `ISLAND-SKILL-V1` SHA-256 分享码 | 仅文件中转，无 AI 管道 | 不支持 |
| **本地 Agent 管控** | 内嵌 MCP 服务（`127.0.0.1:37421` + Bearer Token）+ P0 高危审批网关（`Esc`/`Enter`）+ 本地 Webhooks | 不支持 | 不支持 |
| **防录屏隐形提词器** | `WDA_EXCLUDEFROMCAPTURE` / `NSWindowSharingType::None` + 摄像头/麦克风感知 + 流式 AI 要点 | 不支持 | 极少支持系统级防录屏 |
| **离线会议纪要** | 系统音+麦克风双源录制 + 本地 Whisper（`candle-transformers`：Tiny/Base/Small）+ 结构化 Markdown 纪要 | 不支持 | 通常依赖云端上传音频 |
| **赛博搭子与效率中心** | 5 款唱歌搭子 + 自定义宠物照片、下班倒计时、电子木鱼（`Alt+Shift+M`）、AI 通知守卫、ICS 日程、全局速问、系统遥测 | 仅基础媒体胶囊 | 需要同时开启多个工具 |
| **体积与隐私安全** | 紧凑 Rust 原生二进制（Windows 安装包约 ~7.2 MB），BYOK 密钥存系统钥匙串或本地 Ollama，零遥测 | 视产品而定 | 常见重型 Electron 包或云端账号 |

---

## 核心功能展示

### 1. AirShelf 隔空暂存架 & Magic Slot AI 魔法槽

<div align="center">
  <img src="docs/assets/feature-magic-slot.png" width="100%" alt="AirShelf 与 Magic Slot AI 魔法槽" />
</div>

- **一拖唤醒，双区协同**：将文件、截图或文本拖入屏幕边缘热区，灵动岛即时切换为 `DRAG_MORPH` 双翼接收态。
- **左侧 AirShelf 暂存 & 原生拖出**：支持多文件暂存、一键 ZIP 打包，以及直接从灵动岛向微信、浏览器、资源管理器/访达**原生拖出文件**（Windows OLE `CF_HDROP` / macOS `NSDraggingSession`）。
- **右侧 Magic Slot AI 技能管道**：放入内置或自定义 OpenAI 兼容 AI Skills，一键完成文本润色、翻译、OCR/视觉识图、摘要提炼或代码审查。
- **可校验 `.island` 分享码（`ISLAND-SKILL-V1`）**：支持导出与导入 `.island` JSON 配方及 `ISLAND-SKILL-V1` 口令，内置 SHA-256 校验和验证与敏感密钥字段拦截。

---

### 2. 内嵌本地 MCP 服务（`127.0.0.1:37421`）& P0 高危审批网关

<div align="center">
  <img src="docs/assets/feature-mcp-approval.png" width="100%" alt="本地 MCP 服务与 P0 高危审批网关" />
</div>

- **Agent 任务雷达（`island_report_status`）**：将 Claude Code、Cursor 或本地智能体接入内嵌 MCP 服务（`127.0.0.1:37421`，Bearer Token 鉴权并附带 `island-mcp-stdio` 桥接器），在灵动岛实时展示 Agent 执行阶段与进度。
- **P0 高危操作审批网关（`island_request_approval`）**：高风险命令、文件修改或发布动作自动在灵动岛弹出确认卡片——键盘 **`Enter` 放行 / `Esc` 拒绝**，无需切换当前工作窗口。
- **产物直达暂存架 & 本地 Webhook 接口**：Agent 可通过本地鉴权 HTTP 接口将产出文件直接投递至 AirShelf 或推送结构化提醒：
  - `POST /webhook/status` —— 上报 Agent 任务阶段与进度
  - `POST /webhook/approval` —— 发起人工审批阻塞请求
  - `POST /webhook/deliver` —— 投递产物至 AirShelf
  - `POST /webhook/notify` —— 触发灵动岛通知提醒

---

### 3. 防录屏隐形 AI 提词器 & 离线 Whisper 会议纪要

<div align="center">
  <img src="docs/assets/feature-teleprompter.png" width="100%" alt="隐形 AI 提词器与离线 Whisper 会议纪要" />
</div>

- **系统级防录屏/防共享保护**：Windows 下启用 `WDA_EXCLUDEFROMCAPTURE`，macOS 下启用 `NSWindowSharingType::None` —— 腾讯会议、Zoom、Teams、OBS 录屏与系统截图中均完全隐形，仅本人屏幕可见。
- **实时音视频感知 & 流式 AI 提词**：自动感知摄像头与麦克风占用状态（macOS CoreAudio / CoreMediaIO，Windows 系统音频/会话检测），实时流式呈现精炼回答要点。
- **系统音 + 麦克风双源录制**：同步采集参会各方声音与本机麦克风，不错过任何讨论细节。
- **100% 本地离线 Whisper 转写（`candle-transformers`）**：纯本地 Rust 推理，可选三档离线模型——**Whisper Tiny（~151 MB）**、**Whisper Base（~290 MB）** 或 **Whisper Small（~967 MB）**，转写后一键生成结构化 Markdown 会议纪要（`## 会议主题` / 核心结论 / `- [ ]` 待办事项 / 关键讨论与风险）。

---

### 4. 会唱歌的赛博搭子、工作生活节奏 & AI 通知守卫

<div align="center">
  <img src="docs/assets/feature-companion.png" width="100%" alt="会唱歌的赛博搭子与工作生活效率中心" />
</div>

- **5 款内置唱歌搭子 + 自定义宠物照片**：内置**赛博打工猫（Cat）**、**软萌柴犬（Shiba）**、**国宝小熊猫（Panda）**、**液态光球（Liquid Orb）**、**像素机甲（Pixel Bot）**，并支持上传个人宠物照片；可根据系统空闲状态感知心流、提醒喝水，并跟随歌曲歌词与麦克风实时对口型唱歌。
- **工作节奏 & 电子木鱼（`Alt+Shift+M`）**：内置下班倒计时、快捷键敲电子木鱼（`Alt+Shift+M`）以及每日工作复盘卡片。
- **AI 通知守卫 & ICS 日历下一场提醒**：关键词紧急告警直出提醒，低优先级通知自动折叠并由 AI 汇总摘要；定时轮询 ICS 日历订阅，在胶囊区展示即将开始的日程。
- **全局 AI 速问、隐私剪贴板 & 系统遥测**：全局快捷键唤起 Quick Ask（自动过滤密码管理器标记，粘贴回目标窗口前校对焦点），并集成 CPU / 内存 / 网络 / 音量 / 媒体控制与电池电量遥测。

---

## 隐私与安全架构

- **BYOK 或 100% 本地 Ollama**：支持任意 OpenAI 兼容接口（如 DeepSeek、OpenAI 等），亦可直接对接本地 Ollama 实现完全断网推理。
- **系统原生钥匙串加密存储**：API Key 通过 `keyring` 严格存储于 **Windows 凭据管理器**或 **macOS Keychain**，绝不以明文写入配置文件或 `.island` 分享码。
- **零遥测与纯本地持久化**：无任何埋点、统计分析或云端数据上传；配置、剪贴板历史、备忘、Skills 与会议纪要均留存在本地 SQLite / 应用数据目录。
- **MCP 严格回环绑定**：内嵌 Axum MCP 与 Webhook 服务仅监听 `127.0.0.1`（默认端口 `37421`），并强制校验随机生成的 Bearer Token（`mcp-auth.json`）。
- **全链路隐私防护**：提词器启用系统级采集排除、剪贴板过滤密码管理器条目、`.island` 配方导入校验 SHA-256 校验和并拒绝高危密钥字段注入，搭子活跃度仅依赖非侵入式 OS 空闲时长轮询（无任何键盘钩子记录）。

---

## 平台支持与下载

当前发布版本：**`v1.2.1`**（即将迎来 **`v1.3.0`** 展示主页与在线 Web Demo），前往 **[GitHub Releases](https://github.com/xiaoel/ldd/releases/latest)** 下载对应平台安装包。

### Windows 10 / 11 (`x64`)

- **分发格式**：NSIS 安装包（`-setup.exe`，约 ~7.2 MB Windows 安装包）、`.msi` 安装包与便携版 `.exe`（`IslandAI_<version>_x64_portable.exe`）。
- **原生特性**：Win32 非激活置顶窗口（`WS_EX_NOACTIVATE`）、`WDA_EXCLUDEFROMCAPTURE` 防截屏保护、WinRT SMTC 媒体控制桥接、OLE `CF_HDROP` 原生文件拖出、Windows 凭据管理器密钥存储以及 HKCU 开机自启。

### macOS 10.15+ (`Universal Binary: Apple Silicon + Intel`)

- **分发格式**：`.dmg` 与 `.app.tar.gz`（内置 Universal 架构 `island-mcp-stdio`）。
- **原生特性**：AppKit 非激活浮动面板（`NSStatusWindowLevel + 1`，支持全桌面与全屏辅助空间）、刘海/安全区自动适配、`NSWindowSharingType::None` 防录屏保护、`NSDraggingSession` 原生文件拖出、CoreAudio / CoreMediaIO 音视频感知、IOKit 电池与 Mach/BSD 系统遥测、Apple Music / Spotify 媒体控制、`LaunchAgents` 开机自启以及 macOS Keychain 密钥存储。

---

## 开发环境配置

### 环境要求

- **Node.js** 22+ 与 **pnpm** 11+
- **Rust** stable 工具链（`cargo`、`clippy`）
- **平台构建依赖**：
  - **Windows**：Visual Studio C++ Build Tools + WebView2 Runtime
  - **macOS**：Xcode Command Line Tools（`xcode-select --install`）

### 本地运行

```bash
pnpm install
pnpm tauri dev
```

纯前端浏览器预览（Mock 桥接模式）：

```bash
pnpm dev
```

---

## 校验与测试

```bash
# TypeScript 类型检查
pnpm exec tsc --noEmit

# 前端生产构建
pnpm build

# GitHub Pages 在线互动 Web Demo 构建
pnpm build:demo

# Rust Clippy 静态检查（零警告要求）
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings

# Rust 单元测试
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

---

## 发布构建

### 本地桌面打包

```bash
pnpm tauri build
```

### GitHub Actions 自动化发布与 Web Demo 部署

- **桌面端发布（`.github/workflows/release.yml`）**：推送版本标签（如 `git tag v1.3.0 && git push origin v1.3.0`）或手动触发 `workflow_dispatch`，自动执行 `tsc --noEmit`、`pnpm build`、`cargo clippy` 与 `cargo test`，并构建上传 macOS Universal（`.dmg` / `.app.tar.gz` + `island-mcp-stdio`）及 Windows x64（`NSIS`、`MSI`、便携版 `.exe`）资产至 GitHub Releases。
- **GitHub Pages Web Demo（`.github/workflows/pages.yml`）**：向 `main` 分支推送前端相关变更或手动触发 `workflow_dispatch`，自动执行 TypeScript 检查与 `pnpm build:demo`，并将 `dist` 部署至 [https://xiaoel.github.io/ldd/](https://xiaoel.github.io/ldd/)。
