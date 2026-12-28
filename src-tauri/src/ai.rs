//! OpenAI-compatible AI client (configured for DeepSeek by default).
//!
//! `ai_chat` is non-streaming on purpose: the frontend agent loop wants each
//! round's tool calls back whole so it can run table lookups and SQL between
//! rounds.

use std::time::{Duration, Instant};

use futures::future::{Either, select};
use futures::pin_mut;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::State;
use tokio::sync::watch;

use crate::db::AppState;
use crate::error::DbError;
use crate::i18n::{is_en, tr};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const TEST_TIMEOUT: Duration = Duration::from_secs(20);
/// Whole-request budget for `ai_chat`. Reasoning models can think for a long
/// time before the first (and only) response arrives.
const CHAT_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConfig {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    #[serde(default)]
    pub temperature: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiMessage {
    pub role: String,
    /// `None` on assistant messages that only carry tool calls.
    #[serde(default)]
    pub content: Option<String>,
    /// Set on `tool` messages: the id of the tool call being answered.
    ///
    /// Field names stay in the API's snake_case because this struct is
    /// serialized straight into the request body; the aliases accept the
    /// frontend's camelCase when command arguments are deserialized.
    #[serde(default, alias = "toolCallId", skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    /// Echoed back on assistant messages that requested tool calls.
    #[serde(default, alias = "toolCalls", skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiToolCall {
    pub id: String,
    pub name: String,
    /// Raw JSON text of the call arguments; the caller parses it.
    pub arguments: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatResult {
    pub content: Option<String>,
    pub tool_calls: Vec<AiToolCall>,
    pub finish_reason: Option<String>,
}

fn chat_completions_url(base_url: &str) -> Result<String, DbError> {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(DbError::new(tr("AI 接口地址不能为空", "AI API base URL cannot be empty")));
    }
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err(DbError::new(tr(
            "AI 接口地址必须以 http:// 或 https:// 开头",
            "AI API base URL must start with http:// or https://",
        )));
    }
    if trimmed.ends_with("/chat/completions") {
        Ok(trimmed.to_string())
    } else {
        Ok(format!("{trimmed}/chat/completions"))
    }
}

fn validate_config(config: &AiConfig) -> Result<(String, String, String), DbError> {
    let url = chat_completions_url(&config.base_url)?;
    let api_key = config.api_key.trim().to_string();
    if api_key.is_empty() {
        return Err(DbError::new(tr(
            "请先在设置 → AI 中配置 DeepSeek API Key",
            "Configure your DeepSeek API key in Settings → AI first",
        )));
    }
    let model = config.model.trim().to_string();
    if model.is_empty() {
        return Err(DbError::new(tr(
            "请先在设置 → AI 中配置模型名称",
            "Configure a model name in Settings → AI first",
        )));
    }
    Ok((url, api_key, model))
}

fn build_client(timeout: Duration) -> Result<reqwest::Client, DbError> {
    reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(timeout)
        .user_agent("openNavicat-ai")
        .build()
        .map_err(|e| {
            DbError::new(if is_en() {
                format!("Failed to create HTTP client: {e}")
            } else {
                format!("创建 HTTP 客户端失败：{e}")
            })
        })
}

fn extract_error_message(status: reqwest::StatusCode, body: &str) -> String {
    if let Ok(value) = serde_json::from_str::<Value>(body) {
        if let Some(msg) = value
            .get("error")
            .and_then(|e| e.get("message"))
            .and_then(Value::as_str)
        {
            return format!("HTTP {}：{msg}", status.as_u16());
        }
        if let Some(msg) = value.get("message").and_then(Value::as_str) {
            return format!("HTTP {}：{msg}", status.as_u16());
        }
    }
    let snippet: String = body.trim().chars().take(300).collect();
    if snippet.is_empty() {
        if is_en() {
            format!("AI API returned error: HTTP {}", status.as_u16())
        } else {
            format!("AI 接口返回错误：HTTP {}", status.as_u16())
        }
    } else {
        format!("HTTP {}：{snippet}", status.as_u16())
    }
}

async fn wait_cancelled(rx: &mut watch::Receiver<bool>) {
    while !*rx.borrow() {
        if rx.changed().await.is_err() {
            return;
        }
    }
}

#[tauri::command]
pub fn ai_cancel(state: State<'_, AppState>, request_id: String) {
    state.cancel_ai(&request_id);
}

fn cancelled_error() -> DbError {
    DbError::new(tr("AI 请求已取消", "AI request cancelled"))
}

#[tauri::command]
pub async fn ai_chat(
    state: State<'_, AppState>,
    config: AiConfig,
    messages: Vec<AiMessage>,
    tools: Option<Value>,
    request_id: String,
) -> Result<AiChatResult, DbError> {
    let (url, api_key, model) = validate_config(&config)?;
    if messages.is_empty() {
        return Err(DbError::new(tr("消息内容不能为空", "Messages cannot be empty")));
    }

    let (cancel_tx, mut cancel_rx) = watch::channel(false);
    state.register_ai_cancel(&request_id, cancel_tx);

    let result = chat_inner(
        &url,
        &api_key,
        &model,
        config.temperature,
        &messages,
        tools.as_ref(),
        &mut cancel_rx,
    )
    .await;

    let was_cancelled = *cancel_rx.borrow();
    state.remove_ai_cancel(&request_id);

    if was_cancelled {
        return Err(cancelled_error());
    }
    result
}

async fn chat_inner(
    url: &str,
    api_key: &str,
    model: &str,
    temperature: Option<f64>,
    messages: &[AiMessage],
    tools: Option<&Value>,
    cancel_rx: &mut watch::Receiver<bool>,
) -> Result<AiChatResult, DbError> {
    let client = build_client(CHAT_TIMEOUT)?;

    let mut body = json!({
        "model": model,
        "messages": messages,
        "stream": false,
    });
    if let Some(tools) = tools {
        body["tools"] = json!(tools);
        body["tool_choice"] = json!("auto");
    }
    if !model.to_lowercase().contains("reasoner") {
        if let Some(temp) = temperature {
            body["temperature"] = json!(temp);
        }
    }

    let request_fut = async {
        let response = client
            .post(url)
            .bearer_auth(api_key)
            .json(&body)
            .send()
            .await
            .map_err(|e| {
                DbError::new(if is_en() {
                    format!("Failed to connect to AI API: {e}")
                } else {
                    format!("连接 AI 接口失败：{e}")
                })
            })?;

        let status = response.status();
        if !status.is_success() {
            let err_body = response.text().await.unwrap_or_default();
            return Err(DbError::new(extract_error_message(status, &err_body)));
        }

        response.json::<Value>().await.map_err(|e| {
            DbError::new(if is_en() {
                format!("Failed to parse AI response: {e}")
            } else {
                format!("解析 AI 响应失败：{e}")
            })
        })
    };
    let cancel_fut = wait_cancelled(cancel_rx);
    pin_mut!(request_fut, cancel_fut);

    let payload = match select(cancel_fut, request_fut).await {
        Either::Left(_) => return Err(cancelled_error()),
        Either::Right((res, _)) => res?,
    };

    if let Some(msg) = payload
        .get("error")
        .and_then(|e| e.get("message"))
        .and_then(Value::as_str)
    {
        return Err(DbError::new(msg.to_string()));
    }

    let choice = payload
        .get("choices")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first());
    let message = choice.and_then(|c| c.get("message"));
    let content = message
        .and_then(|m| m.get("content"))
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_string);
    let finish_reason = choice
        .and_then(|c| c.get("finish_reason"))
        .and_then(Value::as_str)
        .map(str::to_string);

    let mut tool_calls = Vec::new();
    if let Some(calls) = message
        .and_then(|m| m.get("tool_calls"))
        .and_then(Value::as_array)
    {
        for call in calls {
            let function = call.get("function");
            let name = function
                .and_then(|f| f.get("name"))
                .and_then(Value::as_str)
                .unwrap_or_default();
            if name.is_empty() {
                continue;
            }
            tool_calls.push(AiToolCall {
                id: call
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                name: name.to_string(),
                arguments: function
                    .and_then(|f| f.get("arguments"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
            });
        }
    }

    Ok(AiChatResult {
        content,
        tool_calls,
        finish_reason,
    })
}

#[tauri::command]
pub async fn ai_test_connection(config: AiConfig) -> Result<String, DbError> {
    let (url, api_key, model) = validate_config(&config)?;
    let client = build_client(TEST_TIMEOUT)?;

    let body = json!({
        "model": model,
        "messages": [
            { "role": "user", "content": tr("回复 ok", "Reply ok") }
        ],
        "max_tokens": 16,
        "stream": false,
    });

    let start = Instant::now();
    let response = client
        .post(&url)
        .bearer_auth(&api_key)
        .json(&body)
        .send()
        .await
        .map_err(|e| {
            DbError::new(if is_en() {
                format!("Failed to connect to AI API: {e}")
            } else {
                format!("连接 AI 接口失败：{e}")
            })
        })?;

    let status = response.status();
    if !status.is_success() {
        let err_body = response.text().await.unwrap_or_default();
        return Err(DbError::new(extract_error_message(status, &err_body)));
    }

    let elapsed_ms = start.elapsed().as_millis();
    let payload: Value = response
        .json()
        .await
        .map_err(|e| {
            DbError::new(if is_en() {
                format!("Failed to parse AI response: {e}")
            } else {
                format!("解析 AI 响应失败：{e}")
            })
        })?;
    let echoed_model = payload
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or(&model);
    Ok(if is_en() {
        format!("Connected · Model: {echoed_model} · {elapsed_ms} ms")
    } else {
        format!("连接成功 · 模型：{echoed_model} · 耗时 {elapsed_ms} ms")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The frontend sends camelCase; the API must receive snake_case.
    #[test]
    fn ai_message_accepts_camel_case_and_emits_snake_case() {
        let tool: AiMessage = serde_json::from_value(json!({
            "role": "tool",
            "toolCallId": "call_1",
            "content": "{\"rowCount\":1}"
        }))
        .unwrap();
        let wire = serde_json::to_value(&tool).unwrap();
        assert_eq!(wire["tool_call_id"], "call_1");
        assert!(wire.get("toolCallId").is_none());

        let assistant: AiMessage = serde_json::from_value(json!({
            "role": "assistant",
            "content": null,
            "toolCalls": [{
                "id": "call_1",
                "type": "function",
                "function": { "name": "execute_sql", "arguments": "{}" }
            }]
        }))
        .unwrap();
        let wire = serde_json::to_value(&assistant).unwrap();
        assert!(wire["tool_calls"].is_array());
        assert!(wire.get("toolCalls").is_none());
        assert!(wire["content"].is_null());
    }

    #[test]
    fn plain_messages_carry_only_role_and_content() {
        let user: AiMessage = serde_json::from_value(json!({
            "role": "user",
            "content": "hi"
        }))
        .unwrap();
        let wire = serde_json::to_value(&user).unwrap();
        assert_eq!(wire, json!({ "role": "user", "content": "hi" }));
    }
}
