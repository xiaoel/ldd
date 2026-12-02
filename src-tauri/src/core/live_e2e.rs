//! Opt-in real-model end-to-end tests.
//!
//! These tests are `#[ignore]` by default and only run when both env vars are present:
//! - `ISLAND_E2E_LIVE=1`
//! - `ISLAND_E2E_BASE_URL=http://127.0.0.1:18771/v1`
//!
//! The local proxy injects credentials; this module never reads, logs or stores an API key.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use uuid::Uuid;

use crate::core::guard::NotificationGuardService;
use crate::core::skills::SkillService;
use crate::core::storage::Storage;
use crate::events::{
    EventBus, MemoryEventLog, EVENT_GUARD_SUMMARY_PROGRESS, EVENT_SKILL_PROGRESS,
};
use crate::models::{
    now_millis, GuardIngestPayload, GuardMessagePriority, ShelfItem, ShelfItemKind, SkillExecutor,
    SkillExecutorType, SkillManifest, SkillOutputConfig, SkillOutputMode,
};

const MODEL: &str = "deepseek-v4.1-flash-1017";
const EXPECTED_BASE_URL: &str = "http://127.0.0.1:18771/v1";
const POLL_INTERVAL: Duration = Duration::from_millis(100);

fn live_base_url() -> Option<String> {
    if std::env::var("ISLAND_E2E_LIVE").ok().as_deref() != Some("1") {
        return None;
    }
    let base = std::env::var("ISLAND_E2E_BASE_URL").ok()?.trim().to_string();
    if base != EXPECTED_BASE_URL {
        return None;
    }
    Some(base)
}

fn setup_storage(base_url: &str, label: &str) -> (Storage, PathBuf) {
    let dir = std::env::temp_dir().join(format!(
        "island_live_e2e_{label}_{}",
        Uuid::new_v4()
    ));
    let storage = Storage::open_in_memory(dir.clone()).expect("open in-memory storage");

    let mut settings = storage.load_settings();
    settings.llm.base_url = base_url.to_string();
    settings.llm.default_model = MODEL.to_string();
    settings.llm.vision_model = MODEL.to_string();
    storage.save_settings(&settings).expect("save live e2e settings");

    (storage, dir)
}

fn live_skill(id: &str, mode: SkillOutputMode) -> SkillManifest {
    SkillManifest {
        schema: None,
        id: id.to_string(),
        version: "1.0.0".to_string(),
        name: "Live E2E".to_string(),
        icon: "sparkles".to_string(),
        description: "Opt-in live model integration test".to_string(),
        accept_mime: vec!["text/plain".to_string()],
        executor: SkillExecutor {
            executor_type: SkillExecutorType::LlmText,
            model_tier: None,
            model_override: None,
            system_prompt: Some("你是测试助手，严格只回答用户要求的单词。".to_string()),
            user_prompt_template: Some("请只回复：PONG\n输入：{{input}}".to_string()),
            transform_id: None,
            temperature: Some(0.0),
        },
        output: SkillOutputConfig {
            mode,
            auto_copy: None,
            allow_paste_back: None,
        },
        author: None,
        shareable: Some(false),
        builtin: Some(false),
    }
}

fn text_input() -> ShelfItem {
    let preview = "hello island live e2e";
    ShelfItem {
        id: Uuid::new_v4().to_string(),
        kind: ShelfItemKind::Text,
        name: "live-input.txt".to_string(),
        path: None,
        preview_text: Some(preview.to_string()),
        thumb_base64: None,
        mime_type: "text/plain".to_string(),
        size_bytes: preview.len() as u64,
        created_at: now_millis(),
        missing: None,
    }
}

/// Polls the in-memory event log for a terminal (completed/failed) event with matching runId.
async fn wait_for_terminal_event(
    log: &MemoryEventLog,
    event_name: &str,
    run_id: &str,
    timeout: Duration,
) -> serde_json::Value {
    let started = Instant::now();
    loop {
        let found = {
            let guard = log.lock().expect("event log mutex poisoned");
            guard.iter().rev().find_map(|(name, value)| {
                if name != event_name {
                    return None;
                }
                if value.get("runId").and_then(|v| v.as_str()) != Some(run_id) {
                    return None;
                }
                let status = value
                    .get("status")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                if status == "completed" || status == "failed" {
                    Some(value.clone())
                } else {
                    None
                }
            })
        };

        if let Some(value) = found {
            return value;
        }
        if started.elapsed() > timeout {
            panic!("timed out after {timeout:?} waiting for {event_name} (run {run_id})");
        }
        tokio::time::sleep(POLL_INTERVAL).await;
    }
}

fn terminal_parts(value: &serde_json::Value) -> (String, String) {
    let status = value
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let output = value
        .get("outputText")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    (status, output)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore]
async fn live_skill_text_output() {
    let Some(base_url) = live_base_url() else {
        eprintln!("live_e2e skipped: ISLAND_E2E_LIVE / ISLAND_E2E_BASE_URL not set");
        return;
    };

    let (storage, dir) = setup_storage(&base_url, "skill_text");
    let (events, log) = EventBus::memory();
    let service = SkillService::new(storage.clone(), events);
    service
        .upsert_skill(live_skill("custom.live.e2e", SkillOutputMode::TextCard))
        .expect("upsert live skill");

    let started = Instant::now();
    let response = service
        .execute("custom.live.e2e".to_string(), vec![text_input()], None)
        .expect("start live skill run");
    let value = wait_for_terminal_event(
        &log,
        EVENT_SKILL_PROGRESS,
        &response.run_id,
        Duration::from_secs(120),
    )
    .await;
    let elapsed = started.elapsed();

    let (status, output) = terminal_parts(&value);
    assert_eq!(
        status,
        "completed",
        "live skill failed: {}",
        value
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("<no error field>")
    );
    assert!(
        !output.trim().is_empty(),
        "model returned empty content; event={value}"
    );

    eprintln!(
        "[A PASS] run_id={} elapsed={:?} output={:?}",
        response.run_id,
        elapsed,
        output.chars().take(200).collect::<String>()
    );
    drop(service);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore]
async fn live_skill_file_shelf_artifact() {
    let Some(base_url) = live_base_url() else {
        eprintln!("live_e2e skipped: ISLAND_E2E_LIVE / ISLAND_E2E_BASE_URL not set");
        return;
    };

    let (storage, dir) = setup_storage(&base_url, "skill_shelf");
    let (events, log) = EventBus::memory();
    let service = SkillService::new(storage.clone(), events);
    service
        .upsert_skill(live_skill(
            "custom.live.e2e.shelf",
            SkillOutputMode::FileShelf,
        ))
        .expect("upsert live file_shelf skill");

    let started = Instant::now();
    let response = service
        .execute(
            "custom.live.e2e.shelf".to_string(),
            vec![text_input()],
            None,
        )
        .expect("start live file_shelf run");
    let value = wait_for_terminal_event(
        &log,
        EVENT_SKILL_PROGRESS,
        &response.run_id,
        Duration::from_secs(120),
    )
    .await;
    let elapsed = started.elapsed();

    let (status, output) = terminal_parts(&value);
    assert_eq!(
        status,
        "completed",
        "live file_shelf failed: {}",
        value
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("<no error field>")
    );
    assert!(!output.trim().is_empty(), "model returned empty content");

    let files = value
        .get("outputFiles")
        .and_then(|v| v.as_array())
        .expect("completed file_shelf event must carry outputFiles");
    assert!(!files.is_empty(), "outputFiles must not be empty");

    let file = &files[0];
    let name = file
        .get("name")
        .and_then(|v| v.as_str())
        .expect("artifact name");
    let path = PathBuf::from(
        file.get("path")
            .and_then(|v| v.as_str())
            .expect("artifact path"),
    );
    assert!(path.exists(), "artifact file missing: {}", path.display());
    let content = std::fs::read_to_string(&path).expect("read artifact");
    assert_eq!(content, output, "artifact content must equal output_text");

    eprintln!(
        "[B PASS] run_id={} elapsed={:?} name={} bytes={} output={:?}",
        response.run_id,
        elapsed,
        name,
        content.len(),
        output.chars().take(200).collect::<String>()
    );
    drop(service);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore]
async fn live_guard_summary() {
    let Some(base_url) = live_base_url() else {
        eprintln!("live_e2e skipped: ISLAND_E2E_LIVE / ISLAND_E2E_BASE_URL not set");
        return;
    };

    let (storage, dir) = setup_storage(&base_url, "guard_summary");
    let mut settings = storage.load_settings();
    settings.guard.enabled = true;
    storage.save_settings(&settings).expect("enable guard");

    let (events, log) = EventBus::memory();
    let service = NotificationGuardService::new(storage.clone(), events);

    let ingested = service
        .ingest_message(GuardIngestPayload {
            source: "微信".to_string(),
            sender: None,
            title: "午饭群".to_string(),
            body: "今天吃什么".to_string(),
        })
        .expect("ingest folded guard message");
    assert_eq!(ingested.priority, GuardMessagePriority::Folded);

    let started = Instant::now();
    let response = service.summarize_folded().expect("start live guard summary");
    let value = wait_for_terminal_event(
        &log,
        EVENT_GUARD_SUMMARY_PROGRESS,
        &response.run_id,
        Duration::from_secs(150),
    )
    .await;
    let elapsed = started.elapsed();

    let (status, output) = terminal_parts(&value);
    assert_eq!(
        status,
        "completed",
        "live guard summary failed: {}",
        value
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("<no error field>")
    );
    assert!(
        !output.trim().is_empty(),
        "guard summary returned empty content; event={value}"
    );

    eprintln!(
        "[C PASS] run_id={} elapsed={:?} output={:?}",
        response.run_id,
        elapsed,
        output.chars().take(300).collect::<String>()
    );
    drop(service);
    let _ = std::fs::remove_dir_all(&dir);
}
