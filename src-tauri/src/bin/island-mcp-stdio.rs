use std::io::{self, Write};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::Mutex;
use tokio::task::JoinSet;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct McpAuthFile {
    port: u16,
    token: String,
}

fn resolve_auth_path() -> Option<PathBuf> {
    if let Ok(override_path) = std::env::var("ISLAND_MCP_AUTH_PATH") {
        if !override_path.trim().is_empty() {
            return Some(PathBuf::from(override_path));
        }
    }
    dirs::data_dir().map(|base| base.join("ai.island.desktop").join("mcp-auth.json"))
}

fn load_auth() -> Result<McpAuthFile, String> {
    let path = resolve_auth_path()
        .ok_or_else(|| "Unable to resolve IslandAI app data directory".to_string())?;
    let raw = std::fs::read_to_string(&path).map_err(|e| {
        format!(
            "Failed to read IslandAI MCP auth file at {}: {e}. Make sure IslandAI desktop app is running.",
            path.display()
        )
    })?;
    serde_json::from_str::<McpAuthFile>(&raw)
        .map_err(|e| format!("Invalid mcp-auth.json format: {e}"))
}

async fn write_stdout_line(stdout: &Arc<Mutex<io::Stdout>>, value: &Value) {
    let mut guard = stdout.lock().await;
    let _ = writeln!(guard, "{value}");
    let _ = guard.flush();
}

#[tokio::main]
async fn main() {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(620))
        .build()
        .expect("Failed to initialize HTTP client");

    let stdout = Arc::new(Mutex::new(io::stdout()));
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    let mut in_flight: JoinSet<()> = JoinSet::new();

    while let Ok(Some(line)) = lines.next_line().await {
        let trimmed = line.trim().to_string();
        if trimmed.is_empty() {
            continue;
        }

        let client_clone = client.clone();
        let stdout_clone = Arc::clone(&stdout);

        in_flight.spawn(async move {
            let req_json: Value = match serde_json::from_str(&trimmed) {
                Ok(v) => v,
                Err(err) => {
                    let err_resp = json!({
                        "jsonrpc": "2.0",
                        "id": Value::Null,
                        "error": { "code": -32700, "message": format!("Parse error: {err}") }
                    });
                    write_stdout_line(&stdout_clone, &err_resp).await;
                    return;
                }
            };

            let is_notification = req_json.get("id").is_none();
            let req_id = req_json.get("id").cloned().unwrap_or(Value::Null);

            let auth = match load_auth() {
                Ok(a) => a,
                Err(err) => {
                    if !is_notification {
                        let err_resp = json!({
                            "jsonrpc": "2.0",
                            "id": req_id,
                            "error": { "code": -32000, "message": err }
                        });
                        write_stdout_line(&stdout_clone, &err_resp).await;
                    }
                    return;
                }
            };

            // Security: always hardcode loopback endpoint to prevent bearer token exfiltration
            // even if mcp-auth.json were tampered with.
            let endpoint = format!("http://127.0.0.1:{}/mcp", auth.port);

            let resp_val = match client_clone
                .post(&endpoint)
                .bearer_auth(&auth.token)
                .json(&req_json)
                .send()
                .await
            {
                Ok(resp) if resp.status().is_success() => match resp.json::<Value>().await {
                    Ok(v) => v,
                    Err(err) => json!({
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "error": { "code": -32001, "message": format!("Invalid JSON from IslandAI daemon: {err}") }
                    }),
                },
                Ok(resp) => json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {
                        "code": -32002,
                        "message": format!("IslandAI daemon returned HTTP {}", resp.status())
                    }
                }),
                Err(err) => json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {
                        "code": -32003,
                        "message": format!("Cannot connect to IslandAI local MCP daemon at {endpoint}: {err}")
                    }
                }),
            };

            if !is_notification {
                write_stdout_line(&stdout_clone, &resp_val).await;
            }
        });
    }

    // Drain all in-flight RPC calls cleanly before exiting on EOF
    while in_flight.join_next().await.is_some() {}
}
