#[cfg(test)]
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::Emitter;
use tracing::warn;

use crate::models::{
    AgentTaskState, AiToolQuotaStatus, AppSettings, ApprovalExpiredPayload, ApprovalRequest,
    AvDeviceState, CalendarEvent, ClipboardItem, CompanionActivityEvent, CustomCompanionItem,
    DragWakePayload, ForegroundContext, FullscreenState, GuardMessage, GuardSummaryProgress,
    HudEvent, IslandDragPreviewPayload, IslandNotificationPayload, MediaSnapshot,
    MeetingRecorderState, MeetingSummaryProgress, MeetingTranscriptUpdatedPayload,
    NativeDropPayload, OfflineModelStatus, QuickAskProgress, QuickAskTogglePayload,
    SkillExecutionResult, SkillManifest, SystemMetrics, TeleprompterAssistProgress,
    TeleprompterTogglePayload, UpdateDownloadProgress, WoodenFishTapResult,
};

pub const EVENT_DRAG_WAKE: &str = "island://drag-wake";
pub const EVENT_ISLAND_DRAG_PREVIEW: &str = "island://drag-preview";
pub const EVENT_NATIVE_DROP: &str = "island://native-drop";
pub const EVENT_ISLAND_NOTIFY: &str = "island://notify";
pub const EVENT_MEDIA_UPDATED: &str = "media://updated";
pub const EVENT_AGENT_TASK_UPDATED: &str = "agent://task-updated";
pub const EVENT_AGENT_APPROVAL_REQUESTED: &str = "agent://approval-requested";
pub const EVENT_AGENT_APPROVAL_EXPIRED: &str = "agent://approval-expired";
pub const EVENT_AGENT_QUOTAS_UPDATED: &str = "agent://quotas-updated";
pub const EVENT_SKILL_PROGRESS: &str = "skill://progress";
pub const EVENT_CONTEXT_CHANGED: &str = "context://changed";
pub const EVENT_DEVICE_AV_CHANGED: &str = "device://av-changed";
pub const EVENT_HUD_TRIGGERED: &str = "hud://triggered";
pub const EVENT_TELEPROMPTER_TOGGLE_REQUESTED: &str = "teleprompter://toggle-requested";
pub const EVENT_TELEPROMPTER_ASSIST_PROGRESS: &str = "teleprompter://assist-progress";
pub const EVENT_COMPANION_ACTIVITY: &str = "companion://activity";
pub const EVENT_COMPANION_CUSTOM_UPDATED: &str = "companion://custom-updated";
pub const EVENT_SYSTEM_METRICS: &str = "system://metrics";
pub const EVENT_CLIPBOARD_UPDATED: &str = "clipboard://updated";
pub const EVENT_QUICK_ASK_TOGGLE_REQUESTED: &str = "quick_ask://toggle-requested";
pub const EVENT_QUICK_ASK_PROGRESS: &str = "quick_ask://progress";
pub const EVENT_GUARD_MESSAGE_RECEIVED: &str = "guard://message-received";
pub const EVENT_GUARD_URGENT_ALERT: &str = "guard://urgent-alert";
pub const EVENT_GUARD_SUMMARY_PROGRESS: &str = "guard://summary-progress";
pub const EVENT_SKILLS_UPDATED: &str = "skills://updated";
pub const EVENT_FULLSCREEN_CHANGED: &str = "island://fullscreen-changed";
pub const EVENT_SETTINGS_UPDATED: &str = "island://settings-updated";
pub const EVENT_CALENDAR_UPDATED: &str = "calendar://updated";
pub const EVENT_MEETING_STATE_UPDATED: &str = "meeting://state-updated";
pub const EVENT_MEETING_TRANSCRIPT_UPDATED: &str = "meeting://transcript-updated";
pub const EVENT_MEETING_SUMMARY_PROGRESS: &str = "meeting://summary-progress";
pub const EVENT_MEETING_MODEL_DOWNLOAD_PROGRESS: &str = "meeting://model-download-progress";
pub const EVENT_UPDATER_PROGRESS: &str = "updater://progress";
pub const EVENT_WOODEN_FISH_TAPPED: &str = "worklife://wooden-fish-tapped";

#[cfg(test)]
pub type MemoryEventLog = Arc<Mutex<Vec<(String, serde_json::Value)>>>;

#[derive(Clone)]
pub enum EventBus {
    Tauri(tauri::AppHandle),
    #[cfg(test)]
    Memory(MemoryEventLog),
}

impl EventBus {
    pub fn from_app(app: tauri::AppHandle) -> Self {
        Self::Tauri(app)
    }

    #[cfg(test)]
    pub fn memory() -> (Self, MemoryEventLog) {
        let log = Arc::new(Mutex::new(Vec::new()));
        (Self::Memory(Arc::clone(&log)), log)
    }

    pub fn emit_raw<T: Serialize + Clone>(&self, event_name: &str, payload: T) {
        match self {
            Self::Tauri(app) => {
                if let Err(err) = app.emit(event_name, payload) {
                    warn!(event = event_name, error = %err, "Failed to emit Tauri event");
                }
            }
            #[cfg(test)]
            Self::Memory(buf) => {
                if let Ok(val) = serde_json::to_value(payload) {
                    if let Ok(mut guard) = buf.lock() {
                        guard.push((event_name.to_string(), val));
                    }
                }
            }
        }
    }

    pub fn emit_drag_wake(&self, payload: DragWakePayload) {
        self.emit_raw(EVENT_DRAG_WAKE, payload);
    }

    pub fn emit_island_drag_preview(&self, payload: IslandDragPreviewPayload) {
        self.emit_raw(EVENT_ISLAND_DRAG_PREVIEW, payload);
    }

    pub fn emit_native_drop(&self, payload: NativeDropPayload) {
        self.emit_raw(EVENT_NATIVE_DROP, payload);
    }

    pub fn emit_notify(&self, payload: IslandNotificationPayload) {
        self.emit_raw(EVENT_ISLAND_NOTIFY, payload);
    }

    pub fn emit_media_updated(&self, payload: Option<MediaSnapshot>) {
        self.emit_raw(EVENT_MEDIA_UPDATED, payload);
    }

    pub fn emit_agent_task_updated(&self, payload: AgentTaskState) {
        self.emit_raw(EVENT_AGENT_TASK_UPDATED, payload);
    }

    pub fn emit_approval_requested(&self, payload: ApprovalRequest) {
        self.emit_raw(EVENT_AGENT_APPROVAL_REQUESTED, payload);
    }

    pub fn emit_approval_expired(&self, payload: ApprovalExpiredPayload) {
        self.emit_raw(EVENT_AGENT_APPROVAL_EXPIRED, payload);
    }

    pub fn emit_agent_quotas_updated(&self, payload: Vec<AiToolQuotaStatus>) {
        self.emit_raw(EVENT_AGENT_QUOTAS_UPDATED, payload);
    }

    pub fn emit_skill_progress(&self, payload: SkillExecutionResult) {
        self.emit_raw(EVENT_SKILL_PROGRESS, payload);
    }

    #[allow(dead_code)]
    pub fn emit_context_changed(&self, payload: ForegroundContext) {
        self.emit_raw(EVENT_CONTEXT_CHANGED, payload);
    }

    #[allow(dead_code)]
    pub fn emit_device_av_changed(&self, payload: AvDeviceState) {
        self.emit_raw(EVENT_DEVICE_AV_CHANGED, payload);
    }

    pub fn emit_hud_triggered(&self, payload: HudEvent) {
        self.emit_raw(EVENT_HUD_TRIGGERED, payload);
    }

    pub fn emit_teleprompter_toggle(&self, payload: TeleprompterTogglePayload) {
        self.emit_raw(EVENT_TELEPROMPTER_TOGGLE_REQUESTED, payload);
    }

    pub fn emit_teleprompter_assist_progress(&self, payload: TeleprompterAssistProgress) {
        self.emit_raw(EVENT_TELEPROMPTER_ASSIST_PROGRESS, payload);
    }

    pub fn emit_companion_activity(&self, payload: CompanionActivityEvent) {
        self.emit_raw(EVENT_COMPANION_ACTIVITY, payload);
    }

    pub fn emit_companion_custom_updated(&self, payload: &[CustomCompanionItem]) {
        self.emit_raw(EVENT_COMPANION_CUSTOM_UPDATED, payload.to_vec());
    }

    pub fn emit_system_metrics(&self, payload: SystemMetrics) {
        self.emit_raw(EVENT_SYSTEM_METRICS, payload);
    }

    pub fn emit_clipboard_updated(&self, payload: ClipboardItem) {
        self.emit_raw(EVENT_CLIPBOARD_UPDATED, payload);
    }

    pub fn emit_quick_ask_toggle(&self, payload: QuickAskTogglePayload) {
        self.emit_raw(EVENT_QUICK_ASK_TOGGLE_REQUESTED, payload);
    }

    pub fn emit_quick_ask_progress(&self, payload: QuickAskProgress) {
        self.emit_raw(EVENT_QUICK_ASK_PROGRESS, payload);
    }

    pub fn emit_guard_message_received(&self, payload: GuardMessage) {
        self.emit_raw(EVENT_GUARD_MESSAGE_RECEIVED, payload);
    }

    pub fn emit_guard_urgent_alert(&self, payload: GuardMessage) {
        self.emit_raw(EVENT_GUARD_URGENT_ALERT, payload);
    }

    pub fn emit_guard_summary_progress(&self, payload: GuardSummaryProgress) {
        self.emit_raw(EVENT_GUARD_SUMMARY_PROGRESS, payload);
    }

    pub fn emit_skills_updated(&self, payload: Vec<SkillManifest>) {
        self.emit_raw(EVENT_SKILLS_UPDATED, payload);
    }

    pub fn emit_fullscreen_changed(&self, payload: FullscreenState) {
        self.emit_raw(EVENT_FULLSCREEN_CHANGED, payload);
    }

    pub fn emit_calendar_updated(&self, payload: Option<CalendarEvent>) {
        self.emit_raw(EVENT_CALENDAR_UPDATED, payload);
    }

    pub fn emit_meeting_state_updated(&self, payload: MeetingRecorderState) {
        self.emit_raw(EVENT_MEETING_STATE_UPDATED, payload);
    }

    pub fn emit_meeting_transcript_updated(&self, payload: MeetingTranscriptUpdatedPayload) {
        self.emit_raw(EVENT_MEETING_TRANSCRIPT_UPDATED, payload);
    }

    pub fn emit_meeting_summary_progress(&self, payload: MeetingSummaryProgress) {
        self.emit_raw(EVENT_MEETING_SUMMARY_PROGRESS, payload);
    }

    pub fn emit_meeting_model_download_progress(&self, payload: OfflineModelStatus) {
        self.emit_raw(EVENT_MEETING_MODEL_DOWNLOAD_PROGRESS, payload);
    }

    pub fn emit_updater_progress(&self, payload: UpdateDownloadProgress) {
        self.emit_raw(EVENT_UPDATER_PROGRESS, payload);
    }

    pub fn emit_wooden_fish_tapped(&self, payload: WoodenFishTapResult) {
        self.emit_raw(EVENT_WOODEN_FISH_TAPPED, payload);
    }

    pub fn emit_settings_updated(&self, payload: &AppSettings) {
        self.emit_raw(EVENT_SETTINGS_UPDATED, payload.clone());
    }
}
