pub mod ai;
pub mod db;
pub mod error;
pub mod i18n;
pub mod updater;

use db::{AppState, ConnectParams, QueryResult, SessionInfo, TablePage};
use error::DbError;
use serde::Serialize;
use tauri::{Manager, State};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    name: String,
    version: String,
    build_commit: String,
    build_profile: String,
    platform: String,
    tauri_version: String,
    data_dir: String,
}

const ALLOWED_EXTERNAL_URLS: &[&str] = &[
    "https://github.com/Cyc1215/openNavicat",
    "https://github.com/Cyc1215/openNavicat/issues",
    "https://gitee.com/cyclone12/open-navicat",
];

fn resolve_data_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, DbError> {
    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = app.path().home_dir() {
            let webkit_dir = home
                .join("Library")
                .join("WebKit")
                .join(&app.config().identifier);
            if webkit_dir.exists() {
                return Ok(webkit_dir);
            }
        }
    }
    app.path()
        .app_local_data_dir()
        .map_err(|error| DbError::new(error.to_string()))
}

fn format_platform() -> String {
    let os = match std::env::consts::OS {
        "windows" => "Windows",
        "macos" => "macOS",
        "linux" => "Linux",
        other => other,
    };
    format!("{os} {}", std::env::consts::ARCH)
}

#[tauri::command]
fn get_app_info(app: tauri::AppHandle) -> Result<AppInfo, DbError> {
    let pkg = app.package_info();
    let data_dir = resolve_data_dir(&app)?
        .to_string_lossy()
        .replace('\\', "/");
    Ok(AppInfo {
        name: pkg.name.clone(),
        version: pkg.version.to_string(),
        build_commit: option_env!("OPEN_NAVICAT_BUILD_COMMIT")
            .unwrap_or("unknown")
            .to_string(),
        build_profile: if cfg!(debug_assertions) {
            "debug".to_string()
        } else {
            "release".to_string()
        },
        platform: format_platform(),
        tauri_version: tauri::VERSION.to_string(),
        data_dir,
    })
}

#[tauri::command]
fn open_data_dir(app: tauri::AppHandle) -> Result<(), DbError> {
    let dir = resolve_data_dir(&app)?;
    if !dir.exists() {
        std::fs::create_dir_all(&dir).map_err(|error| DbError::new(error.to_string()))?;
    }
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("explorer");
        c.arg(&dir);
        c
    };
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(&dir);
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(&dir);
        c
    };
    cmd.spawn()
        .map_err(|error| DbError::new(error.to_string()))?;
    Ok(())
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), DbError> {
    if !ALLOWED_EXTERNAL_URLS.contains(&url.as_str()) {
        return Err(DbError::new(i18n::tr("不支持打开该链接", "URL is not allowed")));
    }
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("rundll32");
        c.args(["url.dll,FileProtocolHandler", &url]);
        c
    };
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(&url);
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(&url);
        c
    };
    cmd.spawn()
        .map_err(|error| DbError::new(error.to_string()))?;
    Ok(())
}

#[tauri::command]
async fn connect_mysql(
    state: State<'_, AppState>,
    params: ConnectParams,
) -> Result<SessionInfo, DbError> {
    db::connect(&state, params).await
}

#[tauri::command]
async fn test_connection(params: ConnectParams) -> Result<String, DbError> {
    db::test_connection(params).await
}

#[tauri::command]
async fn disconnect(state: State<'_, AppState>, session_id: String) -> Result<(), DbError> {
    db::disconnect(&state, &session_id).await
}

#[tauri::command]
async fn list_databases(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<String>, DbError> {
    let pool = state.pool(&session_id).await?;
    db::list_databases(&pool).await
}

#[tauri::command]
async fn list_tables(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
) -> Result<Vec<db::TableInfo>, DbError> {
    let pool = state.pool(&session_id).await?;
    db::list_tables(&pool, &database).await
}

#[tauri::command]
async fn list_columns(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
) -> Result<Vec<db::ColumnInfo>, DbError> {
    let pool = state.pool(&session_id).await?;
    db::list_columns(&pool, &database, &table).await
}

#[tauri::command]
async fn list_database_columns(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
) -> Result<Vec<db::TableColumnRef>, DbError> {
    let pool = state.pool(&session_id).await?;
    db::list_database_columns(&pool, &database).await
}

#[tauri::command]
async fn search_columns(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    keyword: String,
    limit: Option<u32>,
) -> Result<Vec<db::ColumnSearchHit>, DbError> {
    let pool = state.pool(&session_id).await?;
    db::search_columns(&pool, &database, &keyword, limit.unwrap_or(80)).await
}

#[tauri::command]
async fn list_indexes(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
) -> Result<Vec<db::IndexInfo>, DbError> {
    let pool = state.pool(&session_id).await?;
    db::list_indexes(&pool, &database, &table).await
}

#[tauri::command]
async fn fetch_table_page(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
    offset: u64,
    limit: u64,
    filters: Vec<db::FilterCondition>,
) -> Result<TablePage, DbError> {
    let pool = state.pool(&session_id).await?;
    db::fetch_table_page(&pool, &database, &table, offset, limit, &filters).await
}

#[tauri::command]
async fn run_sql(
    state: State<'_, AppState>,
    session_id: String,
    database: Option<String>,
    sql: String,
) -> Result<QueryResult, DbError> {
    let pool = state.pool(&session_id).await?;
    db::run_sql(&pool, database.as_deref(), &sql).await
}

#[tauri::command]
async fn run_ai_sql(
    state: State<'_, AppState>,
    session_id: String,
    database: Option<String>,
    sql: String,
    max_rows: Option<usize>,
    timeout_secs: Option<u64>,
) -> Result<QueryResult, DbError> {
    let pool = state.pool(&session_id).await?;
    db::run_ai_sql(
        &pool,
        database.as_deref(),
        &sql,
        max_rows.unwrap_or(200),
        timeout_secs.unwrap_or(30),
    )
    .await
}

#[tauri::command]
async fn list_databases_for_params(params: ConnectParams) -> Result<Vec<String>, DbError> {
    db::sync::list_databases_direct(&params).await
}

#[tauri::command]
async fn compare_schema(
    source_params: ConnectParams,
    source_database: String,
    target_params: ConnectParams,
    target_database: String,
) -> Result<Vec<db::sync::TableDiff>, DbError> {
    db::sync::compare_schema_direct(
        &source_params,
        &source_database,
        &target_params,
        &target_database,
    )
    .await
}

#[tauri::command]
async fn execute_schema_sync(
    target_params: ConnectParams,
    target_database: String,
    statements: Vec<String>,
) -> Result<Vec<db::sync::SyncExecOutcome>, DbError> {
    db::sync::execute_sync(&target_params, &target_database, statements).await
}

#[tauri::command]
async fn open_structure_sync_window(app: tauri::AppHandle) -> Result<(), DbError> {
    use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
    if let Some(window) = app.get_webview_window("structure-sync") {
        let _ = window.unminimize();
        window
            .set_focus()
            .map_err(|error| DbError::new(error.to_string()))?;
        return Ok(());
    }
    WebviewWindowBuilder::new(
        &app,
        "structure-sync",
        WebviewUrl::App("sync.html".into()),
    )
    .title(i18n::tr("结构同步 - openNavicat", "Structure Sync - openNavicat"))
    .inner_size(1080.0, 640.0)
    .min_inner_size(880.0, 520.0)
    .center()
    .build()
    .map_err(|error| DbError::new(error.to_string()))?;
    Ok(())
}

#[tauri::command]
async fn close_structure_sync_window(window: tauri::WebviewWindow) -> Result<(), DbError> {
    window.close().map_err(|error| DbError::new(error.to_string()))
}

#[tauri::command]
async fn open_ai_chat_window(app: tauri::AppHandle) -> Result<(), DbError> {
    use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
    if let Some(window) = app.get_webview_window("ai-chat") {
        let _ = window.unminimize();
        window
            .set_focus()
            .map_err(|error| DbError::new(error.to_string()))?;
        return Ok(());
    }
    WebviewWindowBuilder::new(&app, "ai-chat", WebviewUrl::App("ai.html".into()))
        .title(i18n::tr("AI 查询 - openNavicat", "AI Query - openNavicat"))
        .inner_size(960.0, 720.0)
        .min_inner_size(720.0, 480.0)
        .center()
        .build()
        .map_err(|error| DbError::new(error.to_string()))?;
    Ok(())
}

#[tauri::command]
async fn close_ai_chat_window(window: tauri::WebviewWindow) -> Result<(), DbError> {
    window.close().map_err(|error| DbError::new(error.to_string()))
}

#[tauri::command]
fn pick_sql_save_path(default_name: String) -> Result<Option<String>, DbError> {
    db::transfer::pick_sql_save_path(&default_name)
}

#[tauri::command]
fn pick_sql_file() -> Result<Option<db::transfer::PickedFile>, DbError> {
    db::transfer::pick_sql_file()
}

#[tauri::command]
async fn export_sql_file(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: Option<String>,
    content: String,
    drop_if_exists: bool,
    path: String,
    task_id: String,
    progress: tauri::ipc::Channel<db::transfer::ExportProgress>,
) -> Result<db::transfer::ExportSummary, DbError> {
    let pool = state.pool(&session_id).await?;
    let cancel = state.register_transfer(&task_id);
    let result = db::transfer::export_sql_file(
        &pool,
        &database,
        table.as_deref(),
        &content,
        drop_if_exists,
        &path,
        progress,
        cancel,
    )
    .await;
    state.remove_transfer(&task_id);
    result
}

#[tauri::command]
async fn run_sql_file(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    path: String,
    continue_on_error: bool,
    ignore_foreign_keys: bool,
    task_id: String,
    progress: tauri::ipc::Channel<db::transfer::ImportProgress>,
) -> Result<db::transfer::ImportSummary, DbError> {
    let pool = state.pool(&session_id).await?;
    let cancel = state.register_transfer(&task_id);
    let result = db::transfer::run_sql_file(
        &pool,
        &database,
        &path,
        continue_on_error,
        ignore_foreign_keys,
        progress,
        cancel,
    )
    .await;
    state.remove_transfer(&task_id);
    result
}

#[tauri::command]
fn cancel_sql_transfer(state: State<'_, AppState>, task_id: String) -> Result<(), DbError> {
    state.cancel_transfer(&task_id);
    Ok(())
}

#[tauri::command]
async fn list_charsets(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Vec<db::ops::CharsetInfo>, DbError> {
    let pool = state.pool(&session_id).await?;
    db::ops::list_charsets(&pool).await
}

#[tauri::command]
async fn get_database_info(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
) -> Result<db::ops::DatabaseMeta, DbError> {
    let pool = state.pool(&session_id).await?;
    db::ops::get_database_info(&pool, &database).await
}

#[tauri::command]
async fn create_database(
    state: State<'_, AppState>,
    session_id: String,
    name: String,
    charset: Option<String>,
    collation: Option<String>,
) -> Result<(), DbError> {
    let pool = state.pool(&session_id).await?;
    db::ops::create_database(&pool, &name, charset.as_deref(), collation.as_deref()).await
}

#[tauri::command]
async fn alter_database(
    state: State<'_, AppState>,
    session_id: String,
    name: String,
    charset: Option<String>,
    collation: Option<String>,
) -> Result<(), DbError> {
    let pool = state.pool(&session_id).await?;
    db::ops::alter_database(&pool, &name, charset.as_deref(), collation.as_deref()).await
}

#[tauri::command]
async fn drop_database(
    state: State<'_, AppState>,
    session_id: String,
    name: String,
) -> Result<(), DbError> {
    let pool = state.pool(&session_id).await?;
    db::ops::drop_database(&pool, &name).await
}

#[tauri::command]
async fn rename_table(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
    new_name: String,
) -> Result<(), DbError> {
    let pool = state.pool(&session_id).await?;
    db::ops::rename_table(&pool, &database, &table, &new_name).await
}

#[tauri::command]
async fn empty_table(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
) -> Result<(), DbError> {
    let pool = state.pool(&session_id).await?;
    db::ops::empty_table(&pool, &database, &table).await
}

#[tauri::command]
async fn truncate_table(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
) -> Result<(), DbError> {
    let pool = state.pool(&session_id).await?;
    db::ops::truncate_table(&pool, &database, &table).await
}

#[tauri::command]
async fn drop_table(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
    is_view: bool,
) -> Result<(), DbError> {
    let pool = state.pool(&session_id).await?;
    db::ops::drop_table(&pool, &database, &table, is_view).await
}

#[tauri::command]
async fn duplicate_table(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    source_table: String,
    new_table: String,
    include_data: bool,
) -> Result<(), DbError> {
    let pool = state.pool(&session_id).await?;
    db::ops::duplicate_table(&pool, &database, &source_table, &new_table, include_data).await
}

#[tauri::command]
async fn get_table_meta(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
) -> Result<db::ops::TableMeta, DbError> {
    let pool = state.pool(&session_id).await?;
    db::ops::get_table_meta(&pool, &database, &table).await
}

#[tauri::command]
async fn update_table_row(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
    changes: Vec<db::ops::CellChange>,
    keys: Vec<db::ops::RowKey>,
) -> Result<db::ops::RowEditOutcome, DbError> {
    let pool = state.pool(&session_id).await?;
    db::ops::update_table_row(&pool, &database, &table, &changes, &keys).await
}

#[tauri::command]
async fn insert_table_row(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
    values: Vec<db::ops::CellChange>,
) -> Result<db::ops::RowEditOutcome, DbError> {
    let pool = state.pool(&session_id).await?;
    db::ops::insert_table_row(&pool, &database, &table, &values).await
}

#[tauri::command]
async fn delete_table_rows(
    state: State<'_, AppState>,
    session_id: String,
    database: String,
    table: String,
    rows: Vec<Vec<db::ops::RowKey>>,
) -> Result<db::ops::RowEditOutcome, DbError> {
    let pool = state.pool(&session_id).await?;
    db::ops::delete_table_rows(&pool, &database, &table, &rows).await
}

#[tauri::command]
fn set_locale(locale: String) {
    i18n::set_locale(&locale);
}

#[tauri::command]
fn show_main_window(app: tauri::AppHandle, window: tauri::WebviewWindow) -> Result<(), DbError> {
    use tauri::Manager;
    window.maximize().map_err(|e| DbError::new(e.to_string()))?;
    window.show().map_err(|e| DbError::new(e.to_string()))?;
    window.set_focus().map_err(|e| DbError::new(e.to_string()))?;
    if let Some(splash) = app.get_webview_window("splash") {
        let _ = splash.close();
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = rustls::crypto::ring::default_provider().install_default();

    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(AppState::default())
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                use tauri::Manager;
                let app = window.app_handle();
                for label in ["ai-chat", "structure-sync"] {
                    if let Some(child) = app.get_webview_window(label) {
                        let _ = child.close();
                    }
                }
            }
        })
        .setup(|app| {
            tauri::WebviewWindowBuilder::new(
                app,
                "splash",
                tauri::WebviewUrl::App("splash.html".into()),
            )
            .title("openNavicat")
            .inner_size(420.0, 360.0)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .center()
            .build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            connect_mysql,
            test_connection,
            disconnect,
            list_databases,
            list_tables,
            list_columns,
            list_database_columns,
            search_columns,
            list_indexes,
            fetch_table_page,
            run_sql,
            run_ai_sql,
            list_databases_for_params,
            compare_schema,
            execute_schema_sync,
            open_structure_sync_window,
            close_structure_sync_window,
            open_ai_chat_window,
            close_ai_chat_window,
            pick_sql_save_path,
            pick_sql_file,
            export_sql_file,
            run_sql_file,
            cancel_sql_transfer,
            list_charsets,
            get_database_info,
            create_database,
            alter_database,
            drop_database,
            rename_table,
            empty_table,
            truncate_table,
            drop_table,
            duplicate_table,
            get_table_meta,
            update_table_row,
            insert_table_row,
            delete_table_rows,
            show_main_window,
            set_locale,
            get_app_info,
            open_data_dir,
            open_external_url,
            updater::check_update,
            updater::install_update,
            ai::ai_chat,
            ai::ai_cancel,
            ai::ai_test_connection
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
