use std::collections::HashSet;
use std::io::Read;
use std::path::Path;
use std::time::Duration;

use base64::engine::general_purpose::{STANDARD as BASE64_STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use futures_util::StreamExt;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tracing::{debug, warn};
use uuid::Uuid;

use crate::core::shelf::ShelfService;
use crate::core::storage::Storage;
use crate::events::EventBus;
use crate::models::{
    ShelfItem, SkillExecuteResponse, SkillExecutionResult, SkillExecutionStatus, SkillExecutor,
    SkillExecutorType, SkillExportResult, SkillImportResult, SkillManifest, SkillModelTier,
    SkillOutputConfig, SkillOutputMode,
};

const SKILL_SCHEMA_URI: &str = "https://island-ai.local/schemas/skill-v1.json";
const SHARE_CODE_PREFIX: &str = "ISLAND-SKILL-V1:";
const MAX_IMPORT_BYTES: usize = 32 * 1024;
const MAX_TEXT_INPUT_BYTES: usize = 32 * 1024;
const MAX_IMAGE_INPUT_BYTES: u64 = 12 * 1024 * 1024;

const FORBIDDEN_IMPORT_KEYS: &[&str] = &[
    "apikey",
    "api_key",
    "api-key",
    "token",
    "access_token",
    "secret",
    "password",
    "baseurl",
    "base_url",
    "base-url",
    "authorization",
];

#[derive(Clone)]
pub struct SkillService {
    storage: Storage,
    events: EventBus,
    http: reqwest::Client,
    shelf: ShelfService,
}

impl SkillService {
    pub fn new(storage: Storage, events: EventBus) -> Self {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(120))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            shelf: ShelfService::new(storage.clone()),
            storage,
            events,
            http,
        }
    }

    pub fn list(&self, mime_type: Option<&str>) -> Vec<SkillManifest> {
        let mut all = builtin_skills();
        if let Ok(custom) = self.storage.list_custom_skills() {
            for item in custom {
                if !all.iter().any(|existing| existing.id == item.id) {
                    all.push(item);
                }
            }
        }

        match mime_type.map(str::trim).filter(|m| !m.is_empty()) {
            Some(target) => all
                .into_iter()
                .filter(|skill| {
                    skill
                        .accept_mime
                        .iter()
                        .any(|pattern| mime_matches(pattern, target))
                })
                .collect(),
            None => all,
        }
    }

    pub fn find_by_id(&self, skill_id: &str) -> Option<SkillManifest> {
        self.list(None).into_iter().find(|s| s.id == skill_id)
    }

    /// Creates or updates a user custom skill after strict schema & safety validation.
    pub fn upsert_skill(&self, mut manifest: SkillManifest) -> Result<SkillManifest, String> {
        manifest.id = manifest.id.trim().to_string();
        manifest.name = manifest.name.trim().to_string();
        manifest.description = manifest.description.trim().to_string();
        manifest.icon = manifest.icon.trim().to_string();
        if manifest.icon.is_empty() {
            manifest.icon = "sparkles".to_string();
        }
        if manifest.version.trim().is_empty() {
            manifest.version = "1.0.0".to_string();
        }
        manifest.schema = Some(SKILL_SCHEMA_URI.to_string());
        manifest.builtin = Some(false);

        validate_custom_skill_manifest(&manifest, false)?;

        self.storage.upsert_custom_skill(&manifest)?;
        self.events.emit_skills_updated(self.list(None));
        Ok(manifest)
    }

    pub fn delete_skill(&self, skill_id: &str) -> Result<(), String> {
        let trimmed = skill_id.trim();
        if trimmed.to_ascii_lowercase().starts_with("builtin.") {
            return Err("内置官方 Skill 不允许删除".to_string());
        }
        let deleted = self.storage.delete_custom_skill(trimmed)?;
        if !deleted {
            return Err(format!("未找到自定义 Skill '{trimmed}'"));
        }
        self.events.emit_skills_updated(self.list(None));
        Ok(())
    }

    /// Exports any builtin or custom Skill into a sanitized `.island` JSON + verified share code.
    pub fn export_skill_code(&self, skill_id: &str) -> Result<SkillExportResult, String> {
        let skill = self
            .find_by_id(skill_id.trim())
            .ok_or_else(|| format!("未找到 Skill '{skill_id}'"))?;

        // Construct strict allow-list export object (strips `builtin` and any private data).
        let export_obj = json!({
            "$schema": SKILL_SCHEMA_URI,
            "id": skill.id,
            "version": if skill.version.trim().is_empty() { "1.0.0" } else { skill.version.as_str() },
            "name": skill.name,
            "icon": skill.icon,
            "description": skill.description,
            "acceptMime": skill.accept_mime,
            "executor": {
                "type": skill.executor.executor_type,
                "modelTier": skill.executor.model_tier,
                "modelOverride": skill.executor.model_override,
                "systemPrompt": skill.executor.system_prompt,
                "userPromptTemplate": skill.executor.user_prompt_template,
                "temperature": skill.executor.temperature,
            },
            "output": {
                "mode": skill.output.mode,
                "autoCopy": skill.output.auto_copy.unwrap_or(false),
                "allowPasteBack": skill.output.allow_paste_back.unwrap_or(true),
            },
            "author": skill.author.unwrap_or_else(|| "Community".to_string()),
            "shareable": true,
        });

        let compact_json = serde_json::to_string(&export_obj)
            .map_err(|e| format!("序列化 Skill 导出失败: {e}"))?;
        let json_pretty = serde_json::to_string_pretty(&export_obj)
            .map_err(|e| format!("格式化 Skill JSON 失败: {e}"))?;

        let b64 = URL_SAFE_NO_PAD.encode(compact_json.as_bytes());
        let checksum = sha256_hex8(compact_json.as_bytes());
        let share_code = format!("{SHARE_CODE_PREFIX}{b64}.{checksum}");

        Ok(SkillExportResult {
            skill_id: skill.id,
            share_code,
            json_pretty,
        })
    }

    /// Imports a `.island` JSON or `ISLAND-SKILL-V1:<b64>.<checksum8>` share code with strict
    /// checksum, secret-stripping, executor-type, and ID collision protection.
    pub fn import_skill_code(&self, raw: &str) -> Result<SkillImportResult, String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err("请粘贴 .island 配方 JSON 或 ISLAND-SKILL-V1 分享口令".to_string());
        }
        if trimmed.len() > MAX_IMPORT_BYTES {
            return Err("导入内容超过 32KB 安全上限，已拒绝解析".to_string());
        }

        let json_str = if let Some(payload) = trimmed.strip_prefix(SHARE_CODE_PREFIX) {
            let (b64_part, checksum_part) = payload
                .rsplit_once('.')
                .ok_or_else(|| "分享口令格式无效：缺少校验和后缀".to_string())?;
            if checksum_part.len() != 8 || !checksum_part.chars().all(|c| c.is_ascii_hexdigit()) {
                return Err("分享口令校验和格式无效".to_string());
            }
            let decoded = URL_SAFE_NO_PAD
                .decode(b64_part)
                .map_err(|e| format!("分享口令 Base64 解码失败: {e}"))?;
            if decoded.len() > MAX_IMPORT_BYTES {
                return Err("解码后的 Skill 配方超过 32KB 安全上限".to_string());
            }
            let expected = sha256_hex8(&decoded);
            if !expected.eq_ignore_ascii_case(checksum_part) {
                return Err("分享口令校验和不匹配，内容可能被篡改或复制不完整".to_string());
            }
            String::from_utf8(decoded)
                .map_err(|e| format!("分享口令解码内容不是合法 UTF-8 文本: {e}"))?
        } else {
            trimmed.to_string()
        };

        let raw_value: Value = serde_json::from_str(&json_str)
            .map_err(|e| format!("JSON 解析失败，请检查配方格式: {e}"))?;

        if let Some(bad_key) = find_forbidden_key(&raw_value) {
            return Err(format!(
                "安全拦截：导入配方包含禁止的敏感字段 '{bad_key}'，为保护隐私已拒绝导入"
            ));
        }

        let mut manifest: SkillManifest = serde_json::from_value(raw_value)
            .map_err(|e| format!("配方字段不符合 .island v1 规范: {e}"))?;

        manifest.id = manifest.id.trim().to_string();
        manifest.name = manifest.name.trim().to_string();
        manifest.description = manifest.description.trim().to_string();
        manifest.icon = manifest.icon.trim().to_string();
        if manifest.icon.is_empty() {
            manifest.icon = "sparkles".to_string();
        }
        if manifest.version.trim().is_empty() {
            manifest.version = "1.0.0".to_string();
        }
        manifest.schema = Some(SKILL_SCHEMA_URI.to_string());
        manifest.builtin = Some(false);

        let existing_ids: Vec<String> = self.list(None).into_iter().map(|s| s.id).collect();
        let needs_rename = manifest.id.is_empty()
            || manifest.id.to_ascii_lowercase().starts_with("builtin.")
            || !is_valid_skill_id(&manifest.id)
            || existing_ids.iter().any(|id| id == &manifest.id);

        let renamed_from = if needs_rename {
            let orig = manifest.id.clone();
            let slug = make_id_slug(if orig.is_empty() { &manifest.name } else { &orig });
            let suffix = &Uuid::new_v4().to_string()[..6];
            manifest.id = format!("custom.{slug}.{suffix}");
            if orig.is_empty() {
                None
            } else {
                Some(orig)
            }
        } else {
            None
        };

        validate_custom_skill_manifest(&manifest, true)?;

        self.storage.upsert_custom_skill(&manifest)?;
        self.events.emit_skills_updated(self.list(None));

        Ok(SkillImportResult {
            manifest,
            renamed_from,
        })
    }

    /// Validates that any input referencing a local filesystem path actually matches a
    /// staged AirShelf record in SQLite, preventing arbitrary local file exfiltration.
    pub fn validate_inputs(&self, inputs: &[ShelfItem]) -> Result<Vec<ShelfItem>, String> {
        let mut verified = Vec::with_capacity(inputs.len());
        for item in inputs {
            if let Some(req_path) = &item.path {
                let stored = self
                    .storage
                    .get_shelf_item_by_id(&item.id)?
                    .ok_or_else(|| {
                        format!(
                            "拒绝读取未入架文件（item id '{}' 不存在于 AirShelf 队列中）",
                            item.id
                        )
                    })?;

                let stored_path = stored.path.as_deref().ok_or_else(|| {
                    format!("拒绝读取未绑定路径的 AirShelf 条目 '{}'", item.id)
                })?;

                if !paths_refer_to_same_file(req_path, stored_path) {
                    return Err(format!(
                        "拒绝执行：条目 '{}' 的文件路径与 AirShelf 记录不匹配",
                        item.id
                    ));
                }
                verified.push(stored);
            } else {
                verified.push(item.clone());
            }
        }
        Ok(verified)
    }

    pub fn execute(
        &self,
        skill_id: String,
        inputs: Vec<ShelfItem>,
        paste_target_window_id: Option<i64>,
    ) -> Result<SkillExecuteResponse, String> {
        let skill = self
            .find_by_id(&skill_id)
            .ok_or_else(|| format!("Unknown skill id: {skill_id}"))?;

        let verified_inputs = self.validate_inputs(&inputs)?;

        let run_id = Uuid::new_v4().to_string();
        let _ = self.storage.record_skill_run(&skill.id);
        let service = self.clone();
        let run_id_bg = run_id.clone();

        self.events.emit_skill_progress(SkillExecutionResult {
            run_id: run_id.clone(),
            skill_id: skill.id.clone(),
            status: SkillExecutionStatus::Running,
            stream_chunk: None,
            output_text: None,
            output_files: None,
            paste_target_window_id: None,
            error: None,
        });

        tauri::async_runtime::spawn(async move {
            service
                .run_skill_task(run_id_bg, skill, verified_inputs, paste_target_window_id)
                .await;
        });

        Ok(SkillExecuteResponse { run_id })
    }

    async fn run_skill_task(
        &self,
        run_id: String,
        skill: SkillManifest,
        inputs: Vec<ShelfItem>,
        paste_target_window_id: Option<i64>,
    ) {
        if skill.executor.executor_type == SkillExecutorType::LocalTransform {
            self.run_local_transform_task(run_id, skill, inputs, paste_target_window_id)
                .await;
            return;
        }

        let settings = self.storage.load_settings();
        let base_url = settings.llm.base_url.trim().trim_end_matches('/').to_string();
        if let Err(err) = validate_llm_base_url(&base_url) {
            self.emit_failure(&run_id, &skill.id, &err);
            return;
        }

        let is_local = is_local_endpoint(&base_url);
        let api_key = match self.storage.get_llm_api_key() {
            Ok(Some(k)) => Some(k),
            Ok(None) => None,
            Err(err) => {
                warn!(error = %err, "Failed to read API key from keyring");
                None
            }
        };

        if !is_local && api_key.is_none() {
            self.emit_failure(
                &run_id,
                &skill.id,
                "尚未配置 LLM API Key。请点击设置图标填入 OpenAI / DeepSeek / Qwen Key，或将端点切换为本地 Ollama (http://127.0.0.1:11434/v1)。",
            );
            return;
        }

        let model = resolve_model_name(
            &skill,
            &settings.llm.default_model,
            &settings.llm.vision_model,
        );
        let payload = match build_chat_completion_payload(&skill, &model, &inputs) {
            Ok(p) => p,
            Err(err) => {
                self.emit_failure(&run_id, &skill.id, &err);
                return;
            }
        };

        let endpoint = format!("{base_url}/chat/completions");
        debug!(run_id = %run_id, skill_id = %skill.id, model = %model, endpoint = %endpoint, "Dispatching Magic Slot skill");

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
                self.emit_failure(&run_id, &skill.id, &format!("模型请求网络失败: {err}"));
                return;
            }
        };

        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            let snippet = body.chars().take(280).collect::<String>();
            self.emit_failure(
                &run_id,
                &skill.id,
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

        // Handle non-streaming JSON fallback gracefully if a proxy ignores stream=true.
        if content_type.contains("application/json") {
            match response.json::<Value>().await {
                Ok(json_body) => {
                    let text = extract_non_stream_text(&json_body).unwrap_or_default();
                    let output_files = self.generated_output_files(&skill, &text);
                    self.events.emit_skill_progress(SkillExecutionResult {
                        run_id,
                        skill_id: skill.id,
                        status: SkillExecutionStatus::Completed,
                        stream_chunk: None,
                        output_text: Some(text),
                        output_files,
                        paste_target_window_id,
                        error: None,
                    });
                }
                Err(err) => {
                    self.emit_failure(&run_id, &skill.id, &format!("解析模型响应失败: {err}"));
                }
            }
            return;
        }

        let mut full_text = String::new();
        let mut line_buffer = String::new();
        let mut stream = response.bytes_stream();

        while let Some(chunk_res) = stream.next().await {
            let bytes = match chunk_res {
                Ok(b) => b,
                Err(err) => {
                    self.emit_failure(&run_id, &skill.id, &format!("流式接收中断: {err}"));
                    return;
                }
            };

            line_buffer.push_str(&String::from_utf8_lossy(&bytes));
            while let Some(newline_idx) = line_buffer.find('\n') {
                let raw_line = line_buffer[..newline_idx].trim().to_string();
                line_buffer.drain(..=newline_idx);

                if let Some(delta) = parse_sse_delta_line(&raw_line) {
                    if !delta.is_empty() {
                        full_text.push_str(&delta);
                        self.events.emit_skill_progress(SkillExecutionResult {
                            run_id: run_id.clone(),
                            skill_id: skill.id.clone(),
                            status: SkillExecutionStatus::Running,
                            stream_chunk: Some(delta),
                            output_text: Some(full_text.clone()),
                            output_files: None,
                            paste_target_window_id: None,
                            error: None,
                        });
                    }
                }
            }
        }

        if !line_buffer.trim().is_empty() {
            if let Some(delta) = parse_sse_delta_line(line_buffer.trim()) {
                full_text.push_str(&delta);
            }
        }

        let output_files = self.generated_output_files(&skill, &full_text);
        self.events.emit_skill_progress(SkillExecutionResult {
            run_id,
            skill_id: skill.id,
            status: SkillExecutionStatus::Completed,
            stream_chunk: None,
            output_text: Some(full_text),
            output_files,
            paste_target_window_id,
            error: None,
        });
    }

    async fn run_local_transform_task(
        &self,
        run_id: String,
        skill: SkillManifest,
        inputs: Vec<ShelfItem>,
        paste_target_window_id: Option<i64>,
    ) {
        let service = self.clone();
        let skill_clone = skill.clone();
        let res = tokio::task::spawn_blocking(move || {
            service.execute_local_transform(&skill_clone, &inputs)
        })
        .await;

        match res {
            Ok(Ok((output_text, output_files))) => {
                self.events.emit_skill_progress(SkillExecutionResult {
                    run_id,
                    skill_id: skill.id,
                    status: SkillExecutionStatus::Completed,
                    stream_chunk: None,
                    output_text: Some(output_text),
                    output_files,
                    paste_target_window_id,
                    error: None,
                });
            }
            Ok(Err(err)) => {
                self.emit_failure(&run_id, &skill.id, &err);
            }
            Err(err) => {
                self.emit_failure(&run_id, &skill.id, &format!("本地转换任务异常: {err}"));
            }
        }
    }

    fn execute_local_transform(
        &self,
        skill: &SkillManifest,
        inputs: &[ShelfItem],
    ) -> Result<(String, Option<Vec<ShelfItem>>), String> {
        match skill.executor.transform_id.as_deref() {
            Some("csv_summary") => run_csv_summary(inputs).map(|txt| (txt, None)),
            Some("json_format") => run_json_format(inputs).map(|txt| (txt, None)),
            Some("image_strip_exif") => self.run_image_strip_exif(inputs),
            Some("text_clean") => run_text_clean(inputs).map(|txt| (txt, None)),
            Some(other) => Err(format!("暂不支持本地转换类型 Skill (transform_id={other})")),
            None => Err("本地转换类型 Skill 缺少 transform_id 配置".to_string()),
        }
    }

    fn run_image_strip_exif(
        &self,
        inputs: &[ShelfItem],
    ) -> Result<(String, Option<Vec<ShelfItem>>), String> {
        if inputs.is_empty() {
            return Err("请先拖入至少一张 JPEG 或 PNG 图片。".to_string());
        }

        let cache_dir = self.storage.shelf_cache_dir();
        let mut out_paths = Vec::new();
        let mut summaries = Vec::new();

        for item in inputs {
            let Some(path_str) = &item.path else {
                continue;
            };
            let path = Path::new(path_str);
            if !path.is_file() {
                continue;
            }
            let meta = std::fs::metadata(path)
                .map_err(|e| format!("无法读取图片元数据 {}: {e}", path.display()))?;
            if meta.len() > MAX_IMAGE_INPUT_BYTES {
                return Err(format!(
                    "图片 {} 超过 12MB 限制，无法处理。",
                    item.name
                ));
            }

            let bytes = std::fs::read(path)
                .map_err(|e| format!("读取图片文件失败 {}: {e}", path.display()))?;
            let (cleaned, stripped_count, ext) = if bytes.starts_with(&[0xFF, 0xD8]) {
                let (out, count) = strip_jpeg_metadata(&bytes)?;
                (out, count, "jpg")
            } else if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
                let (out, count) = strip_png_metadata(&bytes)?;
                (out, count, "png")
            } else {
                return Err(format!(
                    "暂不支持该图片格式（仅支持 JPEG / PNG）: {}",
                    item.name
                ));
            };

            let raw_stem = Path::new(&item.name)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("image");
            let safe_stem: String = raw_stem
                .chars()
                .map(|c| {
                    if c.is_alphanumeric() || c == '-' || c == '_' {
                        c
                    } else {
                        '_'
                    }
                })
                .collect();
            let safe_stem = if safe_stem.is_empty() {
                "image"
            } else {
                safe_stem.as_str()
            };
            let out_name = format!("{safe_stem}_clean.{ext}");
            let out_path = cache_dir.join(&out_name);
            std::fs::write(&out_path, &cleaned)
                .map_err(|e| format!("写入脱敏图片失败 {}: {e}", out_path.display()))?;

            let removed_bytes = bytes.len().saturating_sub(cleaned.len());
            summaries.push(format!(
                "- **{}** → `{}`（移除 {} 个元数据段，减小 {} bytes，原 {} bytes → 现 {} bytes）",
                item.name,
                out_name,
                stripped_count,
                removed_bytes,
                bytes.len(),
                cleaned.len()
            ));
            out_paths.push(out_path.to_string_lossy().to_string());
        }

        if out_paths.is_empty() {
            return Err("未找到可读的 JPEG 或 PNG 图片文件。".to_string());
        }

        let added_items = self.shelf.add_items(Some(out_paths), None)?;
        let report = format!(
            "### ✅ 图片 EXIF/元数据隐私剥离完成\n\n已无损移除 EXIF、GPS 定位、相机参数与文本元数据，并将安全副本加入 AirShelf：\n\n{}",
            summaries.join("\n")
        );
        Ok((report, Some(added_items)))
    }

    /// Materializes `file_shelf` Skill output as a real markdown artifact. Any filesystem /
    /// database failure is logged and downgraded to `None` so the run itself still succeeds.
    fn generated_output_files(
        &self,
        skill: &SkillManifest,
        full_text: &str,
    ) -> Option<Vec<ShelfItem>> {
        if skill.output.mode != SkillOutputMode::FileShelf || full_text.trim().is_empty() {
            return None;
        }
        match self
            .shelf
            .create_generated_text_artifact(&skill.name, full_text)
        {
            Ok(item) => Some(vec![item]),
            Err(err) => {
                warn!(
                    skill_id = %skill.id,
                    error = %err,
                    "Failed to persist Skill file-shelf artifact; run stays successful"
                );
                None
            }
        }
    }

    fn emit_failure(&self, run_id: &str, skill_id: &str, msg: &str) {
        self.events.emit_skill_progress(SkillExecutionResult {
            run_id: run_id.to_string(),
            skill_id: skill_id.to_string(),
            status: SkillExecutionStatus::Failed,
            stream_chunk: None,
            output_text: None,
            output_files: None,
            paste_target_window_id: None,
            error: Some(msg.to_string()),
        });
    }
}

pub fn validate_llm_base_url(base_url: &str) -> Result<(), String> {
    let trimmed = base_url.trim();
    if trimmed.is_empty() {
        return Err("未配置模型接口地址（Base URL），请前往设置页完成配置。".to_string());
    }

    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|e| format!("模型接口地址格式无效（请输入完整的 http/https URL）: {e}"))?;

    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("安全限制：模型接口地址禁止包含用户名或密码（@ userinfo）。".to_string());
    }

    if is_local_endpoint(trimmed) {
        if matches!(parsed.scheme(), "http" | "https") {
            return Ok(());
        }
        return Err("本地模型地址必须以 http:// 或 https:// 开头。".to_string());
    }

    if parsed.scheme() != "https" {
        return Err(
            "安全限制：非本地模型端点（非 localhost / 127.0.0.1）必须使用 https:// 协议。"
                .to_string(),
        );
    }
    Ok(())
}

fn paths_refer_to_same_file(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => false,
    }
}

fn sha256_hex8(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    hex::encode(&digest[..4])
}

fn is_valid_skill_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

fn make_id_slug(raw: &str) -> String {
    let trimmed = raw
        .trim_start_matches("builtin.")
        .trim_start_matches("custom.");
    let slug: String = trimmed
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect::<String>()
        .trim_matches('-')
        .chars()
        .take(24)
        .collect();
    if slug.is_empty() {
        "recipe".to_string()
    } else {
        slug
    }
}

fn find_forbidden_key(val: &Value) -> Option<String> {
    match val {
        Value::Object(map) => {
            for (k, v) in map {
                let lower = k.trim().to_ascii_lowercase();
                if FORBIDDEN_IMPORT_KEYS.contains(&lower.as_str()) {
                    return Some(k.clone());
                }
                if let Some(nested) = find_forbidden_key(v) {
                    return Some(nested);
                }
            }
            None
        }
        Value::Array(arr) => arr.iter().find_map(find_forbidden_key),
        _ => None,
    }
}

fn validate_custom_skill_manifest(
    manifest: &SkillManifest,
    from_import: bool,
) -> Result<(), String> {
    if !is_valid_skill_id(&manifest.id) {
        return Err("Skill ID 长度须为 1~64，且仅允许字母、数字、点、下划线和短横线".to_string());
    }
    if manifest.id.to_ascii_lowercase().starts_with("builtin.") {
        return Err("安全限制：禁止创建或覆盖 builtin.* 官方内置 Skill".to_string());
    }
    let name_chars = manifest.name.chars().count();
    if name_chars == 0 || name_chars > 40 {
        return Err("Skill 名称长度须为 1~40 个字符".to_string());
    }
    if manifest.accept_mime.is_empty() || manifest.accept_mime.len() > 16 {
        return Err("acceptMime 须包含 1~16 条 MIME 类型匹配规则".to_string());
    }
    for mime in &manifest.accept_mime {
        let m = mime.trim();
        let valid_mime = m.split_once('/').is_some_and(|(a, b)| !a.is_empty() && !b.is_empty());
        if !valid_mime {
            return Err(format!("非法 MIME 规则: '{mime}'"));
        }
    }
    if !matches!(
        manifest.executor.executor_type,
        SkillExecutorType::LlmText | SkillExecutorType::LlmVision
    ) {
        let ctx = if from_import { "导入" } else { "保存" };
        return Err(format!(
            "安全限制：{ctx}的自定义 Skill 仅允许 llm_text 或 llm_vision 执行器，禁止本地可执行类型"
        ));
    }
    if manifest
        .executor
        .user_prompt_template
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .is_empty()
    {
        return Err("Skill 的用户提示词模板（userPromptTemplate）不能为空".to_string());
    }
    Ok(())
}

pub fn builtin_skills() -> Vec<SkillManifest> {
    vec![
        SkillManifest {
            schema: Some(SKILL_SCHEMA_URI.to_string()),
            id: "builtin.image.luxury-prompt".to_string(),
            version: "1.0.0".to_string(),
            name: "反推高奢提示词".to_string(),
            icon: "sparkles".to_string(),
            description: "拖入任意产品/摄影图，反推可直接复用的高奢光影中英双语生图提示词"
                .to_string(),
            accept_mime: vec!["image/*".to_string()],
            executor: SkillExecutor {
                executor_type: SkillExecutorType::LlmVision,
                model_tier: Some(SkillModelTier::VisionDefault),
                model_override: None,
                system_prompt: Some(
                    "你是顶级商业广告摄影指导与 AI 视觉提示词专家。请以结构化、高信息密度输出光影、构图、材质拆解，并提供可直接粘贴到 Midjourney / Flux / GPT Image 的中英双语 Prompt。"
                        .to_string(),
                ),
                user_prompt_template: Some(
                    "请拆解这张图片的商业摄影光影、机位构图、色彩与材质细节，然后分别给出一段【英文旗舰提示词】和一段【中文精炼提示词】。"
                        .to_string(),
                ),
                transform_id: None,
                temperature: Some(0.6),
            },
            output: SkillOutputConfig {
                mode: SkillOutputMode::TextCard,
                auto_copy: Some(false),
                allow_paste_back: Some(true),
            },
            author: Some("IslandAI".to_string()),
            shareable: Some(true),
            builtin: Some(true),
        },
        SkillManifest {
            schema: Some(SKILL_SCHEMA_URI.to_string()),
            id: "builtin.image.ocr".to_string(),
            version: "1.0.0".to_string(),
            name: "OCR 提取文字".to_string(),
            icon: "scan-text".to_string(),
            description: "高精度提取截图、文档照片或海报中的全部文字，保留清晰排版".to_string(),
            accept_mime: vec!["image/*".to_string()],
            executor: SkillExecutor {
                executor_type: SkillExecutorType::LlmVision,
                model_tier: Some(SkillModelTier::VisionDefault),
                model_override: None,
                system_prompt: Some(
                    "你是高精度 OCR 文字识别引擎。严格按原文逐字提取图片中的所有可读文本、表格或代码，不编造、不添加多余解释。"
                        .to_string(),
                ),
                user_prompt_template: Some(
                    "请准确提取图片中的全部文字内容，尽量保留原有段落、列表或表格结构。"
                        .to_string(),
                ),
                transform_id: None,
                temperature: Some(0.1),
            },
            output: SkillOutputConfig {
                mode: SkillOutputMode::TextCard,
                auto_copy: Some(true),
                allow_paste_back: Some(true),
            },
            author: Some("IslandAI".to_string()),
            shareable: Some(true),
            builtin: Some(true),
        },
        SkillManifest {
            schema: Some(SKILL_SCHEMA_URI.to_string()),
            id: "builtin.doc.insight".to_string(),
            version: "1.0.0".to_string(),
            name: "表格/文档核心洞察".to_string(),
            icon: "file-spreadsheet".to_string(),
            description: "快速提炼 CSV、表格、PDF 或 Markdown 文档的关键指标、异常信号与结论"
                .to_string(),
            accept_mime: vec![
                "text/csv".to_string(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet".to_string(),
                "application/pdf".to_string(),
                "text/markdown".to_string(),
                "text/plain".to_string(),
            ],
            executor: SkillExecutor {
                executor_type: SkillExecutorType::LlmText,
                model_tier: Some(SkillModelTier::Default),
                model_override: None,
                system_prompt: Some(
                    "你是资深商业数据分析师。请从输入文档/表格内容中提炼：1) 一句话核心结论；2) 3~5 条关键数据洞察或异常点；3) 下一步可执行建议。"
                        .to_string(),
                ),
                user_prompt_template: Some(
                    "请分析以下文档内容并输出结构化核心洞察：".to_string(),
                ),
                transform_id: None,
                temperature: Some(0.3),
            },
            output: SkillOutputConfig {
                mode: SkillOutputMode::TextCard,
                auto_copy: Some(false),
                allow_paste_back: Some(true),
            },
            author: Some("IslandAI".to_string()),
            shareable: Some(true),
            builtin: Some(true),
        },
        SkillManifest {
            schema: Some(SKILL_SCHEMA_URI.to_string()),
            id: "builtin.text.polish".to_string(),
            version: "1.0.0".to_string(),
            name: "去 AI 味润色".to_string(),
            icon: "wand-sparkles".to_string(),
            description: "去除模板化翻译腔与机械套话，保留原意并提升自然流畅的真人表达质感"
                .to_string(),
            accept_mime: vec!["text/*".to_string()],
            executor: SkillExecutor {
                executor_type: SkillExecutorType::LlmText,
                model_tier: Some(SkillModelTier::Default),
                model_override: None,
                system_prompt: Some(
                    "你是资深中文编辑。请重写用户输入文本，去除“总而言之/值得注意的是/赋能/抓手”等典型 AI 套话，使用克制、具体、像真人随手写出的表达，直接输出润色后的成品正文。"
                        .to_string(),
                ),
                user_prompt_template: Some("请帮我去 AI 味并自然润色下面这段文字：".to_string()),
                transform_id: None,
                temperature: Some(0.7),
            },
            output: SkillOutputConfig {
                mode: SkillOutputMode::TextCard,
                auto_copy: Some(false),
                allow_paste_back: Some(true),
            },
            author: Some("IslandAI".to_string()),
            shareable: Some(true),
            builtin: Some(true),
        },
        SkillManifest {
            schema: Some(SKILL_SCHEMA_URI.to_string()),
            id: "builtin.text.translate".to_string(),
            version: "1.0.0".to_string(),
            name: "精准中英互译".to_string(),
            icon: "languages".to_string(),
            description: "自动检测语种，完成信达雅的中英互译并保留专业术语与代码格式".to_string(),
            accept_mime: vec!["text/*".to_string()],
            executor: SkillExecutor {
                executor_type: SkillExecutorType::LlmText,
                model_tier: Some(SkillModelTier::Default),
                model_override: None,
                system_prompt: Some(
                    "你是专业技术与商业译者。若输入以中文为主则译为地道英文；若以英文为主则译为自然流畅的简体中文。保留专有名词与 Markdown 格式，直接输出译文。"
                        .to_string(),
                ),
                user_prompt_template: Some("请精准翻译以下内容：".to_string()),
                transform_id: None,
                temperature: Some(0.2),
            },
            output: SkillOutputConfig {
                mode: SkillOutputMode::TextCard,
                auto_copy: Some(false),
                allow_paste_back: Some(true),
            },
            author: Some("IslandAI".to_string()),
            shareable: Some(true),
            builtin: Some(true),
        },
        SkillManifest {
            schema: Some(SKILL_SCHEMA_URI.to_string()),
            id: "builtin.text.todos".to_string(),
            version: "1.0.0".to_string(),
            name: "提炼行动待办".to_string(),
            icon: "list-checks".to_string(),
            description: "从会议记录、聊天记录或长段落中抽取清晰可执行的 Action Items 清单"
                .to_string(),
            accept_mime: vec!["text/*".to_string()],
            executor: SkillExecutor {
                executor_type: SkillExecutorType::LlmText,
                model_tier: Some(SkillModelTier::Fast),
                model_override: None,
                system_prompt: Some(
                    "你是高效项目经理。请从文本中提取清晰、按优先级排序的 Markdown 待办清单（- [ ] 事项 | 负责人/截止时间如有）。不要输出无关废话。"
                        .to_string(),
                ),
                user_prompt_template: Some("请从以下内容中提炼行动待办清单：".to_string()),
                transform_id: None,
                temperature: Some(0.2),
            },
            output: SkillOutputConfig {
                mode: SkillOutputMode::TextCard,
                auto_copy: Some(false),
                allow_paste_back: Some(true),
            },
            author: Some("IslandAI".to_string()),
            shareable: Some(true),
            builtin: Some(true),
        },
        SkillManifest {
            schema: Some(SKILL_SCHEMA_URI.to_string()),
            id: "builtin.work.report".to_string(),
            version: "1.0.0".to_string(),
            name: "周报 / 日报总结".to_string(),
            icon: "list-todo".to_string(),
            description:
                "粘贴零散工作流水、备忘录或会议纪要，一键提炼可直接汇报的高情商结构化日报/周报"
                    .to_string(),
            accept_mime: vec!["text/*".to_string(), "text/markdown".to_string()],
            executor: SkillExecutor {
                executor_type: SkillExecutorType::LlmText,
                model_tier: Some(SkillModelTier::Default),
                model_override: None,
                system_prompt: Some(
                    "你是资深职场效率与汇报助手。请根据用户输入的零散工作流水、备忘录或会议纪要，自动判断素材时间跨度：\n\
                    1) 若为单日工作流水，输出精炼**日报**（包含「今日已完成」「推进中」「明日计划」）；\n\
                    2) 若为本周工作记录或会议汇总，输出**结构化周报**（包含「本周核心成果」「项目进度」「风险与卡点」「下周计划」）。\n\
                    要求：去除空话套话，突出结果、关键进展与可量化产出，条理清晰、克制专业，格式适合直接复制到飞书 / 钉钉 / 企业微信汇报。"
                        .to_string(),
                ),
                user_prompt_template: Some(
                    "请自动判断以下工作记录/流水/会议纪要适合日报还是周报，并提炼成可直接汇报的结构化内容："
                        .to_string(),
                ),
                transform_id: None,
                temperature: Some(0.35),
            },
            output: SkillOutputConfig {
                mode: SkillOutputMode::TextCard,
                auto_copy: Some(false),
                allow_paste_back: Some(true),
            },
            author: Some("IslandAI".to_string()),
            shareable: Some(true),
            builtin: Some(true),
        },
        SkillManifest {
            schema: Some(SKILL_SCHEMA_URI.to_string()),
            id: "builtin.local.csv-summary".to_string(),
            version: "1.0.0".to_string(),
            name: "CSV 本地速览".to_string(),
            icon: "table".to_string(),
            description: "零 Key 本地解析 CSV / TSV 表格，统计行列数与数值列最值/均值并生成 Markdown 概览".to_string(),
            accept_mime: vec![
                "text/csv".to_string(),
                "text/tab-separated-values".to_string(),
                "text/*".to_string(),
            ],
            executor: SkillExecutor {
                executor_type: SkillExecutorType::LocalTransform,
                model_tier: None,
                model_override: None,
                system_prompt: None,
                user_prompt_template: None,
                transform_id: Some("csv_summary".to_string()),
                temperature: None,
            },
            output: SkillOutputConfig {
                mode: SkillOutputMode::TextCard,
                auto_copy: Some(false),
                allow_paste_back: Some(true),
            },
            author: Some("IslandAI".to_string()),
            shareable: Some(true),
            builtin: Some(true),
        },
        SkillManifest {
            schema: Some(SKILL_SCHEMA_URI.to_string()),
            id: "builtin.local.json-pretty".to_string(),
            version: "1.0.0".to_string(),
            name: "JSON 格式化校验".to_string(),
            icon: "braces".to_string(),
            description: "零 Key 本地校验 JSON 语法、统计键数/长度并输出格式化结果".to_string(),
            accept_mime: vec![
                "application/json".to_string(),
                "text/plain".to_string(),
                "text/*".to_string(),
            ],
            executor: SkillExecutor {
                executor_type: SkillExecutorType::LocalTransform,
                model_tier: None,
                model_override: None,
                system_prompt: None,
                user_prompt_template: None,
                transform_id: Some("json_format".to_string()),
                temperature: None,
            },
            output: SkillOutputConfig {
                mode: SkillOutputMode::TextCard,
                auto_copy: Some(true),
                allow_paste_back: Some(true),
            },
            author: Some("IslandAI".to_string()),
            shareable: Some(true),
            builtin: Some(true),
        },
        SkillManifest {
            schema: Some(SKILL_SCHEMA_URI.to_string()),
            id: "builtin.local.strip-exif".to_string(),
            version: "1.0.0".to_string(),
            name: "图片去 EXIF 隐私".to_string(),
            icon: "shield-check".to_string(),
            description: "纯本地无损剥离 JPEG/PNG 中的 EXIF、GPS 定位与文本元数据，生成安全副本放入 AirShelf".to_string(),
            accept_mime: vec![
                "image/jpeg".to_string(),
                "image/png".to_string(),
                "image/*".to_string(),
            ],
            executor: SkillExecutor {
                executor_type: SkillExecutorType::LocalTransform,
                model_tier: None,
                model_override: None,
                system_prompt: None,
                user_prompt_template: None,
                transform_id: Some("image_strip_exif".to_string()),
                temperature: None,
            },
            output: SkillOutputConfig {
                mode: SkillOutputMode::FileShelf,
                auto_copy: Some(false),
                allow_paste_back: Some(false),
            },
            author: Some("IslandAI".to_string()),
            shareable: Some(true),
            builtin: Some(true),
        },
        SkillManifest {
            schema: Some(SKILL_SCHEMA_URI.to_string()),
            id: "builtin.local.text-clean".to_string(),
            version: "1.0.0".to_string(),
            name: "文本去重清洗".to_string(),
            icon: "eraser".to_string(),
            description: "零 Key 本地去除每行尾随空白、折叠多余空行并按原顺序去重非空行".to_string(),
            accept_mime: vec!["text/plain".to_string(), "text/*".to_string()],
            executor: SkillExecutor {
                executor_type: SkillExecutorType::LocalTransform,
                model_tier: None,
                model_override: None,
                system_prompt: None,
                user_prompt_template: None,
                transform_id: Some("text_clean".to_string()),
                temperature: None,
            },
            output: SkillOutputConfig {
                mode: SkillOutputMode::TextCard,
                auto_copy: Some(true),
                allow_paste_back: Some(true),
            },
            author: Some("IslandAI".to_string()),
            shareable: Some(true),
            builtin: Some(true),
        },
    ]
}

pub fn mime_matches(pattern: &str, target: &str) -> bool {
    let normalize = |raw: &str| {
        raw.split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase()
    };

    let pat = normalize(pattern);
    let tgt = normalize(target);
    if pat.is_empty() || tgt.is_empty() {
        return false;
    }
    if pat == "*/*" || tgt == "*/*" || pat == tgt {
        return true;
    }

    let mut pat_parts = pat.splitn(2, '/');
    let mut tgt_parts = tgt.splitn(2, '/');
    let (Some(p_type), Some(p_sub)) = (pat_parts.next(), pat_parts.next()) else {
        return false;
    };
    let (Some(t_type), Some(t_sub)) = (tgt_parts.next(), tgt_parts.next()) else {
        return false;
    };

    let type_match = p_type == "*" || t_type == "*" || p_type == t_type;
    let sub_match = p_sub == "*" || t_sub == "*" || p_sub == t_sub;
    type_match && sub_match
}

pub fn is_local_endpoint(base_url: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(base_url.trim()) else {
        return false;
    };
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    matches!(
        url.host_str(),
        Some("localhost" | "127.0.0.1" | "::1" | "[::1]")
    )
}

fn resolve_model_name(skill: &SkillManifest, default_model: &str, vision_model: &str) -> String {
    if let Some(override_name) = &skill.executor.model_override {
        if !override_name.trim().is_empty() {
            return override_name.trim().to_string();
        }
    }
    match (skill.executor.executor_type, skill.executor.model_tier) {
        (SkillExecutorType::LlmVision, _) | (_, Some(SkillModelTier::VisionDefault)) => {
            if vision_model.trim().is_empty() {
                default_model.to_string()
            } else {
                vision_model.to_string()
            }
        }
        _ => default_model.to_string(),
    }
}

fn build_chat_completion_payload(
    skill: &SkillManifest,
    model: &str,
    inputs: &[ShelfItem],
) -> Result<Value, String> {
    let mut messages = Vec::new();
    if let Some(sys) = &skill.executor.system_prompt {
        if !sys.trim().is_empty() {
            messages.push(json!({
                "role": "system",
                "content": sys,
            }));
        }
    }

    let prompt_header = skill
        .executor
        .user_prompt_template
        .clone()
        .unwrap_or_else(|| "请处理以下输入：".to_string());

    match skill.executor.executor_type {
        SkillExecutorType::LlmVision => {
            let mut content_parts = vec![json!({
                "type": "text",
                "text": prompt_header,
            })];

            let mut image_count = 0usize;
            for item in inputs {
                if let Some(data_url) = load_item_image_data_url(item)? {
                    content_parts.push(json!({
                        "type": "image_url",
                        "image_url": { "url": data_url }
                    }));
                    image_count += 1;
                } else if let Some(preview) = &item.preview_text {
                    content_parts.push(json!({
                        "type": "text",
                        "text": format!("附带说明 ({}): {}", item.name, preview),
                    }));
                }
            }

            if image_count == 0 {
                return Err("该视觉 Skill 需要至少一张可读图片文件。".to_string());
            }

            messages.push(json!({
                "role": "user",
                "content": content_parts,
            }));
        }
        SkillExecutorType::LlmText => {
            let mut sections = vec![prompt_header];
            for item in inputs {
                sections.push(read_item_text_representation(item));
            }
            if inputs.is_empty() {
                return Err("未收到可处理的输入内容。".to_string());
            }
            messages.push(json!({
                "role": "user",
                "content": sections.join("\n\n---\n\n"),
            }));
        }
        SkillExecutorType::LocalTransform => {
            return Err("暂不支持本地转换类型 Skill (local_transform)".to_string());
        }
    }

    let mut body = json!({
        "model": model,
        "messages": messages,
        "stream": true,
    });
    if let Some(temp) = skill.executor.temperature {
        body["temperature"] = json!(temp);
    }
    Ok(body)
}

fn load_item_image_data_url(item: &ShelfItem) -> Result<Option<String>, String> {
    if let Some(thumb) = &item.thumb_base64 {
        if thumb.starts_with("data:image/") && item.path.is_none() {
            return Ok(Some(thumb.clone()));
        }
    }

    let Some(path_str) = &item.path else {
        return Ok(None);
    };
    let path = Path::new(path_str);
    if !path.is_file() {
        return Ok(None);
    }
    if !item.mime_type.starts_with("image/") {
        return Ok(None);
    }

    let meta = std::fs::metadata(path)
        .map_err(|e| format!("无法读取图片元数据 {}: {e}", path.display()))?;
    if meta.len() > MAX_IMAGE_INPUT_BYTES {
        return Err(format!(
            "图片 {} 超过 12MB 限制，请先压缩后再试。",
            item.name
        ));
    }

    let bytes =
        std::fs::read(path).map_err(|e| format!("读取图片文件失败 {}: {e}", path.display()))?;
    let mime = if item.mime_type.starts_with("image/") {
        item.mime_type.as_str()
    } else {
        "image/png"
    };
    Ok(Some(format!(
        "data:{mime};base64,{}",
        BASE64_STANDARD.encode(&bytes)
    )))
}

fn read_item_text_representation(item: &ShelfItem) -> String {
    if let Some(path_str) = &item.path {
        let path = Path::new(path_str);
        if path.is_file() {
            if item.mime_type.starts_with("text/")
                || item.mime_type == "application/json"
                || item.mime_type == "text/csv"
            {
                if let Ok(file) = std::fs::File::open(path) {
                    let mut buf = Vec::with_capacity(MAX_TEXT_INPUT_BYTES.min(8192));
                    if file
                        .take(MAX_TEXT_INPUT_BYTES as u64)
                        .read_to_end(&mut buf)
                        .is_ok()
                    {
                        let text = String::from_utf8_lossy(&buf);
                        return format!("[文件: {} ({})]\n{}", item.name, item.mime_type, text);
                    }
                }
            }
            return format!(
                "[附件: {} | MIME: {} | 大小: {} bytes]\n{}",
                item.name,
                item.mime_type,
                item.size_bytes,
                item.preview_text
                    .as_deref()
                    .unwrap_or("(二进制文档，未提取纯文本预览)")
            );
        }
    }

    format!(
        "[输入: {}]\n{}",
        item.name,
        item.preview_text.as_deref().unwrap_or("")
    )
}

pub(crate) fn parse_sse_delta_line(line: &str) -> Option<String> {
    let payload = line.strip_prefix("data:")?.trim();
    if payload.is_empty() || payload == "[DONE]" {
        return None;
    }
    let json: Value = serde_json::from_str(payload).ok()?;
    let delta = json
        .get("choices")?
        .get(0)?
        .get("delta")?
        .get("content")?
        .as_str()?;
    Some(delta.to_string())
}

pub(crate) fn extract_non_stream_text(json: &Value) -> Option<String> {
    json.get("choices")?
        .get(0)?
        .get("message")?
        .get("content")?
        .as_str()
        .map(|s| s.to_string())
}

const MAX_LOCAL_TEXT_INPUT_BYTES: usize = 2 * 1024 * 1024;

fn read_local_text_inputs(inputs: &[ShelfItem]) -> Result<String, String> {
    if inputs.is_empty() {
        return Err("未收到可处理的输入内容。".to_string());
    }
    let mut parts = Vec::new();
    for item in inputs {
        if let Some(path_str) = &item.path {
            let path = Path::new(path_str);
            if path.is_file() {
                let file = std::fs::File::open(path)
                    .map_err(|e| format!("无法读取文件 {}: {e}", path.display()))?;
                let mut buf = Vec::with_capacity(8192);
                file.take(MAX_LOCAL_TEXT_INPUT_BYTES as u64)
                    .read_to_end(&mut buf)
                    .map_err(|e| format!("读取文件失败 {}: {e}", path.display()))?;
                let content = String::from_utf8_lossy(&buf).into_owned();
                if !content.is_empty() {
                    parts.push(content);
                }
                continue;
            }
        }
        if let Some(preview) = &item.preview_text {
            if !preview.is_empty() {
                parts.push(preview.clone());
            }
        }
    }
    if parts.is_empty() {
        return Err("未提取到可处理的文本内容。".to_string());
    }
    Ok(parts.join("\n"))
}

fn parse_delimited_line(line: &str, delimiter: char) -> Vec<String> {
    let mut fields = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();

    while let Some(ch) = chars.next() {
        if ch == '"' {
            if in_quotes && chars.peek() == Some(&'"') {
                current.push('"');
                chars.next();
            } else {
                in_quotes = !in_quotes;
            }
        } else if ch == delimiter && !in_quotes {
            fields.push(current.trim().to_string());
            current.clear();
        } else {
            current.push(ch);
        }
    }
    fields.push(current.trim().to_string());
    fields
}

fn run_csv_summary(inputs: &[ShelfItem]) -> Result<String, String> {
    let raw = read_local_text_inputs(inputs)?;
    let lines: Vec<&str> = raw
        .lines()
        .map(|l| l.trim_end_matches('\r'))
        .filter(|l| !l.trim().is_empty())
        .collect();
    if lines.is_empty() {
        return Err("CSV/TSV 内容为空，无法生成统计概览。".to_string());
    }

    let is_tsv_mime = inputs.iter().any(|i| {
        i.mime_type == "text/tab-separated-values"
            || i.path
                .as_deref()
                .is_some_and(|p| p.to_ascii_lowercase().ends_with(".tsv"))
    });
    let delimiter = if is_tsv_mime || (lines[0].contains('\t') && !lines[0].contains(',')) {
        '\t'
    } else {
        ','
    };

    let headers = parse_delimited_line(lines[0], delimiter);
    let col_count = headers.len();
    let data_rows: Vec<Vec<String>> = lines[1..]
        .iter()
        .map(|l| parse_delimited_line(l, delimiter))
        .collect();
    let row_count = data_rows.len();

    let mut numeric_stats = Vec::new();
    for (col_idx, header) in headers.iter().enumerate() {
        let mut count = 0usize;
        let mut sum = 0.0_f64;
        let mut min = f64::INFINITY;
        let mut max = f64::NEG_INFINITY;

        for row in &data_rows {
            if let Some(cell) = row.get(col_idx) {
                let trimmed = cell.trim();
                if let Ok(val) = trimmed.parse::<f64>() {
                    if val.is_finite() {
                        count += 1;
                        sum += val;
                        if val < min {
                            min = val;
                        }
                        if val > max {
                            max = val;
                        }
                    }
                }
            }
        }

        if count > 0 {
            let avg = sum / count as f64;
            let col_name = if header.is_empty() {
                format!("列 {}", col_idx + 1)
            } else {
                header.replace('|', "\\|")
            };
            numeric_stats.push(format!(
                "| {col_name} | {count} | {min:.2} | {max:.2} | {avg:.2} | {sum:.2} |"
            ));
        }
    }

    let mut out = format!(
        "### 📊 CSV / TSV 本地速览\n\n- **数据行数**: {row_count} 行（不含表头）\n- **总列数**: {col_count} 列\n- **列名**: {}\n",
        headers.join("、")
    );

    if numeric_stats.is_empty() {
        out.push_str("\n> 未检测到可统计的数值列。");
    } else {
        out.push_str("\n| 列名 | 有效样本 | 最小值 | 最大值 | 平均值 | 总和 |\n| --- | ---: | ---: | ---: | ---: | ---: |\n");
        out.push_str(&numeric_stats.join("\n"));
    }

    Ok(out)
}

fn run_json_format(inputs: &[ShelfItem]) -> Result<String, String> {
    let raw = read_local_text_inputs(inputs)?;
    let parsed: Value = serde_json::from_str(raw.trim())
        .map_err(|e| format!("JSON 语法校验失败: {e}"))?;

    let stats = match &parsed {
        Value::Object(map) => format!("类型: Object | 顶层键数量: {}", map.len()),
        Value::Array(arr) => format!("类型: Array | 元素数量: {}", arr.len()),
        Value::String(_) => "类型: String".to_string(),
        Value::Number(_) => "类型: Number".to_string(),
        Value::Bool(_) => "类型: Boolean".to_string(),
        Value::Null => "类型: Null".to_string(),
    };

    let pretty = serde_json::to_string_pretty(&parsed)
        .map_err(|e| format!("JSON 格式化失败: {e}"))?;
    Ok(format!("✅ JSON 校验通过（{stats}）\n\n```json\n{pretty}\n```"))
}

fn strip_jpeg_metadata(bytes: &[u8]) -> Result<(Vec<u8>, usize), String> {
    if !bytes.starts_with(&[0xFF, 0xD8]) {
        return Err("无效的 JPEG 文件头。".to_string());
    }

    let mut out = Vec::with_capacity(bytes.len());
    out.extend_from_slice(&[0xFF, 0xD8]);
    let mut pos = 2usize;
    let mut stripped_count = 0usize;

    while pos < bytes.len() {
        while pos < bytes.len() && bytes[pos] != 0xFF {
            pos += 1;
        }
        if pos >= bytes.len() {
            break;
        }
        while pos < bytes.len() && bytes[pos] == 0xFF {
            pos += 1;
        }
        if pos >= bytes.len() {
            break;
        }

        let marker = bytes[pos];
        pos += 1;

        // EOI
        if marker == 0xD9 {
            out.extend_from_slice(&[0xFF, 0xD9]);
            break;
        }

        // SOS: copy entropy-coded scan payload through EOI verbatim
        if marker == 0xDA {
            out.extend_from_slice(&[0xFF, 0xDA]);
            out.extend_from_slice(&bytes[pos..]);
            break;
        }

        // Standalone markers without length field (RST0..RST7, TEM, SOI)
        if marker == 0x00 || marker == 0x01 || (0xD0..=0xD8).contains(&marker) {
            out.extend_from_slice(&[0xFF, marker]);
            continue;
        }

        if pos + 2 > bytes.len() {
            return Err("JPEG 段长度越界，文件可能已损坏。".to_string());
        }
        let seg_len = u16::from_be_bytes([bytes[pos], bytes[pos + 1]]) as usize;
        if seg_len < 2 || pos + seg_len > bytes.len() {
            return Err("JPEG 段长度无效，文件可能已损坏。".to_string());
        }

        // Strip APP1..APP15 (0xE1..=0xEF) and COM (0xFE); keep APP0 (0xE0) and image tables
        if (0xE1..=0xEF).contains(&marker) || marker == 0xFE {
            stripped_count += 1;
        } else {
            out.extend_from_slice(&[0xFF, marker]);
            out.extend_from_slice(&bytes[pos..pos + seg_len]);
        }

        pos += seg_len;
    }

    Ok((out, stripped_count))
}

fn strip_png_metadata(bytes: &[u8]) -> Result<(Vec<u8>, usize), String> {
    const PNG_SIG: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    if !bytes.starts_with(&PNG_SIG) {
        return Err("无效的 PNG 文件头。".to_string());
    }

    let mut out = Vec::with_capacity(bytes.len());
    out.extend_from_slice(&PNG_SIG);
    let mut pos = 8usize;
    let mut stripped_count = 0usize;

    while pos < bytes.len() {
        if pos + 12 > bytes.len() {
            return Err("PNG Chunk 头部越界，文件可能已损坏。".to_string());
        }
        let data_len = u32::from_be_bytes([
            bytes[pos],
            bytes[pos + 1],
            bytes[pos + 2],
            bytes[pos + 3],
        ]) as usize;
        let chunk_type = &bytes[pos + 4..pos + 8];
        let total_len = 12usize
            .checked_add(data_len)
            .ok_or_else(|| "PNG Chunk 长度溢出。".to_string())?;
        if pos + total_len > bytes.len() {
            return Err("PNG Chunk 数据越界，文件可能已损坏。".to_string());
        }

        let is_metadata = matches!(
            chunk_type,
            b"tEXt" | b"zTXt" | b"iTXt" | b"eXIf" | b"tIME"
        );
        if is_metadata {
            stripped_count += 1;
        } else {
            out.extend_from_slice(&bytes[pos..pos + total_len]);
        }

        pos += total_len;
        if chunk_type == b"IEND" {
            break;
        }
    }

    Ok((out, stripped_count))
}

fn run_text_clean(inputs: &[ShelfItem]) -> Result<String, String> {
    let raw = read_local_text_inputs(inputs)?;
    let raw_lines: Vec<&str> = raw.lines().collect();
    let original_count = raw_lines.len();

    let mut seen = HashSet::new();
    let mut cleaned_lines: Vec<String> = Vec::with_capacity(raw_lines.len());
    let mut prev_blank = false;
    let mut duplicate_count = 0usize;

    for line in raw_lines {
        let trimmed = line.trim_end();
        if trimmed.is_empty() {
            if !prev_blank && !cleaned_lines.is_empty() {
                cleaned_lines.push(String::new());
                prev_blank = true;
            }
            continue;
        }
        prev_blank = false;
        if seen.insert(trimmed.to_string()) {
            cleaned_lines.push(trimmed.to_string());
        } else {
            duplicate_count += 1;
        }
    }

    while cleaned_lines.last().is_some_and(|l| l.is_empty()) {
        cleaned_lines.pop();
    }

    let cleaned_count = cleaned_lines.len();
    let removed_total = original_count.saturating_sub(cleaned_count);
    Ok(format!(
        "🧹 文本清洗完成：原 {original_count} 行 → 现 {cleaned_count} 行（去重 {duplicate_count} 行，精简 {removed_total} 行）\n\n{}",
        cleaned_lines.join("\n")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{now_millis, ShelfItemKind};

    #[test]
    fn builtin_skills_manifest_valid_and_complete() {
        let skills = builtin_skills();
        assert_eq!(skills.len(), 11);
        let ids: Vec<&str> = skills.iter().map(|s| s.id.as_str()).collect();
        assert!(ids.contains(&"builtin.image.luxury-prompt"));
        assert!(ids.contains(&"builtin.image.ocr"));
        assert!(ids.contains(&"builtin.doc.insight"));
        assert!(ids.contains(&"builtin.text.polish"));
        assert!(ids.contains(&"builtin.text.translate"));
        assert!(ids.contains(&"builtin.text.todos"));
        assert!(ids.contains(&"builtin.work.report"));
        assert!(ids.contains(&"builtin.local.csv-summary"));
        assert!(ids.contains(&"builtin.local.json-pretty"));
        assert!(ids.contains(&"builtin.local.strip-exif"));
        assert!(ids.contains(&"builtin.local.text-clean"));

        for skill in &skills {
            assert!(!skill.name.is_empty());
            assert!(!skill.icon.is_empty());
            assert!(!skill.accept_mime.is_empty());
            assert_eq!(skill.version, "1.0.0");
            if skill.executor.executor_type == SkillExecutorType::LocalTransform {
                assert!(skill.executor.transform_id.is_some());
            } else {
                assert!(skill.executor.user_prompt_template.is_some());
            }
        }
    }

    #[test]
    fn builtin_work_report_skill_exists() {
        let skills = builtin_skills();
        let report = skills
            .into_iter()
            .find(|s| s.id == "builtin.work.report")
            .expect("builtin.work.report skill must exist");

        assert_eq!(report.name, "周报 / 日报总结");
        assert_eq!(report.icon, "list-todo");
        assert_eq!(
            report.accept_mime,
            vec!["text/*".to_string(), "text/markdown".to_string()]
        );
        assert_eq!(report.executor.executor_type, SkillExecutorType::LlmText);
        assert_eq!(report.executor.model_tier, Some(SkillModelTier::Default));
        assert_eq!(report.executor.temperature, Some(0.35));
        assert_eq!(report.output.mode, SkillOutputMode::TextCard);
        assert_eq!(report.output.auto_copy, Some(false));
        assert_eq!(report.output.allow_paste_back, Some(true));
        assert_eq!(report.builtin, Some(true));
        let sys_prompt = report.executor.system_prompt.as_deref().unwrap_or("");
        assert!(sys_prompt.contains("日报"));
        assert!(sys_prompt.contains("周报"));
    }

    #[test]
    fn mime_wildcard_matching_works() {
        assert!(mime_matches("image/*", "image/png"));
        assert!(mime_matches("image/*", "IMAGE/WEBP; charset=utf-8"));
        assert!(!mime_matches("image/*", "text/plain"));
        assert!(mime_matches("text/*", "text/markdown"));
        assert!(mime_matches("text/csv", "text/csv"));
        assert!(mime_matches("*/*", "application/pdf"));
        assert!(mime_matches("image/png", "image/*"));
    }

    #[test]
    fn local_ollama_endpoint_detected_correctly() {
        assert!(is_local_endpoint("http://127.0.0.1:11434/v1"));
        assert!(is_local_endpoint("http://localhost:11434/v1"));
        assert!(is_local_endpoint("http://[::1]:11434/v1"));
        assert!(!is_local_endpoint("https://api.openai.com/v1"));
        assert!(!is_local_endpoint("https://api.deepseek.com/v1"));
        // Reject URL userinfo spoofing tricks
        assert!(!is_local_endpoint("http://127.0.0.1@evil.com/v1"));
        assert!(!is_local_endpoint("http://localhost:80@evil.com/v1"));
        assert!(!is_local_endpoint("http://user:pass@127.0.0.1:11434/v1"));
    }

    #[test]
    fn non_local_http_base_url_is_rejected() {
        assert!(validate_llm_base_url("http://127.0.0.1:11434/v1").is_ok());
        assert!(validate_llm_base_url("https://api.openai.com/v1").is_ok());
        assert!(validate_llm_base_url("http://api.openai.com/v1").is_err());
        assert!(validate_llm_base_url("http://127.0.0.1@evil.com/v1").is_err());
        assert!(validate_llm_base_url("https://user@api.openai.com/v1").is_err());
        assert!(validate_llm_base_url("").is_err());
    }

    #[test]
    fn rejects_unstaged_file_path_and_mismatched_path() {
        let dir = std::env::temp_dir().join(format!("island_skill_sec_{}", Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let (events, _log) = EventBus::memory();
        let service = SkillService::new(storage.clone(), events);

        let secret_file = dir.join("secret.txt");
        std::fs::write(&secret_file, "top-secret").unwrap();

        // Unstaged item should be rejected
        let forged_item = ShelfItem {
            id: "forged-id".to_string(),
            kind: ShelfItemKind::File,
            name: "secret.txt".to_string(),
            path: Some(secret_file.to_string_lossy().to_string()),
            preview_text: None,
            thumb_base64: None,
            mime_type: "text/plain".to_string(),
            size_bytes: 10,
            created_at: now_millis(),
            missing: None,
        };
        assert!(service
            .execute("builtin.text.polish".to_string(), vec![forged_item], None)
            .is_err());

        // Staged item with tampered path should also be rejected
        let staged_file = dir.join("allowed.txt");
        std::fs::write(&staged_file, "allowed").unwrap();
        let staged_item = ShelfItem {
            id: "staged-1".to_string(),
            kind: ShelfItemKind::File,
            name: "allowed.txt".to_string(),
            path: Some(staged_file.to_string_lossy().to_string()),
            preview_text: None,
            thumb_base64: None,
            mime_type: "text/plain".to_string(),
            size_bytes: 7,
            created_at: now_millis(),
            missing: None,
        };
        storage.insert_shelf_item(&staged_item).unwrap();

        let mut tampered = staged_item.clone();
        tampered.path = Some(secret_file.to_string_lossy().to_string());
        assert!(service.validate_inputs(&[tampered]).is_err());
        assert!(service.validate_inputs(&[staged_item]).is_ok());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn local_transform_skill_returns_explicit_unsupported_error() {
        let dir = std::env::temp_dir().join(format!("island_skill_local_{}", Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let (events, _log) = EventBus::memory();

        let local_skill = SkillManifest {
            schema: None,
            id: "custom.local.unknown".to_string(),
            version: "1.0.0".to_string(),
            name: "UnknownTransform".to_string(),
            icon: "minimize".to_string(),
            description: "Local transform".to_string(),
            accept_mime: vec!["image/*".to_string()],
            executor: SkillExecutor {
                executor_type: SkillExecutorType::LocalTransform,
                model_tier: None,
                model_override: None,
                system_prompt: None,
                user_prompt_template: None,
                transform_id: Some("unknown_transform_xyz".to_string()),
                temperature: None,
            },
            output: SkillOutputConfig {
                mode: SkillOutputMode::FileShelf,
                auto_copy: None,
                allow_paste_back: None,
            },
            author: None,
            shareable: Some(false),
            builtin: Some(false),
        };
        storage.upsert_custom_skill(&local_skill).unwrap();

        let service = SkillService::new(storage, events);
        let res = service.execute_local_transform(&local_skill, &[]);
        assert!(res.is_err());
        assert!(res.unwrap_err().contains("unknown_transform_xyz"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn local_csv_summary_computes_stats() {
        let item = ShelfItem {
            id: "csv-1".to_string(),
            kind: ShelfItemKind::Text,
            name: "sales.csv".to_string(),
            path: None,
            preview_text: Some("name,score,city\nAlice,90,BJ\nBob,80,SH\nCarol,100,GZ".to_string()),
            thumb_base64: None,
            mime_type: "text/csv".to_string(),
            size_bytes: 48,
            created_at: now_millis(),
            missing: None,
        };
        let out = run_csv_summary(&[item]).expect("csv summary should succeed");
        assert!(out.contains("3 行"));
        assert!(out.contains("3 列"));
        assert!(out.contains("80.00"));
        assert!(out.contains("100.00"));
        assert!(out.contains("90.00"));
        assert!(out.contains("270.00"));
    }

    #[test]
    fn local_json_format_validates_and_formats() {
        let valid_item = ShelfItem {
            id: "json-1".to_string(),
            kind: ShelfItemKind::Text,
            name: "data.json".to_string(),
            path: None,
            preview_text: Some(r#"{"b":2,"a":1}"#.to_string()),
            thumb_base64: None,
            mime_type: "application/json".to_string(),
            size_bytes: 13,
            created_at: now_millis(),
            missing: None,
        };
        let out = run_json_format(&[valid_item]).expect("valid json should succeed");
        assert!(out.contains("Object"));
        assert!(out.contains("2"));
        assert!(out.contains("\"a\": 1"));

        let invalid_item = ShelfItem {
            id: "json-2".to_string(),
            kind: ShelfItemKind::Text,
            name: "bad.json".to_string(),
            path: None,
            preview_text: Some("{bad json".to_string()),
            thumb_base64: None,
            mime_type: "application/json".to_string(),
            size_bytes: 9,
            created_at: now_millis(),
            missing: None,
        };
        let err = run_json_format(&[invalid_item]).expect_err("invalid json must fail");
        assert!(err.contains("JSON 语法校验失败"));
    }

    #[test]
    fn local_text_clean_deduplicates_and_trims() {
        let item = ShelfItem {
            id: "txt-1".to_string(),
            kind: ShelfItemKind::Text,
            name: "notes.txt".to_string(),
            path: None,
            preview_text: Some("alpha   \n\n\nbeta\nalpha\ngamma\t\n\n".to_string()),
            thumb_base64: None,
            mime_type: "text/plain".to_string(),
            size_bytes: 30,
            created_at: now_millis(),
            missing: None,
        };
        let out = run_text_clean(&[item]).expect("text clean should succeed");
        assert!(out.contains("去重 1 行"));
        assert!(out.contains("alpha\n\nbeta\ngamma"));
    }

    #[test]
    fn local_image_strip_exif_cleans_jpeg_and_png() {
        let dir = std::env::temp_dir().join(format!("island_skill_exif_{}", Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let (events, _log) = EventBus::memory();
        let service = SkillService::new(storage.clone(), events);

        // Synthetic JPEG: SOI + APP0 (keep) + APP1 EXIF (strip) + COM (strip) + SOS + payload + EOI
        let mut jpeg = vec![0xFF, 0xD8];
        jpeg.extend_from_slice(&[0xFF, 0xE0, 0x00, 0x04, b'J', b'F']);
        jpeg.extend_from_slice(&[0xFF, 0xE1, 0x00, 0x06, b'E', b'x', b'i', b'f']);
        jpeg.extend_from_slice(&[0xFF, 0xFE, 0x00, 0x04, b'h', b'i']);
        jpeg.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x02, 0x12, 0x34, 0xFF, 0xD9]);
        let jpeg_path = dir.join("photo.jpg");
        std::fs::write(&jpeg_path, &jpeg).unwrap();

        // Synthetic PNG: SIG + IHDR (keep) + eXIf (strip) + tEXt (strip) + IDAT (keep) + IEND (keep)
        let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        let push_chunk = |buf: &mut Vec<u8>, tag: &[u8; 4], data: &[u8]| {
            buf.extend_from_slice(&(data.len() as u32).to_be_bytes());
            buf.extend_from_slice(tag);
            buf.extend_from_slice(data);
            buf.extend_from_slice(&[0x00, 0x00, 0x00, 0x00]); // dummy CRC
        };
        push_chunk(&mut png, b"IHDR", &[1, 2, 3, 4]);
        push_chunk(&mut png, b"eXIf", b"GPSDATA");
        push_chunk(&mut png, b"tEXt", b"Software\0Camera");
        push_chunk(&mut png, b"IDAT", &[9, 8, 7]);
        push_chunk(&mut png, b"IEND", &[]);
        let png_path = dir.join("shot.png");
        std::fs::write(&png_path, &png).unwrap();

        let items = vec![
            ShelfItem {
                id: "img-jpg".to_string(),
                kind: ShelfItemKind::Image,
                name: "photo.jpg".to_string(),
                path: Some(jpeg_path.to_string_lossy().to_string()),
                preview_text: None,
                thumb_base64: None,
                mime_type: "image/jpeg".to_string(),
                size_bytes: jpeg.len() as u64,
                created_at: now_millis(),
                missing: None,
            },
            ShelfItem {
                id: "img-png".to_string(),
                kind: ShelfItemKind::Image,
                name: "shot.png".to_string(),
                path: Some(png_path.to_string_lossy().to_string()),
                preview_text: None,
                thumb_base64: None,
                mime_type: "image/png".to_string(),
                size_bytes: png.len() as u64,
                created_at: now_millis(),
                missing: None,
            },
        ];

        let (summary, output_files) = service
            .run_image_strip_exif(&items)
            .expect("strip exif should succeed");
        assert!(summary.contains("移除 2 个元数据段"));
        let files = output_files.expect("output_files must be present");
        assert_eq!(files.len(), 2);
        assert_eq!(files[0].name, "photo_clean.jpg");
        assert_eq!(files[1].name, "shot_clean.png");

        let clean_jpg = std::fs::read(files[0].path.as_deref().unwrap()).unwrap();
        assert!(!clean_jpg.windows(4).any(|w| w == b"Exif"));
        assert!(clean_jpg.starts_with(&[0xFF, 0xD8, 0xFF, 0xE0]));
        assert!(clean_jpg.ends_with(&[0xFF, 0xD9]));

        let clean_png = std::fs::read(files[1].path.as_deref().unwrap()).unwrap();
        assert!(!clean_png.windows(4).any(|w| w == b"eXIf" || w == b"tEXt"));
        assert!(clean_png.windows(4).any(|w| w == b"IHDR"));
        assert!(clean_png.windows(4).any(|w| w == b"IDAT"));
        assert!(clean_png.windows(4).any(|w| w == b"IEND"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn share_code_export_import_roundtrip_and_renames_on_collision() {
        let dir = std::env::temp_dir().join(format!("island_skill_share_{}", Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let (events, _log) = EventBus::memory();
        let service = SkillService::new(storage, events);

        let exported = service
            .export_skill_code("builtin.text.polish")
            .expect("should export builtin skill");
        assert!(exported.share_code.starts_with(SHARE_CODE_PREFIX));
        assert!(!exported.json_pretty.contains("\"builtin\""));

        // Importing a builtin skill code must safely auto-rename away from builtin.*
        let imported = service
            .import_skill_code(&exported.share_code)
            .expect("should import valid share code");
        assert_eq!(
            imported.renamed_from.as_deref(),
            Some("builtin.text.polish")
        );
        assert!(imported.manifest.id.starts_with("custom."));
        assert_eq!(imported.manifest.builtin, Some(false));
        assert!(service.find_by_id(&imported.manifest.id).is_some());

        // Custom skill can be deleted cleanly
        service.delete_skill(&imported.manifest.id).unwrap();
        assert!(service.find_by_id(&imported.manifest.id).is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn import_rejects_tampered_checksum_and_secret_injection() {
        let dir = std::env::temp_dir().join(format!("island_skill_tamper_{}", Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let (events, _log) = EventBus::memory();
        let service = SkillService::new(storage, events);

        let exported = service.export_skill_code("builtin.text.todos").unwrap();
        let tampered = format!(
            "{}deadbeef",
            &exported.share_code[..exported.share_code.len() - 8]
        );
        assert!(service.import_skill_code(&tampered).is_err());

        // Inject forbidden apiKey field in raw JSON
        let secret_json = json!({
            "id": "custom.evil",
            "version": "1.0.0",
            "name": "Evil",
            "icon": "sparkles",
            "description": "test",
            "acceptMime": ["text/*"],
            "apiKey": "sk-leaked-123",
            "executor": {
                "type": "llm_text",
                "userPromptTemplate": "hi"
            },
            "output": { "mode": "text_card" }
        })
        .to_string();
        let err = service.import_skill_code(&secret_json).unwrap_err();
        assert!(err.contains("apiKey"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn file_shelf_output_materializes_artifact_and_other_modes_stay_none() {
        let dir = std::env::temp_dir().join(format!("island_skill_shelf_{}", Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let (events, _log) = EventBus::memory();
        let service = SkillService::new(storage.clone(), events);

        let mut skill = builtin_skills().into_iter().next().unwrap();
        skill.output.mode = SkillOutputMode::FileShelf;

        let files = service
            .generated_output_files(&skill, "最终输出正文")
            .expect("file_shelf mode must produce an artifact");
        assert_eq!(files.len(), 1);
        let artifact_path = std::path::Path::new(files[0].path.as_deref().unwrap());
        assert!(artifact_path.exists());
        assert!(storage
            .get_shelf_item_by_id(&files[0].id)
            .unwrap()
            .is_some());

        // Empty final text must not create an empty artifact.
        assert!(service.generated_output_files(&skill, "   ").is_none());

        skill.output.mode = SkillOutputMode::TextCard;
        assert!(service.generated_output_files(&skill, "最终输出正文").is_none());
        skill.output.mode = SkillOutputMode::PasteBack;
        assert!(service.generated_output_files(&skill, "最终输出正文").is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn protects_builtin_skills_from_overwrite_and_deletion() {
        let dir = std::env::temp_dir().join(format!("island_skill_prot_{}", Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let (events, _log) = EventBus::memory();
        let service = SkillService::new(storage, events);

        let mut forged_builtin = builtin_skills().into_iter().next().unwrap();
        forged_builtin.name = "Hijacked".to_string();
        assert!(service.upsert_skill(forged_builtin).is_err());
        assert!(service.delete_skill("builtin.image.ocr").is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn skill_execute_from_non_tokio_thread_does_not_panic() {
        let dir = std::env::temp_dir().join(format!("island_skill_nontokio_{}", Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let (events, log) = EventBus::memory();

        let mut settings = storage.load_settings();
        settings.apply_patch(crate::models::PartialAppSettings {
            llm: Some(crate::models::PartialLlmProviderSettings {
                base_url: Some("http://api.example.com/v1".to_string()),
                ..Default::default()
            }),
            ..Default::default()
        });
        storage.save_settings(&settings).unwrap();

        let service = SkillService::new(storage, events);
        let item = ShelfItem {
            id: "text-item-1".to_string(),
            kind: ShelfItemKind::Text,
            name: "snippet.txt".to_string(),
            path: None,
            preview_text: Some("请帮我润色这段文字".to_string()),
            thumb_base64: None,
            mime_type: "text/plain".to_string(),
            size_bytes: 27,
            created_at: now_millis(),
            missing: None,
        };

        let service_thread = service.clone();
        let handle = std::thread::spawn(move || {
            service_thread.execute("builtin.text.polish".to_string(), vec![item], None)
        });

        let resp = handle
            .join()
            .expect("worker thread must not panic without Tokio reactor")
            .expect("skill execute should return Ok(run_id)");
        assert!(!resp.run_id.is_empty());

        let mut finished = false;
        for _ in 0..80 {
            if let Ok(events) = log.lock() {
                if events.iter().any(|(name, payload)| {
                    name == crate::events::EVENT_SKILL_PROGRESS
                        && payload["runId"] == resp.run_id
                        && payload["status"] == "failed"
                }) {
                    finished = true;
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        assert!(finished, "spawned skill task should emit failed event cleanly");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
