use std::sync::Arc;

use crate::models::{
    AppContextCategory, AvDeviceState, DisplayMetrics, DockEdge, ForegroundContext,
    GuardListenerAccessStatus, GuardListenerStatus, MediaCommand, MediaSnapshot, SystemMetrics,
};

#[cfg(target_os = "windows")]
mod windows;

#[cfg(target_os = "macos")]
mod macos;

pub const ISLAND_CANVAS_WIDTH: f64 = 820.0;
pub const ISLAND_CANVAS_HEIGHT: f64 = 640.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CanvasPlacement {
    pub canvas_origin_x: f64,
    pub canvas_origin_y: f64,
    pub anchor_local_x: f64,
    pub anchor_local_y: f64,
}

#[allow(clippy::too_many_arguments)]
pub fn compute_canvas_placement(
    mon_x: f64,
    mon_y: f64,
    screen_w: f64,
    screen_h: f64,
    safe_top: f64,
    safe_bottom: f64,
    dock_edge: DockEdge,
    dock_position_ratio: f64,
) -> CanvasPlacement {
    let ratio = if dock_position_ratio.is_finite() {
        dock_position_ratio.clamp(0.0, 1.0)
    } else {
        0.5
    };

    match dock_edge {
        DockEdge::Top => {
            let margin_x = 140.0_f64.min(screen_w / 2.0);
            let span_x = (screen_w - 2.0 * margin_x).max(0.0);
            let anchor_x = mon_x + margin_x + ratio * span_x;
            let max_origin_x = (mon_x + screen_w - ISLAND_CANVAS_WIDTH).max(mon_x);
            let canvas_origin_x = (anchor_x - ISLAND_CANVAS_WIDTH / 2.0).clamp(mon_x, max_origin_x);
            let canvas_origin_y = mon_y;
            let anchor_local_x =
                (anchor_x - canvas_origin_x).clamp(120.0, ISLAND_CANVAS_WIDTH - 120.0);
            CanvasPlacement {
                canvas_origin_x,
                canvas_origin_y,
                anchor_local_x,
                anchor_local_y: 24.0,
            }
        }
        DockEdge::Left | DockEdge::Right => {
            let canvas_origin_x = if dock_edge == DockEdge::Left {
                mon_x
            } else {
                (mon_x + screen_w - ISLAND_CANVAS_WIDTH).max(mon_x)
            };
            let work_top = mon_y + safe_top.max(0.0);
            let work_bottom = (mon_y + screen_h - safe_bottom.max(0.0)).max(work_top + 200.0);
            let work_h = work_bottom - work_top;
            let margin_y = 90.0_f64.min(work_h / 2.0);
            let span_y = (work_h - 2.0 * margin_y).max(0.0);
            let anchor_y = work_top + margin_y + ratio * span_y;
            let max_origin_y = (work_bottom - ISLAND_CANVAS_HEIGHT).max(mon_y);
            let min_origin_y = work_top.min(max_origin_y);
            let canvas_origin_y = (anchor_y - 180.0).clamp(min_origin_y, max_origin_y);
            let anchor_local_x = if dock_edge == DockEdge::Left {
                21.0
            } else {
                ISLAND_CANVAS_WIDTH - 21.0
            };
            let anchor_local_y =
                (anchor_y - canvas_origin_y).clamp(72.0, ISLAND_CANVAS_HEIGHT - 72.0);
            CanvasPlacement {
                canvas_origin_x,
                canvas_origin_y,
                anchor_local_x,
                anchor_local_y,
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn snap_cursor_to_dock(
    cursor_x: f64,
    cursor_y: f64,
    mon_x: f64,
    mon_y: f64,
    screen_w: f64,
    screen_h: f64,
    safe_top: f64,
    safe_bottom: f64,
) -> (DockEdge, f64) {
    let d_top = (cursor_y - mon_y).max(0.0);
    let d_left = (cursor_x - mon_x).max(0.0);
    let d_right = (mon_x + screen_w - cursor_x).max(0.0);

    let edge = if d_left <= 110.0 && d_left <= d_right && d_top >= 48.0 {
        DockEdge::Left
    } else if d_right <= 110.0 && d_right < d_left && d_top >= 48.0 {
        DockEdge::Right
    } else if d_top <= d_left && d_top <= d_right {
        DockEdge::Top
    } else if d_left <= d_right {
        DockEdge::Left
    } else {
        DockEdge::Right
    };

    let ratio = match edge {
        DockEdge::Top => {
            let margin_x = 140.0_f64.min(screen_w / 2.0);
            let span_x = (screen_w - 2.0 * margin_x).max(1.0);
            ((cursor_x - mon_x - margin_x) / span_x).clamp(0.0, 1.0)
        }
        DockEdge::Left | DockEdge::Right => {
            let work_top = mon_y + safe_top.max(0.0);
            let work_bottom = (mon_y + screen_h - safe_bottom.max(0.0)).max(work_top + 200.0);
            let work_h = work_bottom - work_top;
            let margin_y = 90.0_f64.min(work_h / 2.0);
            let span_y = (work_h - 2.0 * margin_y).max(1.0);
            ((cursor_y - work_top - margin_y) / span_y).clamp(0.0, 1.0)
        }
    };

    (edge, ratio)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClipboardReadResult {
    Text(String),
    EmptyOrSensitive,
    Busy,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CapturedSystemNotification {
    pub id: u32,
    pub source: String,
    pub title: String,
    pub body: String,
}

pub trait PlatformAdapter: Send + Sync {
    /// Configure the main island window as non-activating, topmost, tool/floating panel
    /// and position it according to the configured dock edge & ratio on the target display.
    fn configure_island_window(
        &self,
        window: &tauri::WebviewWindow,
        display_index: usize,
        top_offset_px: i32,
        dock_edge: DockEdge,
        dock_position_ratio: f64,
    ) -> Result<(), String>;

    /// Move the island window in logical screen coordinates without activating it.
    fn move_island_window_logical(
        &self,
        window: &tauri::WebviewWindow,
        logical_x: f64,
        logical_y: f64,
        scale_factor: f64,
    ) -> Result<(), String>;

    /// Dynamically toggle whether the island window can take keyboard focus.
    fn set_window_focusable(
        &self,
        window: &tauri::WebviewWindow,
        focusable: bool,
    ) -> Result<(), String>;

    /// Toggle screen capture / screen sharing exclusion (WDA_EXCLUDEFROMCAPTURE / NSWindowSharingNone).
    fn set_capture_excluded(
        &self,
        window: &tauri::WebviewWindow,
        excluded: bool,
    ) -> Result<bool, String>;

    /// Query geometry, scale factor, safe area, notch and anchor metrics for the active display.
    fn get_display_metrics(
        &self,
        window: &tauri::WebviewWindow,
        display_index: usize,
        top_offset_px: i32,
        dock_edge: DockEdge,
        dock_position_ratio: f64,
    ) -> Result<DisplayMetrics, String>;

    /// Inspect currently focused foreground application context.
    fn get_frontmost_context(&self) -> Option<ForegroundContext>;

    /// Query the OS active media session snapshot (SMTC / NowPlaying).
    fn get_media_snapshot(&self) -> Option<MediaSnapshot>;

    /// Send a media transport command to the active OS media session.
    fn send_media_command(&self, cmd: MediaCommand) -> Result<(), String>;

    /// Detect whether camera or microphone is currently in use by an external application.
    fn get_av_device_state(&self) -> AvDeviceState;

    /// Initiate a native OS drag-and-drop session out of AirShelf to external apps.
    fn start_file_drag(
        &self,
        window: &tauri::WebviewWindow,
        paths: Vec<String>,
    ) -> Result<(), String>;

    /// Query the current foreground top-level window id (Windows HWND).
    fn get_foreground_window_id(&self) -> Option<i64>;

    /// Simulate pasting the clipboard content into the previously active app.
    /// When `expected_window_id` is `Some`, the paste is skipped (with a clear error) if the
    /// foreground window changed, preventing text from landing in the wrong application.
    fn paste_to_previous_app(&self, expected_window_id: Option<i64>) -> Result<(), String>;

    /// Bring an already-running source application window to the foreground by name/title.
    /// Returns `Ok(true)` when a matching window was activated, `Ok(false)` when none matched
    /// or the platform has no native implementation.
    fn activate_app_by_name(&self, source: &str) -> Result<bool, String>;

    /// Query global cursor position in physical screen pixels (for hit-test & drag-wake).
    fn get_cursor_position(&self) -> Option<(i32, i32)>;

    /// Query whether primary (left) mouse button is currently pressed globally.
    fn is_left_mouse_button_down(&self) -> bool;

    /// Non-invasive OS idle time in seconds since the last keyboard or mouse input.
    /// Strictly reads only idle timestamps — never captures keystrokes or hooks input.
    fn get_last_input_idle_secs(&self) -> Option<u64>;

    /// Sample OS telemetry: CPU, memory, network throughput, master volume & battery.
    fn sample_system_metrics(&self) -> SystemMetrics;

    /// Cheap OS clipboard change counter for diff-only polling.
    fn get_clipboard_sequence(&self) -> Option<u32>;

    /// Reads clipboard plain text only when no password-manager privacy/exclude marker is present.
    /// Distinguishes transient clipboard lock (`Busy`) from normal empty/sensitive states.
    fn read_clipboard_text_if_safe(&self) -> ClipboardReadResult;

    /// Writes plain UTF-8 text to the OS clipboard cleanly.
    fn write_clipboard_text(&self, text: &str) -> Result<(), String>;

    /// Enable or disable launching the app at user login. Returns the resulting enabled state.
    fn set_autostart(&self, enabled: bool) -> Result<bool, String>;

    /// Whether the app is currently registered to launch at user login.
    fn is_autostart_enabled(&self) -> bool;

    /// Returns the executable stem of the foreground window when it covers >=95% of its monitor.
    fn foreground_fullscreen_app(&self) -> Option<String>;

    /// Opens an external URL through the OS shell, restricted to safe schemes.
    fn open_external_url(&self, url: &str) -> Result<(), String>;

    /// Query whether the OS system notification listener is supported & authorized.
    fn get_notification_listener_status(&self) -> GuardListenerStatus {
        GuardListenerStatus {
            supported: false,
            access_status: GuardListenerAccessStatus::Unsupported,
            enabled: false,
            captured_count: 0,
            detail: "当前平台暂不支持系统通知中心自动监听".to_string(),
        }
    }

    /// Prompt or request OS permission for the system notification listener.
    fn request_notification_listener_access(&self) -> GuardListenerStatus {
        self.get_notification_listener_status()
    }

    /// Poll currently visible OS toast notifications for Notification Guard auto-ingest.
    fn poll_system_notifications(&self) -> Vec<CapturedSystemNotification> {
        Vec::new()
    }
}

pub fn create_platform_adapter() -> Arc<dyn PlatformAdapter> {
    #[cfg(target_os = "windows")]
    {
        Arc::new(windows::WindowsPlatformAdapter::new())
    }
    #[cfg(target_os = "macos")]
    {
        Arc::new(macos::MacosPlatformAdapter::new())
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        Arc::new(FallbackPlatformAdapter)
    }
}

pub fn classify_app_category(app_name: &str, title: &str) -> AppContextCategory {
    let app = app_name.to_lowercase();
    let title_lc = title.to_lowercase();

    if [
        "code",
        "cursor",
        "windsurf",
        "idea",
        "pycharm",
        "webstorm",
        "goland",
        "clion",
        "xcode",
        "terminal",
        "windowsterminal",
        "iterm",
        "warp",
        "powershell",
        "cmd",
        "zed",
    ]
    .iter()
    .any(|kw| app.contains(kw))
    {
        return AppContextCategory::Code;
    }

    if [
        "photoshop",
        "figma",
        "illustrator",
        "sketch",
        "jianying",
        "capcut",
        "premiere",
        "afterfx",
        "blender",
        "davinci",
    ]
    .iter()
    .any(|kw| app.contains(kw))
    {
        return AppContextCategory::Design;
    }

    if [
        "wechat",
        "weixin",
        "feishu",
        "lark",
        "dingtalk",
        "slack",
        "discord",
        "telegram",
        "qq",
        "teams",
        "outlook",
        "mail",
    ]
    .iter()
    .any(|kw| app.contains(kw))
    {
        return AppContextCategory::Chat;
    }

    if [
        "excel",
        "winword",
        "powerpnt",
        "acrobat",
        "notion",
        "obsidian",
        "wps",
        "chrome",
        "msedge",
        "firefox",
        "safari",
        "arc",
    ]
    .iter()
    .any(|kw| app.contains(kw))
        || title_lc.contains(".pdf")
        || title_lc.contains(".xlsx")
    {
        return AppContextCategory::Docs;
    }

    AppContextCategory::Other
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
struct FallbackPlatformAdapter;

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
impl PlatformAdapter for FallbackPlatformAdapter {
    fn configure_island_window(
        &self,
        _window: &tauri::WebviewWindow,
        _display_index: usize,
        _top_offset_px: i32,
        _dock_edge: DockEdge,
        _dock_position_ratio: f64,
    ) -> Result<(), String> {
        Ok(())
    }

    fn move_island_window_logical(
        &self,
        _window: &tauri::WebviewWindow,
        _logical_x: f64,
        _logical_y: f64,
        _scale_factor: f64,
    ) -> Result<(), String> {
        Ok(())
    }

    fn set_window_focusable(
        &self,
        _window: &tauri::WebviewWindow,
        _focusable: bool,
    ) -> Result<(), String> {
        Ok(())
    }

    fn set_capture_excluded(
        &self,
        _window: &tauri::WebviewWindow,
        _excluded: bool,
    ) -> Result<bool, String> {
        Ok(false)
    }

    fn get_display_metrics(
        &self,
        _window: &tauri::WebviewWindow,
        _display_index: usize,
        _top_offset_px: i32,
        dock_edge: DockEdge,
        dock_position_ratio: f64,
    ) -> Result<DisplayMetrics, String> {
        let placement = compute_canvas_placement(
            0.0,
            0.0,
            1920.0,
            1080.0,
            0.0,
            48.0,
            dock_edge,
            dock_position_ratio,
        );
        Ok(DisplayMetrics {
            display_id: "default".to_string(),
            name: "Default Display".to_string(),
            screen_width: 1920.0,
            screen_height: 1080.0,
            scale_factor: 1.0,
            safe_area_top: 0.0,
            safe_area_bottom: 48.0,
            has_notch: false,
            notch_rect: None,
            canvas_origin_x: placement.canvas_origin_x,
            canvas_origin_y: placement.canvas_origin_y,
            anchor_local_x: placement.anchor_local_x,
            anchor_local_y: placement.anchor_local_y,
        })
    }

    fn get_frontmost_context(&self) -> Option<ForegroundContext> {
        None
    }

    fn get_media_snapshot(&self) -> Option<MediaSnapshot> {
        None
    }

    fn send_media_command(&self, _cmd: MediaCommand) -> Result<(), String> {
        Err("Media control is not supported on this platform".to_string())
    }

    fn get_av_device_state(&self) -> AvDeviceState {
        AvDeviceState {
            camera_active: false,
            mic_active: false,
            active_app: None,
        }
    }

    fn start_file_drag(
        &self,
        _window: &tauri::WebviewWindow,
        _paths: Vec<String>,
    ) -> Result<(), String> {
        Err("Native file drag is not supported on this platform".to_string())
    }

    fn get_foreground_window_id(&self) -> Option<i64> {
        None
    }

    fn paste_to_previous_app(&self, _expected_window_id: Option<i64>) -> Result<(), String> {
        Err("Simulated paste is not supported on this platform".to_string())
    }

    fn activate_app_by_name(&self, _source: &str) -> Result<bool, String> {
        Ok(false)
    }

    fn get_cursor_position(&self) -> Option<(i32, i32)> {
        None
    }

    fn is_left_mouse_button_down(&self) -> bool {
        false
    }

    fn get_last_input_idle_secs(&self) -> Option<u64> {
        None
    }

    fn sample_system_metrics(&self) -> SystemMetrics {
        SystemMetrics::default()
    }

    fn get_clipboard_sequence(&self) -> Option<u32> {
        None
    }

    fn read_clipboard_text_if_safe(&self) -> ClipboardReadResult {
        ClipboardReadResult::EmptyOrSensitive
    }

    fn write_clipboard_text(&self, _text: &str) -> Result<(), String> {
        Err("Clipboard write is not supported on this platform".to_string())
    }

    fn set_autostart(&self, _enabled: bool) -> Result<bool, String> {
        Ok(false)
    }

    fn is_autostart_enabled(&self) -> bool {
        false
    }

    fn foreground_fullscreen_app(&self) -> Option<String> {
        None
    }

    fn open_external_url(&self, _url: &str) -> Result<(), String> {
        Err("Opening external URLs is not supported on this platform".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compute_canvas_placement_handles_top_left_and_right_clamping() {
        // Top center on 1920x1080
        let top_mid = compute_canvas_placement(0.0, 0.0, 1920.0, 1080.0, 0.0, 48.0, DockEdge::Top, 0.5);
        assert!((top_mid.canvas_origin_x - 550.0).abs() < 1e-6);
        assert!((top_mid.canvas_origin_y - 0.0).abs() < 1e-6);
        assert!((top_mid.anchor_local_x - 410.0).abs() < 1e-6);
        assert!((top_mid.anchor_local_y - 24.0).abs() < 1e-6);

        // Top far left & far right clamp canvas origin within monitor bounds
        let top_left = compute_canvas_placement(0.0, 0.0, 1920.0, 1080.0, 0.0, 48.0, DockEdge::Top, 0.0);
        assert!((top_left.canvas_origin_x - 0.0).abs() < 1e-6);
        assert!((top_left.anchor_local_x - 140.0).abs() < 1e-6);

        let top_right = compute_canvas_placement(0.0, 0.0, 1920.0, 1080.0, 0.0, 48.0, DockEdge::Top, 1.0);
        assert!((top_right.canvas_origin_x - (1920.0 - ISLAND_CANVAS_WIDTH)).abs() < 1e-6);
        assert!((top_right.anchor_local_x - (1780.0 - (1920.0 - ISLAND_CANVAS_WIDTH))).abs() < 1e-6);

        // Left dock top / mid / bottom
        let left_top = compute_canvas_placement(0.0, 0.0, 1920.0, 1080.0, 0.0, 48.0, DockEdge::Left, 0.0);
        assert!((left_top.canvas_origin_x - 0.0).abs() < 1e-6);
        assert!((left_top.canvas_origin_y - 0.0).abs() < 1e-6);
        assert!((left_top.anchor_local_x - 21.0).abs() < 1e-6);
        assert!((left_top.anchor_local_y - 90.0).abs() < 1e-6);

        let left_bottom =
            compute_canvas_placement(0.0, 0.0, 1920.0, 1080.0, 0.0, 48.0, DockEdge::Left, 1.0);
        assert!((left_bottom.canvas_origin_y - (1032.0 - ISLAND_CANVAS_HEIGHT)).abs() < 1e-6);
        assert!(left_bottom.anchor_local_y <= ISLAND_CANVAS_HEIGHT - 72.0 + 1e-6);

        // Right dock flushes canvas right edge to monitor right edge
        let right_mid =
            compute_canvas_placement(1920.0, 0.0, 1920.0, 1080.0, 0.0, 48.0, DockEdge::Right, 0.5);
        assert!((right_mid.canvas_origin_x - (3840.0 - ISLAND_CANVAS_WIDTH)).abs() < 1e-6);
        assert!((right_mid.anchor_local_x - (ISLAND_CANVAS_WIDTH - 21.0)).abs() < 1e-6);

        // Non-finite ratio safely falls back to 0.5
        let nan_case =
            compute_canvas_placement(0.0, 0.0, 1920.0, 1080.0, 0.0, 48.0, DockEdge::Top, f64::NAN);
        assert!((nan_case.canvas_origin_x - 550.0).abs() < 1e-6);
    }

    #[test]
    fn snap_cursor_to_dock_picks_closest_edge_and_resolves_corners() {
        // Top center
        let (edge, ratio) = snap_cursor_to_dock(960.0, 22.0, 0.0, 0.0, 1920.0, 1080.0, 0.0, 48.0);
        assert_eq!(edge, DockEdge::Top);
        assert!((ratio - 0.5).abs() < 1e-6);

        // Left edge middle
        let (edge_l, ratio_l) =
            snap_cursor_to_dock(35.0, 516.0, 0.0, 0.0, 1920.0, 1080.0, 0.0, 48.0);
        assert_eq!(edge_l, DockEdge::Left);
        assert!((ratio_l - 0.5).abs() < 1e-6);

        // Right edge middle
        let (edge_r, _) = snap_cursor_to_dock(1885.0, 516.0, 0.0, 0.0, 1920.0, 1080.0, 0.0, 48.0);
        assert_eq!(edge_r, DockEdge::Right);

        // Corner bias: close to right edge & >= 48px down -> Right beats Top
        let (edge_tr, _) =
            snap_cursor_to_dock(1840.0, 75.0, 0.0, 0.0, 1920.0, 1080.0, 0.0, 48.0);
        assert_eq!(edge_tr, DockEdge::Right);

        // Very close to top bar (< 48px) and > 110px away from right edge -> Top
        let (edge_top_near_right, _) =
            snap_cursor_to_dock(1700.0, 20.0, 0.0, 0.0, 1920.0, 1080.0, 0.0, 48.0);
        assert_eq!(edge_top_near_right, DockEdge::Top);
    }
}
