use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Update, Updater, UpdaterExt};

use crate::db::AppState;
use crate::error::DbError;
use crate::i18n::{is_en, tr};

const GITEE_API_LATEST: &str = "https://gitee.com/api/v5/repos/cyclone12/open-navicat/releases/latest";
const GITEE_RELEASE_BASE: &str = "https://gitee.com/cyclone12/open-navicat/releases/download";
const GITHUB_MANIFEST: &str =
    "https://github.com/Cyc1215/openNavicat/releases/latest/download/latest.json";
const GITHUB_MIRROR_PREFIX: &str = "https://gh-proxy.com/";
const LOCAL_PROXY: &str = "http://127.0.0.1:7897";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckOutcome {
    pub available: bool,
    pub current_version: String,
    pub version: Option<String>,
    pub notes: Option<String>,
    pub source: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    pub downloaded: u64,
    pub total: Option<u64>,
}

#[derive(Deserialize)]
struct GiteeLatestRelease {
    tag_name: String,
}

struct CheckedSource {
    source: &'static str,
    update: Option<Update>,
}

fn http_client() -> Result<reqwest::Client, DbError> {
    reqwest::Client::builder()
        .no_proxy()
        .user_agent("openNavicat-updater")
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|e| DbError::new(e.to_string()))
}

fn build_updater(
    app: &AppHandle,
    endpoint: &str,
    proxy: Option<&str>,
    timeout_secs: u64,
) -> Result<Updater, DbError> {
    let url = reqwest::Url::parse(endpoint).map_err(|e| DbError::new(e.to_string()))?;
    let mut builder = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|e| DbError::new(e.to_string()))?
        .timeout(Duration::from_secs(timeout_secs));
    if let Some(proxy_url) = proxy {
        let proxy = reqwest::Url::parse(proxy_url).map_err(|e| DbError::new(e.to_string()))?;
        builder = builder.proxy(proxy);
    }
    builder.build().map_err(|e| DbError::new(e.to_string()))
}

async fn gitee_manifest_url() -> Result<String, DbError> {
    let client = http_client()?;
    let release: GiteeLatestRelease = client
        .get(GITEE_API_LATEST)
        .send()
        .await
        .map_err(|e| {
            DbError::new(if is_en() {
                format!("Failed to connect to Gitee: {e}")
            } else {
                format!("连接 Gitee 失败：{e}")
            })
        })?
        .error_for_status()
        .map_err(|e| {
            DbError::new(if is_en() {
                format!("Failed to query latest Gitee release: {e}")
            } else {
                format!("查询 Gitee 最新版本失败：{e}")
            })
        })?
        .json()
        .await
        .map_err(|e| {
            DbError::new(if is_en() {
                format!("Failed to parse Gitee release info: {e}")
            } else {
                format!("解析 Gitee 版本信息失败：{e}")
            })
        })?;
    Ok(format!(
        "{}/{}/latest.json",
        GITEE_RELEASE_BASE, release.tag_name
    ))
}

async fn check_gitee(app: &AppHandle) -> Result<CheckedSource, DbError> {
    let endpoint = gitee_manifest_url().await?;
    let updater = build_updater(app, &endpoint, None, 10)?;
    let update = updater
        .check()
        .await
        .map_err(|e| {
            DbError::new(if is_en() {
                format!("Gitee update check failed: {e}")
            } else {
                format!("Gitee 检查更新失败：{e}")
            })
        })?;
    Ok(CheckedSource {
        source: "gitee",
        update,
    })
}

async fn check_github_direct(app: &AppHandle, proxy: Option<&str>) -> Result<CheckedSource, DbError> {
    let updater = build_updater(app, GITHUB_MANIFEST, proxy, 6)?;
    let result = tokio::time::timeout(Duration::from_secs(8), updater.check())
        .await
        .map_err(|_| DbError::new(tr("GitHub 连接超时", "GitHub connection timed out")))?
        .map_err(|e| {
            DbError::new(if is_en() {
                format!("GitHub update check failed: {e}")
            } else {
                format!("GitHub 检查更新失败：{e}")
            })
        })?;
    Ok(CheckedSource {
        source: "github",
        update: result,
    })
}

async fn check_github_mirror(app: &AppHandle) -> Result<CheckedSource, DbError> {
    let mirror_url = format!("{GITHUB_MIRROR_PREFIX}{GITHUB_MANIFEST}");
    let client = http_client()?;
    let mut manifest: Value = client
        .get(&mirror_url)
        .send()
        .await
        .map_err(|e| {
            DbError::new(if is_en() {
                format!("Mirror update check failed: {e}")
            } else {
                format!("镜像检查更新失败：{e}")
            })
        })?
        .error_for_status()
        .map_err(|e| {
            DbError::new(if is_en() {
                format!("Mirror update check failed: {e}")
            } else {
                format!("镜像检查更新失败：{e}")
            })
        })?
        .json()
        .await
        .map_err(|e| {
            DbError::new(if is_en() {
                format!("Failed to parse mirror manifest: {e}")
            } else {
                format!("镜像版本信息解析失败：{e}")
            })
        })?;

    if let Some(platforms) = manifest.get_mut("platforms").and_then(Value::as_object_mut) {
        for platform in platforms.values_mut() {
            if let Some(url) = platform.get("url").and_then(Value::as_str) {
                if url.starts_with("https://github.com/") {
                    platform["url"] = Value::String(format!("{GITHUB_MIRROR_PREFIX}{url}"));
                }
            }
        }
    }

    let updater = build_updater(app, GITHUB_MANIFEST, None, 15)?;
    let update = updater
        .restore_update(manifest)
        .map_err(|e| {
            DbError::new(if is_en() {
                format!("Invalid mirror release info: {e}")
            } else {
                format!("镜像版本信息无效：{e}")
            })
        })?;
    Ok(CheckedSource {
        source: "github",
        update,
    })
}

async fn check_github(app: &AppHandle) -> Result<CheckedSource, DbError> {
    if let Ok(found) = check_github_direct(app, None).await {
        return Ok(found);
    }
    if let Ok(found) = check_github_direct(app, Some(LOCAL_PROXY)).await {
        return Ok(found);
    }
    check_github_mirror(app).await
}

#[tauri::command]
pub async fn check_update(
    app: AppHandle,
    source: String,
) -> Result<UpdateCheckOutcome, DbError> {
    let checked = match source.as_str() {
        "gitee" => check_gitee(&app).await?,
        "github" => check_github(&app).await?,
        _ => {
            type CheckFuture<'a> =
                Pin<Box<dyn Future<Output = Result<CheckedSource, DbError>> + Send + 'a>>;
            let futures: Vec<CheckFuture<'_>> =
                vec![Box::pin(check_gitee(&app)), Box::pin(check_github(&app))];
            futures::future::select_ok(futures)
                .await
                .map(|(found, _)| found)
                .map_err(|_| {
                    DbError::new(tr(
                        "自动检查更新失败（Gitee 与 GitHub 均连接失败），请手动选择更新源重试",
                        "Automatic update check failed (both Gitee and GitHub unreachable). Select a source manually and retry.",
                    ))
                })?
        }
    };

    let outcome = match &checked.update {
        Some(update) => UpdateCheckOutcome {
            available: true,
            current_version: update.current_version.clone(),
            version: Some(update.version.clone()),
            notes: update.body.clone(),
            source: checked.source.to_string(),
        },
        None => UpdateCheckOutcome {
            available: false,
            current_version: app.package_info().version.to_string(),
            version: None,
            notes: None,
            source: checked.source.to_string(),
        },
    };

    *app.state::<AppState>().pending_update.lock().await = checked.update;
    Ok(outcome)
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    channel: tauri::ipc::Channel<UpdateProgress>,
) -> Result<(), DbError> {
    let update = app
        .state::<AppState>()
        .pending_update
        .lock()
        .await
        .take()
        .ok_or_else(|| DbError::new(tr("请先检查更新", "Check for updates first")))?;

    let mut downloaded = 0u64;
    update
        .download_and_install(
            move |chunk, total| {
                downloaded += chunk as u64;
                let _ = channel.send(UpdateProgress { downloaded, total });
            },
            || {},
        )
        .await
        .map_err(|e| {
            DbError::new(if is_en() {
                format!("Failed to download or install update: {e}")
            } else {
                format!("下载或安装更新失败：{e}")
            })
        })?;

    Ok(())
}
