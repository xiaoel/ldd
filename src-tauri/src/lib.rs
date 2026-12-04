mod commands;
mod core;
mod events;
mod models;
mod platform;
mod state;

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, DragDropEvent, Manager, WindowEvent};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tracing::{info, warn};
use tracing_subscriber::{fmt, EnvFilter};

use crate::commands::{open_or_focus_settings, reset_island_position_inner};
use crate::core::agent_discovery::AgentDiscoveryService;
use crate::core::calendar::CalendarService;
use crate::core::clipboard::ClipboardService;
use crate::core::companion::CompanionTracker;
use crate::core::fullscreen::FullscreenWatcher;
use crate::core::guard::NotificationGuardService;
use crate::core::hit_test::HitTestController;
use crate::core::lyrics::LyricsService;
use crate::core::mcp::McpService;
use crate::core::meeting::MeetingService;
use crate::core::memo::MemoService;
use crate::core::quick_ask::QuickAskService;
use crate::core::shelf::ShelfService;
use crate::core::skills::SkillService;
use crate::core::storage::Storage;
use crate::core::system_monitor::SystemMonitor;
use crate::core::teleprompter::TeleprompterService;
use crate::core::updater::UpdaterService;
use crate::events::EventBus;
use crate::models::{
    now_millis, DragWakePayload, ForegroundContext, IslandNotificationPayload, NativeDropPayload,
    NotificationTone, QuickAskTogglePayload, QuickAskToggleSource, TeleprompterTogglePayload,
    TeleprompterToggleSource,
};
use crate::platform::{create_platform_adapter, PlatformAdapter};
use crate::state::AppState;

const TRAY_ID: &str = "island-ai-tray";
const MENU_TOGGLE_ISLAND: &str = "toggle_island";
const MENU_RESET_ISLAND_POSITION: &str = "reset_island_position";
const MENU_TOGGLE_TELEPROMPTER: &str = "toggle_teleprompter";
const MENU_OPEN_QUICK_ASK: &str = "open_quick_ask";
const MENU_OPEN_SETTINGS: &str = "open_settings";
const MENU_COPY_MCP_CONFIG: &str = "copy_mcp_config";
const MENU_QUIT: &str = "quit";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("island_ai_lib=info,tauri=warn"));
    let _ = fmt().with_env_filter(filter).try_init();

    let builder = tauri::Builder::default();
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        info!("Second IslandAI instance detected; focusing existing instance");
        if let Some(win) = app.get_webview_window("island") {
            if !win.is_visible().unwrap_or(true) {
                let _ = win.show();
            }
        }
        if let Some(settings_win) = app.get_webview_window("settings") {
            let _ = settings_win.unminimize();
            let _ = settings_win.show();
            let _ = settings_win.set_focus();
        } else if let Some(state) = app.try_state::<AppState>() {
            state.events.emit_notify(IslandNotificationPayload {
                id: format!("single_instance_{}", now_millis()),
                title: "IslandAI 已在运行中".to_string(),
                body: None,
                tone: NotificationTone::Info,
                created_at: now_millis(),
            });
        }
    }));

    builder
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            let app_handle = app.handle().clone();
            let data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("Failed to resolve app_data_dir: {e}"))?;

            let storage = Storage::open(data_dir)?;
            let settings = storage.load_settings();
            let events = EventBus::from_app(app_handle.clone());
            let platform = create_platform_adapter();
            let shelf = ShelfService::new(storage.clone());
            let skills = SkillService::new(storage.clone(), events.clone());
            let teleprompter =
                TeleprompterService::new(storage.clone(), shelf.clone(), events.clone());
            let companion = CompanionTracker::new(events.clone());
            let system_monitor = SystemMonitor::new(events.clone());
            let clipboard = ClipboardService::new(storage.clone(), platform.clone(), events.clone());
            let quick_ask = QuickAskService::new(storage.clone(), events.clone());
            let guard = NotificationGuardService::new(storage.clone(), events.clone());
            let calendar = CalendarService::new(storage.clone(), events.clone());
            let lyrics = LyricsService::new(storage.clone());
            let memo = MemoService::new(storage.clone());
            let meeting = MeetingService::new(storage.clone(), shelf.clone(), events.clone());
            let updater = UpdaterService::new(storage.clone(), events.clone());
            let last_foreground = Arc::new(Mutex::new(None));
            let mcp = McpService::new(
                settings.mcp_port,
                storage.clone(),
                shelf.clone(),
                guard.clone(),
                events.clone(),
            );
            let agent_discovery = AgentDiscoveryService::new(storage.clone(), events.clone());
            let hit_test = HitTestController::new();

            let state = AppState {
                storage,
                shelf,
                skills,
                teleprompter,
                companion: companion.clone(),
                system_monitor: system_monitor.clone(),
                clipboard: clipboard.clone(),
                quick_ask,
                guard,
                calendar,
                lyrics: lyrics.clone(),
                memo,
                meeting,
                updater,
                last_foreground: last_foreground.clone(),
                mcp: mcp.clone(),
                agent_discovery: agent_discovery.clone(),
                hit_test: hit_test.clone(),
                platform: platform.clone(),
                events: events.clone(),
            };
            app.manage(state.clone());

            // 0. Keep HKCU Run registration in sync with the persisted preference (best effort).
            if let Err(err) = platform.set_autostart(settings.launch_at_startup) {
                warn!(error = %err, "Failed to sync autostart setting");
            }

            // 1. Start embedded localhost MCP server & webhook listener
            let mcp_runner = mcp.clone();
            tauri::async_runtime::spawn(async move {
                match mcp_runner.start_server().await {
                    Ok(port) => info!(port, "IslandAI embedded MCP server ready"),
                    Err(err) => warn!(error = %err, "Failed to start embedded MCP server"),
                }
            });

            // 2. Configure transparent non-activating island window & hit-test poller
            if let Some(island_win) = app.get_webview_window("island") {
                if let Err(err) = platform.configure_island_window(
                    &island_win,
                    settings.layout.display_index,
                    settings.layout.top_offset_px,
                    settings.layout.dock_edge,
                    settings.layout.dock_position_ratio,
                ) {
                    warn!(error = %err, "Failed to configure island native window properties");
                }
                if let Ok(metrics) = platform.get_display_metrics(
                    &island_win,
                    settings.layout.display_index,
                    settings.layout.top_offset_px,
                    settings.layout.dock_edge,
                    settings.layout.dock_position_ratio,
                ) {
                    hit_test.set_dock_state(
                        settings.layout.dock_edge,
                        settings.layout.dock_position_ratio,
                        metrics.anchor_local_x,
                        metrics.anchor_local_y,
                    );
                }
                hit_test.invalidate_geometry_cache();

                let _ = platform.set_capture_excluded(
                    &island_win,
                    settings.teleprompter.exclude_from_capture,
                );

                hit_test.start_polling(
                    island_win.clone(),
                    platform.clone(),
                    events.clone(),
                    state.storage.clone(),
                    mcp.clone(),
                );
                attach_native_drop_listener(&island_win, hit_test.clone(), events.clone());
            } else {
                warn!("Main window 'island' was not found during setup");
            }

            // 3. Build system tray icon & menu
            if let Err(err) = setup_system_tray(
                app,
                &settings.teleprompter_shortcut,
                &settings.quick_ask_shortcut,
            ) {
                warn!(error = %err, "Failed to setup system tray");
            }

            // 4. Register global shortcuts (graceful fallback on conflict)
            if let Err(err) = rebind_teleprompter_shortcut(
                &app_handle,
                None,
                &settings.teleprompter_shortcut,
                events.clone(),
            ) {
                warn!(error = %err, "Continuing startup without global teleprompter hotkey");
            }
            if let Err(err) = rebind_quick_ask_shortcut(
                &app_handle,
                None,
                &settings.quick_ask_shortcut,
                events.clone(),
            ) {
                warn!(error = %err, "Continuing startup without global quick ask hotkey");
            }
            if let Err(err) = rebind_wooden_fish_shortcut(
                &app_handle,
                None,
                &settings.worklife.wooden_fish_shortcut,
                events.clone(),
            ) {
                warn!(error = %err, "Continuing startup without global wooden fish hotkey");
            }

            // 5. Start lightweight background pollers (media, context/AV, companion, telemetry, clipboard)
            start_media_poller(platform.clone(), lyrics, events.clone());
            start_context_and_av_poller(platform.clone(), last_foreground, events.clone());
            if let Err(err) = agent_discovery.sync_installed_hook_script_if_needed() {
                warn!(error = %err, "Failed to sync installed Claude Code hook script");
            }
            start_agent_discovery_poller(agent_discovery);
            start_guard_notification_poller(state.guard.clone(), platform.clone());
            companion.start_polling(platform.clone());
            system_monitor.start_polling(platform.clone());
            clipboard.start_polling();
            FullscreenWatcher::new(
                state.storage.clone(),
                platform.clone(),
                events.clone(),
            )
            .start();
            state.calendar.start();

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::sync_hit_rects,
            commands::set_island_interaction_hidden,
            commands::set_island_focusable,
            commands::set_capture_excluded,
            commands::get_display_metrics,
            commands::start_island_drag,
            commands::set_island_top_center_override,
            commands::reset_island_position,
            commands::media_get_snapshot,
            commands::media_control,
            commands::shelf_list,
            commands::shelf_add_items,
            commands::shelf_remove_item,
            commands::shelf_clear,
            commands::shelf_pack_zip,
            commands::shelf_start_drag,
            commands::skill_list,
            commands::skill_execute,
            commands::skill_upsert,
            commands::skill_delete,
            commands::skill_export_code,
            commands::skill_import_code,
            commands::stats_get_daily,
            commands::guard_list_messages,
            commands::guard_ingest_message,
            commands::guard_mark_read,
            commands::guard_clear_messages,
            commands::guard_summarize_folded,
            commands::guard_open_source,
            commands::guard_get_listener_status,
            commands::guard_request_listener_access,
            commands::autostart_get,
            commands::autostart_set,
            commands::system_open_url,
            commands::screenshot_save_image,
            commands::calendar_get_next,
            commands::calendar_refresh,
            commands::approval_respond,
            commands::mcp_get_connection_info,
            commands::agent_list_tasks,
            commands::agent_get_quota_snapshots,
            commands::agent_refresh_discovery,
            commands::hooks_get_status,
            commands::hooks_install_claude_code,
            commands::hooks_uninstall_claude_code,
            commands::hooks_install_workbuddy,
            commands::hooks_uninstall_workbuddy,
            commands::av_get_device_state,
            commands::teleprompter_get_script,
            commands::teleprompter_save_script,
            commands::teleprompter_ai_assist,
            commands::companion_reset_hydrate,
            commands::companion_list_custom,
            commands::companion_save_custom,
            commands::companion_delete_custom,
            commands::system_get_metrics,
            commands::context_get_foreground,
            commands::clipboard_list,
            commands::clipboard_toggle_pin,
            commands::clipboard_delete_item,
            commands::clipboard_clear,
            commands::clipboard_get_sequence,
            commands::clipboard_paste_item,
            commands::quick_ask_execute,
            commands::quick_ask_paste_back,
            commands::memo_list,
            commands::memo_upsert,
            commands::memo_toggle_pin,
            commands::memo_toggle_complete,
            commands::memo_delete,
            commands::meeting_get_state,
            commands::meeting_start_recording,
            commands::meeting_pause_recording,
            commands::meeting_stop_recording,
            commands::meeting_list_notes,
            commands::meeting_get_note,
            commands::meeting_delete_note,
            commands::meeting_summarize_note,
            commands::meeting_export_to_shelf,
            commands::stt_set_api_key,
            commands::stt_get_offline_model_status,
            commands::stt_download_offline_model,
            commands::stt_delete_offline_model,
            commands::updater_check,
            commands::updater_install,
            commands::updater_get_status,
            commands::worklife_tap_wooden_fish,
            commands::config_get,
            commands::config_update,
            commands::config_set_api_key,
            commands::open_settings_window,
        ])
        .run(tauri::generate_context!())
        .expect("error while running IslandAI Tauri application");
}

fn rebind_global_shortcut<F>(
    app: &AppHandle,
    label: &str,
    previous: Option<&str>,
    shortcut_str: &str,
    on_press: F,
) -> Result<(), String>
where
    F: Fn(&AppHandle) + Send + Sync + 'static,
{
    let gs = app.global_shortcut();
    let trimmed = shortcut_str.trim();
    let prev_trimmed = previous.map(str::trim).filter(|s| !s.is_empty());

    if prev_trimmed == Some(trimmed) {
        return Ok(());
    }

    if trimmed.is_empty() {
        if let Some(old) = prev_trimmed {
            if let Err(err) = gs.unregister(old) {
                warn!(shortcut = old, label, error = %err, "Failed to unregister previous shortcut");
            }
        }
        return Ok(());
    }

    // Register new shortcut first so an invalid or occupied key never unregisters the working old key.
    let last_fired: Arc<Mutex<Option<Instant>>> = Arc::new(Mutex::new(None));
    let debounce = Duration::from_millis(250);

    gs.on_shortcut(trimmed, move |app_handle, _shortcut, event| {
        if event.state() != ShortcutState::Pressed {
            return;
        }
        let now = Instant::now();
        if let Ok(mut guard) = last_fired.lock() {
            if let Some(prev) = *guard {
                if now.duration_since(prev) < debounce {
                    return;
                }
            }
            *guard = Some(now);
        }

        if let Some(win) = app_handle.get_webview_window("island") {
            if !win.is_visible().unwrap_or(true) {
                let _ = win.show();
            }
        }
        on_press(app_handle);
    })
    .map_err(|err| format!("{label}快捷键 '{trimmed}' 注册失败（格式无效或已被占用）: {err}"))?;

    if let Some(old) = prev_trimmed {
        if let Err(err) = gs.unregister(old) {
            warn!(shortcut = old, label, error = %err, "Failed to unregister previous shortcut");
        }
    }

    info!(shortcut = trimmed, label, "Registered global shortcut");
    Ok(())
}

pub fn rebind_teleprompter_shortcut(
    app: &AppHandle,
    previous: Option<&str>,
    shortcut_str: &str,
    events: EventBus,
) -> Result<(), String> {
    rebind_global_shortcut(app, "隐形提词器", previous, shortcut_str, move |_| {
        events.emit_teleprompter_toggle(TeleprompterTogglePayload {
            source: TeleprompterToggleSource::Shortcut,
        });
    })
}

pub fn rebind_quick_ask_shortcut(
    app: &AppHandle,
    previous: Option<&str>,
    shortcut_str: &str,
    events: EventBus,
) -> Result<(), String> {
    rebind_global_shortcut(app, "AI 闪念", previous, shortcut_str, move |_| {
        events.emit_quick_ask_toggle(QuickAskTogglePayload {
            source: QuickAskToggleSource::Shortcut,
            prefill_prompt: None,
            include_clipboard: Some(true),
        });
    })
}

pub fn rebind_wooden_fish_shortcut(
    app: &AppHandle,
    previous: Option<&str>,
    shortcut_str: &str,
    events: EventBus,
) -> Result<(), String> {
    rebind_global_shortcut(app, "赛博木鱼", previous, shortcut_str, move |app_handle| {
        if let Some(state) = app_handle.try_state::<AppState>() {
            if let Err(err) = crate::commands::tap_wooden_fish_and_emit(&state.storage, &events) {
                warn!(error = %err, "Failed to handle global wooden fish tap");
            }
        }
    })
}

fn attach_native_drop_listener(
    window: &tauri::WebviewWindow,
    hit_test: HitTestController,
    events: EventBus,
) {
    let win_for_scale = window.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::DragDrop(drop_event) = event {
            let scale = win_for_scale.scale_factor().unwrap_or(1.0).max(0.5);
            match drop_event {
                DragDropEvent::Enter { position, .. } | DragDropEvent::Over { position } => {
                    let local_x = position.x / scale;
                    events.emit_drag_wake(DragWakePayload {
                        active: true,
                        cursor_x: local_x,
                    });
                }
                DragDropEvent::Leave => {
                    events.emit_drag_wake(DragWakePayload {
                        active: false,
                        cursor_x: 0.0,
                    });
                }
                DragDropEvent::Drop { paths, position } => {
                    let local_x = position.x / scale;
                    let zone = hit_test.classify_drop_zone(local_x);
                    let path_strings: Vec<String> = paths
                        .iter()
                        .map(|p| p.to_string_lossy().to_string())
                        .collect();

                    hit_test.notify_native_drop_completed();

                    events.emit_native_drop(NativeDropPayload {
                        paths: path_strings,
                        text: None,
                        zone,
                        skill_id: None,
                    });
                    events.emit_drag_wake(DragWakePayload {
                        active: false,
                        cursor_x: local_x,
                    });
                }
                _ => {}
            }
        }
    });
}

fn setup_system_tray(
    app: &tauri::App,
    teleprompter_shortcut: &str,
    quick_ask_shortcut: &str,
) -> Result<(), String> {
    let toggle_item =
        MenuItem::with_id(app, MENU_TOGGLE_ISLAND, "显示 / 隐藏灵动岛", true, None::<&str>)
            .map_err(|e| format!("Failed to create toggle menu item: {e}"))?;
    let reset_pos_item = MenuItem::with_id(
        app,
        MENU_RESET_ISLAND_POSITION,
        "重置灵动岛位置（顶部居中）",
        true,
        None::<&str>,
    )
    .map_err(|e| format!("Failed to create reset position menu item: {e}"))?;
    let quick_ask_label = format!("AI 闪念 ({quick_ask_shortcut})");
    let quick_ask_item = MenuItem::with_id(
        app,
        MENU_OPEN_QUICK_ASK,
        &quick_ask_label,
        true,
        None::<&str>,
    )
    .map_err(|e| format!("Failed to create quick ask menu item: {e}"))?;
    let teleprompter_label = format!("切换隐形提词器 ({teleprompter_shortcut})");
    let teleprompter_item = MenuItem::with_id(
        app,
        MENU_TOGGLE_TELEPROMPTER,
        &teleprompter_label,
        true,
        None::<&str>,
    )
    .map_err(|e| format!("Failed to create teleprompter menu item: {e}"))?;
    let settings_item =
        MenuItem::with_id(app, MENU_OPEN_SETTINGS, "打开设置...", true, None::<&str>)
            .map_err(|e| format!("Failed to create settings menu item: {e}"))?;
    let copy_mcp_item = MenuItem::with_id(
        app,
        MENU_COPY_MCP_CONFIG,
        "复制 MCP 配置 JSON",
        true,
        None::<&str>,
    )
    .map_err(|e| format!("Failed to create copy MCP menu item: {e}"))?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT, "退出 IslandAI", true, None::<&str>)
        .map_err(|e| format!("Failed to create quit menu item: {e}"))?;

    let menu = Menu::with_items(
        app,
        &[
            &toggle_item,
            &reset_pos_item,
            &quick_ask_item,
            &teleprompter_item,
            &settings_item,
            &copy_mcp_item,
            &quit_item,
        ],
    )
    .map_err(|e| format!("Failed to build tray menu: {e}"))?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("IslandAI — AI 灵动岛")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_TOGGLE_ISLAND => {
                if let Some(win) = app.get_webview_window("island") {
                    let visible = win.is_visible().unwrap_or(true);
                    if visible {
                        let _ = win.hide();
                    } else {
                        let _ = win.show();
                    }
                }
            }
            MENU_RESET_ISLAND_POSITION => {
                if let Some(win) = app.get_webview_window("island") {
                    if !win.is_visible().unwrap_or(true) {
                        let _ = win.show();
                    }
                }
                if let Some(state) = app.try_state::<AppState>() {
                    if let Err(err) = reset_island_position_inner(app, &state) {
                        warn!(error = %err, "Failed to reset island position from tray");
                    } else {
                        state.events.emit_notify(IslandNotificationPayload {
                            id: format!("reset_pos_{}", now_millis()),
                            title: "已复位到顶部居中".to_string(),
                            body: None,
                            tone: NotificationTone::Good,
                            created_at: now_millis(),
                        });
                    }
                }
            }
            MENU_OPEN_QUICK_ASK => {
                if let Some(win) = app.get_webview_window("island") {
                    if !win.is_visible().unwrap_or(true) {
                        let _ = win.show();
                    }
                }
                if let Some(state) = app.try_state::<AppState>() {
                    state.events.emit_quick_ask_toggle(QuickAskTogglePayload {
                        source: QuickAskToggleSource::Tray,
                        prefill_prompt: None,
                        include_clipboard: Some(true),
                    });
                }
            }
            MENU_TOGGLE_TELEPROMPTER => {
                if let Some(win) = app.get_webview_window("island") {
                    if !win.is_visible().unwrap_or(true) {
                        let _ = win.show();
                    }
                }
                if let Some(state) = app.try_state::<AppState>() {
                    state
                        .events
                        .emit_teleprompter_toggle(TeleprompterTogglePayload {
                            source: TeleprompterToggleSource::Tray,
                        });
                }
            }
            MENU_OPEN_SETTINGS => {
                let app_handle = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    if let Err(err) = open_or_focus_settings(&app_handle) {
                        warn!(error = %err, "Failed to open settings window from tray");
                    }
                });
            }
            MENU_COPY_MCP_CONFIG => {
                if let Some(state) = app.try_state::<AppState>() {
                    let info = state.mcp.get_connection_info();
                    if let Err(err) = app.clipboard().write_text(info.config_snippet) {
                        warn!(error = %err, "Failed to copy MCP config to clipboard");
                    }
                }
            }
            MENU_QUIT => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(win) = app.get_webview_window("island") {
                    let visible = win.is_visible().unwrap_or(true);
                    if visible {
                        let _ = win.hide();
                    } else {
                        let _ = win.show();
                    }
                }
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    builder
        .build(app)
        .map_err(|e| format!("Failed to build tray icon: {e}"))?;
    Ok(())
}

fn start_media_poller(
    platform: Arc<dyn crate::platform::PlatformAdapter>,
    lyrics: LyricsService,
    events: EventBus,
) {
    tauri::async_runtime::spawn(async move {
        let mut last_snapshot = None;
        let mut interval = tokio::time::interval(Duration::from_millis(500));
        loop {
            interval.tick().await;
            let platform_ref = platform.clone();
            let lyrics_ref = lyrics.clone();
            let next_snapshot = tokio::task::spawn_blocking(move || {
                let mut snap = platform_ref.get_media_snapshot();
                if let Some(ref mut s) = snap {
                    lyrics_ref.enrich_snapshot(s);
                } else {
                    lyrics_ref.reset_clock();
                }
                snap
            })
            .await
            .ok()
            .flatten();

            if next_snapshot != last_snapshot {
                last_snapshot = next_snapshot.clone();
                events.emit_media_updated(next_snapshot);
            }
        }
    });
}

fn start_context_and_av_poller(
    platform: Arc<dyn crate::platform::PlatformAdapter>,
    last_foreground: Arc<Mutex<Option<ForegroundContext>>>,
    events: EventBus,
) {
    tauri::async_runtime::spawn(async move {
        let mut last_ctx = None;
        let mut last_av = None;
        let mut interval = tokio::time::interval(Duration::from_secs(3));
        loop {
            interval.tick().await;
            let platform_ref = platform.clone();
            let (next_ctx, next_av) = tokio::task::spawn_blocking(move || {
                (
                    platform_ref.get_frontmost_context(),
                    platform_ref.get_av_device_state(),
                )
            })
            .await
            .unwrap_or((
                None,
                crate::models::AvDeviceState {
                    camera_active: false,
                    mic_active: false,
                    active_app: None,
                },
            ));

            if let Some(ctx) = next_ctx {
                if last_ctx.as_ref() != Some(&ctx) {
                    if let Ok(mut guard) = last_foreground.lock() {
                        *guard = Some(ctx.clone());
                    }
                    events.emit_context_changed(ctx.clone());
                    last_ctx = Some(ctx);
                }
            }
            if last_av.as_ref() != Some(&next_av) {
                events.emit_device_av_changed(next_av.clone());
                last_av = Some(next_av);
            }
        }
    });
}

fn start_agent_discovery_poller(agent_discovery: AgentDiscoveryService) {
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(15));
        loop {
            interval.tick().await;
            let discovery = agent_discovery.clone();
            let _ = tokio::task::spawn_blocking(move || discovery.poll_once()).await;
        }
    });
}

fn start_guard_notification_poller(
    guard: NotificationGuardService,
    platform: Arc<dyn PlatformAdapter>,
) {
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(4));
        loop {
            interval.tick().await;
            let guard_clone = guard.clone();
            let platform_clone = platform.clone();
            let _ = tokio::task::spawn_blocking(move || {
                guard_clone.poll_and_ingest_from_platform(platform_clone.as_ref())
            })
            .await;
        }
    });
}
