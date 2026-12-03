use std::cmp::Ordering;
use std::io::{Read, Write};
use std::path::Path;
#[cfg(any(target_os = "windows", target_os = "macos", test))]
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tracing::{info, warn};

use crate::core::storage::Storage;
use crate::events::EventBus;
use crate::models::{UpdateDownloadProgress, UpdateInfo, UpdateStatus};

const GITHUB_LATEST_RELEASE_URL: &str = "https://api.github.com/repos/xiaoel/ldd/releases/latest";
pub const CURRENT_APP_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone, Deserialize)]
struct GitHubRelease {
    tag_name: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
    html_url: String,
    #[serde(default)]
    assets: Vec<GitHubAsset>,
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct GitHubAsset {
    pub name: String,
    pub size: u64,
    pub browser_download_url: String,
    #[serde(default)]
    pub digest: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SemVer {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub prerelease: Option<String>,
}

impl SemVer {
    pub fn parse(raw: &str) -> Option<Self> {
        let trimmed = raw.trim().trim_start_matches(['v', 'V']);
        if trimmed.is_empty() {
            return None;
        }
        let (core, pre) = match trimmed.split_once('-') {
            Some((c, p)) => (
                c,
                Some(p.split('+').next().unwrap_or(p).trim().to_string())
                    .filter(|s| !s.is_empty()),
            ),
            None => (trimmed.split('+').next().unwrap_or(trimmed), None),
        };
        let mut parts = core.split('.');
        let major = parts.next()?.parse::<u64>().ok()?;
        let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
        let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
        if parts.next().is_some() {
            return None;
        }
        Some(Self {
            major,
            minor,
            patch,
            prerelease: pre,
        })
    }
}

impl Ord for SemVer {
    fn cmp(&self, other: &Self) -> Ordering {
        (self.major, self.minor, self.patch)
            .cmp(&(other.major, other.minor, other.patch))
            .then_with(|| match (&self.prerelease, &other.prerelease) {
                (None, None) => Ordering::Equal,
                (None, Some(_)) => Ordering::Greater, // release > prerelease
                (Some(_), None) => Ordering::Less,
                (Some(a), Some(b)) => a.cmp(b),
            })
    }
}

impl PartialOrd for SemVer {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

pub fn is_newer_version(current: &str, latest: &str) -> bool {
    match (SemVer::parse(current), SemVer::parse(latest)) {
        (Some(cur), Some(lat)) => lat > cur,
        _ => {
            let cur_norm = current.trim().trim_start_matches(['v', 'V']);
            let lat_norm = latest.trim().trim_start_matches(['v', 'V']);
            !lat_norm.is_empty() && lat_norm != cur_norm
        }
    }
}

#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TargetPlatform {
    WindowsPortable,
    WindowsNsis,
    WindowsMsi,
    MacOs,
    Other,
}

#[cfg(any(target_os = "windows", test))]
#[derive(Debug, Default, Clone)]
pub(crate) struct WindowsInstallProbe {
    pub has_sibling_uninstaller: bool,
    pub nsis_install_dirs: Vec<String>,
    pub msi_install_dirs: Vec<String>,
}

pub(crate) fn detect_current_platform() -> TargetPlatform {
    #[cfg(target_os = "windows")]
    {
        let exe = std::env::current_exe().ok();
        let probe = exe
            .as_deref()
            .map(probe_windows_install)
            .unwrap_or_default();
        classify_windows_install(exe.as_deref(), &probe)
    }
    #[cfg(target_os = "macos")]
    {
        TargetPlatform::MacOs
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        TargetPlatform::Other
    }
}

/// Strip Windows extended-length verbatim prefixes (`\\?\`, `\\?\UNC\`) so paths
/// match normal Win32 display paths and work safely with NSIS `/D=` and `msiexec`.
#[cfg(any(target_os = "windows", test))]
pub(crate) fn strip_windows_verbatim_prefix(path: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    if raw
        .as_bytes()
        .get(..8)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(br"\\?\UNC\"))
    {
        PathBuf::from(format!(r"\\{}", &raw[8..]))
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_path_buf()
    }
}

/// Normalize a Windows directory string (unquoting, stripping verbatim prefixes,
/// normalizing separators, trimming trailing slashes, lowercasing) for comparisons.
#[cfg(any(target_os = "windows", test))]
pub(crate) fn normalize_windows_dir(raw: &str) -> String {
    let trimmed = raw.trim().trim_matches('"').trim().replace('/', "\\");
    let no_verbatim = if trimmed
        .as_bytes()
        .get(..8)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(br"\\?\UNC\"))
    {
        format!(r"\\{}", &trimmed[8..])
    } else if let Some(rest) = trimmed.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        trimmed
    };
    no_verbatim.trim_end_matches('\\').to_ascii_lowercase()
}

#[cfg(any(target_os = "windows", test))]
fn windows_path_parts(path: &Path) -> (String, String, String) {
    let cleaned = strip_windows_verbatim_prefix(path);
    let normalized = cleaned.to_string_lossy().replace('/', "\\");
    let (parent, file_name) = match normalized.rsplit_once('\\') {
        Some((dir, file)) => (dir, file),
        None => ("", normalized.as_str()),
    };
    (
        normalized.to_ascii_lowercase(),
        normalize_windows_dir(parent),
        file_name.to_ascii_lowercase(),
    )
}

#[cfg(any(target_os = "windows", test))]
pub(crate) fn classify_windows_install(
    exe_path: Option<&Path>,
    probe: &WindowsInstallProbe,
) -> TargetPlatform {
    let Some(path) = exe_path else {
        return TargetPlatform::WindowsNsis;
    };
    let (full_lc, exe_dir_norm, name_lc) = windows_path_parts(path);
    if name_lc.contains("portable") {
        return TargetPlatform::WindowsPortable;
    }

    if probe.has_sibling_uninstaller {
        return TargetPlatform::WindowsNsis;
    }

    if !exe_dir_norm.is_empty() {
        if probe
            .msi_install_dirs
            .iter()
            .map(|d| normalize_windows_dir(d))
            .any(|d| !d.is_empty() && d == exe_dir_norm)
        {
            return TargetPlatform::WindowsMsi;
        }
        if probe
            .nsis_install_dirs
            .iter()
            .map(|d| normalize_windows_dir(d))
            .any(|d| !d.is_empty() && d == exe_dir_norm)
        {
            return TargetPlatform::WindowsNsis;
        }
    }

    if full_lc.contains(r"\program files\") || full_lc.contains(r"\program files (x86)\") {
        TargetPlatform::WindowsMsi
    } else if full_lc.contains(r"\appdata\local\programs\")
        || full_lc.contains(r"\appdata\local\islandai\")
    {
        TargetPlatform::WindowsNsis
    } else {
        TargetPlatform::WindowsPortable
    }
}

#[cfg(any(target_os = "windows", test))]
pub(crate) fn windows_installer_mode_for_asset(asset_name: &str) -> &'static str {
    let lower = asset_name.to_ascii_lowercase();
    if lower.contains("portable") {
        "portable"
    } else if lower.ends_with(".msi") {
        "msi"
    } else {
        "nsis"
    }
}

#[cfg(target_os = "windows")]
struct RegKeyGuard(windows::Win32::System::Registry::HKEY);

#[cfg(target_os = "windows")]
impl Drop for RegKeyGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = windows::Win32::System::Registry::RegCloseKey(self.0);
        }
    }
}

#[cfg(target_os = "windows")]
fn read_reg_string(
    root: windows::Win32::System::Registry::HKEY,
    subkey: &str,
    value_name: Option<&str>,
) -> Option<String> {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::System::Registry::{
        RegOpenKeyExW, RegQueryValueExW, HKEY, KEY_READ, REG_EXPAND_SZ, REG_SZ, REG_VALUE_TYPE,
    };

    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(root, &HSTRING::from(subkey), 0, KEY_READ, &mut hkey).is_err() {
            return None;
        }
        let _guard = RegKeyGuard(hkey);

        let name_hstring = value_name.map(HSTRING::from);
        let name_pcwstr = name_hstring
            .as_ref()
            .map_or_else(PCWSTR::null, |s| PCWSTR(s.as_ptr()));

        let mut value_type = REG_VALUE_TYPE::default();
        let mut data_len: u32 = 0;
        if RegQueryValueExW(
            hkey,
            name_pcwstr,
            None,
            Some(&mut value_type),
            None,
            Some(&mut data_len),
        )
        .is_err()
        {
            return None;
        }

        if (value_type != REG_SZ && value_type != REG_EXPAND_SZ) || data_len < 2 {
            return None;
        }

        let word_count = (data_len as usize).div_ceil(2);
        let mut buf = vec![0u16; word_count];
        if RegQueryValueExW(
            hkey,
            name_pcwstr,
            None,
            Some(&mut value_type),
            Some(buf.as_mut_ptr().cast::<u8>()),
            Some(&mut data_len),
        )
        .is_err()
        {
            return None;
        }

        let valid_words = ((data_len as usize) / 2).min(buf.len());
        let text = String::from_utf16_lossy(&buf[..valid_words]);
        let trimmed = text.trim_end_matches('\0').trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    }
}

#[cfg(target_os = "windows")]
fn enumerate_msi_install_dirs(subkey: &str, out: &mut Vec<String>) {
    use windows::core::{HSTRING, PWSTR};
    use windows::Win32::Foundation::{ERROR_MORE_DATA, ERROR_NO_MORE_ITEMS};
    use windows::Win32::System::Registry::{
        RegEnumKeyExW, RegOpenKeyExW, HKEY, HKEY_LOCAL_MACHINE, KEY_READ,
    };

    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(
            HKEY_LOCAL_MACHINE,
            &HSTRING::from(subkey),
            0,
            KEY_READ,
            &mut hkey,
        )
        .is_err()
        {
            return;
        }
        let _guard = RegKeyGuard(hkey);

        let mut index: u32 = 0;
        loop {
            let mut name_buf = [0u16; 512];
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
            let child_path = format!(r"{subkey}\{child_name}");
            let matches_product =
                read_reg_string(HKEY_LOCAL_MACHINE, &child_path, Some("DisplayName"))
                    .is_some_and(|v| v.eq_ignore_ascii_case("IslandAI"))
                    && read_reg_string(HKEY_LOCAL_MACHINE, &child_path, Some("Publisher"))
                        .is_some_and(|v| v.eq_ignore_ascii_case("island"))
                    && read_reg_string(HKEY_LOCAL_MACHINE, &child_path, Some("UninstallString"))
                        .is_some_and(|v| v.to_ascii_lowercase().contains("msiexec"));

            if matches_product {
                if let Some(install_loc) =
                    read_reg_string(HKEY_LOCAL_MACHINE, &child_path, Some("InstallLocation"))
                {
                    out.push(install_loc);
                }
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn probe_windows_install(exe_path: &Path) -> WindowsInstallProbe {
    use windows::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

    let clean_exe = strip_windows_verbatim_prefix(exe_path);
    let has_sibling_uninstaller = clean_exe
        .parent()
        .is_some_and(|dir| dir.join("uninstall.exe").is_file());

    let mut nsis_install_dirs = Vec::new();
    for val in [
        read_reg_string(HKEY_CURRENT_USER, r"Software\island\IslandAI", None),
        read_reg_string(
            HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\Uninstall\IslandAI",
            Some("InstallLocation"),
        ),
        read_reg_string(
            HKEY_LOCAL_MACHINE,
            r"Software\Microsoft\Windows\CurrentVersion\Uninstall\IslandAI",
            Some("InstallLocation"),
        ),
    ]
    .into_iter()
    .flatten()
    {
        nsis_install_dirs.push(val);
    }

    let mut msi_install_dirs = Vec::new();
    if let Some(val) = read_reg_string(
        HKEY_CURRENT_USER,
        r"Software\island\IslandAI",
        Some("InstallDir"),
    ) {
        msi_install_dirs.push(val);
    }
    enumerate_msi_install_dirs(
        r"Software\Microsoft\Windows\CurrentVersion\Uninstall",
        &mut msi_install_dirs,
    );
    enumerate_msi_install_dirs(
        r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
        &mut msi_install_dirs,
    );

    WindowsInstallProbe {
        has_sibling_uninstaller,
        nsis_install_dirs,
        msi_install_dirs,
    }
}

pub(crate) fn select_release_asset(
    assets: &[GitHubAsset],
    platform: TargetPlatform,
) -> Option<&GitHubAsset> {
    let find_by_suffix = |suffix: &str| {
        assets
            .iter()
            .find(|a| a.name.to_ascii_lowercase().ends_with(suffix))
    };

    match platform {
        TargetPlatform::WindowsPortable => find_by_suffix("_x64_portable.exe")
            .or_else(|| find_by_suffix("portable.exe"))
            .or_else(|| find_by_suffix("-setup.exe")),
        TargetPlatform::WindowsNsis => find_by_suffix("-setup.exe")
            .or_else(|| find_by_suffix("_x64_portable.exe"))
            .or_else(|| find_by_suffix("portable.exe")),
        TargetPlatform::WindowsMsi => find_by_suffix(".msi")
            .or_else(|| find_by_suffix("_x64_portable.exe"))
            .or_else(|| find_by_suffix("portable.exe")),
        TargetPlatform::MacOs => {
            find_by_suffix("_universal.app.tar.gz").or_else(|| find_by_suffix(".app.tar.gz"))
        }
        TargetPlatform::Other => None,
    }
}

pub fn parse_sha256_digest(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    let hex_part = s
        .strip_prefix("sha256:")
        .or_else(|| s.strip_prefix("SHA256:"))
        .unwrap_or(s)
        .trim();
    if hex_part.len() == 64 && hex_part.chars().all(|c| c.is_ascii_hexdigit()) {
        Some(hex_part.to_ascii_lowercase())
    } else {
        None
    }
}

pub fn compute_file_sha256(path: &Path) -> Result<String, String> {
    let mut file =
        std::fs::File::open(path).map_err(|e| format!("无法打开下载文件进行校验: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("读取下载文件进行 SHA-256 校验失败: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

pub fn verify_file_sha256(path: &Path, expected_hex: &str) -> Result<(), String> {
    let actual = compute_file_sha256(path)?;
    if !actual.eq_ignore_ascii_case(expected_hex.trim()) {
        return Err(format!(
            "安装包 SHA-256 校验失败（期望 {}，实际 {}），已中止安装",
            expected_hex.trim(),
            actual
        ));
    }
    Ok(())
}

#[cfg(any(target_os = "macos", test))]
pub(crate) fn resolve_macos_app_bundle_path(exe_path: &Path) -> PathBuf {
    for ancestor in exe_path.ancestors() {
        if ancestor
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("app"))
        {
            return ancestor.to_path_buf();
        }
    }
    PathBuf::from("/Applications/IslandAI.app")
}

#[cfg(any(target_os = "macos", test))]
pub(crate) fn check_macos_bundle_writable(target_app: &Path) -> Result<(), String> {
    const READONLY_HINT: &str =
        "请先将 IslandAI.app 拖入应用程序目录（/Applications）后再更新";

    let raw_str = target_app.to_string_lossy();
    if raw_str.starts_with("/Volumes/") {
        return Err(format!("{READONLY_HINT}（当前正从只读磁盘映像运行）"));
    }

    let parent = target_app
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| format!("{READONLY_HINT}（无法确定安装目录）"))?;

    let probe = parent.join(format!(
        ".island_ai_write_probe_{}",
        uuid::Uuid::new_v4().simple()
    ));
    match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
    {
        Ok(file) => {
            drop(file);
            let _ = std::fs::remove_file(&probe);
        }
        Err(_) => {
            return Err(format!(
                "{READONLY_HINT}（目标目录 {} 当前不可写）",
                parent.display()
            ));
        }
    }

    if target_app.exists()
        && std::fs::metadata(target_app)
            .map(|m| m.permissions().readonly())
            .unwrap_or(false)
    {
        return Err(format!("{READONLY_HINT}（当前应用包为只读）"));
    }

    Ok(())
}

#[cfg(target_os = "macos")]
fn precheck_install_environment() -> Result<(), String> {
    let current_exe =
        std::env::current_exe().map_err(|e| format!("无法获取当前应用路径: {e}"))?;
    let target_app = resolve_macos_app_bundle_path(&current_exe);
    check_macos_bundle_writable(&target_app)
}

#[cfg(not(target_os = "macos"))]
fn precheck_install_environment() -> Result<(), String> {
    Ok(())
}

fn sanitize_asset_filename(name: &str) -> Result<String, String> {
    let base = Path::new(name)
        .file_name()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "." && *s != "..")
        .ok_or_else(|| "无效的更新包文件名".to_string())?;
    let cleaned: String = base
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .collect();
    if cleaned.is_empty() {
        Err("无效的更新包文件名".to_string())
    } else {
        Ok(cleaned)
    }
}

#[derive(Clone)]
pub struct UpdaterService {
    storage: Storage,
    events: EventBus,
    http: reqwest::Client,
    status: Arc<Mutex<UpdateDownloadProgress>>,
    latest_info: Arc<Mutex<Option<UpdateInfo>>>,
    installing_lock: Arc<Mutex<bool>>,
}

impl UpdaterService {
    pub fn new(storage: Storage, events: EventBus) -> Self {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(300))
            .user_agent(format!("IslandAI/{CURRENT_APP_VERSION}"))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            storage,
            events,
            http,
            status: Arc::new(Mutex::new(UpdateDownloadProgress::default())),
            latest_info: Arc::new(Mutex::new(None)),
            installing_lock: Arc::new(Mutex::new(false)),
        }
    }

    pub fn get_status(&self) -> UpdateDownloadProgress {
        self.status
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    fn set_and_emit_status(&self, next: UpdateDownloadProgress) {
        if let Ok(mut guard) = self.status.lock() {
            *guard = next.clone();
        }
        self.events.emit_updater_progress(next);
    }

    pub async fn check_for_updates(&self) -> Result<UpdateInfo, String> {
        self.set_and_emit_status(UpdateDownloadProgress {
            status: UpdateStatus::Checking,
            latest_version: None,
            downloaded_bytes: 0,
            total_bytes: 0,
            progress: 0.0,
            message: Some("正在检查 GitHub 最新版本…".to_string()),
            error: None,
        });

        let resp = match self
            .http
            .get(GITHUB_LATEST_RELEASE_URL)
            .header("Accept", "application/vnd.github+json")
            .send()
            .await
        {
            Ok(r) => r,
            Err(err) => {
                let msg = format!("检查更新失败（无法连接 GitHub）: {err}");
                self.emit_error(None, &msg);
                return Err(msg);
            }
        };

        if !resp.status().is_success() {
            let status = resp.status();
            let msg = format!("GitHub Release 查询返回 HTTP {status}");
            self.emit_error(None, &msg);
            return Err(msg);
        }

        let release: GitHubRelease = match resp.json().await {
            Ok(r) => r,
            Err(err) => {
                let msg = format!("解析 GitHub Release 元数据失败: {err}");
                self.emit_error(None, &msg);
                return Err(msg);
            }
        };

        let latest_version = release
            .tag_name
            .trim()
            .trim_start_matches(['v', 'V'])
            .to_string();
        let has_update = is_newer_version(CURRENT_APP_VERSION, &latest_version);
        let platform = detect_current_platform();
        let asset = select_release_asset(&release.assets, platform);

        let info = UpdateInfo {
            current_version: CURRENT_APP_VERSION.to_string(),
            latest_version: latest_version.clone(),
            has_update,
            release_name: release
                .name
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| release.tag_name.clone()),
            release_notes: release.body.unwrap_or_default(),
            published_at: release.published_at,
            release_url: release.html_url,
            asset_name: asset.map(|a| a.name.clone()),
            asset_size_bytes: asset.map(|a| a.size),
            download_url: asset.map(|a| a.browser_download_url.clone()),
            sha256: asset.and_then(|a| parse_sha256_digest(a.digest.as_deref())),
        };

        if let Ok(mut slot) = self.latest_info.lock() {
            *slot = Some(info.clone());
        }

        if has_update {
            self.set_and_emit_status(UpdateDownloadProgress {
                status: UpdateStatus::Available,
                latest_version: Some(latest_version),
                downloaded_bytes: 0,
                total_bytes: info.asset_size_bytes.unwrap_or(0),
                progress: 0.0,
                message: Some(format!("发现新版本 v{}", info.latest_version)),
                error: None,
            });
        } else {
            self.set_and_emit_status(UpdateDownloadProgress {
                status: UpdateStatus::UpToDate,
                latest_version: Some(latest_version),
                downloaded_bytes: 0,
                total_bytes: 0,
                progress: 100.0,
                message: Some("当前已是最新版本".to_string()),
                error: None,
            });
        }

        Ok(info)
    }

    pub async fn install_update(&self, app: tauri::AppHandle) -> Result<(), String> {
        {
            let mut busy = self
                .installing_lock
                .lock()
                .map_err(|_| "Updater lock poisoned".to_string())?;
            if *busy {
                return Err("正在下载或安装更新，请勿重复点击".to_string());
            }
            *busy = true;
        }
        struct ResetBusy(Arc<Mutex<bool>>);
        impl Drop for ResetBusy {
            fn drop(&mut self) {
                if let Ok(mut g) = self.0.lock() {
                    *g = false;
                }
            }
        }
        let _busy_guard = ResetBusy(Arc::clone(&self.installing_lock));

        let cached_info = self.latest_info.lock().ok().and_then(|g| g.clone());
        let info = match cached_info {
            Some(i) if i.has_update => i,
            _ => self.check_for_updates().await?,
        };

        if !info.has_update {
            return Err("当前已是最新版本，无需更新".to_string());
        }

        if let Err(err) = precheck_install_environment() {
            self.emit_error(Some(info.latest_version.clone()), &err);
            return Err(err);
        }

        let download_url = info
            .download_url
            .clone()
            .ok_or_else(|| "当前平台未找到可用的安装包资产，请前往 GitHub Release 页面查看".to_string())?;
        let raw_asset_name = info
            .asset_name
            .clone()
            .ok_or_else(|| "更新资产缺少文件名".to_string())?;
        let safe_name = sanitize_asset_filename(&raw_asset_name)?;

        if !download_url.starts_with("https://") {
            let msg = "更新下载地址不是 HTTPS 协议，已拒绝下载".to_string();
            self.emit_error(Some(info.latest_version.clone()), &msg);
            return Err(msg);
        }

        let updates_dir = self.storage.data_dir().join("updates");
        std::fs::create_dir_all(&updates_dir)
            .map_err(|e| format!("无法创建更新缓存目录: {e}"))?;

        let part_path = updates_dir.join(format!("{safe_name}.part"));
        let final_path = updates_dir.join(&safe_name);

        // 1. Stream download
        let total_expected = info.asset_size_bytes.unwrap_or(0);
        self.set_and_emit_status(UpdateDownloadProgress {
            status: UpdateStatus::Downloading,
            latest_version: Some(info.latest_version.clone()),
            downloaded_bytes: 0,
            total_bytes: total_expected,
            progress: 0.0,
            message: Some(format!("正在下载 {safe_name}…")),
            error: None,
        });

        let download_res = self
            .stream_download(&download_url, &part_path, &info.latest_version, total_expected)
            .await;
        let downloaded_bytes = match download_res {
            Ok(bytes) => bytes,
            Err(err) => {
                let _ = std::fs::remove_file(&part_path);
                self.emit_error(Some(info.latest_version.clone()), &err);
                return Err(err);
            }
        };

        // 2. Verify SHA-256 if GitHub Release provided a digest
        if let Some(expected_sha) = &info.sha256 {
            self.set_and_emit_status(UpdateDownloadProgress {
                status: UpdateStatus::Verifying,
                latest_version: Some(info.latest_version.clone()),
                downloaded_bytes,
                total_bytes: downloaded_bytes,
                progress: 99.0,
                message: Some("正在校验安装包 SHA-256 完整性…".to_string()),
                error: None,
            });
            let path_for_hash = part_path.clone();
            let sha_expected = expected_sha.clone();
            let verify_res = tokio::task::spawn_blocking(move || {
                verify_file_sha256(&path_for_hash, &sha_expected)
            })
            .await
            .map_err(|e| format!("校验任务异常: {e}"))?;

            if let Err(err) = verify_res {
                let _ = std::fs::remove_file(&part_path);
                self.emit_error(Some(info.latest_version.clone()), &err);
                return Err(err);
            }
        } else {
            warn!(
                version = %info.latest_version,
                asset = %safe_name,
                "GitHub Release asset did not include a sha256 digest; skipping SHA-256 verification"
            );
        }

        if final_path.exists() {
            let _ = std::fs::remove_file(&final_path);
        }
        std::fs::rename(&part_path, &final_path).map_err(|e| {
            let msg = format!("保存安装包失败: {e}");
            self.emit_error(Some(info.latest_version.clone()), &msg);
            msg
        })?;

        // 3. Spawn detached platform installer & exit current app
        self.set_and_emit_status(UpdateDownloadProgress {
            status: UpdateStatus::Installing,
            latest_version: Some(info.latest_version.clone()),
            downloaded_bytes,
            total_bytes: downloaded_bytes,
            progress: 100.0,
            message: Some("正在自动安装更新并重启 IslandAI…".to_string()),
            error: None,
        });

        let install_res = launch_detached_installer(&final_path, &safe_name);
        if let Err(err) = install_res {
            warn!(error = %err, "Failed to launch detached updater");
            self.emit_error(Some(info.latest_version.clone()), &err);
            return Err(err);
        }

        info!(
            version = %info.latest_version,
            asset = %safe_name,
            "Detached auto-updater launched; exiting current IslandAI process"
        );
        // Give frontend a brief moment to receive the 'installing' event before exiting
        tokio::time::sleep(Duration::from_millis(250)).await;
        app.exit(0);
        Ok(())
    }

    async fn stream_download(
        &self,
        url: &str,
        part_path: &Path,
        latest_version: &str,
        fallback_total: u64,
    ) -> Result<u64, String> {
        let resp = self
            .http
            .get(url)
            .send()
            .await
            .map_err(|e| format!("下载更新包网络请求失败: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("下载更新包失败: HTTP {}", resp.status()));
        }

        let total = resp.content_length().unwrap_or(fallback_total);
        let mut file =
            std::fs::File::create(part_path).map_err(|e| format!("创建临时安装包失败: {e}"))?;

        let mut stream = resp.bytes_stream();
        let mut downloaded: u64 = 0;
        let mut last_emit = Instant::now();

        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res.map_err(|e| format!("更新包下载中断: {e}"))?;
            file.write_all(&chunk)
                .map_err(|e| format!("写入更新包失败: {e}"))?;
            downloaded = downloaded.saturating_add(chunk.len() as u64);

            if last_emit.elapsed() >= Duration::from_millis(200) {
                last_emit = Instant::now();
                let denom = total.max(downloaded).max(1);
                let pct = ((downloaded as f64 / denom as f64) * 98.0).clamp(0.0, 98.0);
                self.set_and_emit_status(UpdateDownloadProgress {
                    status: UpdateStatus::Downloading,
                    latest_version: Some(latest_version.to_string()),
                    downloaded_bytes: downloaded,
                    total_bytes: denom,
                    progress: (pct * 10.0).round() / 10.0,
                    message: Some(format!("正在下载更新 ({:.0}%)…", pct)),
                    error: None,
                });
            }
        }

        file.flush()
            .map_err(|e| format!("刷新更新包文件失败: {e}"))?;
        Ok(downloaded)
    }

    fn emit_error(&self, latest_version: Option<String>, msg: &str) {
        self.set_and_emit_status(UpdateDownloadProgress {
            status: UpdateStatus::Error,
            latest_version,
            downloaded_bytes: 0,
            total_bytes: 0,
            progress: 0.0,
            message: None,
            error: Some(msg.to_string()),
        });
    }
}

// ============================================================================
// Platform Detached Auto-Install & Relaunch
// ============================================================================

#[cfg(target_os = "windows")]
fn launch_detached_installer(installer_path: &Path, asset_name: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let raw_exe = std::env::current_exe()
        .map_err(|e| format!("无法获取当前可执行文件路径: {e}"))?;
    let current_exe = strip_windows_verbatim_prefix(&raw_exe);
    let install_dir = current_exe
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_default();
    let current_pid = std::process::id().to_string();
    let mode = windows_installer_mode_for_asset(asset_name);

    let script_path = std::env::temp_dir().join(format!(
        "island_ai_update_{}.ps1",
        uuid::Uuid::new_v4().simple()
    ));

    // All paths are passed via environment variables so spaces, CJK chars, or special
    // characters in usernames/directories can never cause shell quoting or injection issues.
    let ps_script = r#"
$ErrorActionPreference = 'SilentlyContinue'
$targetPid = [int]$env:ISLAND_PID
$installer = $env:ISLAND_INSTALLER
$targetExe = $env:ISLAND_TARGET_EXE
$installDir = $env:ISLAND_INSTALL_DIR
$mode = $env:ISLAND_MODE
$selfScript = $MyInvocation.MyCommand.Path

for ($i = 0; $i -lt 60; $i++) {
    if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 500
}
Start-Sleep -Milliseconds 300

$cleanDir = if ($installDir) { $installDir.Trim() } else { '' }
if ($cleanDir.Length -gt 3) {
    $cleanDir = $cleanDir.TrimEnd('\')
}

$shouldRelaunch = $true
if ($mode -eq 'portable') {
    $copied = $false
    for ($retry = 0; $retry -lt 15; $retry++) {
        try {
            Copy-Item -LiteralPath $installer -Destination $targetExe -Force -ErrorAction Stop
            $copied = $true
            break
        } catch {
            Start-Sleep -Milliseconds 500
        }
    }
    $shouldRelaunch = $copied
} elseif ($mode -eq 'msi') {
    $msiArgs = "/i `"$installer`" /passive /norestart"
    if ($cleanDir) {
        $msiArgs = "$msiArgs INSTALLDIR=`"$cleanDir`""
    }
    Start-Process -FilePath 'msiexec.exe' -ArgumentList $msiArgs -Wait
} else {
    $nsisArgs = '/S /UPDATE'
    if ($cleanDir) {
        $nsisArgs = "/S /UPDATE /D=$cleanDir"
    }
    Start-Process -FilePath $installer -ArgumentList $nsisArgs -Wait
}

if ($shouldRelaunch) {
    $launchExe = $null
    if ($targetExe -and (Test-Path -LiteralPath $targetExe)) {
        $launchExe = $targetExe
    } elseif ($cleanDir) {
        $fallbackExe = Join-Path $cleanDir 'island-ai.exe'
        if (Test-Path -LiteralPath $fallbackExe) {
            $launchExe = $fallbackExe
        }
    }
    if ($launchExe) {
        Start-Process -FilePath $launchExe
    }
}

Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $selfScript -Force -ErrorAction SilentlyContinue
"#;

    std::fs::write(&script_path, ps_script.as_bytes())
        .map_err(|e| format!("写入自动更新脚本失败: {e}"))?;

    Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
        ])
        .arg(&script_path)
        .env("ISLAND_PID", current_pid)
        .env("ISLAND_INSTALLER", installer_path)
        .env("ISLAND_TARGET_EXE", &current_exe)
        .env("ISLAND_INSTALL_DIR", &install_dir)
        .env("ISLAND_MODE", mode)
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("启动自动更新安装进程失败: {e}"))?;

    Ok(())
}

#[cfg(target_os = "macos")]
fn launch_detached_installer(archive_path: &Path, _asset_name: &str) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    use std::process::{Command, Stdio};

    let current_exe = std::env::current_exe()
        .map_err(|e| format!("无法获取当前应用路径: {e}"))?;
    let target_app = resolve_macos_app_bundle_path(&current_exe);
    check_macos_bundle_writable(&target_app)?;

    let staging_dir = std::env::temp_dir().join(format!(
        "island_ai_update_stage_{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&staging_dir)
        .map_err(|e| format!("无法创建更新解压临时目录: {e}"))?;

    let tar_status = Command::new("/usr/bin/tar")
        .arg("-xzf")
        .arg(archive_path)
        .arg("-C")
        .arg(&staging_dir)
        .status()
        .map_err(|e| format!("执行 tar 解压更新包失败: {e}"))?;
    if !tar_status.success() {
        let _ = std::fs::remove_dir_all(&staging_dir);
        return Err(format!("更新包解压失败（tar 退出码: {tar_status}）"));
    }

    let extracted_app = find_extracted_app_bundle(&staging_dir).ok_or_else(|| {
        let _ = std::fs::remove_dir_all(&staging_dir);
        "更新包中未找到 IslandAI.app".to_string()
    })?;

    let script_path = PathBuf::from(format!(
        "/tmp/island_ai_update_{}.sh",
        uuid::Uuid::new_v4().simple()
    ));
    let sh_script = r#"#!/bin/sh
set -eu
SCRIPT_PATH="$0"
cleanup() {
  rm -rf "$ISLAND_STAGING_DIR" "$SCRIPT_PATH" || true
}
trap cleanup EXIT

i=0
while kill -0 "$ISLAND_PID" 2>/dev/null && [ "$i" -lt 60 ]; do
  sleep 0.5
  i=$((i + 1))
done
sleep 0.3

BACKUP_APP="${ISLAND_TARGET_APP}.bak"
rm -rf "$BACKUP_APP"
if [ -d "$ISLAND_TARGET_APP" ]; then
  mv "$ISLAND_TARGET_APP" "$BACKUP_APP"
fi

if mv "$ISLAND_NEW_APP" "$ISLAND_TARGET_APP"; then
  rm -rf "$BACKUP_APP"
else
  if [ -d "$BACKUP_APP" ]; then
    mv "$BACKUP_APP" "$ISLAND_TARGET_APP" || true
  fi
  exit 1
fi

xattr -dr com.apple.quarantine "$ISLAND_TARGET_APP" 2>/dev/null || true
open "$ISLAND_TARGET_APP"
rm -f "$ISLAND_ARCHIVE" || true
"#;

    std::fs::write(&script_path, sh_script.as_bytes())
        .map_err(|e| format!("写入 macOS 更新脚本失败: {e}"))?;
    let _ = std::fs::set_permissions(&script_path, std::fs::Permissions::from_mode(0o700));

    Command::new("/bin/sh")
        .arg(&script_path)
        .env("ISLAND_PID", std::process::id().to_string())
        .env("ISLAND_NEW_APP", &extracted_app)
        .env("ISLAND_TARGET_APP", &target_app)
        .env("ISLAND_STAGING_DIR", &staging_dir)
        .env("ISLAND_ARCHIVE", archive_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("启动 macOS 自动更新脚本失败: {e}"))?;

    Ok(())
}

#[cfg(target_os = "macos")]
fn find_extracted_app_bundle(root: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(root).ok()?;
    let mut subdirs = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            if p.extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("app"))
            {
                return Some(p);
            }
            subdirs.push(p);
        }
    }
    for sub in subdirs {
        if let Ok(inner) = std::fs::read_dir(sub) {
            for entry in inner.flatten() {
                let p = entry.path();
                if p.is_dir()
                    && p.extension()
                        .and_then(|e| e.to_str())
                        .is_some_and(|e| e.eq_ignore_ascii_case("app"))
                {
                    return Some(p);
                }
            }
        }
    }
    None
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn launch_detached_installer(_installer_path: &Path, _asset_name: &str) -> Result<(), String> {
    Err("当前操作系统暂不支持自动覆盖安装，请从 GitHub Release 手动下载".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_comparison_handles_v_prefix_and_prereleases() {
        assert!(is_newer_version("1.0.3", "v1.0.4"));
        assert!(is_newer_version("1.0.3", "1.1.0"));
        assert!(is_newer_version("1.0.3", "2.0.0"));
        assert!(is_newer_version("1.1.0-beta.1", "1.1.0"));
        assert!(!is_newer_version("1.0.3", "v1.0.3"));
        assert!(!is_newer_version("1.2.0", "v1.1.9"));
        assert!(!is_newer_version("1.1.0", "1.1.0-rc.1"));
    }

    #[test]
    fn selects_expected_asset_per_platform_and_install_kind() {
        let assets = vec![
            GitHubAsset {
                name: "IslandAI_1.1.0_x64-setup.exe".to_string(),
                size: 12_000_000,
                browser_download_url: "https://example.com/setup.exe".to_string(),
                digest: None,
            },
            GitHubAsset {
                name: "IslandAI_1.1.0_x64_zh-CN.msi".to_string(),
                size: 13_000_000,
                browser_download_url: "https://example.com/setup.msi".to_string(),
                digest: None,
            },
            GitHubAsset {
                name: "IslandAI_1.1.0_x64_portable.exe".to_string(),
                size: 11_000_000,
                browser_download_url: "https://example.com/portable.exe".to_string(),
                digest: None,
            },
            GitHubAsset {
                name: "IslandAI_1.1.0_universal.app.tar.gz".to_string(),
                size: 18_000_000,
                browser_download_url: "https://example.com/universal.app.tar.gz".to_string(),
                digest: None,
            },
        ];

        assert_eq!(
            select_release_asset(&assets, TargetPlatform::WindowsNsis).map(|a| a.name.as_str()),
            Some("IslandAI_1.1.0_x64-setup.exe")
        );
        assert_eq!(
            select_release_asset(&assets, TargetPlatform::WindowsMsi).map(|a| a.name.as_str()),
            Some("IslandAI_1.1.0_x64_zh-CN.msi")
        );
        assert_eq!(
            select_release_asset(&assets, TargetPlatform::WindowsPortable)
                .map(|a| a.name.as_str()),
            Some("IslandAI_1.1.0_x64_portable.exe")
        );
        assert_eq!(
            select_release_asset(&assets, TargetPlatform::MacOs).map(|a| a.name.as_str()),
            Some("IslandAI_1.1.0_universal.app.tar.gz")
        );

        // Fallback when only NSIS setup exists for Windows portable
        let only_nsis = vec![assets[0].clone()];
        assert_eq!(
            select_release_asset(&only_nsis, TargetPlatform::WindowsPortable)
                .map(|a| a.name.as_str()),
            Some("IslandAI_1.1.0_x64-setup.exe")
        );

        // MSI never falls back to NSIS -setup.exe (which would install a second per-user copy)
        let nsis_and_portable = vec![assets[0].clone(), assets[2].clone()];
        assert_eq!(
            select_release_asset(&nsis_and_portable, TargetPlatform::WindowsMsi)
                .map(|a| a.name.as_str()),
            Some("IslandAI_1.1.0_x64_portable.exe")
        );
        assert_eq!(
            select_release_asset(&only_nsis, TargetPlatform::WindowsMsi)
                .map(|a| a.name.as_str()),
            None
        );
    }

    #[test]
    fn detects_windows_install_kinds_prefixes_and_macos_bundle() {
        let empty_probe = WindowsInstallProbe::default();

        // Explicit portable filename always stays portable, even beside an uninstaller
        let sibling_uninst_probe = WindowsInstallProbe {
            has_sibling_uninstaller: true,
            ..Default::default()
        };
        assert_eq!(
            classify_windows_install(
                Some(Path::new(r"D:\IslandAI\IslandAI_1.2.0_x64_portable.exe")),
                &sibling_uninst_probe,
            ),
            TargetPlatform::WindowsPortable
        );

        // Custom NSIS install directory with sibling uninstall.exe
        assert_eq!(
            classify_windows_install(
                Some(Path::new(r"D:\IslandAI\island-ai.exe")),
                &sibling_uninst_probe,
            ),
            TargetPlatform::WindowsNsis
        );

        // Custom NSIS install directory via quoted InstallLocation registry value
        let nsis_reg_probe = WindowsInstallProbe {
            nsis_install_dirs: vec![r#""D:\IslandAI\""#.to_string()],
            ..Default::default()
        };
        assert_eq!(
            classify_windows_install(
                Some(Path::new(r"\\?\D:\IslandAI\island-ai.exe")),
                &nsis_reg_probe,
            ),
            TargetPlatform::WindowsNsis
        );

        // Default and custom MSI directories matched via MSI InstallDir/InstallLocation registry
        let msi_reg_probe = WindowsInstallProbe {
            msi_install_dirs: vec![
                r"C:\Program Files\IslandAI\".to_string(),
                r"D:\Apps\IslandAI".to_string(),
            ],
            ..Default::default()
        };
        assert_eq!(
            classify_windows_install(
                Some(Path::new(r"C:\Program Files\IslandAI\island-ai.exe")),
                &msi_reg_probe,
            ),
            TargetPlatform::WindowsMsi
        );
        assert_eq!(
            classify_windows_install(
                Some(Path::new(r"D:\Apps\IslandAI\island-ai.exe")),
                &msi_reg_probe,
            ),
            TargetPlatform::WindowsMsi
        );

        // Fallback path heuristics without registry
        assert_eq!(
            classify_windows_install(
                Some(Path::new(r"C:\Program Files\IslandAI\island-ai.exe")),
                &empty_probe,
            ),
            TargetPlatform::WindowsMsi
        );
        assert_eq!(
            classify_windows_install(
                Some(Path::new(r"C:\Users\Alice\AppData\Local\IslandAI\island-ai.exe")),
                &empty_probe,
            ),
            TargetPlatform::WindowsNsis
        );
        assert_eq!(
            classify_windows_install(
                Some(Path::new(r"D:\Downloads\island-ai.exe")),
                &empty_probe,
            ),
            TargetPlatform::WindowsPortable
        );

        // Windows verbatim prefix normalization
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\D:\IslandAI\island-ai.exe")),
            PathBuf::from(r"D:\IslandAI\island-ai.exe")
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\UNC\server\share\island-ai.exe")),
            PathBuf::from(r"\\server\share\island-ai.exe")
        );

        // Asset mode routing
        assert_eq!(
            windows_installer_mode_for_asset("IslandAI_1.2.0_x64_zh-CN.msi"),
            "msi"
        );
        assert_eq!(
            windows_installer_mode_for_asset("IslandAI_1.2.0_x64-setup.exe"),
            "nsis"
        );
        assert_eq!(
            windows_installer_mode_for_asset("IslandAI_1.2.0_x64_portable.exe"),
            "portable"
        );

        assert_eq!(
            resolve_macos_app_bundle_path(Path::new(
                "/Applications/IslandAI.app/Contents/MacOS/island-ai"
            )),
            PathBuf::from("/Applications/IslandAI.app")
        );
        assert_eq!(
            resolve_macos_app_bundle_path(Path::new("/Users/dev/project/target/debug/island-ai")),
            PathBuf::from("/Applications/IslandAI.app")
        );
    }

    #[test]
    fn sha256_digest_parsing_and_file_verification() {
        let dir = std::env::temp_dir().join(format!("island_upd_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file_path = dir.join("sample.bin");
        std::fs::write(&file_path, b"island-ai-release-payload").unwrap();

        let digest = compute_file_sha256(&file_path).unwrap();
        assert_eq!(digest.len(), 64);

        let parsed = parse_sha256_digest(Some(&format!("sha256:{digest}"))).unwrap();
        assert_eq!(parsed, digest);
        assert!(parse_sha256_digest(Some("sha256:not-a-valid-hash")).is_none());

        assert!(verify_file_sha256(&file_path, &digest).is_ok());
        assert!(verify_file_sha256(&file_path, &"0".repeat(64)).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn macos_writability_precheck_rejects_dmg_volumes_and_accepts_writable_dir() {
        let dmg_err = check_macos_bundle_writable(Path::new("/Volumes/IslandAI/IslandAI.app"))
            .expect_err("running from /Volumes DMG must be rejected");
        assert!(dmg_err.contains("请先将 IslandAI.app 拖入应用程序目录"));

        let dir = std::env::temp_dir().join(format!("island_upd_mac_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let writable_app = dir.join("IslandAI.app");
        assert!(check_macos_bundle_writable(&writable_app).is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
