# IslandAI — Tauri v2 技术架构与接口契约（Architecture Contract）

> **状态**：v1.0-draft（评审通过后作为 `backend` / `frontend` / `qa` 并行开发的唯一契约真相源）  
> **技术栈**：Tauri v2 · Rust (Edition 2021) · React 19 + TypeScript 5 · Vite 6 · Tailwind CSS v4 · Framer Motion · Zustand · Rive · Axum · SQLite

---

## 1. 总体系统架构

采用 **「薄原生适配层 + Rust 核心引擎 + 单一透明 Web/Rive 表现层」** 架构，最大程度实现跨端代码复用，同时保留原生级的系统掌控力。

```mermaid
flowchart TB
  subgraph FE["Frontend Layer (React + Motion + Rive · 100% 双端复用)"]
    ARB["Island Arbitrator (Zustand 优先级状态机)"]
    VIEWS["五态 UI 视图: Compact / Split / Expanded / DragMorph / Modal"]
    GEO["Hit-Box Reporter (实时上报可见胶囊矩形给 Rust)"]
  end

  subgraph CORE["Rust Core Engine (src-tauri/src/core)"]
    IPC["Tauri Commands & Event Bus"]
    HIT["Hit-Test & Drag-Wake Controller (60Hz 指针穿透控制)"]
    MCP["Embedded MCP Server & Webhook (Axum 127.0.0.1)"]
    SKILL["Magic Slot Skill Pipeline (LLM/本地工具执行引擎)"]
    STORE["SQLite + OS Keyring (剪贴板/审计日志/加密密钥)"]
  end

  subgraph OS["Platform Adapter Trait (src-tauri/src/platform)"]
    WIN["windows.rs: windows-rs (Win32 + UIA + SMTC + WDA)"]
    MAC["macos.rs: objc2 + tauri-nspanel (NSPanel + AX + NowPlaying)"]
  end

  EXT["外部 AI 工具 (Claude Code / Cursor / WorkBuddy / 脚本)"]

  FE <-->|Tauri invoke / listen| IPC
  GEO -->|sync_hit_rects| HIT
  IPC <--> HIT
  IPC <--> MCP
  IPC <--> SKILL
  IPC <--> STORE
  EXT <-->|MCP HTTP/SSE or stdio bridge| MCP
  CORE <--> OS
```

---

## 2. 工程目录与多智能体文件边界

明确划分目录所有权，确保后续并行开发零冲突：

```text
E:\ldd\island-ai\
├── shared/                      # [契约共享层] JSON Schema & 跨端共享类型定义
│   └── contracts/
├── src/                         # [frontend 独占写权限]
│   ├── main.tsx
│   ├── App.tsx                  # 固定 760x380 透明大画布根容器
│   ├── lib/
│   │   ├── tauri-bridge.ts      # 强类型 IPC 封装（严格对齐本文第 4 节契约）
│   │   └── hit-box.ts           # ResizeObserver + RAF 上报可见区域 Rect
│   ├── stores/
│   │   ├── island-store.ts      # 五态优先级仲裁器（P0 ~ P8）
│   │   ├── media-store.ts
│   │   ├── shelf-store.ts
│   │   ├── agent-store.ts
│   │   └── settings-store.ts
│   ├── components/
│   │   ├── island/              # 胶囊外框、弹簧形变容器、分体副岛、流光边框
│   │   ├── modules/             # Media / AirShelf / MagicSlot / AgentRadar / ApprovalModal / Teleprompter / Companion
│   │   └── settings/            # 独立设置窗口（普通原生窗口，非穿透）
│   └── assets/rive/             # 赛博打工搭子 .riv 动画资源
└── src-tauri/                   # [backend 独占写权限]
    ├── Cargo.toml
    ├── tauri.conf.json          # 主窗口透明无边框、托盘与权限能力配置
    ├── capabilities/
    └── src/
        ├── main.rs / lib.rs
        ├── commands/            # Tauri Command 处理器（按模块拆分）
        ├── events.rs            # 统一后端 -> 前端事件枚举与序列化
        ├── platform/
        │   ├── mod.rs           # PlatformAdapter Trait 定义
        │   ├── windows.rs       # Win32 / UIA / SMTC / 防录屏实现
        │   └── macos.rs         # NSPanel / objc2 / AX / 防录屏实现
        ├── core/
        │   ├── hit_test.rs      # 全局鼠标穿透 + 顶部拖拽热区唤醒
        │   ├── context.rs       # 前台应用识别 + 剪贴板 + 麦/摄状态监控
        │   ├── shelf.rs         # 暂存架缓存管理、ZIP打包、原生拖出桥接
        │   ├── skills/          # Magic Slot 管道、LLM 客户端、.island 解析器
        │   ├── mcp/             # 本地 Axum MCP Server、Approval 等待挂起器、Webhook
        │   └── storage.rs       # SQLite 迁移 + keyring 密钥存取
        └── bin/
            └── island-mcp-stdio.rs  # 轻量 stdio 代理，供只支持 stdio 的 MCP 客户端直连本地守护进程
```

---

## 3. 四大底层关键技术实现契约

### 3.1 固定透明大画布 + 区域点击穿透（Zero-Resize Engine）

1. **主窗口配置**：
   - `decorations: false`、`transparent: true`、`shadow: false`、`alwaysOnTop: true`、`skipTaskbar: true`、`resizable: false`。
   - 逻辑尺寸固定为 `760 × 380`（可根据屏幕宽幅微调，但运行期**永不动态 Resize**），初始定位在目标显示器顶部中央 `x = (screen_w - 760) / 2, y = 0`。
2. **命中矩形同步（Hit-Box Sync）**：
   - 前端将当前实际可见的所有胶囊 DOM 元素（主岛、副岛、弹出卡片）的视口相对矩形 `HitRect { x, y, width, height }`（逻辑像素，外扩 `6px` 缓冲垫防边缘抖动）在形态变化后调用 `sync_hit_rects(rects)` 同步给 Rust。
3. **穿透判定循环（`hit_test.rs`）**：
   - Rust 侧维护低开销鼠标监视（空闲 `30Hz`，指针靠近顶部 `420px` 带时自动升频至 `60Hz`）。
   - 计算鼠标在窗口内的逻辑坐标 `(mx, my)`：
     - 命中任一 `HitRect` → `set_ignore_cursor_events(false)`；
     - 未命中任何 `HitRect` → `set_ignore_cursor_events(true)`。
   - 状态仅在布尔值翻转时调用 OS API，避免无意义系统调用。

### 3.2 穿透态下的「顶部拖拽磁吸唤醒」

- **问题**：当窗口处于 `ignore_cursor_events = true` 时，拖着文件路过顶部无法触发 WebView 的 `dragover`。
- **方案**：
  - 在 `hit_test.rs` 中同时检测「鼠标左键处于按下状态 (`GetAsyncKeyState(VK_LBUTTON)` / `NSEvent.pressedMouseButtons`) 且拖拽起始位置在岛外」；
  - 一旦指针携带左键按压进入屏幕顶部中央热区（`x ∈ [center - 180, center + 180], y ∈ [0, 48]`），Rust 立即：
    1. 向前端广播 `island://drag-wake`（前端立刻动画展开 `DRAG_MORPH`）；
    2. 临时关闭鼠标穿透（`set_ignore_cursor_events(false)`），无缝接管系统原生 `WM_DROPFILES` / `NSDraggingDestination` 拖放事件；
  - 当左键释放或指针离开扩展区且无拖放发生时，自动恢复穿透并通知前端回弹。

### 3.3 双端 `PlatformAdapter` Rust Trait 契约

所有 OS 差异必须严格封装在 `src-tauri/src/platform/mod.rs` 内：

```rust
pub trait PlatformAdapter: Send + Sync {
    /// 将主窗口配置为不抢焦点、覆盖全屏/刘海的悬浮面板
    fn configure_island_window(&self, window: &tauri::WebviewWindow) -> Result<(), String>;

    /// 动态开关焦点获取（仅 AI 闪念 / 搜索输入框聚焦时临时开启）
    fn set_window_focusable(&self, window: &tauri::WebviewWindow, focusable: bool) -> Result<(), String>;

    /// 防录屏 / 防共享屏幕隐身开关（Mac: sharingType=.none, Win: WDA_EXCLUDEFROMCAPTURE）
    fn set_capture_excluded(&self, window: &tauri::WebviewWindow, excluded: bool) -> Result<(), String>;

    /// 获取主/目标显示器的安全区与刘海几何信息
    fn get_display_metrics(&self, window: &tauri::WebviewWindow) -> Result<DisplayMetrics, String>;

    /// 获取当前前台焦点应用上下文（进程名、窗口标题、可选 URL）
    fn get_frontmost_context(&self) -> Option<ForegroundContext>;

    /// 获取/控制系统当前活跃媒体会话（Win: SMTC, Mac: NowPlaying）
    fn get_media_snapshot(&self) -> Option<MediaSnapshot>;
    fn send_media_command(&self, cmd: MediaCommand) -> Result<(), String>;

    /// 检测摄像头/麦克风是否被外部应用占用（用于自动唤起隐形提词器）
    fn get_av_device_state(&self) -> AvDeviceState;

    /// 将本地文件列表发起原生系统向外拖拽（拖进微信/PS/Figma）
    fn start_file_drag(&self, window: &tauri::WebviewWindow, paths: Vec<String>) -> Result<(), String>;

    /// 模拟将当前剪贴板内容粘贴回原前台焦点窗口
    fn paste_to_previous_app(&self) -> Result<(), String>;
}
```

### 3.4 平台 API 映射与权限降级

| 能力 | Windows (`windows-rs`) | macOS (`objc2` + `tauri-nspanel`) | 权限不足时的降级策略 |
| :--- | :--- | :--- | :--- |
| 不抢焦点置顶 | `WS_EX_NOACTIVATE \| WS_EX_TOOLWINDOW \| WS_EX_TOPMOST` + 子类化拦截 `WM_MOUSEACTIVATE -> MA_NOACTIVATE` | `NSPanel` + `NSWindowStyleMask::NonactivatingPanel` + `level(StatusBar + 1)` + `CanJoinAllSpaces \| FullScreenAuxiliary` | 必须默认成功（无需特殊授权） |
| 防录屏隐身 | `SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)`（需 Win10 2004+） | `ns_window.setSharingType(NSWindowSharingNone)` | 旧版 Win10 降级为 `WDA_MONITOR` 并在 UI 标注兼容提示 |
| 前台软件识别 | `SetWinEventHook(EVENT_SYSTEM_FOREGROUND)` + `GetWindowTextW` + `QueryFullProcessImageNameW` | `NSWorkspace.sharedWorkspace.frontmostApplication` + AX 读窗口标题 | Mac 无辅助功能权限时仅降级识别 App 名，不读标题 |
| 媒体控制 | WinRT `GlobalSystemMediaTransportControlsSessionManager` | `MediaRemote` / AppleScript 桥接主流播放器 | 无活跃会话时自动隐藏媒体模块 |
| 麦/摄占用检测 | Windows 注册表 `CapabilityAccessManager\ConsentStore` + `IAudioSessionManager2` | `CoreMediaIO` / `CoreAudio` 设备活跃监听 | 降级为手动快捷键开启提词器 |

---

## 4. 前后端 IPC 接口契约（Tauri Commands & Events）

### 4.1 共享数据结构（TypeScript 等价类型）

```ts
export type IslandMode = 'compact' | 'split' | 'expanded' | 'drag_morph' | 'modal';

export interface HitRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MediaSnapshot {
  appName: string;
  title: string;
  artist: string;
  album?: string;
  coverBase64?: string;
  accentHex?: string;
  isPlaying: boolean;
  positionSec: number;
  durationSec: number;
  lyricLine?: string;
}

export interface ShelfItem {
  id: string;
  kind: 'file' | 'image' | 'text' | 'url';
  name: string;
  path?: string;          // 文件路径或缓存落盘路径
  previewText?: string;
  thumbBase64?: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: number;
}

export type AgentStage = 'thinking' | 'running_tool' | 'waiting_approval' | 'done' | 'error';

export interface AgentTaskState {
  taskId: string;
  source: string;         // e.g. "claude-code", "cursor", "workbuddy", "custom"
  title: string;
  stage: AgentStage;
  progress?: number;      // 0..100
  detail?: string;
  tokensUsed?: number;
  updatedAt: number;
}

export interface ApprovalRequest {
  requestId: string;
  taskId: string;
  source: string;
  risk: 'low' | 'medium' | 'high';
  actionTitle: string;    // e.g. "执行删除命令 rm -rf ./dist"
  payloadPreview: string; // 受影响文件或参数摘要
  timeoutSec: number;
  createdAt: number;
}

export interface SkillExecutionResult {
  runId: string;
  skillId: string;
  status: 'running' | 'completed' | 'failed';
  streamChunk?: string;
  outputText?: string;
  outputFiles?: ShelfItem[]; // 处理后的成品文件，可直接拖出
  error?: string;
}
```

### 4.2 Frontend → Rust Commands（`invoke`）

| Command 名称 | 参数 | 返回值 | 所属版本 |
| :--- | :--- | :--- | :--- |
| `sync_hit_rects` | `{ rects: HitRect[] }` | `void` | v0.1 |
| `set_island_focusable` | `{ focusable: boolean }` | `void` | v0.1 |
| `set_capture_excluded` | `{ excluded: boolean }` | `boolean`（是否生效） | v0.5 |
| `media_control` | `{ action: 'play_pause' \| 'next' \| 'prev' \| 'seek', value?: number }` | `void` | v0.1 |
| `shelf_add_items` | `{ paths?: string[], text?: string }` | `ShelfItem[]` | v0.1 |
| `shelf_remove_item` | `{ id: string }` | `void` | v0.1 |
| `shelf_pack_zip` | `{ ids: string[] }` | `ShelfItem` | v0.1 |
| `shelf_start_drag` | `{ ids: string[] }` | `void` | v0.1 |
| `skill_list` | `{ mimeType?: string }` | `SkillManifest[]` | v0.1 |
| `skill_execute` | `{ skillId: string, inputs: ShelfItem[] }` | `{ runId: string }` | v0.1 |
| `approval_respond` | `{ requestId: string, decision: 'approve' \| 'deny', note?: string }` | `void` | v0.1 |
| `mcp_get_connection_info` | `{}` | `{ port: number, token: string, configSnippet: string }` | v0.1 |
| `clipboard_paste_item` | `{ id: string }` | `void` | v0.5 |
| `config_get / config_update` | `Partial<AppSettings>` | `AppSettings` | v0.1 |

### 4.3 Rust → Frontend Events（`listen`）

| Event 名称 | Payload | 说明 |
| :--- | :--- | :--- |
| `island://drag-wake` | `{ active: boolean, cursorX: number }` | 穿透态下检测到拖物进入顶部热区，通知前端立即展开/收起 `DRAG_MORPH` |
| `island://native-drop` | `{ paths: string[], text?: string, zone: 'shelf' \| 'magic', skillId?: string }` | 系统原生拖放完成 |
| `media://updated` | `MediaSnapshot \| null` | 系统播放状态或曲目变更 |
| `agent://task-updated` | `AgentTaskState` | MCP / Webhook 上报 Agent 进度或状态更新 |
| `agent://approval-requested` | `ApprovalRequest` | 触发 P0 级安全审批模态 |
| `agent://approval-expired` | `{ requestId: string }` | 审批超时取消 |
| `skill://progress` | `SkillExecutionResult` | Magic Slot AI 执行流式进度与成品吐出 |
| `context://changed` | `{ appName: string, title: string, category: 'code' \| 'design' \| 'chat' \| 'docs' \| 'other' }` | 前台焦点软件变更（v0.5） |
| `device://av-changed` | `{ cameraActive: boolean, micActive: boolean }` | 摄像头/麦克风活跃态变更（v0.5 触发提词器） |
| `hud://triggered` | `{ kind: 'volume' \| 'brightness' \| 'bluetooth' \| 'battery', value: number, label?: string }` | 系统 HUD 瞬态事件（v0.5） |

---

## 5. 内置本地 MCP Server & Webhook 协议契约

### 5.1 安全与传输层
- **监听地址**：仅绑定 `127.0.0.1:<port>`（默认 `37421`，端口冲突自动顺延并持久化），严禁监听 `0.0.0.0`。
- **鉴权**：启动时生成随机 32 字节本地 Token 存入用户目录受限文件，所有 HTTP/SSE 请求必须携带 `Authorization: Bearer <token>`，防止浏览器恶意网页通过 localhost 发起攻击。
- **双接入方式**：
  1. **HTTP/SSE MCP 端点**：`http://127.0.0.1:37421/mcp`（原生支持 Streamable HTTP / SSE）；
  2. **Stdio 轻量桥接器**：随安装包附带极小二进制 `island-mcp-stdio`，转发 stdin/stdout 到本地守护进程，100% 兼容 Claude Desktop / Claude Code / Cursor / WorkBuddy 等所有客户端。

### 5.2 暴露的 MCP Tools 清单

1. **`island_report_status`** — 向灵动岛实时推送任务状态/进度/Token
   - Input: `{ taskId: string, source: string, title: string, stage: AgentStage, progress?: number, detail?: string, tokensUsed?: number }`
   - Output: `{ ok: true }`
2. **`island_request_approval`** — 弹出 P0 级灵动岛人工审批闸门并阻塞等待结果
   - Input: `{ taskId: string, source: string, risk: "low" | "medium" | "high", actionTitle: string, payloadPreview: string, timeoutSec?: number }`（默认 `timeoutSec = 120`）
   - Output: `{ decision: "approve" | "deny" | "timeout", note?: string, decidedAt: number }`
   - 实现要点：Rust 侧使用 `tokio::sync::oneshot` 挂起请求，待用户在灵动岛点击按钮触发 `approval_respond` Command 后立即唤醒并返回。
3. **`island_deliver_artifact`** — 将 Agent 生成的成品文件/文本直接放入 AirShelf 供用户拖走
   - Input: `{ taskId: string, title: string, filePath?: string, textContent?: string }`
   - Output: `{ ok: true, shelfItemId: string }`
4. **`island_notify`** — 发送轻量灵动岛气泡提示
   - Input: `{ title: string, body?: string, tone?: "info" | "good" | "warn" | "bad" }`
   - Output: `{ ok: true }`

---

## 6. Magic Slot `.island` Skill 配方契约

为支持 v0.1 内置魔法管道并无缝演进到 v1.0 口令分享市场，所有 Skill 均遵循统一 JSON Schema：

```json
{
  "$schema": "https://island-ai.local/schemas/skill-v1.json",
  "id": "builtin.image.luxury-prompt",
  "version": "1.0.0",
  "name": "反推高奢提示词",
  "icon": "sparkles",
  "description": "拖入任意产品/摄影图，自动反推可直接用于生图模型的高奢光影中英双语提示词",
  "acceptMime": ["image/png", "image/jpeg", "image/webp"],
  "executor": {
    "type": "llm_vision",
    "modelTier": "vision_default",
    "systemPrompt": "你是商业产品摄影与AI视觉提示词专家...",
    "userPromptTemplate": "请拆解这张图的光影、构图、材质，并输出可直接复用的中英文提示词。"
  },
  "output": {
    "mode": "text_card",
    "autoCopy": false,
    "allowPasteBack": true
  },
  "author": "IslandAI",
  "shareable": true
}
```

> **安全红线**：`.island` 配方导入时严格剥离密钥字段；涉及本地可执行脚本/Shell 的高级配方默认禁止自动导入，必须经用户显式沙箱授权。

---

## 7. 数据存储与安全设计

- **SQLite 数据库**（`app_data_dir/island.db`，WAL 模式）：
  - `shelf_items`：暂存架持久化队列
  - `skills`：内置与用户自定义 Skill 配方
  - `approval_logs`：MCP 高危操作审批完整审计日志
  - `clipboard_history`（v0.5）：轻量剪贴板历史（支持一键清空与 TTL 自动过期）
- **密钥管理**：使用 Rust `keyring` crate（Windows Credential Manager / macOS Keychain）存储所有 LLM API Key 与外部服务凭证，配置文件 `settings.json` 中绝不出现明文密钥。

---

## 8. 验收与质量门禁（QA & Reviewer 检查点）

1. **底座 Spike 门禁（Phase 1 结束必过）**：
   - 连续在记事本/VS Code/Chrome 间切换并点击灵动岛，前台焦点 0 丢失；
   - 拖文件进入屏幕顶部热区，穿透状态正确解除并触发 `DRAG_MORPH`；
   - 独立测试脚本调用 `island_request_approval`，灵动岛弹出红框并正确回传 `approve/deny`。
2. **性能门禁**：
   - Release 构建空闲内存 `< 60MB`，CPU `< 1%`。
3. **跨平台构建门禁**：
   - `platform/windows.rs` 与 `platform/macos.rs` 通过条件编译 `#[cfg(target_os = "...")]` 严格实现同一 `PlatformAdapter` trait，禁止在核心逻辑中散落平台宏。
