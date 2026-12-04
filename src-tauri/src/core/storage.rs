use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine};
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use tracing::warn;

use crate::models::{
    AppSettings, ClipboardItem, ClipboardItemKind, CustomCompanionItem, DailyStatsSummary,
    GuardMessage, GuardMessagePriority, MeetingAudioSource, MeetingNote, MeetingNoteStatus,
    MemoItem, SaveCustomCompanionPayload, ShelfItem, ShelfItemKind, SkillManifest, SttMode,
    TeleprompterScriptPayload,
};

const MAX_CUSTOM_COMPANIONS: usize = 20;
const MAX_CUSTOM_COMPANION_NAME_CHARS: usize = 32;
const MAX_CUSTOM_COMPANION_IMAGE_DATA_URL_BYTES: usize = 2_200_000;

pub const KEYRING_SERVICE: &str = "ai.island.desktop";
pub const KEYRING_LLM_API_KEY_ACCOUNT: &str = "llm_api_key";
pub const KEYRING_STT_API_KEY_ACCOUNT: &str = "stt_api_key";

const DEFAULT_TELEPROMPTER_SCRIPT: &str = "\
大家好，今天我来用 2 分钟向大家演示一下我们的核心进展。

第一点，我们把最常用的跨软件流转和 AI 能力收拢到了屏幕顶部的悬浮胶囊中，全程不打断当前工作流。

第二点，当后台 Agent 执行关键任务或请求高危权限时，灵动岛会第一时间弹出安全审批闸门，让 AI 始终在可控范围内运行。

第三点，我现在看到的这份提词稿启用了系统级防录屏隐身保护，大家在共享屏幕里完全看不到它，而我可以始终自然地看着摄像头和大家交流。

如果大家对某个细节感兴趣，欢迎随时提问，我们可以直接现场演示。";

const DEFAULT_TELEPROMPTER_CONTEXT_NOTES: &str =
    "场景：产品演示 / 线上汇报\n关键词：零打断交互、MCP 安全审批、防录屏隐形提词器\n目标：语速自然稳定，多与镜头保持眼神交流";

#[derive(Debug, Clone)]
pub struct ApprovalLogEntry {
    pub request_id: String,
    pub task_id: String,
    pub source: String,
    pub risk: String,
    pub action_title: String,
    pub payload_preview: String,
    pub decision: String,
    pub note: Option<String>,
    pub created_at: i64,
    pub decided_at: i64,
}

#[derive(Clone)]
pub struct Storage {
    conn: Arc<Mutex<Connection>>,
    data_dir: PathBuf,
    has_api_key_cache: Arc<AtomicBool>,
    has_stt_api_key_cache: Arc<AtomicBool>,
}

impl Storage {
    pub fn open(data_dir: PathBuf) -> Result<Self, String> {
        std::fs::create_dir_all(&data_dir)
            .map_err(|e| format!("Failed to create app data directory: {e}"))?;
        let db_path = data_dir.join("island.db");
        let conn = Connection::open(&db_path)
            .map_err(|e| format!("Failed to open SQLite database at {}: {e}", db_path.display()))?;
        let storage = Self {
            conn: Arc::new(Mutex::new(conn)),
            data_dir,
            has_api_key_cache: Arc::new(AtomicBool::new(false)),
            has_stt_api_key_cache: Arc::new(AtomicBool::new(false)),
        };
        storage.init_schema()?;
        let initial_has_key = matches!(storage.get_llm_api_key(), Ok(Some(_)));
        storage
            .has_api_key_cache
            .store(initial_has_key, Ordering::Relaxed);
        let initial_has_stt_key = matches!(storage.get_stt_api_key(), Ok(Some(_)));
        storage
            .has_stt_api_key_cache
            .store(initial_has_stt_key, Ordering::Relaxed);
        Ok(storage)
    }

    #[cfg(test)]
    pub fn open_in_memory(data_dir: PathBuf) -> Result<Self, String> {
        std::fs::create_dir_all(&data_dir)
            .map_err(|e| format!("Failed to create test data dir: {e}"))?;
        let conn =
            Connection::open_in_memory().map_err(|e| format!("Failed to open in-memory db: {e}"))?;
        let storage = Self {
            conn: Arc::new(Mutex::new(conn)),
            data_dir,
            has_api_key_cache: Arc::new(AtomicBool::new(false)),
            has_stt_api_key_cache: Arc::new(AtomicBool::new(false)),
        };
        storage.init_schema()?;
        Ok(storage)
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn shelf_cache_dir(&self) -> PathBuf {
        let dir = self.data_dir.join("shelf_cache");
        let _ = std::fs::create_dir_all(&dir);
        dir
    }

    pub fn models_dir(&self) -> PathBuf {
        let dir = self.data_dir.join("models");
        let _ = std::fs::create_dir_all(&dir);
        dir
    }

    fn init_schema(&self) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;

            CREATE TABLE IF NOT EXISTS shelf_items (
                id TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                name TEXT NOT NULL,
                path TEXT,
                preview_text TEXT,
                thumb_base64 TEXT,
                mime_type TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS skills (
                id TEXT PRIMARY KEY,
                manifest_json TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS approval_logs (
                request_id TEXT PRIMARY KEY,
                task_id TEXT NOT NULL,
                source TEXT NOT NULL,
                risk TEXT NOT NULL,
                action_title TEXT NOT NULL,
                payload_preview TEXT NOT NULL,
                decision TEXT NOT NULL,
                note TEXT,
                created_at INTEGER NOT NULL,
                decided_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS teleprompter_data (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                script TEXT NOT NULL,
                context_notes TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS clipboard_history (
                id TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                preview TEXT NOT NULL,
                full_text TEXT NOT NULL,
                thumb_base64 TEXT,
                pinned INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_clipboard_created_at
                ON clipboard_history (pinned DESC, created_at DESC);

            CREATE TABLE IF NOT EXISTS guard_messages (
                id TEXT PRIMARY KEY,
                source TEXT NOT NULL,
                sender TEXT,
                title TEXT NOT NULL,
                body TEXT NOT NULL,
                priority TEXT NOT NULL,
                matched_keyword TEXT,
                read INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_guard_created_at
                ON guard_messages (created_at DESC);

            CREATE TABLE IF NOT EXISTS skill_run_logs (
                id TEXT PRIMARY KEY,
                skill_id TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_skill_run_created_at
                ON skill_run_logs (created_at DESC);

            CREATE TABLE IF NOT EXISTS lyrics_cache (
                track_key TEXT PRIMARY KEY,
                lrc_text TEXT NOT NULL,
                source TEXT NOT NULL,
                fetched_at INTEGER NOT NULL,
                duration_sec REAL NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS memos (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                content TEXT NOT NULL,
                pinned INTEGER NOT NULL DEFAULT 0,
                completed INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_memos_sort
                ON memos (pinned DESC, updated_at DESC);

            CREATE TABLE IF NOT EXISTS meeting_notes (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                audio_source TEXT NOT NULL,
                stt_mode TEXT NOT NULL,
                duration_sec INTEGER NOT NULL DEFAULT 0,
                transcript TEXT NOT NULL DEFAULT '',
                summary_markdown TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL,
                error TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_meeting_notes_created_at
                ON meeting_notes (created_at DESC);

            CREATE TABLE IF NOT EXISTS custom_companions (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                idle_image_data_url TEXT NOT NULL,
                sing_open_image_data_url TEXT,
                created_at INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_custom_companions_created_at
                ON custom_companions (created_at DESC);
            ",
        )
        .map_err(|e| format!("Failed to initialize SQLite schema: {e}"))?;

        Self::ensure_lyrics_cache_duration_column(&conn)?;
        Ok(())
    }

    fn ensure_lyrics_cache_duration_column(conn: &Connection) -> Result<(), String> {
        let mut stmt = conn
            .prepare("PRAGMA table_info(lyrics_cache)")
            .map_err(|e| format!("Failed to inspect lyrics_cache columns: {e}"))?;
        let col_names = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|e| format!("Failed to read lyrics_cache columns: {e}"))?;

        let mut has_duration = false;
        for name in col_names {
            if name
                .map_err(|e| format!("Failed to decode lyrics_cache column name: {e}"))?
                .eq_ignore_ascii_case("duration_sec")
            {
                has_duration = true;
                break;
            }
        }

        if !has_duration {
            conn.execute(
                "ALTER TABLE lyrics_cache ADD COLUMN duration_sec REAL NOT NULL DEFAULT 0",
                [],
            )
            .map_err(|e| format!("Failed to migrate lyrics_cache duration_sec: {e}"))?;
        }
        Ok(())
    }

    // ------------------------------------------------------------------------
    // Settings persistence (strictly excludes plaintext API keys)
    // ------------------------------------------------------------------------

    pub fn load_settings(&self) -> AppSettings {
        let mut settings = self
            .load_settings_raw()
            .unwrap_or_default();
        settings.llm.has_api_key = self.has_llm_api_key();
        settings.stt.has_cloud_api_key = self.has_stt_api_key();
        settings
    }

    fn load_settings_raw_with_conn(conn: &Connection) -> Result<AppSettings, String> {
        let raw: Option<String> = conn
            .query_row(
                "SELECT value_json FROM settings WHERE key = 'app_settings'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("Failed to query settings: {e}"))?;

        if let Some(json) = raw {
            serde_json::from_str::<AppSettings>(&json)
                .map_err(|e| format!("Failed to deserialize settings: {e}"))
        } else {
            Ok(AppSettings::default())
        }
    }

    fn save_settings_with_conn(conn: &Connection, settings: &AppSettings) -> Result<(), String> {
        // Never persist runtime keyring flag or any secret into SQLite.
        let mut sanitized = settings.clone();
        sanitized.llm.has_api_key = false;
        sanitized.stt.has_cloud_api_key = false;

        let json = serde_json::to_string(&sanitized)
            .map_err(|e| format!("Failed to serialize settings: {e}"))?;
        conn.execute(
            "INSERT INTO settings (key, value_json, updated_at)
             VALUES ('app_settings', ?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
            params![json, crate::models::now_millis()],
        )
        .map_err(|e| format!("Failed to save settings: {e}"))?;
        Ok(())
    }

    fn load_settings_raw(&self) -> Result<AppSettings, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        Self::load_settings_raw_with_conn(&conn)
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        Self::save_settings_with_conn(&conn, settings)
    }

    pub fn increment_wooden_fish_count(&self) -> Result<u64, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        let mut settings = Self::load_settings_raw_with_conn(&conn).unwrap_or_default();
        settings.worklife.wooden_fish_count = settings.worklife.wooden_fish_count.saturating_add(1);
        Self::save_settings_with_conn(&conn, &settings)?;
        Ok(settings.worklife.wooden_fish_count)
    }

    // ------------------------------------------------------------------------
    // OS Keyring API Key storage (with cached presence flag & graceful fallback)
    // ------------------------------------------------------------------------

    pub fn set_llm_api_key(&self, api_key: &str) -> Result<bool, String> {
        let trimmed = api_key.trim();
        let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_LLM_API_KEY_ACCOUNT)
            .map_err(|e| format!("OS keyring unavailable: {e}"))?;

        if trimmed.is_empty() {
            match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => {
                    self.has_api_key_cache.store(false, Ordering::Relaxed);
                    Ok(false)
                }
                Err(e) => Err(format!("Failed to clear API key from OS keyring: {e}")),
            }
        } else {
            entry
                .set_password(trimmed)
                .map_err(|e| format!("Failed to store API key in OS keyring: {e}"))?;
            self.has_api_key_cache.store(true, Ordering::Relaxed);
            Ok(true)
        }
    }

    pub fn get_llm_api_key(&self) -> Result<Option<String>, String> {
        let entry = match keyring::Entry::new(KEYRING_SERVICE, KEYRING_LLM_API_KEY_ACCOUNT) {
            Ok(e) => e,
            Err(e) => {
                warn!(error = %e, "OS keyring unavailable when reading API key");
                return Err(format!("OS keyring unavailable: {e}"));
            }
        };

        match entry.get_password() {
            Ok(secret) if !secret.trim().is_empty() => Ok(Some(secret)),
            Ok(_) | Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => {
                warn!(error = %e, "Failed to read API key from OS keyring");
                Err(format!("Failed to read API key from OS keyring: {e}"))
            }
        }
    }

    pub fn has_llm_api_key(&self) -> bool {
        self.has_api_key_cache.load(Ordering::Relaxed)
    }

    pub fn set_stt_api_key(&self, api_key: &str) -> Result<bool, String> {
        let trimmed = api_key.trim();
        let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_STT_API_KEY_ACCOUNT)
            .map_err(|e| format!("OS keyring unavailable: {e}"))?;

        if trimmed.is_empty() {
            match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => {
                    self.has_stt_api_key_cache.store(false, Ordering::Relaxed);
                    Ok(false)
                }
                Err(e) => Err(format!("Failed to clear STT API key from OS keyring: {e}")),
            }
        } else {
            entry
                .set_password(trimmed)
                .map_err(|e| format!("Failed to store STT API key in OS keyring: {e}"))?;
            self.has_stt_api_key_cache.store(true, Ordering::Relaxed);
            Ok(true)
        }
    }

    pub fn get_stt_api_key(&self) -> Result<Option<String>, String> {
        let entry = match keyring::Entry::new(KEYRING_SERVICE, KEYRING_STT_API_KEY_ACCOUNT) {
            Ok(e) => e,
            Err(e) => {
                warn!(error = %e, "OS keyring unavailable when reading STT API key");
                return Err(format!("OS keyring unavailable: {e}"));
            }
        };

        match entry.get_password() {
            Ok(secret) if !secret.trim().is_empty() => Ok(Some(secret)),
            Ok(_) | Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => {
                warn!(error = %e, "Failed to read STT API key from OS keyring");
                Err(format!("Failed to read STT API key from OS keyring: {e}"))
            }
        }
    }

    pub fn has_stt_api_key(&self) -> bool {
        self.has_stt_api_key_cache.load(Ordering::Relaxed)
    }

    // ------------------------------------------------------------------------
    // Shelf items persistence
    // ------------------------------------------------------------------------

    fn map_shelf_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ShelfItem> {
        let kind_str: String = row.get(1)?;
        let path: Option<String> = row.get(3)?;
        let missing = path
            .as_ref()
            .map(|p| !Path::new(p).exists())
            .filter(|is_missing| *is_missing);
        Ok(ShelfItem {
            id: row.get(0)?,
            kind: ShelfItemKind::from_db_str(&kind_str),
            name: row.get(2)?,
            path,
            preview_text: row.get(4)?,
            thumb_base64: row.get(5)?,
            mime_type: row.get(6)?,
            size_bytes: row.get::<_, i64>(7)?.max(0) as u64,
            created_at: row.get(8)?,
            missing,
        })
    }

    pub fn list_shelf_items(&self) -> Result<Vec<ShelfItem>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, kind, name, path, preview_text, thumb_base64, mime_type, size_bytes, created_at
                 FROM shelf_items
                 ORDER BY created_at DESC, rowid DESC",
            )
            .map_err(|e| format!("Failed to prepare shelf query: {e}"))?;

        let rows = stmt
            .query_map([], Self::map_shelf_row)
            .map_err(|e| format!("Failed to read shelf items: {e}"))?;

        let mut items = Vec::new();
        for item in rows {
            items.push(item.map_err(|e| format!("Failed to map shelf row: {e}"))?);
        }
        Ok(items)
    }

    pub fn get_shelf_item_by_id(&self, id: &str) -> Result<Option<ShelfItem>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.query_row(
            "SELECT id, kind, name, path, preview_text, thumb_base64, mime_type, size_bytes, created_at
             FROM shelf_items
             WHERE id = ?1",
            params![id],
            Self::map_shelf_row,
        )
        .optional()
        .map_err(|e| format!("Failed to query shelf item by id: {e}"))
    }

    pub fn insert_shelf_item(&self, item: &ShelfItem) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO shelf_items
             (id, kind, name, path, preview_text, thumb_base64, mime_type, size_bytes, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                item.id,
                item.kind.as_str(),
                item.name,
                item.path,
                item.preview_text,
                item.thumb_base64,
                item.mime_type,
                item.size_bytes as i64,
                item.created_at
            ],
        )
        .map_err(|e| format!("Failed to insert shelf item: {e}"))?;
        Ok(())
    }

    pub fn get_shelf_items_by_ids(&self, ids: &[String]) -> Result<Vec<ShelfItem>, String> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let placeholders = (1..=ids.len())
            .map(|idx| format!("?{idx}"))
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "SELECT id, kind, name, path, preview_text, thumb_base64, mime_type, size_bytes, created_at
             FROM shelf_items
             WHERE id IN ({placeholders})
             ORDER BY created_at DESC, rowid DESC"
        );

        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare(&sql)
            .map_err(|e| format!("Failed to prepare shelf IN query: {e}"))?;
        let rows = stmt
            .query_map(params_from_iter(ids.iter()), Self::map_shelf_row)
            .map_err(|e| format!("Failed to query shelf items by ids: {e}"))?;

        let mut items = Vec::new();
        for item in rows {
            items.push(item.map_err(|e| format!("Failed to map shelf row: {e}"))?);
        }
        Ok(items)
    }

    pub fn remove_shelf_item(&self, id: &str) -> Result<Option<String>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        let path: Option<String> = conn
            .query_row("SELECT path FROM shelf_items WHERE id = ?1", params![id], |r| {
                r.get(0)
            })
            .optional()
            .map_err(|e| format!("Failed to lookup shelf item: {e}"))?;

        conn.execute("DELETE FROM shelf_items WHERE id = ?1", params![id])
            .map_err(|e| format!("Failed to delete shelf item: {e}"))?;
        Ok(path)
    }

    pub fn clear_shelf_items(&self) -> Result<Vec<String>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare("SELECT path FROM shelf_items WHERE path IS NOT NULL")
            .map_err(|e| format!("Failed to prepare shelf clear query: {e}"))?;
        let paths: Vec<String> = stmt
            .query_map([], |row| row.get(0))
            .map_err(|e| format!("Failed to query shelf paths: {e}"))?
            .filter_map(Result::ok)
            .collect();
        drop(stmt);

        conn.execute("DELETE FROM shelf_items", [])
            .map_err(|e| format!("Failed to clear shelf items: {e}"))?;
        Ok(paths)
    }

    // ------------------------------------------------------------------------
    // Custom skills persistence
    // ------------------------------------------------------------------------

    pub fn list_custom_skills(&self) -> Result<Vec<SkillManifest>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare("SELECT manifest_json FROM skills ORDER BY updated_at DESC")
            .map_err(|e| format!("Failed to prepare skills query: {e}"))?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| format!("Failed to query skills: {e}"))?;

        let mut manifests = Vec::new();
        for json_res in rows.flatten() {
            if let Ok(manifest) = serde_json::from_str::<SkillManifest>(&json_res) {
                manifests.push(manifest);
            }
        }
        Ok(manifests)
    }

    pub fn upsert_custom_skill(&self, manifest: &SkillManifest) -> Result<(), String> {
        let json = serde_json::to_string(manifest)
            .map_err(|e| format!("Failed to serialize skill manifest: {e}"))?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.execute(
            "INSERT INTO skills (id, manifest_json, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(id) DO UPDATE SET manifest_json = excluded.manifest_json, updated_at = excluded.updated_at",
            params![manifest.id, json, crate::models::now_millis()],
        )
        .map_err(|e| format!("Failed to save skill: {e}"))?;
        Ok(())
    }

    pub fn delete_custom_skill(&self, skill_id: &str) -> Result<bool, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        let deleted = conn
            .execute("DELETE FROM skills WHERE id = ?1", params![skill_id])
            .map_err(|e| format!("Failed to delete custom skill: {e}"))?;
        Ok(deleted > 0)
    }

    pub fn record_skill_run(&self, skill_id: &str) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.execute(
            "INSERT INTO skill_run_logs (id, skill_id, created_at) VALUES (?1, ?2, ?3)",
            params![
                uuid::Uuid::new_v4().to_string(),
                skill_id,
                crate::models::now_millis()
            ],
        )
        .map_err(|e| format!("Failed to record skill run: {e}"))?;
        Ok(())
    }

    // ------------------------------------------------------------------------
    // MCP Approval Audit Logs
    // ------------------------------------------------------------------------

    pub fn insert_approval_log(&self, entry: &ApprovalLogEntry) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO approval_logs
             (request_id, task_id, source, risk, action_title, payload_preview, decision, note, created_at, decided_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                entry.request_id,
                entry.task_id,
                entry.source,
                entry.risk,
                entry.action_title,
                entry.payload_preview,
                entry.decision,
                entry.note,
                entry.created_at,
                entry.decided_at
            ],
        )
        .map_err(|e| format!("Failed to insert approval log: {e}"))?;
        Ok(())
    }

    #[cfg(test)]
    pub fn count_approval_logs(&self) -> Result<i64, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.query_row("SELECT COUNT(*) FROM approval_logs", [], |r| r.get(0))
            .map_err(|e| format!("Failed to count approval logs: {e}"))
    }

    // ------------------------------------------------------------------------
    // Stealth Teleprompter Script Persistence (M06)
    // ------------------------------------------------------------------------

    pub fn load_teleprompter_script(&self) -> Result<TeleprompterScriptPayload, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        let row = conn
            .query_row(
                "SELECT script, context_notes FROM teleprompter_data WHERE id = 1",
                [],
                |r| {
                    Ok(TeleprompterScriptPayload {
                        script: r.get(0)?,
                        context_notes: r.get(1)?,
                    })
                },
            )
            .optional()
            .map_err(|e| format!("Failed to load teleprompter script: {e}"))?;

        Ok(row.unwrap_or_else(|| TeleprompterScriptPayload {
            script: DEFAULT_TELEPROMPTER_SCRIPT.to_string(),
            context_notes: DEFAULT_TELEPROMPTER_CONTEXT_NOTES.to_string(),
        }))
    }

    pub fn save_teleprompter_script(
        &self,
        payload: &TeleprompterScriptPayload,
    ) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.execute(
            "INSERT INTO teleprompter_data (id, script, context_notes, updated_at)
             VALUES (1, ?1, ?2, ?3)
             ON CONFLICT(id) DO UPDATE SET
               script = excluded.script,
               context_notes = excluded.context_notes,
               updated_at = excluded.updated_at",
            params![payload.script, payload.context_notes, crate::models::now_millis()],
        )
        .map_err(|e| format!("Failed to save teleprompter script: {e}"))?;
        Ok(())
    }

    // ------------------------------------------------------------------------
    // Privacy-Safe Clipboard History (M09)
    // ------------------------------------------------------------------------

    fn map_clipboard_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ClipboardItem> {
        let kind_str: String = row.get(1)?;
        let pinned_int: i64 = row.get(5)?;
        Ok(ClipboardItem {
            id: row.get(0)?,
            kind: ClipboardItemKind::from_db_str(&kind_str),
            preview: row.get(2)?,
            full_text: Some(row.get(3)?),
            thumb_base64: row.get(4)?,
            pinned: pinned_int != 0,
            created_at: row.get(6)?,
        })
    }

    /// Inserts a new clipboard entry or bumps the timestamp of an existing identical `full_text`
    /// record, then prunes unpinned history to keep at most `max_unpinned` rows.
    pub fn upsert_clipboard_entry(
        &self,
        new_id: &str,
        kind: ClipboardItemKind,
        preview: &str,
        full_text: &str,
        created_at: i64,
        max_unpinned: usize,
    ) -> Result<ClipboardItem, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;

        let existing: Option<(String, i64)> = conn
            .query_row(
                "SELECT id, pinned FROM clipboard_history WHERE full_text = ?1 LIMIT 1",
                params![full_text],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| format!("Failed to check existing clipboard item: {e}"))?;

        let item = if let Some((existing_id, pinned_int)) = existing {
            conn.execute(
                "UPDATE clipboard_history
                 SET kind = ?2, preview = ?3, created_at = ?4
                 WHERE id = ?1",
                params![existing_id, kind.as_str(), preview, created_at],
            )
            .map_err(|e| format!("Failed to bump clipboard item timestamp: {e}"))?;
            ClipboardItem {
                id: existing_id,
                kind,
                preview: preview.to_string(),
                full_text: Some(full_text.to_string()),
                thumb_base64: None,
                pinned: pinned_int != 0,
                created_at,
            }
        } else {
            conn.execute(
                "INSERT INTO clipboard_history
                 (id, kind, preview, full_text, thumb_base64, pinned, created_at)
                 VALUES (?1, ?2, ?3, ?4, NULL, 0, ?5)",
                params![new_id, kind.as_str(), preview, full_text, created_at],
            )
            .map_err(|e| format!("Failed to insert clipboard item: {e}"))?;
            ClipboardItem {
                id: new_id.to_string(),
                kind,
                preview: preview.to_string(),
                full_text: Some(full_text.to_string()),
                thumb_base64: None,
                pinned: false,
                created_at,
            }
        };

        conn.execute(
            "DELETE FROM clipboard_history
             WHERE pinned = 0 AND id NOT IN (
                 SELECT id FROM clipboard_history
                 WHERE pinned = 0
                 ORDER BY created_at DESC
                 LIMIT ?1
             )",
            params![max_unpinned as i64],
        )
        .map_err(|e| format!("Failed to prune clipboard history: {e}"))?;

        Ok(item)
    }

    pub fn list_clipboard_items(
        &self,
        query: Option<&str>,
        limit: usize,
    ) -> Result<Vec<ClipboardItem>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        let capped = limit.clamp(1, 200) as i64;
        let trimmed = query.map(str::trim).filter(|s| !s.is_empty());

        let mut items = Vec::new();
        if let Some(q) = trimmed {
            let escaped = q
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_");
            let pattern = format!("%{escaped}%");
            let mut stmt = conn
                .prepare(
                    "SELECT id, kind, preview, full_text, thumb_base64, pinned, created_at
                     FROM clipboard_history
                     WHERE full_text LIKE ?1 ESCAPE '\\' OR preview LIKE ?1 ESCAPE '\\'
                     ORDER BY pinned DESC, created_at DESC
                     LIMIT ?2",
                )
                .map_err(|e| format!("Failed to prepare clipboard search: {e}"))?;
            let rows = stmt
                .query_map(params![pattern, capped], Self::map_clipboard_row)
                .map_err(|e| format!("Failed to search clipboard history: {e}"))?;
            for row in rows {
                items.push(row.map_err(|e| format!("Failed to map clipboard row: {e}"))?);
            }
        } else {
            let mut stmt = conn
                .prepare(
                    "SELECT id, kind, preview, full_text, thumb_base64, pinned, created_at
                     FROM clipboard_history
                     ORDER BY pinned DESC, created_at DESC
                     LIMIT ?1",
                )
                .map_err(|e| format!("Failed to prepare clipboard list: {e}"))?;
            let rows = stmt
                .query_map(params![capped], Self::map_clipboard_row)
                .map_err(|e| format!("Failed to list clipboard history: {e}"))?;
            for row in rows {
                items.push(row.map_err(|e| format!("Failed to map clipboard row: {e}"))?);
            }
        }
        Ok(items)
    }

    pub fn get_clipboard_item_by_id(&self, id: &str) -> Result<Option<ClipboardItem>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.query_row(
            "SELECT id, kind, preview, full_text, thumb_base64, pinned, created_at
             FROM clipboard_history
             WHERE id = ?1",
            params![id],
            Self::map_clipboard_row,
        )
        .optional()
        .map_err(|e| format!("Failed to lookup clipboard item: {e}"))
    }

    pub fn toggle_clipboard_pin(&self, id: &str) -> Result<ClipboardItem, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        let changed = conn
            .execute(
                "UPDATE clipboard_history SET pinned = CASE WHEN pinned = 0 THEN 1 ELSE 0 END WHERE id = ?1",
                params![id],
            )
            .map_err(|e| format!("Failed to toggle clipboard pin: {e}"))?;
        if changed == 0 {
            return Err(format!("Clipboard item '{id}' not found"));
        }
        conn.query_row(
            "SELECT id, kind, preview, full_text, thumb_base64, pinned, created_at
             FROM clipboard_history
             WHERE id = ?1",
            params![id],
            Self::map_clipboard_row,
        )
        .map_err(|e| format!("Failed to reload pinned clipboard item: {e}"))
    }

    pub fn delete_clipboard_item(&self, id: &str) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.execute("DELETE FROM clipboard_history WHERE id = ?1", params![id])
            .map_err(|e| format!("Failed to delete clipboard item: {e}"))?;
        Ok(())
    }

    pub fn clear_clipboard_history(&self, keep_pinned: bool) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        if keep_pinned {
            conn.execute("DELETE FROM clipboard_history WHERE pinned = 0", [])
        } else {
            conn.execute("DELETE FROM clipboard_history", [])
        }
        .map_err(|e| format!("Failed to clear clipboard history: {e}"))?;
        Ok(())
    }

    // ------------------------------------------------------------------------
    // AI Notification Guard Messages (M13)
    // ------------------------------------------------------------------------

    fn map_guard_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<GuardMessage> {
        let priority_str: String = row.get(5)?;
        let read_int: i64 = row.get(7)?;
        let title: String = row.get(3)?;
        let body: String = row.get(4)?;
        Ok(GuardMessage {
            id: row.get(0)?,
            source: row.get(1)?,
            sender: row.get(2)?,
            summary: GuardMessage::derive_summary(&title, &body),
            title,
            body,
            priority: GuardMessagePriority::from_db_str(&priority_str),
            matched_keyword: row.get(6)?,
            read: read_int != 0,
            created_at: row.get(8)?,
        })
    }

    pub fn insert_guard_message(
        &self,
        msg: &GuardMessage,
        max_keep: usize,
    ) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO guard_messages
             (id, source, sender, title, body, priority, matched_keyword, read, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                msg.id,
                msg.source,
                msg.sender,
                msg.title,
                msg.body,
                msg.priority.as_str(),
                msg.matched_keyword,
                if msg.read { 1i64 } else { 0i64 },
                msg.created_at,
            ],
        )
        .map_err(|e| format!("Failed to insert guard message: {e}"))?;

        conn.execute(
            "DELETE FROM guard_messages
             WHERE id NOT IN (
                 SELECT id FROM guard_messages ORDER BY created_at DESC LIMIT ?1
             )",
            params![max_keep as i64],
        )
        .map_err(|e| format!("Failed to prune guard messages: {e}"))?;
        Ok(())
    }

    pub fn list_guard_messages(
        &self,
        priority: Option<GuardMessagePriority>,
        unread_only: bool,
        limit: usize,
    ) -> Result<Vec<GuardMessage>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        let capped = limit.clamp(1, 200) as i64;

        let mut sql = String::from(
            "SELECT id, source, sender, title, body, priority, matched_keyword, read, created_at
             FROM guard_messages",
        );
        let mut clauses = Vec::new();
        if priority.is_some() {
            clauses.push("priority = ?1");
        }
        if unread_only {
            clauses.push("read = 0");
        }
        if !clauses.is_empty() {
            sql.push_str(" WHERE ");
            sql.push_str(&clauses.join(" AND "));
        }
        sql.push_str(" ORDER BY created_at DESC LIMIT ");
        if priority.is_some() {
            sql.push_str("?2");
        } else {
            sql.push_str("?1");
        }

        let mut stmt = conn
            .prepare(&sql)
            .map_err(|e| format!("Failed to prepare guard message query: {e}"))?;

        let mut items = Vec::new();
        if let Some(p) = priority {
            let rows = stmt
                .query_map(params![p.as_str(), capped], Self::map_guard_row)
                .map_err(|e| format!("Failed to list guard messages: {e}"))?;
            for row in rows {
                items.push(row.map_err(|e| format!("Failed to map guard row: {e}"))?);
            }
        } else {
            let rows = stmt
                .query_map(params![capped], Self::map_guard_row)
                .map_err(|e| format!("Failed to list guard messages: {e}"))?;
            for row in rows {
                items.push(row.map_err(|e| format!("Failed to map guard row: {e}"))?);
            }
        }
        Ok(items)
    }

    pub fn mark_guard_messages_read(
        &self,
        ids: Option<&[String]>,
        all: bool,
    ) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        if all {
            conn.execute("UPDATE guard_messages SET read = 1 WHERE read = 0", [])
                .map_err(|e| format!("Failed to mark all guard messages read: {e}"))?;
            return Ok(());
        }
        if let Some(id_list) = ids {
            if id_list.is_empty() {
                return Ok(());
            }
            let placeholders = (1..=id_list.len())
                .map(|i| format!("?{i}"))
                .collect::<Vec<_>>()
                .join(", ");
            let sql = format!("UPDATE guard_messages SET read = 1 WHERE id IN ({placeholders})");
            conn.execute(&sql, params_from_iter(id_list.iter()))
                .map_err(|e| format!("Failed to mark guard messages read: {e}"))?;
        }
        Ok(())
    }

    pub fn clear_guard_messages(&self, read_only: bool) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        if read_only {
            conn.execute("DELETE FROM guard_messages WHERE read = 1", [])
        } else {
            conn.execute("DELETE FROM guard_messages", [])
        }
        .map_err(|e| format!("Failed to clear guard messages: {e}"))?;
        Ok(())
    }

    // ------------------------------------------------------------------------
    // Daily Focus & AI Telemetry Report (M14)
    // ------------------------------------------------------------------------

    pub fn get_daily_stats(&self, day_start_ms: i64) -> Result<DailyStatsSummary, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;

        let count_since = |sql: &str| -> Result<u64, String> {
            conn.query_row(sql, params![day_start_ms], |r| r.get::<_, i64>(0))
                .map(|v| v.max(0) as u64)
                .map_err(|e| format!("Failed to query daily stat: {e}"))
        };
        let count_total = |sql: &str| -> Result<u64, String> {
            conn.query_row(sql, [], |r| r.get::<_, i64>(0))
                .map(|v| v.max(0) as u64)
                .map_err(|e| format!("Failed to query total stat: {e}"))
        };

        Ok(DailyStatsSummary {
            skill_runs_today: count_since(
                "SELECT COUNT(*) FROM skill_run_logs WHERE created_at >= ?1",
            )?,
            approvals_handled_today: count_since(
                "SELECT COUNT(*) FROM approval_logs WHERE decided_at >= ?1",
            )?,
            folded_messages_today: count_since(
                "SELECT COUNT(*) FROM guard_messages WHERE created_at >= ?1 AND priority = 'folded'",
            )?,
            urgent_alerts_today: count_since(
                "SELECT COUNT(*) FROM guard_messages WHERE created_at >= ?1 AND priority = 'urgent'",
            )?,
            custom_skill_count: count_total("SELECT COUNT(*) FROM skills")?,
            shelf_item_count: count_total("SELECT COUNT(*) FROM shelf_items")?,
            clipboard_item_count: count_total("SELECT COUNT(*) FROM clipboard_history")?,
        })
    }

    // ------------------------------------------------------------------------
    // Lyrics Cache Persistence
    // ------------------------------------------------------------------------

    pub fn get_cached_lyrics(
        &self,
        track_key: &str,
    ) -> Result<Option<(String, String, i64, f64)>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.query_row(
            "SELECT lrc_text, source, fetched_at, duration_sec FROM lyrics_cache WHERE track_key = ?1",
            params![track_key],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|e| format!("Failed to query lyrics cache: {e}"))
    }

    pub fn upsert_cached_lyrics(
        &self,
        track_key: &str,
        lrc_text: &str,
        source: &str,
        fetched_at: i64,
        duration_sec: f64,
    ) -> Result<(), String> {
        let safe_duration = if duration_sec.is_finite() && duration_sec > 0.0 {
            duration_sec
        } else {
            0.0
        };
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.execute(
            "INSERT INTO lyrics_cache (track_key, lrc_text, source, fetched_at, duration_sec)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(track_key) DO UPDATE SET
               lrc_text = excluded.lrc_text,
               source = excluded.source,
               fetched_at = excluded.fetched_at,
               duration_sec = CASE
                 WHEN excluded.duration_sec > 0 THEN excluded.duration_sec
                 ELSE lyrics_cache.duration_sec
               END",
            params![track_key, lrc_text, source, fetched_at, safe_duration],
        )
        .map_err(|e| format!("Failed to save lyrics cache: {e}"))?;
        Ok(())
    }

    // ------------------------------------------------------------------------
    // Quick Memo Persistence (M15)
    // ------------------------------------------------------------------------

    fn map_memo_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<MemoItem> {
        let pinned_int: i64 = row.get(3)?;
        let completed_int: i64 = row.get(4)?;
        Ok(MemoItem {
            id: row.get(0)?,
            title: row.get(1)?,
            content: row.get(2)?,
            pinned: pinned_int != 0,
            completed: completed_int != 0,
            created_at: row.get(5)?,
            updated_at: row.get(6)?,
        })
    }

    pub fn list_memos(&self, query: Option<&str>) -> Result<Vec<MemoItem>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        let trimmed = query.map(str::trim).filter(|s| !s.is_empty());

        let mut items = Vec::new();
        if let Some(q) = trimmed {
            let escaped = q
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_");
            let pattern = format!("%{escaped}%");
            let mut stmt = conn
                .prepare(
                    "SELECT id, title, content, pinned, completed, created_at, updated_at
                     FROM memos
                     WHERE title LIKE ?1 ESCAPE '\\' OR content LIKE ?1 ESCAPE '\\'
                     ORDER BY pinned DESC, updated_at DESC",
                )
                .map_err(|e| format!("Failed to prepare memo search: {e}"))?;
            let rows = stmt
                .query_map(params![pattern], Self::map_memo_row)
                .map_err(|e| format!("Failed to search memos: {e}"))?;
            for row in rows {
                items.push(row.map_err(|e| format!("Failed to map memo row: {e}"))?);
            }
        } else {
            let mut stmt = conn
                .prepare(
                    "SELECT id, title, content, pinned, completed, created_at, updated_at
                     FROM memos
                     ORDER BY pinned DESC, updated_at DESC",
                )
                .map_err(|e| format!("Failed to prepare memo list: {e}"))?;
            let rows = stmt
                .query_map([], Self::map_memo_row)
                .map_err(|e| format!("Failed to list memos: {e}"))?;
            for row in rows {
                items.push(row.map_err(|e| format!("Failed to map memo row: {e}"))?);
            }
        }
        Ok(items)
    }

    pub fn get_memo_by_id(&self, id: &str) -> Result<Option<MemoItem>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.query_row(
            "SELECT id, title, content, pinned, completed, created_at, updated_at
             FROM memos
             WHERE id = ?1",
            params![id],
            Self::map_memo_row,
        )
        .optional()
        .map_err(|e| format!("Failed to lookup memo: {e}"))
    }

    pub fn upsert_memo(&self, memo: &MemoItem) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.execute(
            "INSERT INTO memos (id, title, content, pinned, completed, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET
               title = excluded.title,
               content = excluded.content,
               pinned = excluded.pinned,
               completed = excluded.completed,
               updated_at = excluded.updated_at",
            params![
                memo.id,
                memo.title,
                memo.content,
                if memo.pinned { 1i64 } else { 0i64 },
                if memo.completed { 1i64 } else { 0i64 },
                memo.created_at,
                memo.updated_at,
            ],
        )
        .map_err(|e| format!("Failed to save memo: {e}"))?;
        Ok(())
    }

    pub fn toggle_memo_pin(&self, id: &str) -> Result<MemoItem, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        let now = crate::models::now_millis();
        let changed = conn
            .execute(
                "UPDATE memos
                 SET pinned = CASE WHEN pinned = 0 THEN 1 ELSE 0 END,
                     updated_at = ?2
                 WHERE id = ?1",
                params![id, now],
            )
            .map_err(|e| format!("Failed to toggle memo pin: {e}"))?;
        if changed == 0 {
            return Err(format!("Memo '{id}' not found"));
        }
        conn.query_row(
            "SELECT id, title, content, pinned, completed, created_at, updated_at
             FROM memos
             WHERE id = ?1",
            params![id],
            Self::map_memo_row,
        )
        .map_err(|e| format!("Failed to reload memo after pin toggle: {e}"))
    }

    pub fn toggle_memo_complete(&self, id: &str) -> Result<MemoItem, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        let now = crate::models::now_millis();
        let changed = conn
            .execute(
                "UPDATE memos
                 SET completed = CASE WHEN completed = 0 THEN 1 ELSE 0 END,
                     updated_at = ?2
                 WHERE id = ?1",
                params![id, now],
            )
            .map_err(|e| format!("Failed to toggle memo complete: {e}"))?;
        if changed == 0 {
            return Err(format!("Memo '{id}' not found"));
        }
        conn.query_row(
            "SELECT id, title, content, pinned, completed, created_at, updated_at
             FROM memos
             WHERE id = ?1",
            params![id],
            Self::map_memo_row,
        )
        .map_err(|e| format!("Failed to reload memo after complete toggle: {e}"))
    }

    pub fn delete_memo(&self, id: &str) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.execute("DELETE FROM memos WHERE id = ?1", params![id])
            .map_err(|e| format!("Failed to delete memo: {e}"))?;
        Ok(())
    }

    // ------------------------------------------------------------------------
    // Meeting Notes Persistence (M16)
    // ------------------------------------------------------------------------

    fn map_meeting_note_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<MeetingNote> {
        let audio_src_str: String = row.get(2)?;
        let stt_mode_str: String = row.get(3)?;
        let status_str: String = row.get(7)?;
        Ok(MeetingNote {
            id: row.get(0)?,
            title: row.get(1)?,
            audio_source: MeetingAudioSource::from_db_str(&audio_src_str),
            stt_mode: SttMode::from_db_str(&stt_mode_str),
            duration_sec: row.get::<_, i64>(4)?.max(0) as u64,
            transcript: row.get(5)?,
            summary_markdown: row.get(6)?,
            status: MeetingNoteStatus::from_db_str(&status_str),
            error: row.get(8)?,
            created_at: row.get(9)?,
            updated_at: row.get(10)?,
        })
    }

    pub fn upsert_meeting_note(&self, note: &MeetingNote) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.execute(
            "INSERT INTO meeting_notes
             (id, title, audio_source, stt_mode, duration_sec, transcript, summary_markdown, status, error, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(id) DO UPDATE SET
               title = excluded.title,
               audio_source = excluded.audio_source,
               stt_mode = excluded.stt_mode,
               duration_sec = excluded.duration_sec,
               transcript = excluded.transcript,
               summary_markdown = excluded.summary_markdown,
               status = excluded.status,
               error = excluded.error,
               updated_at = excluded.updated_at",
            params![
                note.id,
                note.title,
                note.audio_source.as_str(),
                note.stt_mode.as_str(),
                note.duration_sec as i64,
                note.transcript,
                note.summary_markdown,
                note.status.as_str(),
                note.error,
                note.created_at,
                note.updated_at,
            ],
        )
        .map_err(|e| format!("Failed to save meeting note: {e}"))?;
        Ok(())
    }

    pub fn list_meeting_notes(
        &self,
        query: Option<&str>,
        limit: usize,
    ) -> Result<Vec<MeetingNote>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        let capped = limit.clamp(1, 200) as i64;
        let trimmed = query.map(str::trim).filter(|s| !s.is_empty());

        let mut items = Vec::new();
        if let Some(q) = trimmed {
            let escaped = q
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_");
            let pattern = format!("%{escaped}%");
            let mut stmt = conn
                .prepare(
                    "SELECT id, title, audio_source, stt_mode, duration_sec, transcript, summary_markdown, status, error, created_at, updated_at
                     FROM meeting_notes
                     WHERE title LIKE ?1 ESCAPE '\\' OR transcript LIKE ?1 ESCAPE '\\' OR summary_markdown LIKE ?1 ESCAPE '\\'
                     ORDER BY created_at DESC
                     LIMIT ?2",
                )
                .map_err(|e| format!("Failed to prepare meeting notes search: {e}"))?;
            let rows = stmt
                .query_map(params![pattern, capped], Self::map_meeting_note_row)
                .map_err(|e| format!("Failed to search meeting notes: {e}"))?;
            for row in rows {
                items.push(row.map_err(|e| format!("Failed to map meeting note row: {e}"))?);
            }
        } else {
            let mut stmt = conn
                .prepare(
                    "SELECT id, title, audio_source, stt_mode, duration_sec, transcript, summary_markdown, status, error, created_at, updated_at
                     FROM meeting_notes
                     ORDER BY created_at DESC
                     LIMIT ?1",
                )
                .map_err(|e| format!("Failed to prepare meeting notes list: {e}"))?;
            let rows = stmt
                .query_map(params![capped], Self::map_meeting_note_row)
                .map_err(|e| format!("Failed to list meeting notes: {e}"))?;
            for row in rows {
                items.push(row.map_err(|e| format!("Failed to map meeting note row: {e}"))?);
            }
        }
        Ok(items)
    }

    pub fn get_meeting_note_by_id(&self, id: &str) -> Result<Option<MeetingNote>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.query_row(
            "SELECT id, title, audio_source, stt_mode, duration_sec, transcript, summary_markdown, status, error, created_at, updated_at
             FROM meeting_notes
             WHERE id = ?1",
            params![id],
            Self::map_meeting_note_row,
        )
        .optional()
        .map_err(|e| format!("Failed to lookup meeting note: {e}"))
    }

    pub fn delete_meeting_note(&self, id: &str) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.execute("DELETE FROM meeting_notes WHERE id = ?1", params![id])
            .map_err(|e| format!("Failed to delete meeting note: {e}"))?;
        Ok(())
    }

    // ------------------------------------------------------------------------
    // Custom Companion Persistence (M07 - Sing Together)
    // ------------------------------------------------------------------------

    fn validate_companion_image_data_url(raw: &str, field_label: &str) -> Result<String, String> {
        let trimmed = raw.trim();
        if trimmed.len() > MAX_CUSTOM_COMPANION_IMAGE_DATA_URL_BYTES {
            return Err(format!(
                "{field_label}体积过大（最大支持约 1.5MB 原图）"
            ));
        }

        let Some((header, b64_part)) = trimmed.split_once(',') else {
            return Err(format!(
                "{field_label}格式无效，仅支持 PNG、JPEG、WEBP 或 GIF 的 base64 Data URL"
            ));
        };

        let header_lower = header.to_ascii_lowercase();
        let valid_header = matches!(
            header_lower.as_str(),
            "data:image/png;base64"
                | "data:image/jpeg;base64"
                | "data:image/jpg;base64"
                | "data:image/webp;base64"
                | "data:image/gif;base64"
        );
        if !valid_header {
            return Err(format!(
                "{field_label}格式不受支持，仅允许 PNG、JPEG、JPG、WEBP 或 GIF（禁止 SVG）"
            ));
        }

        if b64_part.is_empty() || b64_part.bytes().any(|b| b.is_ascii_whitespace()) {
            return Err(format!("{field_label}的 base64 数据无效"));
        }

        let decoded = BASE64_STANDARD
            .decode(b64_part)
            .map_err(|_| format!("{field_label}的 base64 编码解析失败"))?;
        if decoded.is_empty() {
            return Err(format!("{field_label}的图片内容不能为空"));
        }

        Ok(format!("{header_lower},{b64_part}"))
    }

    fn map_custom_companion_row(
        row: &rusqlite::Row<'_>,
    ) -> rusqlite::Result<CustomCompanionItem> {
        Ok(CustomCompanionItem {
            id: row.get(0)?,
            name: row.get(1)?,
            idle_image_data_url: row.get(2)?,
            sing_open_image_data_url: row.get(3)?,
            created_at: row.get(4)?,
        })
    }

    pub fn list_custom_companions(&self) -> Result<Vec<CustomCompanionItem>, String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, idle_image_data_url, sing_open_image_data_url, created_at
                 FROM custom_companions
                 ORDER BY created_at DESC, rowid DESC",
            )
            .map_err(|e| format!("Failed to prepare custom_companions query: {e}"))?;
        let rows = stmt
            .query_map([], Self::map_custom_companion_row)
            .map_err(|e| format!("Failed to list custom_companions: {e}"))?;
        let mut items = Vec::new();
        for row in rows {
            items.push(row.map_err(|e| format!("Failed to map custom_companion row: {e}"))?);
        }
        Ok(items)
    }

    pub fn upsert_custom_companion(
        &self,
        payload: SaveCustomCompanionPayload,
    ) -> Result<CustomCompanionItem, String> {
        let name = payload.name.trim().to_string();
        if name.is_empty() {
            return Err("萌宠名称不能为空".to_string());
        }
        if name.chars().count() > MAX_CUSTOM_COMPANION_NAME_CHARS {
            return Err(format!(
                "萌宠名称不能超过 {MAX_CUSTOM_COMPANION_NAME_CHARS} 个字符"
            ));
        }

        let idle_image_data_url =
            Self::validate_companion_image_data_url(&payload.idle_image_data_url, "默认状态图片")?;
        let sing_open_image_data_url = match payload.sing_open_image_data_url {
            Some(raw) if !raw.trim().is_empty() => Some(
                Self::validate_companion_image_data_url(&raw, "张嘴唱歌图片")?,
            ),
            _ => None,
        };

        let requested_id = payload
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;

        let existing_created_at: Option<i64> = if let Some(ref id) = requested_id {
            conn.query_row(
                "SELECT created_at FROM custom_companions WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("Failed to lookup custom companion: {e}"))?
        } else {
            None
        };

        if existing_created_at.is_none() {
            let count: i64 = conn
                .query_row("SELECT COUNT(*) FROM custom_companions", [], |row| row.get(0))
                .map_err(|e| format!("Failed to count custom companions: {e}"))?;
            if count as usize >= MAX_CUSTOM_COMPANIONS {
                return Err(format!(
                    "最多只能保存 {MAX_CUSTOM_COMPANIONS} 个自定义萌宠，请先删除不需要的萌宠"
                ));
            }
        }

        let id = requested_id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let created_at = existing_created_at.unwrap_or_else(crate::models::now_millis);

        conn.execute(
            "INSERT INTO custom_companions (id, name, idle_image_data_url, sing_open_image_data_url, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               idle_image_data_url = excluded.idle_image_data_url,
               sing_open_image_data_url = excluded.sing_open_image_data_url",
            params![
                id,
                name,
                idle_image_data_url,
                sing_open_image_data_url,
                created_at,
            ],
        )
        .map_err(|e| format!("Failed to save custom companion: {e}"))?;

        Ok(CustomCompanionItem {
            id,
            name,
            idle_image_data_url,
            sing_open_image_data_url,
            created_at,
        })
    }

    pub fn delete_custom_companion(&self, id: &str) -> Result<(), String> {
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database lock poisoned".to_string())?;
        conn.execute("DELETE FROM custom_companions WHERE id = ?1", params![id])
            .map_err(|e| format!("Failed to delete custom companion: {e}"))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lyrics_cache_migrates_legacy_table_to_add_duration_sec() {
        let dir = std::env::temp_dir().join(format!("island_storage_mig_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("island.db");

        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE lyrics_cache (
                    track_key TEXT PRIMARY KEY,
                    lrc_text TEXT NOT NULL,
                    source TEXT NOT NULL,
                    fetched_at INTEGER NOT NULL
                );
                INSERT INTO lyrics_cache (track_key, lrc_text, source, fetched_at)
                VALUES ('song||artist', '[00:05.00]hello', 'netease', 1000);",
            )
            .unwrap();
        }

        let storage = Storage::open(dir.clone()).unwrap();
        let cached = storage
            .get_cached_lyrics("song||artist")
            .unwrap()
            .expect("legacy row should remain readable after migration");
        assert_eq!(cached.0, "[00:05.00]hello");
        assert_eq!(cached.1, "netease");
        assert!((cached.3 - 0.0).abs() < 1e-6);

        storage
            .upsert_cached_lyrics("song||artist", "[00:05.00]hello", "netease", 2000, 245.5)
            .unwrap();
        let updated = storage.get_cached_lyrics("song||artist").unwrap().unwrap();
        assert!((updated.3 - 245.5).abs() < 1e-6);

        drop(storage);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn increment_wooden_fish_count_persists_across_loads() {
        let dir = std::env::temp_dir().join(format!("island_storage_wf_{}", uuid::Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();

        assert_eq!(storage.load_settings().worklife.wooden_fish_count, 0);
        assert_eq!(storage.increment_wooden_fish_count().unwrap(), 1);
        assert_eq!(storage.increment_wooden_fish_count().unwrap(), 2);
        assert_eq!(storage.load_settings().worklife.wooden_fish_count, 2);

        drop(storage);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn sample_png_data_url() -> String {
        format!(
            "data:image/png;base64,{}",
            BASE64_STANDARD.encode([0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A])
        )
    }

    #[test]
    fn custom_companion_validates_image_format_size_xss_and_name() {
        let dir = std::env::temp_dir().join(format!("island_storage_cmp_val_{}", uuid::Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let valid_png = sample_png_data_url();

        // Reject SVG XSS vector on idle or singOpen image.
        let svg_b64 = BASE64_STANDARD.encode(b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
        let svg_url = format!("data:image/svg+xml;base64,{svg_b64}");
        assert!(storage
            .upsert_custom_companion(SaveCustomCompanionPayload {
                id: None,
                name: "BadSVG".to_string(),
                idle_image_data_url: svg_url.clone(),
                sing_open_image_data_url: None,
            })
            .is_err());
        assert!(storage
            .upsert_custom_companion(SaveCustomCompanionPayload {
                id: None,
                name: "BadSingSVG".to_string(),
                idle_image_data_url: valid_png.clone(),
                sing_open_image_data_url: Some(svg_url),
            })
            .is_err());

        // Reject remote URL, non-base64, invalid base64, empty/overlong name.
        assert!(storage
            .upsert_custom_companion(SaveCustomCompanionPayload {
                id: None,
                name: "Remote".to_string(),
                idle_image_data_url: "https://example.com/a.png".to_string(),
                sing_open_image_data_url: None,
            })
            .is_err());
        assert!(storage
            .upsert_custom_companion(SaveCustomCompanionPayload {
                id: None,
                name: "BadB64".to_string(),
                idle_image_data_url: "data:image/png;base64,not_valid_base64!!".to_string(),
                sing_open_image_data_url: None,
            })
            .is_err());
        assert!(storage
            .upsert_custom_companion(SaveCustomCompanionPayload {
                id: None,
                name: "   ".to_string(),
                idle_image_data_url: valid_png.clone(),
                sing_open_image_data_url: None,
            })
            .is_err());
        assert!(storage
            .upsert_custom_companion(SaveCustomCompanionPayload {
                id: None,
                name: "a".repeat(MAX_CUSTOM_COMPANION_NAME_CHARS + 1),
                idle_image_data_url: valid_png.clone(),
                sing_open_image_data_url: None,
            })
            .is_err());

        // Reject oversized data URL (> 2_200_000 bytes).
        let huge_payload = "A".repeat(MAX_CUSTOM_COMPANION_IMAGE_DATA_URL_BYTES + 1);
        let huge_url = format!("data:image/webp;base64,{huge_payload}");
        assert!(storage
            .upsert_custom_companion(SaveCustomCompanionPayload {
                id: None,
                name: "Huge".to_string(),
                idle_image_data_url: huge_url,
                sing_open_image_data_url: None,
            })
            .is_err());

        // Accept valid jpeg/webp/gif/png.
        for mime in ["jpeg", "jpg", "webp", "gif", "png"] {
            let item = storage
                .upsert_custom_companion(SaveCustomCompanionPayload {
                    id: None,
                    name: format!("Pet-{mime}"),
                    idle_image_data_url: format!("data:image/{mime};base64,AQIDBA=="),
                    sing_open_image_data_url: Some(valid_png.clone()),
                })
                .unwrap();
            assert_eq!(item.name, format!("Pet-{mime}"));
        }

        drop(storage);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn custom_companion_list_upsert_delete_roundtrip_and_limit() {
        let dir = std::env::temp_dir().join(format!("island_storage_cmp_rt_{}", uuid::Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let valid_png = sample_png_data_url();

        let created = storage
            .upsert_custom_companion(SaveCustomCompanionPayload {
                id: None,
                name: "  小橘猫  ".to_string(),
                idle_image_data_url: valid_png.clone(),
                sing_open_image_data_url: None,
            })
            .unwrap();
        assert_eq!(created.name, "小橘猫");
        assert!(created.sing_open_image_data_url.is_none());

        let list = storage.list_custom_companions().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0], created);

        // Update existing item preserves id and created_at.
        let updated = storage
            .upsert_custom_companion(SaveCustomCompanionPayload {
                id: Some(created.id.clone()),
                name: "大橘猫".to_string(),
                idle_image_data_url: valid_png.clone(),
                sing_open_image_data_url: Some("data:image/gif;base64,AQIDBA==".to_string()),
            })
            .unwrap();
        assert_eq!(updated.id, created.id);
        assert_eq!(updated.created_at, created.created_at);
        assert_eq!(updated.name, "大橘猫");
        assert_eq!(
            updated.sing_open_image_data_url.as_deref(),
            Some("data:image/gif;base64,AQIDBA==")
        );

        // Fill up to MAX_CUSTOM_COMPANIONS (20).
        for i in 1..MAX_CUSTOM_COMPANIONS {
            storage
                .upsert_custom_companion(SaveCustomCompanionPayload {
                    id: None,
                    name: format!("Pet-{i}"),
                    idle_image_data_url: valid_png.clone(),
                    sing_open_image_data_url: None,
                })
                .unwrap();
        }
        assert_eq!(storage.list_custom_companions().unwrap().len(), MAX_CUSTOM_COMPANIONS);

        // 21st creation fails, while updating an existing item still succeeds.
        assert!(storage
            .upsert_custom_companion(SaveCustomCompanionPayload {
                id: None,
                name: "Overflow".to_string(),
                idle_image_data_url: valid_png.clone(),
                sing_open_image_data_url: None,
            })
            .is_err());
        assert!(storage
            .upsert_custom_companion(SaveCustomCompanionPayload {
                id: Some(created.id.clone()),
                name: "大橘猫Pro".to_string(),
                idle_image_data_url: valid_png.clone(),
                sing_open_image_data_url: None,
            })
            .is_ok());

        storage.delete_custom_companion(&created.id).unwrap();
        let after_delete = storage.list_custom_companions().unwrap();
        assert_eq!(after_delete.len(), MAX_CUSTOM_COMPANIONS - 1);
        assert!(!after_delete.iter().any(|item| item.id == created.id));

        drop(storage);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
