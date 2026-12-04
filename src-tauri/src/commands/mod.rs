use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine};
use rand::seq::SliceRandom;
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tracing::{info, warn};

use crate::models::{
    now_millis, today_start_millis, AgentTaskState, AiToolQuotaStatus, AppSettings,
    ApprovalDecision, AvDeviceState, CalendarEvent, ClipboardItem, CustomCompanionItem,
    DailyStatsSummary, DisplayMetrics, DockEdge, ForegroundContext, GuardIngestPayload,
    GuardListenerStatus, GuardMessage, GuardMessagePriority, GuardSummaryResponse, HitRect,
    HookInstallResult,
    HookInstallStatus, McpConnectionInfo, MediaCommand, MediaControlAction, MediaSnapshot,
    MeetingAudioSource, MeetingNote, MeetingRecorderState, MeetingSummarizeResponse, MemoItem,
    OfflineModelStatus, PartialAppSettings, QuickAskRequest, QuickAskResponse,
    SaveCustomCompanionPayload, ShelfItem, SkillExecuteResponse, SkillExportResult,
    SkillImportResult, SkillManifest, SttMode, SystemMetrics, TeleprompterAssistMode,
    TeleprompterAssistResponse, TeleprompterScriptPayload, UpdateDownloadProgress, UpdateInfo,
    WoodenFishTapResult,
};
use crate::state::AppState;

fn island_window(app: &AppHandle) -> Result<tauri::WebviewWindow, String> {
    app.get_webview_window("island")
        .ok_or_else(|| "Main 'island' window not found".to_string())
}

// ============================================================================
// Window, Geometry & Hit-Testing
// ============================================================================

#[tauri::command]
pub fn sync_hit_rects(rects: Vec<HitRect>, state: State<'_, AppState>) {
    state.hit_test.update_rects(rects);
}

#[tauri::command]
pub fn set_island_interaction_hidden(
    hidden: bool,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.hit_test.set_interaction_hidden(hidden);
    Ok(())
}

#[tauri::command]
pub fn set_island_focusable(
    focusable: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let win = island_window(&app)?;
    state.platform.set_window_focusable(&win, focusable)
}

#[tauri::command]
pub fn set_capture_excluded(
    excluded: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let win = island_window(&app)?;
    state.platform.set_capture_excluded(&win, excluded)
}

#[tauri::command]
pub fn get_display_metrics(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<DisplayMetrics, String> {
    let win = island_window(&app)?;
    let settings = state.storage.load_settings();
    let (dock_edge, dock_ratio) = state
        .hit_test
        .effective_dock(settings.layout.dock_edge, settings.layout.dock_position_ratio);
    let metrics = state.platform.get_display_metrics(
        &win,
        settings.layout.display_index,
        settings.layout.top_offset_px,
        dock_edge,
        dock_ratio,
    )?;
    state.hit_test.set_dock_state(
        dock_edge,
        dock_ratio,
        metrics.anchor_local_x,
        metrics.anchor_local_y,
    );
    Ok(metrics)
}

#[tauri::command]
pub fn start_island_drag(
    grab_local_x: f64,
    grab_local_y: f64,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state
        .hit_test
        .start_reposition_drag(grab_local_x, grab_local_y);
    Ok(())
}

#[tauri::command]
pub fn set_island_top_center_override(
    active: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<DisplayMetrics, String> {
    let win = island_window(&app)?;
    let settings = state.storage.load_settings();
    state.hit_test.set_top_center_override(active);
    let (dock_edge, dock_ratio) = state
        .hit_test
        .effective_dock(settings.layout.dock_edge, settings.layout.dock_position_ratio);
    let metrics = state.platform.get_display_metrics(
        &win,
        settings.layout.display_index,
        settings.layout.top_offset_px,
        dock_edge,
        dock_ratio,
    )?;
    state.platform.move_island_window_logical(
        &win,
        metrics.canvas_origin_x,
        metrics.canvas_origin_y,
        metrics.scale_factor,
    )?;
    state.hit_test.set_dock_state(
        dock_edge,
        dock_ratio,
        metrics.anchor_local_x,
        metrics.anchor_local_y,
    );
    state.hit_test.invalidate_geometry_cache();
    Ok(metrics)
}

pub(crate) fn reset_island_position_inner(
    app: &AppHandle,
    state: &AppState,
) -> Result<AppSettings, String> {
    let mut settings = state.storage.load_settings();
    settings.layout.dock_edge = DockEdge::Top;
    settings.layout.dock_position_ratio = 0.5;
    state.storage.save_settings(&settings)?;
    settings.llm.has_api_key = state.storage.has_llm_api_key();
    settings.stt.has_cloud_api_key = state.storage.has_stt_api_key();
    settings.mcp_port = state.mcp.current_port();

    state.hit_test.set_top_center_override(false);
    if let Ok(win) = island_window(app) {
        if let Err(err) = state.platform.configure_island_window(
            &win,
            settings.layout.display_index,
            settings.layout.top_offset_px,
            settings.layout.dock_edge,
            settings.layout.dock_position_ratio,
        ) {
            warn!(error = %err, "Failed to reset island window position");
        } else if let Ok(metrics) = state.platform.get_display_metrics(
            &win,
            settings.layout.display_index,
            settings.layout.top_offset_px,
            settings.layout.dock_edge,
            settings.layout.dock_position_ratio,
        ) {
            state.hit_test.set_dock_state(
                settings.layout.dock_edge,
                settings.layout.dock_position_ratio,
                metrics.anchor_local_x,
                metrics.anchor_local_y,
            );
        }
        state.hit_test.invalidate_geometry_cache();
    }
    state.events.emit_settings_updated(&settings);
    Ok(settings)
}

#[tauri::command]
pub fn reset_island_position(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AppSettings, String> {
    reset_island_position_inner(&app, &state)
}

// ============================================================================
// Media Control (M02)
// ============================================================================

#[tauri::command]
pub async fn media_get_snapshot(state: State<'_, AppState>) -> Result<Option<MediaSnapshot>, String> {
    let platform = state.platform.clone();
    let lyrics = state.lyrics.clone();
    tokio::task::spawn_blocking(move || {
        let mut snap = platform.get_media_snapshot();
        if let Some(ref mut s) = snap {
            lyrics.enrich_snapshot(s);
        } else {
            lyrics.reset_clock();
        }
        snap
    })
    .await
    .map_err(|e| format!("Failed to query media snapshot: {e}"))
}

#[tauri::command]
pub async fn media_control(
    action: MediaControlAction,
    value: Option<f64>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let platform = state.platform.clone();
    tokio::task::spawn_blocking(move || platform.send_media_command(MediaCommand { action, value }))
        .await
        .map_err(|e| format!("Media control task failed: {e}"))?
}

// ============================================================================
// AirShelf (M03)
// ============================================================================

#[tauri::command]
pub fn shelf_list(state: State<'_, AppState>) -> Result<Vec<ShelfItem>, String> {
    state.shelf.list()
}

#[tauri::command]
pub fn shelf_add_items(
    paths: Option<Vec<String>>,
    text: Option<String>,
    state: State<'_, AppState>,
) -> Result<Vec<ShelfItem>, String> {
    state.shelf.add_items(paths, text)
}

#[tauri::command]
pub fn shelf_remove_item(id: String, state: State<'_, AppState>) -> Result<(), String> {
    state.shelf.remove_item(&id)
}

#[tauri::command]
pub fn shelf_clear(state: State<'_, AppState>) -> Result<(), String> {
    state.shelf.clear()
}

#[tauri::command]
pub async fn shelf_pack_zip(
    ids: Vec<String>,
    state: State<'_, AppState>,
) -> Result<ShelfItem, String> {
    let shelf = state.shelf.clone();
    tokio::task::spawn_blocking(move || shelf.pack_zip(&ids))
        .await
        .map_err(|e| format!("ZIP packaging task failed: {e}"))?
}

#[tauri::command]
pub async fn shelf_start_drag(
    ids: Vec<String>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let win = island_window(&app)?;
    let paths = state.shelf.resolve_existing_paths(&ids)?;
    let platform = state.platform.clone();
    let hit_test = state.hit_test.clone();
    tokio::task::spawn_blocking(move || {
        let _drag_guard = hit_test.begin_external_drag(&win);
        platform.start_file_drag(&win, paths)
    })
    .await
    .map_err(|e| format!("File drag task failed: {e}"))?
}

// ============================================================================
// Magic Slot Skills (M04)
// ============================================================================

#[tauri::command]
pub fn skill_list(
    mime_type: Option<String>,
    state: State<'_, AppState>,
) -> Vec<SkillManifest> {
    state.skills.list(mime_type.as_deref())
}

#[tauri::command]
pub async fn skill_execute(
    skill_id: String,
    inputs: Vec<ShelfItem>,
    state: State<'_, AppState>,
) -> Result<SkillExecuteResponse, String> {
    let paste_target_window_id = state.platform.get_foreground_window_id();
    state
        .skills
        .execute(skill_id, inputs, paste_target_window_id)
}

#[tauri::command]
pub fn skill_upsert(
    manifest: SkillManifest,
    state: State<'_, AppState>,
) -> Result<SkillManifest, String> {
    state.skills.upsert_skill(manifest)
}

#[tauri::command]
pub fn skill_delete(skill_id: String, state: State<'_, AppState>) -> Result<(), String> {
    state.skills.delete_skill(&skill_id)
}

#[tauri::command]
pub fn skill_export_code(
    skill_id: String,
    state: State<'_, AppState>,
) -> Result<SkillExportResult, String> {
    state.skills.export_skill_code(&skill_id)
}

#[tauri::command]
pub fn skill_import_code(
    raw: String,
    state: State<'_, AppState>,
) -> Result<SkillImportResult, String> {
    state.skills.import_skill_code(&raw)
}

#[tauri::command]
pub fn stats_get_daily(state: State<'_, AppState>) -> Result<DailyStatsSummary, String> {
    state.storage.get_daily_stats(today_start_millis())
}

// ============================================================================
// AI Notification Guard (M13)
// ============================================================================

#[tauri::command]
pub fn guard_list_messages(
    priority: Option<GuardMessagePriority>,
    unread_only: Option<bool>,
    limit: Option<usize>,
    state: State<'_, AppState>,
) -> Result<Vec<GuardMessage>, String> {
    state
        .guard
        .list_messages(priority, unread_only.unwrap_or(false), limit)
}

#[tauri::command]
pub fn guard_ingest_message(
    source: String,
    sender: Option<String>,
    title: String,
    body: String,
    state: State<'_, AppState>,
) -> Result<GuardMessage, String> {
    state.guard.ingest_message(GuardIngestPayload {
        source,
        sender,
        title,
        body,
    })
}

#[tauri::command]
pub fn guard_mark_read(
    ids: Option<Vec<String>>,
    all: Option<bool>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.guard.mark_read(ids.as_deref(), all.unwrap_or(false))
}

#[tauri::command]
pub fn guard_clear_messages(
    read_only: Option<bool>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.guard.clear_messages(read_only.unwrap_or(false))
}

#[tauri::command]
pub async fn guard_summarize_folded(
    state: State<'_, AppState>,
) -> Result<GuardSummaryResponse, String> {
    state.guard.summarize_folded()
}

#[tauri::command]
pub async fn guard_open_source(
    source: String,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let target = source.trim().to_string();
    if target.is_empty() {
        return Err("消息来源为空".to_string());
    }
    let platform = state.platform.clone();
    tokio::task::spawn_blocking(move || platform.activate_app_by_name(&target))
        .await
        .map_err(|e| format!("Failed to activate source app: {e}"))?
}

#[tauri::command]
pub async fn guard_get_listener_status(
    state: State<'_, AppState>,
) -> Result<GuardListenerStatus, String> {
    let guard = state.guard.clone();
    let platform = state.platform.clone();
    tokio::task::spawn_blocking(move || guard.get_listener_status(platform.as_ref()))
        .await
        .map_err(|e| format!("Failed to query notification listener status: {e}"))
}

#[tauri::command]
pub async fn guard_request_listener_access(
    state: State<'_, AppState>,
) -> Result<GuardListenerStatus, String> {
    let guard = state.guard.clone();
    let platform = state.platform.clone();
    tokio::task::spawn_blocking(move || guard.request_listener_access(platform.as_ref()))
        .await
        .map_err(|e| format!("Failed to request notification listener access: {e}"))
}

// ============================================================================
// Windows Parity: Autostart, Fullscreen Avoidance & Region Screenshot
// ============================================================================

const MAX_SCREENSHOT_PNG_BYTES: usize = 20 * 1024 * 1024;
const PNG_MAGIC: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

pub(crate) fn validate_screenshot_png(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() > MAX_SCREENSHOT_PNG_BYTES {
        return Err("截图超过 20MB 上限，已拒绝保存".to_string());
    }
    if !bytes.starts_with(&PNG_MAGIC) {
        return Err("截图数据不是有效的 PNG 图像".to_string());
    }
    Ok(())
}

pub(crate) fn decode_screenshot_png(png_base64: &str) -> Result<Vec<u8>, String> {
    let payload = png_base64.trim();
    let payload = payload
        .strip_prefix("data:image/png;base64,")
        .unwrap_or(payload);
    let bytes = BASE64_STANDARD
        .decode(payload)
        .map_err(|e| format!("截图 Base64 解码失败: {e}"))?;
    validate_screenshot_png(&bytes)?;
    Ok(bytes)
}

#[tauri::command]
pub fn autostart_get(state: State<'_, AppState>) -> bool {
    state.platform.is_autostart_enabled()
}

#[tauri::command]
pub fn autostart_set(enabled: bool, state: State<'_, AppState>) -> Result<bool, String> {
    state.platform.set_autostart(enabled)
}

#[tauri::command]
pub async fn system_open_url(url: String, state: State<'_, AppState>) -> Result<(), String> {
    let platform = state.platform.clone();
    tokio::task::spawn_blocking(move || platform.open_external_url(&url))
        .await
        .map_err(|e| format!("Failed to open URL: {e}"))?
}

#[tauri::command]
pub fn screenshot_save_image(
    png_base64: String,
    thumb_data_url: Option<String>,
    name: Option<String>,
    state: State<'_, AppState>,
) -> Result<ShelfItem, String> {
    let png = decode_screenshot_png(&png_base64)?;
    state
        .shelf
        .add_png_screenshot(name.as_deref(), png, thumb_data_url)
}

#[tauri::command]
pub fn calendar_get_next(state: State<'_, AppState>) -> Option<CalendarEvent> {
    state.calendar.next()
}

#[tauri::command]
pub async fn calendar_refresh(
    state: State<'_, AppState>,
) -> Result<Option<CalendarEvent>, String> {
    state.calendar.refresh().await
}

// ============================================================================
// MCP / Agent Radar & Approval Gate (M05)
// ============================================================================

#[tauri::command]
pub fn approval_respond(
    request_id: String,
    decision: ApprovalDecision,
    note: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.mcp.respond_approval(&request_id, decision, note)
}

#[tauri::command]
pub fn mcp_get_connection_info(state: State<'_, AppState>) -> McpConnectionInfo {
    state.mcp.get_connection_info()
}

#[tauri::command]
pub fn agent_list_tasks(state: State<'_, AppState>) -> Vec<AgentTaskState> {
    state.mcp.list_tasks()
}

#[tauri::command]
pub async fn agent_get_quota_snapshots(
    state: State<'_, AppState>,
) -> Result<Vec<AiToolQuotaStatus>, String> {
    let discovery = state.agent_discovery.clone();
    tokio::task::spawn_blocking(move || discovery.get_snapshots())
        .await
        .map_err(|e| format!("Failed to get AI tool quota snapshots: {e}"))
}

#[tauri::command]
pub async fn agent_refresh_discovery(
    state: State<'_, AppState>,
) -> Result<Vec<AiToolQuotaStatus>, String> {
    let discovery = state.agent_discovery.clone();
    tokio::task::spawn_blocking(move || discovery.refresh_discovery())
        .await
        .map_err(|e| format!("Failed to refresh AI tool discovery: {e}"))
}

#[tauri::command]
pub fn hooks_get_status(state: State<'_, AppState>) -> HookInstallStatus {
    state
        .agent_discovery
        .get_hook_status(state.mcp.current_port())
}

#[tauri::command]
pub fn hooks_install_claude_code(
    auto_approve_low_risk: Option<bool>,
    state: State<'_, AppState>,
) -> Result<HookInstallResult, String> {
    state
        .agent_discovery
        .install_claude_code_hooks(auto_approve_low_risk.unwrap_or(true), state.mcp.current_port())
}

#[tauri::command]
pub fn hooks_uninstall_claude_code(
    state: State<'_, AppState>,
) -> Result<HookInstallResult, String> {
    state
        .agent_discovery
        .uninstall_claude_code_hooks(state.mcp.current_port())
}

#[tauri::command]
pub fn hooks_install_workbuddy(
    auto_approve_low_risk: Option<bool>,
    state: State<'_, AppState>,
) -> Result<HookInstallResult, String> {
    state
        .agent_discovery
        .install_workbuddy_hooks(auto_approve_low_risk.unwrap_or(true), state.mcp.current_port())
}

#[tauri::command]
pub fn hooks_uninstall_workbuddy(
    state: State<'_, AppState>,
) -> Result<HookInstallResult, String> {
    state
        .agent_discovery
        .uninstall_workbuddy_hooks(state.mcp.current_port())
}

// ============================================================================
// Stealth AI Teleprompter & AV Sensing (M06)
// ============================================================================

#[tauri::command]
pub async fn av_get_device_state(state: State<'_, AppState>) -> Result<AvDeviceState, String> {
    let platform = state.platform.clone();
    tokio::task::spawn_blocking(move || platform.get_av_device_state())
        .await
        .map_err(|e| format!("Failed to query AV device state: {e}"))
}

#[tauri::command]
pub fn teleprompter_get_script(
    state: State<'_, AppState>,
) -> Result<TeleprompterScriptPayload, String> {
    state.teleprompter.get_script()
}

#[tauri::command]
pub fn teleprompter_save_script(
    script: String,
    context_notes: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state
        .teleprompter
        .save_script(TeleprompterScriptPayload {
            script,
            context_notes,
        })
}

#[tauri::command]
pub async fn teleprompter_ai_assist(
    prompt: String,
    context_notes: Option<String>,
    mode: TeleprompterAssistMode,
    state: State<'_, AppState>,
) -> Result<TeleprompterAssistResponse, String> {
    state.teleprompter.ai_assist(prompt, context_notes, mode)
}

// ============================================================================
// Cyber Companion Activity (M07)
// ============================================================================

#[tauri::command]
pub fn companion_reset_hydrate(state: State<'_, AppState>) {
    state.companion.reset_hydrate();
}

pub(crate) fn save_custom_companion_and_emit(
    storage: &crate::core::storage::Storage,
    events: &crate::events::EventBus,
    payload: SaveCustomCompanionPayload,
) -> Result<CustomCompanionItem, String> {
    let saved = storage.upsert_custom_companion(payload)?;
    let list = storage.list_custom_companions()?;
    events.emit_companion_custom_updated(&list);
    Ok(saved)
}

pub(crate) fn delete_custom_companion_and_emit(
    storage: &crate::core::storage::Storage,
    events: &crate::events::EventBus,
    mcp_port: u16,
    id: String,
) -> Result<(), String> {
    let trimmed_id = id.trim();
    storage.delete_custom_companion(trimmed_id)?;

    let mut settings = storage.load_settings();
    if settings.layout.companion_preset == format!("custom:{trimmed_id}") {
        settings.layout.companion_preset = "cat".to_string();
        storage.save_settings(&settings)?;
        settings.mcp_port = mcp_port;
        events.emit_settings_updated(&settings);
    }

    let list = storage.list_custom_companions()?;
    events.emit_companion_custom_updated(&list);
    Ok(())
}

#[tauri::command]
pub fn companion_list_custom(
    state: State<'_, AppState>,
) -> Result<Vec<CustomCompanionItem>, String> {
    state.storage.list_custom_companions()
}

#[tauri::command]
pub fn companion_save_custom(
    id: Option<String>,
    name: String,
    idle_image_data_url: String,
    sing_open_image_data_url: Option<String>,
    state: State<'_, AppState>,
) -> Result<CustomCompanionItem, String> {
    save_custom_companion_and_emit(
        &state.storage,
        &state.events,
        SaveCustomCompanionPayload {
            id,
            name,
            idle_image_data_url,
            sing_open_image_data_url,
        },
    )
}

#[tauri::command]
pub fn companion_delete_custom(id: String, state: State<'_, AppState>) -> Result<(), String> {
    delete_custom_companion_and_emit(
        &state.storage,
        &state.events,
        state.mcp.current_port(),
        id,
    )
}

// ============================================================================
// System Telemetry (M08) & Foreground Context (M11)
// ============================================================================

#[tauri::command]
pub fn system_get_metrics(state: State<'_, AppState>) -> SystemMetrics {
    state.system_monitor.current_metrics()
}

#[tauri::command]
pub async fn context_get_foreground(
    state: State<'_, AppState>,
) -> Result<Option<ForegroundContext>, String> {
    let platform = state.platform.clone();
    let live = tokio::task::spawn_blocking(move || platform.get_frontmost_context())
        .await
        .map_err(|e| format!("Failed to query foreground context: {e}"))?;

    if let Some(ctx) = live {
        if let Ok(mut guard) = state.last_foreground.lock() {
            *guard = Some(ctx.clone());
        }
        return Ok(Some(ctx));
    }

    Ok(state
        .last_foreground
        .lock()
        .ok()
        .and_then(|g| g.clone()))
}

// ============================================================================
// Privacy-Safe Clipboard History (M09)
// ============================================================================

#[tauri::command]
pub fn clipboard_list(
    query: Option<String>,
    limit: Option<usize>,
    state: State<'_, AppState>,
) -> Result<Vec<ClipboardItem>, String> {
    state.clipboard.list(query.as_deref(), limit)
}

#[tauri::command]
pub fn clipboard_toggle_pin(
    id: String,
    state: State<'_, AppState>,
) -> Result<ClipboardItem, String> {
    state.clipboard.toggle_pin(&id)
}

#[tauri::command]
pub fn clipboard_delete_item(id: String, state: State<'_, AppState>) -> Result<(), String> {
    state.clipboard.delete_item(&id)
}

#[tauri::command]
pub fn clipboard_clear(keep_pinned: Option<bool>, state: State<'_, AppState>) -> Result<(), String> {
    state.clipboard.clear(keep_pinned.unwrap_or(true))
}

#[tauri::command]
pub fn clipboard_get_sequence(state: State<'_, AppState>) -> Option<u32> {
    state.platform.get_clipboard_sequence()
}

#[tauri::command]
pub async fn clipboard_paste_item(
    id: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let clipboard = state.clipboard.clone();
    let text = tokio::task::spawn_blocking(move || {
        let item = clipboard
            .get_by_id(&id)?
            .ok_or_else(|| format!("Clipboard item '{id}' not found"))?;
        let text = item.full_text.unwrap_or(item.preview);
        clipboard.write_text_suppressing_capture(&text)?;
        Ok::<String, String>(text)
    })
    .await
    .map_err(|e| format!("Clipboard lookup task failed: {e}"))??;
    let _ = text;

    if let Ok(win) = island_window(&app) {
        let _ = state.platform.set_window_focusable(&win, false);
    }
    tokio::time::sleep(Duration::from_millis(45)).await;

    let platform = state.platform.clone();
    tokio::task::spawn_blocking(move || platform.paste_to_previous_app(None))
        .await
        .map_err(|e| format!("Paste simulation task failed: {e}"))?
}

// ============================================================================
// Global AI Quick Ask (M12)
// ============================================================================

#[tauri::command]
pub async fn quick_ask_execute(
    prompt: String,
    include_clipboard: Option<bool>,
    clipboard_text: Option<String>,
    context_app: Option<String>,
    state: State<'_, AppState>,
) -> Result<QuickAskResponse, String> {
    state.quick_ask.execute(QuickAskRequest {
        prompt,
        include_clipboard,
        clipboard_text,
        context_app,
    })
}

#[tauri::command]
pub async fn quick_ask_paste_back(
    text: String,
    expected_window_id: Option<i64>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let clipboard = state.clipboard.clone();
    tokio::task::spawn_blocking(move || clipboard.write_text_suppressing_capture(&text))
        .await
        .map_err(|e| format!("Clipboard write task failed: {e}"))??;

    if let Ok(win) = island_window(&app) {
        let _ = state.platform.set_window_focusable(&win, false);
    }
    tokio::time::sleep(Duration::from_millis(45)).await;

    let platform = state.platform.clone();
    tokio::task::spawn_blocking(move || platform.paste_to_previous_app(expected_window_id))
        .await
        .map_err(|e| format!("Quick Ask paste-back task failed: {e}"))?
}

// ============================================================================
// Configuration & OS Keyring
// ============================================================================

#[tauri::command]
pub fn config_get(state: State<'_, AppState>) -> AppSettings {
    let mut settings = state.storage.load_settings();
    settings.mcp_port = state.mcp.current_port();
    settings
}

type ShortcutRebindFn =
    fn(&AppHandle, Option<&str>, &str, crate::events::EventBus) -> Result<(), String>;

fn apply_shortcut_rebinds(
    app: &AppHandle,
    slots: &[(&str, &str, ShortcutRebindFn)],
    events: &crate::events::EventBus,
) -> Result<(), String> {
    if slots.is_empty() {
        return Ok(());
    }

    let has_cross_swap = slots.iter().enumerate().any(|(i, (_, new_i, _))| {
        slots
            .iter()
            .enumerate()
            .any(|(j, (old_j, _, _))| i != j && new_i.eq_ignore_ascii_case(old_j))
    });

    if has_cross_swap {
        for (old_sc, _, rebind) in slots {
            let _ = rebind(app, Some(old_sc), "", events.clone());
        }
        for (idx, (_, new_sc, rebind)) in slots.iter().enumerate() {
            if let Err(err) = rebind(app, None, new_sc, events.clone()) {
                for (_, prev_new, prev_rebind) in &slots[..idx] {
                    let _ = prev_rebind(app, Some(prev_new), "", events.clone());
                }
                for (old_sc, _, orig_rebind) in slots {
                    let _ = orig_rebind(app, None, old_sc, events.clone());
                }
                return Err(err);
            }
        }
    } else {
        for (idx, (old_sc, new_sc, rebind)) in slots.iter().enumerate() {
            if let Err(err) = rebind(app, Some(old_sc), new_sc, events.clone()) {
                for (prev_old, prev_new, prev_rebind) in &slots[..idx] {
                    let _ = prev_rebind(app, Some(prev_new), prev_old, events.clone());
                }
                return Err(err);
            }
        }
    }
    Ok(())
}

fn rollback_shortcut_rebinds(
    app: &AppHandle,
    slots: &[(&str, &str, ShortcutRebindFn)],
    events: &crate::events::EventBus,
) {
    for (_, new_sc, rebind) in slots {
        let _ = rebind(app, Some(new_sc), "", events.clone());
    }
    for (old_sc, _, rebind) in slots {
        let _ = rebind(app, None, old_sc, events.clone());
    }
}

#[tauri::command]
pub fn config_update(
    patch: PartialAppSettings,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AppSettings, String> {
    let mut settings = state.storage.load_settings();
    let old_teleprompter_shortcut = settings.teleprompter_shortcut.clone();
    let old_quick_ask_shortcut = settings.quick_ask_shortcut.clone();
    let old_wooden_fish_shortcut = settings.worklife.wooden_fish_shortcut.clone();
    let layout_changed = patch.layout.is_some();
    let capture_changed = patch
        .teleprompter
        .as_ref()
        .and_then(|t| t.exclude_from_capture);

    settings.apply_patch(patch);

    let tp_norm = settings.teleprompter_shortcut.trim().to_ascii_lowercase();
    let qa_norm = settings.quick_ask_shortcut.trim().to_ascii_lowercase();
    let wf_norm = settings
        .worklife
        .wooden_fish_shortcut
        .trim()
        .to_ascii_lowercase();
    if !tp_norm.is_empty() && tp_norm == qa_norm {
        return Err("隐形提词器与 AI 闪念快捷键不能相同，请设置不同的组合键".to_string());
    }
    if !wf_norm.is_empty() && (wf_norm == tp_norm || wf_norm == qa_norm) {
        return Err(
            "赛博木鱼快捷键不能与隐形提词器或 AI 闪念快捷键相同，请设置不同的组合键".to_string(),
        );
    }

    let mut shortcut_slots: Vec<(&str, &str, ShortcutRebindFn)> = Vec::new();
    if settings.teleprompter_shortcut != old_teleprompter_shortcut {
        shortcut_slots.push((
            &old_teleprompter_shortcut,
            &settings.teleprompter_shortcut,
            crate::rebind_teleprompter_shortcut,
        ));
    }
    if settings.quick_ask_shortcut != old_quick_ask_shortcut {
        shortcut_slots.push((
            &old_quick_ask_shortcut,
            &settings.quick_ask_shortcut,
            crate::rebind_quick_ask_shortcut,
        ));
    }
    if settings.worklife.wooden_fish_shortcut != old_wooden_fish_shortcut {
        shortcut_slots.push((
            &old_wooden_fish_shortcut,
            &settings.worklife.wooden_fish_shortcut,
            crate::rebind_wooden_fish_shortcut,
        ));
    }

    apply_shortcut_rebinds(&app, &shortcut_slots, &state.events)?;

    if let Err(err) = state.storage.save_settings(&settings) {
        if !shortcut_slots.is_empty() {
            rollback_shortcut_rebinds(&app, &shortcut_slots, &state.events);
        }
        return Err(err);
    }
    settings.llm.has_api_key = state.storage.has_llm_api_key();
    settings.stt.has_cloud_api_key = state.storage.has_stt_api_key();
    settings.mcp_port = state.mcp.current_port();

    if let Ok(win) = island_window(&app) {
        if layout_changed {
            let (eff_edge, eff_ratio) = state
                .hit_test
                .effective_dock(settings.layout.dock_edge, settings.layout.dock_position_ratio);
            if let Err(err) = state.platform.configure_island_window(
                &win,
                settings.layout.display_index,
                settings.layout.top_offset_px,
                eff_edge,
                eff_ratio,
            ) {
                warn!(error = %err, "Failed to re-apply layout settings to island window");
            } else {
                if let Ok(metrics) = state.platform.get_display_metrics(
                    &win,
                    settings.layout.display_index,
                    settings.layout.top_offset_px,
                    eff_edge,
                    eff_ratio,
                ) {
                    state.hit_test.set_dock_state(
                        eff_edge,
                        eff_ratio,
                        metrics.anchor_local_x,
                        metrics.anchor_local_y,
                    );
                }
                state.hit_test.invalidate_geometry_cache();
            }
        }
        if let Some(excluded) = capture_changed {
            if let Err(err) = state.platform.set_capture_excluded(&win, excluded) {
                warn!(error = %err, "Failed to update capture exclusion flag");
            }
        }
    }

    state.events.emit_settings_updated(&settings);

    Ok(settings)
}

#[tauri::command]
pub fn config_set_api_key(api_key: String, state: State<'_, AppState>) -> Result<bool, String> {
    state.storage.set_llm_api_key(&api_key)
}

// ============================================================================
// Quick Memo (M15)
// ============================================================================

#[tauri::command]
pub fn memo_list(query: Option<String>, state: State<'_, AppState>) -> Result<Vec<MemoItem>, String> {
    state.memo.list(query.as_deref())
}

#[tauri::command]
pub fn memo_upsert(
    id: Option<String>,
    title: String,
    content: String,
    pinned: Option<bool>,
    completed: Option<bool>,
    state: State<'_, AppState>,
) -> Result<MemoItem, String> {
    state.memo.upsert(id, title, content, pinned, completed)
}

#[tauri::command]
pub fn memo_toggle_pin(id: String, state: State<'_, AppState>) -> Result<MemoItem, String> {
    state.memo.toggle_pin(&id)
}

#[tauri::command]
pub fn memo_toggle_complete(id: String, state: State<'_, AppState>) -> Result<MemoItem, String> {
    state.memo.toggle_complete(&id)
}

#[tauri::command]
pub fn memo_delete(id: String, state: State<'_, AppState>) -> Result<(), String> {
    state.memo.delete(&id)
}

// ============================================================================
// Meeting Notes & Dual-Engine STT (M16)
// ============================================================================

#[tauri::command]
pub fn meeting_get_state(state: State<'_, AppState>) -> MeetingRecorderState {
    state.meeting.get_state()
}

#[tauri::command]
pub fn meeting_start_recording(
    title: Option<String>,
    audio_source: Option<MeetingAudioSource>,
    stt_mode: Option<SttMode>,
    state: State<'_, AppState>,
) -> Result<MeetingRecorderState, String> {
    state.meeting.start_recording(title, audio_source, stt_mode)
}

#[tauri::command]
pub fn meeting_pause_recording(
    paused: bool,
    state: State<'_, AppState>,
) -> Result<MeetingRecorderState, String> {
    state.meeting.pause_recording(paused)
}

#[tauri::command]
pub async fn meeting_stop_recording(state: State<'_, AppState>) -> Result<MeetingNote, String> {
    let meeting = state.meeting.clone();
    tokio::task::spawn_blocking(move || meeting.stop_recording())
        .await
        .map_err(|e| format!("Failed to stop meeting recording: {e}"))?
}

#[tauri::command]
pub fn meeting_list_notes(
    query: Option<String>,
    limit: Option<usize>,
    state: State<'_, AppState>,
) -> Result<Vec<MeetingNote>, String> {
    state.meeting.list_notes(query.as_deref(), limit)
}

#[tauri::command]
pub fn meeting_get_note(
    id: String,
    state: State<'_, AppState>,
) -> Result<Option<MeetingNote>, String> {
    state.meeting.get_note(&id)
}

#[tauri::command]
pub fn meeting_delete_note(id: String, state: State<'_, AppState>) -> Result<(), String> {
    state.meeting.delete_note(&id)
}

#[tauri::command]
pub async fn meeting_summarize_note(
    id: String,
    state: State<'_, AppState>,
) -> Result<MeetingSummarizeResponse, String> {
    state.meeting.summarize_note(&id)
}

#[tauri::command]
pub fn meeting_export_to_shelf(id: String, state: State<'_, AppState>) -> Result<ShelfItem, String> {
    state.meeting.export_to_shelf(&id)
}

#[tauri::command]
pub fn stt_set_api_key(api_key: String, state: State<'_, AppState>) -> Result<bool, String> {
    state.storage.set_stt_api_key(&api_key)
}

#[tauri::command]
pub fn stt_get_offline_model_status(state: State<'_, AppState>) -> OfflineModelStatus {
    state.meeting.get_offline_model_status()
}

#[tauri::command]
pub fn stt_download_offline_model(
    state: State<'_, AppState>,
) -> Result<OfflineModelStatus, String> {
    state.meeting.download_offline_model()
}

#[tauri::command]
pub fn stt_delete_offline_model(
    state: State<'_, AppState>,
) -> Result<OfflineModelStatus, String> {
    state.meeting.delete_offline_model()
}

// ============================================================================
// WorkLife Balance & Cyber Wooden Fish (v1.0.6)
// ============================================================================

const WOODEN_FISH_PHRASES: &[&str] = &[
    "功德 +1",
    "Bug -1",
    "需求冻结 +1",
    "带薪发呆 +1",
    "准点下班 +1",
    "线上零故障 +1",
    "甲方秒过 +1",
    "情绪稳定 +1",
    "头发浓密 +1",
    "早日暴富 +1",
    "沟通零内耗 +1",
    "编译一次过 +1",
];

pub(crate) fn tap_wooden_fish_and_emit(
    storage: &crate::core::storage::Storage,
    events: &crate::events::EventBus,
) -> Result<WoodenFishTapResult, String> {
    let count = storage.increment_wooden_fish_count()?;
    let phrase = WOODEN_FISH_PHRASES
        .choose(&mut rand::thread_rng())
        .copied()
        .unwrap_or("功德 +1")
        .to_string();
    let result = WoodenFishTapResult {
        count,
        phrase,
        tapped_at: now_millis(),
    };
    events.emit_wooden_fish_tapped(result.clone());
    Ok(result)
}

#[tauri::command]
pub fn worklife_tap_wooden_fish(
    state: State<'_, AppState>,
) -> Result<WoodenFishTapResult, String> {
    tap_wooden_fish_and_emit(&state.storage, &state.events)
}

// ============================================================================
// GitHub Releases Auto-Updater (M17)
// ============================================================================

#[tauri::command]
pub async fn updater_check(state: State<'_, AppState>) -> Result<UpdateInfo, String> {
    state.updater.check_for_updates().await
}

#[tauri::command]
pub async fn updater_install(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.updater.install_update(app).await
}

#[tauri::command]
pub fn updater_get_status(state: State<'_, AppState>) -> UpdateDownloadProgress {
    state.updater.get_status()
}

// ============================================================================
// Settings Native Window
// ============================================================================

static SETTINGS_OPENING: AtomicBool = AtomicBool::new(false);

struct SettingsOpeningGuard;

impl Drop for SettingsOpeningGuard {
    fn drop(&mut self) {
        SETTINGS_OPENING.store(false, Ordering::SeqCst);
    }
}

fn focus_settings_window(win: &tauri::WebviewWindow) {
    let _ = win.unminimize();
    let _ = win.show();
    let _ = win.set_focus();
}

#[tauri::command]
pub async fn open_settings_window(app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || open_or_focus_settings(&app))
        .await
        .map_err(|e| format!("Failed to join settings window task: {e}"))?
}

pub fn open_or_focus_settings(app: &AppHandle) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window("settings") {
        focus_settings_window(&existing);
        return Ok(());
    }

    if SETTINGS_OPENING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Ok(());
    }
    let _guard = SettingsOpeningGuard;

    if let Some(existing) = app.get_webview_window("settings") {
        focus_settings_window(&existing);
        return Ok(());
    }

    let settings_url = WebviewUrl::App("index.html?view=settings".into());

    let builder = WebviewWindowBuilder::new(app, "settings", settings_url)
        .title("IslandAI 设置")
        .inner_size(940.0, 680.0)
        .min_inner_size(780.0, 560.0)
        .center()
        .decorations(true)
        .transparent(false)
        .background_color(tauri::window::Color(11, 12, 14, 255))
        .resizable(true)
        .visible(true)
        .focused(true)
        .initialization_script("window.__ISLAND_SETTINGS__ = true;")
        .on_page_load(|window, payload| {
            info!(
                label = window.label(),
                event = ?payload.event(),
                url = %payload.url(),
                "Settings window page load"
            );
        });

    let started = Instant::now();
    info!(
        thread = ?std::thread::current().id(),
        "Building settings window"
    );

    let win = builder
        .build()
        .map_err(|e| format!("Failed to open settings window: {e}"))?;

    info!(
        elapsed_ms = started.elapsed().as_millis(),
        url = ?win.url(),
        "Settings window built successfully"
    );

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG_HEADER: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

    #[test]
    fn decodes_png_with_and_without_data_url_prefix() {
        let encoded = BASE64_STANDARD.encode(PNG_HEADER);
        assert_eq!(decode_screenshot_png(&encoded).unwrap(), PNG_HEADER);

        let data_url = format!("data:image/png;base64,{encoded}");
        assert_eq!(decode_screenshot_png(&data_url).unwrap(), PNG_HEADER);
    }

    #[test]
    fn rejects_non_png_and_oversized_screenshot_payloads() {
        let encoded = BASE64_STANDARD.encode(b"definitely not a png");
        assert!(decode_screenshot_png(&encoded).is_err());

        let oversized = vec![0u8; MAX_SCREENSHOT_PNG_BYTES + 1];
        assert!(validate_screenshot_png(&oversized).is_err());
        assert!(validate_screenshot_png(&PNG_HEADER).is_ok());
    }

    #[test]
    fn tap_wooden_fish_increments_persists_and_emits_event() {
        let dir = std::env::temp_dir().join(format!("island_cmd_wf_{}", uuid::Uuid::new_v4()));
        let storage = crate::core::storage::Storage::open_in_memory(dir.clone()).unwrap();
        let (events, log) = crate::events::EventBus::memory();

        let first = tap_wooden_fish_and_emit(&storage, &events).unwrap();
        assert_eq!(first.count, 1);
        assert!(WOODEN_FISH_PHRASES.contains(&first.phrase.as_str()));
        assert!(first.tapped_at > 0);

        let second = tap_wooden_fish_and_emit(&storage, &events).unwrap();
        assert_eq!(second.count, 2);
        assert_eq!(storage.load_settings().worklife.wooden_fish_count, 2);

        let guard = log.lock().unwrap();
        assert_eq!(guard.len(), 2);
        assert_eq!(guard[0].0, crate::events::EVENT_WOODEN_FISH_TAPPED);
        assert_eq!(guard[0].1["count"], 1);
        assert_eq!(guard[1].0, crate::events::EVENT_WOODEN_FISH_TAPPED);
        assert_eq!(guard[1].1["count"], 2);
        drop(guard);

        drop(storage);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn settings_patch_persists_show_lyrics_false_and_emits_updated_event() {
        let dir = std::env::temp_dir().join(format!("island_cmd_cfg_{}", uuid::Uuid::new_v4()));
        let storage = crate::core::storage::Storage::open_in_memory(dir.clone()).unwrap();
        let (events, log) = crate::events::EventBus::memory();

        let mut settings = storage.load_settings();
        assert!(settings.layout.show_lyrics);

        settings.apply_patch(PartialAppSettings {
            layout: Some(crate::models::PartialIslandLayoutSettings {
                show_lyrics: Some(false),
                ..Default::default()
            }),
            ..Default::default()
        });
        storage.save_settings(&settings).unwrap();
        settings.llm.has_api_key = storage.has_llm_api_key();
        settings.stt.has_cloud_api_key = storage.has_stt_api_key();
        settings.mcp_port = 37421;
        events.emit_settings_updated(&settings);

        let reloaded = storage.load_settings();
        assert!(!reloaded.layout.show_lyrics);

        let guard = log.lock().unwrap();
        assert_eq!(guard.len(), 1);
        assert_eq!(guard[0].0, crate::events::EVENT_SETTINGS_UPDATED);
        assert_eq!(guard[0].0, "island://settings-updated");
        assert_eq!(guard[0].1["layout"]["showLyrics"], false);
        drop(guard);

        drop(storage);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn delete_selected_custom_companion_falls_back_to_cat_and_emits_events() {
        let dir = std::env::temp_dir().join(format!("island_cmd_cmp_{}", uuid::Uuid::new_v4()));
        let storage = crate::core::storage::Storage::open_in_memory(dir.clone()).unwrap();
        let (events, log) = crate::events::EventBus::memory();

        let png = format!(
            "data:image/png;base64,{}",
            BASE64_STANDARD.encode(PNG_HEADER)
        );
        let saved = save_custom_companion_and_emit(
            &storage,
            &events,
            SaveCustomCompanionPayload {
                id: None,
                name: "奶牛猫".to_string(),
                idle_image_data_url: png.clone(),
                sing_open_image_data_url: None,
            },
        )
        .unwrap();

        let other = save_custom_companion_and_emit(
            &storage,
            &events,
            SaveCustomCompanionPayload {
                id: None,
                name: "小柴".to_string(),
                idle_image_data_url: png,
                sing_open_image_data_url: None,
            },
        )
        .unwrap();

        // Select `saved` as active companion preset.
        let mut settings = storage.load_settings();
        settings.apply_patch(PartialAppSettings {
            layout: Some(crate::models::PartialIslandLayoutSettings {
                companion_preset: Some(format!("custom:{}", saved.id)),
                singing_praise_sound: Some(true),
                ..Default::default()
            }),
            ..Default::default()
        });
        storage.save_settings(&settings).unwrap();
        log.lock().unwrap().clear();

        // Deleting a different custom companion does NOT reset companion_preset.
        delete_custom_companion_and_emit(&storage, &events, 37421, other.id.clone()).unwrap();
        assert_eq!(
            storage.load_settings().layout.companion_preset,
            format!("custom:{}", saved.id)
        );
        {
            let guard = log.lock().unwrap();
            assert_eq!(guard.len(), 1);
            assert_eq!(guard[0].0, crate::events::EVENT_COMPANION_CUSTOM_UPDATED);
        }
        log.lock().unwrap().clear();

        // Deleting the currently selected custom companion resets preset to "cat" and emits settings + list updates.
        delete_custom_companion_and_emit(&storage, &events, 37421, saved.id.clone()).unwrap();
        let reloaded = storage.load_settings();
        assert_eq!(reloaded.layout.companion_preset, "cat");
        assert!(reloaded.layout.singing_praise_sound);

        let guard = log.lock().unwrap();
        assert_eq!(guard.len(), 2);
        assert_eq!(guard[0].0, crate::events::EVENT_SETTINGS_UPDATED);
        assert_eq!(guard[0].1["layout"]["companionPreset"], "cat");
        assert_eq!(guard[0].1["mcpPort"], 37421);
        assert_eq!(guard[1].0, crate::events::EVENT_COMPANION_CUSTOM_UPDATED);
        assert_eq!(guard[1].1.as_array().unwrap().len(), 0);
        drop(guard);

        drop(storage);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
