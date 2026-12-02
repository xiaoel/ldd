use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tracing::warn;
use uuid::Uuid;

use crate::core::storage::Storage;
use crate::events::EventBus;
use crate::models::{now_millis, ClipboardItem, ClipboardItemKind};
use crate::platform::{ClipboardReadResult, PlatformAdapter};

const CLIPBOARD_POLL_MS: u64 = 600;
const MAX_UNPINNED_ITEMS: usize = 100;
const SELF_WRITE_SUPPRESS_WINDOW: Duration = Duration::from_secs(3);

#[derive(Clone)]
pub struct ClipboardService {
    storage: Storage,
    platform: Arc<dyn PlatformAdapter>,
    events: EventBus,
    last_seq: Arc<Mutex<Option<u32>>>,
    suppressed_self_write: Arc<Mutex<Option<(String, Instant)>>>,
}

impl ClipboardService {
    pub fn new(storage: Storage, platform: Arc<dyn PlatformAdapter>, events: EventBus) -> Self {
        Self {
            storage,
            platform,
            events,
            last_seq: Arc::new(Mutex::new(None)),
            suppressed_self_write: Arc::new(Mutex::new(None)),
        }
    }

    pub fn start_polling(&self) {
        let service = self.clone();
        tauri::async_runtime::spawn(async move {
            // Initialize baseline sequence number so pre-existing clipboard contents on startup
            // are not spuriously re-emitted as brand-new notifications.
            let init_platform = service.platform.clone();
            if let Ok(initial_seq) =
                tokio::task::spawn_blocking(move || init_platform.get_clipboard_sequence()).await
            {
                if let Ok(mut guard) = service.last_seq.lock() {
                    *guard = initial_seq;
                }
            }

            let mut interval = tokio::time::interval(Duration::from_millis(CLIPBOARD_POLL_MS));
            loop {
                interval.tick().await;
                let platform_ref = service.platform.clone();
                let seq_opt =
                    tokio::task::spawn_blocking(move || platform_ref.get_clipboard_sequence())
                        .await
                        .ok()
                        .flatten();

                let Some(seq) = seq_opt else {
                    continue;
                };

                let changed = {
                    let Ok(guard) = service.last_seq.lock() else {
                        continue;
                    };
                    *guard != Some(seq)
                };

                if !changed {
                    continue;
                }

                let platform_read = service.platform.clone();
                let read_outcome =
                    tokio::task::spawn_blocking(move || platform_read.read_clipboard_text_if_safe())
                        .await
                        .unwrap_or(ClipboardReadResult::Busy);

                match read_outcome {
                    ClipboardReadResult::Busy => {
                        // Do NOT advance `last_seq` so the next poll retries cleanly once the
                        // source application releases the OS clipboard lock.
                        continue;
                    }
                    ClipboardReadResult::EmptyOrSensitive => {
                        if let Ok(mut guard) = service.last_seq.lock() {
                            *guard = Some(seq);
                        }
                    }
                    ClipboardReadResult::Text(raw_text) => {
                        if let Ok(mut guard) = service.last_seq.lock() {
                            *guard = Some(seq);
                        }
                        let svc_capture = service.clone();
                        let _ = tokio::task::spawn_blocking(move || {
                            svc_capture.capture_text(&raw_text);
                        })
                        .await;
                    }
                }
            }
        });
    }

    pub fn capture_text(&self, raw_text: &str) -> Option<ClipboardItem> {
        let trimmed = raw_text.trim();
        if trimmed.is_empty() {
            return None;
        }

        // Skip self-originated writes from clipboard_paste_item / quick_ask_paste_back.
        if let Ok(mut guard) = self.suppressed_self_write.lock() {
            if let Some((ref ignored_text, at)) = *guard {
                if at.elapsed() <= SELF_WRITE_SUPPRESS_WINDOW && ignored_text == raw_text {
                    *guard = None;
                    return None;
                }
                if at.elapsed() > SELF_WRITE_SUPPRESS_WINDOW {
                    *guard = None;
                }
            }
        }

        let kind = classify_clipboard_text(trimmed);
        let preview = build_preview(trimmed);
        let new_id = Uuid::new_v4().to_string();

        match self.storage.upsert_clipboard_entry(
            &new_id,
            kind,
            &preview,
            raw_text,
            now_millis(),
            MAX_UNPINNED_ITEMS,
        ) {
            Ok(item) => {
                self.events.emit_clipboard_updated(item.clone());
                Some(item)
            }
            Err(err) => {
                warn!(error = %err, "Failed to persist clipboard item");
                None
            }
        }
    }

    pub fn write_text_suppressing_capture(&self, text: &str) -> Result<(), String> {
        if let Ok(mut guard) = self.suppressed_self_write.lock() {
            *guard = Some((text.to_string(), Instant::now()));
        }
        if let Err(err) = self.platform.write_clipboard_text(text) {
            if let Ok(mut guard) = self.suppressed_self_write.lock() {
                *guard = None;
            }
            return Err(err);
        }
        if let Some(new_seq) = self.platform.get_clipboard_sequence() {
            if let Ok(mut seq_guard) = self.last_seq.lock() {
                *seq_guard = Some(new_seq);
            }
        }
        Ok(())
    }

    pub fn list(&self, query: Option<&str>, limit: Option<usize>) -> Result<Vec<ClipboardItem>, String> {
        self.storage
            .list_clipboard_items(query, limit.unwrap_or(50))
    }

    pub fn get_by_id(&self, id: &str) -> Result<Option<ClipboardItem>, String> {
        self.storage.get_clipboard_item_by_id(id)
    }

    pub fn toggle_pin(&self, id: &str) -> Result<ClipboardItem, String> {
        self.storage.toggle_clipboard_pin(id)
    }

    pub fn delete_item(&self, id: &str) -> Result<(), String> {
        self.storage.delete_clipboard_item(id)
    }

    pub fn clear(&self, keep_pinned: bool) -> Result<(), String> {
        self.storage.clear_clipboard_history(keep_pinned)
    }
}

pub fn classify_clipboard_text(trimmed: &str) -> ClipboardItemKind {
    if is_color_value(trimmed) {
        return ClipboardItemKind::Color;
    }
    if is_http_url(trimmed) {
        return ClipboardItemKind::Url;
    }
    ClipboardItemKind::Text
}

fn is_http_url(s: &str) -> bool {
    if s.contains(char::is_whitespace) {
        return false;
    }
    let lower = s.to_ascii_lowercase();
    (lower.starts_with("http://") || lower.starts_with("https://"))
        && reqwest::Url::parse(s).is_ok()
}

fn is_color_value(s: &str) -> bool {
    if let Some(hex) = s.strip_prefix('#') {
        return matches!(hex.len(), 3 | 6 | 8) && hex.chars().all(|c| c.is_ascii_hexdigit());
    }
    let lower = s.to_ascii_lowercase();
    if let Some(inner) = lower
        .strip_prefix("rgb(")
        .or_else(|| lower.strip_prefix("rgba("))
        .and_then(|rest| rest.strip_suffix(')'))
    {
        let parts: Vec<&str> = inner.split(',').map(str::trim).collect();
        if matches!(parts.len(), 3 | 4) {
            return parts.iter().take(3).all(|p| p.parse::<u8>().is_ok())
                && parts
                    .get(3)
                    .is_none_or(|a| a.parse::<f32>().is_ok_and(|v| (0.0..=1.0).contains(&v)));
        }
    }
    false
}

fn build_preview(trimmed: &str) -> String {
    let single_line: String = trimmed
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let mut out = String::new();
    for (idx, ch) in single_line.chars().enumerate() {
        if idx >= 160 {
            out.push('…');
            break;
        }
        out.push(ch);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::create_platform_adapter;

    #[test]
    fn classifies_color_url_and_plain_text() {
        assert_eq!(classify_clipboard_text("#fff"), ClipboardItemKind::Color);
        assert_eq!(classify_clipboard_text("#38BDF8"), ClipboardItemKind::Color);
        assert_eq!(
            classify_clipboard_text("#38BDF8CC"),
            ClipboardItemKind::Color
        );
        assert_eq!(
            classify_clipboard_text("rgb(16, 185, 129)"),
            ClipboardItemKind::Color
        );
        assert_eq!(
            classify_clipboard_text("rgba(255, 0, 128, 0.5)"),
            ClipboardItemKind::Color
        );
        assert_eq!(
            classify_clipboard_text("https://island.ai/docs?v=0.5"),
            ClipboardItemKind::Url
        );
        assert_eq!(
            classify_clipboard_text("not a color #12345"),
            ClipboardItemKind::Text
        );
        assert_eq!(
            classify_clipboard_text("hello world"),
            ClipboardItemKind::Text
        );
    }

    #[test]
    fn deduplicates_bumps_timestamp_and_prunes_unpinned_to_100() {
        let dir = std::env::temp_dir().join(format!("island_clip_test_{}", Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let (events, _log) = EventBus::memory();
        let svc = ClipboardService::new(storage.clone(), create_platform_adapter(), events);

        // Insert pinned item first
        let pinned_item = svc.capture_text("#10B981").unwrap();
        assert_eq!(pinned_item.kind, ClipboardItemKind::Color);
        let toggled = svc.toggle_pin(&pinned_item.id).unwrap();
        assert!(toggled.pinned);

        // Insert 105 distinct unpinned items -> should prune unpinned down to 100
        for i in 0..105 {
            storage
                .upsert_clipboard_entry(
                    &format!("id-{i}"),
                    ClipboardItemKind::Text,
                    &format!("entry {i}"),
                    &format!("entry {i}"),
                    1000 + i as i64,
                    MAX_UNPINNED_ITEMS,
                )
                .unwrap();
        }

        let all = svc.list(None, Some(200)).unwrap();
        // 1 pinned + 100 unpinned = 101 total
        assert_eq!(all.len(), 101);
        assert!(all[0].pinned);
        assert_eq!(all[0].id, pinned_item.id);

        // Duplicate full_text bumps timestamp without creating a second row
        let dup_first = storage
            .upsert_clipboard_entry(
                "dup-new-id",
                ClipboardItemKind::Text,
                "entry 50",
                "entry 50",
                999_999,
                MAX_UNPINNED_ITEMS,
            )
            .unwrap();
        assert_eq!(dup_first.id, "id-50");
        let after_dup = svc.list(None, Some(200)).unwrap();
        assert_eq!(after_dup.len(), 101);
        assert_eq!(after_dup[1].id, "id-50"); // Right below the pinned item

        // Clear unpinned keeps pinned entry
        svc.clear(true).unwrap();
        let remaining = svc.list(None, Some(50)).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].id, pinned_item.id);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
