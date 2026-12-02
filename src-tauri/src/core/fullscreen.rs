use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::core::storage::Storage;
use crate::events::EventBus;
use crate::models::FullscreenState;
use crate::platform::PlatformAdapter;

const POLL_INTERVAL_MS: u64 = 1500;

/// Watches the foreground application and emits `island://fullscreen-changed` when the
/// island should hide because a non-whitelisted app is running fullscreen.
#[derive(Clone)]
pub struct FullscreenWatcher {
    storage: Storage,
    platform: Arc<dyn PlatformAdapter>,
    events: EventBus,
    last: Arc<Mutex<Option<FullscreenState>>>,
}

impl FullscreenWatcher {
    pub fn new(
        storage: Storage,
        platform: Arc<dyn PlatformAdapter>,
        events: EventBus,
    ) -> Self {
        Self {
            storage,
            platform,
            events,
            last: Arc::new(Mutex::new(None)),
        }
    }

    /// Starts a 1500ms background poll loop. Safe to call once during app setup.
    pub fn start(&self) {
        let watcher = self.clone();
        // Use Tauri's runtime: `start()` is called from the synchronous setup closure.
        tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(POLL_INTERVAL_MS));
            loop {
                interval.tick().await;
                watcher.tick();
            }
        });
    }

    pub(crate) fn tick(&self) {
        let settings = self.storage.load_settings();
        let app = self.platform.foreground_fullscreen_app();
        let hidden = settings.layout.auto_hide_in_fullscreen
            && should_hide_for_fullscreen(app.as_deref(), &settings.layout.fullscreen_whitelist);
        let state = FullscreenState { hidden, app };

        let changed = match self.last.lock() {
            Ok(mut last) => {
                if last.as_ref() == Some(&state) {
                    false
                } else {
                    *last = Some(state.clone());
                    true
                }
            }
            Err(_) => false,
        };

        if changed {
            self.events.emit_fullscreen_changed(state);
        }
    }
}

/// Case-insensitive app-name normalization used for whitelist comparisons.
pub(crate) fn normalize_app_name(raw: &str) -> String {
    let lowered = raw.trim().to_lowercase();
    lowered
        .strip_suffix(".exe")
        .map(str::to_string)
        .unwrap_or(lowered)
}

/// Returns true when a fullscreen app is present and is not explicitly whitelisted.
pub(crate) fn should_hide_for_fullscreen(app: Option<&str>, whitelist: &[String]) -> bool {
    let Some(app) = app else {
        return false;
    };
    let normalized = normalize_app_name(app);
    if normalized.is_empty() {
        return false;
    }
    !whitelist
        .iter()
        .any(|allowed| normalize_app_name(allowed) == normalized)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whitelist_matching_ignores_case_and_exe_suffix() {
        let whitelist = vec!["Code.exe".to_string(), "WindowsTerminal".to_string()];

        assert!(!should_hide_for_fullscreen(Some("code"), &whitelist));
        assert!(!should_hide_for_fullscreen(Some("CODE.EXE"), &whitelist));
        assert!(!should_hide_for_fullscreen(
            Some("windowsterminal.exe"),
            &whitelist
        ));
        assert!(should_hide_for_fullscreen(Some("chrome"), &whitelist));
        assert!(!should_hide_for_fullscreen(None, &whitelist));
        assert!(!should_hide_for_fullscreen(Some("   "), &whitelist));
    }

    #[test]
    fn normalize_app_name_strips_exe_and_trims() {
        assert_eq!(normalize_app_name("  Cursor.EXE "), "cursor");
        assert_eq!(normalize_app_name("feishu"), "feishu");
        assert_eq!(normalize_app_name(""), "");
    }
}
