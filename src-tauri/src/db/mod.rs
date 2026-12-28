//! MySQL sessions, schema metadata and statement execution.

pub mod ops;
pub mod sync;
pub mod transfer;
pub mod value;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use futures::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::mysql::{
    MySql, MySqlColumn, MySqlConnectOptions, MySqlConnection, MySqlPool, MySqlPoolOptions, MySqlRow,
    MySqlSslMode,
};
use sqlx::{
    AssertSqlSafe, Column, Connection, Executor, Row, SqlSafeStr, Statement, TypeInfo, ValueRef,
};
use tokio::sync::RwLock;

use crate::error::DbError;
use crate::i18n::{is_en, tr};

/// Largest page [`fetch_table_page`] hands out.
pub const MAX_PAGE_ROWS: u64 = 1000;

const POOL_SIZE: u32 = 4;
const ACQUIRE_TIMEOUT: Duration = Duration::from_secs(10);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

static SESSION_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DbType {
    #[default]
    Mysql,
    Mariadb,
}

pub fn detect_server_kind(version: &str) -> DbType {
    if version.to_ascii_lowercase().contains("mariadb") {
        DbType::Mariadb
    } else {
        DbType::Mysql
    }
}

pub fn server_label(version: &str) -> String {
    if matches!(detect_server_kind(version), DbType::Mariadb) {
        version.to_string()
    } else {
        format!("MySQL {version}")
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectParams {
    #[serde(default)]
    pub db_type: DbType,
    pub host: String,
    pub port: u16,
    pub user: String,
    pub password: String,
    #[serde(default)]
    pub database: Option<String>,
    #[serde(default)]
    pub ssl_mode: SslMode,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SslMode {
    /// Encrypt when the server offers it, which is what most local servers expect.
    #[default]
    Preferred,
    Disabled,
    Required,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub session_id: String,
    pub server_version: String,
    pub server_kind: DbType,
    pub databases: Vec<String>,
    pub current_database: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableInfo {
    pub name: String,
    /// `BASE TABLE` or `VIEW`.
    pub kind: String,
    pub engine: Option<String>,
    /// The server's estimate, not an exact count.
    pub table_rows: Option<u64>,
    pub data_length: Option<u64>,
    pub update_time: Option<String>,
    pub comment: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableColumnRef {
    pub table_name: String,
    pub column_name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnSearchHit {
    pub table_name: String,
    pub column_name: String,
    pub column_type: String,
    pub comment: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnInfo {
    pub name: String,
    pub ordinal: u64,
    pub default_value: Option<String>,
    pub nullable: bool,
    /// The full declared type, e.g. `varchar(255)`.
    pub column_type: String,
    /// `PRI`, `UNI`, `MUL` or empty.
    pub key: String,
    pub extra: String,
    pub comment: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexInfo {
    pub name: String,
    pub unique: bool,
    /// `BTREE`, `HASH`, `FULLTEXT` or `SPATIAL`.
    pub index_type: String,
    /// Ordered column list, including prefix length like `col(10)` when present.
    pub columns: Vec<String>,
    pub cardinality: Option<u64>,
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultColumn {
    pub name: String,
    /// The wire type name, e.g. `BIGINT UNSIGNED` or `VARCHAR`.
    pub type_name: String,
}

impl From<&MySqlColumn> for ResultColumn {
    fn from(column: &MySqlColumn) -> Self {
        Self {
            name: column.name().to_string(),
            type_name: column.type_info().name().to_string(),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TablePage {
    pub columns: Vec<ResultColumn>,
    pub rows: Vec<Vec<Value>>,
    /// A number, or a string when the table has more than 2^53 rows.
    pub total_rows: Value,
    pub elapsed_ms: u64,
    /// Page query with bound filter values inlined for display.
    pub sql: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryResult {
    pub columns: Vec<ResultColumn>,
    pub rows: Vec<Vec<Value>>,
    /// True when more rows matched but were cut off by the collection row limit.
    pub truncated: bool,
    /// Only reported for statements that do not return a result set.
    pub rows_affected: Option<u64>,
    pub last_insert_id: Option<String>,
    pub elapsed_ms: u64,
}

/// Connection pools of the open sessions, keyed by session id.
#[derive(Default)]
pub struct AppState {
    sessions: RwLock<HashMap<String, MySqlPool>>,
    transfer_cancels: std::sync::Mutex<
        HashMap<String, std::sync::Arc<std::sync::atomic::AtomicBool>>,
    >,
    ai_cancels: std::sync::Mutex<
        HashMap<String, tokio::sync::watch::Sender<bool>>,
    >,
    pub pending_update: tokio::sync::Mutex<Option<tauri_plugin_updater::Update>>,
}

impl AppState {
    pub fn register_ai_cancel(
        &self,
        request_id: &str,
        tx: tokio::sync::watch::Sender<bool>,
    ) {
        if let Ok(mut map) = self.ai_cancels.lock() {
            map.insert(request_id.to_string(), tx);
        }
    }

    pub fn cancel_ai(&self, request_id: &str) {
        if let Ok(map) = self.ai_cancels.lock() {
            if let Some(tx) = map.get(request_id) {
                let _ = tx.send(true);
            }
        }
    }

    pub fn remove_ai_cancel(&self, request_id: &str) {
        if let Ok(mut map) = self.ai_cancels.lock() {
            map.remove(request_id);
        }
    }

    pub async fn pool(&self, session_id: &str) -> Result<MySqlPool, DbError> {
        self.sessions
            .read()
            .await
            .get(session_id)
            .cloned()
            .ok_or_else(|| DbError::new(tr("会话已失效，请重新连接", "Session expired. Please reconnect.")))
    }

    pub fn register_transfer(&self, task_id: &str) -> std::sync::Arc<std::sync::atomic::AtomicBool> {
        let flag = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        self.transfer_cancels
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(task_id.to_string(), flag.clone());
        flag
    }

    pub fn cancel_transfer(&self, task_id: &str) {
        if let Some(flag) = self
            .transfer_cancels
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(task_id)
        {
            flag.store(true, std::sync::atomic::Ordering::Relaxed);
        }
    }

    pub fn remove_transfer(&self, task_id: &str) {
        self.transfer_cancels
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(task_id);
    }
}

fn connect_options(params: &ConnectParams) -> Result<MySqlConnectOptions, DbError> {
    let host = params.host.trim();
    let user = params.user.trim();
    if host.is_empty() {
        return Err(DbError::new(tr("主机不能为空", "Host cannot be empty")));
    }
    if user.is_empty() {
        return Err(DbError::new(tr("用户名不能为空", "User cannot be empty")));
    }

    let ssl_mode = match params.ssl_mode {
        SslMode::Disabled => MySqlSslMode::Disabled,
        SslMode::Preferred => MySqlSslMode::Preferred,
        SslMode::Required => MySqlSslMode::Required,
    };
    let mut options = MySqlConnectOptions::new()
        .host(host)
        .port(params.port)
        .username(user)
        .password(&params.password)
        .ssl_mode(ssl_mode)
        // Keep the server's own time zone. sqlx would otherwise force the session to UTC,
        // which changes what NOW() and TIMESTAMP columns report compared to other clients.
        .timezone(None);
    if let Some(database) = params
        .database
        .as_deref()
        .map(str::trim)
        .filter(|database| !database.is_empty())
    {
        options = options.database(database);
    }
    Ok(options)
}

// Open the first connection on its own so the user sees the actual cause of a failure
// (refused, access denied, timeout) rather than the pool's generic acquire timeout.
async fn probe_connection(
    options: &MySqlConnectOptions,
    host: &str,
    port: u16,
) -> Result<MySqlConnection, DbError> {
    match tokio::time::timeout(CONNECT_TIMEOUT, MySqlConnection::connect_with(options)).await {
        Ok(Ok(connection)) => Ok(connection),
        Ok(Err(error)) => Err(error.into()),
        Err(_) => Err(DbError::new(if is_en() {
            format!(
                "Connection to {host}:{port} timed out after {} seconds",
                CONNECT_TIMEOUT.as_secs()
            )
        } else {
            format!(
                "连接 {host}:{port} 超过 {} 秒没有响应",
                CONNECT_TIMEOUT.as_secs()
            )
        })),
    }
}

pub async fn test_connection(params: ConnectParams) -> Result<String, DbError> {
    let options = connect_options(&params)?;
    let mut connection = probe_connection(&options, params.host.trim(), params.port).await?;
    let version: String = sqlx::query_scalar("SELECT VERSION()")
        .fetch_one(&mut connection)
        .await?;
    let _ = connection.close().await;
    let label = server_label(&version);
    Ok(if is_en() {
        format!("Connected ({label})")
    } else {
        format!("连接成功（{label}）")
    })
}

pub async fn connect(state: &AppState, params: ConnectParams) -> Result<SessionInfo, DbError> {
    let options = connect_options(&params)?;
    let connection = probe_connection(&options, params.host.trim(), params.port).await?;
    let _ = connection.close().await;

    let pool = MySqlPoolOptions::new()
        .max_connections(POOL_SIZE)
        .acquire_timeout(ACQUIRE_TIMEOUT)
        .connect_lazy_with(options);

    let server_version = query_text(&pool, "SELECT VERSION()").await?;
    let server_kind = detect_server_kind(&server_version);
    let info = SessionInfo {
        session_id: new_session_id(),
        server_version,
        server_kind,
        current_database: sqlx::query_scalar::<_, Option<String>>("SELECT DATABASE()")
            .fetch_one(&pool)
            .await?,
        databases: list_databases(&pool).await?,
    };
    state
        .sessions
        .write()
        .await
        .insert(info.session_id.clone(), pool);

    Ok(info)
}

pub async fn disconnect(state: &AppState, session_id: &str) -> Result<(), DbError> {
    if let Some(pool) = state.sessions.write().await.remove(session_id) {
        pool.close().await;
    }
    Ok(())
}

pub async fn list_databases(pool: &MySqlPool) -> Result<Vec<String>, DbError> {
    let rows = sqlx::query("SHOW DATABASES").fetch_all(pool).await?;
    rows.iter().map(|row| text_cell(row, 0)).collect()
}

pub async fn list_tables(pool: &MySqlPool, database: &str) -> Result<Vec<TableInfo>, DbError> {
    let rows = sqlx::query(
        "SELECT CONVERT(table_name USING utf8mb4) AS table_name, \
         CONVERT(table_type USING utf8mb4) AS table_type, \
         CONVERT(engine USING utf8mb4) AS engine, table_rows, data_length, \
         CONVERT(DATE_FORMAT(update_time, '%Y-%m-%d %H:%i:%s') USING utf8mb4) AS update_time, \
         CONVERT(table_comment USING utf8mb4) AS table_comment \
         FROM information_schema.tables \
         WHERE table_schema = ? AND table_type IN ('BASE TABLE', 'VIEW') \
         ORDER BY table_type, table_name",
    )
    .bind(database)
    .fetch_all(pool)
    .await?;

    rows.iter()
        .map(|row| {
            Ok(TableInfo {
                name: text_cell(row, 0)?,
                kind: text_cell(row, 1)?,
                engine: opt_text_cell(row, 2)?,
                table_rows: opt_count_cell(row, 3)?,
                data_length: opt_count_cell(row, 4)?,
                update_time: opt_text_cell(row, 5)?,
                comment: opt_text_cell(row, 6)?,
            })
        })
        .collect()
}

pub async fn list_columns(
    pool: &MySqlPool,
    database: &str,
    table: &str,
) -> Result<Vec<ColumnInfo>, DbError> {
    let rows = sqlx::query(
        "SELECT CONVERT(column_name USING utf8mb4) AS column_name, ordinal_position, \
         CONVERT(column_default USING utf8mb4) AS column_default, \
         CONVERT(is_nullable USING utf8mb4) AS is_nullable, \
         CONVERT(column_type USING utf8mb4) AS column_type, \
         CONVERT(column_key USING utf8mb4) AS column_key, \
         CONVERT(extra USING utf8mb4) AS extra, \
         CONVERT(column_comment USING utf8mb4) AS column_comment \
         FROM information_schema.columns \
         WHERE table_schema = ? AND table_name = ? \
         ORDER BY ordinal_position",
    )
    .bind(database)
    .bind(table)
    .fetch_all(pool)
    .await?;

    rows.iter()
        .map(|row| {
            Ok(ColumnInfo {
                name: text_cell(row, 0)?,
                ordinal: opt_count_cell(row, 1)?.unwrap_or_default(),
                default_value: opt_text_cell(row, 2)?,
                nullable: text_cell(row, 3)? == "YES",
                column_type: text_cell(row, 4)?,
                key: text_cell(row, 5)?,
                extra: text_cell(row, 6)?,
                comment: text_cell(row, 7)?,
            })
        })
        .collect()
}

pub async fn list_database_columns(
    pool: &MySqlPool,
    database: &str,
) -> Result<Vec<TableColumnRef>, DbError> {
    let rows = sqlx::query(
        "SELECT CONVERT(table_name USING utf8mb4) AS table_name, \
         CONVERT(column_name USING utf8mb4) AS column_name \
         FROM information_schema.columns \
         WHERE table_schema = ? \
         ORDER BY table_name, ordinal_position",
    )
    .bind(database)
    .fetch_all(pool)
    .await?;

    rows.iter()
        .map(|row| {
            Ok(TableColumnRef {
                table_name: text_cell(row, 0)?,
                column_name: text_cell(row, 1)?,
            })
        })
        .collect()
}

pub async fn search_columns(
    pool: &MySqlPool,
    database: &str,
    keyword: &str,
    limit: u32,
) -> Result<Vec<ColumnSearchHit>, DbError> {
    let terms: Vec<String> = keyword
        .split_whitespace()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    if terms.is_empty() {
        return Ok(Vec::new());
    }

    let rows = sqlx::query(
        "SELECT CONVERT(table_name USING utf8mb4) AS table_name, \
         CONVERT(column_name USING utf8mb4) AS column_name, \
         CONVERT(column_type USING utf8mb4) AS column_type, \
         CONVERT(column_comment USING utf8mb4) AS column_comment \
         FROM information_schema.columns \
         WHERE table_schema = ? \
         ORDER BY table_name, ordinal_position",
    )
    .bind(database)
    .fetch_all(pool)
    .await?;

    let cap = limit.clamp(1, 200) as usize;
    let mut hits = Vec::new();
    for row in &rows {
        let table_name = text_cell(row, 0)?;
        let column_name = text_cell(row, 1)?;
        let column_type = text_cell(row, 2)?;
        let comment = raw_text_cell(row, 3)?.unwrap_or_default();
        let hay = format!(
            "{} {} {}",
            table_name.to_lowercase(),
            column_name.to_lowercase(),
            comment.to_lowercase()
        );
        if terms.iter().any(|term| hay.contains(term)) {
            hits.push(ColumnSearchHit {
                table_name,
                column_name,
                column_type,
                comment,
            });
            if hits.len() >= cap {
                break;
            }
        }
    }
    Ok(hits)
}

pub async fn list_indexes(
    pool: &MySqlPool,
    database: &str,
    table: &str,
) -> Result<Vec<IndexInfo>, DbError> {
    let rows = sqlx::query(
        "SELECT CONVERT(index_name USING utf8mb4) AS index_name, \
         non_unique, \
         CONVERT(column_name USING utf8mb4) AS column_name, \
         sub_part, \
         CONVERT(index_type USING utf8mb4) AS index_type, \
         cardinality, \
         CONVERT(index_comment USING utf8mb4) AS index_comment \
         FROM information_schema.statistics \
         WHERE table_schema = ? AND table_name = ? \
         ORDER BY (index_name <> 'PRIMARY'), index_name, seq_in_index",
    )
    .bind(database)
    .bind(table)
    .fetch_all(pool)
    .await?;

    let mut indexes: Vec<IndexInfo> = Vec::new();
    for row in &rows {
        let name = text_cell(row, 0)?;
        let column = opt_text_cell(row, 2)?.unwrap_or_else(|| tr("(表达式)", "(expression)").to_string());
        let column_label = match opt_count_cell(row, 3)? {
            Some(sub_part) if sub_part > 0 => format!("{column}({sub_part})"),
            _ => column,
        };
        if indexes.last().map(|item| item.name.as_str()) != Some(name.as_str()) {
            indexes.push(IndexInfo {
                name,
                unique: opt_count_cell(row, 1)?.unwrap_or(1) == 0,
                index_type: text_cell(row, 4)?,
                columns: Vec::new(),
                cardinality: opt_count_cell(row, 5)?,
                comment: opt_text_cell(row, 6)?,
            });
        }
        if let Some(current) = indexes.last_mut() {
            current.columns.push(column_label);
        }
    }
    Ok(indexes)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilterCondition {
    pub column: String,
    pub op: String,
    #[serde(default)]
    pub value: String,
    #[serde(default)]
    pub logic: String,
}

enum BindParam {
    Count(u64),
    Text(String),
}

fn sql_literal(value: &str) -> String {
    format!("'{}'", value.replace('\\', "\\\\").replace('\'', "\\'"))
}

fn build_filter_where(filters: &[FilterCondition]) -> Result<(String, String, Vec<String>), DbError> {
    if filters.is_empty() {
        return Ok((String::new(), String::new(), Vec::new()));
    }
    let mut parts = Vec::with_capacity(filters.len());
    let mut display_parts = Vec::with_capacity(filters.len());
    let mut values = Vec::new();
    for (index, filter) in filters.iter().enumerate() {
        let column = filter.column.trim();
        if column.is_empty() {
            return Err(DbError::new(tr("筛选列名不能为空", "Filter column cannot be empty")));
        }
        let op = filter.op.as_str();
        let (expr, display_expr) = match op {
            "=" | "!=" | "<>" | "<" | "<=" | ">" | ">=" | "LIKE" | "NOT LIKE" => {
                values.push(filter.value.clone());
                (
                    format!("{} {op} ?", quote_ident(column)),
                    format!("{} {op} {}", quote_ident(column), sql_literal(&filter.value)),
                )
            }
            "IS NULL" | "IS NOT NULL" => (
                format!("{} {op}", quote_ident(column)),
                format!("{} {op}", quote_ident(column)),
            ),
            _ => {
                return Err(DbError::new(if is_en() {
                    format!("Unsupported filter operator: {op}")
                } else {
                    format!("不支持的筛选操作符：{op}")
                }));
            }
        };
        if index == 0 {
            parts.push(expr);
            display_parts.push(display_expr);
        } else {
            let logic = if filter.logic.eq_ignore_ascii_case("OR") {
                "OR"
            } else {
                "AND"
            };
            parts.push(format!("{logic} {expr}"));
            display_parts.push(format!("{logic} {display_expr}"));
        }
    }
    Ok((
        format!(" WHERE {}", parts.join(" ")),
        format!(" WHERE {}", display_parts.join(" ")),
        values,
    ))
}

pub async fn fetch_table_page(
    pool: &MySqlPool,
    database: &str,
    table: &str,
    offset: u64,
    limit: u64,
    filters: &[FilterCondition],
) -> Result<TablePage, DbError> {
    let start = Instant::now();
    let qualified = format!("{}.{}", quote_ident(database), quote_ident(table));
    let limit = limit.clamp(1, MAX_PAGE_ROWS);
    let (where_sql, where_display, filter_values) = build_filter_where(filters)?;

    let count_sql = format!("SELECT COUNT(*) FROM {qualified}{where_sql}");
    let mut count_query = sqlx::query_scalar::<_, i64>(AssertSqlSafe(count_sql.as_str()));
    for value in &filter_values {
        count_query = count_query.bind(value.clone());
    }
    let total_rows: i64 = count_query.fetch_one(pool).await?;

    let sql = format!("SELECT * FROM {qualified}{where_sql} LIMIT ? OFFSET ?");
    let display_sql = format!("SELECT * FROM {qualified}{where_display} LIMIT {limit} OFFSET {offset}");
    let mut binds: Vec<BindParam> = filter_values
        .into_iter()
        .map(BindParam::Text)
        .collect();
    binds.push(BindParam::Count(limit));
    binds.push(BindParam::Count(offset));
    let (mut columns, rows, _) = collect_rows(pool, sql.as_str(), &binds, limit as usize).await?;
    if columns.is_empty() {
        // An empty table yields no row to take the column metadata from.
        columns = prepared_columns(pool, sql.as_str()).await;
    }
    correct_binary_collation_types(pool, database, table, &mut columns).await;

    Ok(TablePage {
        columns,
        rows,
        total_rows: json!(total_rows.max(0)),
        elapsed_ms: elapsed_ms(start),
        sql: display_sql,
    })
}

/// Columns with `_bin` collations arrive with the wire `BINARY` flag and a BLOB/VARBINARY
/// `type_name`; restore their real string type for the header badge.
async fn correct_binary_collation_types(
    pool: &MySqlPool,
    database: &str,
    table: &str,
    columns: &mut [ResultColumn],
) {
    if !columns.iter().any(|column| is_blob_type(&column.type_name)) {
        return;
    }
    let result = sqlx::query(
        "SELECT column_name, UPPER(data_type) FROM information_schema.columns \
         WHERE table_schema = ? AND table_name = ?",
    )
    .bind(database)
    .bind(table)
    .fetch_all(pool)
    .await;
    let Ok(rows) = result else {
        return;
    };

    let mut real_types = HashMap::new();
    for row in &rows {
        if let (Ok(Some(name)), Ok(Some(kind))) = (raw_text_cell(row, 0), raw_text_cell(row, 1)) {
            real_types.insert(name, kind);
        }
    }
    for column in columns.iter_mut().filter(|c| is_blob_type(&c.type_name)) {
        if let Some(kind) = real_types.get(&column.name) {
            if matches!(
                kind.as_str(),
                "CHAR" | "VARCHAR" | "TINYTEXT" | "TEXT" | "MEDIUMTEXT" | "LONGTEXT" | "ENUM" | "SET"
            ) {
                column.type_name = kind.clone();
            }
        }
    }
}

fn is_blob_type(type_name: &str) -> bool {
    matches!(
        type_name,
        "BINARY" | "VARBINARY" | "TINYBLOB" | "BLOB" | "MEDIUMBLOB" | "LONGBLOB"
    )
}

/// Runs one read-only SQL statement for the AI agent with a hard row cap and timeout,
/// so an exploratory query without `LIMIT` can never freeze the app or exhaust memory.
pub async fn run_ai_sql(
    pool: &MySqlPool,
    database: Option<&str>,
    sql: &str,
    max_rows: usize,
    timeout_secs: u64,
) -> Result<QueryResult, DbError> {
    let start = Instant::now();
    let sql = sql.trim();
    if sql.is_empty() {
        return Err(DbError::new(tr("请输入要执行的 SQL", "Enter SQL to execute")));
    }
    if statement_kind(sql) != StatementKind::Rows {
        return Err(DbError::new(tr(
            "AI 只允许执行只读查询",
            "AI may only execute read-only queries",
        )));
    }

    let timeout_dur = std::time::Duration::from_secs(timeout_secs.clamp(1, 60));
    let fut = async {
        let mut conn = pool.acquire().await?;
        if let Some(db) = database.map(str::trim).filter(|db| !db.is_empty()) {
            sqlx::raw_sql(AssertSqlSafe(format!("USE {}", quote_ident(db))))
                .execute(&mut *conn)
                .await?;
        }
        let (mut columns, rows, truncated) =
            collect_rows(&mut *conn, sql, &[], max_rows.clamp(1, 500)).await?;
        if columns.is_empty() {
            columns = prepared_columns(&mut *conn, sql).await;
        }
        Ok::<_, DbError>((columns, rows, truncated))
    };

    let (columns, rows, truncated) = tokio::time::timeout(timeout_dur, fut)
        .await
        .map_err(|_| {
            DbError::new(if is_en() {
                format!("Query timed out after {timeout_secs}s")
            } else {
                format!("查询超过 {timeout_secs} 秒已超时中止")
            })
        })??;

    Ok(QueryResult {
        columns,
        rows,
        truncated,
        rows_affected: None,
        last_insert_id: None,
        elapsed_ms: elapsed_ms(start),
    })
}

/// Runs one statement typed by the user.
///
/// The stream sqlx hands out does not carry the affected row count, so statements that return
/// no result set go through `execute()` instead. The first keyword decides which path is taken.
pub async fn run_sql(
    pool: &MySqlPool,
    database: Option<&str>,
    sql: &str,
) -> Result<QueryResult, DbError> {
    let start = Instant::now();
    let sql = sql.trim();
    if sql.is_empty() {
        return Err(DbError::new(tr("请输入要执行的 SQL", "Enter SQL to execute")));
    }

    let mut conn = pool.acquire().await?;
    if let Some(db) = database.map(str::trim).filter(|db| !db.is_empty()) {
        // `USE` is rejected by MySQL's prepared-statement protocol; send it as plain SQL.
        sqlx::raw_sql(AssertSqlSafe(format!("USE {}", quote_ident(db))))
            .execute(&mut *conn)
            .await?;
    }

    let (columns, rows, truncated, rows_affected, last_insert_id) = match statement_kind(sql) {
        StatementKind::Rows => {
            let (mut columns, rows, truncated) =
                collect_rows(&mut *conn, sql, &[], usize::MAX).await?;
            if columns.is_empty() {
                columns = prepared_columns(&mut *conn, sql).await;
            }
            (columns, rows, truncated, None, None)
        }
        StatementKind::Execute => {
            let done = sqlx::query(AssertSqlSafe(sql)).execute(&mut *conn).await?;
            let insert_id = done.last_insert_id();
            (
                Vec::new(),
                Vec::new(),
                false,
                Some(done.rows_affected()),
                (insert_id != 0).then(|| insert_id.to_string()),
            )
        }
    };

    Ok(QueryResult {
        columns,
        rows,
        truncated,
        rows_affected,
        last_insert_id,
        elapsed_ms: elapsed_ms(start),
    })
}

#[derive(Debug, PartialEq, Eq)]
pub enum StatementKind {
    /// Returns a result set, read as a row stream.
    Rows,
    /// Returns no rows; run with `execute()` to get the affected row count.
    Execute,
}

/// Classifies a statement by its leading keyword. Anything that can produce a result set
/// takes the row path; unknown keywords take the `execute()` path, which still runs them.
pub fn statement_kind(sql: &str) -> StatementKind {
    match first_keyword(sql).as_str() {
        "SELECT" | "SHOW" | "DESCRIBE" | "DESC" | "EXPLAIN" | "WITH" | "TABLE" | "VALUES"
        | "CALL" | "ANALYZE" | "CHECK" | "CHECKSUM" | "OPTIMIZE" | "REPAIR" | "HELP"
        | "HANDLER" => StatementKind::Rows,
        _ => StatementKind::Execute,
    }
}

/// Quotes a schema, table or column name for use in a statement.
pub fn quote_ident(name: &str) -> String {
    format!("`{}`", name.replace('`', "``"))
}

/// A result with no rows carries no column metadata either, so the statement is prepared on its
/// own to read its column list. Preparing does not execute it. Best effort: a statement MySQL
/// cannot prepare just reports no columns.
async fn prepared_columns<'q, E>(executor: E, sql: &'q str) -> Vec<ResultColumn>
where
    E: Executor<'q, Database = MySql>,
{
    match executor.prepare(AssertSqlSafe(sql).into_sql_str()).await {
        Ok(statement) => statement.columns().iter().map(ResultColumn::from).collect(),
        Err(_) => Vec::new(),
    }
}

/// Streams rows off the server until the statement ends or `max_rows` has been collected.
async fn collect_rows<'q, E>(
    executor: E,
    sql: &'q str,
    binds: &[BindParam],
    max_rows: usize,
) -> Result<(Vec<ResultColumn>, Vec<Vec<Value>>, bool), DbError>
where
    E: Executor<'q, Database = MySql>,
{
    let mut query = sqlx::query(AssertSqlSafe(sql));
    for value in binds {
        query = match value {
            BindParam::Count(v) => query.bind(*v),
            BindParam::Text(v) => query.bind(v.clone()),
        };
    }

    let mut columns = Vec::new();
    let mut rows: Vec<Vec<Value>> = Vec::new();
    let mut truncated = false;
    let mut stream = query.fetch(executor);
    while let Some(row) = stream.next().await {
        let row: MySqlRow = row?;
        if rows.len() >= max_rows {
            truncated = true;
            break;
        }
        if columns.is_empty() {
            columns = row.columns().iter().map(ResultColumn::from).collect();
        }
        let mut cells = Vec::with_capacity(row.len());
        for index in 0..row.len() {
            let raw = row.try_get_raw(index)?;
            cells.push(value::cell_to_json(&raw));
        }
        rows.push(cells);
    }

    Ok((columns, rows, truncated))
}

async fn query_text(pool: &MySqlPool, sql: &str) -> Result<String, DbError> {
    sqlx::query_scalar::<_, String>(AssertSqlSafe(sql))
        .fetch_one(pool)
        .await
        .map_err(Into::into)
}

fn cell(row: &MySqlRow, index: usize) -> Result<Value, DbError> {
    let raw = row.try_get_raw(index)?;
    Ok(value::cell_to_json(&raw))
}

// information_schema string columns can arrive tagged with the binary charset even when their
// bytes are UTF-8 text, so decode them directly instead of routing through BLOB previews.
fn raw_text_cell(row: &MySqlRow, index: usize) -> Result<Option<String>, DbError> {
    let raw = row.try_get_raw(index)?;
    if raw.is_null() {
        return Ok(None);
    }
    if let Ok(text) = <String as sqlx::Decode<MySql>>::decode(raw.clone()) {
        return Ok(Some(text));
    }
    match <Vec<u8> as sqlx::Decode<MySql>>::decode(raw) {
        Ok(bytes) => Ok(Some(String::from_utf8_lossy(&bytes).into_owned())),
        Err(_) => Err(DbError::new(tr("无法读取文本元数据", "Unable to read text metadata"))),
    }
}

fn text_cell(row: &MySqlRow, index: usize) -> Result<String, DbError> {
    Ok(match raw_text_cell(row, index)? {
        Some(text) => text,
        None => match cell(row, index)? {
            Value::Null => String::new(),
            other => other.to_string(),
        },
    })
}

/// Like [`text_cell`], with empty strings reported as absent.
fn opt_text_cell(row: &MySqlRow, index: usize) -> Result<Option<String>, DbError> {
    Ok(raw_text_cell(row, index)?.filter(|text| !text.is_empty()))
}

fn opt_count_cell(row: &MySqlRow, index: usize) -> Result<Option<u64>, DbError> {
    Ok(match cell(row, index)? {
        Value::Number(number) => number.as_u64(),
        Value::String(text) => text.parse().ok(),
        _ => None,
    })
}

/// The first keyword of a statement, uppercased, skipping leading whitespace and comments.
fn first_keyword(sql: &str) -> String {
    let mut rest = sql;
    loop {
        rest = rest.trim_start();
        if let Some(after) = rest.strip_prefix("--") {
            if after.is_empty() || after.starts_with([' ', '\t', '\r', '\n']) {
                rest = skip_line(after);
                continue;
            }
        } else if let Some(after) = rest.strip_prefix('#') {
            rest = skip_line(after);
            continue;
        } else if let Some(after) = rest.strip_prefix("/*") {
            if let Some(body) = after.strip_prefix('!') {
                // `/*! ... */` is an executable comment: its body runs, so it holds the
                // statement. The digits after `!` are the minimum server version.
                rest = body.trim_start_matches(|c: char| c.is_ascii_digit());
                continue;
            }
            match after.find("*/") {
                Some(end) => rest = &after[end + 2..],
                None => return String::new(),
            }
            continue;
        } else if let Some(after) = rest.strip_prefix('(') {
            rest = after;
            continue;
        }
        break;
    }

    rest.chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
        .collect::<String>()
        .to_ascii_uppercase()
}

fn skip_line(rest: &str) -> &str {
    match rest.find('\n') {
        Some(newline) => &rest[newline + 1..],
        None => "",
    }
}

fn new_session_id() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|passed| passed.as_nanos())
        .unwrap_or_default();
    format!(
        "{nanos:x}-{:x}",
        SESSION_COUNTER.fetch_add(1, Ordering::Relaxed)
    )
}

fn elapsed_ms(start: Instant) -> u64 {
    u64::try_from(start.elapsed().as_millis()).unwrap_or(u64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quote_ident_escapes_backticks() {
        assert_eq!(quote_ident("users"), "`users`");
        assert_eq!(quote_ident("a`b"), "`a``b`");
        assert_eq!(quote_ident(""), "``");
    }

    #[test]
    fn result_statements_are_streamed() {
        for sql in [
            "SELECT 1",
            "select * from t",
            "SHOW TABLES",
            "DESCRIBE t",
            "EXPLAIN SELECT 1",
            "WITH c AS (SELECT 1) SELECT * FROM c",
            "CALL p()",
            "TABLE t",
        ] {
            assert_eq!(statement_kind(sql), StatementKind::Rows, "{sql}");
        }
    }

    #[test]
    fn other_statements_report_affected_rows() {
        for sql in [
            "INSERT INTO t VALUES (1)",
            "UPDATE t SET a = 1",
            "DELETE FROM t",
            "CREATE TABLE t (a INT)",
            "SET NAMES utf8mb4",
            "USE db",
            "BEGIN",
            "COMMIT",
            "SOMETHING NEW",
        ] {
            assert_eq!(statement_kind(sql), StatementKind::Execute, "{sql}");
        }
    }

    #[test]
    fn first_keyword_skips_comments_and_parens() {
        assert_eq!(first_keyword("  select 1"), "SELECT");
        assert_eq!(first_keyword("-- leading comment\nSELECT 1"), "SELECT");
        assert_eq!(first_keyword("# hash comment\r\nSHOW TABLES"), "SHOW");
        assert_eq!(first_keyword("/*+ hint */ SELECT 1"), "SELECT");
        assert_eq!(first_keyword("/*!40101 SET @a = 1 */"), "SET");
        assert_eq!(first_keyword("(SELECT 1) UNION (SELECT 2)"), "SELECT");
        assert_eq!(first_keyword(""), "");
        assert_eq!(first_keyword("/* never closed"), "");
    }

    #[test]
    fn double_dash_without_space_is_not_a_comment() {
        // `--1` is the expression "minus minus 1", so there is no keyword to find.
        assert_eq!(first_keyword("--1"), "");
    }

    #[test]
    fn session_ids_are_unique() {
        assert_ne!(new_session_id(), new_session_id());
    }

    #[test]
    fn detects_mariadb_and_formats_server_label() {
        assert_eq!(detect_server_kind("11.4.2-MariaDB"), DbType::Mariadb);
        assert_eq!(
            detect_server_kind("10.11.6-mariadb-1:10.11.6+maria~ubu2204"),
            DbType::Mariadb
        );
        assert_eq!(detect_server_kind("8.0.36"), DbType::Mysql);
        assert_eq!(server_label("11.4.2-MariaDB"), "11.4.2-MariaDB");
        assert_eq!(server_label("8.0.36"), "MySQL 8.0.36");
    }
}
