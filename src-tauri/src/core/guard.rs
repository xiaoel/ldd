use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::StreamExt;
use serde_json::{json, Value};
use tracing::{debug, warn};
use uuid::Uuid;

use crate::core::skills::{
    extract_non_stream_text, is_local_endpoint, parse_sse_delta_line, validate_llm_base_url,
};
use crate::core::storage::Storage;
use crate::events::EventBus;
use crate::models::{
    now_millis, GuardIngestPayload, GuardListenerStatus, GuardMessage, GuardMessagePriority,
    GuardSettings, GuardSummaryProgress, GuardSummaryResponse, SkillExecutionStatus,
};
use crate::platform::PlatformAdapter;

const MAX_GUARD_MESSAGES: usize = 200;
const MAX_SUMMARY_INPUT_MESSAGES: usize = 40;
const MAX_SUMMARY_INPUT_BYTES: usize = 12 * 1024;
const MAX_SEEN_NOTIFICATION_IDS: usize = 512;

const GUARD_SUMMARY_SYSTEM_PROMPT: &str = "\
你是用户的 AI 消息降噪门卫。请将以下被静音折叠的群聊与系统通知聚合去重，严格输出 3 条极简中文核心摘要：\
1. 每条以编号 1. 2. 3. 开头，每条不超过 40 字；\
2. 优先突出需要关注或跟进的事项，无价值水群/广告一句话归类即可；\
3. 不要输出多余开场白或结束语。";

#[derive(Clone)]
pub struct NotificationGuardService {
    storage: Storage,
    events: EventBus,
    http: reqwest::Client,
    captured_count: Arc<AtomicUsize>,
    seen_notification_ids: Arc<Mutex<VecDeque<u32>>>,
}

impl NotificationGuardService {
    pub fn new(storage: Storage, events: EventBus) -> Self {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(120))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            storage,
            events,
            http,
            captured_count: Arc::new(AtomicUsize::new(0)),
            seen_notification_ids: Arc::new(Mutex::new(VecDeque::with_capacity(
                MAX_SEEN_NOTIFICATION_IDS,
            ))),
        }
    }

    pub fn captured_count(&self) -> usize {
        self.captured_count.load(Ordering::Relaxed)
    }

    pub fn get_listener_status(&self, platform: &dyn PlatformAdapter) -> GuardListenerStatus {
        let mut status = platform.get_notification_listener_status();
        status.enabled = self.storage.load_settings().guard.enabled;
        status.captured_count = self.captured_count();
        status
    }

    pub fn request_listener_access(&self, platform: &dyn PlatformAdapter) -> GuardListenerStatus {
        let mut status = platform.request_notification_listener_access();
        status.enabled = self.storage.load_settings().guard.enabled;
        status.captured_count = self.captured_count();
        status
    }

    pub fn poll_and_ingest_from_platform(&self, platform: &dyn PlatformAdapter) -> usize {
        if !self.storage.load_settings().guard.enabled {
            return 0;
        }

        let notifications = platform.poll_system_notifications();
        if notifications.is_empty() {
            return 0;
        }

        let mut ingested = 0usize;
        for notif in notifications {
            {
                let mut seen = match self.seen_notification_ids.lock() {
                    Ok(guard) => guard,
                    Err(poisoned) => poisoned.into_inner(),
                };
                if seen.contains(&notif.id) {
                    continue;
                }
                if seen.len() >= MAX_SEEN_NOTIFICATION_IDS {
                    seen.pop_front();
                }
                seen.push_back(notif.id);
            }

            if self
                .ingest_message(GuardIngestPayload {
                    source: notif.source,
                    sender: None,
                    title: notif.title,
                    body: notif.body,
                })
                .is_ok()
            {
                self.captured_count.fetch_add(1, Ordering::Relaxed);
                ingested += 1;
            }
        }

        ingested
    }

    pub fn ingest_message(&self, payload: GuardIngestPayload) -> Result<GuardMessage, String> {
        let source = payload.source.trim().to_string();
        let title = payload.title.trim().to_string();
        let body = payload.body.trim().to_string();
        let sender = payload
            .sender
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        if source.is_empty() {
            return Err("消息来源 source 不能为空".to_string());
        }
        if title.is_empty() && body.is_empty() {
            return Err("消息标题与正文不能同时为空".to_string());
        }

        let settings = self.storage.load_settings();
        let (priority, matched_keyword) =
            classify_guard_message(&settings.guard, &source, sender.as_deref(), &title, &body);

        let message = GuardMessage {
            id: Uuid::new_v4().to_string(),
            summary: GuardMessage::derive_summary(&title, &body),
            source,
            sender,
            title,
            body,
            priority,
            matched_keyword,
            read: false,
            created_at: now_millis(),
        };

        self.storage
            .insert_guard_message(&message, MAX_GUARD_MESSAGES)?;
        self.events.emit_guard_message_received(message.clone());
        if message.priority == GuardMessagePriority::Urgent {
            self.events.emit_guard_urgent_alert(message.clone());
        }

        Ok(message)
    }

    pub fn list_messages(
        &self,
        priority: Option<GuardMessagePriority>,
        unread_only: bool,
        limit: Option<usize>,
    ) -> Result<Vec<GuardMessage>, String> {
        self.storage
            .list_guard_messages(priority, unread_only, limit.unwrap_or(50))
    }

    pub fn mark_read(&self, ids: Option<&[String]>, all: bool) -> Result<(), String> {
        self.storage.mark_guard_messages_read(ids, all)
    }

    pub fn clear_messages(&self, read_only: bool) -> Result<(), String> {
        self.storage.clear_guard_messages(read_only)
    }

    pub fn summarize_folded(&self) -> Result<GuardSummaryResponse, String> {
        let unread_folded = self.storage.list_guard_messages(
            Some(GuardMessagePriority::Folded),
            true,
            MAX_SUMMARY_INPUT_MESSAGES,
        )?;
        if unread_folded.is_empty() {
            return Err("当前没有未读的折叠消息需要汇总。".to_string());
        }

        let run_id = Uuid::new_v4().to_string();
        let service = self.clone();
        let run_id_bg = run_id.clone();

        self.events.emit_guard_summary_progress(GuardSummaryProgress {
            run_id: run_id.clone(),
            status: SkillExecutionStatus::Running,
            stream_chunk: None,
            output_text: None,
            error: None,
        });

        tauri::async_runtime::spawn(async move {
            service.run_summary_task(run_id_bg, unread_folded).await;
        });

        Ok(GuardSummaryResponse { run_id })
    }

    async fn run_summary_task(&self, run_id: String, messages: Vec<GuardMessage>) {
        let storage_for_cfg = self.storage.clone();
        let (settings, api_key) = match tokio::task::spawn_blocking(move || {
            let settings = storage_for_cfg.load_settings();
            let api_key = match storage_for_cfg.get_llm_api_key() {
                Ok(Some(k)) => Some(k),
                Ok(None) => None,
                Err(err) => {
                    warn!(error = %err, "Failed to read API key from keyring for guard summary");
                    None
                }
            };
            (settings, api_key)
        })
        .await
        {
            Ok(res) => res,
            Err(err) => {
                self.emit_failure(&run_id, &format!("读取本地配置失败: {err}"));
                return;
            }
        };

        let base_url = settings.llm.base_url.trim().trim_end_matches('/').to_string();
        if let Err(err) = validate_llm_base_url(&base_url) {
            self.emit_failure(&run_id, &err);
            return;
        }

        let is_local = is_local_endpoint(&base_url);
        if !is_local && api_key.is_none() {
            self.emit_failure(
                &run_id,
                "尚未配置 LLM API Key。请前往设置页填入 Key，或切换为本地 Ollama (http://127.0.0.1:11434/v1)。",
            );
            return;
        }

        let digest_input = build_folded_digest(&messages);
        let model = settings.llm.default_model.clone();
        let payload = json!({
            "model": model,
            "messages": [
                { "role": "system", "content": GUARD_SUMMARY_SYSTEM_PROMPT },
                { "role": "user", "content": digest_input }
            ],
            "stream": true,
            "temperature": 0.3
        });

        let endpoint = format!("{base_url}/chat/completions");
        debug!(run_id = %run_id, count = messages.len(), "Summarizing folded guard messages");

        let mut req = self
            .http
            .post(&endpoint)
            .header("Content-Type", "application/json")
            .json(&payload);
        if let Some(key) = api_key {
            req = req.bearer_auth(key);
        }

        let response = match req.send().await {
            Ok(resp) => resp,
            Err(err) => {
                self.emit_failure(&run_id, &format!("汇总请求网络失败: {err}"));
                return;
            }
        };

        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            let snippet = body.chars().take(240).collect::<String>();
            self.emit_failure(&run_id, &format!("模型接口返回错误 HTTP {status}: {snippet}"));
            return;
        }

        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();

        let full_text = if content_type.contains("application/json") {
            match response.json::<Value>().await {
                Ok(json_body) => extract_non_stream_text(&json_body).unwrap_or_default(),
                Err(err) => {
                    self.emit_failure(&run_id, &format!("解析汇总响应失败: {err}"));
                    return;
                }
            }
        } else {
            let mut acc = String::new();
            let mut line_buffer = String::new();
            let mut stream = response.bytes_stream();

            while let Some(chunk_res) = stream.next().await {
                let bytes = match chunk_res {
                    Ok(b) => b,
                    Err(err) => {
                        self.emit_failure(&run_id, &format!("流式接收中断: {err}"));
                        return;
                    }
                };

                line_buffer.push_str(&String::from_utf8_lossy(&bytes));
                while let Some(newline_idx) = line_buffer.find('\n') {
                    let raw_line = line_buffer[..newline_idx].trim().to_string();
                    line_buffer.drain(..=newline_idx);

                    if let Some(delta) = parse_sse_delta_line(&raw_line) {
                        if !delta.is_empty() {
                            acc.push_str(&delta);
                            self.events.emit_guard_summary_progress(GuardSummaryProgress {
                                run_id: run_id.clone(),
                                status: SkillExecutionStatus::Running,
                                stream_chunk: Some(delta),
                                output_text: Some(acc.clone()),
                                error: None,
                            });
                        }
                    }
                }
            }

            if !line_buffer.trim().is_empty() {
                if let Some(delta) = parse_sse_delta_line(line_buffer.trim()) {
                    acc.push_str(&delta);
                }
            }
            acc
        };

        self.events.emit_guard_summary_progress(GuardSummaryProgress {
            run_id,
            status: SkillExecutionStatus::Completed,
            stream_chunk: None,
            output_text: Some(full_text),
            error: None,
        });
    }

    fn emit_failure(&self, run_id: &str, msg: &str) {
        self.events.emit_guard_summary_progress(GuardSummaryProgress {
            run_id: run_id.to_string(),
            status: SkillExecutionStatus::Failed,
            stream_chunk: None,
            output_text: None,
            error: Some(msg.to_string()),
        });
    }
}

pub fn classify_guard_message(
    guard: &GuardSettings,
    source: &str,
    sender: Option<&str>,
    title: &str,
    body: &str,
) -> (GuardMessagePriority, Option<String>) {
    let source_lc = source.trim().to_ascii_lowercase();
    if guard
        .muted_sources
        .iter()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .any(|muted| muted == source_lc)
    {
        return (GuardMessagePriority::Folded, None);
    }

    if !guard.enabled {
        return (GuardMessagePriority::Urgent, None);
    }

    let haystack = format!(
        "{}\n{}\n{}",
        title.to_lowercase(),
        body.to_lowercase(),
        sender.unwrap_or("").to_lowercase()
    );

    for kw in &guard.urgent_keywords {
        let trimmed = kw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if haystack.contains(&trimmed.to_lowercase()) {
            return (GuardMessagePriority::Urgent, Some(trimmed.to_string()));
        }
    }

    (GuardMessagePriority::Folded, None)
}

fn build_folded_digest(messages: &[GuardMessage]) -> String {
    let mut out = String::from("以下是最近被折叠的未读消息：\n");
    for (idx, m) in messages.iter().enumerate() {
        let sender_part = m
            .sender
            .as_deref()
            .map(|s| format!(" / {s}"))
            .unwrap_or_default();
        let entry = format!(
            "{}. [{}{}] {}: {}\n",
            idx + 1,
            m.source,
            sender_part,
            m.title,
            m.body
        );
        if out.len() + entry.len() > MAX_SUMMARY_INPUT_BYTES {
            break;
        }
        out.push_str(&entry);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::{EVENT_GUARD_MESSAGE_RECEIVED, EVENT_GUARD_URGENT_ALERT};
    use crate::models::{today_start_millis, PartialAppSettings, PartialGuardSettings};

    #[test]
    fn guard_routes_keywords_urgent_and_muted_sources_folded_and_updates_stats() {
        let dir = std::env::temp_dir().join(format!("island_guard_test_{}", Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let (events, log) = EventBus::memory();

        let mut settings = storage.load_settings();
        settings.apply_patch(PartialAppSettings {
            guard: Some(PartialGuardSettings {
                muted_sources: Some(vec!["营销推送".to_string()]),
                ..Default::default()
            }),
            ..Default::default()
        });
        storage.save_settings(&settings).unwrap();

        let svc = NotificationGuardService::new(storage.clone(), events);

        // 1. Urgent keyword match -> Urgent + emits both received and urgent-alert
        let urgent = svc
            .ingest_message(GuardIngestPayload {
                source: "飞书".to_string(),
                sender: Some("值班SRE".to_string()),
                title: "核心网关告警".to_string(),
                body: "检测到 P0 线上故障，请立即排查".to_string(),
            })
            .unwrap();
        assert_eq!(urgent.priority, GuardMessagePriority::Urgent);
        assert!(urgent.matched_keyword.is_some());
        assert!(!urgent.summary.is_empty());
        assert_eq!(urgent.summary, "核心网关告警");

        // 2. Normal chatter -> Folded
        let folded = svc
            .ingest_message(GuardIngestPayload {
                source: "微信".to_string(),
                sender: Some("午饭群".to_string()),
                title: "今天吃什么".to_string(),
                body: "楼下新开了家面馆".to_string(),
            })
            .unwrap();
        assert_eq!(folded.priority, GuardMessagePriority::Folded);
        assert!(folded.matched_keyword.is_none());
        assert!(!folded.summary.is_empty());
        assert_eq!(folded.summary, "今天吃什么");

        // 3. Muted source overrides urgent keyword -> Forced Folded
        let muted_override = svc
            .ingest_message(GuardIngestPayload {
                source: "营销推送".to_string(),
                sender: None,
                title: "紧急大促！".to_string(),
                body: "老板发券了".to_string(),
            })
            .unwrap();
        assert_eq!(muted_override.priority, GuardMessagePriority::Folded);
        assert!(muted_override.matched_keyword.is_none());

        // Verify emitted events
        let evs = log.lock().unwrap();
        let received_count = evs
            .iter()
            .filter(|(n, _)| n == EVENT_GUARD_MESSAGE_RECEIVED)
            .count();
        let urgent_count = evs
            .iter()
            .filter(|(n, _)| n == EVENT_GUARD_URGENT_ALERT)
            .count();
        assert_eq!(received_count, 3);
        assert_eq!(urgent_count, 1);
        drop(evs);

        // Verify daily stats aggregation
        storage.record_skill_run("builtin.text.polish").unwrap();
        let stats = storage.get_daily_stats(today_start_millis()).unwrap();
        assert_eq!(stats.urgent_alerts_today, 1);
        assert_eq!(stats.folded_messages_today, 2);
        assert_eq!(stats.skill_runs_today, 1);

        // Mark read & clear read-only
        svc.mark_read(Some(std::slice::from_ref(&folded.id)), false)
            .unwrap();
        svc.clear_messages(true).unwrap();
        let remaining = svc.list_messages(None, false, Some(20)).unwrap();
        assert_eq!(remaining.len(), 2);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn guard_disabled_passes_through_and_empty_summary_returns_error() {
        let dir = std::env::temp_dir().join(format!("island_guard_dis_{}", Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let (events, _log) = EventBus::memory();

        let mut settings = storage.load_settings();
        settings.apply_patch(PartialAppSettings {
            guard: Some(PartialGuardSettings {
                enabled: Some(false),
                ..Default::default()
            }),
            ..Default::default()
        });
        storage.save_settings(&settings).unwrap();

        let svc = NotificationGuardService::new(storage, events);
        let msg = svc
            .ingest_message(GuardIngestPayload {
                source: "钉钉".to_string(),
                sender: None,
                title: "普通通知".to_string(),
                body: "不含关键词".to_string(),
            })
            .unwrap();
        assert_eq!(msg.priority, GuardMessagePriority::Urgent);
        assert!(!msg.summary.is_empty());
        assert!(svc.summarize_folded().is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn guard_summarize_folded_from_non_tokio_thread_does_not_panic() {
        let dir = std::env::temp_dir().join(format!("island_guard_nontokio_{}", Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let (events, log) = EventBus::memory();

        let mut settings = storage.load_settings();
        settings.apply_patch(PartialAppSettings {
            llm: Some(crate::models::PartialLlmProviderSettings {
                base_url: Some("http://api.example.com/v1".to_string()),
                ..Default::default()
            }),
            ..Default::default()
        });
        storage.save_settings(&settings).unwrap();

        let svc = NotificationGuardService::new(storage, events);
        let folded = svc
            .ingest_message(GuardIngestPayload {
                source: "微信".to_string(),
                sender: Some("午饭群".to_string()),
                title: "今天吃什么".to_string(),
                body: "楼下新开了家面馆".to_string(),
            })
            .unwrap();
        assert_eq!(folded.priority, GuardMessagePriority::Folded);

        let svc_thread = svc.clone();
        let handle = std::thread::spawn(move || svc_thread.summarize_folded());
        let resp = handle
            .join()
            .expect("worker thread must not panic without Tokio reactor")
            .expect("summarize_folded should return Ok(run_id)");
        assert!(!resp.run_id.is_empty());

        let mut finished = false;
        for _ in 0..80 {
            if let Ok(events) = log.lock() {
                if events.iter().any(|(name, payload)| {
                    name == crate::events::EVENT_GUARD_SUMMARY_PROGRESS
                        && payload["runId"] == resp.run_id
                        && payload["status"] == "failed"
                }) {
                    finished = true;
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        assert!(finished, "spawned guard summary task should emit failed event cleanly");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
