use std::sync::Arc;

use crate::models::{
    AppContextCategory, AvDeviceState, DisplayMetrics, ForegroundContext, MediaCommand,
    MediaSnapshot, SystemMetrics,
};

#[cfg(target_os = "windows")]
mod windows;

#[cfg(target_os = "macos")]
mod macos;

pub const ISLAND_CANVAS_WIDTH: f64 = 760.0;
#[allow(dead_code)]
pub const ISLAND_CANVAS_HEIGHT: f64 = 380.0;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClipboardReadResult {
    Text(String),
    EmptyOrSensitive,
    Busy,
}

pub trait PlatformAdapter: Send + Sync {
    /// Configure the main island window as non-activating, topmost, tool/floating panel
    /// and position it at the top-center of the target display.
    fn configure_island_window(
        &self,
        window: &tauri::WebviewWindow,
        display_index: usize,
        top_offset_px: i32,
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

    /// Query geometry, scale factor, safe area and notch metrics for the active display.
    fn get_display_metrics(
        &self,
        window: &tauri::WebviewWindow,
        display_index: usize,
        top_offset_px: i32,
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
        top_offset_px: i32,
    ) -> Result<DisplayMetrics, String> {
        Ok(DisplayMetrics {
            display_id: "default".to_string(),
            name: "Default Display".to_string(),
            screen_width: 1920.0,
            screen_height: 1080.0,
            scale_factor: 1.0,
            safe_area_top: 0.0,
            safe_area_bottom: 0.0,
            has_notch: false,
            notch_rect: None,
            canvas_origin_x: (1920.0 - ISLAND_CANVAS_WIDTH) / 2.0,
            canvas_origin_y: top_offset_px as f64,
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
