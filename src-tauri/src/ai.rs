//! OpenAI-compatible AI client (configured for DeepSeek by default).
//!
//! `ai_chat` streams Server-Sent Events (SSE) back to the frontend via a Tauri
//! `Channel` so reasoning models and long answers feel responsive, while still
//! returning the assembled message (including `reasoning_content` and any tool
//! calls) for the agent loop to execute and echo back.

use std::time::{Duration, Instant};

use futures::future::{Either, select};
use futures::pin_mut;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::State;
use tauri::ipc::Channel;
use tokio::sync::watch;

use crate::db::AppState;
use crate::error::DbError;
use crate::i18n::{is_en, tr};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const TEST_TIMEOUT: Duration = Duration::from_secs(20);
/// Whole-request budget for `ai_chat`. Reasoning models can think for a long
/// time before finishing a round.
const CHAT_TIMEOUT: Duration = Duration::from_secs(180);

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
    /// Thinking text returned by reasoning models (e.g. DeepSeek thinking mode).
    /// Must be echoed back on assistant messages that carry tool calls, or the
    /// DeepSeek API rejects the next turn with HTTP 400.
    #[serde(
        default,
        alias = "reasoningContent",
        skip_serializing_if = "Option::is_none"
    )]
    pub reasoning_content: Option<String>,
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

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiUsage {
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub total_tokens: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatResult {
    pub content: Option<String>,
    pub reasoning_content: Option<String>,
    pub tool_calls: Vec<AiToolCall>,
    pub finish_reason: Option<String>,
    pub usage: Option<AiUsage>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AiStreamEvent {
    Reasoning { delta: String },
    Content { delta: String },
    ToolCall { index: usize, name: String },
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
    tool_choice: Option<Value>,
    request_id: String,
    on_event: Channel<AiStreamEvent>,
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
        tool_choice.as_ref(),
        Some(&on_event),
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

fn parse_usage(value: Option<&Value>) -> Option<AiUsage> {
    let u = value?;
    let prompt_tokens = u.get("prompt_tokens").and_then(Value::as_u64).unwrap_or(0);
    let completion_tokens = u.get("completion_tokens").and_then(Value::as_u64).unwrap_or(0);
    let total_tokens = u
        .get("total_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(prompt_tokens + completion_tokens);
    if prompt_tokens == 0 && completion_tokens == 0 && total_tokens == 0 {
        return None;
    }
    Some(AiUsage {
        prompt_tokens,
        completion_tokens,
        total_tokens,
    })
}

fn parse_json_completion(payload: &Value) -> Result<AiChatResult, DbError> {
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
    let reasoning_content = message
        .and_then(|m| m.get("reasoning_content").or_else(|| m.get("reasoning")))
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
        reasoning_content,
        tool_calls,
        finish_reason,
        usage: parse_usage(payload.get("usage")),
    })
}

#[derive(Default)]
struct StreamAccumulator {
    content: String,
    reasoning_content: String,
    tool_calls: Vec<AiToolCall>,
    announced_tools: Vec<bool>,
    finish_reason: Option<String>,
    usage: Option<AiUsage>,
}

impl StreamAccumulator {
    fn feed_line(
        &mut self,
        line: &str,
        emit: &mut impl FnMut(AiStreamEvent),
    ) -> Result<bool, DbError> {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with(':') {
            return Ok(false);
        }
        let Some(data) = trimmed.strip_prefix("data:") else {
            return Ok(false);
        };
        let payload_str = data.trim();
        if payload_str == "[DONE]" {
            return Ok(true);
        }
        if payload_str.is_empty() {
            return Ok(false);
        }
        let Ok(payload) = serde_json::from_str::<Value>(payload_str) else {
            return Ok(false);
        };
        if let Some(msg) = payload
            .get("error")
            .and_then(|e| e.get("message"))
            .and_then(Value::as_str)
        {
            return Err(DbError::new(msg.to_string()));
        }
        if let Some(usage) = parse_usage(payload.get("usage")) {
            self.usage = Some(usage);
        }

        let Some(choice) = payload
            .get("choices")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
        else {
            return Ok(false);
        };
        if let Some(reason) = choice.get("finish_reason").and_then(Value::as_str) {
            self.finish_reason = Some(reason.to_string());
        }
        let Some(delta) = choice.get("delta") else {
            return Ok(false);
        };
        if let Some(r) = delta
            .get("reasoning_content")
            .or_else(|| delta.get("reasoning"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            self.reasoning_content.push_str(r);
            emit(AiStreamEvent::Reasoning {
                delta: r.to_string(),
            });
        }
        if let Some(c) = delta
            .get("content")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            self.content.push_str(c);
            emit(AiStreamEvent::Content {
                delta: c.to_string(),
            });
        }
        if let Some(calls) = delta.get("tool_calls").and_then(Value::as_array) {
            for call in calls {
                let index = call
                    .get("index")
                    .and_then(Value::as_u64)
                    .map(|n| n as usize)
                    .unwrap_or(self.tool_calls.len());
                while self.tool_calls.len() <= index {
                    self.tool_calls.push(AiToolCall {
                        id: String::new(),
                        name: String::new(),
                        arguments: String::new(),
                    });
                    self.announced_tools.push(false);
                }
                let entry = &mut self.tool_calls[index];
                if let Some(id) = call.get("id").and_then(Value::as_str) {
                    if !id.is_empty() {
                        entry.id.push_str(id);
                    }
                }
                if let Some(function) = call.get("function") {
                    if let Some(name) = function.get("name").and_then(Value::as_str) {
                        if !name.is_empty() {
                            entry.name.push_str(name);
                        }
                    }
                    if let Some(args) = function.get("arguments").and_then(Value::as_str) {
                        entry.arguments.push_str(args);
                    }
                }
                if !self.announced_tools[index] && !entry.name.is_empty() {
                    self.announced_tools[index] = true;
                    emit(AiStreamEvent::ToolCall {
                        index,
                        name: entry.name.clone(),
                    });
                }
            }
        }
        Ok(false)
    }

    fn finish(self) -> AiChatResult {
        let tool_calls = self
            .tool_calls
            .into_iter()
            .filter(|tc| !tc.name.is_empty())
            .collect();
        AiChatResult {
            content: (!self.content.is_empty()).then_some(self.content),
            reasoning_content: (!self.reasoning_content.is_empty())
                .then_some(self.reasoning_content),
            tool_calls,
            finish_reason: self.finish_reason,
            usage: self.usage,
        }
    }
}

async fn chat_inner(
    url: &str,
    api_key: &str,
    model: &str,
    temperature: Option<f64>,
    messages: &[AiMessage],
    tools: Option<&Value>,
    tool_choice: Option<&Value>,
    on_event: Option<&Channel<AiStreamEvent>>,
    cancel_rx: &mut watch::Receiver<bool>,
) -> Result<AiChatResult, DbError> {
    let client = build_client(CHAT_TIMEOUT)?;
    let use_stream = on_event.is_some();

    let mut body = json!({
        "model": model,
        "messages": messages,
        "stream": use_stream,
    });
    if let Some(tools) = tools {
        body["tools"] = json!(tools);
        body["tool_choice"] = tool_choice.cloned().unwrap_or_else(|| json!("auto"));
    }
    let lower_model = model.to_lowercase();
    if !lower_model.contains("reasoner") && !lower_model.contains("deepseek-r1") {
        if let Some(temp) = temperature {
            body["temperature"] = json!(temp);
        }
    }

    let request_fut = async {
        let mut response = client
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

        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_lowercase();

        if !use_stream || content_type.contains("application/json") {
            let payload = response.json::<Value>().await.map_err(|e| {
                DbError::new(if is_en() {
                    format!("Failed to parse AI response: {e}")
                } else {
                    format!("解析 AI 响应失败：{e}")
                })
            })?;
            let result = parse_json_completion(&payload)?;
            if let Some(channel) = on_event {
                if let Some(ref r) = result.reasoning_content {
                    let _ = channel.send(AiStreamEvent::Reasoning { delta: r.clone() });
                }
                if let Some(ref c) = result.content {
                    let _ = channel.send(AiStreamEvent::Content { delta: c.clone() });
                }
            }
            return Ok(result);
        }

        let mut emit = |event: AiStreamEvent| {
            if let Some(channel) = on_event {
                let _ = channel.send(event);
            }
        };
        let mut acc = StreamAccumulator::default();
        let mut buf: Vec<u8> = Vec::new();
        let mut done = false;

        while !done {
            let Some(chunk) = response.chunk().await.map_err(|e| {
                DbError::new(if is_en() {
                    format!("AI stream interrupted: {e}")
                } else {
                    format!("AI 流式响应中断：{e}")
                })
            })?
            else {
                break;
            };
            buf.extend_from_slice(&chunk);
            while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
                let line_bytes: Vec<u8> = buf.drain(..=pos).collect();
                let line = String::from_utf8_lossy(&line_bytes);
                if acc.feed_line(&line, &mut emit)? {
                    done = true;
                    break;
                }
            }
        }
        if !done && !buf.is_empty() {
            let line = String::from_utf8_lossy(&buf);
            let _ = acc.feed_line(&line, &mut emit)?;
        }

        Ok(acc.finish())
    };
    let cancel_fut = wait_cancelled(cancel_rx);
    pin_mut!(request_fut, cancel_fut);

    match select(cancel_fut, request_fut).await {
        Either::Left(_) => Err(cancelled_error()),
        Either::Right((res, _)) => res,
    }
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
            "reasoningContent": "let me inspect orders",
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
        assert_eq!(wire["reasoning_content"], "let me inspect orders");
        assert!(wire.get("reasoningContent").is_none());
        assert!(wire["content"].is_null());
    }

    #[test]
    fn stream_accumulator_assembles_reasoning_content_and_tool_calls() {
        let mut acc = StreamAccumulator::default();
        let mut events = Vec::new();
        let mut emit = |e: AiStreamEvent| events.push(e);

        acc.feed_line(
            r#"data: {"choices":[{"delta":{"reasoning_content":"Think "}}]}"#,
            &mut emit,
        )
        .unwrap();
        acc.feed_line(
            r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"search_tables","arguments":"{\"key"}}]}}]}"#,
            &mut emit,
        )
        .unwrap();
        acc.feed_line(
            r#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"word\":\"order\"}"}}]}}]}"#,
            &mut emit,
        )
        .unwrap();
        acc.feed_line(
            r#"data: {"choices":[{"delta":{"content":"Done"},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}"#,
            &mut emit,
        )
        .unwrap();
        assert!(acc.feed_line("data: [DONE]", &mut emit).unwrap());

        let result = acc.finish();
        assert_eq!(result.reasoning_content.as_deref(), Some("Think "));
        assert_eq!(result.content.as_deref(), Some("Done"));
        assert_eq!(result.finish_reason.as_deref(), Some("tool_calls"));
        assert_eq!(result.tool_calls.len(), 1);
        assert_eq!(result.tool_calls[0].id, "c1");
        assert_eq!(result.tool_calls[0].name, "search_tables");
        assert_eq!(result.tool_calls[0].arguments, r#"{"keyword":"order"}"#);
        assert_eq!(result.usage.unwrap().total_tokens, 15);
        assert_eq!(events.len(), 3);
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
