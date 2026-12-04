use std::ffi::c_void;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine};
use tracing::{debug, warn};
use windows::core::{implement, HSTRING, PCWSTR, PWSTR};
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession,
    GlobalSystemMediaTransportControlsSessionManager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus,
};
use windows::Storage::Streams::{DataReader, IRandomAccessStreamReference};
use windows::UI::Notifications::Management::{
    UserNotificationListener, UserNotificationListenerAccessStatus,
};
use windows::UI::Notifications::NotificationKinds;
use windows::Win32::Foundation::{
    CloseHandle, GlobalFree, BOOL, DRAGDROP_S_CANCEL, DRAGDROP_S_DROP,
    DRAGDROP_S_USEDEFAULTCURSORS, DV_E_FORMATETC, ERROR_FILE_NOT_FOUND, ERROR_MORE_DATA,
    ERROR_NO_MORE_ITEMS, E_NOTIMPL, FILETIME, HANDLE, HGLOBAL, HWND, LPARAM, LRESULT, MAX_PATH,
    POINT, RECT, S_FALSE, S_OK, WPARAM,
};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
use windows::Win32::NetworkManagement::IpHelper::{FreeMibTable, GetIfTable2, MIB_IF_TABLE2};
use windows::Win32::NetworkManagement::Ndis::IfOperStatusUp;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, IAdviseSink, IDataObject, IDataObject_Impl,
    IEnumFORMATETC, IEnumSTATDATA, CLSCTX_ALL, COINIT_MULTITHREADED, DATADIR_GET, DVASPECT_CONTENT,
    FORMATETC, STGMEDIUM, STGMEDIUM_0, TYMED_HGLOBAL,
};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, GetClipboardSequenceNumber,
    IsClipboardFormatAvailable, OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
};
use windows::Win32::System::Memory::{
    GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE, GMEM_ZEROINIT,
};
use windows::Win32::System::Ole::{
    DoDragDrop, IDropSource, IDropSource_Impl, OleInitialize, OleUninitialize, CF_HDROP,
    CF_UNICODETEXT, DROPEFFECT, DROPEFFECT_COPY, DROPEFFECT_LINK, DROPEFFECT_MOVE,
    DROPEFFECT_NONE,
};
use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegEnumKeyExW, RegOpenKeyExW, RegQueryValueExW,
    RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE, REG_OPTION_NON_VOLATILE,
    REG_QWORD, REG_SZ, REG_VALUE_TYPE,
};
use windows::Win32::System::SystemInformation::{
    GetTickCount, GlobalMemoryStatusEx, MEMORYSTATUSEX,
};
use windows::Win32::System::SystemServices::MODIFIERKEYS_FLAGS;
use windows::Win32::System::Threading::{
    GetCurrentThreadId, GetSystemTimes, OpenProcess, QueryFullProcessImageNameW,
    PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, GetLastInputInfo, ReleaseCapture, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD,
    KEYBDINPUT, KEYEVENTF_KEYUP, LASTINPUTINFO, VK_CONTROL, VK_LBUTTON, VK_MENU, VK_SHIFT, VK_V,
};
use windows::Win32::UI::Shell::{
    DefSubclassProc, RemoveWindowSubclass, SHCreateStdEnumFmtEtc, SetWindowSubclass, ShellExecuteW,
    DROPFILES,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClassNameW, GetCursorPos, GetForegroundWindow, GetWindowLongPtrW,
    GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible,
    SetForegroundWindow, SetWindowDisplayAffinity, SetWindowLongPtrW, SetWindowPos, ShowWindow,
    GWL_EXSTYLE, HWND_TOPMOST, MA_NOACTIVATE, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOSIZE, SW_RESTORE, SW_SHOW, SW_SHOWNORMAL, WDA_EXCLUDEFROMCAPTURE, WDA_MONITOR, WDA_NONE,
    WM_MOUSEACTIVATE, WM_NCDESTROY, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
};

use crate::models::{
    now_millis, AvDeviceState, DisplayMetrics, DockEdge, ForegroundContext,
    GuardListenerAccessStatus, GuardListenerStatus, MediaCommand, MediaControlAction,
    MediaSnapshot, SystemMetrics,
};
use crate::platform::{
    classify_app_category, compute_canvas_placement, CapturedSystemNotification,
    ClipboardReadResult, PlatformAdapter,
};

const ISLAND_SUBCLASS_ID: usize = 0x4953_4C44; // "ISLD"
const MK_LBUTTON_MASK: u32 = 0x0001;
const IF_TYPE_SOFTWARE_LOOPBACK: u32 = 24;
const MAX_CLIPBOARD_UTF16_UNITS: usize = 32 * 1024; // ~64KB limit
const AUTOSTART_RUN_KEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const AUTOSTART_VALUE_NAME: &str = "IslandAI";

#[derive(Debug, Clone, Copy)]
struct CpuTimesSample {
    idle: u64,
    kernel: u64,
    user: u64,
}

#[derive(Debug, Clone, Copy)]
struct NetBytesSample {
    at: Instant,
    in_bytes: u64,
    out_bytes: u64,
}

static ISLAND_FOCUSABLE: AtomicBool = AtomicBool::new(false);
static SUBCLASS_INSTALLED: AtomicBool = AtomicBool::new(false);

struct SelectedMonitor {
    display_id: String,
    name: String,
    mon_x: f64,
    mon_y: f64,
    phys_x: i32,
    phys_y: i32,
    phys_width: i32,
    phys_height: i32,
    screen_width: f64,
    screen_height: f64,
    scale_factor: f64,
}

/// RAII guard for COM multithreaded apartment initialization.
/// Calls `CoUninitialize` on drop only if `CoInitializeEx` returned `S_OK` or `S_FALSE`.
struct ComMtaGuard {
    should_uninit: bool,
}

impl ComMtaGuard {
    fn init() -> Self {
        let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        let should_uninit = hr == S_OK || hr == S_FALSE;
        Self { should_uninit }
    }
}

impl Drop for ComMtaGuard {
    fn drop(&mut self) {
        if self.should_uninit {
            unsafe {
                CoUninitialize();
            }
        }
    }
}

pub struct WindowsPlatformAdapter {
    island_hwnd: Arc<AtomicIsize>,
    prev_foreground_hwnd: Arc<AtomicIsize>,
    prev_cpu: Mutex<Option<CpuTimesSample>>,
    prev_net: Mutex<Option<NetBytesSample>>,
}

impl WindowsPlatformAdapter {
    pub fn new() -> Self {
        Self {
            island_hwnd: Arc::new(AtomicIsize::new(0)),
            prev_foreground_hwnd: Arc::new(AtomicIsize::new(0)),
            prev_cpu: Mutex::new(None),
            prev_net: Mutex::new(None),
        }
    }

    fn extract_hwnd(window: &tauri::WebviewWindow) -> Result<HWND, String> {
        let raw = window
            .hwnd()
            .map_err(|e| format!("Failed to get Win32 HWND: {e}"))?;
        Ok(HWND(raw.0))
    }

    fn run_on_hwnd_thread<F, T>(window: &tauri::WebviewWindow, f: F) -> Result<T, String>
    where
        F: FnOnce(HWND) -> Result<T, String> + Send + 'static,
        T: Send + 'static,
    {
        let hwnd = Self::extract_hwnd(window)?;
        let hwnd_thread = unsafe { GetWindowThreadProcessId(hwnd, None) };
        let current_thread = unsafe { GetCurrentThreadId() };

        if hwnd_thread != 0 && hwnd_thread == current_thread {
            return f(hwnd);
        }

        let (tx, rx) = mpsc::sync_channel(1);
        let win_clone = window.clone();
        window
            .run_on_main_thread(move || {
                let res = Self::extract_hwnd(&win_clone).and_then(f);
                let _ = tx.send(res);
            })
            .map_err(|e| format!("Failed to dispatch Win32 operation to UI thread: {e}"))?;

        rx.recv()
            .map_err(|_| "UI thread dropped before returning Win32 operation result".to_string())?
    }

    fn select_monitor(
        window: &tauri::WebviewWindow,
        display_index: usize,
    ) -> Result<SelectedMonitor, String> {
        let monitors = window
            .available_monitors()
            .map_err(|e| format!("Failed to enumerate monitors: {e}"))?;

        let monitor = monitors
            .get(display_index)
            .cloned()
            .or_else(|| window.primary_monitor().ok().flatten())
            .or_else(|| monitors.into_iter().next())
            .ok_or_else(|| "No monitor detected".to_string())?;

        let scale_factor = monitor.scale_factor().max(0.5);
        let pos = monitor.position();
        let size = monitor.size();
        let name = monitor
            .name()
            .cloned()
            .unwrap_or_else(|| format!("Display {}", display_index + 1));

        Ok(SelectedMonitor {
            display_id: format!("win-display-{display_index}"),
            name,
            mon_x: pos.x as f64 / scale_factor,
            mon_y: pos.y as f64 / scale_factor,
            phys_x: pos.x,
            phys_y: pos.y,
            phys_width: size.width as i32,
            phys_height: size.height as i32,
            screen_width: size.width as f64 / scale_factor,
            screen_height: size.height as f64 / scale_factor,
            scale_factor,
        })
    }
}

unsafe extern "system" fn island_subclass_proc(
    hwnd: HWND,
    u_msg: u32,
    w_param: WPARAM,
    l_param: LPARAM,
    u_id_subclass: usize,
    _dw_ref_data: usize,
) -> LRESULT {
    if u_msg == WM_NCDESTROY {
        let _ = RemoveWindowSubclass(hwnd, Some(island_subclass_proc), u_id_subclass);
        SUBCLASS_INSTALLED.store(false, Ordering::SeqCst);
        return DefSubclassProc(hwnd, u_msg, w_param, l_param);
    }
    if u_msg == WM_MOUSEACTIVATE && !ISLAND_FOCUSABLE.load(Ordering::Relaxed) {
        return LRESULT(MA_NOACTIVATE as isize);
    }
    DefSubclassProc(hwnd, u_msg, w_param, l_param)
}

impl PlatformAdapter for WindowsPlatformAdapter {
    fn configure_island_window(
        &self,
        window: &tauri::WebviewWindow,
        display_index: usize,
        top_offset_px: i32,
        dock_edge: DockEdge,
        dock_position_ratio: f64,
    ) -> Result<(), String> {
        let metrics = self.get_display_metrics(
            window,
            display_index,
            top_offset_px,
            dock_edge,
            dock_position_ratio,
        )?;
        let phys_x = (metrics.canvas_origin_x * metrics.scale_factor).round() as i32;
        let phys_y = (metrics.canvas_origin_y * metrics.scale_factor).round() as i32;

        let island_hwnd_store = Arc::clone(&self.island_hwnd);
        Self::run_on_hwnd_thread(window, move |hwnd| {
            island_hwnd_store.store(hwnd.0 as isize, Ordering::SeqCst);
            unsafe {
                let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
                let new_style = ex_style
                    | (WS_EX_NOACTIVATE.0 as isize)
                    | (WS_EX_TOOLWINDOW.0 as isize)
                    | (WS_EX_TOPMOST.0 as isize);
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, new_style);

                if !SUBCLASS_INSTALLED.swap(true, Ordering::SeqCst) {
                    let installed =
                        SetWindowSubclass(hwnd, Some(island_subclass_proc), ISLAND_SUBCLASS_ID, 0);
                    if !installed.as_bool() {
                        SUBCLASS_INSTALLED.store(false, Ordering::SeqCst);
                        warn!("SetWindowSubclass returned false; relying on WS_EX_NOACTIVATE");
                    }
                }

                let _ = SetWindowPos(
                    hwnd,
                    HWND_TOPMOST,
                    phys_x,
                    phys_y,
                    0,
                    0,
                    SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
                );
            }
            ISLAND_FOCUSABLE.store(false, Ordering::SeqCst);
            Ok(())
        })?;

        debug!(
            x = metrics.canvas_origin_x,
            y = metrics.canvas_origin_y,
            scale = metrics.scale_factor,
            ?dock_edge,
            "Configured Windows island window"
        );
        Ok(())
    }

    fn move_island_window_logical(
        &self,
        window: &tauri::WebviewWindow,
        logical_x: f64,
        logical_y: f64,
        scale_factor: f64,
    ) -> Result<(), String> {
        let scale = scale_factor.max(0.5);
        let phys_x = (logical_x * scale).round() as i32;
        let phys_y = (logical_y * scale).round() as i32;
        Self::run_on_hwnd_thread(window, move |hwnd| {
            unsafe {
                let _ = SetWindowPos(
                    hwnd,
                    HWND_TOPMOST,
                    phys_x,
                    phys_y,
                    0,
                    0,
                    SWP_NOSIZE | SWP_NOACTIVATE,
                );
            }
            Ok(())
        })
    }

    fn set_window_focusable(
        &self,
        window: &tauri::WebviewWindow,
        focusable: bool,
    ) -> Result<(), String> {
        let prev_fg_store = Arc::clone(&self.prev_foreground_hwnd);
        Self::run_on_hwnd_thread(window, move |hwnd| {
            let was_focusable = ISLAND_FOCUSABLE.swap(focusable, Ordering::SeqCst);
            unsafe {
                if focusable && !was_focusable {
                    let fg = GetForegroundWindow();
                    if !fg.0.is_null() && fg != hwnd {
                        prev_fg_store.store(fg.0 as isize, Ordering::SeqCst);
                    }
                }

                let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
                let new_style = if focusable {
                    ex_style & !(WS_EX_NOACTIVATE.0 as isize)
                } else {
                    ex_style | (WS_EX_NOACTIVATE.0 as isize)
                };
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, new_style);
                let _ = SetWindowPos(
                    hwnd,
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
                );

                if focusable {
                    let _ = SetForegroundWindow(hwnd);
                } else if was_focusable {
                    let prev_raw = prev_fg_store.swap(0, Ordering::SeqCst);
                    if prev_raw != 0 && GetForegroundWindow() == hwnd {
                        let prev_hwnd = HWND(prev_raw as *mut c_void);
                        if IsWindow(prev_hwnd).as_bool() {
                            let _ = SetForegroundWindow(prev_hwnd);
                        }
                    }
                }
            }
            Ok(())
        })
    }

    fn set_capture_excluded(
        &self,
        window: &tauri::WebviewWindow,
        excluded: bool,
    ) -> Result<bool, String> {
        Self::run_on_hwnd_thread(window, move |hwnd| unsafe {
            if !excluded {
                SetWindowDisplayAffinity(hwnd, WDA_NONE)
                    .map_err(|e| format!("Failed to restore window display affinity: {e}"))?;
                return Ok(false);
            }

            if SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE).is_ok() {
                return Ok(true);
            }

            warn!("WDA_EXCLUDEFROMCAPTURE failed; falling back to WDA_MONITOR");
            match SetWindowDisplayAffinity(hwnd, WDA_MONITOR) {
                Ok(()) => Ok(true),
                Err(e) => Err(format!("Screen capture exclusion failed: {e}")),
            }
        })
    }

    fn get_display_metrics(
        &self,
        window: &tauri::WebviewWindow,
        display_index: usize,
        _top_offset_px: i32,
        dock_edge: DockEdge,
        dock_position_ratio: f64,
    ) -> Result<DisplayMetrics, String> {
        let mon = Self::select_monitor(window, display_index)?;

        let mut safe_area_top = 0.0;
        let mut safe_area_bottom = 0.0;

        unsafe {
            let center_pt = POINT {
                x: mon.phys_x + (mon.phys_width / 2),
                y: mon.phys_y + (mon.phys_height / 2),
            };
            let hmon = MonitorFromPoint(center_pt, MONITOR_DEFAULTTONEAREST);
            let mut info = MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if GetMonitorInfoW(hmon, &mut info).as_bool() {
                safe_area_top =
                    ((info.rcWork.top - info.rcMonitor.top).max(0) as f64) / mon.scale_factor;
                safe_area_bottom =
                    ((info.rcMonitor.bottom - info.rcWork.bottom).max(0) as f64) / mon.scale_factor;
            }
        }

        let placement = compute_canvas_placement(
            mon.mon_x,
            mon.mon_y,
            mon.screen_width,
            mon.screen_height,
            safe_area_top,
            safe_area_bottom,
            dock_edge,
            dock_position_ratio,
        );

        Ok(DisplayMetrics {
            display_id: mon.display_id,
            name: mon.name,
            screen_width: mon.screen_width,
            screen_height: mon.screen_height,
            scale_factor: mon.scale_factor,
            safe_area_top,
            safe_area_bottom,
            has_notch: false,
            notch_rect: None,
            canvas_origin_x: placement.canvas_origin_x,
            canvas_origin_y: placement.canvas_origin_y,
            anchor_local_x: placement.anchor_local_x,
            anchor_local_y: placement.anchor_local_y,
        })
    }

    fn get_frontmost_context(&self) -> Option<ForegroundContext> {
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.0.is_null() {
                return None;
            }

            let mut title_buf = [0u16; 512];
            let title_len = GetWindowTextW(hwnd, &mut title_buf);
            let title = if title_len > 0 {
                String::from_utf16_lossy(&title_buf[..title_len as usize])
            } else {
                String::new()
            };

            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid == 0 {
                return None;
            }

            let process_path = read_process_path(pid);
            let app_name = process_path
                .as_deref()
                .and_then(|p| Path::new(p).file_stem())
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| format!("pid-{pid}"));

            // Skip self process and empty desktop shell windows so clicking/hovering the island
            // never overwrites the user's real active work application context.
            if is_self_process_name(&app_name) {
                return None;
            }
            if title.trim().is_empty()
                || (app_name.eq_ignore_ascii_case("explorer")
                    && (title.eq_ignore_ascii_case("Program Manager")
                        || title.eq_ignore_ascii_case("Start")))
            {
                return None;
            }

            let category = classify_app_category(&app_name, &title);
            Some(ForegroundContext {
                app_name,
                title,
                category,
                process_path,
                url: None,
            })
        }
    }

    fn get_media_snapshot(&self) -> Option<MediaSnapshot> {
        std::panic::catch_unwind(query_smtc_snapshot)
            .ok()
            .flatten()
    }

    fn send_media_command(&self, cmd: MediaCommand) -> Result<(), String> {
        match std::panic::catch_unwind(move || dispatch_smtc_command(cmd)) {
            Ok(res) => res,
            Err(_) => Err("Media command panicked inside WinRT bridge".to_string()),
        }
    }

    fn get_av_device_state(&self) -> AvDeviceState {
        let camera_app = detect_active_consent_store_app("webcam");
        let mic_app = detect_active_consent_store_app("microphone");
        AvDeviceState {
            camera_active: camera_app.is_some(),
            mic_active: mic_app.is_some(),
            active_app: camera_app.or(mic_app),
        }
    }

    fn start_file_drag(
        &self,
        window: &tauri::WebviewWindow,
        paths: Vec<String>,
    ) -> Result<(), String> {
        let existing: Vec<String> = paths
            .into_iter()
            .filter(|p| Path::new(p).exists())
            .collect();
        if existing.is_empty() {
            return Err("No existing files available to drag".to_string());
        }

        Self::run_on_hwnd_thread(window, move |_hwnd| perform_ole_file_drag(&existing))
    }

    fn get_foreground_window_id(&self) -> Option<i64> {
        unsafe {
            let fg = GetForegroundWindow();
            let island = self.island_hwnd.load(Ordering::SeqCst);
            let prev = self.prev_foreground_hwnd.load(Ordering::SeqCst);
            resolve_foreground_target(fg.0 as isize, island, prev).map(|id| id as i64)
        }
    }

    fn paste_to_previous_app(&self, expected_window_id: Option<i64>) -> Result<(), String> {
        unsafe {
            let fg = GetForegroundWindow();
            let self_raw = self.island_hwnd.load(Ordering::SeqCst);
            if fg.0.is_null() || (self_raw != 0 && fg.0 as isize == self_raw) {
                return Err(
                    "焦点未切回原窗口，内容已复制至剪贴板，请直接按 Ctrl+V".to_string(),
                );
            }
            if !paste_target_matches(expected_window_id.map(|id| id as isize), fg.0 as isize) {
                return Err(
                    "原窗口已切换，内容已复制到剪贴板，请手动 Ctrl+V".to_string(),
                );
            }

            let make_key = |vk: windows::Win32::UI::Input::KeyboardAndMouse::VIRTUAL_KEY,
                            up: bool|
             -> INPUT {
                INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: vk,
                            wScan: 0,
                            dwFlags: if up {
                                KEYEVENTF_KEYUP
                            } else {
                                Default::default()
                            },
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                }
            };

            let mut inputs = Vec::with_capacity(6);
            // Release any lingering Alt / Shift modifiers from global shortcut invocation so
            // the synthesized paste is a clean Ctrl+V rather than Ctrl+Alt+Shift+V.
            if ((GetAsyncKeyState(VK_MENU.0 as i32) as u16) & 0x8000) != 0 {
                inputs.push(make_key(VK_MENU, true));
            }
            if ((GetAsyncKeyState(VK_SHIFT.0 as i32) as u16) & 0x8000) != 0 {
                inputs.push(make_key(VK_SHIFT, true));
            }

            inputs.push(make_key(VK_CONTROL, false));
            inputs.push(make_key(VK_V, false));
            inputs.push(make_key(VK_V, true));
            inputs.push(make_key(VK_CONTROL, true));

            let sent = SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
            if sent as usize != inputs.len() {
                return Err("SendInput did not deliver all paste keystrokes".to_string());
            }
        }
        Ok(())
    }

    fn activate_app_by_name(&self, source: &str) -> Result<bool, String> {
        let source = source.trim();
        if source.is_empty() {
            return Ok(false);
        }

        let mut search = ActivationSearch {
            source: source.to_string(),
            found_exe: None,
            found_title: None,
        };
        unsafe {
            let _ = EnumWindows(
                Some(activation_enum_proc),
                LPARAM(&mut search as *mut ActivationSearch as isize),
            );
        }

        let Some(hwnd) = search.found_exe.or(search.found_title) else {
            return Ok(false);
        };

        unsafe {
            if !IsWindow(hwnd).as_bool() {
                return Ok(false);
            }
            if IsIconic(hwnd).as_bool() {
                let _ = ShowWindow(hwnd, SW_RESTORE);
            } else {
                let _ = ShowWindow(hwnd, SW_SHOW);
            }
            let _ = SetForegroundWindow(hwnd);
        }

        // Foreground activation can be denied by Windows for background processes; verify the
        // actual outcome instead of claiming success merely because a window was found.
        std::thread::sleep(Duration::from_millis(50));
        Ok(unsafe { GetForegroundWindow() == hwnd })
    }

    fn get_cursor_position(&self) -> Option<(i32, i32)> {
        unsafe {
            let mut pt = POINT::default();
            if GetCursorPos(&mut pt).is_ok() {
                Some((pt.x, pt.y))
            } else {
                None
            }
        }
    }

    fn is_left_mouse_button_down(&self) -> bool {
        unsafe { ((GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16) & 0x8000) != 0 }
    }

    fn get_last_input_idle_secs(&self) -> Option<u64> {
        unsafe {
            let mut lii = LASTINPUTINFO {
                cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
                dwTime: 0,
            };
            if GetLastInputInfo(&mut lii).as_bool() {
                let now_tick = GetTickCount();
                let elapsed_ms = now_tick.wrapping_sub(lii.dwTime);
                // Guard against 1-tick kernel clock skew causing apparent ~49-day wraparound.
                if elapsed_ms > (u32::MAX / 2) {
                    Some(0)
                } else {
                    Some((elapsed_ms / 1000) as u64)
                }
            } else {
                None
            }
        }
    }

    fn sample_system_metrics(&self) -> SystemMetrics {
        let cpu_percent = sample_cpu_percent(&self.prev_cpu);
        let mem_percent = sample_mem_percent();
        let (net_down_kbps, net_up_kbps) = sample_net_kbps(&self.prev_net);
        let (battery_percent, is_charging) = sample_battery_status();
        let (volume_percent, is_muted) = sample_master_volume();

        SystemMetrics {
            cpu_percent,
            mem_percent,
            net_down_kbps,
            net_up_kbps,
            volume_percent,
            is_muted,
            battery_percent,
            is_charging,
            updated_at: now_millis(),
        }
    }

    fn get_clipboard_sequence(&self) -> Option<u32> {
        Some(unsafe { GetClipboardSequenceNumber() })
    }

    fn read_clipboard_text_if_safe(&self) -> ClipboardReadResult {
        let Ok(_guard) = ClipboardGuard::open() else {
            return ClipboardReadResult::Busy;
        };
        if is_clipboard_marked_sensitive() {
            return ClipboardReadResult::EmptyOrSensitive;
        }
        unsafe {
            if IsClipboardFormatAvailable(CF_UNICODETEXT.0 as u32).is_err() {
                return ClipboardReadResult::EmptyOrSensitive;
            }
            let Ok(handle) = GetClipboardData(CF_UNICODETEXT.0 as u32) else {
                return ClipboardReadResult::EmptyOrSensitive;
            };
            let hglobal = HGLOBAL(handle.0);
            let alloc_units = GlobalSize(hglobal) / std::mem::size_of::<u16>();
            if alloc_units == 0 {
                return ClipboardReadResult::EmptyOrSensitive;
            }

            let ptr = GlobalLock(hglobal) as *const u16;
            if ptr.is_null() {
                return ClipboardReadResult::EmptyOrSensitive;
            }

            let max_units = alloc_units.min(MAX_CLIPBOARD_UTF16_UNITS);
            let mut len = 0usize;
            let mut found_nul = false;
            while len < max_units {
                if *ptr.add(len) == 0 {
                    found_nul = true;
                    break;
                }
                len += 1;
            }

            let exceeded_limit = !found_nul && alloc_units >= MAX_CLIPBOARD_UTF16_UNITS;
            let outcome = if exceeded_limit || len == 0 {
                ClipboardReadResult::EmptyOrSensitive
            } else {
                let slice = std::slice::from_raw_parts(ptr, len);
                ClipboardReadResult::Text(String::from_utf16_lossy(slice))
            };
            let _ = GlobalUnlock(hglobal);
            outcome
        }
    }

    fn write_clipboard_text(&self, text: &str) -> Result<(), String> {
        let _guard = ClipboardGuard::open()?;
        let mut wide: Vec<u16> = text.encode_utf16().collect();
        wide.push(0);
        let byte_len = wide.len() * std::mem::size_of::<u16>();

        unsafe {
            EmptyClipboard().map_err(|e| format!("EmptyClipboard failed: {e}"))?;
            let hglobal = GlobalAlloc(GMEM_MOVEABLE, byte_len)
                .map_err(|e| format!("GlobalAlloc failed for clipboard: {e}"))?;
            let ptr = GlobalLock(hglobal);
            if ptr.is_null() {
                let _ = GlobalFree(hglobal);
                return Err("GlobalLock returned null when writing clipboard".to_string());
            }
            std::ptr::copy_nonoverlapping(wide.as_ptr() as *const u8, ptr as *mut u8, byte_len);
            let _ = GlobalUnlock(hglobal);

            if let Err(err) = SetClipboardData(CF_UNICODETEXT.0 as u32, HANDLE(hglobal.0)) {
                let _ = GlobalFree(hglobal);
                return Err(format!("SetClipboardData failed: {err}"));
            }
        }
        Ok(())
    }

    fn set_autostart(&self, enabled: bool) -> Result<bool, String> {
        let run_key = HSTRING::from(AUTOSTART_RUN_KEY);
        let value_name = HSTRING::from(AUTOSTART_VALUE_NAME);

        unsafe {
            let mut hkey = HKEY::default();
            if enabled {
                let exe = std::env::current_exe()
                    .map_err(|e| format!("无法获取当前程序路径以设置开机自启: {e}"))?;
                let command = quote_autostart_command(&exe.to_string_lossy());

                let status = RegCreateKeyExW(
                    HKEY_CURRENT_USER,
                    &run_key,
                    0,
                    PCWSTR::null(),
                    REG_OPTION_NON_VOLATILE,
                    KEY_SET_VALUE | KEY_READ,
                    None,
                    &mut hkey,
                    None,
                );
                if status.is_err() {
                    return Err(format!("打开开机自启注册表键失败: {status:?}"));
                }

                let mut wide: Vec<u16> = command.encode_utf16().collect();
                wide.push(0);
                let bytes =
                    std::slice::from_raw_parts(wide.as_ptr() as *const u8, wide.len() * 2);
                let set_status = RegSetValueExW(hkey, &value_name, 0, REG_SZ, Some(bytes));
                let _ = RegCloseKey(hkey);
                if set_status.is_err() {
                    return Err(format!("写入开机自启注册表值失败: {set_status:?}"));
                }
                Ok(true)
            } else {
                let open_status =
                    RegOpenKeyExW(HKEY_CURRENT_USER, &run_key, 0, KEY_SET_VALUE, &mut hkey);
                if open_status.is_err() {
                    // Key missing means autostart is already off.
                    return Ok(false);
                }
                let delete_status = RegDeleteValueW(hkey, &value_name);
                let _ = RegCloseKey(hkey);
                if delete_status.is_err() && delete_status != ERROR_FILE_NOT_FOUND {
                    return Err(format!("删除开机自启注册表值失败: {delete_status:?}"));
                }
                Ok(false)
            }
        }
    }

    fn is_autostart_enabled(&self) -> bool {
        unsafe {
            let mut hkey = HKEY::default();
            if RegOpenKeyExW(
                HKEY_CURRENT_USER,
                &HSTRING::from(AUTOSTART_RUN_KEY),
                0,
                KEY_READ,
                &mut hkey,
            )
            .is_err()
            {
                return false;
            }

            let mut value_type = REG_VALUE_TYPE::default();
            let mut data_len: u32 = 0;
            let status = RegQueryValueExW(
                hkey,
                &HSTRING::from(AUTOSTART_VALUE_NAME),
                None,
                Some(&mut value_type),
                None,
                Some(&mut data_len),
            );
            let _ = RegCloseKey(hkey);
            status.is_ok() && value_type == REG_SZ && data_len > 0
        }
    }

    fn foreground_fullscreen_app(&self) -> Option<String> {
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.0.is_null()
                || !IsWindowVisible(hwnd).as_bool()
                || IsIconic(hwnd).as_bool()
            {
                return None;
            }

            let self_raw = self.island_hwnd.load(Ordering::SeqCst);
            if self_raw != 0 && hwnd.0 as isize == self_raw {
                return None;
            }

            let mut title_buf = [0u16; 512];
            let title_len = GetWindowTextW(hwnd, &mut title_buf);
            let title = if title_len > 0 {
                String::from_utf16_lossy(&title_buf[..title_len as usize])
            } else {
                String::new()
            };

            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid == 0 {
                return None;
            }
            let exe_stem = read_process_path(pid)
                .as_deref()
                .and_then(|p| Path::new(p).file_stem())
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default();
            if exe_stem.trim().is_empty() || should_skip_window(&exe_stem, &title) {
                return None;
            }

            // Desktop shell surfaces (Progman / WorkerW) are never "fullscreen apps".
            let mut class_buf = [0u16; 256];
            let class_len = GetClassNameW(hwnd, &mut class_buf);
            if class_len > 0 {
                let class = String::from_utf16_lossy(&class_buf[..class_len as usize]);
                if class.eq_ignore_ascii_case("Progman")
                    || class.eq_ignore_ascii_case("WorkerW")
                {
                    return None;
                }
            }

            let mut rect = RECT::default();
            if GetWindowRect(hwnd, &mut rect).is_err() {
                return None;
            }
            let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            let mut info = MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if !GetMonitorInfoW(monitor, &mut info).as_bool() {
                return None;
            }

            let window = (rect.left, rect.top, rect.right, rect.bottom);
            let monitor_rect = (
                info.rcMonitor.left,
                info.rcMonitor.top,
                info.rcMonitor.right,
                info.rcMonitor.bottom,
            );
            if rect_is_fullscreen(window, monitor_rect) {
                Some(exe_stem)
            } else {
                None
            }
        }
    }

    fn open_external_url(&self, url: &str) -> Result<(), String> {
        let trimmed = url.trim();
        let allowed = trimmed.starts_with("http://")
            || trimmed.starts_with("https://")
            || trimmed.starts_with("ms-screenclip:");
        if !allowed {
            return Err("仅允许打开 http/https 或系统截图协议链接".to_string());
        }

        let operation = HSTRING::from("open");
        let target = HSTRING::from(trimmed);
        let result = unsafe {
            ShellExecuteW(
                None,
                &operation,
                &target,
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if result.0 as isize <= 32 {
            Err(format!(
                "系统未能打开链接 (ShellExecuteW 返回 {})",
                result.0 as isize
            ))
        } else {
            Ok(())
        }
    }

    fn get_notification_listener_status(&self) -> GuardListenerStatus {
        query_winrt_listener_status()
    }

    fn request_notification_listener_access(&self) -> GuardListenerStatus {
        request_winrt_listener_access()
    }

    fn poll_system_notifications(&self) -> Vec<CapturedSystemNotification> {
        poll_winrt_toast_notifications()
    }
}

fn map_winrt_access_status(status: UserNotificationListenerAccessStatus) -> GuardListenerAccessStatus {
    match status {
        UserNotificationListenerAccessStatus::Allowed => GuardListenerAccessStatus::Allowed,
        UserNotificationListenerAccessStatus::Denied => GuardListenerAccessStatus::Denied,
        UserNotificationListenerAccessStatus::Unspecified => GuardListenerAccessStatus::Unspecified,
        _ => GuardListenerAccessStatus::Unsupported,
    }
}

fn listener_status_detail(status: GuardListenerAccessStatus) -> String {
    match status {
        GuardListenerAccessStatus::Allowed => {
            "已授权读取 Windows 通知中心，正在自动降噪拦截".to_string()
        }
        GuardListenerAccessStatus::Denied => {
            "系统通知读取权限已被拒绝，请在 Windows 设置 → 隐私和安全性 → 通知 中允许 IslandAI 访问".to_string()
        }
        GuardListenerAccessStatus::Unspecified => {
            "尚未请求 Windows 通知中心访问权限，点击「授权监听」即可开启".to_string()
        }
        GuardListenerAccessStatus::Unsupported => {
            "当前运行环境不支持 Windows 通知中心监听（需 MSIX 打包身份或系统版本支持）".to_string()
        }
    }
}

fn query_winrt_listener_status() -> GuardListenerStatus {
    let _com = ComMtaGuard::init();
    let listener = match UserNotificationListener::Current() {
        Ok(l) => l,
        Err(err) => {
            debug!(error = %err, "UserNotificationListener::Current() unavailable");
            return GuardListenerStatus {
                supported: false,
                access_status: GuardListenerAccessStatus::Unsupported,
                enabled: false,
                captured_count: 0,
                detail: format!("Windows 通知监听不可用（可能未打包或系统受限）: {err}"),
            };
        }
    };

    let access_status = match listener.GetAccessStatus() {
        Ok(raw) => map_winrt_access_status(raw),
        Err(err) => {
            debug!(error = %err, "UserNotificationListener::GetAccessStatus() failed");
            return GuardListenerStatus {
                supported: false,
                access_status: GuardListenerAccessStatus::Unsupported,
                enabled: false,
                captured_count: 0,
                detail: format!("查询 Windows 通知权限状态失败: {err}"),
            };
        }
    };

    GuardListenerStatus {
        supported: access_status != GuardListenerAccessStatus::Unsupported,
        access_status,
        enabled: false,
        captured_count: 0,
        detail: listener_status_detail(access_status),
    }
}

fn request_winrt_listener_access() -> GuardListenerStatus {
    let _com = ComMtaGuard::init();
    let listener = match UserNotificationListener::Current() {
        Ok(l) => l,
        Err(err) => {
            debug!(error = %err, "UserNotificationListener::Current() unavailable on request");
            return GuardListenerStatus {
                supported: false,
                access_status: GuardListenerAccessStatus::Unsupported,
                enabled: false,
                captured_count: 0,
                detail: format!("Windows 通知监听不可用（可能未打包或系统受限）: {err}"),
            };
        }
    };

    let access_status = match listener.RequestAccessAsync().and_then(|op| op.get()) {
        Ok(raw) => map_winrt_access_status(raw),
        Err(err) => {
            warn!(error = %err, "UserNotificationListener::RequestAccessAsync() failed");
            return GuardListenerStatus {
                supported: false,
                access_status: GuardListenerAccessStatus::Unsupported,
                enabled: false,
                captured_count: 0,
                detail: format!("请求 Windows 通知权限失败: {err}"),
            };
        }
    };

    GuardListenerStatus {
        supported: access_status != GuardListenerAccessStatus::Unsupported,
        access_status,
        enabled: false,
        captured_count: 0,
        detail: listener_status_detail(access_status),
    }
}

fn poll_winrt_toast_notifications() -> Vec<CapturedSystemNotification> {
    let _com = ComMtaGuard::init();
    let Ok(listener) = UserNotificationListener::Current() else {
        return Vec::new();
    };
    if listener.GetAccessStatus() != Ok(UserNotificationListenerAccessStatus::Allowed) {
        return Vec::new();
    }

    let Ok(op) = listener.GetNotificationsAsync(NotificationKinds::Toast) else {
        return Vec::new();
    };
    let Ok(notifications) = op.get() else {
        return Vec::new();
    };

    let count = notifications.Size().unwrap_or(0);
    let mut captured = Vec::new();
    let binding_name = HSTRING::from("ToastGeneric");

    for idx in 0..count {
        let Ok(notif) = notifications.GetAt(idx) else {
            continue;
        };
        let Ok(id) = notif.Id() else {
            continue;
        };

        let source = notif
            .AppInfo()
            .ok()
            .and_then(|app| app.DisplayInfo().ok())
            .and_then(|info| info.DisplayName().ok())
            .map(|s| s.to_string().trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "Windows 通知".to_string());

        let texts: Vec<String> = notif
            .Notification()
            .ok()
            .and_then(|n| n.Visual().ok())
            .and_then(|v| v.GetBinding(&binding_name).ok())
            .and_then(|b| b.GetTextElements().ok())
            .map(|elems| {
                let len = elems.Size().unwrap_or(0);
                let mut out = Vec::new();
                for i in 0..len {
                    if let Ok(el) = elems.GetAt(i) {
                        if let Ok(txt) = el.Text() {
                            let trimmed = txt.to_string().trim().to_string();
                            if !trimmed.is_empty() {
                                out.push(trimmed);
                            }
                        }
                    }
                }
                out
            })
            .unwrap_or_default();

        if texts.is_empty() {
            continue;
        }

        let title = texts[0].clone();
        let body = if texts.len() > 1 {
            texts[1..].join("\n")
        } else {
            String::new()
        };

        captured.push(CapturedSystemNotification {
            id,
            source,
            title,
            body,
        });
    }

    captured
}

// ============================================================================
// M13 Source-App Activation (click-to-source)
// ============================================================================

const SOURCE_ALIAS_GROUPS: &[&[&str]] = &[
    &["微信", "wechat", "weixin"],
    &["飞书", "feishu", "lark"],
    &["钉钉", "dingtalk", "ding"],
    &["qq"],
    &["slack"],
    &["discord"],
    &["telegram"],
    &["teams"],
    &["outlook"],
];

struct ActivationSearch {
    source: String,
    found_exe: Option<HWND>,
    found_title: Option<HWND>,
}

/// Builds the lowercase match candidates for a source: the source itself plus every alias in
/// any alias group it mentions. Sources shorter than two characters yield no candidates.
fn source_candidates(source: &str) -> Vec<String> {
    let source_lc = source.trim().to_lowercase();
    if source_lc.chars().count() < 2 {
        return Vec::new();
    }

    let mut candidates: Vec<String> = vec![source_lc.clone()];
    for group in SOURCE_ALIAS_GROUPS {
        if group.iter().any(|token| source_lc.contains(token)) {
            for token in *group {
                let token = token.to_lowercase();
                if !candidates.iter().any(|existing| existing == &token) {
                    candidates.push(token);
                }
            }
        }
    }
    candidates
}

/// Stage-1 matching against the executable stem (stable identity, preferred over titles).
/// Bidirectional containment is only allowed when both strings have at least three characters,
/// so short aliases like `qq` cannot match unrelated windows by substring accident.
pub(crate) fn source_matches_exe(source: &str, exe_stem: &str) -> bool {
    let exe_lc = exe_stem.trim().to_lowercase();
    if exe_lc.is_empty() {
        return false;
    }
    let exe_len = exe_lc.chars().count();

    source_candidates(source).iter().any(|candidate| {
        let candidate_len = candidate.chars().count();
        candidate == &exe_lc
            || (candidate_len >= 3 && exe_lc.contains(candidate.as_str()))
            || (candidate_len >= 3 && exe_len >= 3 && candidate.contains(&exe_lc))
    })
}

/// Stage-2 fallback: the source (or one of its aliases) appears in the window title.
pub(crate) fn source_matches_title(source: &str, title: &str) -> bool {
    if title.trim().is_empty() {
        return false;
    }
    let title_lc = title.to_lowercase();
    source_candidates(source).iter().any(|candidate| {
        candidate.chars().count() >= 2 && title_lc.contains(candidate.as_str())
    })
}

/// Wraps an executable path in quotes for the HKCU Run value, matching how Windows parses
/// command lines (spaces are preserved; embedded quotes are escaped).
fn quote_autostart_command(exe_path: &str) -> String {
    format!("\"{}\"", exe_path.replace('"', "\\\""))
}

/// True when every window edge is within 3px of the corresponding monitor edge, i.e. the
/// window effectively fills the whole monitor. Area coverage is intentionally not used: a
/// maximized 1080p window (1920x1032, taskbar visible) covers ~95.6% and must NOT count.
fn rect_is_fullscreen(window: (i32, i32, i32, i32), monitor: (i32, i32, i32, i32)) -> bool {
    let (wl, wt, wr, wb) = window;
    let (ml, mt, mr, mb) = monitor;

    let monitor_area = (mr as i64 - ml as i64).max(0) * (mb as i64 - mt as i64).max(0);
    if monitor_area == 0 {
        return false;
    }

    const TOLERANCE_PX: i64 = 3;
    (wl as i64 - ml as i64).abs() <= TOLERANCE_PX
        && (wt as i64 - mt as i64).abs() <= TOLERANCE_PX
        && (wr as i64 - mr as i64).abs() <= TOLERANCE_PX
        && (wb as i64 - mb as i64).abs() <= TOLERANCE_PX
}

/// Windows shell surfaces (hidden desktop/Start windows) and our own process must never be
/// treated as a valid source application target.
fn should_skip_window(exe_stem: &str, title: &str) -> bool {
    let trimmed_title = title.trim();
    if trimmed_title.is_empty() {
        return true;
    }
    let stem = exe_stem.trim();
    if is_self_process_name(stem) {
        return true;
    }
    stem.eq_ignore_ascii_case("explorer")
        && (trimmed_title.eq_ignore_ascii_case("Program Manager")
            || trimmed_title.eq_ignore_ascii_case("Start"))
}

/// Chooses the paste target window id. When the island itself is foreground (e.g. the user
/// clicked the island to trigger a Skill), fall back to the window that was foreground before
/// the island took focus, so the island is never mistaken for the paste destination.
fn resolve_foreground_target(fg: isize, island: isize, prev: isize) -> Option<isize> {
    if fg == 0 {
        return None;
    }
    if island != 0 && fg == island {
        if prev == 0 || prev == island {
            None
        } else {
            Some(prev)
        }
    } else {
        Some(fg)
    }
}

/// `None` means no expectation was captured, so any (non-island) foreground window is allowed.
/// Otherwise the current foreground HWND must still be the one captured at execution time.
fn paste_target_matches(expected: Option<isize>, current: isize) -> bool {
    match expected {
        Some(expected_id) => expected_id == current,
        None => true,
    }
}

unsafe extern "system" fn activation_enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    if !IsWindowVisible(hwnd).as_bool() {
        return BOOL(1);
    }

    let mut title_buf = [0u16; 512];
    let title_len = GetWindowTextW(hwnd, &mut title_buf);
    let title = if title_len > 0 {
        String::from_utf16_lossy(&title_buf[..title_len as usize])
    } else {
        String::new()
    };

    let mut pid: u32 = 0;
    GetWindowThreadProcessId(hwnd, Some(&mut pid));
    if pid == 0 {
        return BOOL(1);
    }

    let exe_stem = read_process_path(pid)
        .as_deref()
        .and_then(|p| Path::new(p).file_stem())
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();

    if should_skip_window(&exe_stem, &title) {
        return BOOL(1);
    }

    let search = &mut *(lparam.0 as *mut ActivationSearch);
    // Exe identity wins: stop the whole enumeration on the first executable match.
    if source_matches_exe(&search.source, &exe_stem) {
        search.found_exe = Some(hwnd);
        return BOOL(0);
    }
    // Keep scanning for an exe match, but remember the first title hit as a fallback.
    if search.found_title.is_none() && source_matches_title(&search.source, &title) {
        search.found_title = Some(hwnd);
    }
    BOOL(1)
}

// ============================================================================
// Win32 System Telemetry (M08) & Privacy-Safe Clipboard Helpers (M09)
// ============================================================================

struct ClipboardGuard;

impl ClipboardGuard {
    fn open() -> Result<Self, String> {
        let mut last_err = String::new();
        for attempt in 0..4 {
            match unsafe { OpenClipboard(HWND::default()) } {
                Ok(()) => return Ok(Self),
                Err(e) => {
                    last_err = format!("OpenClipboard failed: {e}");
                    if attempt < 3 {
                        std::thread::sleep(Duration::from_millis(15));
                    }
                }
            }
        }
        Err(last_err)
    }
}

impl Drop for ClipboardGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseClipboard();
        }
    }
}

/// Checks Windows standard password-manager privacy markers (`ExcludeClipboardContentFromMonitorProcessing`,
/// `CanIncludeInClipboardHistory` == 0, and `Clipboard Viewer Ignore`).
fn is_clipboard_marked_sensitive() -> bool {
    unsafe {
        let fmt_exclude =
            RegisterClipboardFormatW(&HSTRING::from("ExcludeClipboardContentFromMonitorProcessing"));
        if fmt_exclude != 0 && IsClipboardFormatAvailable(fmt_exclude).is_ok() {
            return true;
        }

        let fmt_viewer_ignore = RegisterClipboardFormatW(&HSTRING::from("Clipboard Viewer Ignore"));
        if fmt_viewer_ignore != 0 && IsClipboardFormatAvailable(fmt_viewer_ignore).is_ok() {
            return true;
        }

        let fmt_history =
            RegisterClipboardFormatW(&HSTRING::from("CanIncludeInClipboardHistory"));
        if fmt_history != 0 && IsClipboardFormatAvailable(fmt_history).is_ok() {
            // Standard Windows contract: DWORD 0 means exclude from history.
            // Validate GlobalSize before dereferencing and use read_unaligned; treat malformed
            // or short buffers conservatively as sensitive.
            let allow = GetClipboardData(fmt_history)
                .ok()
                .and_then(|handle| {
                    let hglobal = HGLOBAL(handle.0);
                    let byte_len = GlobalSize(hglobal);
                    if byte_len < std::mem::size_of::<u32>() {
                        return None;
                    }
                    let ptr = GlobalLock(hglobal) as *const u32;
                    if ptr.is_null() {
                        return None;
                    }
                    let val = std::ptr::read_unaligned(ptr);
                    let _ = GlobalUnlock(hglobal);
                    Some(val != 0)
                })
                .unwrap_or(false);
            if !allow {
                return true;
            }
        }
    }
    false
}

fn is_self_process_name(app_stem: &str) -> bool {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(stem) = exe.file_stem().and_then(|s| s.to_str()) {
            if app_stem.eq_ignore_ascii_case(stem) {
                return true;
            }
        }
    }
    false
}

fn filetime_to_u64(ft: FILETIME) -> u64 {
    ((ft.dwHighDateTime as u64) << 32) | (ft.dwLowDateTime as u64)
}

fn sample_cpu_percent(prev_slot: &Mutex<Option<CpuTimesSample>>) -> f64 {
    unsafe {
        let mut idle = FILETIME::default();
        let mut kernel = FILETIME::default();
        let mut user = FILETIME::default();
        if GetSystemTimes(Some(&mut idle), Some(&mut kernel), Some(&mut user)).is_err() {
            return 0.0;
        }
        let current = CpuTimesSample {
            idle: filetime_to_u64(idle),
            kernel: filetime_to_u64(kernel),
            user: filetime_to_u64(user),
        };

        let Ok(mut guard) = prev_slot.lock() else {
            return 0.0;
        };
        let pct = if let Some(prev) = *guard {
            let idle_diff = current.idle.saturating_sub(prev.idle);
            let kernel_diff = current.kernel.saturating_sub(prev.kernel);
            let user_diff = current.user.saturating_sub(prev.user);
            let total = kernel_diff.saturating_add(user_diff);
            if total == 0 {
                0.0
            } else {
                let busy = total.saturating_sub(idle_diff);
                ((busy as f64 / total as f64) * 100.0).clamp(0.0, 100.0)
            }
        } else {
            0.0
        };
        *guard = Some(current);
        (pct * 10.0).round() / 10.0
    }
}

fn sample_mem_percent() -> f64 {
    unsafe {
        let mut st = MEMORYSTATUSEX {
            dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
            ..Default::default()
        };
        if GlobalMemoryStatusEx(&mut st).is_ok() {
            (st.dwMemoryLoad as f64).clamp(0.0, 100.0)
        } else {
            0.0
        }
    }
}

fn sample_battery_status() -> (Option<u8>, Option<bool>) {
    unsafe {
        let mut pwr = SYSTEM_POWER_STATUS::default();
        if GetSystemPowerStatus(&mut pwr).is_err() {
            return (None, None);
        }
        // BatteryFlag == 128 means no system battery; 255 means unknown percentage.
        if (pwr.BatteryFlag & 128) != 0 || pwr.BatteryLifePercent == 255 {
            return (None, None);
        }
        let pct = pwr.BatteryLifePercent.min(100);
        let charging = pwr.ACLineStatus == 1;
        (Some(pct), Some(charging))
    }
}

fn sample_master_volume() -> (Option<f64>, Option<bool>) {
    std::panic::catch_unwind(|| unsafe {
        let _com = ComMtaGuard::init();
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
        let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole).ok()?;
        let endpoint: IAudioEndpointVolume = device.Activate(CLSCTX_ALL, None).ok()?;
        let scalar = endpoint.GetMasterVolumeLevelScalar().ok()?;
        let muted = endpoint.GetMute().ok()?.as_bool();
        let pct = ((scalar as f64) * 100.0).round().clamp(0.0, 100.0);
        Some((Some(pct), Some(muted)))
    })
    .ok()
    .flatten()
    .unwrap_or((None, None))
}

fn sample_net_kbps(prev_slot: &Mutex<Option<NetBytesSample>>) -> (f64, f64) {
    let mut in_bytes: u64 = 0;
    let mut out_bytes: u64 = 0;

    unsafe {
        let mut table_ptr: *mut MIB_IF_TABLE2 = std::ptr::null_mut();
        if GetIfTable2(&mut table_ptr).is_err() || table_ptr.is_null() {
            return (0.0, 0.0);
        }

        let count = (*table_ptr).NumEntries as usize;
        let rows = std::slice::from_raw_parts((*table_ptr).Table.as_ptr(), count);
        for row in rows {
            let is_hardware = (row.InterfaceAndOperStatusFlags._bitfield & 0x01) != 0;
            let is_filter = (row.InterfaceAndOperStatusFlags._bitfield & 0x02) != 0;
            if row.OperStatus == IfOperStatusUp
                && row.Type != IF_TYPE_SOFTWARE_LOOPBACK
                && is_hardware
                && !is_filter
            {
                in_bytes = in_bytes.saturating_add(row.InOctets);
                out_bytes = out_bytes.saturating_add(row.OutOctets);
            }
        }
        FreeMibTable(table_ptr.cast());
    }

    let now = Instant::now();
    let Ok(mut guard) = prev_slot.lock() else {
        return (0.0, 0.0);
    };

    let speeds = if let Some(prev) = *guard {
        let dt = now.duration_since(prev.at).as_secs_f64();
        if dt > 0.05 {
            let down = (in_bytes.saturating_sub(prev.in_bytes) as f64) / 1024.0 / dt;
            let up = (out_bytes.saturating_sub(prev.out_bytes) as f64) / 1024.0 / dt;
            ((down * 10.0).round() / 10.0, (up * 10.0).round() / 10.0)
        } else {
            (0.0, 0.0)
        }
    } else {
        (0.0, 0.0)
    };

    *guard = Some(NetBytesSample {
        at: now,
        in_bytes,
        out_bytes,
    });
    speeds
}

// ============================================================================
// Win32 Process & Privacy Helpers
// ============================================================================

unsafe fn read_process_path(pid: u32) -> Option<String> {
    let handle: HANDLE = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
    let mut buf = [0u16; MAX_PATH as usize * 2];
    let mut len = buf.len() as u32;
    let res = QueryFullProcessImageNameW(
        handle,
        PROCESS_NAME_WIN32,
        PWSTR(buf.as_mut_ptr()),
        &mut len,
    );
    let _ = CloseHandle(handle);
    if res.is_ok() && len > 0 {
        Some(String::from_utf16_lossy(&buf[..len as usize]))
    } else {
        None
    }
}

fn detect_active_consent_store_app(device: &str) -> Option<String> {
    let base_paths = [
        format!(
            "Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\{device}"
        ),
        format!(
            "Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\{device}\\NonPackaged"
        ),
    ];

    for base in &base_paths {
        if let Some(app) = scan_consent_key(base) {
            return Some(app);
        }
    }
    None
}

fn is_self_or_webview_consent_entry(child_name: &str) -> bool {
    let lower = child_name.to_ascii_lowercase();
    let leaf = lower.rsplit('#').next().unwrap_or(&lower);
    if leaf == "msedgewebview2.exe" || lower.contains("msedgewebview2.exe") {
        return true;
    }
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_name) = exe_path.file_name().and_then(|n| n.to_str()) {
            let exe_lower = exe_name.to_ascii_lowercase();
            if leaf == exe_lower || lower.ends_with(&exe_lower) {
                return true;
            }
        }
    }
    false
}

fn scan_consent_key(subkey: &str) -> Option<String> {
    unsafe {
        let mut hkey = HKEY::default();
        let wide = HSTRING::from(subkey);
        if RegOpenKeyExW(HKEY_CURRENT_USER, &wide, 0, KEY_READ, &mut hkey).is_err() {
            return None;
        }

        let mut index: u32 = 0;
        let mut found: Option<String> = None;

        loop {
            let mut name_buf = [0u16; 1024];
            let mut name_len = name_buf.len() as u32;
            let status = RegEnumKeyExW(
                hkey,
                index,
                PWSTR(name_buf.as_mut_ptr()),
                &mut name_len,
                None,
                PWSTR::null(),
                None,
                None,
            );
            index += 1;

            if status == ERROR_NO_MORE_ITEMS {
                break;
            }
            if status == ERROR_MORE_DATA {
                continue;
            }
            if status.is_err() {
                break;
            }

            let child_name = String::from_utf16_lossy(&name_buf[..name_len as usize]);
            if child_name.eq_ignore_ascii_case("NonPackaged")
                || is_self_or_webview_consent_entry(&child_name)
            {
                continue;
            }

            let child_path = format!("{subkey}\\{child_name}");
            if is_consent_entry_active(&child_path) {
                found = Some(
                    child_name
                        .rsplit('#')
                        .next()
                        .unwrap_or(&child_name)
                        .to_string(),
                );
                break;
            }
        }

        let _ = RegCloseKey(hkey);
        found
    }
}

unsafe fn is_consent_entry_active(subkey: &str) -> bool {
    let mut hkey = HKEY::default();
    let wide = HSTRING::from(subkey);
    if RegOpenKeyExW(HKEY_CURRENT_USER, &wide, 0, KEY_READ, &mut hkey).is_err() {
        return false;
    }

    let mut stop_val: u64 = 1;
    let mut stop_type = REG_VALUE_TYPE::default();
    let mut stop_len = std::mem::size_of::<u64>() as u32;
    let stop_name = HSTRING::from("LastUsedTimeStop");
    let has_stop = RegQueryValueExW(
        hkey,
        &stop_name,
        None,
        Some(&mut stop_type),
        Some((&mut stop_val as *mut u64).cast::<u8>()),
        Some(&mut stop_len),
    )
    .is_ok();

    let mut start_val: u64 = 0;
    let mut start_type = REG_VALUE_TYPE::default();
    let mut start_len = std::mem::size_of::<u64>() as u32;
    let start_name = HSTRING::from("LastUsedTimeStart");
    let has_start = RegQueryValueExW(
        hkey,
        &start_name,
        None,
        Some(&mut start_type),
        Some((&mut start_val as *mut u64).cast::<u8>()),
        Some(&mut start_len),
    )
    .is_ok();

    let _ = RegCloseKey(hkey);
    has_stop
        && has_start
        && stop_type == REG_QWORD
        && start_type == REG_QWORD
        && start_val > 0
        && stop_val == 0
}

// ============================================================================
// WinRT SMTC Media Bridge
// ============================================================================

fn query_smtc_snapshot() -> Option<MediaSnapshot> {
    let _com = ComMtaGuard::init();

    let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
        .ok()?
        .get()
        .ok()?;

    let current_snap = manager
        .GetCurrentSession()
        .ok()
        .and_then(|s| extract_smtc_session_snapshot(&s));
    if let Some(ref snap) = current_snap {
        if snap.is_playing {
            return current_snap;
        }
    }

    let mut fallback_snap = current_snap;
    if let Ok(sessions) = manager.GetSessions() {
        let count = sessions.Size().unwrap_or(0);
        for idx in 0..count {
            let Ok(session) = sessions.GetAt(idx) else {
                continue;
            };
            if let Some(snap) = extract_smtc_session_snapshot(&session) {
                if snap.is_playing {
                    return Some(snap);
                }
                if fallback_snap.is_none() {
                    fallback_snap = Some(snap);
                }
            }
        }
    }

    fallback_snap
}

fn extract_smtc_session_snapshot(
    session: &GlobalSystemMediaTransportControlsSession,
) -> Option<MediaSnapshot> {
    let props = session.TryGetMediaPropertiesAsync().ok()?.get().ok()?;
    let title = props.Title().ok()?.to_string();
    let artist = props.Artist().ok().map(|s| s.to_string()).unwrap_or_default();
    let album = props
        .AlbumTitle()
        .ok()
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty());

    if title.trim().is_empty() && artist.trim().is_empty() {
        return None;
    }

    let playback = session.GetPlaybackInfo().ok()?;
    let status = playback.PlaybackStatus().ok()?;
    let is_playing = status == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing;

    let (position_sec, duration_sec) = match session.GetTimelineProperties() {
        Ok(tl) => {
            let pos = tl
                .Position()
                .map(|t| (t.Duration as f64) / 10_000_000.0)
                .unwrap_or(0.0);
            let end = tl
                .EndTime()
                .map(|t| (t.Duration as f64) / 10_000_000.0)
                .unwrap_or(0.0);
            let last_updated = tl
                .LastUpdatedTime()
                .map(|dt| dt.UniversalTime)
                .unwrap_or(0);
            let now_universal = current_winrt_universal_time();
            let extrapolated = extrapolate_smtc_position(
                pos,
                end,
                is_playing,
                last_updated,
                now_universal,
            );
            (extrapolated, end.max(0.0))
        }
        Err(_) => (0.0, 0.0),
    };

    let raw_app = session
        .SourceAppUserModelId()
        .ok()
        .map(|s| s.to_string())
        .unwrap_or_else(|| "Media".to_string());
    let app_name = clean_aumid(&raw_app);

    let cover_base64 = props
        .Thumbnail()
        .ok()
        .and_then(|thumb| read_thumbnail_base64(&thumb));

    Some(MediaSnapshot {
        app_name,
        title,
        artist,
        album,
        cover_base64,
        accent_hex: None,
        is_playing,
        position_sec,
        duration_sec,
        lyric_line: None,
    })
}

fn current_winrt_universal_time() -> i64 {
    // WinRT DateTime.UniversalTime counts 100-ns intervals since 1601-01-01T00:00:00Z.
    // Offset between 1601-01-01 and Unix epoch 1970-01-01 is 11,644,473,600 seconds.
    const WINDOWS_EPOCH_OFFSET_100NS: i64 = 116_444_736_000_000_000;
    let unix_micros = chrono::Utc::now().timestamp_micros();
    unix_micros
        .saturating_mul(10)
        .saturating_add(WINDOWS_EPOCH_OFFSET_100NS)
}

fn extrapolate_smtc_position(
    pos_sec: f64,
    end_sec: f64,
    is_playing: bool,
    last_updated_universal_time: i64,
    now_universal_time: i64,
) -> f64 {
    let base_pos = if pos_sec.is_finite() {
        pos_sec.max(0.0)
    } else {
        0.0
    };
    let valid_end = if end_sec.is_finite() && end_sec > 0.0 {
        Some(end_sec)
    } else {
        None
    };

    let mut result = base_pos;
    if is_playing && last_updated_universal_time > 0 && now_universal_time > last_updated_universal_time
    {
        let delta_sec =
            ((now_universal_time - last_updated_universal_time) as f64) / 10_000_000.0;
        // Guard against stale or skewed timestamps (> 1 hour)
        if delta_sec > 0.0 && delta_sec < 3600.0 {
            result = base_pos + delta_sec;
        }
    }

    if let Some(end) = valid_end {
        result = result.clamp(0.0, end);
    }
    result.max(0.0)
}

fn clean_aumid(raw: &str) -> String {
    let part = raw.split('!').next().unwrap_or(raw);
    let file_part = Path::new(part)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| part.to_string());
    file_part
        .split('_')
        .next()
        .unwrap_or(&file_part)
        .to_string()
}

fn read_thumbnail_base64(thumb: &IRandomAccessStreamReference) -> Option<String> {
    let stream = thumb.OpenReadAsync().ok()?.get().ok()?;
    let size = stream.Size().ok()?;
    if size == 0 || size > 2 * 1024 * 1024 {
        return None;
    }
    let reader = DataReader::CreateDataReader(&stream).ok()?;
    let loaded = reader.LoadAsync(size as u32).ok()?.get().ok()?;
    let mut bytes = vec![0u8; loaded as usize];
    reader.ReadBytes(&mut bytes).ok()?;

    let mime = if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg"
    } else if bytes.starts_with(b"RIFF") {
        "image/webp"
    } else {
        "image/png"
    };
    Some(format!(
        "data:{mime};base64,{}",
        BASE64_STANDARD.encode(&bytes)
    ))
}

fn dispatch_smtc_command(cmd: MediaCommand) -> Result<(), String> {
    let _com = ComMtaGuard::init();

    let manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
        .map_err(|e| format!("SMTC manager unavailable: {e}"))?
        .get()
        .map_err(|e| format!("SMTC manager failed: {e}"))?;

    let session = manager
        .GetCurrentSession()
        .map_err(|e| format!("No active media session: {e}"))?;

    match cmd.action {
        MediaControlAction::PlayPause => {
            session
                .TryTogglePlayPauseAsync()
                .map_err(|e| format!("SMTC play/pause failed: {e}"))?
                .get()
                .map_err(|e| format!("SMTC play/pause await failed: {e}"))?;
        }
        MediaControlAction::Next => {
            session
                .TrySkipNextAsync()
                .map_err(|e| format!("SMTC next failed: {e}"))?
                .get()
                .map_err(|e| format!("SMTC next await failed: {e}"))?;
        }
        MediaControlAction::Prev => {
            session
                .TrySkipPreviousAsync()
                .map_err(|e| format!("SMTC prev failed: {e}"))?
                .get()
                .map_err(|e| format!("SMTC prev await failed: {e}"))?;
        }
        MediaControlAction::Seek => {
            let target_sec = cmd.value.unwrap_or(0.0).max(0.0);
            let ticks = (target_sec * 10_000_000.0) as i64;
            session
                .TryChangePlaybackPositionAsync(ticks)
                .map_err(|e| format!("SMTC seek failed: {e}"))?
                .get()
                .map_err(|e| format!("SMTC seek await failed: {e}"))?;
        }
    }

    Ok(())
}

// ============================================================================
// Win32 OLE File Drag-Out (CF_HDROP IDataObject + IDropSource)
// ============================================================================

#[implement(IDropSource)]
struct SimpleDropSource;

impl IDropSource_Impl for SimpleDropSource_Impl {
    fn QueryContinueDrag(
        &self,
        fescapepressed: BOOL,
        grfkeystate: MODIFIERKEYS_FLAGS,
    ) -> windows::core::HRESULT {
        if fescapepressed.as_bool() {
            return DRAGDROP_S_CANCEL;
        }
        let lbutton_down_async =
            ((unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) } as u16) & 0x8000) != 0;
        if (grfkeystate.0 & MK_LBUTTON_MASK) == 0 && !lbutton_down_async {
            return DRAGDROP_S_DROP;
        }
        S_OK
    }

    fn GiveFeedback(&self, _dweffect: DROPEFFECT) -> windows::core::HRESULT {
        DRAGDROP_S_USEDEFAULTCURSORS
    }
}

#[implement(IDataObject)]
struct HdropDataObject {
    paths: Vec<String>,
}

impl HdropDataObject {
    fn hdrop_formatetc() -> FORMATETC {
        FORMATETC {
            cfFormat: CF_HDROP.0,
            ptd: std::ptr::null_mut(),
            dwAspect: DVASPECT_CONTENT.0,
            lindex: -1,
            tymed: TYMED_HGLOBAL.0 as u32,
        }
    }

    fn is_hdrop_format(pformatetc: *const FORMATETC) -> bool {
        if pformatetc.is_null() {
            return false;
        }
        unsafe {
            let fmt = &*pformatetc;
            fmt.cfFormat == CF_HDROP.0
                && fmt.dwAspect == DVASPECT_CONTENT.0
                && (fmt.tymed & (TYMED_HGLOBAL.0 as u32)) != 0
        }
    }

    fn build_hdrop_hglobal(&self) -> windows::core::Result<HGLOBAL> {
        let mut wide_paths: Vec<u16> = Vec::new();
        for p in &self.paths {
            wide_paths.extend(p.encode_utf16());
            wide_paths.push(0);
        }
        wide_paths.push(0); // double null terminator

        let header_size = std::mem::size_of::<DROPFILES>();
        let total_bytes = header_size + wide_paths.len() * std::mem::size_of::<u16>();

        unsafe {
            let hglobal = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, total_bytes)?;
            let ptr = GlobalLock(hglobal);
            if ptr.is_null() {
                let err = windows::core::Error::from_win32();
                let _ = GlobalFree(hglobal);
                return Err(err);
            }

            let dropfiles = DROPFILES {
                pFiles: header_size as u32,
                pt: POINT { x: 0, y: 0 },
                fNC: BOOL(0),
                fWide: BOOL(1),
            };
            std::ptr::copy_nonoverlapping(
                &dropfiles as *const DROPFILES as *const u8,
                ptr as *mut u8,
                header_size,
            );
            std::ptr::copy_nonoverlapping(
                wide_paths.as_ptr() as *const u8,
                (ptr as *mut u8).add(header_size),
                wide_paths.len() * std::mem::size_of::<u16>(),
            );
            let _ = GlobalUnlock(hglobal);
            Ok(hglobal)
        }
    }
}

impl IDataObject_Impl for HdropDataObject_Impl {
    fn GetData(&self, pformatetcin: *const FORMATETC) -> windows::core::Result<STGMEDIUM> {
        if !HdropDataObject::is_hdrop_format(pformatetcin) {
            return Err(windows::core::Error::from(DV_E_FORMATETC));
        }
        let hglobal = self.build_hdrop_hglobal()?;
        Ok(STGMEDIUM {
            tymed: TYMED_HGLOBAL.0 as u32,
            u: STGMEDIUM_0 { hGlobal: hglobal },
            pUnkForRelease: std::mem::ManuallyDrop::new(None),
        })
    }

    fn GetDataHere(
        &self,
        _pformatetc: *const FORMATETC,
        _pmedium: *mut STGMEDIUM,
    ) -> windows::core::Result<()> {
        Err(windows::core::Error::from(E_NOTIMPL))
    }

    fn QueryGetData(&self, pformatetc: *const FORMATETC) -> windows::core::HRESULT {
        if HdropDataObject::is_hdrop_format(pformatetc) {
            S_OK
        } else {
            DV_E_FORMATETC
        }
    }

    fn GetCanonicalFormatEtc(
        &self,
        _pformatectin: *const FORMATETC,
        pformatetcout: *mut FORMATETC,
    ) -> windows::core::HRESULT {
        if !pformatetcout.is_null() {
            unsafe {
                (*pformatetcout).ptd = std::ptr::null_mut();
            }
        }
        E_NOTIMPL
    }

    fn SetData(
        &self,
        _pformatetc: *const FORMATETC,
        _pmedium: *const STGMEDIUM,
        _frelease: BOOL,
    ) -> windows::core::Result<()> {
        Err(windows::core::Error::from(E_NOTIMPL))
    }

    fn EnumFormatEtc(&self, dirdirection: u32) -> windows::core::Result<IEnumFORMATETC> {
        if dirdirection == DATADIR_GET.0 as u32 {
            let formats = [HdropDataObject::hdrop_formatetc()];
            return unsafe { SHCreateStdEnumFmtEtc(&formats) };
        }
        Err(windows::core::Error::from(E_NOTIMPL))
    }

    fn DAdvise(
        &self,
        _pformatetc: *const FORMATETC,
        _advf: u32,
        _padvsink: Option<&IAdviseSink>,
    ) -> windows::core::Result<u32> {
        Err(windows::core::Error::from(E_NOTIMPL))
    }

    fn DUnadvise(&self, _dwconnection: u32) -> windows::core::Result<()> {
        Err(windows::core::Error::from(E_NOTIMPL))
    }

    fn EnumDAdvise(&self) -> windows::core::Result<IEnumSTATDATA> {
        Err(windows::core::Error::from(E_NOTIMPL))
    }
}

fn perform_ole_file_drag(paths: &[String]) -> Result<(), String> {
    unsafe {
        OleInitialize(None).map_err(|e| format!("OleInitialize failed for drag-out: {e}"))?;

        let data_object: IDataObject = HdropDataObject {
            paths: paths.to_vec(),
        }
        .into();
        let drop_source: IDropSource = SimpleDropSource.into();
        let mut effect = DROPEFFECT_NONE;

        let _ = ReleaseCapture();

        let hr = DoDragDrop(
            &data_object,
            &drop_source,
            DROPEFFECT_COPY | DROPEFFECT_MOVE | DROPEFFECT_LINK,
            &mut effect,
        );

        OleUninitialize();

        if hr == DRAGDROP_S_DROP || hr == DRAGDROP_S_CANCEL || hr == S_OK {
            Ok(())
        } else {
            Err(format!("DoDragDrop finished with HRESULT 0x{:08X}", hr.0))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_matches_chinese_alias_against_exe_stem() {
        assert!(source_matches_exe("飞书", "Feishu"));
        assert!(source_matches_exe("微信", "WeChat"));
        assert!(source_matches_exe("钉钉", "DingTalk"));
        assert!(source_matches_exe("lark", "feishu"));
        assert!(source_matches_exe("qq", "QQ"));
        assert!(source_matches_exe("wechat", "WeChatApp"));
        assert!(source_matches_exe("feishu_app", "Feishu"));
    }

    #[test]
    fn title_fallback_matches_when_exe_unknown() {
        assert!(!source_matches_exe("微信", "unknownapp"));
        assert!(source_matches_title("微信", "微信 - 张三"));
        assert!(source_matches_title("feishu", "飞书文档"));
    }

    #[test]
    fn short_and_single_char_sources_do_not_mis_match() {
        assert!(!source_matches_exe("x", "x"));
        assert!(!source_matches_title("x", "x"));
        assert!(!source_matches_exe("a", "wechat"));
        assert!(!source_matches_exe("qq", "chat_worker"));
        assert!(!source_matches_exe("qq", "qqmusic"));
        assert!(!source_matches_title("qq", "morning briefing"));
        // Reverse containment requires both sides to have at least 3 chars.
        assert!(!source_matches_exe("feishu", "fe"));
    }

    #[test]
    fn short_alias_still_matches_exact_exe() {
        assert!(source_matches_exe("qq", "qq"));
    }

    #[test]
    fn skips_self_empty_and_explorer_shell_windows() {
        let self_stem = std::env::current_exe()
            .ok()
            .and_then(|p| p.file_stem().map(|s| s.to_string_lossy().to_string()))
            .unwrap_or_default();
        assert!(should_skip_window(&self_stem, "IslandAI"));
        assert!(should_skip_window("wechat", "   "));
        assert!(should_skip_window("explorer", "Program Manager"));
        assert!(should_skip_window("explorer", "Start"));
        assert!(!should_skip_window("wechat", "微信"));
    }

    #[test]
    fn resolves_foreground_target_away_from_island() {
        assert_eq!(resolve_foreground_target(42, 7, 3), Some(42));
        assert_eq!(resolve_foreground_target(7, 7, 3), Some(3));
        assert_eq!(resolve_foreground_target(7, 7, 0), None);
        assert_eq!(resolve_foreground_target(7, 7, 7), None);
        assert_eq!(resolve_foreground_target(0, 7, 3), None);
        assert_eq!(resolve_foreground_target(42, 0, 3), Some(42));
    }

    #[test]
    fn paste_target_only_matches_same_foreground_window() {
        assert!(paste_target_matches(None, 42));
        assert!(paste_target_matches(Some(42), 42));
        assert!(!paste_target_matches(Some(42), 43));
        assert!(!paste_target_matches(Some(42), 0));
    }

    #[test]
    fn quotes_autostart_command_with_spaces_and_embedded_quotes() {
        assert_eq!(
            quote_autostart_command(r"C:\Program Files\Island AI\island-ai.exe"),
            "\"C:\\Program Files\\Island AI\\island-ai.exe\""
        );
        assert_eq!(
            quote_autostart_command("C:\\a\"b.exe"),
            "\"C:\\a\\\"b.exe\""
        );
        assert_eq!(quote_autostart_command(""), "\"\"");
    }

    #[test]
    fn detects_exact_fullscreen_edges_not_area_coverage() {
        let monitor = (0, 0, 1920, 1080);

        // Exact fill.
        assert!(rect_is_fullscreen((0, 0, 1920, 1080), monitor));
        // 1px border/rounding deviation on every edge.
        assert!(rect_is_fullscreen((-1, -1, 1921, 1081), monitor));
        // Maximized 1080p window leaving the 48px taskbar visible (~95.6% area): not fullscreen.
        assert!(!rect_is_fullscreen((0, 0, 1920, 1032), monitor));
        // Shifted by 100px.
        assert!(!rect_is_fullscreen((100, 0, 2020, 1080), monitor));
        // Too small.
        assert!(!rect_is_fullscreen((10, 10, 100, 100), monitor));
        // Degenerate monitor rect.
        assert!(!rect_is_fullscreen((0, 0, 0, 0), (0, 0, 0, 0)));
    }

    #[test]
    fn extrapolates_smtc_position_when_playing_and_clamps_to_duration() {
        let t0 = 133_000_000_000_000_000_i64;
        let t_plus_2_5s = t0 + 25_000_000;

        // Playing: adds 2.5s elapsed since LastUpdatedTime
        let pos = extrapolate_smtc_position(10.0, 200.0, true, t0, t_plus_2_5s);
        assert!((pos - 12.5).abs() < 1e-6);

        // Clamped to duration when extrapolated past end
        let clamped = extrapolate_smtc_position(199.0, 200.0, true, t0, t_plus_2_5s);
        assert!((clamped - 200.0).abs() < 1e-6);

        // Paused: does not extrapolate
        let paused = extrapolate_smtc_position(10.0, 200.0, false, t0, t_plus_2_5s);
        assert!((paused - 10.0).abs() < 1e-6);

        // Missing LastUpdatedTime (0): returns base position
        let no_ts = extrapolate_smtc_position(10.0, 200.0, true, 0, t_plus_2_5s);
        assert!((no_ts - 10.0).abs() < 1e-6);
    }
}
