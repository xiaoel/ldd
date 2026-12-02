use uuid::Uuid;

use crate::core::storage::Storage;
use crate::models::{now_millis, MemoItem};

const MAX_TITLE_CHARS: usize = 120;
const AUTO_TITLE_CHARS: usize = 40;
const MAX_CONTENT_CHARS: usize = 64 * 1024;

#[derive(Clone)]
pub struct MemoService {
    storage: Storage,
}

impl MemoService {
    pub fn new(storage: Storage) -> Self {
        Self { storage }
    }

    pub fn list(&self, query: Option<&str>) -> Result<Vec<MemoItem>, String> {
        self.storage.list_memos(query)
    }

    pub fn upsert(
        &self,
        id: Option<String>,
        title: String,
        content: String,
        pinned: Option<bool>,
        completed: Option<bool>,
    ) -> Result<MemoItem, String> {
        let trimmed_title = title.trim();
        let trimmed_content = content.trim();
        if trimmed_title.is_empty() && trimmed_content.is_empty() {
            return Err("备忘录标题和内容不能同时为空".to_string());
        }

        let resolved_title = if !trimmed_title.is_empty() {
            truncate_chars(trimmed_title, MAX_TITLE_CHARS)
        } else {
            derive_title_from_content(trimmed_content)
        };
        let normalized_content: String = content.chars().take(MAX_CONTENT_CHARS).collect();

        let now = now_millis();
        let existing = match id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(existing_id) => self.storage.get_memo_by_id(existing_id)?,
            None => None,
        };

        let item = if let Some(prev) = existing {
            MemoItem {
                id: prev.id,
                title: resolved_title,
                content: normalized_content,
                pinned: pinned.unwrap_or(prev.pinned),
                completed: completed.unwrap_or(prev.completed),
                created_at: prev.created_at,
                updated_at: now,
            }
        } else {
            let new_id = id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| Uuid::new_v4().to_string());
            MemoItem {
                id: new_id,
                title: resolved_title,
                content: normalized_content,
                pinned: pinned.unwrap_or(false),
                completed: completed.unwrap_or(false),
                created_at: now,
                updated_at: now,
            }
        };

        self.storage.upsert_memo(&item)?;
        Ok(item)
    }

    pub fn toggle_pin(&self, id: &str) -> Result<MemoItem, String> {
        self.storage.toggle_memo_pin(id)
    }

    pub fn toggle_complete(&self, id: &str) -> Result<MemoItem, String> {
        self.storage.toggle_memo_complete(id)
    }

    pub fn delete(&self, id: &str) -> Result<(), String> {
        self.storage.delete_memo(id)
    }
}

fn derive_title_from_content(content: &str) -> String {
    let first_line = content
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("未命名备忘");
    truncate_chars(first_line, AUTO_TITLE_CHARS)
}

fn truncate_chars(input: &str, max_chars: usize) -> String {
    if input.chars().count() <= max_chars {
        input.to_string()
    } else {
        let mut out: String = input.chars().take(max_chars).collect();
        out.push('…');
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_service() -> (MemoService, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("island_memo_test_{}", Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        (MemoService::new(storage), dir)
    }

    #[test]
    fn memo_crud_pin_complete_and_search_roundtrip() {
        let (svc, dir) = make_service();

        assert!(svc
            .upsert(None, "   ".to_string(), "".to_string(), None, None)
            .is_err());

        let m1 = svc
            .upsert(
                None,
                "周会准备".to_string(),
                "同步 Q2 进度与风险清单".to_string(),
                None,
                None,
            )
            .unwrap();
        assert!(!m1.pinned);
        assert!(!m1.completed);

        std::thread::sleep(std::time::Duration::from_millis(5));
        let m2 = svc
            .upsert(
                None,
                "".to_string(),
                "购买显示器支架\n记得量桌面厚度".to_string(),
                None,
                None,
            )
            .unwrap();
        assert_eq!(m2.title, "购买显示器支架");

        // Latest updated appears first when neither is pinned
        let list = svc.list(None).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].id, m2.id);
        assert_eq!(list[1].id, m1.id);

        // Pin m1 -> m1 jumps to top
        let m1_pinned = svc.toggle_pin(&m1.id).unwrap();
        assert!(m1_pinned.pinned);
        let list_after_pin = svc.list(None).unwrap();
        assert_eq!(list_after_pin[0].id, m1.id);

        // Toggle complete on m2
        let m2_done = svc.toggle_complete(&m2.id).unwrap();
        assert!(m2_done.completed);

        // Update m1 preserves pinned flag when pinned=None
        let m1_updated = svc
            .upsert(
                Some(m1.id.clone()),
                "周会准备（已定稿）".to_string(),
                "增加性能压测报告".to_string(),
                None,
                None,
            )
            .unwrap();
        assert_eq!(m1_updated.id, m1.id);
        assert!(m1_updated.pinned);
        assert_eq!(m1_updated.created_at, m1.created_at);

        // Keyword search matches title or content
        let search_res = svc.list(Some("压测")).unwrap();
        assert_eq!(search_res.len(), 1);
        assert_eq!(search_res[0].id, m1.id);

        let search_title = svc.list(Some("显示器")).unwrap();
        assert_eq!(search_title.len(), 1);
        assert_eq!(search_title[0].id, m2.id);

        // Delete
        svc.delete(&m1.id).unwrap();
        assert_eq!(svc.list(None).unwrap().len(), 1);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
