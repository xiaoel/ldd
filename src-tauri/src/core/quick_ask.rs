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
    QuickAskProgress, QuickAskRequest, QuickAskResponse, SkillExecutionStatus,
};

const QUICK_ASK_SYSTEM_PROMPT: &str = "\
你是 IslandAI 桌面灵动岛里的极速 AI 闪念助手。用户正从正在工作的软件中一键唤起你。\
请用极简、高密度、可直接复制或回填使用的中文（若用户用英文提问则用英文）作答；\
代码或结构化内容直接使用精炼 Markdown，不输出冗长客套话。";

const MAX_CLIPBOARD_CONTEXT_CHARS: usize = 16 * 1024;

#[derive(Clone)]
pub struct QuickAskService {
    storage: Storage,
    events: EventBus,
    http: reqwest::Client,
}

impl QuickAskService {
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
        }
    }

    pub fn execute(&self, request: QuickAskRequest) -> Result<QuickAskResponse, String> {
        let trimmed_prompt = request.prompt.trim().to_string();
        if trimmed_prompt.is_empty() {
            return Err("请输入想问 AI 的问题或指令。".to_string());
        }

        let run_id = Uuid::new_v4().to_string();
        let service = self.clone();
        let run_id_bg = run_id.clone();

        self.events.emit_quick_ask_progress(QuickAskProgress {
            run_id: run_id.clone(),
            status: SkillExecutionStatus::Running,
            stream_chunk: None,
            output_text: None,
            error: None,
        });

        tauri::async_runtime::spawn(async move {
            service.run_task(run_id_bg, trimmed_prompt, request).await;
        });

        Ok(QuickAskResponse { run_id })
    }

    async fn run_task(&self, run_id: String, prompt: String, request: QuickAskRequest) {
        let storage_for_cfg = self.storage.clone();
        let (settings, api_key) = match tokio::task::spawn_blocking(move || {
            let settings = storage_for_cfg.load_settings();
            let api_key = match storage_for_cfg.get_llm_api_key() {
                Ok(Some(k)) => Some(k),
                Ok(None) => None,
                Err(err) => {
                    warn!(error = %err, "Failed to read API key from keyring for quick ask");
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

        let mut user_content = String::new();
        if let Some(app) = request
            .context_app
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            user_content.push_str(&format!("【当前前台软件】{app}\n\n"));
        }

        if request.include_clipboard.unwrap_or(false) {
            if let Some(clip) = request
                .clipboard_text
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let clipped: String = clip.chars().take(MAX_CLIPBOARD_CONTEXT_CHARS).collect();
                user_content.push_str("【剪贴板上下文】\n");
                user_content.push_str(&clipped);
                user_content.push_str("\n\n");
            }
        }
        user_content.push_str("【用户指令】\n");
        user_content.push_str(&prompt);

        let model = settings.llm.default_model.clone();
        let payload = json!({
            "model": model,
            "messages": [
                { "role": "system", "content": QUICK_ASK_SYSTEM_PROMPT },
                { "role": "user", "content": user_content }
            ],
            "stream": true,
            "temperature": 0.4
        });

        let endpoint = format!("{base_url}/chat/completions");
        debug!(run_id = %run_id, model = %model, "Dispatching quick ask request");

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
                self.emit_failure(&run_id, &format!("AI 闪念网络请求失败: {err}"));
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
                    self.emit_failure(&run_id, &format!("解析模型响应失败: {err}"));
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
                            self.events.emit_quick_ask_progress(QuickAskProgress {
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

        self.events.emit_quick_ask_progress(QuickAskProgress {
            run_id,
            status: SkillExecutionStatus::Completed,
            stream_chunk: None,
            output_text: Some(full_text),
            error: None,
        });
    }

    fn emit_failure(&self, run_id: &str, msg: &str) {
        self.events.emit_quick_ask_progress(QuickAskProgress {
            run_id: run_id.to_string(),
            status: SkillExecutionStatus::Failed,
            stream_chunk: None,
            output_text: None,
            error: Some(msg.to_string()),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::EVENT_QUICK_ASK_PROGRESS;
    use crate::models::{PartialAppSettings, PartialLlmProviderSettings};

    #[tokio::test]
    async fn quick_ask_rejects_non_local_http_and_userinfo_spoofing() {
        let dir = std::env::temp_dir().join(format!("island_qa_test_{}", Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let (events, log) = EventBus::memory();
        let svc = QuickAskService::new(storage.clone(), events);

        let mut settings = storage.load_settings();
        settings.apply_patch(PartialAppSettings {
            llm: Some(PartialLlmProviderSettings {
                base_url: Some("http://127.0.0.1@evil.com/v1".to_string()),
                ..Default::default()
            }),
            ..Default::default()
        });
        storage.save_settings(&settings).unwrap();

        let resp = svc
            .execute(QuickAskRequest {
                prompt: "把这段 JSON 转成 TypeScript 接口".to_string(),
                include_clipboard: Some(true),
                clipboard_text: Some("{\"a\":1}".to_string()),
                context_app: Some("Code".to_string()),
            })
            .unwrap();
        assert!(!resp.run_id.is_empty());

        let mut failed_msg = None;
        for _ in 0..40 {
            if let Ok(events) = log.lock() {
                if let Some((_, val)) = events.iter().rev().find(|(name, payload)| {
                    name == EVENT_QUICK_ASK_PROGRESS && payload["status"] == "failed"
                }) {
                    failed_msg = val["error"].as_str().map(str::to_string);
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
        assert!(failed_msg.is_some());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn quick_ask_emits_clear_failure_when_api_key_missing() {
        let dir = std::env::temp_dir().join(format!("island_qa_key_{}", Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let (events, log) = EventBus::memory();
        let svc = QuickAskService::new(storage.clone(), events);

        if !matches!(storage.get_llm_api_key(), Ok(Some(_))) {
            let _ = svc
                .execute(QuickAskRequest {
                    prompt: "解释这个报错".to_string(),
                    include_clipboard: Some(false),
                    clipboard_text: None,
                    context_app: None,
                })
                .unwrap();

            let mut failed_msg = None;
            for _ in 0..40 {
                if let Ok(events) = log.lock() {
                    if let Some((_, val)) = events.iter().rev().find(|(name, payload)| {
                        name == EVENT_QUICK_ASK_PROGRESS && payload["status"] == "failed"
                    }) {
                        failed_msg = val["error"].as_str().map(str::to_string);
                        break;
                    }
                }
                tokio::time::sleep(Duration::from_millis(15)).await;
            }
            let msg = failed_msg.expect("Expected failure event when API key is missing");
            assert!(msg.contains("API Key"));
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn quick_ask_execute_from_non_tokio_thread_does_not_panic() {
        let dir = std::env::temp_dir().join(format!("island_qa_nontokio_{}", Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let (events, log) = EventBus::memory();
        let svc = QuickAskService::new(storage.clone(), events);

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
            svc_thread.execute(QuickAskRequest {
                prompt: "总结这段配置".to_string(),
                include_clipboard: Some(false),
                clipboard_text: None,
                context_app: None,
            })
        });

        let resp = handle
            .join()
            .expect("worker thread must not panic without Tokio reactor")
            .expect("execute should return Ok(run_id)");
        assert!(!resp.run_id.is_empty());

        let mut finished = false;
        for _ in 0..80 {
            if let Ok(events) = log.lock() {
                if events.iter().any(|(name, payload)| {
                    name == EVENT_QUICK_ASK_PROGRESS
                        && payload["runId"] == resp.run_id
                        && payload["status"] == "failed"
                }) {
                    finished = true;
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        assert!(finished, "spawned task should emit failed event cleanly");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
