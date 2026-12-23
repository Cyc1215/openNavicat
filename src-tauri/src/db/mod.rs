//! MySQL sessions, schema metadata and statement execution.

pub mod value;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use futures::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::mysql::{
    MySqlColumn, MySqlConnectOptions, MySqlConnection, MySqlPool, MySqlPoolOptions, MySqlRow,
    MySqlSslMode,
};
use sqlx::{AssertSqlSafe, Column, Connection, Executor, Row, SqlSafeStr, Statement, TypeInfo};
use tokio::sync::RwLock;

use crate::error::DbError;

/// Rows returned at most for a statement typed in the SQL editor. Browsing a table pages
/// through the data instead.
pub const MAX_SQL_ROWS: usize = 1000;
/// Largest page [`fetch_table_page`] hands out.
pub const MAX_PAGE_ROWS: u64 = 1000;

const POOL_SIZE: u32 = 4;
const ACQUIRE_TIMEOUT: Duration = Duration::from_secs(10);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

static SESSION_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectParams {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub password: String,
    #[serde(default)]
    pub database: Option<String>,
    #[serde(default)]
    pub ssl_mode: SslMode,
}

#[derive(Debug, Default, Deserialize)]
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
    pub comment: Option<String>,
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
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryResult {
    pub columns: Vec<ResultColumn>,
    pub rows: Vec<Vec<Value>>,
    /// True when more rows matched but were cut off at [`MAX_SQL_ROWS`].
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
}

impl AppState {
    pub async fn pool(&self, session_id: &str) -> Result<MySqlPool, DbError> {
        self.sessions
            .read()
            .await
            .get(session_id)
            .cloned()
            .ok_or_else(|| DbError::new("会话已失效，请重新连接"))
    }
}

pub async fn connect(state: &AppState, params: ConnectParams) -> Result<SessionInfo, DbError> {
    let host = params.host.trim();
    let user = params.user.trim();
    if host.is_empty() {
        return Err(DbError::new("主机不能为空"));
    }
    if user.is_empty() {
        return Err(DbError::new("用户名不能为空"));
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

    // Open the first connection on its own so the user sees the actual cause of a failure
    // (refused, access denied, timeout) rather than the pool's generic acquire timeout.
    match tokio::time::timeout(CONNECT_TIMEOUT, MySqlConnection::connect_with(&options)).await {
        Ok(Ok(connection)) => {
            let _ = connection.close().await;
        }
        Ok(Err(error)) => return Err(error.into()),
        Err(_) => {
            return Err(DbError::new(format!(
                "连接 {}:{} 超过 {} 秒没有响应",
                host,
                params.port,
                CONNECT_TIMEOUT.as_secs()
            )));
        }
    }

    let pool = MySqlPoolOptions::new()
        .max_connections(POOL_SIZE)
        .acquire_timeout(ACQUIRE_TIMEOUT)
        .connect_lazy_with(options);

    let info = SessionInfo {
        session_id: new_session_id(),
        server_version: query_text(&pool, "SELECT VERSION()").await?,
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
        "SELECT table_name, table_type, engine, table_rows, table_comment \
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
                comment: opt_text_cell(row, 4)?,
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
        "SELECT column_name, ordinal_position, column_default, is_nullable, column_type, \
         column_key, extra, column_comment \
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

pub async fn fetch_table_page(
    pool: &MySqlPool,
    database: &str,
    table: &str,
    offset: u64,
    limit: u64,
) -> Result<TablePage, DbError> {
    let start = Instant::now();
    let qualified = format!("{}.{}", quote_ident(database), quote_ident(table));
    let limit = limit.clamp(1, MAX_PAGE_ROWS);

    let count_sql = format!("SELECT COUNT(*) FROM {qualified}");
    let total_rows: i64 = sqlx::query_scalar::<_, i64>(AssertSqlSafe(count_sql.as_str()))
        .fetch_one(pool)
        .await?;

    let sql = format!("SELECT * FROM {qualified} LIMIT ? OFFSET ?");
    let (mut columns, rows, _) =
        collect_rows(pool, sql.as_str(), &[limit, offset], limit as usize).await?;
    if columns.is_empty() {
        // An empty table yields no row to take the column metadata from.
        columns = prepared_columns(pool, sql.as_str()).await;
    }

    Ok(TablePage {
        columns,
        rows,
        total_rows: json!(total_rows.max(0)),
        elapsed_ms: elapsed_ms(start),
    })
}

/// Runs one statement typed by the user.
///
/// The stream sqlx hands out does not carry the affected row count, so statements that return
/// no result set go through `execute()` instead. The first keyword decides which path is taken.
pub async fn run_sql(pool: &MySqlPool, sql: &str) -> Result<QueryResult, DbError> {
    let start = Instant::now();
    let sql = sql.trim();
    if sql.is_empty() {
        return Err(DbError::new("请输入要执行的 SQL"));
    }

    let (columns, rows, truncated, rows_affected, last_insert_id) = match statement_kind(sql) {
        StatementKind::Rows => {
            let (mut columns, rows, truncated) = collect_rows(pool, sql, &[], MAX_SQL_ROWS).await?;
            if columns.is_empty() {
                columns = prepared_columns(pool, sql).await;
            }
            (columns, rows, truncated, None, None)
        }
        StatementKind::Execute => {
            let done = sqlx::query(AssertSqlSafe(sql)).execute(pool).await?;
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
async fn prepared_columns(pool: &MySqlPool, sql: &str) -> Vec<ResultColumn> {
    match pool.prepare(AssertSqlSafe(sql).into_sql_str()).await {
        Ok(statement) => statement.columns().iter().map(ResultColumn::from).collect(),
        Err(_) => Vec::new(),
    }
}

/// Streams rows off the server until the statement ends or `max_rows` has been collected.
async fn collect_rows(
    pool: &MySqlPool,
    sql: &str,
    binds: &[u64],
    max_rows: usize,
) -> Result<(Vec<ResultColumn>, Vec<Vec<Value>>, bool), DbError> {
    let mut query = sqlx::query(AssertSqlSafe(sql));
    for value in binds {
        query = query.bind(*value);
    }

    let mut columns = Vec::new();
    let mut rows: Vec<Vec<Value>> = Vec::new();
    let mut truncated = false;
    let mut stream = query.fetch(pool);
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

fn text_cell(row: &MySqlRow, index: usize) -> Result<String, DbError> {
    Ok(match cell(row, index)? {
        Value::String(text) => text,
        Value::Null => String::new(),
        other => other.to_string(),
    })
}

/// Like [`text_cell`], with empty strings reported as absent.
fn opt_text_cell(row: &MySqlRow, index: usize) -> Result<Option<String>, DbError> {
    Ok(match cell(row, index)? {
        Value::String(text) if !text.is_empty() => Some(text),
        Value::String(_) | Value::Null => None,
        other => Some(other.to_string()),
    })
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
}
