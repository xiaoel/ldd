use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine};
use uuid::Uuid;
use zip::write::SimpleFileOptions;
use zip::CompressionMethod;

use crate::core::storage::Storage;
use crate::models::{now_millis, ShelfItem, ShelfItemKind};

const MAX_INLINE_THUMB_BYTES: u64 = 512 * 1024;
const MAX_ZIP_ARCHIVE_BYTES: u64 = 500 * 1024 * 1024;
const MAX_GENERATED_ARTIFACT_BYTES: usize = 8 * 1024 * 1024;
const MAX_ARTIFACT_NAME_CHARS: usize = 60;
const ARTIFACT_PREVIEW_CHARS: usize = 160;
const MAX_SCREENSHOT_THUMB_BYTES: usize = 1024 * 1024;

#[derive(Clone)]
pub struct ShelfService {
    storage: Storage,
}

impl ShelfService {
    pub fn new(storage: Storage) -> Self {
        Self { storage }
    }

    pub fn list(&self) -> Result<Vec<ShelfItem>, String> {
        self.storage.list_shelf_items()
    }

    pub fn add_items(
        &self,
        paths: Option<Vec<String>>,
        text: Option<String>,
    ) -> Result<Vec<ShelfItem>, String> {
        let mut added = Vec::new();

        if let Some(path_list) = paths {
            for raw_path in path_list {
                let trimmed = raw_path.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let item = self.build_file_item(Path::new(trimmed))?;
                self.storage.insert_shelf_item(&item)?;
                added.push(item);
            }
        }

        if let Some(raw_text) = text {
            let trimmed = raw_text.trim();
            if !trimmed.is_empty() {
                let item = self.build_text_or_url_item(trimmed)?;
                self.storage.insert_shelf_item(&item)?;
                added.push(item);
            }
        }

        Ok(added)
    }

    pub fn remove_item(&self, id: &str) -> Result<(), String> {
        if let Some(path) = self.storage.remove_shelf_item(id)? {
            self.cleanup_managed_cache_file(&path);
        }
        Ok(())
    }

    pub fn clear(&self) -> Result<(), String> {
        let paths = self.storage.clear_shelf_items()?;
        for path in paths {
            self.cleanup_managed_cache_file(&path);
        }
        Ok(())
    }

    pub fn pack_zip(&self, ids: &[String]) -> Result<ShelfItem, String> {
        if ids.is_empty() {
            return Err("No shelf items selected for ZIP archive".to_string());
        }

        let items = self.storage.get_shelf_items_by_ids(ids)?;
        if items.is_empty() {
            return Err("Selected shelf items were not found".to_string());
        }

        let cache_dir = self.storage.shelf_cache_dir();
        let timestamp = chrono::Local::now().format("%Y%m%d_%H%M%S");
        let short_id = &Uuid::new_v4().to_string()[..8];
        let zip_name = format!("IslandAI_Pack_{timestamp}_{short_id}.zip");
        let zip_path = cache_dir.join(&zip_name);

        let file = File::create(&zip_path)
            .map_err(|e| format!("Failed to create ZIP archive {}: {e}", zip_path.display()))?;
        let mut zip = zip::ZipWriter::new(file);
        let options = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Deflated)
            .unix_permissions(0o644);

        let mut used_names: HashSet<String> = HashSet::new();
        let mut packed_count = 0usize;
        let mut total_bytes_written: u64 = 0;

        let cleanup_partial = |zip_writer: zip::ZipWriter<File>, path: &Path| {
            drop(zip_writer);
            let _ = std::fs::remove_file(path);
        };

        for item in &items {
            if let Some(path_str) = &item.path {
                let src_path = Path::new(path_str);
                if src_path.is_file() {
                    let file_len = std::fs::metadata(src_path).map(|m| m.len()).unwrap_or(0);
                    if total_bytes_written.saturating_add(file_len) > MAX_ZIP_ARCHIVE_BYTES {
                        cleanup_partial(zip, &zip_path);
                        return Err(format!(
                            "Selected items exceed the {} MB archive limit",
                            MAX_ZIP_ARCHIVE_BYTES / (1024 * 1024)
                        ));
                    }

                    let entry_name = dedupe_entry_name(&item.name, &mut used_names);
                    if let Err(e) = zip.start_file(&entry_name, options) {
                        cleanup_partial(zip, &zip_path);
                        return Err(format!("Failed to add ZIP entry {entry_name}: {e}"));
                    }
                    let mut src = match File::open(src_path) {
                        Ok(f) => f,
                        Err(e) => {
                            cleanup_partial(zip, &zip_path);
                            return Err(format!("Failed to open {}: {e}", src_path.display()));
                        }
                    };
                    let copied = match std::io::copy(&mut src, &mut zip) {
                        Ok(n) => n,
                        Err(e) => {
                            cleanup_partial(zip, &zip_path);
                            return Err(format!("Failed to stream ZIP entry {entry_name}: {e}"));
                        }
                    };
                    total_bytes_written = total_bytes_written.saturating_add(copied);
                    if total_bytes_written > MAX_ZIP_ARCHIVE_BYTES {
                        cleanup_partial(zip, &zip_path);
                        return Err(format!(
                            "Archive exceeded the {} MB size limit",
                            MAX_ZIP_ARCHIVE_BYTES / (1024 * 1024)
                        ));
                    }
                    packed_count += 1;
                    continue;
                }
            }

            if let Some(preview) = &item.preview_text {
                let bytes = preview.as_bytes();
                if total_bytes_written.saturating_add(bytes.len() as u64) > MAX_ZIP_ARCHIVE_BYTES {
                    cleanup_partial(zip, &zip_path);
                    return Err(format!(
                        "Selected items exceed the {} MB archive limit",
                        MAX_ZIP_ARCHIVE_BYTES / (1024 * 1024)
                    ));
                }
                let entry_name = dedupe_entry_name(&format!("{}.txt", item.name), &mut used_names);
                if let Err(e) = zip.start_file(&entry_name, options) {
                    cleanup_partial(zip, &zip_path);
                    return Err(format!("Failed to add text ZIP entry: {e}"));
                }
                if let Err(e) = zip.write_all(bytes) {
                    cleanup_partial(zip, &zip_path);
                    return Err(format!("Failed to write text ZIP entry: {e}"));
                }
                total_bytes_written = total_bytes_written.saturating_add(bytes.len() as u64);
                packed_count += 1;
            }
        }

        if packed_count == 0 {
            cleanup_partial(zip, &zip_path);
            return Err("No valid files or text snippets available to archive".to_string());
        }

        zip.finish()
            .map_err(|e| format!("Failed to finalize ZIP archive: {e}"))?;

        let size_bytes = std::fs::metadata(&zip_path).map(|m| m.len()).unwrap_or(0);
        let zip_item = ShelfItem {
            id: Uuid::new_v4().to_string(),
            kind: ShelfItemKind::File,
            name: zip_name,
            path: Some(zip_path.to_string_lossy().to_string()),
            preview_text: Some(format!("{packed_count} items archived")),
            thumb_base64: None,
            mime_type: "application/zip".to_string(),
            size_bytes,
            created_at: now_millis(),
            missing: None,
        };

        self.storage.insert_shelf_item(&zip_item)?;
        Ok(zip_item)
    }

    /// Writes a Skill-generated markdown artifact into the managed shelf cache directory and
    /// records it as a `ShelfItem`, so `file_shelf` output modes become real files on disk.
    pub fn create_generated_text_artifact(
        &self,
        display_name: &str,
        content: &str,
    ) -> Result<ShelfItem, String> {
        if content.len() > MAX_GENERATED_ARTIFACT_BYTES {
            return Err(format!(
                "Skill 输出内容超过 {} MB 上限，已拒绝写入 AirShelf",
                MAX_GENERATED_ARTIFACT_BYTES / (1024 * 1024)
            ));
        }

        let stem = sanitize_artifact_display_name(display_name);
        let timestamp = chrono::Local::now().format("%Y%m%d_%H%M%S");
        let short_id = &Uuid::new_v4().simple().to_string()[..6];
        let file_name = format!("{stem}_{timestamp}_{short_id}.md");

        let cache_dir = self.storage.shelf_cache_dir();
        let path = cache_dir.join(&file_name);
        std::fs::write(&path, content.as_bytes())
            .map_err(|e| format!("Failed to write generated artifact {}: {e}", path.display()))?;

        let item = ShelfItem {
            id: Uuid::new_v4().to_string(),
            kind: ShelfItemKind::File,
            name: file_name,
            path: Some(path.to_string_lossy().to_string()),
            preview_text: Some(take_chars(content, ARTIFACT_PREVIEW_CHARS)),
            thumb_base64: None,
            mime_type: "text/markdown".to_string(),
            size_bytes: content.len() as u64,
            created_at: now_millis(),
            missing: None,
        };

        if let Err(err) = self.storage.insert_shelf_item(&item) {
            // Keep disk and database consistent: never leave an orphan artifact behind when
            // the shelf record could not be persisted.
            let _ = std::fs::remove_file(&path);
            return Err(err);
        }
        Ok(item)
    }

    /// Persists a region-screenshot PNG into the managed shelf cache as an `Image` item.
    pub fn add_png_screenshot(
        &self,
        display_name: Option<&str>,
        png: Vec<u8>,
        thumb: Option<String>,
    ) -> Result<ShelfItem, String> {
        let stem = match display_name.map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw) => {
                let cleaned = sanitize_artifact_display_name(raw);
                if cleaned == "skill_output" {
                    "Screenshot".to_string()
                } else {
                    cleaned
                }
            }
            None => "Screenshot".to_string(),
        };

        let timestamp = chrono::Local::now().format("%Y%m%d_%H%M%S");
        let short_id = &Uuid::new_v4().simple().to_string()[..6];
        let file_name = format!("{stem}_{timestamp}_{short_id}.png");

        let cache_dir = self.storage.shelf_cache_dir();
        let path = cache_dir.join(&file_name);
        std::fs::write(&path, &png)
            .map_err(|e| format!("Failed to write screenshot {}: {e}", path.display()))?;

        let thumb_base64 = thumb.filter(|data_url| {
            data_url.starts_with("data:image/") && data_url.len() <= MAX_SCREENSHOT_THUMB_BYTES
        });

        let item = ShelfItem {
            id: Uuid::new_v4().to_string(),
            kind: ShelfItemKind::Image,
            name: file_name,
            path: Some(path.to_string_lossy().to_string()),
            preview_text: Some("区域截图".to_string()),
            thumb_base64,
            mime_type: "image/png".to_string(),
            size_bytes: png.len() as u64,
            created_at: now_millis(),
            missing: None,
        };

        if let Err(err) = self.storage.insert_shelf_item(&item) {
            let _ = std::fs::remove_file(&path);
            return Err(err);
        }
        Ok(item)
    }

    pub fn resolve_existing_paths(&self, ids: &[String]) -> Result<Vec<String>, String> {
        let fetched = self.storage.get_shelf_items_by_ids(ids)?;
        let mut by_id: HashMap<String, ShelfItem> = fetched
            .into_iter()
            .map(|item| (item.id.clone(), item))
            .collect();
        let mut ordered_items = Vec::with_capacity(by_id.len());
        for id in ids {
            if let Some(item) = by_id.remove(id) {
                ordered_items.push(item);
            }
        }

        let mut paths = Vec::with_capacity(ordered_items.len());

        for mut item in ordered_items {
            if let Some(p) = item.path.as_ref().filter(|p| Path::new(p).exists()) {
                paths.push(p.clone());
                continue;
            }

            let is_text_like = item.path.is_none()
                || matches!(item.kind, ShelfItemKind::Text | ShelfItemKind::Url);
            if !is_text_like {
                continue;
            }

            let Some(content) = item
                .preview_text
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
            else {
                continue;
            };

            let raw_stem = sanitize_artifact_display_name(&item.name);
            let stem = if raw_stem == "skill_output" {
                "snippet"
            } else {
                raw_stem.as_str()
            };
            let short_id: String = item
                .id
                .chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .take(8)
                .collect();
            let suffix = if short_id.is_empty() {
                Uuid::new_v4().simple().to_string()[..8].to_string()
            } else {
                short_id
            };
            let file_name = format!("{stem}_{suffix}.txt");
            let file_path = self.storage.shelf_cache_dir().join(&file_name);

            std::fs::write(&file_path, content.as_bytes()).map_err(|e| {
                format!(
                    "Failed to materialize shelf text item {}: {e}",
                    file_path.display()
                )
            })?;

            let path_str = file_path.to_string_lossy().to_string();
            item.path = Some(path_str.clone());
            item.size_bytes = content.len() as u64;
            item.missing = None;
            let _ = self.storage.insert_shelf_item(&item);
            paths.push(path_str);
        }

        if paths.is_empty() {
            return Err("No existing files found on disk for the selected shelf items".to_string());
        }
        Ok(paths)
    }

    fn build_file_item(&self, path: &Path) -> Result<ShelfItem, String> {
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| path.to_string_lossy().to_string());

        let exists = path.exists();
        let size_bytes = if exists {
            std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)
        } else {
            0
        };

        let mime_type = detect_mime_from_path(path);
        let kind = if mime_type.starts_with("image/") {
            ShelfItemKind::Image
        } else {
            ShelfItemKind::File
        };

        let thumb_base64 =
            if kind == ShelfItemKind::Image && exists && size_bytes <= MAX_INLINE_THUMB_BYTES {
                std::fs::read(path)
                    .ok()
                    .map(|bytes| format!("data:{mime_type};base64,{}", BASE64_STANDARD.encode(&bytes)))
            } else {
                None
            };

        let preview_text = if mime_type.starts_with("text/") && exists && size_bytes <= 128 * 1024 {
            std::fs::read_to_string(path)
                .ok()
                .map(|s| truncate_chars(&s, 200))
        } else {
            None
        };

        Ok(ShelfItem {
            id: Uuid::new_v4().to_string(),
            kind,
            name,
            path: Some(path.to_string_lossy().to_string()),
            preview_text,
            thumb_base64,
            mime_type,
            size_bytes,
            created_at: now_millis(),
            missing: if exists { None } else { Some(true) },
        })
    }

    fn build_text_or_url_item(&self, content: &str) -> Result<ShelfItem, String> {
        let is_url = content.starts_with("http://") || content.starts_with("https://");
        let id = Uuid::new_v4().to_string();
        let cache_file: PathBuf = self
            .storage
            .shelf_cache_dir()
            .join(format!("snippet_{}.txt", &id[..8]));

        std::fs::write(&cache_file, content.as_bytes())
            .map_err(|e| format!("Failed to cache text snippet: {e}"))?;

        let (kind, mime_type, name) = if is_url {
            let short = truncate_chars(
                content
                    .trim_start_matches("https://")
                    .trim_start_matches("http://"),
                36,
            );
            (
                ShelfItemKind::Url,
                "text/uri-list".to_string(),
                format!("Link: {short}"),
            )
        } else {
            let first_line = content.lines().next().unwrap_or("Snippet").trim();
            let short = truncate_chars(
                if first_line.is_empty() {
                    "Text Snippet"
                } else {
                    first_line
                },
                32,
            );
            (ShelfItemKind::Text, "text/plain".to_string(), short)
        };

        Ok(ShelfItem {
            id,
            kind,
            name,
            path: Some(cache_file.to_string_lossy().to_string()),
            preview_text: Some(truncate_chars(content, 240)),
            thumb_base64: None,
            mime_type,
            size_bytes: content.len() as u64,
            created_at: now_millis(),
            missing: None,
        })
    }

    /// Safely deletes a managed cache file only if it is a regular non-symlink file
    /// whose canonical path strictly resides inside `shelf_cache_dir()`.
    pub(crate) fn cleanup_managed_cache_file(&self, raw_path: &str) -> bool {
        let target = Path::new(raw_path);
        let Ok(sym_meta) = std::fs::symlink_metadata(target) else {
            return false;
        };
        if sym_meta.file_type().is_symlink() || !sym_meta.file_type().is_file() {
            return false;
        }

        let cache_dir = self.storage.shelf_cache_dir();
        let (Ok(canon_cache), Ok(canon_target)) =
            (std::fs::canonicalize(&cache_dir), std::fs::canonicalize(target))
        else {
            return false;
        };

        if !canon_target.starts_with(&canon_cache) || canon_target == canon_cache {
            return false;
        }

        std::fs::remove_file(&canon_target).is_ok()
    }
}

pub fn detect_mime_from_path(path: &Path) -> String {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "pdf" => "application/pdf",
        "csv" => "text/csv",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "xls" => "application/vnd.ms-excel",
        "md" | "markdown" => "text/markdown",
        "txt" | "log" => "text/plain",
        "json" => "application/json",
        "zip" => "application/zip",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "mp4" => "video/mp4",
        _ => "application/octet-stream",
    }
    .to_string()
}

fn sanitize_zip_entry_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            other => other,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        "item".to_string()
    } else {
        trimmed.to_string()
    }
}

fn dedupe_entry_name(name: &str, used: &mut HashSet<String>) -> String {
    let safe = sanitize_zip_entry_name(name);
    if used.insert(safe.clone()) {
        return safe;
    }
    let path = Path::new(&safe);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("file");
    let ext = path.extension().and_then(|s| s.to_str());

    for idx in 1..10_000 {
        let candidate = match ext {
            Some(e) => format!("{stem}_{idx}.{e}"),
            None => format!("{stem}_{idx}"),
        };
        if used.insert(candidate.clone()) {
            return candidate;
        }
    }
    format!("{safe}_{}", Uuid::new_v4())
}

fn truncate_chars(input: &str, max_chars: usize) -> String {
    let mut out = String::new();
    for (idx, ch) in input.chars().enumerate() {
        if idx >= max_chars {
            out.push('…');
            break;
        }
        out.push(ch);
    }
    out
}

/// Sanitizes a user/skill supplied display name into a safe filename stem.
/// Keeps CJK / alphanumeric characters plus `-` and `_`, turns whitespace into `_`,
/// drops path separators, Windows-reserved characters and control characters, and
/// caps the result at 60 characters.
pub(crate) fn sanitize_artifact_display_name(raw: &str) -> String {
    let mut cleaned = String::new();
    for ch in raw.chars() {
        if ch.is_whitespace() {
            cleaned.push('_');
        } else if ch.is_control()
            || matches!(
                ch,
                '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'
            )
        {
            // Drop forbidden filename characters entirely.
        } else if ch.is_alphanumeric() || ch == '-' || ch == '_' {
            cleaned.push(ch);
        }
        // Any other punctuation / symbols are dropped to keep names portable.
    }

    let trimmed = cleaned.trim_matches('_');
    let truncated: String = trimmed.chars().take(MAX_ARTIFACT_NAME_CHARS).collect();
    let final_name = truncated.trim_matches('_');
    if final_name.is_empty() {
        "skill_output".to_string()
    } else {
        final_name.to_string()
    }
}

fn take_chars(input: &str, max_chars: usize) -> String {
    input.chars().take(max_chars).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("island_ai_test_{label}_{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn shelf_add_remove_and_pack_zip_roundtrip() {
        let dir = make_temp_dir("shelf");
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let shelf = ShelfService::new(storage);

        let sample_file = dir.join("notes.md");
        std::fs::write(&sample_file, "# IslandAI\nHello shelf").unwrap();

        let added = shelf
            .add_items(
                Some(vec![sample_file.to_string_lossy().to_string()]),
                Some("https://island.ai/docs".to_string()),
            )
            .unwrap();
        assert_eq!(added.len(), 2);
        assert_eq!(added[0].kind, ShelfItemKind::File);
        assert_eq!(added[0].mime_type, "text/markdown");
        assert_eq!(added[1].kind, ShelfItemKind::Url);

        let listed = shelf.list().unwrap();
        assert_eq!(listed.len(), 2);

        let ids: Vec<String> = added.iter().map(|i| i.id.clone()).collect();
        let zip_item = shelf.pack_zip(&ids).unwrap();
        assert_eq!(zip_item.mime_type, "application/zip");
        let zip_path = PathBuf::from(zip_item.path.clone().unwrap());
        assert!(zip_path.exists());

        // Second archive within same second should produce a unique filename
        let zip_item_2 = shelf.pack_zip(&ids).unwrap();
        assert_ne!(zip_item.name, zip_item_2.name);

        let archive_file = File::open(&zip_path).unwrap();
        let archive = zip::ZipArchive::new(archive_file).unwrap();
        assert_eq!(archive.len(), 2);

        // Remove single item and verify count drops
        shelf.remove_item(&added[0].id).unwrap();
        assert_eq!(shelf.list().unwrap().len(), 3); // url + 2 zips remain
        // Original user file must never be deleted
        assert!(sample_file.exists());

        shelf.clear().unwrap();
        assert!(shelf.list().unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cleanup_blocks_path_traversal_outside_cache_dir() {
        let dir = make_temp_dir("traversal");
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let shelf = ShelfService::new(storage.clone());

        let outside_file = dir.join("sensitive.txt");
        std::fs::write(&outside_file, "do not delete").unwrap();

        // Construct a traversal path passing lexically through shelf_cache/..
        let cache_dir = storage.shelf_cache_dir();
        let traversal_path = cache_dir.join("..").join("sensitive.txt");

        let deleted = shelf.cleanup_managed_cache_file(&traversal_path.to_string_lossy());
        assert!(!deleted);
        assert!(outside_file.exists());

        // Legitimate file strictly inside shelf_cache should still be cleaned up
        let inside_file = cache_dir.join("temp.txt");
        std::fs::write(&inside_file, "safe to delete").unwrap();
        assert!(shelf.cleanup_managed_cache_file(&inside_file.to_string_lossy()));
        assert!(!inside_file.exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sanitize_zip_entry_rejects_dot_segments_and_control_chars() {
        let mut used = HashSet::new();
        assert_eq!(dedupe_entry_name("..", &mut used), "item");
        assert_eq!(dedupe_entry_name(".", &mut used), "item_1");
        assert_eq!(dedupe_entry_name("../evil\x00.txt", &mut used), "_evil.txt");
    }

    #[test]
    fn generated_text_artifact_is_written_and_indexed() {
        let dir = make_temp_dir("artifact");
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let shelf = ShelfService::new(storage.clone());

        let content = "# 会议纪要\n\n- 确认 P0 故障复盘\n- 下周同步";
        let item = shelf
            .create_generated_text_artifact("会议 纪要/2026:Q1?", content)
            .expect("artifact should be created");

        assert_eq!(item.kind, ShelfItemKind::File);
        assert_eq!(item.mime_type, "text/markdown");
        assert!(item.name.ends_with(".md"));
        assert!(item.name.starts_with("会议_纪要2026Q1_"));
        assert!(!item
            .name
            .chars()
            .any(|c| matches!(c, '/' | ':' | '?' | '\\' | '*' | '"' | '<' | '>' | '|')));
        assert_eq!(item.size_bytes, content.len() as u64);

        let path = PathBuf::from(item.path.clone().expect("artifact path must exist"));
        assert!(path.exists());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), content);

        let stored = storage
            .get_shelf_item_by_id(&item.id)
            .unwrap()
            .expect("artifact must be persisted in SQLite");
        assert_eq!(stored.name, item.name);
        assert_eq!(stored.mime_type, "text/markdown");
        assert_eq!(stored.preview_text, Some(content.to_string()));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn generated_artifact_sanitizes_illegal_chars_and_previews_by_chars() {
        assert_eq!(
            sanitize_artifact_display_name("a/b\\c:d*e?f\"g<h>i|j\x01 中文"),
            "abcdefghij_中文"
        );
        assert_eq!(sanitize_artifact_display_name("!!!"), "skill_output");
        assert_eq!(sanitize_artifact_display_name("   "), "skill_output");

        let long_name = "很".repeat(80);
        assert_eq!(
            sanitize_artifact_display_name(&long_name).chars().count(),
            60
        );

        let dir = make_temp_dir("artifact_preview");
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let shelf = ShelfService::new(storage);
        let content = "汉".repeat(400);
        let item = shelf
            .create_generated_text_artifact("预览", &content)
            .unwrap();
        assert_eq!(
            item.preview_text.as_deref().unwrap().chars().count(),
            ARTIFACT_PREVIEW_CHARS
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn generated_artifact_rejects_oversized_content() {
        let dir = make_temp_dir("artifact_big");
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let shelf = ShelfService::new(storage);

        let oversized = "x".repeat(MAX_GENERATED_ARTIFACT_BYTES + 1);
        assert!(shelf
            .create_generated_text_artifact("big", &oversized)
            .is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn png_screenshot_is_written_indexed_and_sanitized() {
        let dir = make_temp_dir("screenshot");
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let shelf = ShelfService::new(storage.clone());

        let png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        let item = shelf
            .add_png_screenshot(
                Some("我的 截图/区域"),
                png.clone(),
                Some("data:image/png;base64,AAAA".to_string()),
            )
            .expect("screenshot should be saved");

        assert_eq!(item.kind, ShelfItemKind::Image);
        assert_eq!(item.mime_type, "image/png");
        assert_eq!(item.preview_text.as_deref(), Some("区域截图"));
        assert_eq!(item.size_bytes, png.len() as u64);
        assert!(item.name.starts_with("我的_截图区域_"));
        assert!(item.name.ends_with(".png"));
        assert_eq!(
            item.thumb_base64.as_deref(),
            Some("data:image/png;base64,AAAA")
        );

        let path = PathBuf::from(item.path.clone().unwrap());
        assert!(path.exists());
        assert_eq!(std::fs::read(&path).unwrap(), png);
        assert!(storage
            .get_shelf_item_by_id(&item.id)
            .unwrap()
            .is_some());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn png_screenshot_defaults_name_and_drops_oversized_thumb() {
        let dir = make_temp_dir("screenshot_thumb");
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let shelf = ShelfService::new(storage);

        let png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        let oversized_thumb = format!(
            "data:image/png;base64,{}",
            "A".repeat(MAX_SCREENSHOT_THUMB_BYTES + 1)
        );
        let item = shelf
            .add_png_screenshot(Some("   "), png, Some(oversized_thumb))
            .unwrap();

        assert!(item.name.starts_with("Screenshot_"));
        assert!(item.thumb_base64.is_none());

        let item2 = shelf
            .add_png_screenshot(
                None,
                vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A],
                Some("not-a-data-url".to_string()),
            )
            .unwrap();
        assert!(item2.name.starts_with("Screenshot_"));
        assert!(item2.thumb_base64.is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolve_existing_paths_materializes_text_and_url_items_without_disk_path() {
        let dir = make_temp_dir("resolve_text");
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let shelf = ShelfService::new(storage.clone());

        let base_ts = now_millis();
        let text_item = ShelfItem {
            id: "text-item-12345678".to_string(),
            kind: ShelfItemKind::Text,
            name: "会议备忘: Q2/规划?".to_string(),
            path: None,
            preview_text: Some("第一行：确认发布时间\n第二行：回归测试".to_string()),
            thumb_base64: None,
            mime_type: "text/plain".to_string(),
            size_bytes: 0,
            created_at: base_ts,
            missing: None,
        };
        let url_item = ShelfItem {
            id: "url-item-abcdef12".to_string(),
            kind: ShelfItemKind::Url,
            name: "https://island.ai/docs".to_string(),
            path: None,
            preview_text: Some("https://island.ai/docs".to_string()),
            thumb_base64: None,
            mime_type: "text/uri-list".to_string(),
            size_bytes: 0,
            // Explicitly newer than text_item to verify caller ID order wins over created_at DESC.
            created_at: base_ts + 1,
            missing: None,
        };
        storage.insert_shelf_item(&text_item).unwrap();
        storage.insert_shelf_item(&url_item).unwrap();

        let resolved = shelf
            .resolve_existing_paths(&[text_item.id.clone(), url_item.id.clone()])
            .expect("text and url items should materialize to txt files");
        assert_eq!(resolved.len(), 2);
        for p in &resolved {
            let path = Path::new(p);
            assert!(path.exists());
            assert_eq!(path.extension().and_then(|e| e.to_str()), Some("txt"));
            assert!(path.starts_with(storage.shelf_cache_dir()));
        }
        assert_eq!(
            std::fs::read_to_string(&resolved[0]).unwrap(),
            "第一行：确认发布时间\n第二行：回归测试"
        );
        assert_eq!(
            std::fs::read_to_string(&resolved[1]).unwrap(),
            "https://island.ai/docs"
        );

        let updated_text = storage.get_shelf_item_by_id(&text_item.id).unwrap().unwrap();
        assert_eq!(updated_text.path.as_deref(), Some(resolved[0].as_str()));

        // Resolving again should reuse the persisted file path
        let resolved_again = shelf
            .resolve_existing_paths(std::slice::from_ref(&text_item.id))
            .unwrap();
        assert_eq!(resolved_again, vec![resolved[0].clone()]);

        // Caller order, deduplication, and ignoring missing IDs must remain deterministic
        let resolved_dedup = shelf
            .resolve_existing_paths(&[
                url_item.id.clone(),
                "missing-id".to_string(),
                text_item.id.clone(),
                url_item.id.clone(),
            ])
            .unwrap();
        assert_eq!(resolved_dedup, vec![resolved[1].clone(), resolved[0].clone()]);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn shelf_queries_order_deterministically_within_same_millisecond() {
        let dir = make_temp_dir("same_ms_order");
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let same_ts = 1_700_000_000_000;

        let first = ShelfItem {
            id: "item-first".to_string(),
            kind: ShelfItemKind::Text,
            name: "first".to_string(),
            path: None,
            preview_text: Some("first".to_string()),
            thumb_base64: None,
            mime_type: "text/plain".to_string(),
            size_bytes: 5,
            created_at: same_ts,
            missing: None,
        };
        let second = ShelfItem {
            id: "item-second".to_string(),
            kind: ShelfItemKind::Text,
            name: "second".to_string(),
            path: None,
            preview_text: Some("second".to_string()),
            thumb_base64: None,
            mime_type: "text/plain".to_string(),
            size_bytes: 6,
            created_at: same_ts,
            missing: None,
        };
        storage.insert_shelf_item(&first).unwrap();
        storage.insert_shelf_item(&second).unwrap();

        let listed_ids: Vec<String> = storage
            .list_shelf_items()
            .unwrap()
            .into_iter()
            .map(|item| item.id)
            .collect();
        assert_eq!(listed_ids, vec!["item-second", "item-first"]);

        let queried_ids: Vec<String> = storage
            .get_shelf_items_by_ids(&[first.id.clone(), second.id.clone()])
            .unwrap()
            .into_iter()
            .map(|item| item.id)
            .collect();
        assert_eq!(queried_ids, vec!["item-second", "item-first"]);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
