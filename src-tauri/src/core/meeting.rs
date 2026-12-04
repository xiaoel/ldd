use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use candle_core::{Device, IndexOp, Tensor};
use candle_nn::VarBuilder;
use candle_transformers::models::whisper::{self as m, audio, model::Whisper, Config as WhisperConfig};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::SampleFormat;
use futures_util::StreamExt;
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tracing::{debug, info, warn};
use uuid::Uuid;

use crate::core::shelf::ShelfService;
use crate::core::skills::{
    extract_non_stream_text, is_local_endpoint, parse_sse_delta_line, validate_llm_base_url,
};
use crate::core::storage::Storage;
use crate::events::EventBus;
use crate::models::{
    now_millis, MeetingAudioSource, MeetingNote, MeetingNoteStatus, MeetingRecorderState,
    MeetingSummarizeResponse, MeetingSummaryProgress, MeetingTranscriptUpdatedPayload,
    OfflineModelStatus, ShelfItem, SkillExecutionStatus, SttMode,
};

pub const TARGET_SAMPLE_RATE: u32 = 16_000;
const MIN_PAUSE_SPLIT_SECS: usize = 8;
const MIN_PAUSE_SPLIT_SAMPLES: usize = TARGET_SAMPLE_RATE as usize * MIN_PAUSE_SPLIT_SECS;
const PAUSE_WINDOW_SAMPLES: usize = (TARGET_SAMPLE_RATE as usize * 35) / 100; // 0.35s
const CHUNK_DURATION_SECS: usize = 15;
const CHUNK_SAMPLES: usize = TARGET_SAMPLE_RATE as usize * CHUNK_DURATION_SECS;
const COPILOT_PAUSE_SPLIT_SECS: usize = 3;
const COPILOT_PAUSE_SPLIT_SAMPLES: usize = TARGET_SAMPLE_RATE as usize * COPILOT_PAUSE_SPLIT_SECS;
const COPILOT_CHUNK_DURATION_SECS: usize = 6;
const COPILOT_CHUNK_SAMPLES: usize = TARGET_SAMPLE_RATE as usize * COPILOT_CHUNK_DURATION_SECS;
const MIN_FINAL_CHUNK_SAMPLES: usize = TARGET_SAMPLE_RATE as usize / 2; // 0.5s
const SILENCE_RMS_THRESHOLD: f32 = 0.008;
const PAUSE_RMS_THRESHOLD: f32 = 0.012;
const MAX_PROMPT_PREFIX_TOKENS: usize = 64;
const ZH_SIMPLIFIED_PROMPT: &str = "以下是普通话的句子，使用简体中文输出。";

const OFFLINE_MODEL_FILES: &[&str] = &["config.json", "tokenizer.json", "model.safetensors"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OfflineModelSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub size_mb: u64,
    pub hf_repo: &'static str,
}

const OFFLINE_MODEL_SPECS: &[OfflineModelSpec] = &[
    OfflineModelSpec {
        id: "whisper-tiny",
        name: "Whisper Tiny（极速轻量 · ~151MB）",
        size_mb: 151,
        hf_repo: "openai/whisper-tiny",
    },
    OfflineModelSpec {
        id: "whisper-base",
        name: "Whisper Base（均衡推荐 · ~290MB）",
        size_mb: 290,
        hf_repo: "openai/whisper-base",
    },
    OfflineModelSpec {
        id: "whisper-small",
        name: "Whisper Small（中文高精度推荐 · ~967MB）",
        size_mb: 967,
        hf_repo: "openai/whisper-small",
    },
];

pub fn resolve_offline_model_spec(model_id: &str) -> OfflineModelSpec {
    let norm = model_id.trim().to_ascii_lowercase();
    OFFLINE_MODEL_SPECS
        .iter()
        .copied()
        .find(|spec| spec.id == norm)
        .unwrap_or(OFFLINE_MODEL_SPECS[1]) // whisper-base
}

const MEETING_SUMMARY_SYSTEM_PROMPT: &str = "\
你是资深中文会议纪要与行动项提炼专家。请根据用户提供的会议语音转写原文，输出高密度、结构化的 Markdown 会议纪要。\
严格包含以下四个二级标题：\n\
## 会议主题\n\
## 核心结论\n\
## 待办事项\n\
（使用 Markdown 复选框 `- [ ] 事项（负责人/时间节点如有）` 列出可执行任务）\n\
## 关键讨论与风险\n\n\
要求：自动纠正语音识别中的明显同音错字和口语冗余，提炼关键信息，不编造原文未提及的事实。";

#[derive(Clone)]
pub struct MeetingService {
    storage: Storage,
    shelf: ShelfService,
    events: EventBus,
    http: reqwest::Client,
    recorder: Arc<Mutex<RecorderRuntime>>,
    download_state: Arc<Mutex<DownloadRuntime>>,
    local_engine: Arc<Mutex<Option<LocalWhisperEngine>>>,
}

struct RecorderRuntime {
    active_note_id: Option<String>,
    is_recording: bool,
    is_paused: bool,
    elapsed_sec: u64,
    audio_level: f32,
    audio_source: MeetingAudioSource,
    stt_mode: SttMode,
    live_transcript: String,
    status_text: Option<String>,
    stop_flag: Option<Arc<AtomicBool>>,
    pause_flag: Option<Arc<AtomicBool>>,
    capture_thread: Option<std::thread::JoinHandle<()>>,
    transcribe_tx: Option<mpsc::UnboundedSender<TranscribeJob>>,
}

impl Default for RecorderRuntime {
    fn default() -> Self {
        Self {
            active_note_id: None,
            is_recording: false,
            is_paused: false,
            elapsed_sec: 0,
            audio_level: 0.0,
            audio_source: MeetingAudioSource::SystemAndMic,
            stt_mode: SttMode::Cloud,
            live_transcript: String::new(),
            status_text: None,
            stop_flag: None,
            pause_flag: None,
            capture_thread: None,
            transcribe_tx: None,
        }
    }
}

impl RecorderRuntime {
    fn snapshot(&self) -> MeetingRecorderState {
        MeetingRecorderState {
            active_note_id: self.active_note_id.clone(),
            is_recording: self.is_recording,
            is_paused: self.is_paused,
            elapsed_sec: self.elapsed_sec,
            audio_level: self.audio_level,
            audio_source: self.audio_source,
            stt_mode: self.stt_mode,
            live_transcript: self.live_transcript.clone(),
            status_text: self.status_text.clone(),
        }
    }
}

#[derive(Default)]
struct DownloadRuntime {
    downloading: bool,
    model_id: Option<String>,
    progress: f64,
    downloaded_bytes: u64,
    total_bytes: u64,
    error: Option<String>,
}

enum TranscribeJob {
    Chunk {
        note_id: String,
        pcm_16k: Vec<f32>,
        stt_mode: SttMode,
    },
    Finish {
        note_id: String,
    },
}

impl MeetingService {
    pub fn new(storage: Storage, shelf: ShelfService, events: EventBus) -> Self {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .timeout(Duration::from_secs(300))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            storage,
            shelf,
            events,
            http,
            recorder: Arc::new(Mutex::new(RecorderRuntime::default())),
            download_state: Arc::new(Mutex::new(DownloadRuntime::default())),
            local_engine: Arc::new(Mutex::new(None)),
        }
    }

    pub fn get_state(&self) -> MeetingRecorderState {
        self.recorder
            .lock()
            .map(|r| r.snapshot())
            .unwrap_or(MeetingRecorderState {
                active_note_id: None,
                is_recording: false,
                is_paused: false,
                elapsed_sec: 0,
                audio_level: 0.0,
                audio_source: MeetingAudioSource::SystemAndMic,
                stt_mode: SttMode::Cloud,
                live_transcript: String::new(),
                status_text: None,
            })
    }

    pub fn start_recording(
        &self,
        title: Option<String>,
        audio_source: Option<MeetingAudioSource>,
        stt_mode: Option<SttMode>,
    ) -> Result<MeetingRecorderState, String> {
        let settings = self.storage.load_settings();
        let resolved_source = audio_source.unwrap_or(settings.stt.audio_source);
        let resolved_mode = stt_mode.unwrap_or(settings.stt.mode);

        let spec = self.active_model_spec();
        if resolved_mode == SttMode::Local && !self.is_offline_model_installed() {
            return Err(format!(
                "本地离线语音模型（{}）尚未下载，请先在设置中下载模型，或切换为云端转写。",
                spec.name
            ));
        }

        {
            let guard = self
                .recorder
                .lock()
                .map_err(|_| "Recorder state lock poisoned".to_string())?;
            if guard.is_recording {
                return Err("已有正在进行的会议录音，请先停止当前录音。".to_string());
            }
        }

        let now = now_millis();
        let note_id = Uuid::new_v4().to_string();
        let resolved_title = title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                format!("会议纪要 {}", chrono::Local::now().format("%m-%d %H:%M"))
            });

        let note = MeetingNote {
            id: note_id.clone(),
            title: resolved_title,
            audio_source: resolved_source,
            stt_mode: resolved_mode,
            duration_sec: 0,
            transcript: String::new(),
            summary_markdown: String::new(),
            status: MeetingNoteStatus::Recording,
            error: None,
            created_at: now,
            updated_at: now,
        };
        self.storage.upsert_meeting_note(&note)?;

        let (tx, rx) = mpsc::unbounded_channel::<TranscribeJob>();
        let stop_flag = Arc::new(AtomicBool::new(false));
        let pause_flag = Arc::new(AtomicBool::new(false));

        // Spawn background transcription worker
        let svc_worker = self.clone();
        tauri::async_runtime::spawn(async move {
            svc_worker.run_transcribe_worker(rx).await;
        });

        // Start dedicated OS audio capture thread
        let (startup_tx, startup_rx) = std::sync::mpsc::sync_channel::<Result<String, String>>(1);
        let stop_for_thread = Arc::clone(&stop_flag);
        let pause_for_thread = Arc::clone(&pause_flag);
        let tx_for_thread = tx.clone();
        let note_id_for_thread = note_id.clone();
        let recorder_for_thread = Arc::clone(&self.recorder);
        let events_for_thread = self.events.clone();

        let thread_handle = std::thread::Builder::new()
            .name("island-meeting-audio".to_string())
            .spawn(move || {
                run_audio_capture_loop(
                    note_id_for_thread,
                    resolved_source,
                    resolved_mode,
                    stop_for_thread,
                    pause_for_thread,
                    tx_for_thread,
                    recorder_for_thread,
                    events_for_thread,
                    startup_tx,
                );
            })
            .map_err(|e| format!("无法启动录音采集线程: {e}"))?;

        let status_text = match startup_rx.recv_timeout(Duration::from_secs(5)) {
            Ok(Ok(status)) => status,
            Ok(Err(err)) => {
                stop_flag.store(true, Ordering::SeqCst);
                let _ = thread_handle.join();
                let mut failed_note = note;
                failed_note.status = MeetingNoteStatus::Failed;
                failed_note.error = Some(err.clone());
                failed_note.updated_at = now_millis();
                let _ = self.storage.upsert_meeting_note(&failed_note);
                return Err(err);
            }
            Err(_) => {
                stop_flag.store(true, Ordering::SeqCst);
                return Err("音频设备初始化超时，请检查麦克风权限或音频设备连接".to_string());
            }
        };

        let snapshot = {
            let mut guard = self
                .recorder
                .lock()
                .map_err(|_| "Recorder state lock poisoned".to_string())?;
            guard.active_note_id = Some(note_id);
            guard.is_recording = true;
            guard.is_paused = false;
            guard.elapsed_sec = 0;
            guard.audio_level = 0.0;
            guard.audio_source = resolved_source;
            guard.stt_mode = resolved_mode;
            guard.live_transcript.clear();
            guard.status_text = Some(status_text);
            guard.stop_flag = Some(stop_flag);
            guard.pause_flag = Some(pause_flag);
            guard.capture_thread = Some(thread_handle);
            guard.transcribe_tx = Some(tx);
            guard.snapshot()
        };

        self.events.emit_meeting_state_updated(snapshot.clone());
        Ok(snapshot)
    }

    pub fn pause_recording(&self, paused: bool) -> Result<MeetingRecorderState, String> {
        let snapshot = {
            let mut guard = self
                .recorder
                .lock()
                .map_err(|_| "Recorder state lock poisoned".to_string())?;
            if !guard.is_recording {
                return Err("当前没有正在进行的录音".to_string());
            }
            guard.is_paused = paused;
            if let Some(flag) = &guard.pause_flag {
                flag.store(paused, Ordering::SeqCst);
            }
            if paused {
                guard.audio_level = 0.0;
            }
            guard.snapshot()
        };

        self.events.emit_meeting_state_updated(snapshot.clone());
        Ok(snapshot)
    }

    pub fn stop_recording(&self) -> Result<MeetingNote, String> {
        let (note_id, elapsed_sec, stop_flag, capture_thread, transcribe_tx) = {
            let mut guard = self
                .recorder
                .lock()
                .map_err(|_| "Recorder state lock poisoned".to_string())?;
            if !guard.is_recording {
                return Err("当前没有正在进行的录音".to_string());
            }
            let note_id = guard
                .active_note_id
                .clone()
                .ok_or_else(|| "缺少当前会议记录 ID".to_string())?;
            let elapsed = guard.elapsed_sec;
            let stop_flag = guard.stop_flag.take();
            let capture_thread = guard.capture_thread.take();
            let transcribe_tx = guard.transcribe_tx.take();
            guard.pause_flag = None;
            guard.is_recording = false;
            guard.is_paused = false;
            guard.audio_level = 0.0;
            guard.status_text = Some("正在完成尾部音频转写与 AI 纪要生成…".to_string());
            (note_id, elapsed, stop_flag, capture_thread, transcribe_tx)
        };

        if let Some(flag) = stop_flag {
            flag.store(true, Ordering::SeqCst);
        }
        if let Some(handle) = capture_thread {
            let _ = handle.join();
        }
        if let Some(tx) = transcribe_tx {
            let _ = tx.send(TranscribeJob::Finish {
                note_id: note_id.clone(),
            });
        }

        let mut note = self
            .storage
            .get_meeting_note_by_id(&note_id)?
            .ok_or_else(|| format!("Meeting note '{note_id}' not found"))?;
        note.duration_sec = elapsed_sec;
        note.status = MeetingNoteStatus::Transcribing;
        note.updated_at = now_millis();
        self.storage.upsert_meeting_note(&note)?;

        let idle_state = {
            let mut guard = self
                .recorder
                .lock()
                .map_err(|_| "Recorder state lock poisoned".to_string())?;
            guard.active_note_id = None;
            guard.elapsed_sec = 0;
            guard.audio_level = 0.0;
            guard.status_text = None;
            guard.snapshot()
        };
        self.events.emit_meeting_state_updated(idle_state);

        Ok(note)
    }

    pub fn list_notes(
        &self,
        query: Option<&str>,
        limit: Option<usize>,
    ) -> Result<Vec<MeetingNote>, String> {
        self.storage
            .list_meeting_notes(query, limit.unwrap_or(50))
    }

    pub fn get_note(&self, id: &str) -> Result<Option<MeetingNote>, String> {
        self.storage.get_meeting_note_by_id(id)
    }

    pub fn delete_note(&self, id: &str) -> Result<(), String> {
        self.storage.delete_meeting_note(id)
    }

    pub fn summarize_note(&self, id: &str) -> Result<MeetingSummarizeResponse, String> {
        let note = self
            .storage
            .get_meeting_note_by_id(id)?
            .ok_or_else(|| format!("未找到会议记录 '{id}'"))?;

        if note.transcript.trim().is_empty() {
            return Err("会议转写内容为空，暂无法生成 AI 纪要".to_string());
        }

        let note_id = note.id.clone();
        let service = self.clone();
        let note_id_bg = note_id.clone();
        tauri::async_runtime::spawn(async move {
            service.run_summary_task(note_id_bg).await;
        });

        Ok(MeetingSummarizeResponse { note_id })
    }

    pub fn export_to_shelf(&self, id: &str) -> Result<ShelfItem, String> {
        let note = self
            .storage
            .get_meeting_note_by_id(id)?
            .ok_or_else(|| format!("未找到会议记录 '{id}'"))?;

        let mins = note.duration_sec / 60;
        let secs = note.duration_sec % 60;
        let mut md = String::new();
        md.push_str(&format!("# {}\n\n", note.title));
        md.push_str(&format!(
            "- 时长：{:02}:{:02}\n- 转写引擎：{}\n\n",
            mins,
            secs,
            match note.stt_mode {
                SttMode::Cloud => "云端 Whisper",
                SttMode::Local => "本地离线 Whisper",
            }
        ));

        if !note.summary_markdown.trim().is_empty() {
            md.push_str("## AI 会议纪要\n\n");
            md.push_str(note.summary_markdown.trim());
            md.push_str("\n\n");
        }
        if !note.transcript.trim().is_empty() {
            md.push_str("## 完整语音转写\n\n");
            md.push_str(note.transcript.trim());
            md.push('\n');
        }

        self.shelf.create_generated_text_artifact(&note.title, &md)
    }

    // ------------------------------------------------------------------------
    // Offline Model Management (Whisper Tiny / Base / Small)
    // ------------------------------------------------------------------------

    pub fn active_model_spec(&self) -> OfflineModelSpec {
        let model_id = self.storage.load_settings().stt.local_model_id;
        resolve_offline_model_spec(&model_id)
    }

    pub fn offline_model_dir(&self) -> PathBuf {
        let spec = self.active_model_spec();
        self.storage.models_dir().join(spec.id)
    }

    pub fn is_offline_model_installed(&self) -> bool {
        is_model_dir_complete(&self.offline_model_dir())
    }

    pub fn get_offline_model_status(&self) -> OfflineModelStatus {
        let spec = self.active_model_spec();
        let dir = self.storage.models_dir().join(spec.id);
        let installed = is_model_dir_complete(&dir);
        let rt = self.download_state.lock().ok();
        let (downloading, progress, downloaded_bytes, total_bytes, error) = match rt {
            Some(g) => {
                let same_model = g.model_id.as_deref() == Some(spec.id);
                if g.downloading && same_model {
                    (
                        true,
                        g.progress,
                        g.downloaded_bytes,
                        g.total_bytes,
                        g.error.clone(),
                    )
                } else if g.downloading {
                    (false, if installed { 100.0 } else { 0.0 }, 0, 0, None)
                } else {
                    (
                        false,
                        if installed { 100.0 } else { g.progress },
                        if installed { g.downloaded_bytes } else { 0 },
                        if installed { g.total_bytes } else { 0 },
                        if same_model { g.error.clone() } else { None },
                    )
                }
            }
            None => (false, if installed { 100.0 } else { 0.0 }, 0, 0, None),
        };

        OfflineModelStatus {
            model_id: spec.id.to_string(),
            name: spec.name.to_string(),
            size_mb: spec.size_mb,
            installed,
            downloading,
            progress,
            downloaded_bytes,
            total_bytes,
            error,
            path: if installed {
                Some(dir.to_string_lossy().to_string())
            } else {
                None
            },
        }
    }

    pub fn download_offline_model(&self) -> Result<OfflineModelStatus, String> {
        let spec = self.active_model_spec();
        if self.is_offline_model_installed() {
            let status = self.get_offline_model_status();
            self.events
                .emit_meeting_model_download_progress(status.clone());
            return Ok(status);
        }

        {
            let mut guard = self
                .download_state
                .lock()
                .map_err(|_| "Download state lock poisoned".to_string())?;
            if guard.downloading {
                if guard.model_id.as_deref() == Some(spec.id) {
                    return Ok(OfflineModelStatus {
                        model_id: spec.id.to_string(),
                        name: spec.name.to_string(),
                        size_mb: spec.size_mb,
                        installed: false,
                        downloading: true,
                        progress: guard.progress,
                        downloaded_bytes: guard.downloaded_bytes,
                        total_bytes: guard.total_bytes,
                        error: None,
                        path: None,
                    });
                }
                return Err("另一个离线模型正在下载中，请等待完成".to_string());
            }
            guard.downloading = true;
            guard.model_id = Some(spec.id.to_string());
            guard.progress = 0.0;
            guard.downloaded_bytes = 0;
            guard.total_bytes = spec.size_mb * 1024 * 1024;
            guard.error = None;
        }

        let initial_status = self.get_offline_model_status();
        self.events
            .emit_meeting_model_download_progress(initial_status.clone());

        let service = self.clone();
        tauri::async_runtime::spawn(async move {
            service.run_offline_model_download(spec).await;
        });

        Ok(initial_status)
    }

    pub fn delete_offline_model(&self) -> Result<OfflineModelStatus, String> {
        if let Ok(guard) = self.download_state.lock() {
            if guard.downloading {
                return Err("模型正在下载中，请等待下载完成后再删除".to_string());
            }
        }
        let spec = self.active_model_spec();
        if let Ok(mut engine) = self.local_engine.lock() {
            if engine.as_ref().is_some_and(|e| e.loaded_model_id == spec.id) {
                *engine = None;
            }
        }
        let dir = self.storage.models_dir().join(spec.id);
        if dir.exists() {
            std::fs::remove_dir_all(&dir)
                .map_err(|e| format!("删除离线模型目录失败: {e}"))?;
        }
        if let Ok(mut guard) = self.download_state.lock() {
            *guard = DownloadRuntime::default();
        }
        let status = self.get_offline_model_status();
        self.events
            .emit_meeting_model_download_progress(status.clone());
        Ok(status)
    }

    async fn run_offline_model_download(&self, spec: OfflineModelSpec) {
        let model_dir = self.storage.models_dir().join(spec.id);
        if let Err(err) = std::fs::create_dir_all(&model_dir) {
            self.finish_download_error(&format!("无法创建模型存储目录: {err}"));
            return;
        }

        let expected_total: u64 = spec.size_mb * 1024 * 1024;
        let mut cumulative_downloaded: u64 = 0;
        let mut estimated_total: u64 = expected_total;

        let mirrors = [
            format!("https://hf-mirror.com/{}/resolve/main", spec.hf_repo),
            format!("https://huggingface.co/{}/resolve/main", spec.hf_repo),
        ];

        for file_name in OFFLINE_MODEL_FILES {
            let final_path = model_dir.join(file_name);
            if final_path.is_file()
                && std::fs::metadata(&final_path)
                    .map(|m| m.len() > 0)
                    .unwrap_or(false)
            {
                let len = std::fs::metadata(&final_path).map(|m| m.len()).unwrap_or(0);
                cumulative_downloaded = cumulative_downloaded.saturating_add(len);
                continue;
            }

            let part_path = model_dir.join(format!("{file_name}.part"));
            let mut last_err = String::new();
            let mut succeeded = false;

            for base_url in &mirrors {
                let url = format!("{base_url}/{file_name}");
                info!(model = spec.id, url = %url, "Downloading offline Whisper model file");

                match self
                    .download_single_file(
                        &url,
                        &part_path,
                        &final_path,
                        cumulative_downloaded,
                        &mut estimated_total,
                    )
                    .await
                {
                    Ok(bytes) => {
                        cumulative_downloaded = cumulative_downloaded.saturating_add(bytes);
                        succeeded = true;
                        break;
                    }
                    Err(err) => {
                        warn!(url = %url, error = %err, "Mirror download failed, trying fallback");
                        let _ = std::fs::remove_file(&part_path);
                        last_err = err;
                    }
                }
            }

            if !succeeded {
                self.finish_download_error(&format!(
                    "离线模型文件 {file_name} 下载失败: {last_err}"
                ));
                return;
            }
        }

        if let Ok(mut guard) = self.download_state.lock() {
            guard.downloading = false;
            guard.progress = 100.0;
            guard.downloaded_bytes = cumulative_downloaded;
            guard.total_bytes = cumulative_downloaded.max(estimated_total);
            guard.error = None;
        }
        self.events
            .emit_meeting_model_download_progress(self.get_offline_model_status());
    }

    async fn download_single_file(
        &self,
        url: &str,
        part_path: &Path,
        final_path: &Path,
        base_downloaded: u64,
        estimated_total: &mut u64,
    ) -> Result<u64, String> {
        let resp = self
            .http
            .get(url)
            .send()
            .await
            .map_err(|e| format!("网络请求失败: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("HTTP {}", resp.status()));
        }

        if let Some(cl) = resp
            .content_length()
            .filter(|_| url.ends_with("model.safetensors"))
        {
            *estimated_total = base_downloaded.saturating_add(cl);
        }

        let mut file = std::fs::File::create(part_path)
            .map_err(|e| format!("创建临时文件失败: {e}"))?;
        let mut stream = resp.bytes_stream();
        let mut file_bytes: u64 = 0;
        let mut last_emit = Instant::now();

        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res.map_err(|e| format!("流式下载中断: {e}"))?;
            file.write_all(&chunk)
                .map_err(|e| format!("写入模型文件失败: {e}"))?;
            file_bytes = file_bytes.saturating_add(chunk.len() as u64);

            if last_emit.elapsed() >= Duration::from_millis(200) {
                last_emit = Instant::now();
                let total_dl = base_downloaded.saturating_add(file_bytes);
                let total = (*estimated_total).max(total_dl).max(1);
                let pct = ((total_dl as f64 / total as f64) * 100.0).clamp(0.0, 99.5);
                if let Ok(mut guard) = self.download_state.lock() {
                    guard.downloaded_bytes = total_dl;
                    guard.total_bytes = total;
                    guard.progress = (pct * 10.0).round() / 10.0;
                }
                self.events
                    .emit_meeting_model_download_progress(self.get_offline_model_status());
            }
        }

        file.flush()
            .map_err(|e| format!("刷新模型文件失败: {e}"))?;
        drop(file);

        if final_path.exists() {
            let _ = std::fs::remove_file(final_path);
        }
        std::fs::rename(part_path, final_path)
            .map_err(|e| format!("重命名模型文件失败: {e}"))?;
        Ok(file_bytes)
    }

    fn finish_download_error(&self, msg: &str) {
        if let Ok(mut guard) = self.download_state.lock() {
            guard.downloading = false;
            guard.error = Some(msg.to_string());
        }
        self.events
            .emit_meeting_model_download_progress(self.get_offline_model_status());
    }

    // ------------------------------------------------------------------------
    // Background Transcription Worker (Cloud Whisper + Pure-Rust Local Whisper)
    // ------------------------------------------------------------------------

    async fn run_transcribe_worker(&self, mut rx: mpsc::UnboundedReceiver<TranscribeJob>) {
        let mut prev_tail_by_note: HashMap<String, String> = HashMap::new();

        while let Some(job) = rx.recv().await {
            match job {
                TranscribeJob::Chunk {
                    note_id,
                    pcm_16k,
                    stt_mode,
                } => {
                    if pcm_16k.len() < MIN_FINAL_CHUNK_SAMPLES {
                        continue;
                    }
                    let rms = compute_rms_level(&pcm_16k);
                    if rms < SILENCE_RMS_THRESHOLD {
                        debug!(note_id = %note_id, rms, "Skipping silent audio chunk");
                        continue;
                    }

                    let prev_context = prev_tail_by_note.get(&note_id).cloned();
                    let res = match stt_mode {
                        SttMode::Cloud => self.transcribe_cloud(&pcm_16k).await,
                        SttMode::Local => self.transcribe_local(pcm_16k, prev_context).await,
                    };

                    match res {
                        Ok(text) => {
                            let cleaned = text.trim().to_string();
                            if cleaned.is_empty() {
                                continue;
                            }
                            prev_tail_by_note
                                .insert(note_id.clone(), take_tail_chars(&cleaned, 120));
                            self.append_transcript_chunk(&note_id, &cleaned);
                        }
                        Err(err) => {
                            warn!(note_id = %note_id, error = %err, "Audio chunk transcription failed");
                            if let Ok(mut guard) = self.recorder.lock() {
                                if guard.active_note_id.as_deref() == Some(note_id.as_str()) {
                                    guard.status_text = Some(format!("转写提示: {err}"));
                                    let snap = guard.snapshot();
                                    drop(guard);
                                    self.events.emit_meeting_state_updated(snap);
                                }
                            }
                        }
                    }
                }
                TranscribeJob::Finish { note_id } => {
                    prev_tail_by_note.remove(&note_id);
                    if let Ok(Some(mut note)) = self.storage.get_meeting_note_by_id(&note_id) {
                        if note.transcript.trim().is_empty() {
                            note.status = MeetingNoteStatus::Completed;
                            note.updated_at = now_millis();
                            let _ = self.storage.upsert_meeting_note(&note);
                        } else {
                            self.run_summary_task(note_id).await;
                        }
                    }
                    break;
                }
            }
        }
    }

    fn append_transcript_chunk(&self, note_id: &str, chunk: &str) {
        let updated_transcript = match self.storage.get_meeting_note_by_id(note_id) {
            Ok(Some(mut note)) => {
                if !note.transcript.is_empty() {
                    note.transcript.push('\n');
                }
                note.transcript.push_str(chunk);
                note.updated_at = now_millis();
                let _ = self.storage.upsert_meeting_note(&note);
                note.transcript
            }
            _ => chunk.to_string(),
        };

        if let Ok(mut guard) = self.recorder.lock() {
            if guard.active_note_id.as_deref() == Some(note_id) {
                guard.live_transcript = updated_transcript.clone();
            }
        }

        self.events
            .emit_meeting_transcript_updated(MeetingTranscriptUpdatedPayload {
                note_id: note_id.to_string(),
                transcript: updated_transcript,
                latest_chunk: chunk.to_string(),
            });
    }

    async fn transcribe_cloud(&self, pcm_16k: &[f32]) -> Result<String, String> {
        let storage_cfg = self.storage.clone();
        let (settings, api_key) = tokio::task::spawn_blocking(move || {
            let settings = storage_cfg.load_settings();
            let stt_key = storage_cfg.get_stt_api_key().ok().flatten();
            let key = stt_key.or_else(|| storage_cfg.get_llm_api_key().ok().flatten());
            (settings, key)
        })
        .await
        .map_err(|e| format!("读取 STT 配置失败: {e}"))?;

        let raw_base = if settings.stt.cloud_base_url.trim().is_empty() {
            settings.llm.base_url.trim()
        } else {
            settings.stt.cloud_base_url.trim()
        };
        let base_url = raw_base.trim_end_matches('/').to_string();
        validate_llm_base_url(&base_url)?;

        if !is_local_endpoint(&base_url) && api_key.is_none() {
            return Err("未配置云端语音转写或 LLM API Key".to_string());
        }

        let wav_bytes = encode_wav_16k_mono(pcm_16k);
        let file_part = reqwest::multipart::Part::bytes(wav_bytes)
            .file_name("meeting_chunk.wav")
            .mime_str("audio/wav")
            .map_err(|e| format!("构造 WAV 表单失败: {e}"))?;

        let model_name = if settings.stt.cloud_model.trim().is_empty() {
            "whisper-1".to_string()
        } else {
            settings.stt.cloud_model.trim().to_string()
        };

        let mut form = reqwest::multipart::Form::new()
            .part("file", file_part)
            .text("model", model_name);

        let lang = settings.stt.language.trim();
        if !lang.is_empty() && !lang.eq_ignore_ascii_case("auto") {
            form = form.text("language", lang.to_string());
        }

        let endpoint = format!("{base_url}/audio/transcriptions");
        let mut req = self.http.post(&endpoint).multipart(form);
        if let Some(key) = api_key {
            req = req.bearer_auth(key);
        }

        let resp = req
            .send()
            .await
            .map_err(|e| format!("云端语音转写请求失败: {e}"))?;
        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            let snippet: String = body.chars().take(180).collect();
            return Err(format!("STT 接口 HTTP {status}: {snippet}"));
        }

        let body_text = resp
            .text()
            .await
            .map_err(|e| format!("读取 STT 响应失败: {e}"))?;
        if let Ok(json_val) = serde_json::from_str::<Value>(&body_text) {
            if let Some(t) = json_val.get("text").and_then(Value::as_str) {
                return Ok(t.trim().to_string());
            }
        }
        Ok(body_text.trim().to_string())
    }

    async fn transcribe_local(
        &self,
        pcm_16k: Vec<f32>,
        prev_context: Option<String>,
    ) -> Result<String, String> {
        let settings = self.storage.load_settings();
        let spec = resolve_offline_model_spec(&settings.stt.local_model_id);
        let model_dir = self.storage.models_dir().join(spec.id);
        if !is_model_dir_complete(&model_dir) {
            return Err(format!("本地 Whisper 模型（{}）未完整安装", spec.name));
        }
        let lang = settings.stt.language;
        let engine_arc = Arc::clone(&self.local_engine);

        tokio::task::spawn_blocking(move || {
            let mut guard = engine_arc
                .lock()
                .map_err(|_| "Local Whisper engine lock poisoned".to_string())?;
            let needs_reload = guard
                .as_ref()
                .is_none_or(|engine| engine.loaded_model_id != spec.id);
            if needs_reload {
                // Release the previous model before loading the new one to cap peak RSS.
                *guard = None;
                let loaded = LocalWhisperEngine::load(spec.id, &model_dir)?;
                *guard = Some(loaded);
            }
            let engine = guard
                .as_mut()
                .ok_or_else(|| "Local Whisper engine unavailable".to_string())?;
            engine.transcribe(&pcm_16k, &lang, prev_context.as_deref())
        })
        .await
        .map_err(|e| format!("本地离线转写任务异常: {e}"))?
    }

    // ------------------------------------------------------------------------
    // AI Meeting Summary Streaming (OpenAI-compatible SSE)
    // ------------------------------------------------------------------------

    async fn run_summary_task(&self, note_id: String) {
        let mut note = match self.storage.get_meeting_note_by_id(&note_id) {
            Ok(Some(n)) => n,
            _ => return,
        };

        note.status = MeetingNoteStatus::Summarizing;
        note.error = None;
        note.updated_at = now_millis();
        let _ = self.storage.upsert_meeting_note(&note);

        self.events
            .emit_meeting_summary_progress(MeetingSummaryProgress {
                note_id: note_id.clone(),
                status: SkillExecutionStatus::Running,
                stream_chunk: None,
                summary_markdown: None,
                error: None,
            });

        let storage_cfg = self.storage.clone();
        let (settings, api_key) = match tokio::task::spawn_blocking(move || {
            let settings = storage_cfg.load_settings();
            let api_key = storage_cfg.get_llm_api_key().ok().flatten();
            (settings, api_key)
        })
        .await
        {
            Ok(res) => res,
            Err(err) => {
                self.fail_summary(&mut note, &format!("读取本地配置失败: {err}"));
                return;
            }
        };

        let base_url = settings.llm.base_url.trim().trim_end_matches('/').to_string();
        if let Err(err) = validate_llm_base_url(&base_url) {
            self.fail_summary(&mut note, &err);
            return;
        }
        if !is_local_endpoint(&base_url) && api_key.is_none() {
            self.fail_summary(
                &mut note,
                "尚未配置 LLM API Key，无法生成会议纪要。转写原文已完整保存。",
            );
            return;
        }

        let user_prompt = format!(
            "【会议标题】{}\n【会议语音转写原文】\n{}",
            note.title, note.transcript
        );
        let payload = json!({
            "model": settings.llm.default_model,
            "messages": [
                { "role": "system", "content": MEETING_SUMMARY_SYSTEM_PROMPT },
                { "role": "user", "content": user_prompt }
            ],
            "stream": true,
            "temperature": 0.3
        });

        let endpoint = format!("{base_url}/chat/completions");
        let mut req = self
            .http
            .post(&endpoint)
            .header("Content-Type", "application/json")
            .json(&payload);
        if let Some(key) = api_key {
            req = req.bearer_auth(key);
        }

        let response = match req.send().await {
            Ok(r) => r,
            Err(err) => {
                self.fail_summary(&mut note, &format!("AI 会议纪要网络请求失败: {err}"));
                return;
            }
        };

        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            let snippet: String = body.chars().take(200).collect();
            self.fail_summary(&mut note, &format!("模型接口 HTTP {status}: {snippet}"));
            return;
        }

        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();

        let summary_text = if content_type.contains("application/json") {
            match response.json::<Value>().await {
                Ok(json_body) => extract_non_stream_text(&json_body).unwrap_or_default(),
                Err(err) => {
                    self.fail_summary(&mut note, &format!("解析模型响应失败: {err}"));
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
                        self.fail_summary(&mut note, &format!("纪要流式接收中断: {err}"));
                        return;
                    }
                };
                line_buffer.push_str(&String::from_utf8_lossy(&bytes));
                while let Some(nl) = line_buffer.find('\n') {
                    let raw_line = line_buffer[..nl].trim().to_string();
                    line_buffer.drain(..=nl);

                    if let Some(delta) = parse_sse_delta_line(&raw_line) {
                        if !delta.is_empty() {
                            acc.push_str(&delta);
                            self.events
                                .emit_meeting_summary_progress(MeetingSummaryProgress {
                                    note_id: note_id.clone(),
                                    status: SkillExecutionStatus::Running,
                                    stream_chunk: Some(delta),
                                    summary_markdown: Some(acc.clone()),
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

        note.summary_markdown = summary_text.clone();
        note.status = MeetingNoteStatus::Completed;
        note.error = None;
        note.updated_at = now_millis();
        let _ = self.storage.upsert_meeting_note(&note);

        self.events
            .emit_meeting_summary_progress(MeetingSummaryProgress {
                note_id,
                status: SkillExecutionStatus::Completed,
                stream_chunk: None,
                summary_markdown: Some(summary_text),
                error: None,
            });
    }

    fn fail_summary(&self, note: &mut MeetingNote, msg: &str) {
        note.status = MeetingNoteStatus::Failed;
        note.error = Some(msg.to_string());
        note.updated_at = now_millis();
        let _ = self.storage.upsert_meeting_note(note);

        self.events
            .emit_meeting_summary_progress(MeetingSummaryProgress {
                note_id: note.id.clone(),
                status: SkillExecutionStatus::Failed,
                stream_chunk: None,
                summary_markdown: None,
                error: Some(msg.to_string()),
            });
    }
}

// ============================================================================
// Cross-Platform Real-Time Audio Capture (cpal)
// ============================================================================

#[allow(clippy::too_many_arguments)]
fn run_audio_capture_loop(
    note_id: String,
    audio_source: MeetingAudioSource,
    stt_mode: SttMode,
    stop_flag: Arc<AtomicBool>,
    pause_flag: Arc<AtomicBool>,
    transcribe_tx: mpsc::UnboundedSender<TranscribeJob>,
    recorder_state: Arc<Mutex<RecorderRuntime>>,
    events: EventBus,
    startup_tx: std::sync::mpsc::SyncSender<Result<String, String>>,
) {
    let host = cpal::default_host();
    let mic_buf: Arc<Mutex<Vec<f32>>> = Arc::new(Mutex::new(Vec::new()));
    let sys_buf: Arc<Mutex<Vec<f32>>> = Arc::new(Mutex::new(Vec::new()));

    let mut active_streams: Vec<cpal::Stream> = Vec::new();
    let mut has_mic = false;

    // 1. Open default microphone stream (skipped in system_only stealth mode)
    if audio_source != MeetingAudioSource::SystemOnly {
        let mic_stream = host
            .default_input_device()
            .and_then(|dev| {
                let cfg = dev.default_input_config().ok()?;
                build_capture_stream(&dev, &cfg, Arc::clone(&mic_buf), Arc::clone(&pause_flag))
                    .ok()
            })
            .filter(|stream| stream.play().is_ok());
        if let Some(stream) = mic_stream {
            active_streams.push(stream);
            has_mic = true;
        }
    }

    // 2. On Windows, open WASAPI loopback stream on default output device when system_and_mic or system_only is requested
    let has_sys = try_open_system_loopback_stream(
        &host,
        audio_source,
        Arc::clone(&sys_buf),
        Arc::clone(&pause_flag),
        &mut active_streams,
    );

    if active_streams.is_empty() {
        let _ = startup_tx.send(Err(
            "未能打开任何音频输入设备，请检查麦克风连接或系统录音权限。".to_string(),
        ));
        return;
    }

    let status_text = build_capture_status_text(audio_source, has_mic, has_sys);
    let _ = startup_tx.send(Ok(status_text));

    let mut pending_chunk: Vec<f32> = Vec::with_capacity(CHUNK_SAMPLES);
    let mut active_recording_ms: u64 = 0;
    let mut last_tick = Instant::now();

    while !stop_flag.load(Ordering::Relaxed) {
        std::thread::sleep(Duration::from_millis(200));
        let now = Instant::now();
        let dt_ms = now.saturating_duration_since(last_tick).as_millis() as u64;
        last_tick = now;

        let paused = pause_flag.load(Ordering::Relaxed);
        let mic_samples = drain_buffer(&mic_buf);
        let sys_samples = drain_buffer(&sys_buf);

        if paused {
            continue;
        }

        active_recording_ms = active_recording_ms.saturating_add(dt_ms);
        let mixed = mix_pcm_streams(&mic_samples, &sys_samples);
        let level = compute_rms_level(&mixed);
        pending_chunk.extend_from_slice(&mixed);

        let state_snapshot = {
            if let Ok(mut guard) = recorder_state.lock() {
                guard.elapsed_sec = active_recording_ms / 1000;
                guard.audio_level = level;
                Some(guard.snapshot())
            } else {
                None
            }
        };
        if let Some(snap) = state_snapshot {
            events.emit_meeting_state_updated(snap);
        }

        if let Some(split_len) = find_chunk_split_len_for_source(&pending_chunk, audio_source) {
            let chunk: Vec<f32> = pending_chunk.drain(..split_len).collect();
            let _ = transcribe_tx.send(TranscribeJob::Chunk {
                note_id: note_id.clone(),
                pcm_16k: chunk,
                stt_mode,
            });
        }
    }

    // Stop streams before draining final tail samples
    drop(active_streams);
    let tail_mic = drain_buffer(&mic_buf);
    let tail_sys = drain_buffer(&sys_buf);
    let tail_mixed = mix_pcm_streams(&tail_mic, &tail_sys);
    pending_chunk.extend_from_slice(&tail_mixed);

    if pending_chunk.len() >= MIN_FINAL_CHUNK_SAMPLES {
        let _ = transcribe_tx.send(TranscribeJob::Chunk {
            note_id,
            pcm_16k: pending_chunk,
            stt_mode,
        });
    }
}

#[cfg(target_os = "windows")]
fn try_open_system_loopback_stream(
    host: &cpal::Host,
    audio_source: MeetingAudioSource,
    sys_buf: Arc<Mutex<Vec<f32>>>,
    pause_flag: Arc<AtomicBool>,
    active_streams: &mut Vec<cpal::Stream>,
) -> bool {
    if !matches!(
        audio_source,
        MeetingAudioSource::SystemAndMic | MeetingAudioSource::SystemOnly
    ) {
        return false;
    }
    let loopback = host
        .default_output_device()
        .and_then(|dev| {
            let cfg = dev.default_output_config().ok()?;
            build_capture_stream(&dev, &cfg, sys_buf, pause_flag).ok()
        })
        .filter(|stream| stream.play().is_ok());
    if let Some(stream) = loopback {
        active_streams.push(stream);
        true
    } else {
        false
    }
}

#[cfg(not(target_os = "windows"))]
fn try_open_system_loopback_stream(
    _host: &cpal::Host,
    _audio_source: MeetingAudioSource,
    _sys_buf: Arc<Mutex<Vec<f32>>>,
    _pause_flag: Arc<AtomicBool>,
    _active_streams: &mut Vec<cpal::Stream>,
) -> bool {
    false
}

fn build_capture_status_text(
    requested: MeetingAudioSource,
    has_mic: bool,
    has_sys: bool,
) -> String {
    match requested {
        MeetingAudioSource::MicOnly => "正在录制：仅麦克风".to_string(),
        MeetingAudioSource::SystemOnly => {
            if has_sys {
                "正在监听：仅对方系统音频（隐形听会模式）".to_string()
            } else {
                "系统回环不可用，请检查输出设备或切换为系统音频 + 麦克风".to_string()
            }
        }
        MeetingAudioSource::SystemAndMic => {
            if has_mic && has_sys {
                "正在录制：系统音频 + 麦克风".to_string()
            } else if has_sys && !has_mic {
                "麦克风不可用，已自动降级为仅系统音频".to_string()
            } else {
                #[cfg(target_os = "macos")]
                {
                    "正在录制默认输入（macOS 录制系统声可将输入切换为 BlackHole 等虚拟回环设备）"
                        .to_string()
                }
                #[cfg(not(target_os = "macos"))]
                {
                    "系统回环不可用，已自动降级为仅麦克风".to_string()
                }
            }
        }
    }
}

fn drain_buffer(buf: &Arc<Mutex<Vec<f32>>>) -> Vec<f32> {
    if let Ok(mut guard) = buf.lock() {
        std::mem::take(&mut *guard)
    } else {
        Vec::new()
    }
}

fn build_capture_stream(
    device: &cpal::Device,
    supported_config: &cpal::SupportedStreamConfig,
    sink: Arc<Mutex<Vec<f32>>>,
    pause_flag: Arc<AtomicBool>,
) -> Result<cpal::Stream, String> {
    let channels = supported_config.channels() as usize;
    let src_rate = supported_config.sample_rate().0;
    let stream_config: cpal::StreamConfig = supported_config.clone().into();
    let err_fn = |err| warn!(error = %err, "cpal audio input stream error");

    match supported_config.sample_format() {
        SampleFormat::F32 => device
            .build_input_stream(
                &stream_config,
                move |data: &[f32], _| {
                    if pause_flag.load(Ordering::Relaxed) {
                        return;
                    }
                    let resampled = downsample_to_16k_mono(data, channels, src_rate);
                    if let Ok(mut guard) = sink.lock() {
                        guard.extend_from_slice(&resampled);
                    }
                },
                err_fn,
                None,
            )
            .map_err(|e| format!("build_input_stream(f32) failed: {e}")),
        SampleFormat::I16 => device
            .build_input_stream(
                &stream_config,
                move |data: &[i16], _| {
                    if pause_flag.load(Ordering::Relaxed) {
                        return;
                    }
                    let f32_data: Vec<f32> = data
                        .iter()
                        .map(|&s| (s as f32) / (i16::MAX as f32))
                        .collect();
                    let resampled = downsample_to_16k_mono(&f32_data, channels, src_rate);
                    if let Ok(mut guard) = sink.lock() {
                        guard.extend_from_slice(&resampled);
                    }
                },
                err_fn,
                None,
            )
            .map_err(|e| format!("build_input_stream(i16) failed: {e}")),
        SampleFormat::U16 => device
            .build_input_stream(
                &stream_config,
                move |data: &[u16], _| {
                    if pause_flag.load(Ordering::Relaxed) {
                        return;
                    }
                    let f32_data: Vec<f32> = data
                        .iter()
                        .map(|&s| ((s as f32) - 32768.0) / 32768.0)
                        .collect();
                    let resampled = downsample_to_16k_mono(&f32_data, channels, src_rate);
                    if let Ok(mut guard) = sink.lock() {
                        guard.extend_from_slice(&resampled);
                    }
                },
                err_fn,
                None,
            )
            .map_err(|e| format!("build_input_stream(u16) failed: {e}")),
        other => Err(format!("Unsupported audio sample format: {other:?}")),
    }
}

// ============================================================================
// Pure-Rust Audio DSP: Downmix, Resample, Mix, RMS, WAV Encoder
// ============================================================================

/// Pause-aware chunk segmentation: prefers splitting during a >=0.35s speech pause
/// once >=8s of audio has accumulated, with a hard 15s cap to bound latency.
#[allow(dead_code)]
pub fn find_chunk_split_len(pending: &[f32]) -> Option<usize> {
    find_chunk_split_len_for_source(pending, MeetingAudioSource::SystemAndMic)
}

/// Source-aware chunk segmentation: uses low-latency 3s/6s thresholds in `SystemOnly`
/// stealth copilot mode and 8s/15s thresholds for standard meeting recording.
pub fn find_chunk_split_len_for_source(
    pending: &[f32],
    audio_source: MeetingAudioSource,
) -> Option<usize> {
    let (max_samples, min_pause_samples) = match audio_source {
        MeetingAudioSource::SystemOnly => (COPILOT_CHUNK_SAMPLES, COPILOT_PAUSE_SPLIT_SAMPLES),
        MeetingAudioSource::SystemAndMic | MeetingAudioSource::MicOnly => {
            (CHUNK_SAMPLES, MIN_PAUSE_SPLIT_SAMPLES)
        }
    };
    if pending.len() >= max_samples {
        return Some(max_samples);
    }
    if pending.len() >= min_pause_samples {
        let tail_start = pending.len().saturating_sub(PAUSE_WINDOW_SAMPLES);
        if compute_rms_level(&pending[tail_start..]) < PAUSE_RMS_THRESHOLD {
            return Some(pending.len());
        }
    }
    None
}

/// Converts interleaved multi-channel PCM at `src_sample_rate` into mono 16kHz `f32` samples.
/// Uses a Blackman-windowed sinc anti-aliasing low-pass filter when downsampling.
pub fn downsample_to_16k_mono(
    interleaved: &[f32],
    channels: usize,
    src_sample_rate: u32,
) -> Vec<f32> {
    if interleaved.is_empty() || channels == 0 || src_sample_rate == 0 {
        return Vec::new();
    }

    let frame_count = interleaved.len() / channels;
    if frame_count == 0 {
        return Vec::new();
    }

    let mut mono = Vec::with_capacity(frame_count);
    let inv_ch = 1.0 / (channels as f32);
    for frame in interleaved.chunks_exact(channels) {
        let sum: f32 = frame.iter().copied().sum();
        mono.push((sum * inv_ch).clamp(-1.0, 1.0));
    }

    if src_sample_rate == TARGET_SAMPLE_RATE {
        return mono;
    }

    let ratio = (src_sample_rate as f64) / (TARGET_SAMPLE_RATE as f64);
    let out_len = ((mono.len() as f64) / ratio).round().max(1.0) as usize;
    let mut out = Vec::with_capacity(out_len);

    if src_sample_rate > TARGET_SAMPLE_RATE {
        // Anti-aliasing low-pass windowed-sinc filter before decimation (e.g. 48kHz -> 16kHz).
        const ZERO_CROSSINGS: f64 = 12.0;
        let fc = 0.45 / ratio;
        let radius = (ZERO_CROSSINGS * ratio).ceil() as isize;
        let max_idx = (mono.len() - 1) as isize;
        let pi = std::f64::consts::PI;

        for i in 0..out_len {
            let src_pos = (i as f64) * ratio;
            let center = src_pos.round() as isize;
            let mut acc = 0.0_f64;
            let mut w_sum = 0.0_f64;

            for k in (center - radius)..=(center + radius) {
                let d = (k as f64) - src_pos;
                let t = d / (radius as f64);
                if t.abs() >= 1.0 {
                    continue;
                }
                let win = 0.42 + 0.5 * (pi * t).cos() + 0.08 * (2.0 * pi * t).cos();
                let u = 2.0 * fc * d;
                let sinc = if u.abs() < 1e-8 {
                    1.0
                } else {
                    (pi * u).sin() / (pi * u)
                };
                let coeff = win * sinc;
                let idx = k.clamp(0, max_idx) as usize;
                acc += (mono[idx] as f64) * coeff;
                w_sum += coeff;
            }

            let sample = if w_sum.abs() > 1e-12 {
                (acc / w_sum) as f32
            } else {
                mono[center.clamp(0, max_idx) as usize]
            };
            out.push(sample.clamp(-1.0, 1.0));
        }
    } else {
        for i in 0..out_len {
            let src_pos = (i as f64) * ratio;
            let idx0 = (src_pos.floor() as usize).min(mono.len() - 1);
            let idx1 = (idx0 + 1).min(mono.len() - 1);
            let frac = (src_pos - (idx0 as f64)) as f32;
            let sample = mono[idx0] * (1.0 - frac) + mono[idx1] * frac;
            out.push(sample.clamp(-1.0, 1.0));
        }
    }

    out
}

/// Mixes two mono PCM streams cleanly with soft-limiting to `[-1.0, 1.0]`.
pub fn mix_pcm_streams(primary: &[f32], secondary: &[f32]) -> Vec<f32> {
    if primary.is_empty() {
        return secondary.to_vec();
    }
    if secondary.is_empty() {
        return primary.to_vec();
    }

    let len = primary.len().max(secondary.len());
    let mut mixed = Vec::with_capacity(len);
    for i in 0..len {
        let a = primary.get(i).copied().unwrap_or(0.0);
        let b = secondary.get(i).copied().unwrap_or(0.0);
        // Sum and soft-clip with tanh when amplitude exceeds 1.0
        let sum = a + b;
        let val = if sum.abs() > 1.0 { sum.tanh() } else { sum };
        mixed.push(val.clamp(-1.0, 1.0));
    }
    mixed
}

/// Computes normalized RMS volume level in `0.0..=1.0`.
pub fn compute_rms_level(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum_sq: f64 = samples
        .iter()
        .map(|&s| {
            let v = s as f64;
            v * v
        })
        .sum();
    let rms = (sum_sq / (samples.len() as f64)).sqrt() as f32;
    (rms * 3.5).clamp(0.0, 1.0)
}

/// Encodes mono 16kHz `f32` PCM samples into a standard 16-bit PCM RIFF/WAVE byte buffer.
pub fn encode_wav_16k_mono(samples: &[f32]) -> Vec<u8> {
    let data_bytes = (samples.len() * 2) as u32;
    let riff_chunk_size = 36u32.saturating_add(data_bytes);
    let byte_rate = TARGET_SAMPLE_RATE * 2; // 16kHz * 1ch * 2 bytes

    let mut out = Vec::with_capacity(44 + samples.len() * 2);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_chunk_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes()); // PCM fmt chunk size
    out.extend_from_slice(&1u16.to_le_bytes()); // AudioFormat = 1 (PCM)
    out.extend_from_slice(&1u16.to_le_bytes()); // NumChannels = 1
    out.extend_from_slice(&TARGET_SAMPLE_RATE.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes()); // BlockAlign
    out.extend_from_slice(&16u16.to_le_bytes()); // BitsPerSample
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());

    for &s in samples {
        let clamped = s.clamp(-1.0, 1.0);
        let i16_val = (clamped * (i16::MAX as f32)).round() as i16;
        out.extend_from_slice(&i16_val.to_le_bytes());
    }
    out
}

pub fn is_model_dir_complete(dir: &Path) -> bool {
    OFFLINE_MODEL_FILES.iter().all(|name| {
        let p = dir.join(name);
        p.is_file() && std::fs::metadata(&p).map(|m| m.len() > 0).unwrap_or(false)
    })
}

// ============================================================================
// Pure-Rust Offline Whisper Inference Engine (Candle + ByteLevel Tokenizer)
// ============================================================================

struct LocalWhisperEngine {
    loaded_model_id: String,
    model: Whisper,
    config: WhisperConfig,
    tokenizer: WhisperTokenizer,
    mel_filters: Vec<f32>,
    device: Device,
}

impl LocalWhisperEngine {
    fn load(model_id: &str, model_dir: &Path) -> Result<Self, String> {
        let config_str = std::fs::read_to_string(model_dir.join("config.json"))
            .map_err(|e| format!("读取 Whisper config.json 失败: {e}"))?;
        let config: WhisperConfig = serde_json::from_str(&config_str)
            .map_err(|e| format!("解析 Whisper config.json 失败: {e}"))?;

        let tokenizer = WhisperTokenizer::from_file(&model_dir.join("tokenizer.json"))?;
        let mel_filters =
            build_slaney_mel_filters(config.num_mel_bins, m::N_FFT, m::SAMPLE_RATE as f64);

        let device = Device::Cpu;
        let weights_path = model_dir.join("model.safetensors");
        // SAFETY: `weights_path` is a verified local safetensors file owned by the app data dir.
        let vb = unsafe {
            VarBuilder::from_mmaped_safetensors(&[weights_path], m::DTYPE, &device)
                .map_err(|e| format!("加载 Whisper safetensors 权重失败: {e}"))?
        };
        let model = Whisper::load(&vb, config.clone())
            .map_err(|e| format!("构建 Whisper 模型失败: {e}"))?;

        Ok(Self {
            loaded_model_id: model_id.to_string(),
            model,
            config,
            tokenizer,
            mel_filters,
            device,
        })
    }

    fn transcribe(
        &mut self,
        pcm_16k: &[f32],
        language: &str,
        prev_context: Option<&str>,
    ) -> Result<String, String> {
        if pcm_16k.is_empty() {
            return Ok(String::new());
        }

        let mel = audio::pcm_to_mel(&self.config, pcm_16k, &self.mel_filters);
        let mel_len = mel.len();
        let n_mels = self.config.num_mel_bins;
        let n_frames = mel_len / n_mels;
        let mel_tensor = Tensor::from_vec(mel, (1, n_mels, n_frames), &self.device)
            .map_err(|e| format!("构造 mel tensor 失败: {e}"))?;

        let mut segments_out = Vec::new();
        let mut rolling_context = prev_context.map(str::to_string);
        let mut seek = 0usize;
        while seek < n_frames {
            let segment_size = usize::min(n_frames - seek, m::N_FRAMES);
            if segment_size < 10 {
                break;
            }
            let mel_seg = mel_tensor
                .narrow(2, seek, segment_size)
                .map_err(|e| format!("切片 mel 频谱失败: {e}"))?;
            let text = self.decode_segment(&mel_seg, language, rolling_context.as_deref())?;
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                rolling_context = Some(take_tail_chars(trimmed, 120));
                segments_out.push(trimmed.to_string());
            }
            seek += segment_size;
        }

        Ok(segments_out.join(" "))
    }

    fn decode_segment(
        &mut self,
        mel_segment: &Tensor,
        language: &str,
        prev_context: Option<&str>,
    ) -> Result<String, String> {
        self.model.reset_kv_cache();
        let audio_features = self
            .model
            .encoder
            .forward(mel_segment, true)
            .map_err(|e| format!("Whisper 编码器前向失败: {e}"))?;

        let eot_token = self
            .tokenizer
            .token_id(m::EOT_TOKEN)
            .ok_or_else(|| "tokenizer 缺少 EOT token".to_string())?;
        let timestamp_begin = self.tokenizer.token_id("<|0.00|>").unwrap_or(u32::MAX);

        let mut tokens =
            build_decoder_prompt_tokens(&self.tokenizer, language, prev_context)?;

        let prompt_len = tokens.len();
        let max_new_tokens = (self.config.max_target_positions / 2).min(224);
        let suppress_set: HashSet<u32> = self.config.suppress_tokens.iter().copied().collect();

        for step in 0..max_new_tokens {
            let tokens_t = Tensor::new(tokens.as_slice(), &self.device)
                .and_then(|t| t.unsqueeze(0))
                .map_err(|e| format!("构造 token tensor 失败: {e}"))?;
            let ys = self
                .model
                .decoder
                .forward(&tokens_t, &audio_features, step == 0)
                .map_err(|e| format!("Whisper 解码器前向失败: {e}"))?;

            let (_, seq_len, _) = ys
                .dims3()
                .map_err(|e| format!("解码器输出维度异常: {e}"))?;
            let logits = self
                .model
                .decoder
                .final_linear(
                    &ys.i((..1, seq_len - 1..))
                        .map_err(|e| format!("提取末步隐藏状态失败: {e}"))?,
                )
                .and_then(|l| l.i(0))
                .and_then(|l| l.i(0))
                .map_err(|e| format!("计算 logits 失败: {e}"))?;

            let mut logits_vec: Vec<f32> = logits
                .to_vec1()
                .map_err(|e| format!("导出 logits 向量失败: {e}"))?;

            // Suppress configured tokens and timestamp tokens
            for (idx, val) in logits_vec.iter_mut().enumerate() {
                let id = idx as u32;
                if suppress_set.contains(&id) || id >= timestamp_begin {
                    *val = f32::NEG_INFINITY;
                }
            }

            let next_token = logits_vec
                .iter()
                .enumerate()
                .max_by(|(_, a), (_, b)| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal))
                .map(|(i, _)| i as u32)
                .unwrap_or(eot_token);

            if next_token == eot_token {
                break;
            }

            // Simple repetition loop guard (identical token repeated 6+ times consecutively)
            if tokens.len() >= prompt_len + 6
                && tokens[tokens.len() - 6..].iter().all(|&t| t == next_token)
            {
                break;
            }

            tokens.push(next_token);
        }

        let raw = self.tokenizer.decode(&tokens[prompt_len..]);
        Ok(strip_prompt_leakage(&raw))
    }
}

fn normalize_whisper_language(language: &str) -> Option<String> {
    let norm = language.trim().to_ascii_lowercase().replace('_', "-");
    if norm.is_empty() || norm == "auto" {
        return None;
    }
    let base = norm.split('-').next().unwrap_or(&norm).trim();
    if base.is_empty() || base == "auto" {
        None
    } else {
        Some(base.to_string())
    }
}

fn build_decoder_prompt_tokens(
    tokenizer: &WhisperTokenizer,
    language: &str,
    prev_context: Option<&str>,
) -> Result<Vec<u32>, String> {
    let sot_token = tokenizer
        .token_id(m::SOT_TOKEN)
        .ok_or_else(|| "tokenizer 缺少 SOT token".to_string())?;
    let transcribe_token = tokenizer
        .token_id(m::TRANSCRIBE_TOKEN)
        .ok_or_else(|| "tokenizer 缺少 transcribe token".to_string())?;
    let no_timestamps_token = tokenizer
        .token_id(m::NO_TIMESTAMPS_TOKEN)
        .ok_or_else(|| "tokenizer 缺少 notimestamps token".to_string())?;

    let lang_norm = normalize_whisper_language(language);
    let lang_id = lang_norm
        .as_deref()
        .and_then(|l| tokenizer.token_id(&format!("<|{l}|>")));

    let base_sot_len = 3 + usize::from(lang_id.is_some());
    let mut tokens = Vec::with_capacity(MAX_PROMPT_PREFIX_TOKENS);

    if let Some(startofprev_id) = tokenizer.token_id("<|startofprev|>") {
        let max_prompt_tokens = MAX_PROMPT_PREFIX_TOKENS.saturating_sub(1 + base_sot_len);
        let mut prompt_ids: Vec<u32> = Vec::new();

        if lang_norm.as_deref() == Some("zh") {
            let zh_ids = tokenizer.encode(ZH_SIMPLIFIED_PROMPT);
            prompt_ids.extend(zh_ids.into_iter().take(max_prompt_tokens));
        }

        if let Some(prev) = prev_context.map(str::trim).filter(|s| !s.is_empty()) {
            let remaining = max_prompt_tokens.saturating_sub(prompt_ids.len());
            if remaining > 0 {
                let prev_ids = tokenizer.encode(prev);
                let start = prev_ids.len().saturating_sub(remaining);
                prompt_ids.extend_from_slice(&prev_ids[start..]);
            }
        }

        if !prompt_ids.is_empty() {
            tokens.push(startofprev_id);
            tokens.extend(prompt_ids);
        }
    }

    tokens.push(sot_token);
    if let Some(lid) = lang_id {
        tokens.push(lid);
    }
    tokens.push(transcribe_token);
    tokens.push(no_timestamps_token);
    Ok(tokens)
}

fn strip_prompt_leakage(text: &str) -> String {
    let mut out = text.trim().to_string();
    for phrase in [
        ZH_SIMPLIFIED_PROMPT,
        "以下是普通话的句子，使用简体中文输出",
        "以下是普通话的句子。",
        "以下是普通话的句子",
        "使用简体中文输出。",
        "使用简体中文输出",
    ] {
        if out.contains(phrase) {
            out = out.replace(phrase, "");
        }
    }
    out.trim_matches(|c: char| c.is_whitespace() || matches!(c, '，' | ',' | '。' | '.'))
        .trim()
        .to_string()
}

fn take_tail_chars(input: &str, max_chars: usize) -> String {
    let total = input.chars().count();
    if total <= max_chars {
        return input.to_string();
    }
    input.chars().skip(total - max_chars).collect()
}

/// Pure-Rust Slaney-normalized mel filterbank identical to librosa/OpenAI Whisper.
pub fn build_slaney_mel_filters(n_mels: usize, n_fft: usize, sample_rate: f64) -> Vec<f32> {
    let f_min = 0.0_f64;
    let f_max = sample_rate / 2.0;
    let f_sp = 200.0 / 3.0;
    let min_log_hz = 1000.0_f64;
    let min_log_mel = (min_log_hz - f_min) / f_sp;
    let logstep = (6.4_f64).ln() / 27.0;

    let hz_to_mel = |f: f64| -> f64 {
        if f >= min_log_hz {
            min_log_mel + (f / min_log_hz).ln() / logstep
        } else {
            (f - f_min) / f_sp
        }
    };
    let mel_to_hz = |mel: f64| -> f64 {
        if mel >= min_log_mel {
            min_log_hz * (logstep * (mel - min_log_mel)).exp()
        } else {
            f_min + f_sp * mel
        }
    };

    let n_freqs = 1 + n_fft / 2;
    let fft_freqs: Vec<f64> = (0..n_freqs)
        .map(|k| (k as f64) * (sample_rate / 2.0) / ((n_freqs - 1) as f64))
        .collect();

    let min_mel = hz_to_mel(f_min);
    let max_mel = hz_to_mel(f_max);
    let n_points = n_mels + 2;
    let mel_f: Vec<f64> = (0..n_points)
        .map(|i| {
            let frac = (i as f64) / ((n_points - 1) as f64);
            mel_to_hz(min_mel + frac * (max_mel - min_mel))
        })
        .collect();

    let mut weights = vec![0.0_f32; n_mels * n_freqs];
    for i in 0..n_mels {
        let f_left = mel_f[i];
        let f_center = mel_f[i + 1];
        let f_right = mel_f[i + 2];
        let enorm = 2.0 / (f_right - f_left);
        for (k, &freq) in fft_freqs.iter().enumerate() {
            let lower = (freq - f_left) / (f_center - f_left);
            let upper = (f_right - freq) / (f_right - f_center);
            let w = lower.min(upper).max(0.0) * enorm;
            weights[i * n_freqs + k] = w as f32;
        }
    }
    weights
}

/// Lightweight 100% pure-Rust Whisper ByteLevel BPE tokenizer parsed from HuggingFace `tokenizer.json`.
struct WhisperTokenizer {
    token_to_id: HashMap<String, u32>,
    id_to_token: HashMap<u32, String>,
    special_ids: HashSet<u32>,
    unicode_to_byte: HashMap<char, u8>,
    byte_to_unicode: HashMap<u8, char>,
    bpe_ranks: HashMap<(String, String), usize>,
}

impl WhisperTokenizer {
    fn from_file(path: &Path) -> Result<Self, String> {
        let raw = std::fs::read_to_string(path)
            .map_err(|e| format!("读取 tokenizer.json 失败: {e}"))?;
        let json: Value =
            serde_json::from_str(&raw).map_err(|e| format!("解析 tokenizer.json 失败: {e}"))?;
        Self::from_json(&json)
    }

    fn from_json(json: &Value) -> Result<Self, String> {
        let mut token_to_id = HashMap::new();
        let mut id_to_token = HashMap::new();
        let mut special_ids = HashSet::new();
        let mut bpe_ranks = HashMap::new();

        if let Some(vocab) = json.pointer("/model/vocab").and_then(Value::as_object) {
            for (tok, id_val) in vocab {
                if let Some(id) = id_val.as_u64() {
                    let id32 = id as u32;
                    token_to_id.insert(tok.clone(), id32);
                    id_to_token.insert(id32, tok.clone());
                }
            }
        }

        if let Some(merges) = json.pointer("/model/merges").and_then(Value::as_array) {
            for (rank, entry) in merges.iter().enumerate() {
                let pair = match entry {
                    Value::String(s) => s
                        .split_once(' ')
                        .map(|(a, b)| (a.to_string(), b.to_string())),
                    Value::Array(arr) if arr.len() == 2 => {
                        match (arr[0].as_str(), arr[1].as_str()) {
                            (Some(a), Some(b)) => Some((a.to_string(), b.to_string())),
                            _ => None,
                        }
                    }
                    _ => None,
                };
                if let Some((a, b)) = pair {
                    bpe_ranks.insert((a, b), rank);
                }
            }
        }

        if let Some(added) = json.get("added_tokens").and_then(Value::as_array) {
            for item in added {
                let Some(id) = item.get("id").and_then(Value::as_u64) else {
                    continue;
                };
                let Some(content) = item.get("content").and_then(Value::as_str) else {
                    continue;
                };
                let id32 = id as u32;
                token_to_id.insert(content.to_string(), id32);
                id_to_token.insert(id32, content.to_string());
                if item
                    .get("special")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
                {
                    special_ids.insert(id32);
                }
            }
        }

        let unicode_to_byte = build_gpt2_unicode_to_byte();
        let byte_to_unicode: HashMap<u8, char> =
            unicode_to_byte.iter().map(|(&ch, &b)| (b, ch)).collect();

        Ok(Self {
            token_to_id,
            id_to_token,
            special_ids,
            unicode_to_byte,
            byte_to_unicode,
            bpe_ranks,
        })
    }

    fn token_id(&self, token: &str) -> Option<u32> {
        self.token_to_id.get(token).copied()
    }

    fn encode(&self, text: &str) -> Vec<u32> {
        if text.is_empty() {
            return Vec::new();
        }
        let mut ids = Vec::new();
        for piece in gpt2_pretokenize(text) {
            for bpe_tok in self.bpe_encode_bytes(piece.as_bytes()) {
                if let Some(&id) = self.token_to_id.get(&bpe_tok) {
                    ids.push(id);
                } else {
                    for ch in bpe_tok.chars() {
                        let mut buf = [0u8; 4];
                        let s = ch.encode_utf8(&mut buf);
                        if let Some(&id) = self.token_to_id.get(s) {
                            ids.push(id);
                        }
                    }
                }
            }
        }
        ids
    }

    fn bpe_encode_bytes(&self, bytes: &[u8]) -> Vec<String> {
        let mut word: Vec<String> = bytes
            .iter()
            .filter_map(|b| self.byte_to_unicode.get(b).map(|ch| ch.to_string()))
            .collect();
        if word.len() <= 1 || self.bpe_ranks.is_empty() {
            return word;
        }

        loop {
            let mut best_rank = usize::MAX;
            let mut best_pair: Option<(String, String)> = None;
            for pair in word.windows(2) {
                if let Some(&rank) = self.bpe_ranks.get(&(pair[0].clone(), pair[1].clone())) {
                    if rank < best_rank {
                        best_rank = rank;
                        best_pair = Some((pair[0].clone(), pair[1].clone()));
                    }
                }
            }

            let Some((first, second)) = best_pair else {
                break;
            };

            let mut next_word = Vec::with_capacity(word.len());
            let mut idx = 0usize;
            while idx < word.len() {
                if idx + 1 < word.len() && word[idx] == first && word[idx + 1] == second {
                    next_word.push(format!("{first}{second}"));
                    idx += 2;
                } else {
                    next_word.push(word[idx].clone());
                    idx += 1;
                }
            }
            word = next_word;
            if word.len() <= 1 {
                break;
            }
        }

        word
    }

    fn decode(&self, ids: &[u32]) -> String {
        let mut bytes: Vec<u8> = Vec::new();
        for &id in ids {
            if self.special_ids.contains(&id) {
                continue;
            }
            if let Some(tok) = self.id_to_token.get(&id) {
                for ch in tok.chars() {
                    if let Some(&b) = self.unicode_to_byte.get(&ch) {
                        bytes.push(b);
                    } else {
                        let mut buf = [0u8; 4];
                        bytes.extend_from_slice(ch.encode_utf8(&mut buf).as_bytes());
                    }
                }
            }
        }
        String::from_utf8_lossy(&bytes).into_owned()
    }
}

fn consume_same_class(rest: &str, start_offset: usize, first_ch: char) -> usize {
    let end = start_offset + first_ch.len_utf8();
    let mode = if first_ch.is_alphabetic() {
        0u8
    } else if first_ch.is_numeric() {
        1u8
    } else {
        2u8
    };
    for (off, ch) in rest[end..].char_indices() {
        let matches = match mode {
            0 => ch.is_alphabetic(),
            1 => ch.is_numeric(),
            _ => !ch.is_whitespace() && !ch.is_alphabetic() && !ch.is_numeric(),
        };
        if !matches {
            return end + off;
        }
    }
    rest.len()
}

fn gpt2_pretokenize(text: &str) -> Vec<&str> {
    let mut pieces = Vec::new();
    let mut i = 0usize;

    while i < text.len() {
        let rest = &text[i..];

        if rest.starts_with('\'') {
            let lower_prefix: String = rest.chars().take(3).flat_map(|c| c.to_lowercase()).collect();
            let matched_len = if lower_prefix.starts_with("'re")
                || lower_prefix.starts_with("'ve")
                || lower_prefix.starts_with("'ll")
            {
                Some(3)
            } else if lower_prefix.starts_with("'s")
                || lower_prefix.starts_with("'t")
                || lower_prefix.starts_with("'m")
                || lower_prefix.starts_with("'d")
            {
                Some(2)
            } else {
                None
            };
            if let Some(len) = matched_len {
                pieces.push(&text[i..i + len]);
                i += len;
                continue;
            }
        }

        let mut chars = rest.char_indices();
        let (_, first_ch) = chars.next().expect("i < text.len()");

        if first_ch == ' ' {
            if let Some((second_offset, second_ch)) = chars.next() {
                if !second_ch.is_whitespace() {
                    let end = consume_same_class(rest, second_offset, second_ch);
                    pieces.push(&text[i..i + end]);
                    i += end;
                    continue;
                }
            }
        }

        if !first_ch.is_whitespace() {
            let end = consume_same_class(rest, 0, first_ch);
            pieces.push(&text[i..i + end]);
            i += end;
            continue;
        }

        let mut ws_end = first_ch.len_utf8();
        let mut prev_ws_start = 0usize;
        let mut prev_ws_char = first_ch;
        let mut followed_by_non_ws = false;
        for (off, ch) in chars {
            if ch.is_whitespace() {
                prev_ws_start = off;
                prev_ws_char = ch;
                ws_end = off + ch.len_utf8();
            } else {
                followed_by_non_ws = true;
                break;
            }
        }
        let emit_end = if followed_by_non_ws && prev_ws_char == ' ' && prev_ws_start > 0 {
            prev_ws_start
        } else {
            ws_end
        };
        pieces.push(&text[i..i + emit_end]);
        i += emit_end;
    }

    pieces
}

fn build_gpt2_unicode_to_byte() -> HashMap<char, u8> {
    let mut bs: Vec<u8> = Vec::with_capacity(256);
    bs.extend(b'!'..=b'~');
    bs.extend(0xA1u8..=0xACu8);
    bs.extend(0xAEu8..=0xFFu8);

    let mut cs: Vec<u32> = bs.iter().map(|&b| b as u32).collect();
    let mut n = 0u32;
    for b in 0u8..=255u8 {
        if !bs.contains(&b) {
            bs.push(b);
            cs.push(256 + n);
            n += 1;
        }
    }

    let mut map = HashMap::with_capacity(256);
    for (b, c) in bs.into_iter().zip(cs) {
        if let Some(ch) = char::from_u32(c) {
            map.insert(ch, b);
        }
    }
    map
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wav_encoder_produces_valid_16k_mono_pcm_header_and_payload() {
        let samples = vec![0.0_f32, 0.5, -0.5, 1.0, -1.0];
        let wav = encode_wav_16k_mono(&samples);
        assert_eq!(wav.len(), 44 + samples.len() * 2);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(&wav[12..16], b"fmt ");
        assert_eq!(u16::from_le_bytes([wav[20], wav[21]]), 1); // PCM
        assert_eq!(u16::from_le_bytes([wav[22], wav[23]]), 1); // Mono
        assert_eq!(
            u32::from_le_bytes([wav[24], wav[25], wav[26], wav[27]]),
            16_000
        );
        assert_eq!(&wav[36..40], b"data");
        assert_eq!(
            u32::from_le_bytes([wav[40], wav[41], wav[42], wav[43]]),
            (samples.len() * 2) as u32
        );
    }

    #[test]
    fn downsamples_stereo_48k_to_mono_16k_and_mixes_cleanly() {
        // 4800 stereo frames at 48kHz = 0.1s -> 1600 mono frames at 16kHz
        let mut stereo = Vec::with_capacity(4800 * 2);
        for _ in 0..4800 {
            stereo.push(0.4);
            stereo.push(0.2);
        }
        let mono = downsample_to_16k_mono(&stereo, 2, 48_000);
        assert_eq!(mono.len(), 1600);
        assert!((mono[100] - 0.3).abs() < 1e-4);

        let mixed = mix_pcm_streams(&[0.6, 0.8], &[0.3, 0.9]);
        assert_eq!(mixed.len(), 2);
        assert!((mixed[0] - 0.9).abs() < 1e-5);
        assert!(mixed[1] <= 1.0 && mixed[1] > 0.9);
    }

    #[test]
    fn meeting_notes_sqlite_persistence_and_offline_model_status() {
        let dir = std::env::temp_dir().join(format!("island_meeting_test_{}", Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let shelf = ShelfService::new(storage.clone());
        let (events, _log) = EventBus::memory();
        let svc = MeetingService::new(storage.clone(), shelf, events);

        // Offline model initially not installed (defaults to whisper-base)
        let status = svc.get_offline_model_status();
        assert_eq!(status.model_id, "whisper-base");
        assert_eq!(status.size_mb, 290);
        assert!(!status.installed);
        assert!(!status.downloading);

        // Simulate installed files
        let mdir = svc.offline_model_dir();
        std::fs::create_dir_all(&mdir).unwrap();
        for f in OFFLINE_MODEL_FILES {
            std::fs::write(mdir.join(f), b"stub").unwrap();
        }
        assert!(svc.get_offline_model_status().installed);

        // Switching settings to whisper-small dynamically resolves its spec & dir
        let mut settings = storage.load_settings();
        settings.stt.local_model_id = "whisper-small".to_string();
        storage.save_settings(&settings).unwrap();
        let small_status = svc.get_offline_model_status();
        assert_eq!(small_status.model_id, "whisper-small");
        assert_eq!(small_status.size_mb, 967);
        assert!(!small_status.installed);

        // Switch back to whisper-base and delete offline model
        settings.stt.local_model_id = "whisper-base".to_string();
        storage.save_settings(&settings).unwrap();
        let after_del = svc.delete_offline_model().unwrap();
        assert!(!after_del.installed);

        // Persist & query meeting note
        let note = MeetingNote {
            id: "note-1".to_string(),
            title: "架构评审会".to_string(),
            audio_source: MeetingAudioSource::SystemAndMic,
            stt_mode: SttMode::Local,
            duration_sec: 125,
            transcript: "确认采用纯 Rust Whisper Tiny 方案".to_string(),
            summary_markdown: "## 核心结论\n- 采用纯 Rust 离线转写".to_string(),
            status: MeetingNoteStatus::Completed,
            error: None,
            created_at: 1000,
            updated_at: 2000,
        };
        storage.upsert_meeting_note(&note).unwrap();

        let listed = svc.list_notes(Some("Whisper"), Some(10)).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, "note-1");

        let exported = svc.export_to_shelf("note-1").unwrap();
        assert_eq!(exported.mime_type, "text/markdown");
        assert!(Path::new(exported.path.as_deref().unwrap()).exists());

        svc.delete_note("note-1").unwrap();
        assert!(svc.get_note("note-1").unwrap().is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn slaney_mel_filters_have_expected_shape_and_non_negative_weights() {
        let filters = build_slaney_mel_filters(80, 400, 16_000.0);
        assert_eq!(filters.len(), 80 * 201);
        assert!(filters.iter().all(|&v| v.is_finite() && v >= 0.0));
        assert!(filters.iter().any(|&v| v > 0.0));
    }

    #[test]
    fn anti_aliasing_resampler_attenuates_above_nyquist_tones() {
        // Generate 0.2s of 14kHz tone sampled at 48kHz (above 16kHz Nyquist = 8kHz).
        // Naive decimation/linear interpolation would alias 14kHz to 2kHz at full amplitude.
        let n_48k = 9600;
        let mut high_freq = Vec::with_capacity(n_48k);
        for i in 0..n_48k {
            let t = (i as f64) / 48_000.0;
            high_freq.push((2.0 * std::f64::consts::PI * 14_000.0 * t).sin() as f32 * 0.8);
        }
        let down_high = downsample_to_16k_mono(&high_freq, 1, 48_000);
        assert_eq!(down_high.len(), 3200);
        // Interior samples (away from edge) must be strongly attenuated.
        let interior_rms = compute_rms_level(&down_high[200..3000]);
        assert!(
            interior_rms < 0.02,
            "14kHz tone should be strongly attenuated, got rms={interior_rms}"
        );

        // A 1kHz speech-band tone at 48kHz must pass cleanly.
        let mut speech_freq = Vec::with_capacity(n_48k);
        for i in 0..n_48k {
            let t = (i as f64) / 48_000.0;
            speech_freq.push((2.0 * std::f64::consts::PI * 1_000.0 * t).sin() as f32 * 0.6);
        }
        let down_speech = downsample_to_16k_mono(&speech_freq, 1, 48_000);
        let speech_rms = compute_rms_level(&down_speech[200..3000]);
        assert!(
            speech_rms > 1.0 - 0.1 && speech_rms <= 1.0 || speech_rms > 0.8,
            "1kHz tone should pass cleanly, got rms={speech_rms}"
        );
    }

    #[test]
    fn tokenizer_bpe_encode_roundtrips_and_builds_bounded_startofprev_prompt() {
        let unicode_to_byte = build_gpt2_unicode_to_byte();
        let byte_to_unicode: HashMap<u8, char> =
            unicode_to_byte.iter().map(|(&ch, &b)| (b, ch)).collect();

        let mut vocab = serde_json::Map::new();
        for b in 0u8..=255u8 {
            let ch = byte_to_unicode[&b].to_string();
            vocab.insert(ch, serde_json::json!(b as u64));
        }
        // Add a merged token for "he" and "llo"
        let h = byte_to_unicode[&b'h'];
        let e = byte_to_unicode[&b'e'];
        let l = byte_to_unicode[&b'l'];
        let o = byte_to_unicode[&b'o'];
        let he = format!("{h}{e}");
        let ll = format!("{l}{l}");
        let llo = format!("{ll}{o}");
        vocab.insert(he.clone(), serde_json::json!(256));
        vocab.insert(ll.clone(), serde_json::json!(257));
        vocab.insert(llo.clone(), serde_json::json!(258));

        let tok_json = serde_json::json!({
            "model": {
                "vocab": vocab,
                "merges": [
                    format!("{h} {e}"),
                    format!("{l} {l}"),
                    format!("{ll} {o}")
                ]
            },
            "added_tokens": [
                { "id": 50258, "content": m::SOT_TOKEN, "special": true },
                { "id": 50260, "content": "<|zh|>", "special": true },
                { "id": 50359, "content": m::TRANSCRIBE_TOKEN, "special": true },
                { "id": 50361, "content": "<|startofprev|>", "special": true },
                { "id": 50363, "content": m::NO_TIMESTAMPS_TOKEN, "special": true }
            ]
        });

        let tok = WhisperTokenizer::from_json(&tok_json).unwrap();
        let encoded_hello = tok.encode("hello");
        assert_eq!(encoded_hello, vec![256, 258]);
        assert_eq!(tok.decode(&encoded_hello), "hello");

        let zh_sample = "你好，测试 Whisper 简体中文！";
        let zh_ids = tok.encode(zh_sample);
        assert!(!zh_ids.is_empty());
        assert_eq!(tok.decode(&zh_ids), zh_sample);

        // Verify language normalization and <= 64 total prompt token cap
        assert_eq!(normalize_whisper_language("zh-CN"), Some("zh".to_string()));
        assert_eq!(normalize_whisper_language("zh_Hans"), Some("zh".to_string()));
        assert_eq!(normalize_whisper_language("auto"), None);

        let long_prev = "这是一段非常长的历史上下文文本，用来测试最大提示词长度限制不会被超过。".repeat(4);
        let prompt = build_decoder_prompt_tokens(&tok, "zh-CN", Some(&long_prev)).unwrap();
        assert!(prompt.len() <= MAX_PROMPT_PREFIX_TOKENS);
        assert_eq!(prompt[0], 50361); // <|startofprev|>
        assert!(prompt.contains(&50260)); // <|zh|>

        assert_eq!(
            strip_prompt_leakage("以下是普通话的句子，使用简体中文输出。今天讨论发布计划"),
            "今天讨论发布计划"
        );
    }

    #[test]
    fn pause_aware_chunk_split_prefers_pause_after_8s_and_caps_at_15s() {
        let seven_sec = vec![0.2_f32; TARGET_SAMPLE_RATE as usize * 7];
        assert_eq!(find_chunk_split_len(&seven_sec), None);

        // 8s of speech + 0.35s silence -> splits at full length
        let mut eight_sec_with_pause = vec![0.2_f32; MIN_PAUSE_SPLIT_SAMPLES];
        eight_sec_with_pause.extend(vec![0.0_f32; PAUSE_WINDOW_SAMPLES]);
        assert_eq!(
            find_chunk_split_len(&eight_sec_with_pause),
            Some(eight_sec_with_pause.len())
        );

        // 9s continuous loud speech -> does not split prematurely
        let nine_sec_loud = vec![0.2_f32; TARGET_SAMPLE_RATE as usize * 9];
        assert_eq!(find_chunk_split_len(&nine_sec_loud), None);

        // >=15s continuous speech -> hard cap split at CHUNK_SAMPLES
        let sixteen_sec_loud = vec![0.2_f32; TARGET_SAMPLE_RATE as usize * 16];
        assert_eq!(
            find_chunk_split_len(&sixteen_sec_loud),
            Some(CHUNK_SAMPLES)
        );
    }

    #[test]
    fn system_only_copilot_chunk_split_is_faster_than_standard() {
        // 2s continuous speech -> neither mode splits
        let two_sec_loud = vec![0.2_f32; TARGET_SAMPLE_RATE as usize * 2];
        assert_eq!(
            find_chunk_split_len_for_source(&two_sec_loud, MeetingAudioSource::SystemOnly),
            None
        );

        // 3s speech + 0.35s silence -> SystemOnly splits, SystemAndMic waits
        let mut three_sec_with_pause = vec![0.2_f32; COPILOT_PAUSE_SPLIT_SAMPLES];
        three_sec_with_pause.extend(vec![0.0_f32; PAUSE_WINDOW_SAMPLES]);
        assert_eq!(
            find_chunk_split_len_for_source(&three_sec_with_pause, MeetingAudioSource::SystemOnly),
            Some(three_sec_with_pause.len())
        );
        assert_eq!(
            find_chunk_split_len_for_source(
                &three_sec_with_pause,
                MeetingAudioSource::SystemAndMic
            ),
            None
        );

        // 4s continuous loud speech -> neither mode splits
        let four_sec_loud = vec![0.2_f32; TARGET_SAMPLE_RATE as usize * 4];
        assert_eq!(
            find_chunk_split_len_for_source(&four_sec_loud, MeetingAudioSource::SystemOnly),
            None
        );

        // 7s continuous loud speech -> SystemOnly caps at 6s, SystemAndMic waits
        let seven_sec_loud = vec![0.2_f32; TARGET_SAMPLE_RATE as usize * 7];
        assert_eq!(
            find_chunk_split_len_for_source(&seven_sec_loud, MeetingAudioSource::SystemOnly),
            Some(COPILOT_CHUNK_SAMPLES)
        );
        assert_eq!(
            find_chunk_split_len_for_source(&seven_sec_loud, MeetingAudioSource::SystemAndMic),
            None
        );
    }
}
