use std::time::Duration;

use futures_util::StreamExt;
use serde_json::{json, Value};
use tracing::{debug, warn};
use uuid::Uuid;

use crate::core::shelf::ShelfService;
use crate::core::skills::{
    extract_non_stream_text, is_local_endpoint, parse_sse_delta_line, validate_llm_base_url,
};
use crate::core::storage::Storage;
use crate::events::EventBus;
use crate::models::{
    ShelfItem, SkillExecutionStatus, TeleprompterAssistMode, TeleprompterAssistProgress,
    TeleprompterAssistResponse, TeleprompterScriptPayload,
};

const ANSWER_POINTS_SYSTEM_PROMPT: &str = "\
你是用户的隐形会议/面试口播提词教练。用户正对着镜头与人交流，只能在一秒内扫一眼屏幕上方窄条。\
请严格按以下格式输出：\
1. 给出 3 条最核心、极简、口语化、可直接自然念出的回答要点，每条严格不超过 30 个字（用 1. 2. 3. 编号）；\
2. 末尾附 1 句自然收尾过渡语（如“关于这块细节我可以再展开说说。”）；\
3. 严禁长篇大论、严禁解释前缀、严禁多余 Markdown 标题。";

const MEETING_SUMMARY_SYSTEM_PROMPT: &str = "\
你是高效会议纪要整理助手。请根据用户提供的会议/面试对话记录与背景备注，输出结构清晰、可直接归档分享的 Markdown 会议纪要：\
- ## 核心结论\n\
- ## 行动待办（使用 - [ ] 列表）\n\
- ## 风险与后续跟进\n\
语言简洁客观，直击要点，不编造未提及的事实。";

#[derive(Clone)]
pub struct TeleprompterService {
    storage: Storage,
    shelf: ShelfService,
    events: EventBus,
    http: reqwest::Client,
}

impl TeleprompterService {
    pub fn new(storage: Storage, shelf: ShelfService, events: EventBus) -> Self {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(120))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            storage,
            shelf,
            events,
            http,
        }
    }

    pub fn get_script(&self) -> Result<TeleprompterScriptPayload, String> {
        self.storage.load_teleprompter_script()
    }

    pub fn save_script(&self, payload: TeleprompterScriptPayload) -> Result<(), String> {
        self.storage.save_teleprompter_script(&payload)
    }

    pub fn ai_assist(
        &self,
        prompt: String,
        context_notes: Option<String>,
        mode: TeleprompterAssistMode,
    ) -> Result<TeleprompterAssistResponse, String> {
        let trimmed_prompt = prompt.trim().to_string();
        if trimmed_prompt.is_empty() {
            return Err("请输入当前问题或会议记录内容后再发起 AI 助攻。".to_string());
        }

        let run_id = Uuid::new_v4().to_string();
        let service = self.clone();
        let run_id_bg = run_id.clone();

        self.events
            .emit_teleprompter_assist_progress(TeleprompterAssistProgress {
                run_id: run_id.clone(),
                mode,
                status: SkillExecutionStatus::Running,
                stream_chunk: None,
                output_text: None,
                shelf_item: None,
                error: None,
            });

        tauri::async_runtime::spawn(async move {
            service
                .run_assist_task(run_id_bg, trimmed_prompt, context_notes, mode)
                .await;
        });

        Ok(TeleprompterAssistResponse { run_id })
    }

    async fn run_assist_task(
        &self,
        run_id: String,
        prompt: String,
        context_notes: Option<String>,
        mode: TeleprompterAssistMode,
    ) {
        let storage_for_cfg = self.storage.clone();
        let (settings, api_key) = match tokio::task::spawn_blocking(move || {
            let settings = storage_for_cfg.load_settings();
            let api_key = match storage_for_cfg.get_llm_api_key() {
                Ok(Some(k)) => Some(k),
                Ok(None) => None,
                Err(err) => {
                    warn!(error = %err, "Failed to read API key from keyring for teleprompter");
                    None
                }
            };
            (settings, api_key)
        })
        .await
        {
            Ok(res) => res,
            Err(err) => {
                self.emit_failure(&run_id, mode, &format!("读取本地配置失败: {err}"));
                return;
            }
        };

        let base_url = settings.llm.base_url.trim().trim_end_matches('/').to_string();
        if let Err(err) = validate_llm_base_url(&base_url) {
            self.emit_failure(&run_id, mode, &err);
            return;
        }

        let is_local = is_local_endpoint(&base_url);
        if !is_local && api_key.is_none() {
            self.emit_failure(
                &run_id,
                mode,
                "尚未配置 LLM API Key。请前往设置页填入 Key，或切换为本地 Ollama (http://127.0.0.1:11434/v1)。",
            );
            return;
        }

        let (system_prompt, temperature) = match mode {
            TeleprompterAssistMode::AnswerPoints => (ANSWER_POINTS_SYSTEM_PROMPT, 0.5),
            TeleprompterAssistMode::MeetingSummary => (MEETING_SUMMARY_SYSTEM_PROMPT, 0.3),
        };

        let mut user_content = String::new();
        if let Some(notes) = context_notes.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            user_content.push_str("【背景备注】\n");
            user_content.push_str(notes);
            user_content.push_str("\n\n");
        }
        match mode {
            TeleprompterAssistMode::AnswerPoints => {
                user_content.push_str("【对方问题 / 当前话题】\n");
                user_content.push_str(&prompt);
            }
            TeleprompterAssistMode::MeetingSummary => {
                user_content.push_str("【会议要点 / 对话记录】\n");
                user_content.push_str(&prompt);
            }
        }

        let model = settings.llm.default_model.clone();
        let payload = json!({
            "model": model,
            "messages": [
                { "role": "system", "content": system_prompt },
                { "role": "user", "content": user_content }
            ],
            "stream": true,
            "temperature": temperature
        });

        let endpoint = format!("{base_url}/chat/completions");
        debug!(run_id = %run_id, ?mode, model = %model, "Dispatching teleprompter AI assist");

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
                self.emit_failure(&run_id, mode, &format!("AI 助攻网络请求失败: {err}"));
                return;
            }
        };

        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            let snippet = body.chars().take(240).collect::<String>();
            self.emit_failure(
                &run_id,
                mode,
                &format!("模型接口返回错误 HTTP {status}: {snippet}"),
            );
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
                    self.emit_failure(&run_id, mode, &format!("解析模型响应失败: {err}"));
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
                        self.emit_failure(&run_id, mode, &format!("流式接收中断: {err}"));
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
                            self.events.emit_teleprompter_assist_progress(
                                TeleprompterAssistProgress {
                                    run_id: run_id.clone(),
                                    mode,
                                    status: SkillExecutionStatus::Running,
                                    stream_chunk: Some(delta),
                                    output_text: Some(acc.clone()),
                                    shelf_item: None,
                                    error: None,
                                },
                            );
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

        let shelf_item = if mode == TeleprompterAssistMode::MeetingSummary
            && !full_text.trim().is_empty()
        {
            let svc_clone = self.clone();
            let text_clone = full_text.clone();
            tokio::task::spawn_blocking(move || {
                svc_clone.persist_meeting_summary_to_shelf(&text_clone)
            })
            .await
            .ok()
            .flatten()
        } else {
            None
        };

        self.events
            .emit_teleprompter_assist_progress(TeleprompterAssistProgress {
                run_id,
                mode,
                status: SkillExecutionStatus::Completed,
                stream_chunk: None,
                output_text: Some(full_text),
                shelf_item,
                error: None,
            });
    }

    fn persist_meeting_summary_to_shelf(&self, markdown: &str) -> Option<ShelfItem> {
        let cache_dir = self.storage.shelf_cache_dir();
        let timestamp = chrono::Local::now().format("%Y%m%d_%H%M%S");
        let short_id = &Uuid::new_v4().to_string()[..8];
        let file_path = cache_dir.join(format!("Meeting_Summary_{timestamp}_{short_id}.md"));

        if let Err(err) = std::fs::write(&file_path, markdown.as_bytes()) {
            warn!(error = %err, "Failed to write meeting summary markdown to cache");
            return None;
        }

        match self
            .shelf
            .add_items(Some(vec![file_path.to_string_lossy().to_string()]), None)
        {
            Ok(mut items) => items.pop(),
            Err(err) => {
                warn!(error = %err, "Failed to stage meeting summary into AirShelf");
                None
            }
        }
    }

    fn emit_failure(&self, run_id: &str, mode: TeleprompterAssistMode, msg: &str) {
        self.events
            .emit_teleprompter_assist_progress(TeleprompterAssistProgress {
                run_id: run_id.to_string(),
                mode,
                status: SkillExecutionStatus::Failed,
                stream_chunk: None,
                output_text: None,
                shelf_item: None,
                error: Some(msg.to_string()),
            });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::EVENT_TELEPROMPTER_ASSIST_PROGRESS;
    use crate::models::{PartialAppSettings, PartialLlmProviderSettings};

    fn make_service() -> (
        TeleprompterService,
        Storage,
        crate::events::MemoryEventLog,
        std::path::PathBuf,
    ) {
        let dir = std::env::temp_dir().join(format!("island_tp_test_{}", Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let shelf = ShelfService::new(storage.clone());
        let (events, log) = EventBus::memory();
        let svc = TeleprompterService::new(storage.clone(), shelf, events);
        (svc, storage, log, dir)
    }

    #[test]
    fn script_persistence_loads_default_and_roundtrips_updates() {
        let (svc, _storage, _log, dir) = make_service();

        let default_payload = svc.get_script().unwrap();
        assert!(!default_payload.script.trim().is_empty());
        assert!(!default_payload.context_notes.trim().is_empty());

        let updated = TeleprompterScriptPayload {
            script: "第一段测试提词稿\n第二段".to_string(),
            context_notes: "客户背景：SaaS B2B".to_string(),
        };
        svc.save_script(updated.clone()).unwrap();
        assert_eq!(svc.get_script().unwrap(), updated);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn rejects_non_local_http_endpoint_and_emits_failure() {
        let (svc, storage, log, dir) = make_service();

        let mut settings = storage.load_settings();
        settings.apply_patch(PartialAppSettings {
            llm: Some(PartialLlmProviderSettings {
                base_url: Some("http://api.example.com/v1".to_string()),
                ..Default::default()
            }),
            ..Default::default()
        });
        storage.save_settings(&settings).unwrap();

        let resp = svc
            .ai_assist(
                "对方问如何保证数据安全？".to_string(),
                None,
                TeleprompterAssistMode::AnswerPoints,
            )
            .unwrap();
        assert!(!resp.run_id.is_empty());

        let mut failed_msg = None;
        for _ in 0..40 {
            if let Ok(events) = log.lock() {
                if let Some((_, val)) = events.iter().rev().find(|(name, payload)| {
                    name == EVENT_TELEPROMPTER_ASSIST_PROGRESS
                        && payload["status"] == "failed"
                }) {
                    failed_msg = val["error"].as_str().map(str::to_string);
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
        let msg = failed_msg.expect("Expected failed progress event for non-local HTTP URL");
        assert!(msg.contains("https://"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn missing_api_key_for_remote_endpoint_emits_clear_failure() {
        let (svc, storage, log, dir) = make_service();

        // Point to remote HTTPS endpoint with empty keyring check (or test failure path directly)
        let mut settings = storage.load_settings();
        settings.apply_patch(PartialAppSettings {
            llm: Some(PartialLlmProviderSettings {
                base_url: Some("https://api.openai.com/v1".to_string()),
                ..Default::default()
            }),
            ..Default::default()
        });
        storage.save_settings(&settings).unwrap();

        // Only assert missing-key path when host keyring does not have an existing key stored
        if !matches!(storage.get_llm_api_key(), Ok(Some(_))) {
            let _ = svc
                .ai_assist(
                    "如何介绍我们的架构优势？".to_string(),
                    Some("技术面试".to_string()),
                    TeleprompterAssistMode::AnswerPoints,
                )
                .unwrap();

            let mut failed_msg = None;
            for _ in 0..40 {
                if let Ok(events) = log.lock() {
                    if let Some((_, val)) = events.iter().rev().find(|(name, payload)| {
                        name == EVENT_TELEPROMPTER_ASSIST_PROGRESS
                            && payload["status"] == "failed"
                    }) {
                        failed_msg = val["error"].as_str().map(str::to_string);
                        break;
                    }
                }
                tokio::time::sleep(Duration::from_millis(15)).await;
            }
            let msg = failed_msg.expect("Expected failed progress event when API key is missing");
            assert!(msg.contains("API Key"));
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn teleprompter_ai_assist_from_non_tokio_thread_does_not_panic() {
        let (svc, storage, log, dir) = make_service();

        let mut settings = storage.load_settings();
        settings.apply_patch(PartialAppSettings {
            llm: Some(PartialLlmProviderSettings {
                base_url: Some("http://api.example.com/v1".to_string()),
                ..Default::default()
            }),
            ..Default::default()
        });
        storage.save_settings(&settings).unwrap();

        let svc_thread = svc.clone();
        let handle = std::thread::spawn(move || {
            svc_thread.ai_assist(
                "如何介绍项目核心亮点？".to_string(),
                None,
                TeleprompterAssistMode::AnswerPoints,
            )
        });

        let resp = handle
            .join()
            .expect("worker thread must not panic without Tokio reactor")
            .expect("ai_assist should return Ok(run_id)");
        assert!(!resp.run_id.is_empty());

        let mut finished = false;
        for _ in 0..80 {
            if let Ok(events) = log.lock() {
                if events.iter().any(|(name, payload)| {
                    name == EVENT_TELEPROMPTER_ASSIST_PROGRESS
                        && payload["runId"] == resp.run_id
                        && payload["status"] == "failed"
                }) {
                    finished = true;
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        assert!(finished, "spawned assist task should emit failed event cleanly");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
