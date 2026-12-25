//! OpenAI-compatible AI streaming client (configured for DeepSeek by default).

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
const FIRST_RESPONSE_TIMEOUT: Duration = Duration::from_secs(60);
const CHUNK_TIMEOUT: Duration = Duration::from_secs(120);
const TEST_TIMEOUT: Duration = Duration::from_secs(20);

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
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AiStreamEvent {
    Reasoning { text: String },
    Delta { text: String },
    Done,
    Error { message: String },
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

fn build_client() -> Result<reqwest::Client, DbError> {
    reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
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

fn parse_sse_line(line: &str, channel: &Channel<AiStreamEvent>) -> Result<bool, DbError> {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with(':') {
        return Ok(false);
    }
    let Some(data) = trimmed.strip_prefix("data:") else {
        return Ok(false);
    };
    let payload = data.trim();
    if payload == "[DONE]" {
        return Ok(true);
    }
    let Ok(value) = serde_json::from_str::<Value>(payload) else {
        return Ok(false);
    };
    if let Some(err_msg) = value
        .get("error")
        .and_then(|e| e.get("message"))
        .and_then(Value::as_str)
    {
        return Err(DbError::new(err_msg.to_string()));
    }
    let Some(delta) = value
        .get("choices")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(|choice| choice.get("delta"))
    else {
        return Ok(false);
    };

    if let Some(reasoning) = delta.get("reasoning_content").and_then(Value::as_str) {
        if !reasoning.is_empty() {
            let _ = channel.send(AiStreamEvent::Reasoning {
                text: reasoning.to_string(),
            });
        }
    }
    if let Some(content) = delta.get("content").and_then(Value::as_str) {
        if !content.is_empty() {
            let _ = channel.send(AiStreamEvent::Delta {
                text: content.to_string(),
            });
        }
    }
    Ok(false)
}

#[tauri::command]
pub async fn ai_chat_stream(
    state: State<'_, AppState>,
    config: AiConfig,
    messages: Vec<AiMessage>,
    request_id: String,
    channel: Channel<AiStreamEvent>,
) -> Result<(), DbError> {
    let (url, api_key, model) = match validate_config(&config) {
        Ok(parts) => parts,
        Err(err) => {
            let _ = channel.send(AiStreamEvent::Error {
                message: err.message.clone(),
            });
            return Err(err);
        }
    };

    if messages.is_empty() {
        let err = DbError::new(tr("消息内容不能为空", "Messages cannot be empty"));
        let _ = channel.send(AiStreamEvent::Error {
            message: err.message.clone(),
        });
        return Err(err);
    }

    let (cancel_tx, mut cancel_rx) = watch::channel(false);
    state.register_ai_cancel(&request_id, cancel_tx);

    let result = stream_inner(
        &url,
        &api_key,
        &model,
        config.temperature,
        &messages,
        &mut cancel_rx,
        &channel,
    )
    .await;

    let was_cancelled = *cancel_rx.borrow();
    state.remove_ai_cancel(&request_id);

    match result {
        Ok(()) => {
            if !was_cancelled {
                let _ = channel.send(AiStreamEvent::Done);
            }
            Ok(())
        }
        Err(err) => {
            if !was_cancelled {
                let _ = channel.send(AiStreamEvent::Error {
                    message: err.message.clone(),
                });
            }
            Err(err)
        }
    }
}

async fn wait_cancelled(rx: &mut watch::Receiver<bool>) {
    while !*rx.borrow() {
        if rx.changed().await.is_err() {
            return;
        }
    }
}

async fn stream_inner(
    url: &str,
    api_key: &str,
    model: &str,
    temperature: Option<f64>,
    messages: &[AiMessage],
    cancel_rx: &mut watch::Receiver<bool>,
    channel: &Channel<AiStreamEvent>,
) -> Result<(), DbError> {
    let client = build_client()?;

    let mut body = json!({
        "model": model,
        "messages": messages,
        "stream": true,
    });
    if !model.to_lowercase().contains("reasoner") {
        if let Some(temp) = temperature {
            body["temperature"] = json!(temp);
        }
    }

    let response = {
        let send_fut = tokio::time::timeout(
            FIRST_RESPONSE_TIMEOUT,
            client
                .post(url)
                .bearer_auth(api_key)
                .header("Accept", "text/event-stream")
                .json(&body)
                .send(),
        );
        let cancel_fut = wait_cancelled(cancel_rx);
        pin_mut!(send_fut, cancel_fut);

        match select(cancel_fut, send_fut).await {
            Either::Left(_) => return Ok(()),
            Either::Right((res, _)) => res
                .map_err(|_| {
                    DbError::new(tr(
                        "连接 AI 接口超时，请检查网络或代理设置",
                        "Timed out connecting to AI API. Check your network or proxy settings.",
                    ))
                })?
                .map_err(|e| {
                    DbError::new(if is_en() {
                        format!("Failed to connect to AI API: {e}")
                    } else {
                        format!("连接 AI 接口失败：{e}")
                    })
                })?,
        }
    };

    let status = response.status();
    if !status.is_success() {
        let err_body = response.text().await.unwrap_or_default();
        return Err(DbError::new(extract_error_message(status, &err_body)));
    }

    let mut resp = response;
    let mut byte_buf: Vec<u8> = Vec::with_capacity(4096);

    loop {
        if *cancel_rx.borrow() {
            return Ok(());
        }

        let next_chunk = {
            let chunk_fut = tokio::time::timeout(CHUNK_TIMEOUT, resp.chunk());
            let cancel_fut = wait_cancelled(cancel_rx);
            pin_mut!(chunk_fut, cancel_fut);
            match select(cancel_fut, chunk_fut).await {
                Either::Left(_) => return Ok(()),
                Either::Right((res, _)) => res
                    .map_err(|_| {
                        DbError::new(tr(
                            "AI 响应超时，请稍后重试",
                            "AI response timed out. Please try again later.",
                        ))
                    })?
                    .map_err(|e| {
                        DbError::new(if is_en() {
                            format!("Failed to read AI response stream: {e}")
                        } else {
                            format!("读取 AI 响应流失败：{e}")
                        })
                    })?,
            }
        };

        let Some(chunk) = next_chunk else {
            break;
        };

        byte_buf.extend_from_slice(&chunk);

        while let Some(newline_pos) = byte_buf.iter().position(|&b| b == b'\n') {
            let line_bytes: Vec<u8> = byte_buf.drain(..=newline_pos).collect();
            let line = String::from_utf8_lossy(&line_bytes);
            if parse_sse_line(&line, channel)? {
                return Ok(());
            }
            if *cancel_rx.borrow() {
                return Ok(());
            }
        }
    }

    if !byte_buf.is_empty() && !*cancel_rx.borrow() {
        let line = String::from_utf8_lossy(&byte_buf);
        let _ = parse_sse_line(&line, channel)?;
    }

    Ok(())
}

#[tauri::command]
pub fn ai_cancel(state: State<'_, AppState>, request_id: String) {
    state.cancel_ai(&request_id);
}

#[tauri::command]
pub async fn ai_test_connection(config: AiConfig) -> Result<String, DbError> {
    let (url, api_key, model) = validate_config(&config)?;
    let client = reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(TEST_TIMEOUT)
        .user_agent("openNavicat-ai")
        .build()
        .map_err(|e| {
            DbError::new(if is_en() {
                format!("Failed to create HTTP client: {e}")
            } else {
                format!("创建 HTTP 客户端失败：{e}")
            })
        })?;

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
