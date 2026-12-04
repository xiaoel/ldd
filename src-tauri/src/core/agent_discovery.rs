use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

use serde_json::{json, Map, Value};
use tracing::warn;
use uuid::Uuid;

use crate::core::storage::Storage;
use crate::events::EventBus;
use crate::models::{now_millis, today_start_millis, AiToolQuotaStatus, HookInstallResult, HookInstallStatus};

const HOOK_SCRIPT_FILENAME: &str = "island-claude-hook.mjs";
const HOOK_MARKER: &str = "island-claude-hook";
const AUTO_APPROVE_LOW_FLAG: &str = "--auto-approve-low";
const SOURCE_CLAUDE_CODE: &str = "claude-code";
const SOURCE_WORKBUDDY: &str = "workbuddy";
const WORKBUDDY_CONFIG_DIR_ENV: &str = "WORKBUDDY_CONFIG_DIR";
const JSONL_TAIL_BYTES: u64 = 128 * 1024;
const CLAUDE_DAILY_TOKEN_RING_BASELINE: f64 = 500_000.0;
const ACTIVE_WINDOW_MS: i64 = 5 * 60 * 1000;
const CURSOR_ACTIVE_WINDOW_MS: i64 = 10 * 60 * 1000;

#[derive(Clone)]
pub struct AgentDiscoveryService {
    storage: Storage,
    events: EventBus,
    last_snapshots: Arc<Mutex<Vec<AiToolQuotaStatus>>>,
}

impl AgentDiscoveryService {
    pub fn new(storage: Storage, events: EventBus) -> Self {
        Self {
            storage,
            events,
            last_snapshots: Arc::new(Mutex::new(Vec::new())),
        }
    }

    pub fn get_snapshots(&self) -> Vec<AiToolQuotaStatus> {
        if let Ok(guard) = self.last_snapshots.lock() {
            if !guard.is_empty() {
                return guard.clone();
            }
        }
        self.refresh_discovery()
    }

    pub fn refresh_discovery(&self) -> Vec<AiToolQuotaStatus> {
        let snapshots = self.scan_all();
        if let Ok(mut guard) = self.last_snapshots.lock() {
            *guard = snapshots.clone();
        }
        self.events.emit_agent_quotas_updated(snapshots.clone());
        snapshots
    }

    pub fn poll_once(&self) {
        let snapshots = self.scan_all();
        let changed = match self.last_snapshots.lock() {
            Ok(mut guard) => {
                if guard.is_empty() || !snapshots_meaningfully_equal(&guard, &snapshots) {
                    *guard = snapshots.clone();
                    true
                } else {
                    false
                }
            }
            Err(_) => false,
        };
        if changed {
            self.events.emit_agent_quotas_updated(snapshots);
        }
    }

    pub fn scan_all(&self) -> Vec<AiToolQuotaStatus> {
        let now = now_millis();
        let today_start = today_start_millis();
        let home = dirs::home_dir();
        let config = dirs::config_dir();

        vec![
            scan_claude_code(home.as_deref(), now, today_start),
            scan_workbuddy(home.as_deref(), now, today_start),
            scan_codex(home.as_deref(), now, today_start),
            scan_cursor(home.as_deref(), config.as_deref(), now, today_start),
            scan_antigravity(home.as_deref(), now, today_start),
        ]
    }

    pub fn hook_script_path(&self) -> PathBuf {
        self.storage
            .data_dir()
            .join("hooks")
            .join(HOOK_SCRIPT_FILENAME)
    }

    pub fn claude_settings_path() -> PathBuf {
        dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".claude")
            .join("settings.json")
    }

    pub fn workbuddy_settings_path() -> PathBuf {
        workbuddy_config_dir(dirs::home_dir().as_deref())
            .unwrap_or_else(|| PathBuf::from(".workbuddy"))
            .join("settings.json")
    }

    pub fn auth_file_path(&self) -> PathBuf {
        self.storage.data_dir().join("mcp-auth.json")
    }

    pub fn sync_installed_hook_script_if_needed(&self) -> Result<bool, String> {
        let claude_settings_path = Self::claude_settings_path();
        let workbuddy_settings_path = Self::workbuddy_settings_path();
        let script_path = self.hook_script_path();
        let auth_file_path = self.auth_file_path();
        sync_installed_hook_script_at_paths(
            &[&claude_settings_path, &workbuddy_settings_path],
            &script_path,
            &auth_file_path,
        )
    }

    pub fn get_hook_status(&self, mcp_port: u16) -> HookInstallStatus {
        let _ = self.sync_installed_hook_script_if_needed();
        let claude_settings_path = Self::claude_settings_path();
        let workbuddy_settings_path = Self::workbuddy_settings_path();
        let script_path = self.hook_script_path();
        get_hook_status_at(
            &claude_settings_path,
            &workbuddy_settings_path,
            &script_path,
            mcp_port,
        )
    }

    pub fn install_claude_code_hooks(
        &self,
        auto_approve_low_risk: bool,
        mcp_port: u16,
    ) -> Result<HookInstallResult, String> {
        let claude_settings_path = Self::claude_settings_path();
        let workbuddy_settings_path = Self::workbuddy_settings_path();
        let script_path = self.hook_script_path();
        let auth_file_path = self.auth_file_path();
        install_claude_code_hooks_at(
            &claude_settings_path,
            &workbuddy_settings_path,
            &script_path,
            &auth_file_path,
            auto_approve_low_risk,
            mcp_port,
        )
    }

    pub fn uninstall_claude_code_hooks(&self, mcp_port: u16) -> Result<HookInstallResult, String> {
        let claude_settings_path = Self::claude_settings_path();
        let workbuddy_settings_path = Self::workbuddy_settings_path();
        let script_path = self.hook_script_path();
        uninstall_claude_code_hooks_at(
            &claude_settings_path,
            &workbuddy_settings_path,
            &script_path,
            mcp_port,
        )
    }

    pub fn install_workbuddy_hooks(
        &self,
        auto_approve_low_risk: bool,
        mcp_port: u16,
    ) -> Result<HookInstallResult, String> {
        let claude_settings_path = Self::claude_settings_path();
        let workbuddy_settings_path = Self::workbuddy_settings_path();
        let script_path = self.hook_script_path();
        let auth_file_path = self.auth_file_path();
        install_workbuddy_hooks_at(
            &claude_settings_path,
            &workbuddy_settings_path,
            &script_path,
            &auth_file_path,
            auto_approve_low_risk,
            mcp_port,
        )
    }

    pub fn uninstall_workbuddy_hooks(&self, mcp_port: u16) -> Result<HookInstallResult, String> {
        let claude_settings_path = Self::claude_settings_path();
        let workbuddy_settings_path = Self::workbuddy_settings_path();
        let script_path = self.hook_script_path();
        uninstall_workbuddy_hooks_at(
            &claude_settings_path,
            &workbuddy_settings_path,
            &script_path,
            mcp_port,
        )
    }
}

fn snapshots_meaningfully_equal(a: &[AiToolQuotaStatus], b: &[AiToolQuotaStatus]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b.iter()).all(|(lhs, rhs)| {
        lhs.tool_id == rhs.tool_id
            && lhs.name == rhs.name
            && lhs.detected == rhs.detected
            && lhs.active_sessions == rhs.active_sessions
            && lhs.today_sessions == rhs.today_sessions
            && lhs.today_tokens == rhs.today_tokens
            && lhs.used_percent == rhs.used_percent
            && lhs.status_label == rhs.status_label
            && lhs.reset_hint == rhs.reset_hint
            && lhs.accent_hex == rhs.accent_hex
    })
}

fn status_label_for(detected: bool, active_sessions: u32) -> String {
    if active_sessions > 0 {
        "工作中".to_string()
    } else if detected {
        "已就绪".to_string()
    } else {
        "未检测到".to_string()
    }
}

fn file_mtime_millis(path: &Path) -> Option<i64> {
    let meta = fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?;
    let duration = modified.duration_since(UNIX_EPOCH).ok()?;
    i64::try_from(duration.as_millis()).ok()
}

fn collect_files_with_ext(dir: &Path, ext: &str, max_depth: usize, out: &mut Vec<PathBuf>) {
    if max_depth == 0 || !dir.is_dir() {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_files_with_ext(&path, ext, max_depth - 1, out);
        } else if path
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.eq_ignore_ascii_case(ext))
        {
            out.push(path);
        }
    }
}

pub(crate) fn parse_claude_jsonl_usage(path: &Path) -> u64 {
    let Ok(mut file) = File::open(path) else {
        return 0;
    };
    let Ok(len) = file.metadata().map(|m| m.len()) else {
        return 0;
    };
    if len == 0 {
        return 0;
    }

    let start_offset = len.saturating_sub(JSONL_TAIL_BYTES);
    if file.seek(SeekFrom::Start(start_offset)).is_err() {
        return 0;
    }

    let mut buf = Vec::with_capacity((len - start_offset) as usize);
    if file.read_to_end(&mut buf).is_err() {
        return 0;
    }

    let text = String::from_utf8_lossy(&buf);
    let mut total_tokens: u64 = 0;

    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || !trimmed.starts_with('{') {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let Some(usage) = val.get("message").and_then(|m| m.get("usage")) else {
            continue;
        };
        let input = usage
            .get("input_tokens")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let output = usage
            .get("output_tokens")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let cache_read = usage
            .get("cache_read_input_tokens")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        total_tokens = total_tokens
            .saturating_add(input)
            .saturating_add(output)
            .saturating_add(cache_read);
    }

    total_tokens
}

fn scan_claude_code(home: Option<&Path>, now: i64, today_start: i64) -> AiToolQuotaStatus {
    let claude_dir = home.map(|h| h.join(".claude"));
    let detected = claude_dir.as_ref().is_some_and(|p| p.exists());

    let mut active_sessions: u32 = 0;
    let mut today_sessions: u32 = 0;
    let mut today_tokens: u64 = 0;

    if let Some(projects_dir) = claude_dir.as_ref().map(|p| p.join("projects")) {
        if projects_dir.is_dir() {
            let mut files = Vec::new();
            collect_files_with_ext(&projects_dir, "jsonl", 3, &mut files);
            for path in files {
                let Some(mtime) = file_mtime_millis(&path) else {
                    continue;
                };
                if mtime >= today_start {
                    today_sessions = today_sessions.saturating_add(1);
                    today_tokens = today_tokens.saturating_add(parse_claude_jsonl_usage(&path));
                }
                if now.saturating_sub(mtime) <= ACTIVE_WINDOW_MS {
                    active_sessions = active_sessions.saturating_add(1);
                }
            }
        }
    }

    let used_percent = if today_tokens > 0 {
        Some(((today_tokens as f64 / CLAUDE_DAILY_TOKEN_RING_BASELINE) * 100.0).clamp(4.0, 100.0))
    } else {
        None
    };

    AiToolQuotaStatus {
        tool_id: "claude-code".to_string(),
        name: "Claude Code".to_string(),
        detected,
        active_sessions,
        today_sessions,
        today_tokens: if today_tokens > 0 {
            Some(today_tokens)
        } else {
            None
        },
        used_percent,
        status_label: status_label_for(detected, active_sessions),
        reset_hint: Some("本地今日统计".to_string()),
        accent_hex: "#D97757".to_string(),
        updated_at: now,
    }
}

fn workbuddy_config_dir(home: Option<&Path>) -> Option<PathBuf> {
    if let Ok(env_dir) = std::env::var(WORKBUDDY_CONFIG_DIR_ENV) {
        let trimmed = env_dir.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }
    home.map(|h| h.join(".workbuddy"))
}

fn scan_workbuddy(home: Option<&Path>, now: i64, today_start: i64) -> AiToolQuotaStatus {
    let config_dir = workbuddy_config_dir(home);
    scan_workbuddy_in(config_dir.as_deref(), now, today_start)
}

pub(crate) fn scan_workbuddy_in(
    workbuddy_dir: Option<&Path>,
    now: i64,
    today_start: i64,
) -> AiToolQuotaStatus {
    let detected = workbuddy_dir.is_some_and(|p| p.exists());

    let mut active_sessions: u32 = 0;
    let mut today_sessions: u32 = 0;

    if let Some(projects_dir) = workbuddy_dir.map(|p| p.join("projects")) {
        if projects_dir.is_dir() {
            let mut files = Vec::new();
            collect_files_with_ext(&projects_dir, "jsonl", 4, &mut files);
            for path in files {
                let Some(mtime) = file_mtime_millis(&path) else {
                    continue;
                };
                if mtime >= today_start {
                    today_sessions = today_sessions.saturating_add(1);
                }
                if now.saturating_sub(mtime) <= ACTIVE_WINDOW_MS {
                    active_sessions = active_sessions.saturating_add(1);
                }
            }
        }
    }

    if let Some(sessions_dir) = workbuddy_dir.map(|p| p.join("sessions")) {
        if sessions_dir.is_dir() {
            let mut session_files = Vec::new();
            collect_files_with_ext(&sessions_dir, "json", 2, &mut session_files);
            let mut active_from_sessions: u32 = 0;
            let mut today_from_sessions: u32 = 0;
            for path in session_files {
                let Some(mtime) = file_mtime_millis(&path) else {
                    continue;
                };
                if mtime >= today_start {
                    today_from_sessions = today_from_sessions.saturating_add(1);
                }
                if now.saturating_sub(mtime) <= ACTIVE_WINDOW_MS {
                    active_from_sessions = active_from_sessions.saturating_add(1);
                }
            }
            active_sessions = active_sessions.max(active_from_sessions);
            today_sessions = today_sessions.max(today_from_sessions);
        }
    }

    AiToolQuotaStatus {
        tool_id: SOURCE_WORKBUDDY.to_string(),
        name: "WorkBuddy".to_string(),
        detected,
        active_sessions,
        today_sessions,
        today_tokens: None,
        used_percent: None,
        status_label: status_label_for(detected, active_sessions),
        reset_hint: Some("本地今日统计".to_string()),
        accent_hex: "#0EA5E9".to_string(),
        updated_at: now,
    }
}

fn scan_codex(home: Option<&Path>, now: i64, today_start: i64) -> AiToolQuotaStatus {
    let codex_dir = home.map(|h| h.join(".codex"));
    let detected = codex_dir.as_ref().is_some_and(|p| p.exists());

    let mut active_sessions: u32 = 0;
    let mut today_sessions: u32 = 0;

    if let Some(sessions_dir) = codex_dir.as_ref().map(|p| p.join("sessions")) {
        if sessions_dir.is_dir() {
            let mut files = Vec::new();
            collect_files_with_ext(&sessions_dir, "jsonl", 4, &mut files);
            for path in files {
                let Some(mtime) = file_mtime_millis(&path) else {
                    continue;
                };
                if mtime >= today_start {
                    today_sessions = today_sessions.saturating_add(1);
                }
                if now.saturating_sub(mtime) <= ACTIVE_WINDOW_MS {
                    active_sessions = active_sessions.saturating_add(1);
                }
            }
        }
    }

    AiToolQuotaStatus {
        tool_id: "codex".to_string(),
        name: "Codex".to_string(),
        detected,
        active_sessions,
        today_sessions,
        today_tokens: None,
        used_percent: None,
        status_label: status_label_for(detected, active_sessions),
        reset_hint: Some("本地今日统计".to_string()),
        accent_hex: "#10B981".to_string(),
        updated_at: now,
    }
}

fn scan_cursor(
    home: Option<&Path>,
    config: Option<&Path>,
    now: i64,
    today_start: i64,
) -> AiToolQuotaStatus {
    let global_storage = config.map(|c| c.join("Cursor").join("User").join("globalStorage"));
    let dot_cursor = home.map(|h| h.join(".cursor"));

    let detected = global_storage.as_ref().is_some_and(|p| p.exists())
        || dot_cursor.as_ref().is_some_and(|p| p.exists());

    let mut active_sessions: u32 = 0;
    let mut today_sessions: u32 = 0;

    if let Some(state_db) = global_storage.as_ref().map(|p| p.join("state.vscdb")) {
        if let Some(mtime) = file_mtime_millis(&state_db) {
            if mtime >= today_start {
                today_sessions = 1;
            }
            if now.saturating_sub(mtime) <= CURSOR_ACTIVE_WINDOW_MS {
                active_sessions = 1;
            }
        }
    }

    AiToolQuotaStatus {
        tool_id: "cursor".to_string(),
        name: "Cursor".to_string(),
        detected,
        active_sessions,
        today_sessions,
        today_tokens: None,
        used_percent: None,
        status_label: status_label_for(detected, active_sessions),
        reset_hint: Some("本地状态检测".to_string()),
        accent_hex: "#38BDF8".to_string(),
        updated_at: now,
    }
}

fn scan_antigravity(home: Option<&Path>, now: i64, today_start: i64) -> AiToolQuotaStatus {
    let candidates: Vec<PathBuf> = home
        .map(|h| {
            vec![
                h.join(".gemini").join("antigravity"),
                h.join(".paseo"),
                h.join(".antigravity"),
            ]
        })
        .unwrap_or_default();

    let detected = candidates.iter().any(|p| p.exists());
    let mut active_sessions: u32 = 0;
    let mut today_sessions: u32 = 0;

    for dir in &candidates {
        if !dir.is_dir() {
            continue;
        }
        if let Some(mtime) = file_mtime_millis(dir) {
            if mtime >= today_start {
                today_sessions = today_sessions.max(1);
            }
            if now.saturating_sub(mtime) <= ACTIVE_WINDOW_MS {
                active_sessions = active_sessions.max(1);
            }
        }
    }

    AiToolQuotaStatus {
        tool_id: "antigravity".to_string(),
        name: "Antigravity".to_string(),
        detected,
        active_sessions,
        today_sessions,
        today_tokens: None,
        used_percent: None,
        status_label: status_label_for(detected, active_sessions),
        reset_hint: Some("本地状态检测".to_string()),
        accent_hex: "#A78BFA".to_string(),
        updated_at: now,
    }
}

// ============================================================================
// Claude Code & WorkBuddy Native Hooks Installer
// ============================================================================

fn build_hook_command_for(
    script_path: &Path,
    source: &str,
    auto_approve_low_risk: bool,
) -> String {
    let normalized = script_path.to_string_lossy().replace('\\', "/");
    if auto_approve_low_risk {
        format!("node \"{normalized}\" --source={source} {AUTO_APPROVE_LOW_FLAG}")
    } else {
        format!("node \"{normalized}\" --source={source}")
    }
}

fn build_hook_script_source(auth_file_path: &Path) -> String {
    let auth_path_json =
        serde_json::to_string(&auth_file_path.to_string_lossy().into_owned())
            .unwrap_or_else(|_| "\"\"".to_string());

    format!(
        r#"import fs from 'node:fs';
import http from 'node:http';

const AUTH_FILE_PATH = {auth_path_json};
const AUTO_APPROVE_LOW = process.argv.includes('--auto-approve-low');

function readStdin() {{
  return new Promise((resolve) => {{
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {{ data += chunk; }});
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(''));
  }});
}}

function readAuth() {{
  try {{
    const raw = fs.readFileSync(AUTH_FILE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.port !== 'number' || typeof parsed.token !== 'string') {{
      return null;
    }}
    return parsed;
  }} catch {{
    return null;
  }}
}}

function postJson(port, token, path, body, timeoutMs) {{
  return new Promise((resolve) => {{
    const payload = JSON.stringify(body);
    const req = http.request(
      {{
        hostname: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: {{
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          'Authorization': `Bearer ${{token}}`,
        }},
        timeout: timeoutMs,
      }},
      (res) => {{
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {{ raw += chunk; }});
        res.on('end', () => {{
          try {{
            resolve({{ ok: res.statusCode >= 200 && res.statusCode < 300, data: JSON.parse(raw) }});
          }} catch {{
            resolve({{ ok: false, data: null }});
          }}
        }});
      }}
    );
    req.on('timeout', () => {{
      req.destroy();
      resolve({{ ok: false, data: null }});
    }});
    req.on('error', () => resolve({{ ok: false, data: null }}));
    req.write(payload);
    req.end();
  }});
}}

const HIGH_RISK_PATTERNS = [
  /rm\s+-rf/i,
  /git\s+push\s+--force/i,
  /git\s+push\s+-f\b/i,
  /git\s+reset\s+--hard/i,
  /Remove-Item/i,
  /del\s+\/s/i,
  /\bformat\s+/i,
  /DROP\s+TABLE/i,
  /DROP\s+DATABASE/i,
  /\bmkfs\b/i,
];

const EDIT_TOOL_NAMES = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

function classifyRisk(toolName, toolInput) {{
  const name = String(toolName || '');
  const lower = name.toLowerCase();
  if (lower === 'bash' || lower === 'execute_command') {{
    const cmd = typeof toolInput?.command === 'string'
      ? toolInput.command
      : JSON.stringify(toolInput || {{}});
    if (HIGH_RISK_PATTERNS.some((re) => re.test(cmd))) {{
      return 'high';
    }}
    return 'medium';
  }}
  if (EDIT_TOOL_NAMES.has(name)) {{
    return 'medium';
  }}
  return 'low';
}}

function shouldRequestApproval(permissionMode, toolName, risk) {{
  if (permissionMode === 'bypassPermissions' || permissionMode === 'dontAsk') {{
    return false;
  }}
  if (permissionMode === 'auto') {{
    return risk === 'high';
  }}
  if (permissionMode === 'acceptEdits') {{
    if (EDIT_TOOL_NAMES.has(String(toolName || ''))) {{
      return false;
    }}
    return risk === 'high' || (risk === 'medium' && !AUTO_APPROVE_LOW);
  }}
  return risk === 'high' || (risk === 'medium' && !AUTO_APPROVE_LOW);
}}

function summarizeInput(toolInput, cwd) {{
  if (toolInput && typeof toolInput.command === 'string') {{
    return toolInput.command.slice(0, 240);
  }}
  if (toolInput && typeof toolInput.file_path === 'string') {{
    return toolInput.file_path.slice(0, 240);
  }}
  if (typeof cwd === 'string' && cwd) {{
    return cwd.slice(0, 240);
  }}
  return '';
}}

function resolveSource(event) {{
  const arg = process.argv.find((a) => a.startsWith('--source='));
  if (arg) {{
    const val = arg.slice('--source='.length).trim().toLowerCase();
    if (val === 'workbuddy' || val === 'claude-code') {{
      return val;
    }}
  }}
  const transcriptPath = typeof event?.transcript_path === 'string'
    ? event.transcript_path.toLowerCase()
    : '';
  if (transcriptPath.includes('.workbuddy')) {{
    return 'workbuddy';
  }}
  return 'claude-code';
}}

async function main() {{
  const rawStdin = await readStdin();
  if (!rawStdin.trim()) {{
    process.exit(0);
  }}

  let event;
  try {{
    event = JSON.parse(rawStdin);
  }} catch {{
    process.exit(0);
  }}

  const auth = readAuth();
  if (!auth) {{
    process.exit(0);
  }}

  const hookEvent = event.hook_event_name || '';
  const source = resolveSource(event);
  const displayName = source === 'workbuddy' ? 'WorkBuddy' : 'Claude Code';
  const taskPrefix = source === 'workbuddy' ? 'workbuddy' : 'claude';
  const taskId = event.session_id ? `${{taskPrefix}}-${{event.session_id}}` : `${{taskPrefix}}-hook`;
  const toolName = event.tool_name || '';
  const detail = summarizeInput(event.tool_input, event.cwd);

  if (hookEvent === 'PreToolUse' || hookEvent === 'PostToolUse' || hookEvent === 'Stop') {{
    const stage = hookEvent === 'Stop' ? 'done' : 'running_tool';
    const title = toolName ? `${{displayName}} · ${{toolName}}` : displayName;
    await postJson(
      auth.port,
      auth.token,
      '/webhook/status',
      {{
        taskId,
        source,
        title,
        stage,
        detail: detail || undefined,
      }},
      3000
    );
  }}

  if (hookEvent === 'PreToolUse') {{
    const permissionMode = String(event.permission_mode || 'default');
    const risk = classifyRisk(toolName, event.tool_input);
    const needsApproval = shouldRequestApproval(permissionMode, toolName, risk);
    if (needsApproval) {{
      const res = await postJson(
        auth.port,
        auth.token,
        '/webhook/approval',
        {{
          taskId,
          source,
          risk,
          actionTitle: `${{displayName}}: ${{toolName || 'Tool'}}`,
          payloadPreview: detail || JSON.stringify(event.tool_input || {{}}).slice(0, 240),
          timeoutSec: 115,
        }},
        115000
      );
      if (res.ok && res.data && typeof res.data.decision === 'string') {{
        if (res.data.decision === 'approve') {{
          process.stdout.write(JSON.stringify({{
            hookSpecificOutput: {{
              hookEventName: 'PreToolUse',
              permissionDecision: 'allow',
            }},
          }}));
        }} else {{
          process.stdout.write(JSON.stringify({{
            hookSpecificOutput: {{
              hookEventName: 'PreToolUse',
              permissionDecision: 'deny',
              permissionDecisionReason: 'Denied via IslandAI P0 Gate',
            }},
          }}));
        }}
      }}
    }}
  }}

  process.exit(0);
}}

main().catch(() => process.exit(0));
"#
    )
}

fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create directory {}: {e}", parent.display()))?;
    }
    let tmp_name = format!(
        "{}.tmp.{}",
        target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file"),
        &Uuid::new_v4().to_string()[..8]
    );
    let tmp_path = target.with_file_name(tmp_name);
    fs::write(&tmp_path, bytes)
        .map_err(|e| format!("Failed to write temp file {}: {e}", tmp_path.display()))?;
    if let Err(err) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!(
            "Failed to atomically replace {}: {err}",
            target.display()
        ));
    }
    Ok(())
}

fn find_island_hook_command(settings: &Value) -> Option<String> {
    let hooks_obj = settings.get("hooks")?.as_object()?;
    for event_val in hooks_obj.values() {
        let Some(matchers) = event_val.as_array() else {
            continue;
        };
        for matcher in matchers {
            let Some(hooks_arr) = matcher.get("hooks").and_then(|v| v.as_array()) else {
                continue;
            };
            for hook in hooks_arr {
                if let Some(cmd) = hook.get("command").and_then(|v| v.as_str()) {
                    if cmd.contains(HOOK_SCRIPT_FILENAME) || cmd.contains(HOOK_MARKER) {
                        return Some(cmd.to_string());
                    }
                }
            }
        }
    }
    None
}

fn remove_island_hooks_from_value(settings: &mut Value) {
    let Some(root) = settings.as_object_mut() else {
        return;
    };
    let Some(hooks_obj) = root.get_mut("hooks").and_then(|v| v.as_object_mut()) else {
        return;
    };

    let event_keys: Vec<String> = hooks_obj.keys().cloned().collect();
    for key in event_keys {
        let Some(matchers) = hooks_obj.get_mut(&key).and_then(|v| v.as_array_mut()) else {
            continue;
        };
        matchers.retain_mut(|matcher| {
            let Some(hooks_arr) = matcher.get_mut("hooks").and_then(|v| v.as_array_mut()) else {
                return true;
            };
            hooks_arr.retain(|hook| {
                let cmd = hook.get("command").and_then(|v| v.as_str()).unwrap_or("");
                !cmd.contains(HOOK_MARKER)
            });
            !hooks_arr.is_empty()
        });
        if matchers.is_empty() {
            hooks_obj.remove(&key);
        }
    }
}

fn settings_has_island_hook(settings_path: &Path) -> Result<bool, String> {
    if !settings_path.exists() {
        return Ok(false);
    }
    let raw = fs::read_to_string(settings_path)
        .map_err(|e| format!("Failed to read {}: {e}", settings_path.display()))?;
    if raw.trim().is_empty() {
        return Ok(false);
    }
    let settings: Value = serde_json::from_str(&raw)
        .map_err(|e| format!("Failed to parse {}: {e}", settings_path.display()))?;
    Ok(find_island_hook_command(&settings).is_some())
}

pub(crate) fn sync_installed_hook_script_at_paths(
    settings_paths: &[&Path],
    script_path: &Path,
    auth_file_path: &Path,
) -> Result<bool, String> {
    let mut any_installed = false;
    let mut first_err: Option<String> = None;

    for settings_path in settings_paths {
        match settings_has_island_hook(settings_path) {
            Ok(true) => {
                any_installed = true;
                break;
            }
            Ok(false) => {}
            Err(err) => {
                if first_err.is_none() {
                    first_err = Some(err);
                }
            }
        }
    }

    if !any_installed {
        if let Some(err) = first_err {
            return Err(err);
        }
        return Ok(false);
    }

    let expected = build_hook_script_source(auth_file_path);
    if let Ok(existing) = fs::read_to_string(script_path) {
        if existing == expected {
            return Ok(false);
        }
    }

    atomic_write_bytes(script_path, expected.as_bytes())?;
    Ok(true)
}

#[cfg(test)]
pub(crate) fn sync_installed_hook_script_at(
    settings_path: &Path,
    script_path: &Path,
    auth_file_path: &Path,
) -> Result<bool, String> {
    sync_installed_hook_script_at_paths(&[settings_path], script_path, auth_file_path)
}

fn read_hook_install_state(settings_path: &Path) -> (bool, bool) {
    let Ok(raw) = fs::read_to_string(settings_path) else {
        return (false, false);
    };
    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        return (false, false);
    };
    let Some(cmd) = find_island_hook_command(&val) else {
        return (false, false);
    };
    (true, cmd.contains(AUTO_APPROVE_LOW_FLAG))
}

pub(crate) fn get_hook_status_at(
    claude_settings_path: &Path,
    workbuddy_settings_path: &Path,
    script_path: &Path,
    mcp_port: u16,
) -> HookInstallStatus {
    let (claude_code_installed, auto_approve_low_risk) =
        read_hook_install_state(claude_settings_path);
    let (workbuddy_installed, workbuddy_auto_approve_low_risk) =
        read_hook_install_state(workbuddy_settings_path);

    HookInstallStatus {
        claude_code_installed,
        claude_settings_path: claude_settings_path.to_string_lossy().into_owned(),
        hook_script_path: script_path.to_string_lossy().into_owned(),
        auto_approve_low_risk,
        mcp_port,
        workbuddy_installed,
        workbuddy_settings_path: workbuddy_settings_path.to_string_lossy().into_owned(),
        workbuddy_auto_approve_low_risk,
    }
}

fn install_hooks_at(
    settings_path: &Path,
    script_path: &Path,
    auth_file_path: &Path,
    source: &str,
    auto_approve_low_risk: bool,
) -> Result<(), String> {
    let script_src = build_hook_script_source(auth_file_path);
    atomic_write_bytes(script_path, script_src.as_bytes())?;

    let mut settings: Value = if settings_path.exists() {
        let backup_path = settings_path.with_file_name("settings.json.island-bak");
        if !backup_path.exists() {
            if let Err(err) = fs::copy(settings_path, &backup_path) {
                warn!(error = %err, "Failed to create settings backup");
            }
        }
        let raw = fs::read_to_string(settings_path)
            .map_err(|e| format!("Failed to read {}: {e}", settings_path.display()))?;
        if raw.trim().is_empty() {
            Value::Object(Map::new())
        } else {
            serde_json::from_str(&raw)
                .map_err(|e| format!("Failed to parse {}: {e}", settings_path.display()))?
        }
    } else {
        Value::Object(Map::new())
    };

    if !settings.is_object() {
        return Err(format!(
            "{} must contain a JSON object",
            settings_path.display()
        ));
    }

    remove_island_hooks_from_value(&mut settings);

    let command = build_hook_command_for(script_path, source, auto_approve_low_risk);
    let root = settings.as_object_mut().expect("verified object");
    let hooks_val = root
        .entry("hooks")
        .or_insert_with(|| Value::Object(Map::new()));
    if !hooks_val.is_object() {
        *hooks_val = Value::Object(Map::new());
    }
    let hooks_obj = hooks_val.as_object_mut().expect("hooks object");

    for event_name in ["PreToolUse", "PostToolUse", "Stop"] {
        let arr_val = hooks_obj
            .entry(event_name)
            .or_insert_with(|| Value::Array(Vec::new()));
        if !arr_val.is_array() {
            *arr_val = Value::Array(Vec::new());
        }
        let arr = arr_val.as_array_mut().expect("event hook array");
        arr.push(json!({
            "matcher": "*",
            "hooks": [
                {
                    "type": "command",
                    "command": command,
                }
            ]
        }));
    }

    let pretty = serde_json::to_string_pretty(&settings)
        .map_err(|e| format!("Failed to serialize settings: {e}"))?;
    atomic_write_bytes(settings_path, pretty.as_bytes())
}

fn uninstall_hooks_at(
    settings_path: &Path,
    other_settings_path: Option<&Path>,
    script_path: &Path,
) -> Result<(), String> {
    if settings_path.exists() {
        let raw = fs::read_to_string(settings_path)
            .map_err(|e| format!("Failed to read {}: {e}", settings_path.display()))?;
        if !raw.trim().is_empty() {
            let mut settings: Value = serde_json::from_str(&raw)
                .map_err(|e| format!("Failed to parse {}: {e}", settings_path.display()))?;
            remove_island_hooks_from_value(&mut settings);
            let pretty = serde_json::to_string_pretty(&settings)
                .map_err(|e| format!("Failed to serialize settings: {e}"))?;
            atomic_write_bytes(settings_path, pretty.as_bytes())?;
        }
    }

    let other_still_installed = other_settings_path
        .is_some_and(|p| matches!(settings_has_island_hook(p), Ok(true)));
    if !other_still_installed && script_path.exists() {
        fs::remove_file(script_path)
            .map_err(|e| format!("Failed to remove {}: {e}", script_path.display()))?;
    }

    Ok(())
}

pub(crate) fn install_claude_code_hooks_at(
    claude_settings_path: &Path,
    workbuddy_settings_path: &Path,
    script_path: &Path,
    auth_file_path: &Path,
    auto_approve_low_risk: bool,
    mcp_port: u16,
) -> Result<HookInstallResult, String> {
    install_hooks_at(
        claude_settings_path,
        script_path,
        auth_file_path,
        SOURCE_CLAUDE_CODE,
        auto_approve_low_risk,
    )?;
    let status = get_hook_status_at(
        claude_settings_path,
        workbuddy_settings_path,
        script_path,
        mcp_port,
    );
    Ok(HookInstallResult {
        ok: true,
        message: "已成功安装 Claude Code Hooks".to_string(),
        status,
    })
}

pub(crate) fn uninstall_claude_code_hooks_at(
    claude_settings_path: &Path,
    workbuddy_settings_path: &Path,
    script_path: &Path,
    mcp_port: u16,
) -> Result<HookInstallResult, String> {
    uninstall_hooks_at(
        claude_settings_path,
        Some(workbuddy_settings_path),
        script_path,
    )?;
    let status = get_hook_status_at(
        claude_settings_path,
        workbuddy_settings_path,
        script_path,
        mcp_port,
    );
    Ok(HookInstallResult {
        ok: true,
        message: "已卸载 Claude Code Hooks".to_string(),
        status,
    })
}

pub(crate) fn install_workbuddy_hooks_at(
    claude_settings_path: &Path,
    workbuddy_settings_path: &Path,
    script_path: &Path,
    auth_file_path: &Path,
    auto_approve_low_risk: bool,
    mcp_port: u16,
) -> Result<HookInstallResult, String> {
    install_hooks_at(
        workbuddy_settings_path,
        script_path,
        auth_file_path,
        SOURCE_WORKBUDDY,
        auto_approve_low_risk,
    )?;
    let status = get_hook_status_at(
        claude_settings_path,
        workbuddy_settings_path,
        script_path,
        mcp_port,
    );
    Ok(HookInstallResult {
        ok: true,
        message: "已成功安装 WorkBuddy Hooks".to_string(),
        status,
    })
}

pub(crate) fn uninstall_workbuddy_hooks_at(
    claude_settings_path: &Path,
    workbuddy_settings_path: &Path,
    script_path: &Path,
    mcp_port: u16,
) -> Result<HookInstallResult, String> {
    uninstall_hooks_at(
        workbuddy_settings_path,
        Some(claude_settings_path),
        script_path,
    )?;
    let status = get_hook_status_at(
        claude_settings_path,
        workbuddy_settings_path,
        script_path,
        mcp_port,
    );
    Ok(HookInstallResult {
        ok: true,
        message: "已卸载 WorkBuddy Hooks".to_string(),
        status,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_hooks_install_is_idempotent_and_preserves_existing_hooks() {
        let dir =
            std::env::temp_dir().join(format!("island_hooks_test_{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let settings_path = dir.join("settings.json");
        let workbuddy_settings_path = dir.join("workbuddy_settings.json");
        let script_path = dir.join("hooks").join(HOOK_SCRIPT_FILENAME);
        let auth_path = dir.join("mcp-auth.json");

        let existing = json!({
            "theme": "dark",
            "hooks": {
                "PreToolUse": [
                    {
                        "matcher": "Bash",
                        "hooks": [
                            { "type": "command", "command": "echo custom-user-hook" }
                        ]
                    }
                ]
            }
        });
        fs::write(&settings_path, serde_json::to_string_pretty(&existing).unwrap()).unwrap();

        // First install with auto_approve_low_risk = true
        let res1 = install_claude_code_hooks_at(
            &settings_path,
            &workbuddy_settings_path,
            &script_path,
            &auth_path,
            true,
            37421,
        )
        .unwrap();
        assert!(res1.ok);
        assert!(res1.status.claude_code_installed);
        assert!(res1.status.auto_approve_low_risk);
        assert!(!res1.status.workbuddy_installed);
        assert!(script_path.exists());
        assert!(dir.join("settings.json.island-bak").exists());

        // Second install (idempotent, switching auto_approve_low_risk = false)
        let res2 = install_claude_code_hooks_at(
            &settings_path,
            &workbuddy_settings_path,
            &script_path,
            &auth_path,
            false,
            37421,
        )
        .unwrap();
        assert!(res2.ok);
        assert!(res2.status.claude_code_installed);
        assert!(!res2.status.auto_approve_low_risk);

        let parsed: Value =
            serde_json::from_str(&fs::read_to_string(&settings_path).unwrap()).unwrap();
        assert_eq!(parsed["theme"], "dark");
        let pre = parsed["hooks"]["PreToolUse"].as_array().unwrap();
        assert_eq!(pre.len(), 2, "must keep 1 custom hook + 1 island hook");
        assert_eq!(
            pre[0]["hooks"][0]["command"].as_str(),
            Some("echo custom-user-hook")
        );
        assert!(
            pre[1]["hooks"][0]["command"]
                .as_str()
                .unwrap()
                .contains("--source=claude-code")
        );

        // Uninstall removes only IslandAI hooks and deletes script
        let res3 = uninstall_claude_code_hooks_at(
            &settings_path,
            &workbuddy_settings_path,
            &script_path,
            37421,
        )
        .unwrap();
        assert!(res3.ok);
        assert!(!res3.status.claude_code_installed);
        assert!(!script_path.exists());

        let after_uninstall: Value =
            serde_json::from_str(&fs::read_to_string(&settings_path).unwrap()).unwrap();
        assert_eq!(after_uninstall["theme"], "dark");
        let pre_after = after_uninstall["hooks"]["PreToolUse"].as_array().unwrap();
        assert_eq!(pre_after.len(), 1);
        assert_eq!(
            pre_after[0]["hooks"][0]["command"].as_str(),
            Some("echo custom-user-hook")
        );
        assert!(after_uninstall["hooks"].get("PostToolUse").is_none());
        assert!(after_uninstall["hooks"].get("Stop").is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn workbuddy_hooks_install_is_idempotent_and_coexists_with_claude_code() {
        let dir =
            std::env::temp_dir().join(format!("island_wb_hooks_test_{}", Uuid::new_v4()));
        let claude_dir = dir.join(".claude");
        let workbuddy_dir = dir.join(".workbuddy");
        fs::create_dir_all(&claude_dir).unwrap();
        fs::create_dir_all(&workbuddy_dir).unwrap();

        let claude_settings = claude_dir.join("settings.json");
        let workbuddy_settings = workbuddy_dir.join("settings.json");
        let script_path = dir.join("hooks").join(HOOK_SCRIPT_FILENAME);
        let auth_path = dir.join("mcp-auth.json");

        let wb_existing = json!({
            "claw": { "legacyOwnerUid": "u1" },
            "sandbox": { "extraAllowWrite": ["/tmp/x"] },
            "enabledPlugins": { "sheetagent@workbuddy-builtin": true },
            "hooks": {
                "PreToolUse": [
                    {
                        "matcher": "Bash",
                        "hooks": [{ "type": "command", "command": "echo wb-custom" }]
                    }
                ]
            }
        });
        fs::write(
            &workbuddy_settings,
            serde_json::to_string_pretty(&wb_existing).unwrap(),
        )
        .unwrap();

        // Install both Claude Code and WorkBuddy
        let claude_res = install_claude_code_hooks_at(
            &claude_settings,
            &workbuddy_settings,
            &script_path,
            &auth_path,
            false,
            37421,
        )
        .unwrap();
        assert!(claude_res.status.claude_code_installed);
        assert!(!claude_res.status.workbuddy_installed);

        let wb_res1 = install_workbuddy_hooks_at(
            &claude_settings,
            &workbuddy_settings,
            &script_path,
            &auth_path,
            true,
            37421,
        )
        .unwrap();
        assert!(wb_res1.ok);
        assert!(wb_res1.status.claude_code_installed);
        assert!(wb_res1.status.workbuddy_installed);
        assert!(wb_res1.status.workbuddy_auto_approve_low_risk);
        assert!(workbuddy_dir.join("settings.json.island-bak").exists());
        assert!(script_path.exists());

        // Idempotent reinstall switching auto_approve_low_risk = false
        let wb_res2 = install_workbuddy_hooks_at(
            &claude_settings,
            &workbuddy_settings,
            &script_path,
            &auth_path,
            false,
            37421,
        )
        .unwrap();
        assert!(wb_res2.status.workbuddy_installed);
        assert!(!wb_res2.status.workbuddy_auto_approve_low_risk);

        let parsed_wb: Value =
            serde_json::from_str(&fs::read_to_string(&workbuddy_settings).unwrap()).unwrap();
        assert_eq!(parsed_wb["claw"]["legacyOwnerUid"], "u1");
        assert_eq!(parsed_wb["sandbox"]["extraAllowWrite"][0], "/tmp/x");
        assert_eq!(
            parsed_wb["enabledPlugins"]["sheetagent@workbuddy-builtin"],
            true
        );
        let pre = parsed_wb["hooks"]["PreToolUse"].as_array().unwrap();
        assert_eq!(pre.len(), 2);
        assert!(
            pre[1]["hooks"][0]["command"]
                .as_str()
                .unwrap()
                .contains("--source=workbuddy")
        );

        // Uninstalling WorkBuddy while Claude Code is still installed MUST keep shared script
        let un_wb = uninstall_workbuddy_hooks_at(
            &claude_settings,
            &workbuddy_settings,
            &script_path,
            37421,
        )
        .unwrap();
        assert!(!un_wb.status.workbuddy_installed);
        assert!(un_wb.status.claude_code_installed);
        assert!(
            script_path.exists(),
            "shared script must remain while Claude Code still uses it"
        );

        // Uninstalling Claude Code now deletes the shared script
        let un_claude = uninstall_claude_code_hooks_at(
            &claude_settings,
            &workbuddy_settings,
            &script_path,
            37421,
        )
        .unwrap();
        assert!(!un_claude.status.claude_code_installed);
        assert!(!un_claude.status.workbuddy_installed);
        assert!(
            !script_path.exists(),
            "shared script must be deleted once both tools uninstall"
        );

        // Reverse order: reinstall both, uninstall Claude Code first -> script kept, then WorkBuddy -> deleted
        install_claude_code_hooks_at(
            &claude_settings,
            &workbuddy_settings,
            &script_path,
            &auth_path,
            true,
            37421,
        )
        .unwrap();
        install_workbuddy_hooks_at(
            &claude_settings,
            &workbuddy_settings,
            &script_path,
            &auth_path,
            true,
            37421,
        )
        .unwrap();

        let un_claude_first = uninstall_claude_code_hooks_at(
            &claude_settings,
            &workbuddy_settings,
            &script_path,
            37421,
        )
        .unwrap();
        assert!(!un_claude_first.status.claude_code_installed);
        assert!(un_claude_first.status.workbuddy_installed);
        assert!(
            script_path.exists(),
            "shared script must remain while WorkBuddy still uses it"
        );

        let un_wb_second = uninstall_workbuddy_hooks_at(
            &claude_settings,
            &workbuddy_settings,
            &script_path,
            37421,
        )
        .unwrap();
        assert!(!un_wb_second.status.workbuddy_installed);
        assert!(!script_path.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parse_claude_jsonl_usage_sums_tail_tokens() {
        let dir =
            std::env::temp_dir().join(format!("island_jsonl_test_{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let jsonl_path = dir.join("session.jsonl");

        let lines = [
            r#"{"type":"user","message":{"role":"user","content":"hi"}}"#,
            r#"{"type":"assistant","message":{"usage":{"input_tokens":120,"output_tokens":45,"cache_read_input_tokens":300}}}"#,
            r#"not-valid-json"#,
            r#"{"type":"assistant","message":{"usage":{"input_tokens":80,"output_tokens":20}}}"#,
        ]
        .join("\n");
        fs::write(&jsonl_path, lines).unwrap();

        let tokens = parse_claude_jsonl_usage(&jsonl_path);
        assert_eq!(tokens, 120 + 45 + 300 + 80 + 20);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn scan_all_returns_all_five_tools_without_panicking() {
        let dir =
            std::env::temp_dir().join(format!("island_scan_test_{}", Uuid::new_v4()));
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let (events, _log) = EventBus::memory();
        let service = AgentDiscoveryService::new(storage, events);

        let snapshots = service.scan_all();
        assert_eq!(snapshots.len(), 5);
        let ids: Vec<&str> = snapshots.iter().map(|s| s.tool_id.as_str()).collect();
        assert_eq!(
            ids,
            vec!["claude-code", "workbuddy", "codex", "cursor", "antigravity"]
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn scan_workbuddy_detects_projects_and_active_sessions() {
        let dir =
            std::env::temp_dir().join(format!("island_wb_scan_test_{}", Uuid::new_v4()));
        let missing = dir.join("missing");
        let now = now_millis();
        let today_start = today_start_millis();

        let not_detected = scan_workbuddy_in(Some(&missing), now, today_start);
        assert_eq!(not_detected.tool_id, "workbuddy");
        assert_eq!(not_detected.name, "WorkBuddy");
        assert_eq!(not_detected.accent_hex, "#0EA5E9");
        assert!(!not_detected.detected);
        assert_eq!(not_detected.status_label, "未检测到");

        let wb_dir = dir.join(".workbuddy");
        let proj_dir = wb_dir.join("projects").join("demo-proj");
        let sess_dir = wb_dir.join("sessions");
        fs::create_dir_all(&proj_dir).unwrap();
        fs::create_dir_all(&sess_dir).unwrap();
        fs::write(proj_dir.join("s1.jsonl"), "{}\n").unwrap();
        fs::write(sess_dir.join("12345.json"), "{}").unwrap();

        let detected = scan_workbuddy_in(Some(&wb_dir), now_millis(), today_start_millis());
        assert!(detected.detected);
        assert!(detected.today_sessions >= 1);
        assert!(detected.active_sessions >= 1);
        assert_eq!(detected.status_label, "工作中");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sync_installed_hook_script_refreshes_stale_script_only_when_installed() {
        let dir = std::env::temp_dir().join(format!("island_sync_hook_test_{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let settings_path = dir.join("settings.json");
        let workbuddy_settings_path = dir.join("workbuddy_settings.json");
        let script_path = dir.join("hooks").join(HOOK_SCRIPT_FILENAME);
        let auth_path = dir.join("mcp-auth.json");

        // 1. Missing settings.json -> no-op, does not create script
        assert!(!sync_installed_hook_script_at(&settings_path, &script_path, &auth_path).unwrap());
        assert!(!script_path.exists());

        // 2. settings.json without IslandAI hook -> no-op, does not create script
        let custom_only = json!({
            "hooks": {
                "PreToolUse": [
                    {
                        "matcher": "Bash",
                        "hooks": [{ "type": "command", "command": "echo other-hook" }]
                    }
                ]
            }
        });
        fs::write(
            &settings_path,
            serde_json::to_string_pretty(&custom_only).unwrap(),
        )
        .unwrap();
        assert!(!sync_installed_hook_script_at(&settings_path, &script_path, &auth_path).unwrap());
        assert!(!script_path.exists());

        // 3. Installed hook with stale script -> refreshes to latest source
        install_claude_code_hooks_at(
            &settings_path,
            &workbuddy_settings_path,
            &script_path,
            &auth_path,
            false,
            37421,
        )
        .unwrap();
        fs::write(&script_path, "// stale v1 hook script\n").unwrap();
        assert!(sync_installed_hook_script_at(&settings_path, &script_path, &auth_path).unwrap());
        let expected = build_hook_script_source(&auth_path);
        assert_eq!(fs::read_to_string(&script_path).unwrap(), expected);

        // 4. Already up-to-date -> returns Ok(false)
        assert!(!sync_installed_hook_script_at(&settings_path, &script_path, &auth_path).unwrap());

        // 5. Missing script while installed in settings -> recreates script
        fs::remove_file(&script_path).unwrap();
        assert!(sync_installed_hook_script_at(&settings_path, &script_path, &auth_path).unwrap());
        assert_eq!(fs::read_to_string(&script_path).unwrap(), expected);

        // 6. Multi-path sync updates when ONLY WorkBuddy is installed
        uninstall_claude_code_hooks_at(
            &settings_path,
            &workbuddy_settings_path,
            &script_path,
            37421,
        )
        .unwrap();
        install_workbuddy_hooks_at(
            &settings_path,
            &workbuddy_settings_path,
            &script_path,
            &auth_path,
            true,
            37421,
        )
        .unwrap();
        fs::write(&script_path, "// stale workbuddy-only script\n").unwrap();
        assert!(sync_installed_hook_script_at_paths(
            &[&settings_path, &workbuddy_settings_path],
            &script_path,
            &auth_path,
        )
        .unwrap());
        assert_eq!(fs::read_to_string(&script_path).unwrap(), expected);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn generated_hook_script_respects_permission_modes() {
        use std::io::{BufRead, BufReader, Write};
        use std::net::{TcpListener, TcpStream};
        use std::process::{Command, Stdio};
        use std::sync::atomic::{AtomicBool, Ordering};

        let Ok(node_check) = Command::new("node").arg("--version").output() else {
            return;
        };
        if !node_check.status.success() {
            return;
        }

        let dir = std::env::temp_dir().join(format!("island_hook_node_test_{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let script_path = dir.join(HOOK_SCRIPT_FILENAME);
        let auth_path = dir.join("mcp-auth.json");

        let source = build_hook_script_source(&auth_path);
        fs::write(&script_path, &source).unwrap();

        let syntax_status = Command::new("node")
            .arg("--check")
            .arg(&script_path)
            .status()
            .unwrap();
        assert!(syntax_status.success(), "generated ESM script must pass `node --check`");

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        fs::write(
            &auth_path,
            serde_json::to_string(&json!({ "port": port, "token": "test-token" })).unwrap(),
        )
        .unwrap();

        let recorded_requests: Arc<Mutex<Vec<(String, Value)>>> =
            Arc::new(Mutex::new(Vec::new()));
        let recorded_clone = Arc::clone(&recorded_requests);
        let stop_flag = Arc::new(AtomicBool::new(false));
        let stop_clone = Arc::clone(&stop_flag);

        let server_handle = std::thread::spawn(move || {
            for stream in listener.incoming() {
                if stop_clone.load(Ordering::Relaxed) {
                    break;
                }
                let Ok(mut stream) = stream else {
                    break;
                };
                let mut reader = BufReader::new(&mut stream);
                let mut request_line = String::new();
                if reader.read_line(&mut request_line).is_err() || request_line.is_empty() {
                    continue;
                }
                let req_path = request_line
                    .split_whitespace()
                    .nth(1)
                    .unwrap_or("")
                    .to_string();

                let mut content_length: usize = 0;
                loop {
                    let mut header = String::new();
                    if reader.read_line(&mut header).is_err() {
                        break;
                    }
                    if header == "\r\n" || header == "\n" || header.is_empty() {
                        break;
                    }
                    if let Some((k, v)) = header.split_once(':') {
                        if k.trim().eq_ignore_ascii_case("content-length") {
                            content_length = v.trim().parse().unwrap_or(0);
                        }
                    }
                }
                let mut body_json = Value::Null;
                if content_length > 0 {
                    let mut body = vec![0u8; content_length];
                    if reader.read_exact(&mut body).is_ok() {
                        body_json = serde_json::from_slice(&body).unwrap_or(Value::Null);
                    }
                }

                if req_path.starts_with("/webhook/") {
                    recorded_clone
                        .lock()
                        .unwrap()
                        .push((req_path.clone(), body_json));
                }

                let resp_body = if req_path == "/webhook/approval" {
                    r#"{"decision":"approve"}"#
                } else {
                    r#"{"ok":true}"#
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    resp_body.len(),
                    resp_body
                );
                let _ = stream.write_all(resp.as_bytes());
                let _ = stream.flush();
            }
        });

        let run_hook_with_args =
            |extra_args: &[&str], payload: Value| -> (Vec<(String, Value)>, String) {
                recorded_requests.lock().unwrap().clear();
                let mut cmd = Command::new("node");
                cmd.arg(&script_path);
                for arg in extra_args {
                    cmd.arg(arg);
                }
                let mut child = cmd
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .spawn()
                    .unwrap();
                {
                    let mut stdin = child.stdin.take().unwrap();
                    stdin
                        .write_all(serde_json::to_string(&payload).unwrap().as_bytes())
                        .unwrap();
                }
                let output = child.wait_with_output().unwrap();
                assert!(
                    output.status.success(),
                    "hook exited non-zero: {}",
                    String::from_utf8_lossy(&output.stderr)
                );
                let reqs = recorded_requests.lock().unwrap().clone();
                let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
                (reqs, stdout)
            };

        let run_hook = |auto_approve_low: bool, payload: Value| -> (Vec<String>, String) {
            let args: Vec<&str> = if auto_approve_low {
                vec![AUTO_APPROVE_LOW_FLAG]
            } else {
                Vec::new()
            };
            let (reqs, stdout) = run_hook_with_args(&args, payload);
            (reqs.into_iter().map(|(p, _)| p).collect(), stdout)
        };

        // auto mode: Write / NotebookEdit / normal Bash do NOT request approval
        for (tool_name, tool_input) in [
            ("Write", json!({ "file_path": "a.txt" })),
            ("NotebookEdit", json!({ "notebook_path": "nb.ipynb" })),
            ("Bash", json!({ "command": "ls -la" })),
        ] {
            let (paths, stdout) = run_hook(
                false,
                json!({
                    "hook_event_name": "PreToolUse",
                    "permission_mode": "auto",
                    "session_id": "s1",
                    "tool_name": tool_name,
                    "tool_input": tool_input,
                }),
            );
            assert_eq!(paths, vec!["/webhook/status"]);
            assert!(stdout.is_empty(), "auto mode must not emit permissionDecision for {tool_name}");
        }

        // auto mode: high-risk Bash MUST request approval
        let (paths, stdout) = run_hook(
            false,
            json!({
                "hook_event_name": "PreToolUse",
                "permission_mode": "auto",
                "session_id": "s1",
                "tool_name": "Bash",
                "tool_input": { "command": "rm -rf /tmp/x" },
            }),
        );
        assert_eq!(paths, vec!["/webhook/status", "/webhook/approval"]);
        assert!(stdout.contains("\"permissionDecision\":\"allow\""));

        // bypassPermissions & dontAsk: even high-risk Bash does NOT request approval
        for mode in ["bypassPermissions", "dontAsk"] {
            let (paths, stdout) = run_hook(
                false,
                json!({
                    "hook_event_name": "PreToolUse",
                    "permission_mode": mode,
                    "session_id": "s1",
                    "tool_name": "Bash",
                    "tool_input": { "command": "rm -rf /tmp/x" },
                }),
            );
            assert_eq!(paths, vec!["/webhook/status"]);
            assert!(stdout.is_empty(), "{mode} must not emit permissionDecision");
        }

        // acceptEdits: NotebookEdit/Write bypassed, normal Bash still requests approval when !AUTO_APPROVE_LOW
        let (paths, stdout) = run_hook(
            false,
            json!({
                "hook_event_name": "PreToolUse",
                "permission_mode": "acceptEdits",
                "session_id": "s1",
                "tool_name": "NotebookEdit",
                "tool_input": { "notebook_path": "nb.ipynb" },
            }),
        );
        assert_eq!(paths, vec!["/webhook/status"]);
        assert!(stdout.is_empty());

        let (paths, stdout) = run_hook(
            false,
            json!({
                "hook_event_name": "PreToolUse",
                "permission_mode": "acceptEdits",
                "session_id": "s1",
                "tool_name": "Bash",
                "tool_input": { "command": "ls -la" },
            }),
        );
        assert_eq!(paths, vec!["/webhook/status", "/webhook/approval"]);
        assert!(stdout.contains("\"permissionDecision\":\"allow\""));

        // default mode respects AUTO_APPROVE_LOW for medium-risk tools
        let (paths, _) = run_hook(
            false,
            json!({
                "hook_event_name": "PreToolUse",
                "permission_mode": "default",
                "session_id": "s1",
                "tool_name": "Write",
                "tool_input": { "file_path": "a.txt" },
            }),
        );
        assert_eq!(paths, vec!["/webhook/status", "/webhook/approval"]);

        let (paths, stdout) = run_hook(
            true,
            json!({
                "hook_event_name": "PreToolUse",
                "permission_mode": "default",
                "session_id": "s1",
                "tool_name": "Write",
                "tool_input": { "file_path": "a.txt" },
            }),
        );
        assert_eq!(paths, vec!["/webhook/status"]);
        assert!(stdout.is_empty());

        // --source=workbuddy sets source='workbuddy' and title/actionTitle prefix 'WorkBuddy'
        let (reqs, _) = run_hook_with_args(
            &["--source=workbuddy"],
            json!({
                "hook_event_name": "PreToolUse",
                "permission_mode": "default",
                "session_id": "wb1",
                "tool_name": "Bash",
                "tool_input": { "command": "rm -rf /tmp/x" },
            }),
        );
        assert_eq!(reqs.len(), 2);
        assert_eq!(reqs[0].1["source"], "workbuddy");
        assert_eq!(reqs[0].1["taskId"], "workbuddy-wb1");
        assert_eq!(reqs[0].1["title"], "WorkBuddy · Bash");
        assert_eq!(reqs[1].1["source"], "workbuddy");
        assert_eq!(reqs[1].1["actionTitle"], "WorkBuddy: Bash");

        // Fallback detection via transcript_path containing .workbuddy
        let (reqs, _) = run_hook_with_args(
            &[],
            json!({
                "hook_event_name": "PreToolUse",
                "permission_mode": "auto",
                "session_id": "wb2",
                "transcript_path": "C:\\Users\\demo\\.workbuddy\\projects\\p\\wb2.jsonl",
                "tool_name": "Read",
                "tool_input": { "file_path": "README.md" },
            }),
        );
        assert_eq!(reqs.len(), 1);
        assert_eq!(reqs[0].1["source"], "workbuddy");
        assert_eq!(reqs[0].1["title"], "WorkBuddy · Read");

        // Default / --source=claude-code sets source='claude-code' and prefix 'Claude Code'
        let (reqs, _) = run_hook_with_args(
            &["--source=claude-code"],
            json!({
                "hook_event_name": "PreToolUse",
                "permission_mode": "auto",
                "session_id": "cc1",
                "tool_name": "Read",
                "tool_input": { "file_path": "README.md" },
            }),
        );
        assert_eq!(reqs.len(), 1);
        assert_eq!(reqs[0].1["source"], "claude-code");
        assert_eq!(reqs[0].1["taskId"], "claude-cc1");
        assert_eq!(reqs[0].1["title"], "Claude Code · Read");

        stop_flag.store(true, Ordering::Relaxed);
        let _ = TcpStream::connect(("127.0.0.1", port));
        let _ = server_handle.join();
        let _ = fs::remove_dir_all(&dir);
    }
}
