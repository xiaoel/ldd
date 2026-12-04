use serde::{Deserialize, Serialize};

// ============================================================================
// 1. Five-State Island Geometry & Hit-Testing
// ============================================================================

#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IslandMode {
    Compact,
    Split,
    Expanded,
    DragMorph,
    Modal,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HitRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl HitRect {
    pub fn contains(&self, px: f64, py: f64) -> bool {
        self.width > 0.0
            && self.height > 0.0
            && px >= self.x
            && px <= self.x + self.width
            && py >= self.y
            && py <= self.y + self.height
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum DockEdge {
    #[default]
    Top,
    Left,
    Right,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IslandDragPreviewPayload {
    pub active: bool,
    pub target_edge: DockEdge,
    pub target_ratio: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayMetrics {
    pub display_id: String,
    pub name: String,
    pub screen_width: f64,
    pub screen_height: f64,
    pub scale_factor: f64,
    pub safe_area_top: f64,
    pub safe_area_bottom: f64,
    pub has_notch: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notch_rect: Option<HitRect>,
    pub canvas_origin_x: f64,
    pub canvas_origin_y: f64,
    pub anchor_local_x: f64,
    pub anchor_local_y: f64,
}

// ============================================================================
// 2. System Media Control (M02)
// ============================================================================

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaSnapshot {
    pub app_name: String,
    pub title: String,
    pub artist: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_base64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accent_hex: Option<String>,
    pub is_playing: bool,
    pub position_sec: f64,
    pub duration_sec: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lyric_line: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MediaControlAction {
    PlayPause,
    Next,
    Prev,
    Seek,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaCommand {
    pub action: MediaControlAction,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<f64>,
}

// ============================================================================
// 3. AirShelf Cross-App File Staging (M03)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShelfItemKind {
    File,
    Image,
    Text,
    Url,
}

impl ShelfItemKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::File => "file",
            Self::Image => "image",
            Self::Text => "text",
            Self::Url => "url",
        }
    }

    pub fn from_db_str(s: &str) -> Self {
        match s {
            "image" => Self::Image,
            "text" => Self::Text,
            "url" => Self::Url,
            _ => Self::File,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShelfItem {
    pub id: String,
    pub kind: ShelfItemKind,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumb_base64: Option<String>,
    pub mime_type: String,
    pub size_bytes: u64,
    pub created_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub missing: Option<bool>,
}

// ============================================================================
// 4. Embedded MCP Server / Agent Radar & Approval Gate (M05)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentStage {
    Thinking,
    RunningTool,
    WaitingApproval,
    Done,
    Error,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentTaskState {
    pub task_id: String,
    pub source: String,
    pub title: String,
    pub stage: AgentStage,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tokens_used: Option<u64>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalRisk {
    Low,
    Medium,
    High,
}

impl ApprovalRisk {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalDecision {
    Approve,
    Deny,
}

impl ApprovalDecision {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Approve => "approve",
            Self::Deny => "deny",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalRequest {
    pub request_id: String,
    pub task_id: String,
    pub source: String,
    pub risk: ApprovalRisk,
    pub action_title: String,
    pub payload_preview: String,
    pub timeout_sec: u64,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalExpiredPayload {
    pub request_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpConnectionInfo {
    pub port: u16,
    pub token: String,
    pub config_snippet: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub endpoint_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiToolQuotaStatus {
    pub tool_id: String,
    pub name: String,
    pub detected: bool,
    pub active_sessions: u32,
    pub today_sessions: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub today_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub used_percent: Option<f64>,
    pub status_label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reset_hint: Option<String>,
    pub accent_hex: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HookInstallStatus {
    pub claude_code_installed: bool,
    pub claude_settings_path: String,
    pub hook_script_path: String,
    pub auto_approve_low_risk: bool,
    pub mcp_port: u16,
    #[serde(default)]
    pub workbuddy_installed: bool,
    #[serde(default)]
    pub workbuddy_settings_path: String,
    #[serde(default)]
    pub workbuddy_auto_approve_low_risk: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HookInstallResult {
    pub ok: bool,
    pub message: String,
    pub status: HookInstallStatus,
}

// ============================================================================
// 5. Magic Slot AI Skill Pipeline & `.island` Recipe Schema (M04 / M14)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SkillExecutorType {
    LlmText,
    LlmVision,
    LocalTransform,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SkillModelTier {
    Fast,
    Default,
    VisionDefault,
    Reasoning,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SkillOutputMode {
    TextCard,
    FileShelf,
    PasteBack,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillExecutor {
    #[serde(rename = "type")]
    pub executor_type: SkillExecutorType,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_tier: Option<SkillModelTier>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_override: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_prompt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_prompt_template: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transform_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillOutputConfig {
    pub mode: SkillOutputMode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_copy: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allow_paste_back: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillManifest {
    #[serde(rename = "$schema", skip_serializing_if = "Option::is_none")]
    pub schema: Option<String>,
    pub id: String,
    pub version: String,
    pub name: String,
    pub icon: String,
    pub description: String,
    pub accept_mime: Vec<String>,
    pub executor: SkillExecutor,
    pub output: SkillOutputConfig,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shareable: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub builtin: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SkillExecutionStatus {
    Running,
    Completed,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillExecutionResult {
    pub run_id: String,
    pub skill_id: String,
    pub status: SkillExecutionStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stream_chunk: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_files: Option<Vec<ShelfItem>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paste_target_window_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillExecuteResponse {
    pub run_id: String,
}

// ============================================================================
// 6. System Context, AV Device, HUD, Drag-Wake & Notifications
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AppContextCategory {
    Code,
    Design,
    Chat,
    Docs,
    Other,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForegroundContext {
    pub app_name: String,
    pub title: String,
    pub category: AppContextCategory,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub process_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AvDeviceState {
    pub camera_active: bool,
    pub mic_active: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_app: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HudKind {
    Volume,
    Brightness,
    Bluetooth,
    Battery,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HudEvent {
    pub kind: HudKind,
    pub value: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DragWakePayload {
    pub active: bool,
    pub cursor_x: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DropZone {
    Shelf,
    Magic,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeDropPayload {
    pub paths: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    pub zone: DropZone,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NotificationTone {
    Info,
    Good,
    Warn,
    Bad,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IslandNotificationPayload {
    pub id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    pub tone: NotificationTone,
    pub created_at: i64,
}

// ============================================================================
// 6.1 Stealth AI Teleprompter (M06) & Cyber Companion Activity (M07)
// ============================================================================

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeleprompterScriptPayload {
    pub script: String,
    pub context_notes: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TeleprompterAssistMode {
    AnswerPoints,
    MeetingSummary,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeleprompterAssistProgress {
    pub run_id: String,
    pub mode: TeleprompterAssistMode,
    pub status: SkillExecutionStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stream_chunk: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shelf_item: Option<ShelfItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeleprompterAssistResponse {
    pub run_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TeleprompterToggleSource {
    Shortcut,
    Tray,
    Meeting,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeleprompterTogglePayload {
    pub source: TeleprompterToggleSource,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CompanionActivityLevel {
    Idle,
    Active,
    Flow,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionActivityEvent {
    pub level: CompanionActivityLevel,
    pub continuous_active_mins: u32,
    pub hydrate_suggested: bool,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomCompanionItem {
    pub id: String,
    pub name: String,
    pub idle_image_data_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sing_open_image_data_url: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveCustomCompanionPayload {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub idle_image_data_url: String,
    #[serde(default)]
    pub sing_open_image_data_url: Option<String>,
}

// ============================================================================
// 6.2 System Telemetry HUD (M08), Clipboard (M09) & Global AI Quick Ask (M12)
// ============================================================================

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemMetrics {
    pub cpu_percent: f64,
    pub mem_percent: f64,
    pub net_down_kbps: f64,
    pub net_up_kbps: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub volume_percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_muted: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub battery_percent: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_charging: Option<bool>,
    pub updated_at: i64,
}

impl Default for SystemMetrics {
    fn default() -> Self {
        Self {
            cpu_percent: 0.0,
            mem_percent: 0.0,
            net_down_kbps: 0.0,
            net_up_kbps: 0.0,
            volume_percent: None,
            is_muted: None,
            battery_percent: None,
            is_charging: None,
            updated_at: now_millis(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClipboardItemKind {
    Text,
    Image,
    Url,
    Color,
}

impl ClipboardItemKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Image => "image",
            Self::Url => "url",
            Self::Color => "color",
        }
    }

    pub fn from_db_str(s: &str) -> Self {
        match s {
            "image" => Self::Image,
            "url" => Self::Url,
            "color" => Self::Color,
            _ => Self::Text,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardItem {
    pub id: String,
    pub kind: ClipboardItemKind,
    pub preview: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub full_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumb_base64: Option<String>,
    pub pinned: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickAskRequest {
    pub prompt: String,
    #[serde(default)]
    pub include_clipboard: Option<bool>,
    #[serde(default)]
    pub clipboard_text: Option<String>,
    #[serde(default)]
    pub context_app: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickAskProgress {
    pub run_id: String,
    pub status: SkillExecutionStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stream_chunk: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickAskResponse {
    pub run_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QuickAskToggleSource {
    Shortcut,
    Tray,
    ContextAction,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickAskTogglePayload {
    pub source: QuickAskToggleSource,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prefill_prompt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub include_clipboard: Option<bool>,
}

// ============================================================================
// 6.3 AI Notification Guard (M13) & Skill Workshop / Daily Stats (M14)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GuardMessagePriority {
    Urgent,
    Folded,
}

impl GuardMessagePriority {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Urgent => "urgent",
            Self::Folded => "folded",
        }
    }

    pub fn from_db_str(s: &str) -> Self {
        match s {
            "urgent" => Self::Urgent,
            _ => Self::Folded,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuardMessage {
    pub id: String,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sender: Option<String>,
    pub title: String,
    pub body: String,
    pub summary: String,
    pub priority: GuardMessagePriority,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matched_keyword: Option<String>,
    pub read: bool,
    pub created_at: i64,
}

impl GuardMessage {
    /// Derives a compact one-sentence summary for list rendering and notifications.
    /// Collapses whitespace, prefers the title over the body, stops at the first sentence
    /// terminator, and caps the result at 44 characters (plus an ellipsis).
    pub fn derive_summary(title: &str, body: &str) -> String {
        fn collapse_whitespace(raw: &str) -> String {
            raw.split_whitespace().collect::<Vec<_>>().join(" ")
        }

        let title_norm = collapse_whitespace(title);
        let body_norm = collapse_whitespace(body);
        let source = if !title_norm.is_empty() {
            title_norm
        } else if !body_norm.is_empty() {
            body_norm
        } else {
            return "新消息".to_string();
        };

        let first_sentence = source
            .char_indices()
            .find(|(_, ch)| matches!(ch, '。' | '！' | '？' | '!' | '?' | '；' | ';' | '\n'))
            .map(|(idx, _)| source[..idx].trim().to_string())
            .filter(|sentence| !sentence.is_empty())
            .unwrap_or(source);

        if first_sentence.chars().count() > 44 {
            let mut truncated: String = first_sentence.chars().take(44).collect();
            truncated.push('…');
            truncated
        } else {
            first_sentence
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GuardSettings {
    pub enabled: bool,
    pub urgent_keywords: Vec<String>,
    pub muted_sources: Vec<String>,
    #[serde(default = "default_auto_summarize_count")]
    pub auto_summarize_count: u32,
}

fn default_auto_summarize_count() -> u32 {
    5
}

impl Default for GuardSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            urgent_keywords: vec![
                "紧急".to_string(),
                "线上故障".to_string(),
                "崩溃".to_string(),
                "P0".to_string(),
                "老板".to_string(),
                "审批".to_string(),
                "宕机".to_string(),
            ],
            muted_sources: Vec::new(),
            auto_summarize_count: 5,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartialGuardSettings {
    pub enabled: Option<bool>,
    pub urgent_keywords: Option<Vec<String>>,
    pub muted_sources: Option<Vec<String>>,
    pub auto_summarize_count: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FullscreenState {
    pub hidden: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuardSummaryProgress {
    pub run_id: String,
    pub status: SkillExecutionStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stream_chunk: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuardSummaryResponse {
    pub run_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuardIngestPayload {
    pub source: String,
    #[serde(default)]
    pub sender: Option<String>,
    pub title: String,
    pub body: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GuardListenerAccessStatus {
    Allowed,
    Denied,
    Unspecified,
    Unsupported,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuardListenerStatus {
    pub supported: bool,
    pub access_status: GuardListenerAccessStatus,
    pub enabled: bool,
    pub captured_count: usize,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillExportResult {
    pub skill_id: String,
    pub share_code: String,
    pub json_pretty: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillImportResult {
    pub manifest: SkillManifest,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub renamed_from: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyStatsSummary {
    pub skill_runs_today: u64,
    pub approvals_handled_today: u64,
    pub folded_messages_today: u64,
    pub urgent_alerts_today: u64,
    pub custom_skill_count: u64,
    pub shelf_item_count: u64,
    pub clipboard_item_count: u64,
}

// ============================================================================
// 6.4 Quick Memo & Meeting Notes / Dual-Engine STT (M15 / M16)
// ============================================================================

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoItem {
    pub id: String,
    pub title: String,
    pub content: String,
    pub pinned: bool,
    pub completed: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum SttMode {
    #[default]
    Cloud,
    Local,
}

impl SttMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Cloud => "cloud",
            Self::Local => "local",
        }
    }

    pub fn from_db_str(s: &str) -> Self {
        match s {
            "local" => Self::Local,
            _ => Self::Cloud,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum MeetingAudioSource {
    #[default]
    SystemAndMic,
    MicOnly,
    SystemOnly,
}

impl MeetingAudioSource {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::SystemAndMic => "system_and_mic",
            Self::MicOnly => "mic_only",
            Self::SystemOnly => "system_only",
        }
    }

    pub fn from_db_str(s: &str) -> Self {
        match s {
            "mic_only" => Self::MicOnly,
            "system_only" => Self::SystemOnly,
            _ => Self::SystemAndMic,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SttSettings {
    pub mode: SttMode,
    pub audio_source: MeetingAudioSource,
    pub cloud_base_url: String,
    pub cloud_model: String,
    pub language: String,
    pub local_model_id: String,
    #[serde(default)]
    pub has_cloud_api_key: bool,
}

impl Default for SttSettings {
    fn default() -> Self {
        Self {
            mode: SttMode::Cloud,
            audio_source: MeetingAudioSource::SystemAndMic,
            cloud_base_url: String::new(),
            cloud_model: "whisper-1".to_string(),
            language: "zh".to_string(),
            local_model_id: "whisper-base".to_string(),
            has_cloud_api_key: false,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PartialSttSettings {
    pub mode: Option<SttMode>,
    pub audio_source: Option<MeetingAudioSource>,
    pub cloud_base_url: Option<String>,
    pub cloud_model: Option<String>,
    pub language: Option<String>,
    pub local_model_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineModelStatus {
    pub model_id: String,
    pub name: String,
    pub size_mb: u64,
    pub installed: bool,
    pub downloading: bool,
    pub progress: f64,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MeetingNoteStatus {
    Recording,
    Transcribing,
    Summarizing,
    Completed,
    Failed,
}

impl MeetingNoteStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Recording => "recording",
            Self::Transcribing => "transcribing",
            Self::Summarizing => "summarizing",
            Self::Completed => "completed",
            Self::Failed => "failed",
        }
    }

    pub fn from_db_str(s: &str) -> Self {
        match s {
            "recording" => Self::Recording,
            "transcribing" => Self::Transcribing,
            "summarizing" => Self::Summarizing,
            "failed" => Self::Failed,
            _ => Self::Completed,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingNote {
    pub id: String,
    pub title: String,
    pub audio_source: MeetingAudioSource,
    pub stt_mode: SttMode,
    pub duration_sec: u64,
    pub transcript: String,
    pub summary_markdown: String,
    pub status: MeetingNoteStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingRecorderState {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_note_id: Option<String>,
    pub is_recording: bool,
    pub is_paused: bool,
    pub elapsed_sec: u64,
    pub audio_level: f32,
    pub audio_source: MeetingAudioSource,
    pub stt_mode: SttMode,
    pub live_transcript: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_text: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingTranscriptUpdatedPayload {
    pub note_id: String,
    pub transcript: String,
    pub latest_chunk: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingSummaryProgress {
    pub note_id: String,
    pub status: SkillExecutionStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stream_chunk: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary_markdown: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingSummarizeResponse {
    pub note_id: String,
}

// ============================================================================
// 6.5 Auto-Updater via GitHub Releases (M17)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UpdateStatus {
    Idle,
    Checking,
    Available,
    UpToDate,
    Downloading,
    Verifying,
    Installing,
    Error,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_name: String,
    pub release_notes: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub published_at: Option<String>,
    pub release_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset_size_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub download_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownloadProgress {
    pub status: UpdateStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest_version: Option<String>,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub progress: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl Default for UpdateDownloadProgress {
    fn default() -> Self {
        Self {
            status: UpdateStatus::Idle,
            latest_version: None,
            downloaded_bytes: 0,
            total_bytes: 0,
            progress: 0.0,
            message: None,
            error: None,
        }
    }
}

// ============================================================================
// 7. Application Settings (No Plaintext Secrets — API Keys Live in Keyring)
// ============================================================================

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LlmProviderSettings {
    pub base_url: String,
    pub default_model: String,
    pub vision_model: String,
    #[serde(default)]
    pub has_api_key: bool,
}

impl Default for LlmProviderSettings {
    fn default() -> Self {
        Self {
            base_url: "https://api.openai.com/v1".to_string(),
            default_model: "gpt-4o-mini".to_string(),
            vision_model: "gpt-4o".to_string(),
            has_api_key: false,
        }
    }
}

fn default_layout_true() -> bool {
    true
}

fn default_dock_position_ratio() -> f64 {
    0.5
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IslandLayoutSettings {
    pub display_index: usize,
    pub top_offset_px: i32,
    #[serde(default)]
    pub dock_edge: DockEdge,
    #[serde(default = "default_dock_position_ratio")]
    pub dock_position_ratio: f64,
    #[serde(default)]
    pub side_auto_retract: bool,
    pub auto_hide_in_fullscreen: bool,
    pub fullscreen_whitelist: Vec<String>,
    pub show_lyrics: bool,
    pub companion_preset: String,
    #[serde(default)]
    pub singing_praise_sound: bool,
    #[serde(default = "default_layout_true")]
    pub click_to_expand: bool,
}

impl Default for IslandLayoutSettings {
    fn default() -> Self {
        Self {
            display_index: 0,
            top_offset_px: 6,
            dock_edge: DockEdge::Top,
            dock_position_ratio: default_dock_position_ratio(),
            side_auto_retract: false,
            auto_hide_in_fullscreen: true,
            fullscreen_whitelist: vec![
                "Code.exe".to_string(),
                "Cursor.exe".to_string(),
                "WindowsTerminal.exe".to_string(),
            ],
            show_lyrics: true,
            companion_preset: "cat".to_string(),
            singing_praise_sound: false,
            click_to_expand: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TeleprompterSettings {
    pub exclude_from_capture: bool,
    pub auto_prompt_on_meeting: bool,
    pub font_size_px: u32,
    pub opacity: f32,
    pub scroll_speed: f32,
}

impl Default for TeleprompterSettings {
    fn default() -> Self {
        Self {
            exclude_from_capture: true,
            auto_prompt_on_meeting: true,
            font_size_px: 18,
            opacity: 0.92,
            scroll_speed: 1.0,
        }
    }
}

pub fn default_teleprompter_shortcut() -> String {
    "Alt+Shift+T".to_string()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CalendarSettings {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub ics_url: String,
    #[serde(default = "default_calendar_refresh_minutes")]
    pub refresh_minutes: u32,
}

fn default_calendar_refresh_minutes() -> u32 {
    15
}

impl Default for CalendarSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            ics_url: String::new(),
            refresh_minutes: 15,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PartialCalendarSettings {
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub ics_url: Option<String>,
    #[serde(default)]
    pub refresh_minutes: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEvent {
    pub id: String,
    pub title: String,
    pub start_at: i64,
    pub end_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub join_url: Option<String>,
    pub all_day: bool,
}

fn default_worklife_true() -> bool {
    true
}

fn default_work_start() -> String {
    "09:00".to_string()
}

fn default_work_end() -> String {
    "18:00".to_string()
}

fn default_lunch_start() -> String {
    "12:00".to_string()
}

fn default_lunch_end() -> String {
    "13:30".to_string()
}

fn default_work_days() -> Vec<u8> {
    vec![1, 2, 3, 4, 5]
}

fn default_monthly_salary() -> f64 {
    10_000.0
}

pub fn default_wooden_fish_shortcut() -> String {
    "Alt+Shift+M".to_string()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WorkLifeSettings {
    #[serde(default = "default_worklife_true")]
    pub enabled: bool,
    #[serde(default = "default_work_start")]
    pub work_start: String,
    #[serde(default = "default_work_end")]
    pub work_end: String,
    #[serde(default = "default_worklife_true")]
    pub lunch_break_enabled: bool,
    #[serde(default = "default_lunch_start")]
    pub lunch_start: String,
    #[serde(default = "default_lunch_end")]
    pub lunch_end: String,
    #[serde(default = "default_work_days")]
    pub work_days: Vec<u8>,
    #[serde(default = "default_monthly_salary")]
    pub monthly_salary: f64,
    #[serde(default = "default_worklife_true")]
    pub show_earnings: bool,
    #[serde(default = "default_worklife_true")]
    pub hide_in_meeting_or_share: bool,
    #[serde(default = "default_worklife_true")]
    pub wooden_fish_sound: bool,
    #[serde(default = "default_wooden_fish_shortcut")]
    pub wooden_fish_shortcut: String,
    #[serde(default)]
    pub wooden_fish_count: u64,
}

impl Default for WorkLifeSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            work_start: default_work_start(),
            work_end: default_work_end(),
            lunch_break_enabled: true,
            lunch_start: default_lunch_start(),
            lunch_end: default_lunch_end(),
            work_days: default_work_days(),
            monthly_salary: default_monthly_salary(),
            show_earnings: true,
            hide_in_meeting_or_share: true,
            wooden_fish_sound: true,
            wooden_fish_shortcut: default_wooden_fish_shortcut(),
            wooden_fish_count: 0,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PartialWorkLifeSettings {
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub work_start: Option<String>,
    #[serde(default)]
    pub work_end: Option<String>,
    #[serde(default)]
    pub lunch_break_enabled: Option<bool>,
    #[serde(default)]
    pub lunch_start: Option<String>,
    #[serde(default)]
    pub lunch_end: Option<String>,
    #[serde(default)]
    pub work_days: Option<Vec<u8>>,
    #[serde(default)]
    pub monthly_salary: Option<f64>,
    #[serde(default)]
    pub show_earnings: Option<bool>,
    #[serde(default)]
    pub hide_in_meeting_or_share: Option<bool>,
    #[serde(default)]
    pub wooden_fish_sound: Option<bool>,
    #[serde(default)]
    pub wooden_fish_shortcut: Option<String>,
    #[serde(default)]
    pub wooden_fish_count: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WoodenFishTapResult {
    pub count: u64,
    pub phrase: String,
    pub tapped_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub launch_at_startup: bool,
    pub locale: String,
    pub toggle_shortcut: String,
    pub quick_ask_shortcut: String,
    #[serde(default = "default_teleprompter_shortcut")]
    pub teleprompter_shortcut: String,
    pub mcp_port: u16,
    pub llm: LlmProviderSettings,
    pub layout: IslandLayoutSettings,
    pub teleprompter: TeleprompterSettings,
    #[serde(default)]
    pub guard: GuardSettings,
    #[serde(default)]
    pub calendar: CalendarSettings,
    #[serde(default)]
    pub stt: SttSettings,
    #[serde(default)]
    pub worklife: WorkLifeSettings,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            launch_at_startup: false,
            locale: "zh-CN".to_string(),
            toggle_shortcut: "Alt+Space".to_string(),
            quick_ask_shortcut: "Alt+Shift+Space".to_string(),
            teleprompter_shortcut: default_teleprompter_shortcut(),
            mcp_port: 37421,
            llm: LlmProviderSettings::default(),
            layout: IslandLayoutSettings::default(),
            teleprompter: TeleprompterSettings::default(),
            guard: GuardSettings::default(),
            calendar: CalendarSettings::default(),
            stt: SttSettings::default(),
            worklife: WorkLifeSettings::default(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartialLlmProviderSettings {
    pub base_url: Option<String>,
    pub default_model: Option<String>,
    pub vision_model: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartialIslandLayoutSettings {
    pub display_index: Option<usize>,
    pub top_offset_px: Option<i32>,
    pub dock_edge: Option<DockEdge>,
    pub dock_position_ratio: Option<f64>,
    pub side_auto_retract: Option<bool>,
    pub auto_hide_in_fullscreen: Option<bool>,
    pub fullscreen_whitelist: Option<Vec<String>>,
    pub show_lyrics: Option<bool>,
    pub companion_preset: Option<String>,
    pub singing_praise_sound: Option<bool>,
    pub click_to_expand: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartialTeleprompterSettings {
    pub exclude_from_capture: Option<bool>,
    pub auto_prompt_on_meeting: Option<bool>,
    pub font_size_px: Option<u32>,
    pub opacity: Option<f32>,
    pub scroll_speed: Option<f32>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartialAppSettings {
    pub launch_at_startup: Option<bool>,
    pub locale: Option<String>,
    pub toggle_shortcut: Option<String>,
    pub quick_ask_shortcut: Option<String>,
    pub teleprompter_shortcut: Option<String>,
    pub mcp_port: Option<u16>,
    pub llm: Option<PartialLlmProviderSettings>,
    pub layout: Option<PartialIslandLayoutSettings>,
    pub teleprompter: Option<PartialTeleprompterSettings>,
    pub guard: Option<PartialGuardSettings>,
    pub calendar: Option<PartialCalendarSettings>,
    pub stt: Option<PartialSttSettings>,
    pub worklife: Option<PartialWorkLifeSettings>,
}

impl AppSettings {
    pub fn apply_patch(&mut self, patch: PartialAppSettings) {
        if let Some(v) = patch.launch_at_startup {
            self.launch_at_startup = v;
        }
        if let Some(v) = patch.locale {
            self.locale = v;
        }
        if let Some(v) = patch.toggle_shortcut {
            self.toggle_shortcut = v;
        }
        if let Some(v) = patch.quick_ask_shortcut {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                self.quick_ask_shortcut = trimmed.to_string();
            }
        }
        if let Some(v) = patch.teleprompter_shortcut {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                self.teleprompter_shortcut = trimmed.to_string();
            }
        }
        if let Some(v) = patch.mcp_port {
            if v >= 1024 {
                self.mcp_port = v;
            }
        }
        if let Some(llm) = patch.llm {
            if let Some(v) = llm.base_url {
                self.llm.base_url = v;
            }
            if let Some(v) = llm.default_model {
                self.llm.default_model = v;
            }
            if let Some(v) = llm.vision_model {
                self.llm.vision_model = v;
            }
        }
        if let Some(layout) = patch.layout {
            if let Some(v) = layout.display_index {
                self.layout.display_index = v;
            }
            if let Some(v) = layout.top_offset_px {
                self.layout.top_offset_px = v.clamp(0, 64);
            }
            if let Some(v) = layout.dock_edge {
                self.layout.dock_edge = v;
            }
            if let Some(v) = layout.dock_position_ratio {
                if v.is_finite() {
                    self.layout.dock_position_ratio = v.clamp(0.0, 1.0);
                }
            }
            if let Some(v) = layout.side_auto_retract {
                self.layout.side_auto_retract = v;
            }
            if let Some(v) = layout.auto_hide_in_fullscreen {
                self.layout.auto_hide_in_fullscreen = v;
            }
            if let Some(v) = layout.fullscreen_whitelist {
                self.layout.fullscreen_whitelist = v;
            }
            if let Some(v) = layout.show_lyrics {
                self.layout.show_lyrics = v;
            }
            if let Some(v) = layout.companion_preset {
                self.layout.companion_preset = v;
            }
            if let Some(v) = layout.singing_praise_sound {
                self.layout.singing_praise_sound = v;
            }
            if let Some(v) = layout.click_to_expand {
                self.layout.click_to_expand = v;
            }
        }
        if let Some(tp) = patch.teleprompter {
            if let Some(v) = tp.exclude_from_capture {
                self.teleprompter.exclude_from_capture = v;
            }
            if let Some(v) = tp.auto_prompt_on_meeting {
                self.teleprompter.auto_prompt_on_meeting = v;
            }
            if let Some(v) = tp.font_size_px {
                self.teleprompter.font_size_px = v.clamp(12, 42);
            }
            if let Some(v) = tp.opacity {
                self.teleprompter.opacity = v.clamp(0.2, 1.0);
            }
            if let Some(v) = tp.scroll_speed {
                self.teleprompter.scroll_speed = v.clamp(0.2, 5.0);
            }
        }
        if let Some(g) = patch.guard {
            if let Some(v) = g.enabled {
                self.guard.enabled = v;
            }
            if let Some(v) = g.urgent_keywords {
                self.guard.urgent_keywords = v
                    .into_iter()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
            }
            if let Some(v) = g.muted_sources {
                self.guard.muted_sources = v
                    .into_iter()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
            }
            if let Some(v) = g.auto_summarize_count {
                self.guard.auto_summarize_count = v.clamp(1, 50);
            }
        }
        if let Some(cal) = patch.calendar {
            if let Some(v) = cal.enabled {
                self.calendar.enabled = v;
            }
            if let Some(v) = cal.ics_url {
                self.calendar.ics_url = v.trim().to_string();
            }
            if let Some(v) = cal.refresh_minutes {
                self.calendar.refresh_minutes = v.clamp(5, 120);
            }
        }
        if let Some(stt) = patch.stt {
            if let Some(v) = stt.mode {
                self.stt.mode = v;
            }
            if let Some(v) = stt.audio_source {
                self.stt.audio_source = v;
            }
            if let Some(v) = stt.cloud_base_url {
                self.stt.cloud_base_url = v.trim().to_string();
            }
            if let Some(v) = stt.cloud_model {
                let trimmed = v.trim();
                if !trimmed.is_empty() {
                    self.stt.cloud_model = trimmed.to_string();
                }
            }
            if let Some(v) = stt.language {
                self.stt.language = v.trim().to_string();
            }
            if let Some(v) = stt.local_model_id {
                let trimmed = v.trim();
                if !trimmed.is_empty() {
                    self.stt.local_model_id = trimmed.to_string();
                }
            }
        }
        if let Some(wl) = patch.worklife {
            if let Some(v) = wl.enabled {
                self.worklife.enabled = v;
            }
            apply_hhmm(&mut self.worklife.work_start, wl.work_start);
            apply_hhmm(&mut self.worklife.work_end, wl.work_end);
            if let Some(v) = wl.lunch_break_enabled {
                self.worklife.lunch_break_enabled = v;
            }
            apply_hhmm(&mut self.worklife.lunch_start, wl.lunch_start);
            apply_hhmm(&mut self.worklife.lunch_end, wl.lunch_end);
            if let Some(days) = wl.work_days {
                let mut sanitized: Vec<u8> =
                    days.into_iter().filter(|d| (1..=7).contains(d)).collect();
                sanitized.sort_unstable();
                sanitized.dedup();
                self.worklife.work_days = sanitized;
            }
            if let Some(salary) = wl.monthly_salary {
                if salary.is_finite() {
                    self.worklife.monthly_salary = salary.clamp(0.0, 10_000_000.0);
                }
            }
            if let Some(v) = wl.show_earnings {
                self.worklife.show_earnings = v;
            }
            if let Some(v) = wl.hide_in_meeting_or_share {
                self.worklife.hide_in_meeting_or_share = v;
            }
            if let Some(v) = wl.wooden_fish_sound {
                self.worklife.wooden_fish_sound = v;
            }
            if let Some(v) = wl.wooden_fish_shortcut {
                if let Some(valid) = sanitize_shortcut(&v) {
                    self.worklife.wooden_fish_shortcut = valid;
                }
            }
            if let Some(v) = wl.wooden_fish_count {
                self.worklife.wooden_fish_count = v;
            }
        }
    }
}

fn normalize_hhmm(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let (h_str, m_str) = trimmed.split_once(':')?;
    if !matches!(h_str.len(), 1 | 2) || m_str.len() != 2 {
        return None;
    }
    if !h_str.bytes().all(|b| b.is_ascii_digit()) || !m_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let hour: u8 = h_str.parse().ok()?;
    let minute: u8 = m_str.parse().ok()?;
    if hour > 23 || minute > 59 {
        return None;
    }
    Some(format!("{hour:02}:{minute:02}"))
}

fn apply_hhmm(target: &mut String, patch: Option<String>) {
    if let Some(raw) = patch {
        if let Some(hhmm) = normalize_hhmm(&raw) {
            *target = hhmm;
        }
    }
}

fn sanitize_shortcut(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 64 || trimmed.chars().any(char::is_control) {
        return None;
    }
    trimmed
        .parse::<tauri_plugin_global_shortcut::Shortcut>()
        .ok()?;
    Some(trimmed.to_string())
}

pub fn now_millis() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub fn today_start_millis() -> i64 {
    use chrono::TimeZone;
    let now_local = chrono::Local::now();
    let naive_midnight = now_local
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .unwrap_or_else(|| now_local.naive_local());
    chrono::Local
        .from_local_datetime(&naive_midnight)
        .earliest()
        .map(|dt| dt.timestamp_millis())
        .unwrap_or_else(|| now_millis() - 24 * 3600 * 1000)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn derive_summary_prefers_short_title() {
        assert_eq!(
            GuardMessage::derive_summary("核心网关告警", "检测到 P0 线上故障。请立即排查"),
            "核心网关告警"
        );
    }

    #[test]
    fn derive_summary_takes_first_sentence_of_body_with_collapsed_whitespace() {
        assert_eq!(
            GuardMessage::derive_summary(
                "   ",
                "  第一句话   有空格\n换行。第二句话不应出现"
            ),
            "第一句话 有空格 换行"
        );
        assert_eq!(
            GuardMessage::derive_summary("", "截止时间是明天！请确认"),
            "截止时间是明天"
        );
    }

    #[test]
    fn derive_summary_handles_empty_and_long_input() {
        assert_eq!(GuardMessage::derive_summary("", "  "), "新消息");

        let long_title = "很".repeat(60);
        let summary = GuardMessage::derive_summary(&long_title, "");
        assert_eq!(summary.chars().count(), 45);
        assert!(summary.ends_with('…'));
        assert!(summary.starts_with(&"很".repeat(44)));
    }

    #[test]
    fn legacy_settings_without_calendar_deserialize_to_defaults() {
        let mut value = serde_json::to_value(AppSettings::default()).unwrap();
        value
            .as_object_mut()
            .expect("settings object")
            .remove("calendar");

        let parsed: AppSettings = serde_json::from_value(value).unwrap();
        assert_eq!(parsed.calendar, CalendarSettings::default());
        assert!(!parsed.calendar.enabled);
        assert!(parsed.calendar.ics_url.is_empty());
        assert_eq!(parsed.calendar.refresh_minutes, 15);

        let empty: CalendarSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(empty, CalendarSettings::default());
    }

    #[test]
    fn legacy_settings_without_stt_deserialize_to_defaults() {
        let mut value = serde_json::to_value(AppSettings::default()).unwrap();
        value
            .as_object_mut()
            .expect("settings object")
            .remove("stt");

        let parsed: AppSettings = serde_json::from_value(value).unwrap();
        assert_eq!(parsed.stt, SttSettings::default());
        assert_eq!(parsed.stt.mode, SttMode::Cloud);
        assert_eq!(parsed.stt.audio_source, MeetingAudioSource::SystemAndMic);
        assert!(parsed.stt.cloud_base_url.is_empty());
        assert_eq!(parsed.stt.local_model_id, "whisper-base");

        let empty: SttSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(empty, SttSettings::default());
    }

    #[test]
    fn meeting_audio_source_system_only_roundtrip_and_db_str() {
        let json = serde_json::to_string(&MeetingAudioSource::SystemOnly).unwrap();
        assert_eq!(json, "\"system_only\"");

        let parsed: MeetingAudioSource = serde_json::from_str("\"system_only\"").unwrap();
        assert_eq!(parsed, MeetingAudioSource::SystemOnly);
        assert_eq!(MeetingAudioSource::SystemOnly.as_str(), "system_only");
        assert_eq!(
            MeetingAudioSource::from_db_str("system_only"),
            MeetingAudioSource::SystemOnly
        );
    }

    #[test]
    fn guard_settings_defaults_missing_auto_summarize_count() {        let raw = r#"{
            "enabled": true,
            "urgentKeywords": ["紧急"],
            "mutedSources": []
        }"#;
        let settings: GuardSettings = serde_json::from_str(raw).unwrap();
        assert_eq!(settings.auto_summarize_count, 5);

        let empty: GuardSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(empty, GuardSettings::default());

        let partial: GuardSettings = serde_json::from_str(r#"{"enabled":false}"#).unwrap();
        assert!(!partial.enabled);
        assert_eq!(partial.urgent_keywords, GuardSettings::default().urgent_keywords);
        assert_eq!(partial.auto_summarize_count, 5);
    }

    #[test]
    fn guard_message_always_serializes_summary() {
        let msg = GuardMessage {
            id: "id".to_string(),
            source: "飞书".to_string(),
            sender: None,
            title: "标题".to_string(),
            body: "正文".to_string(),
            summary: GuardMessage::derive_summary("标题", "正文"),
            priority: GuardMessagePriority::Urgent,
            matched_keyword: None,
            read: false,
            created_at: 1,
        };
        let value = serde_json::to_value(&msg).unwrap();
        assert_eq!(value.get("summary").and_then(|v| v.as_str()), Some("标题"));
    }

    #[test]
    fn legacy_settings_without_worklife_deserialize_to_defaults() {
        let mut value = serde_json::to_value(AppSettings::default()).unwrap();
        value
            .as_object_mut()
            .expect("settings object")
            .remove("worklife");

        let parsed: AppSettings = serde_json::from_value(value).unwrap();
        assert_eq!(parsed.worklife, WorkLifeSettings::default());
        assert!(parsed.worklife.enabled);
        assert_eq!(parsed.worklife.work_start, "09:00");
        assert_eq!(parsed.worklife.work_end, "18:00");
        assert!(parsed.worklife.lunch_break_enabled);
        assert_eq!(parsed.worklife.lunch_start, "12:00");
        assert_eq!(parsed.worklife.lunch_end, "13:30");
        assert_eq!(parsed.worklife.work_days, vec![1, 2, 3, 4, 5]);
        assert!((parsed.worklife.monthly_salary - 10_000.0).abs() < 1e-6);
        assert!(parsed.worklife.show_earnings);
        assert!(parsed.worklife.hide_in_meeting_or_share);
        assert!(parsed.worklife.wooden_fish_sound);
        assert_eq!(parsed.worklife.wooden_fish_shortcut, "Alt+Shift+M");
        assert_eq!(parsed.worklife.wooden_fish_count, 0);

        let empty: WorkLifeSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(empty, WorkLifeSettings::default());

        let partial: WorkLifeSettings = serde_json::from_str(r#"{"woodenFishCount": 7}"#).unwrap();
        assert_eq!(partial.wooden_fish_count, 7);
        assert!(partial.enabled);
        assert_eq!(partial.work_start, "09:00");
        assert_eq!(partial.wooden_fish_shortcut, "Alt+Shift+M");
    }

    #[test]
    fn worklife_patch_sanitizes_workdays_and_salary() {
        let mut settings = AppSettings::default();
        settings.apply_patch(PartialAppSettings {
            worklife: Some(PartialWorkLifeSettings {
                work_start: Some("9:30".to_string()),
                work_end: Some("25:99".to_string()),
                lunch_start: Some("invalid".to_string()),
                lunch_end: Some("14:00".to_string()),
                work_days: Some(vec![7, 3, 0, 1, 3, 8, 5, 1]),
                monthly_salary: Some(50_000_000.0),
                wooden_fish_shortcut: Some("  Alt+Shift+K  ".to_string()),
                ..Default::default()
            }),
            ..Default::default()
        });

        assert_eq!(settings.worklife.work_start, "09:30");
        assert_eq!(settings.worklife.work_end, "18:00");
        assert_eq!(settings.worklife.lunch_start, "12:00");
        assert_eq!(settings.worklife.lunch_end, "14:00");
        assert_eq!(settings.worklife.work_days, vec![1, 3, 5, 7]);
        assert!((settings.worklife.monthly_salary - 10_000_000.0).abs() < 1e-6);
        assert_eq!(settings.worklife.wooden_fish_shortcut, "Alt+Shift+K");

        // Negative, NaN salary and invalid shortcuts must be clamped/ignored safely.
        settings.apply_patch(PartialAppSettings {
            worklife: Some(PartialWorkLifeSettings {
                monthly_salary: Some(-100.0),
                wooden_fish_shortcut: Some("   ".to_string()),
                ..Default::default()
            }),
            ..Default::default()
        });
        assert!((settings.worklife.monthly_salary - 0.0).abs() < 1e-6);
        assert_eq!(settings.worklife.wooden_fish_shortcut, "Alt+Shift+K");

        settings.apply_patch(PartialAppSettings {
            worklife: Some(PartialWorkLifeSettings {
                monthly_salary: Some(f64::NAN),
                wooden_fish_shortcut: Some("not-a-valid-shortcut".to_string()),
                ..Default::default()
            }),
            ..Default::default()
        });
        assert!((settings.worklife.monthly_salary - 0.0).abs() < 1e-6);
        assert_eq!(settings.worklife.wooden_fish_shortcut, "Alt+Shift+K");
    }

    #[test]
    fn legacy_settings_with_missing_layout_llm_teleprompter_fields_deserialize_to_defaults() {
        let empty_llm: LlmProviderSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(empty_llm, LlmProviderSettings::default());
        let partial_llm: LlmProviderSettings =
            serde_json::from_str(r#"{"baseUrl":"https://custom.api/v1"}"#).unwrap();
        assert_eq!(partial_llm.base_url, "https://custom.api/v1");
        assert_eq!(
            partial_llm.default_model,
            LlmProviderSettings::default().default_model
        );
        assert_eq!(
            partial_llm.vision_model,
            LlmProviderSettings::default().vision_model
        );
        assert!(!partial_llm.has_api_key);

        let empty_layout: IslandLayoutSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(empty_layout, IslandLayoutSettings::default());
        let partial_layout: IslandLayoutSettings =
            serde_json::from_str(r#"{"displayIndex":1,"topOffsetPx":12}"#).unwrap();
        assert_eq!(partial_layout.display_index, 1);
        assert_eq!(partial_layout.top_offset_px, 12);
        assert!(partial_layout.show_lyrics);
        assert_eq!(partial_layout.companion_preset, "cat");
        assert_eq!(
            partial_layout.fullscreen_whitelist,
            IslandLayoutSettings::default().fullscreen_whitelist
        );

        let empty_tp: TeleprompterSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(empty_tp, TeleprompterSettings::default());
        let partial_tp: TeleprompterSettings = serde_json::from_str(r#"{"fontSizePx":24}"#).unwrap();
        assert_eq!(partial_tp.font_size_px, 24);
        assert!(partial_tp.exclude_from_capture);
        assert!(partial_tp.auto_prompt_on_meeting);
        assert!((partial_tp.opacity - 0.92).abs() < 1e-6);
        assert!((partial_tp.scroll_speed - 1.0).abs() < 1e-6);

        let legacy_app_json = r#"{
            "locale": "en-US",
            "llm": { "defaultModel": "deepseek-chat" },
            "layout": { "showLyrics": false },
            "teleprompter": { "opacity": 0.75 }
        }"#;
        let parsed: AppSettings = serde_json::from_str(legacy_app_json).unwrap();
        assert_eq!(parsed.locale, "en-US");
        assert_eq!(parsed.llm.default_model, "deepseek-chat");
        assert_eq!(parsed.llm.base_url, LlmProviderSettings::default().base_url);
        assert!(!parsed.layout.show_lyrics);
        assert_eq!(parsed.layout.companion_preset, "cat");
        assert!((parsed.teleprompter.opacity - 0.75).abs() < 1e-6);
        assert_eq!(parsed.teleprompter.font_size_px, 18);
        assert_eq!(
            parsed.teleprompter_shortcut,
            default_teleprompter_shortcut()
        );
    }

    #[test]
    fn singing_praise_sound_defaults_false_and_applies_patch() {
        let defaults = IslandLayoutSettings::default();
        assert!(!defaults.singing_praise_sound);

        let legacy: IslandLayoutSettings = serde_json::from_str(r#"{"companionPreset":"shiba"}"#).unwrap();
        assert_eq!(legacy.companion_preset, "shiba");
        assert!(!legacy.singing_praise_sound);

        let mut settings = AppSettings::default();
        assert!(!settings.layout.singing_praise_sound);

        settings.apply_patch(PartialAppSettings {
            layout: Some(PartialIslandLayoutSettings {
                companion_preset: Some("custom:pet-1".to_string()),
                singing_praise_sound: Some(true),
                ..Default::default()
            }),
            ..Default::default()
        });
        assert_eq!(settings.layout.companion_preset, "custom:pet-1");
        assert!(settings.layout.singing_praise_sound);

        let serialized = serde_json::to_value(&settings.layout).unwrap();
        assert_eq!(serialized["singingPraiseSound"], true);
        assert_eq!(serialized["companionPreset"], "custom:pet-1");
    }

    #[test]
    fn click_to_expand_defaults_true_and_applies_patch() {
        let defaults = IslandLayoutSettings::default();
        assert!(defaults.click_to_expand);

        let legacy: IslandLayoutSettings =
            serde_json::from_str(r#"{"companionPreset":"cat","showLyrics":true}"#).unwrap();
        assert!(legacy.click_to_expand);

        let mut settings = AppSettings::default();
        assert!(settings.layout.click_to_expand);

        settings.apply_patch(PartialAppSettings {
            layout: Some(PartialIslandLayoutSettings {
                click_to_expand: Some(false),
                ..Default::default()
            }),
            ..Default::default()
        });
        assert!(!settings.layout.click_to_expand);

        let serialized = serde_json::to_value(&settings.layout).unwrap();
        assert_eq!(serialized["clickToExpand"], false);
    }

    #[test]
    fn dock_layout_settings_migrate_cleanly_and_clamp_ratio() {
        let defaults = IslandLayoutSettings::default();
        assert_eq!(defaults.dock_edge, DockEdge::Top);
        assert!((defaults.dock_position_ratio - 0.5).abs() < 1e-9);
        assert!(!defaults.side_auto_retract);

        let legacy: IslandLayoutSettings =
            serde_json::from_str(r#"{"companionPreset":"cat","topOffsetPx":8}"#).unwrap();
        assert_eq!(legacy.dock_edge, DockEdge::Top);
        assert!((legacy.dock_position_ratio - 0.5).abs() < 1e-9);
        assert!(!legacy.side_auto_retract);

        let mut settings = AppSettings::default();
        settings.apply_patch(PartialAppSettings {
            layout: Some(PartialIslandLayoutSettings {
                dock_edge: Some(DockEdge::Left),
                dock_position_ratio: Some(1.8),
                side_auto_retract: Some(true),
                ..Default::default()
            }),
            ..Default::default()
        });
        assert_eq!(settings.layout.dock_edge, DockEdge::Left);
        assert!((settings.layout.dock_position_ratio - 1.0).abs() < 1e-9);
        assert!(settings.layout.side_auto_retract);

        // NaN / Inf must be rejected and preserve previous valid ratio.
        settings.apply_patch(PartialAppSettings {
            layout: Some(PartialIslandLayoutSettings {
                dock_position_ratio: Some(f64::NAN),
                ..Default::default()
            }),
            ..Default::default()
        });
        assert!((settings.layout.dock_position_ratio - 1.0).abs() < 1e-9);

        settings.apply_patch(PartialAppSettings {
            layout: Some(PartialIslandLayoutSettings {
                dock_edge: Some(DockEdge::Right),
                dock_position_ratio: Some(-0.4),
                ..Default::default()
            }),
            ..Default::default()
        });
        assert_eq!(settings.layout.dock_edge, DockEdge::Right);
        assert!((settings.layout.dock_position_ratio - 0.0).abs() < 1e-9);
    }
}
