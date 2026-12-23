pub mod db;
pub mod error;

use db::{AppState, ConnectParams, QueryResult, SessionInfo, TablePage};
use error::DbError;
use tauri::State;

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
) -> Result<TablePage, DbError> {
    let pool = state.pool(&session_id).await?;
    db::fetch_table_page(&pool, &database, &table, offset, limit).await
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            connect_mysql,
            test_connection,
            disconnect,
            list_databases,
            list_tables,
            list_columns,
            list_database_columns,
            list_indexes,
            fetch_table_page,
            run_sql
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
