use std::cmp::Reverse;
use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{Request, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tracing::{info, warn};
use uuid::Uuid;

use crate::core::guard::NotificationGuardService;
use crate::core::shelf::ShelfService;
use crate::core::storage::{ApprovalLogEntry, Storage};
use crate::events::EventBus;
use crate::models::{
    now_millis, AgentStage, AgentTaskState, ApprovalDecision, ApprovalExpiredPayload,
    ApprovalRequest, ApprovalRisk, GuardIngestPayload, IslandNotificationPayload,
    McpConnectionInfo, NotificationTone,
};

pub const DEFAULT_MCP_PORT: u16 = 37421;
const MCP_PORT_SCAN_LIMIT: u16 = 32;
const DEFAULT_APPROVAL_TIMEOUT_SEC: u64 = 120;
const MAX_PENDING_APPROVALS: usize = 32;
const MAX_TRACKED_TASKS: usize = 100;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpAuthFile {
    pub port: u16,
    pub token: String,
    pub endpoint_url: String,
}

struct PendingApproval {
    request: ApprovalRequest,
    responder: oneshot::Sender<(ApprovalDecision, Option<String>)>,
}

/// RAII guard that removes a pending approval and emits `agent://approval-expired`
/// if the awaiting HTTP/MCP client disconnects and drops the future before resolution.
struct PendingApprovalGuard {
    request_id: String,
    pending_approvals: Arc<Mutex<HashMap<String, PendingApproval>>>,
    events: EventBus,
    resolved: bool,
}

impl PendingApprovalGuard {
    fn mark_resolved(&mut self) {
        self.resolved = true;
    }
}

impl Drop for PendingApprovalGuard {
    fn drop(&mut self) {
        if self.resolved {
            return;
        }
        let removed = self
            .pending_approvals
            .lock()
            .ok()
            .and_then(|mut guard| guard.remove(&self.request_id))
            .is_some();
        if removed {
            self.events.emit_approval_expired(ApprovalExpiredPayload {
                request_id: self.request_id.clone(),
            });
        }
    }
}

#[derive(Clone)]
pub struct McpService {
    port: Arc<Mutex<u16>>,
    token: String,
    auth_file_path: PathBuf,
    storage: Storage,
    shelf: ShelfService,
    guard: NotificationGuardService,
    events: EventBus,
    tasks: Arc<Mutex<HashMap<String, AgentTaskState>>>,
    pending_approvals: Arc<Mutex<HashMap<String, PendingApproval>>>,
}

impl McpService {
    pub fn new(
        preferred_port: u16,
        storage: Storage,
        shelf: ShelfService,
        guard: NotificationGuardService,
        events: EventBus,
    ) -> Self {
        let auth_file_path = storage.data_dir().join("mcp-auth.json");
        let token = load_or_generate_token(&auth_file_path);
        let initial_port = if preferred_port >= 1024 {
            preferred_port
        } else {
            DEFAULT_MCP_PORT
        };

        Self {
            port: Arc::new(Mutex::new(initial_port)),
            token,
            auth_file_path,
            storage,
            shelf,
            guard,
            events,
            tasks: Arc::new(Mutex::new(HashMap::new())),
            pending_approvals: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    #[cfg(test)]
    pub fn token(&self) -> &str {
        &self.token
    }

    #[cfg(test)]
    pub fn pending_approval_count(&self) -> usize {
        self.pending_approvals
            .lock()
            .map(|g| g.len())
            .unwrap_or(0)
    }

    pub fn current_port(&self) -> u16 {
        self.port.lock().map(|g| *g).unwrap_or(DEFAULT_MCP_PORT)
    }

    pub fn router(&self) -> Router {
        Router::new()
            .route("/mcp", post(handle_mcp_jsonrpc))
            .route("/webhook/status", post(handle_webhook_status))
            .route("/webhook/approval", post(handle_webhook_approval))
            .route("/webhook/deliver", post(handle_webhook_deliver))
            .route("/webhook/notify", post(handle_webhook_notify))
            .route("/webhook/message", post(handle_webhook_message))
            .route_layer(middleware::from_fn_with_state(
                self.clone(),
                bearer_auth_middleware,
            ))
            .with_state(self.clone())
    }

    /// Binds strictly to `127.0.0.1:<port>` (auto-incrementing on conflict), atomically
    /// persists `mcp-auth.json`, and spawns the Axum server task.
    pub async fn start_server(&self) -> Result<u16, String> {
        let start_port = self.current_port();
        let mut bound_listener: Option<(TcpListener, u16)> = None;

        for offset in 0..MCP_PORT_SCAN_LIMIT {
            let Some(candidate) = start_port.checked_add(offset) else {
                break;
            };
            let addr = SocketAddr::from(([127, 0, 0, 1], candidate));
            match TcpListener::bind(addr).await {
                Ok(listener) => {
                    bound_listener = Some((listener, candidate));
                    break;
                }
                Err(_) => continue,
            }
        }

        let (listener, actual_port) = bound_listener.ok_or_else(|| {
            format!("Failed to bind local MCP server on 127.0.0.1 starting from port {start_port}")
        })?;

        if let Ok(mut guard) = self.port.lock() {
            *guard = actual_port;
        }
        self.persist_auth_file(actual_port);

        let app = self.router();
        info!(port = actual_port, "Embedded MCP server listening on 127.0.0.1");

        tokio::spawn(async move {
            if let Err(err) = axum::serve(listener, app).await {
                warn!(error = %err, "Embedded MCP server stopped with error");
            }
        });

        Ok(actual_port)
    }

    fn persist_auth_file(&self, port: u16) {
        let auth = McpAuthFile {
            port,
            token: self.token.clone(),
            endpoint_url: format!("http://127.0.0.1:{port}/mcp"),
        };
        let Ok(json) = serde_json::to_string_pretty(&auth) else {
            return;
        };
        if let Some(parent) = self.auth_file_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }

        let tmp_path = self
            .auth_file_path
            .with_extension(format!("json.tmp.{}", &Uuid::new_v4().to_string()[..8]));

        if let Err(err) = std::fs::write(&tmp_path, json.as_bytes()) {
            warn!(error = %err, "Failed to write temporary mcp-auth file");
            return;
        }

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&tmp_path, std::fs::Permissions::from_mode(0o600));
        }

        if let Err(err) = std::fs::rename(&tmp_path, &self.auth_file_path) {
            warn!(error = %err, "Failed to atomically rename mcp-auth.json");
            let _ = std::fs::remove_file(&tmp_path);
        }
    }

    pub fn verify_bearer(&self, headers: &HeaderMap) -> bool {
        let Some(auth_val) = headers.get(header::AUTHORIZATION) else {
            return false;
        };
        let Ok(auth_str) = auth_val.to_str() else {
            return false;
        };
        let Some(candidate) = auth_str.strip_prefix("Bearer ") else {
            return false;
        };
        constant_time_eq(candidate.trim().as_bytes(), self.token.as_bytes())
    }

    pub fn get_connection_info(&self) -> McpConnectionInfo {
        let port = self.current_port();
        let endpoint_url = format!("http://127.0.0.1:{port}/mcp");
        let snippet = json!({
            "mcpServers": {
                "island-ai": {
                    "type": "http",
                    "url": endpoint_url,
                    "headers": {
                        "Authorization": format!("Bearer {}", self.token)
                    }
                }
            }
        });
        McpConnectionInfo {
            port,
            token: self.token.clone(),
            config_snippet: serde_json::to_string_pretty(&snippet).unwrap_or_default(),
            endpoint_url: Some(endpoint_url),
        }
    }

    pub fn list_tasks(&self) -> Vec<AgentTaskState> {
        let mut items: Vec<AgentTaskState> = self
            .tasks
            .lock()
            .map(|g| g.values().cloned().collect())
            .unwrap_or_default();
        items.sort_by_key(|item| Reverse(item.updated_at));
        items
    }

    // ------------------------------------------------------------------------
    // Core MCP Tool Implementations
    // ------------------------------------------------------------------------

    pub fn report_status(&self, input: ReportStatusInput) -> Value {
        let state = AgentTaskState {
            task_id: input.task_id,
            source: input.source,
            title: input.title,
            stage: input.stage,
            progress: input.progress.map(|p| p.clamp(0.0, 100.0)),
            detail: input.detail,
            tokens_used: input.tokens_used,
            updated_at: now_millis(),
        };

        {
            if let Ok(mut guard) = self.tasks.lock() {
                guard.insert(state.task_id.clone(), state.clone());
                prune_tracked_tasks(&mut guard, MAX_TRACKED_TASKS);
            }
        }
        self.events.emit_agent_task_updated(state);
        json!({ "ok": true })
    }

    pub async fn request_approval(&self, input: RequestApprovalInput) -> Value {
        let request_id = Uuid::new_v4().to_string();
        let timeout_sec = input
            .timeout_sec
            .unwrap_or(DEFAULT_APPROVAL_TIMEOUT_SEC)
            .clamp(1, 600);
        let created_at = now_millis();

        let request = ApprovalRequest {
            request_id: request_id.clone(),
            task_id: input.task_id,
            source: input.source,
            risk: input.risk,
            action_title: input.action_title,
            payload_preview: input.payload_preview,
            timeout_sec,
            created_at,
        };

        let (tx, rx) = oneshot::channel::<(ApprovalDecision, Option<String>)>();
        {
            let Ok(mut guard) = self.pending_approvals.lock() else {
                return json!({
                    "decision": "deny",
                    "note": "Internal approval state unavailable",
                    "decidedAt": now_millis(),
                });
            };
            if guard.len() >= MAX_PENDING_APPROVALS {
                return json!({
                    "decision": "deny",
                    "note": "Too many concurrent pending approval requests",
                    "decidedAt": now_millis(),
                });
            }
            guard.insert(
                request_id.clone(),
                PendingApproval {
                    request: request.clone(),
                    responder: tx,
                },
            );
        }

        let mut guard = PendingApprovalGuard {
            request_id: request_id.clone(),
            pending_approvals: Arc::clone(&self.pending_approvals),
            events: self.events.clone(),
            resolved: false,
        };

        // Update tracked agent task stage without holding the lock across event emission.
        let waiting_task = {
            self.tasks.lock().ok().and_then(|mut tasks| {
                let task = tasks.get_mut(&request.task_id)?;
                task.stage = AgentStage::WaitingApproval;
                task.updated_at = created_at;
                Some(task.clone())
            })
        };
        if let Some(task) = waiting_task {
            self.events.emit_agent_task_updated(task);
        }

        self.events.emit_approval_requested(request.clone());

        let (decision_str, note, next_stage) =
            match tokio::time::timeout(Duration::from_secs(timeout_sec), rx).await {
                Ok(Ok((decision, note))) => {
                    guard.mark_resolved();
                    let stage = match decision {
                        ApprovalDecision::Approve => AgentStage::RunningTool,
                        ApprovalDecision::Deny => AgentStage::Error,
                    };
                    (decision.as_str().to_string(), note, stage)
                }
                Ok(Err(_)) => {
                    guard.mark_resolved();
                    (
                        "deny".to_string(),
                        Some("Approval channel closed".to_string()),
                        AgentStage::Error,
                    )
                }
                Err(_) => {
                    guard.mark_resolved();
                    if let Ok(mut pending) = self.pending_approvals.lock() {
                        pending.remove(&request_id);
                    }
                    self.events.emit_approval_expired(ApprovalExpiredPayload {
                        request_id: request_id.clone(),
                    });
                    ("timeout".to_string(), None, AgentStage::Error)
                }
            };

        let decided_at = now_millis();

        // Update tracked agent task stage post-decision without holding the lock across emit.
        let resolved_task = {
            self.tasks.lock().ok().and_then(|mut tasks| {
                let task = tasks.get_mut(&request.task_id)?;
                task.stage = next_stage;
                task.updated_at = decided_at;
                Some(task.clone())
            })
        };
        if let Some(task) = resolved_task {
            self.events.emit_agent_task_updated(task);
        }

        let log_entry = ApprovalLogEntry {
            request_id: request.request_id,
            task_id: request.task_id,
            source: request.source,
            risk: request.risk.as_str().to_string(),
            action_title: request.action_title,
            payload_preview: request.payload_preview,
            decision: decision_str.clone(),
            note: note.clone(),
            created_at: request.created_at,
            decided_at,
        };
        if let Err(err) = self.storage.insert_approval_log(&log_entry) {
            warn!(error = %err, "Failed to persist MCP approval audit log");
        }

        let mut resp = json!({
            "decision": decision_str,
            "decidedAt": decided_at,
        });
        if let Some(n) = note {
            resp["note"] = json!(n);
        }
        resp
    }

    pub fn respond_approval(
        &self,
        request_id: &str,
        decision: ApprovalDecision,
        note: Option<String>,
    ) -> Result<(), String> {
        let pending = self
            .pending_approvals
            .lock()
            .map_err(|_| "Approval lock poisoned".to_string())?
            .remove(request_id)
            .ok_or_else(|| format!("Approval request {request_id} is no longer pending"))?;

        let _ = pending.request.request_id;
        pending
            .responder
            .send((decision, note))
            .map_err(|_| "Approval caller already timed out".to_string())
    }

    pub fn deliver_artifact(&self, input: DeliverArtifactInput) -> Result<Value, String> {
        let paths = input.file_path.map(|p| vec![p]);
        let added = self.shelf.add_items(paths, input.text_content)?;
        let item = added
            .into_iter()
            .next()
            .ok_or_else(|| "deliver_artifact requires filePath or textContent".to_string())?;

        self.events.emit_notify(IslandNotificationPayload {
            id: Uuid::new_v4().to_string(),
            title: format!("Agent 已交付成品：{}", input.title),
            body: Some(format!("{} 已放入 AirShelf，可随时拖走使用", item.name)),
            tone: NotificationTone::Good,
            created_at: now_millis(),
        });

        Ok(json!({
            "ok": true,
            "shelfItemId": item.id,
        }))
    }

    pub fn notify(&self, input: NotifyInput) -> Value {
        self.events.emit_notify(IslandNotificationPayload {
            id: Uuid::new_v4().to_string(),
            title: input.title,
            body: input.body,
            tone: input.tone.unwrap_or(NotificationTone::Info),
            created_at: now_millis(),
        });
        json!({ "ok": true })
    }

    pub fn ingest_guard_message(&self, input: GuardIngestPayload) -> Result<Value, String> {
        let msg = self.guard.ingest_message(input)?;
        Ok(json!({
            "ok": true,
            "id": msg.id,
            "priority": msg.priority,
            "matchedKeyword": msg.matched_keyword,
        }))
    }
}

fn prune_tracked_tasks(tasks: &mut HashMap<String, AgentTaskState>, limit: usize) {
    while tasks.len() > limit {
        // Prefer evicting oldest terminal (done/error) tasks first
        let oldest_terminal = tasks
            .iter()
            .filter(|(_, t)| matches!(t.stage, AgentStage::Done | AgentStage::Error))
            .min_by_key(|(_, t)| t.updated_at)
            .map(|(k, _)| k.clone());

        let evict_key = oldest_terminal.or_else(|| {
            tasks
                .iter()
                .min_by_key(|(_, t)| t.updated_at)
                .map(|(k, _)| k.clone())
        });

        if let Some(key) = evict_key {
            tasks.remove(&key);
        } else {
            break;
        }
    }
}

// ============================================================================
// Tool Input DTOs
// ============================================================================

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportStatusInput {
    pub task_id: String,
    pub source: String,
    pub title: String,
    pub stage: AgentStage,
    pub progress: Option<f64>,
    pub detail: Option<String>,
    pub tokens_used: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestApprovalInput {
    pub task_id: String,
    pub source: String,
    pub risk: ApprovalRisk,
    pub action_title: String,
    pub payload_preview: String,
    pub timeout_sec: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliverArtifactInput {
    #[allow(dead_code)]
    pub task_id: String,
    pub title: String,
    pub file_path: Option<String>,
    pub text_content: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotifyInput {
    pub title: String,
    pub body: Option<String>,
    pub tone: Option<NotificationTone>,
}

#[derive(Debug, Deserialize)]
struct JsonRpcRequest {
    #[allow(dead_code)]
    jsonrpc: Option<String>,
    id: Option<Value>,
    method: String,
    params: Option<Value>,
}

// ============================================================================
// Axum Auth Middleware & Route Handlers
// ============================================================================

async fn bearer_auth_middleware(
    State(mcp): State<McpService>,
    req: Request,
    next: Next,
) -> Response {
    if !mcp.verify_bearer(req.headers()) {
        return unauthorized_json().into_response();
    }
    next.run(req).await
}

async fn handle_mcp_jsonrpc(
    State(mcp): State<McpService>,
    Json(req): Json<JsonRpcRequest>,
) -> (StatusCode, Json<Value>) {
    let id = req.id.clone().unwrap_or(Value::Null);

    match req.method.as_str() {
        "initialize" => (
            StatusCode::OK,
            Json(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "capabilities": {
                        "tools": { "listChanged": false }
                    },
                    "serverInfo": {
                        "name": "IslandAI",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }
            })),
        ),
        "notifications/initialized" => (
            StatusCode::OK,
            Json(json!({ "jsonrpc": "2.0", "result": {} })),
        ),
        "ping" => (
            StatusCode::OK,
            Json(json!({ "jsonrpc": "2.0", "id": id, "result": {} })),
        ),
        "tools/list" => (
            StatusCode::OK,
            Json(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "tools": mcp_tool_definitions()
                }
            })),
        ),
        "tools/call" => {
            let params = req.params.unwrap_or_else(|| json!({}));
            let tool_name = params
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let arguments = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));

            match dispatch_mcp_tool(&mcp, tool_name, arguments).await {
                Ok(structured) => {
                    let text = serde_json::to_string(&structured).unwrap_or_default();
                    (
                        StatusCode::OK,
                        Json(json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": {
                                "content": [{ "type": "text", "text": text }],
                                "structuredContent": structured,
                                "isError": false
                            }
                        })),
                    )
                }
                Err(err) => (
                    StatusCode::OK,
                    Json(json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "content": [{ "type": "text", "text": err }],
                            "isError": true
                        }
                    })),
                ),
            }
        }
        other => (
            StatusCode::OK,
            Json(json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": {
                    "code": -32601,
                    "message": format!("Method not found: {other}")
                }
            })),
        ),
    }
}

async fn dispatch_mcp_tool(
    mcp: &McpService,
    tool_name: &str,
    arguments: Value,
) -> Result<Value, String> {
    match tool_name {
        "island_report_status" => {
            let input: ReportStatusInput = serde_json::from_value(arguments)
                .map_err(|e| format!("Invalid island_report_status arguments: {e}"))?;
            Ok(mcp.report_status(input))
        }
        "island_request_approval" => {
            let input: RequestApprovalInput = serde_json::from_value(arguments)
                .map_err(|e| format!("Invalid island_request_approval arguments: {e}"))?;
            Ok(mcp.request_approval(input).await)
        }
        "island_deliver_artifact" => {
            let input: DeliverArtifactInput = serde_json::from_value(arguments)
                .map_err(|e| format!("Invalid island_deliver_artifact arguments: {e}"))?;
            mcp.deliver_artifact(input)
        }
        "island_notify" => {
            let input: NotifyInput = serde_json::from_value(arguments)
                .map_err(|e| format!("Invalid island_notify arguments: {e}"))?;
            Ok(mcp.notify(input))
        }
        "island_ingest_message" => {
            let input: GuardIngestPayload = serde_json::from_value(arguments)
                .map_err(|e| format!("Invalid island_ingest_message arguments: {e}"))?;
            mcp.ingest_guard_message(input)
        }
        unknown => Err(format!("Unknown MCP tool: {unknown}")),
    }
}

async fn handle_webhook_status(
    State(mcp): State<McpService>,
    Json(input): Json<ReportStatusInput>,
) -> (StatusCode, Json<Value>) {
    (StatusCode::OK, Json(mcp.report_status(input)))
}

async fn handle_webhook_approval(
    State(mcp): State<McpService>,
    Json(input): Json<RequestApprovalInput>,
) -> (StatusCode, Json<Value>) {
    (StatusCode::OK, Json(mcp.request_approval(input).await))
}

async fn handle_webhook_deliver(
    State(mcp): State<McpService>,
    Json(input): Json<DeliverArtifactInput>,
) -> (StatusCode, Json<Value>) {
    match mcp.deliver_artifact(input) {
        Ok(val) => (StatusCode::OK, Json(val)),
        Err(err) => (StatusCode::BAD_REQUEST, Json(json!({ "error": err }))),
    }
}

async fn handle_webhook_notify(
    State(mcp): State<McpService>,
    Json(input): Json<NotifyInput>,
) -> (StatusCode, Json<Value>) {
    (StatusCode::OK, Json(mcp.notify(input)))
}

async fn handle_webhook_message(
    State(mcp): State<McpService>,
    Json(input): Json<GuardIngestPayload>,
) -> (StatusCode, Json<Value>) {
    match mcp.ingest_guard_message(input) {
        Ok(val) => (StatusCode::OK, Json(val)),
        Err(err) => (StatusCode::BAD_REQUEST, Json(json!({ "error": err }))),
    }
}

fn unauthorized_json() -> (StatusCode, Json<Value>) {
    (
        StatusCode::UNAUTHORIZED,
        Json(json!({ "error": "Unauthorized: missing or invalid Bearer token" })),
    )
}

fn mcp_tool_definitions() -> Value {
    json!([
        {
            "name": "island_report_status",
            "description": "Report live AI agent task stage, progress, and token usage to IslandAI Dynamic Island.",
            "inputSchema": {
                "type": "object",
                "required": ["taskId", "source", "title", "stage"],
                "properties": {
                    "taskId": { "type": "string" },
                    "source": { "type": "string" },
                    "title": { "type": "string" },
                    "stage": {
                        "type": "string",
                        "enum": ["thinking", "running_tool", "waiting_approval", "done", "error"]
                    },
                    "progress": { "type": "number", "minimum": 0, "maximum": 100 },
                    "detail": { "type": "string" },
                    "tokensUsed": { "type": "integer", "minimum": 0 }
                }
            }
        },
        {
            "name": "island_request_approval",
            "description": "Display a P0 human-in-the-loop approval modal on IslandAI and wait until the user approves, denies, or times out.",
            "inputSchema": {
                "type": "object",
                "required": ["taskId", "source", "risk", "actionTitle", "payloadPreview"],
                "properties": {
                    "taskId": { "type": "string" },
                    "source": { "type": "string" },
                    "risk": { "type": "string", "enum": ["low", "medium", "high"] },
                    "actionTitle": { "type": "string" },
                    "payloadPreview": { "type": "string" },
                    "timeoutSec": { "type": "integer", "minimum": 1, "maximum": 600, "default": 120 }
                }
            }
        },
        {
            "name": "island_deliver_artifact",
            "description": "Deliver an agent-generated file or text snippet directly into IslandAI AirShelf for one-drag reuse.",
            "inputSchema": {
                "type": "object",
                "required": ["taskId", "title"],
                "properties": {
                    "taskId": { "type": "string" },
                    "title": { "type": "string" },
                    "filePath": { "type": "string" },
                    "textContent": { "type": "string" }
                }
            }
        },
        {
            "name": "island_notify",
            "description": "Send a lightweight toast notification bubble to IslandAI.",
            "inputSchema": {
                "type": "object",
                "required": ["title"],
                "properties": {
                    "title": { "type": "string" },
                    "body": { "type": "string" },
                    "tone": { "type": "string", "enum": ["info", "good", "warn", "bad"] }
                }
            }
        },
        {
            "name": "island_ingest_message",
            "description": "Route an external chat/bot/system message through IslandAI Notification Guard for urgent alert vs. folded inbox triage.",
            "inputSchema": {
                "type": "object",
                "required": ["source", "title", "body"],
                "properties": {
                    "source": { "type": "string" },
                    "sender": { "type": "string" },
                    "title": { "type": "string" },
                    "body": { "type": "string" }
                }
            }
        }
    ])
}

fn load_or_generate_token(auth_file_path: &Path) -> String {
    if let Ok(raw) = std::fs::read_to_string(auth_file_path) {
        if let Ok(parsed) = serde_json::from_str::<McpAuthFile>(&raw) {
            if parsed.token.len() >= 32 {
                return parsed.token;
            }
        }
    }
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    hex::encode(bytes)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::{
        MemoryEventLog, EVENT_AGENT_APPROVAL_EXPIRED, EVENT_AGENT_APPROVAL_REQUESTED,
        EVENT_AGENT_TASK_UPDATED,
    };

    struct TestMcpFixture {
        mcp: McpService,
        storage: Storage,
        log: MemoryEventLog,
        dir: PathBuf,
    }

    fn setup_test_mcp() -> TestMcpFixture {
        let dir = std::env::temp_dir().join(format!("island_mcp_test_{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let storage = Storage::open_in_memory(dir.clone()).unwrap();
        let shelf = ShelfService::new(storage.clone());
        let (events, log) = EventBus::memory();
        let guard = NotificationGuardService::new(storage.clone(), events.clone());
        let mcp = McpService::new(0, storage.clone(), shelf, guard, events);
        TestMcpFixture {
            mcp,
            storage,
            log,
            dir,
        }
    }

    async fn spawn_ephemeral_server(mcp: &McpService) -> SocketAddr {
        let listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
            .await
            .unwrap();
        let addr = listener.local_addr().unwrap();
        let app = mcp.router();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        addr
    }

    #[tokio::test]
    async fn rejects_missing_or_invalid_bearer_token_before_json_parse() {
        let fx = setup_test_mcp();
        let addr = spawn_ephemeral_server(&fx.mcp).await;
        let client = reqwest::Client::new();

        // Malformed non-JSON payload without auth must still get 401 (not 400/415)
        let resp_malformed = client
            .post(format!("http://{addr}/mcp"))
            .body("not-even-json")
            .send()
            .await
            .unwrap();
        assert_eq!(resp_malformed.status(), reqwest::StatusCode::UNAUTHORIZED);

        let resp_bad_auth = client
            .post(format!("http://{addr}/mcp"))
            .bearer_auth("wrong-token")
            .json(&json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }))
            .send()
            .await
            .unwrap();
        assert_eq!(resp_bad_auth.status(), reqwest::StatusCode::UNAUTHORIZED);

        let _ = std::fs::remove_dir_all(&fx.dir);
    }

    #[tokio::test]
    async fn tools_list_returns_four_standard_tools_with_valid_token() {
        let fx = setup_test_mcp();
        let addr = spawn_ephemeral_server(&fx.mcp).await;
        let client = reqwest::Client::new();

        let resp = client
            .post(format!("http://{addr}/mcp"))
            .bearer_auth(fx.mcp.token())
            .json(&json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/list" }))
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::OK);

        let body: Value = resp.json().await.unwrap();
        let tools = body["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 5);
        let names: Vec<&str> = tools.iter().filter_map(|t| t["name"].as_str()).collect();
        assert!(names.contains(&"island_report_status"));
        assert!(names.contains(&"island_request_approval"));
        assert!(names.contains(&"island_deliver_artifact"));
        assert!(names.contains(&"island_notify"));
        assert!(names.contains(&"island_ingest_message"));

        let _ = std::fs::remove_dir_all(&fx.dir);
    }

    #[tokio::test]
    async fn approval_blocks_until_responded_updates_task_and_writes_audit_log() {
        let fx = setup_test_mcp();
        let addr = spawn_ephemeral_server(&fx.mcp).await;
        let client = reqwest::Client::new();
        let token = fx.mcp.token().to_string();

        // Register task first so approval transitions are observable
        fx.mcp.report_status(ReportStatusInput {
            task_id: "task-1".to_string(),
            source: "claude-code".to_string(),
            title: "Build release".to_string(),
            stage: AgentStage::Thinking,
            progress: Some(25.0),
            detail: None,
            tokens_used: Some(1200),
        });

        let call_handle = tokio::spawn(async move {
            client
                .post(format!("http://{addr}/mcp"))
                .bearer_auth(token)
                .json(&json!({
                    "jsonrpc": "2.0",
                    "id": 99,
                    "method": "tools/call",
                    "params": {
                        "name": "island_request_approval",
                        "arguments": {
                            "taskId": "task-1",
                            "source": "claude-code",
                            "risk": "high",
                            "actionTitle": "Delete build cache",
                            "payloadPreview": "rm -rf ./dist",
                            "timeoutSec": 15
                        }
                    }
                }))
                .send()
                .await
                .unwrap()
                .json::<Value>()
                .await
                .unwrap()
        });

        let mut captured_req_id = None;
        for _ in 0..40 {
            if let Ok(events) = fx.log.lock() {
                if let Some((_, payload)) = events
                    .iter()
                    .find(|(name, _)| name == EVENT_AGENT_APPROVAL_REQUESTED)
                {
                    captured_req_id = payload["requestId"].as_str().map(str::to_string);
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        let req_id = captured_req_id.expect("Expected approval-requested event");

        fx.mcp
            .respond_approval(&req_id, ApprovalDecision::Approve, Some("LGTM".to_string()))
            .unwrap();

        let rpc_resp = call_handle.await.unwrap();
        assert_eq!(rpc_resp["result"]["structuredContent"]["decision"], "approve");
        assert_eq!(rpc_resp["result"]["structuredContent"]["note"], "LGTM");
        assert_eq!(fx.storage.count_approval_logs().unwrap(), 1);

        // Task stage should transition back to running_tool after approval
        let tasks = fx.mcp.list_tasks();
        assert_eq!(tasks[0].stage, AgentStage::RunningTool);
        let events = fx.log.lock().unwrap();
        let last_task_event = events
            .iter()
            .rev()
            .find(|(n, _)| n == EVENT_AGENT_TASK_UPDATED)
            .unwrap();
        assert_eq!(last_task_event.1["stage"], "running_tool");

        let _ = std::fs::remove_dir_all(&fx.dir);
    }

    #[tokio::test]
    async fn approval_timeout_emits_expired_and_returns_timeout() {
        let fx = setup_test_mcp();

        let result = fx
            .mcp
            .request_approval(RequestApprovalInput {
                task_id: "task-timeout".to_string(),
                source: "cursor".to_string(),
                risk: ApprovalRisk::Medium,
                action_title: "Run migration".to_string(),
                payload_preview: "sqlx migrate run".to_string(),
                timeout_sec: Some(1),
            })
            .await;

        assert_eq!(result["decision"], "timeout");
        assert_eq!(fx.storage.count_approval_logs().unwrap(), 1);

        let events = fx.log.lock().unwrap();
        assert!(events.iter().any(|(n, _)| n == EVENT_AGENT_APPROVAL_EXPIRED));

        let _ = std::fs::remove_dir_all(&fx.dir);
    }

    #[tokio::test]
    async fn approval_future_cancelled_cleans_up_pending_and_emits_expired() {
        let fx = setup_test_mcp();
        let mcp_clone = fx.mcp.clone();

        let handle = tokio::spawn(async move {
            mcp_clone
                .request_approval(RequestApprovalInput {
                    task_id: "task-cancel".to_string(),
                    source: "claude-code".to_string(),
                    risk: ApprovalRisk::High,
                    action_title: "Drop table".to_string(),
                    payload_preview: "DROP TABLE tmp".to_string(),
                    timeout_sec: Some(60),
                })
                .await
        });

        for _ in 0..40 {
            if fx.mcp.pending_approval_count() == 1 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
        assert_eq!(fx.mcp.pending_approval_count(), 1);

        // Simulate client disconnect cancelling the approval future
        handle.abort();
        let _ = handle.await;

        assert_eq!(fx.mcp.pending_approval_count(), 0);
        let events = fx.log.lock().unwrap();
        assert!(events.iter().any(|(n, _)| n == EVENT_AGENT_APPROVAL_EXPIRED));

        let _ = std::fs::remove_dir_all(&fx.dir);
    }

    #[test]
    fn deliver_artifact_puts_content_in_shelf() {
        let fx = setup_test_mcp();
        let val = fx
            .mcp
            .deliver_artifact(DeliverArtifactInput {
                task_id: "t-1".to_string(),
                title: "Summary Report".to_string(),
                file_path: None,
                text_content: Some("# Report\nAll checks passed.".to_string()),
            })
            .unwrap();
        assert_eq!(val["ok"], true);
        assert!(val["shelfItemId"].as_str().is_some());

        let _ = std::fs::remove_dir_all(&fx.dir);
    }

    #[tokio::test]
    async fn webhook_message_routes_into_guard_with_auth() {
        let fx = setup_test_mcp();
        let addr = spawn_ephemeral_server(&fx.mcp).await;
        let client = reqwest::Client::new();

        let unauth = client
            .post(format!("http://{addr}/webhook/message"))
            .json(&json!({
                "source": "Webhook",
                "title": "告警",
                "body": "P0 崩溃"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(unauth.status(), reqwest::StatusCode::UNAUTHORIZED);

        let authed = client
            .post(format!("http://{addr}/webhook/message"))
            .bearer_auth(fx.mcp.token())
            .json(&json!({
                "source": "Webhook",
                "sender": "AlertBot",
                "title": "生产告警",
                "body": "检测到 P0 线上故障"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(authed.status(), reqwest::StatusCode::OK);
        let body: Value = authed.json().await.unwrap();
        assert_eq!(body["ok"], true);
        assert_eq!(body["priority"], "urgent");

        let _ = std::fs::remove_dir_all(&fx.dir);
    }
}
