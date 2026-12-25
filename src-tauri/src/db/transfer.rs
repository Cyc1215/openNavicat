//! SQL dump (export) and SQL script execution (import).

use std::collections::{HashMap, VecDeque};
use std::fs::File;
use std::io::{BufRead, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use bigdecimal::BigDecimal;
use chrono::{NaiveDate, NaiveDateTime};
use serde::Serialize;
use sqlx::decode::Decode;
use sqlx::mysql::types::MySqlTime;
use sqlx::mysql::{MySql, MySqlPool, MySqlValueRef};
use sqlx::{AssertSqlSafe, Column, Row, TypeInfo, ValueRef};
use tauri::ipc::Channel;

use super::sync::strip_auto_increment;
use super::value::format_datetime;
use super::{list_tables, opt_text_cell, quote_ident, raw_text_cell, text_cell, TableInfo};
use crate::error::DbError;
use crate::i18n::{is_en, tr};

const INSERT_BATCH_ROWS: usize = 500;
const INSERT_BATCH_BYTES: usize = 512 * 1024;
const MAX_REPORTED_ERRORS: usize = 20;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedFile {
    pub path: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgress {
    pub tables_done: usize,
    pub tables_total: usize,
    pub current_table: String,
    pub rows: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSummary {
    pub path: String,
    pub tables: usize,
    pub rows: u64,
    pub bytes: u64,
    pub elapsed_ms: u64,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportProgress {
    pub executed: u64,
    pub failed: u64,
    pub preview: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub executed: u64,
    pub succeeded: u64,
    pub failed: u64,
    pub cancelled: bool,
    pub elapsed_ms: u64,
    pub errors: Vec<String>,
}

pub fn pick_sql_save_path(default_name: &str) -> Result<Option<String>, DbError> {
    let picked = rfd::FileDialog::new()
        .set_title(tr("转储 SQL 文件", "Dump SQL File"))
        .add_filter(tr("SQL 文件", "SQL Files"), &["sql"])
        .set_file_name(default_name)
        .save_file();
    Ok(picked.map(|path: PathBuf| path.to_string_lossy().into_owned()))
}

pub fn pick_sql_file() -> Result<Option<PickedFile>, DbError> {
    let picked = rfd::FileDialog::new()
        .set_title(tr("选择要运行的 SQL 文件", "Select SQL File to Run"))
        .add_filter(tr("SQL 文件", "SQL Files"), &["sql", "txt"])
        .pick_file();
    Ok(match picked {
        Some(path) => {
            let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            Some(PickedFile {
                path: path.to_string_lossy().into_owned(),
                size,
            })
        }
        None => None,
    })
}

fn ensure_sql_extension(mut path: PathBuf) -> PathBuf {
    if path.extension().map(|ext| ext.is_empty()).unwrap_or(true) {
        path.set_extension("sql");
    }
    path
}

fn sql_string_literal(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('\'');
    for ch in text.chars() {
        match ch {
            '\0' => out.push_str("\\0"),
            '\'' => out.push_str("\\'"),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\u{1A}' => out.push_str("\\Z"),
            other => out.push(other),
        }
    }
    out.push('\'');
    out
}

fn hex_literal(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(bytes.len() * 2 + 3);
    out.push_str("X'");
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0F) as usize] as char);
    }
    out.push('\'');
    out
}

fn decode_or<T: for<'r> Decode<'r, MySql> + ToString>(
    value: &MySqlValueRef<'_>,
    fallback: &str,
) -> String {
    match T::decode(value.clone()) {
        Ok(decoded) => decoded.to_string(),
        Err(_) => fallback.to_string(),
    }
}

fn sql_value_literal(value: &MySqlValueRef<'_>, data_type: &str) -> String {
    if value.is_null() {
        return "NULL".to_string();
    }
    match data_type {
        "BINARY" | "VARBINARY" | "TINYBLOB" | "BLOB" | "MEDIUMBLOB" | "LONGBLOB" | "GEOMETRY"
        | "VECTOR" => match <Vec<u8> as Decode<MySql>>::decode(value.clone()) {
            Ok(bytes) => hex_literal(&bytes),
            Err(_) => sql_string_literal("<unreadable binary>"),
        },
        "BIT" => {
            if let Ok(bytes) = <Vec<u8> as Decode<MySql>>::decode(value.clone()) {
                let mut num: u64 = 0;
                for b in bytes.iter().take(8) {
                    num = (num << 8) | u64::from(*b);
                }
                num.to_string()
            } else if let Ok(num) = <u64 as Decode<MySql>>::decode(value.clone()) {
                num.to_string()
            } else {
                sql_string_literal("0")
            }
        }
        "TINYINT" | "SMALLINT" | "MEDIUMINT" | "INT" | "BIGINT" | "YEAR" => {
            if let Ok(n) = <i64 as Decode<MySql>>::decode(value.clone()) {
                n.to_string()
            } else if let Ok(n) = <u64 as Decode<MySql>>::decode(value.clone()) {
                n.to_string()
            } else {
                sql_string_literal(&decode_or::<String>(value, "0"))
            }
        }
        "DECIMAL" => decode_or::<BigDecimal>(value, "0"),
        "FLOAT" => match <f32 as Decode<MySql>>::decode(value.clone()) {
            Ok(v) if v.is_finite() => v.to_string(),
            _ => sql_string_literal("0"),
        },
        "DOUBLE" => match <f64 as Decode<MySql>>::decode(value.clone()) {
            Ok(v) if v.is_finite() => v.to_string(),
            _ => sql_string_literal("0"),
        },
        "DATE" => match <NaiveDate as Decode<MySql>>::decode(value.clone()) {
            Ok(d) => sql_string_literal(&d.to_string()),
            Err(_) => sql_string_literal(&decode_or::<String>(value, "1970-01-01")),
        },
        "DATETIME" | "TIMESTAMP" => match <NaiveDateTime as Decode<MySql>>::decode(value.clone()) {
            Ok(dt) => sql_string_literal(&format_datetime(dt)),
            Err(_) => sql_string_literal(&decode_or::<String>(value, "1970-01-01 00:00:00")),
        },
        "TIME" => match <MySqlTime as Decode<MySql>>::decode(value.clone()) {
            Ok(t) => sql_string_literal(&t.to_string()),
            Err(_) => sql_string_literal("00:00:00"),
        },
        _ => match <String as Decode<MySql>>::decode(value.clone()) {
            Ok(text) => sql_string_literal(&text),
            Err(_) => match <Vec<u8> as Decode<MySql>>::decode(value.clone()) {
                Ok(bytes) => hex_literal(&bytes),
                Err(_) => sql_string_literal("<unreadable>"),
            },
        },
    }
}

async fn load_column_data_types(
    pool: &MySqlPool,
    database: &str,
) -> Result<HashMap<String, HashMap<String, String>>, DbError> {
    let rows = sqlx::query(
        "SELECT CONVERT(table_name USING utf8mb4), CONVERT(column_name USING utf8mb4), \
         CONVERT(data_type USING utf8mb4) FROM information_schema.columns \
         WHERE table_schema = ? ORDER BY table_name, ordinal_position",
    )
    .bind(database)
    .fetch_all(pool)
    .await?;
    let mut out: HashMap<String, HashMap<String, String>> = HashMap::new();
    for row in &rows {
        let table = text_cell(row, 0)?;
        let col = text_cell(row, 1)?;
        let dtype = opt_text_cell(row, 2)?.unwrap_or_default().to_ascii_uppercase();
        out.entry(table).or_default().insert(col, dtype);
    }
    Ok(out)
}

async fn show_create_sql(
    pool: &MySqlPool,
    database: &str,
    table: &str,
) -> Result<String, DbError> {
    let sql = format!(
        "SHOW CREATE TABLE {}.{}",
        quote_ident(database),
        quote_ident(table)
    );
    let row = sqlx::query(AssertSqlSafe(sql.as_str()))
        .fetch_one(pool)
        .await?;
    raw_text_cell(&row, 1)?.ok_or_else(|| {
        DbError::new(tr("未获取到建表语句", "Failed to retrieve CREATE TABLE statement"))
    })
}

pub async fn export_sql_file(
    pool: &MySqlPool,
    database: &str,
    table: Option<&str>,
    content: &str, // "structure" | "data" | "both"
    drop_if_exists: bool,
    path: &str,
    progress: Channel<ExportProgress>,
    cancel: Arc<AtomicBool>,
) -> Result<ExportSummary, DbError> {
    let start = Instant::now();
    let include_structure = content != "data";
    let include_data = content != "structure";

    let names: Vec<String> = match table {
        Some(t) => vec![t.to_string()],
        None => list_tables(pool, database)
            .await?
            .into_iter()
            .filter(|t: &TableInfo| t.kind == "BASE TABLE")
            .map(|t| t.name)
            .collect(),
    };

    let col_types = load_column_data_types(pool, database).await?;
    let final_path = ensure_sql_extension(PathBuf::from(path));
    let file = File::create(&final_path).map_err(|e| {
        DbError::new(if is_en() {
            format!("Failed to create export file: {e}")
        } else {
            format!("无法创建导出文件：{e}")
        })
    })?;
    let mut writer = BufWriter::with_capacity(256 * 1024, file);

    let mut write_str = |text: &str| -> Result<(), DbError> {
        writer.write_all(text.as_bytes()).map_err(|e| {
            DbError::new(if is_en() {
                format!("Failed to write export file: {e}")
            } else {
                format!("写入导出文件失败：{e}")
            })
        })
    };

    write_str("-- openNavicat SQL Dump\nSET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS = 0;\n\n")?;

    let mut exported_rows: u64 = 0;
    let mut exported_tables: usize = 0;
    let mut cancelled = false;
    let mut conn = pool.acquire().await?;

    for (index, table_name) in names.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            cancelled = true;
            break;
        }
        let qualified = format!("{}.{}", quote_ident(database), quote_ident(table_name));
        let progress_msg = |current_table: &str| ExportProgress {
            tables_done: index,
            tables_total: names.len(),
            current_table: current_table.to_string(),
            rows: exported_rows,
        };
        let _ = progress.send(progress_msg(table_name));

        if include_structure {
            let create_sql = show_create_sql(pool, database, table_name).await?;
            if drop_if_exists {
                write_str(&format!("DROP TABLE IF EXISTS {};\n", quote_ident(table_name)))?;
            }
            write_str(&strip_auto_increment(&create_sql))?;
            write_str(";\n\n")?;
        }

        if include_data {
            let empty_types = HashMap::new();
            let types = col_types.get(table_name).unwrap_or(&empty_types);
            let select_sql = format!("SELECT * FROM {qualified}");
            let mut stream = sqlx::query(AssertSqlSafe(select_sql.as_str())).fetch(&mut *conn);

            let mut batch = String::new();
            let mut batch_rows: usize = 0;
            let mut header: Option<String> = None;

            use futures::StreamExt;
            while let Some(row) = stream.next().await {
                let row = row?;
                let col_names: Vec<String> = row.columns().iter().map(|c| c.name().to_string()).collect();
                if header.is_none() {
                    let quoted_cols: Vec<String> =
                        col_names.iter().map(|c| quote_ident(c)).collect();
                    header = Some(format!(
                        "INSERT INTO {} ({}) VALUES\n",
                        quote_ident(table_name),
                        quoted_cols.join(", ")
                    ));
                }

                if batch_rows == 0 {
                    if let Some(h) = &header {
                        batch.push_str(h);
                    }
                } else {
                    batch.push_str(",\n");
                }

                batch.push('(');
                let cols_meta = row.columns();
                for (i, col_name) in col_names.iter().enumerate() {
                    if i > 0 {
                        batch.push_str(", ");
                    }
                    let raw = row.try_get_raw(i)?;
                    let dtype = types
                        .get(col_name)
                        .map(|s| s.as_str())
                        .unwrap_or_else(|| cols_meta[i].type_info().name());
                    batch.push_str(&sql_value_literal(&raw, dtype));
                }
                batch.push(')');
                batch_rows += 1;
                exported_rows += 1;

                if batch_rows >= INSERT_BATCH_ROWS || batch.len() >= INSERT_BATCH_BYTES {
                    write_str(&batch)?;
                    write_str(";\n")?;
                    batch.clear();
                    batch_rows = 0;
                    if exported_rows % (INSERT_BATCH_ROWS as u64 * 10) == 0 {
                        let _ = progress.send(ExportProgress {
                            tables_done: index,
                            tables_total: names.len(),
                            current_table: table_name.clone(),
                            rows: exported_rows,
                        });
                    }
                    if cancel.load(Ordering::Relaxed) {
                        break;
                    }
                }
            }
            drop(stream);
            if batch_rows > 0 {
                write_str(&batch)?;
                write_str(";\n")?;
            }
            write_str("\n")?;
        }

        exported_tables += 1;
        let _ = progress.send(ExportProgress {
            tables_done: exported_tables,
            tables_total: names.len(),
            current_table: table_name.clone(),
            rows: exported_rows,
        });
    }

    write_str("SET FOREIGN_KEY_CHECKS = 1;\n")?;
    writer.flush().map_err(|e| {
        DbError::new(if is_en() {
            format!("Failed to write export file: {e}")
        } else {
            format!("写入导出文件失败：{e}")
        })
    })?;
    drop(writer);

    let bytes = std::fs::metadata(&final_path).map(|m| m.len()).unwrap_or(0);
    Ok(ExportSummary {
        path: final_path.to_string_lossy().into_owned(),
        tables: exported_tables,
        rows: exported_rows,
        bytes,
        elapsed_ms: start.elapsed().as_millis() as u64,
        cancelled,
    })
}

pub async fn run_sql_file(
    pool: &MySqlPool,
    database: &str,
    path: &str,
    continue_on_error: bool,
    ignore_foreign_keys: bool,
    progress: Channel<ImportProgress>,
    cancel: Arc<AtomicBool>,
) -> Result<ImportSummary, DbError> {
    let start = Instant::now();
    let file = File::open(Path::new(path)).map_err(|e| {
        DbError::new(if is_en() {
            format!("Failed to open SQL file: {e}")
        } else {
            format!("无法打开 SQL 文件：{e}")
        })
    })?;
    let mut script = SqlScriptReader::new(BufReader::with_capacity(256 * 1024, file));

    let mut conn = pool.acquire().await?;
    sqlx::raw_sql(AssertSqlSafe("SET NAMES utf8mb4".to_string()))
        .execute(&mut *conn)
        .await?;
    sqlx::raw_sql(AssertSqlSafe(format!("USE {}", quote_ident(database))))
        .execute(&mut *conn)
        .await?;
    if ignore_foreign_keys {
        sqlx::raw_sql(AssertSqlSafe("SET FOREIGN_KEY_CHECKS = 0".to_string()))
            .execute(&mut *conn)
            .await?;
    }

    let mut executed: u64 = 0;
    let mut succeeded: u64 = 0;
    let mut failed: u64 = 0;
    let mut errors: Vec<String> = Vec::new();
    let mut cancelled = false;
    let mut last_progress = Instant::now();

    loop {
        if cancel.load(Ordering::Relaxed) {
            cancelled = true;
            break;
        }
        let stmt = script.next_statement().map_err(|e| {
            DbError::new(if is_en() {
                format!("Failed to read SQL file: {e}")
            } else {
                format!("读取 SQL 文件失败：{e}")
            })
        })?;
        let Some(stmt) = stmt else { break };
        executed += 1;

        let result = sqlx::raw_sql(AssertSqlSafe(stmt.clone())).execute(&mut *conn).await;
        match result {
            Ok(_) => succeeded += 1,
            Err(error) => {
                failed += 1;
                if errors.len() < MAX_REPORTED_ERRORS {
                    let db_error = DbError::from(error);
                    let preview: String = stmt.chars().take(80).collect();
                    errors.push(format!("#{executed} {db_error} | {preview}"));
                }
                if !continue_on_error {
                    break;
                }
            }
        }

        if last_progress.elapsed().as_millis() >= 80 {
            last_progress = Instant::now();
            let preview: String = stmt.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(80).collect();
            let _ = progress.send(ImportProgress {
                executed,
                failed,
                preview,
            });
        }
    }

    let _ = sqlx::raw_sql(AssertSqlSafe("SET FOREIGN_KEY_CHECKS = 1".to_string()))
        .execute(&mut *conn)
        .await;
    // Close the physical connection so session flags (like FOREIGN_KEY_CHECKS) never leak back into the pool.
    let _ = conn.close().await;

    Ok(ImportSummary {
        executed,
        succeeded,
        failed,
        cancelled,
        elapsed_ms: start.elapsed().as_millis() as u64,
        errors,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ScriptState {
    Normal,
    Quote(u8),
    LineComment,
    BlockComment,
}

struct SqlScriptReader<R: BufRead> {
    reader: R,
    delimiter: Vec<u8>,
    state: ScriptState,
    escaped: bool,
    current: Vec<u8>,
    has_exec: bool,
    ready: VecDeque<String>,
    first_line: bool,
    eof: bool,
    line_buf: Vec<u8>,
}

impl<R: BufRead> SqlScriptReader<R> {
    fn new(reader: R) -> Self {
        Self {
            reader,
            delimiter: b";".to_vec(),
            state: ScriptState::Normal,
            escaped: false,
            current: Vec::new(),
            has_exec: false,
            ready: VecDeque::new(),
            first_line: true,
            eof: false,
            line_buf: Vec::new(),
        }
    }

    fn emit_current(&mut self) {
        if self.has_exec {
            let text = String::from_utf8_lossy(&self.current).trim().to_string();
            if !text.is_empty() {
                self.ready.push_back(text);
            }
        }
        self.current.clear();
        self.has_exec = false;
    }

    fn ends_with_delimiter(&self) -> bool {
        !self.delimiter.is_empty() && self.current.ends_with(&self.delimiter)
    }

    fn feed_line(&mut self) {
        if self.state == ScriptState::Normal && !self.has_exec {
            let trimmed: &[u8] = trim_ascii(&self.line_buf);
            if trimmed.len() > 9 && trimmed[..9].eq_ignore_ascii_case(b"DELIMITER") {
                let after = &trimmed[9..];
                if after[0].is_ascii_whitespace() {
                    let delim = trim_ascii(after);
                    if !delim.is_empty() {
                        self.delimiter = delim.to_vec();
                        self.current.clear();
                        return;
                    }
                }
            }
        }

        let len = self.line_buf.len();
        let mut i = 0;
        while i < len {
            let b = self.line_buf[i];
            match self.state {
                ScriptState::Normal => {
                    if b == b'-'
                        && i + 1 < len
                        && self.line_buf[i + 1] == b'-'
                        && (i + 2 >= len || self.line_buf[i + 2].is_ascii_whitespace())
                    {
                        self.state = ScriptState::LineComment;
                        self.current.push(b);
                        i += 1;
                        continue;
                    }
                    if b == b'#' {
                        self.state = ScriptState::LineComment;
                        self.current.push(b);
                        i += 1;
                        continue;
                    }
                    if b == b'/' && i + 1 < len && self.line_buf[i + 1] == b'*' {
                        self.state = ScriptState::BlockComment;
                        self.current.push(b);
                        self.current.push(b'*');
                        i += 2;
                        continue;
                    }
                    if matches!(b, b'\'' | b'"' | b'`') {
                        self.state = ScriptState::Quote(b);
                        self.escaped = false;
                        self.current.push(b);
                        self.has_exec = true;
                        i += 1;
                        continue;
                    }
                    self.current.push(b);
                    if !b.is_ascii_whitespace() {
                        self.has_exec = true;
                    }
                    if self.ends_with_delimiter() {
                        let keep = self.current.len() - self.delimiter.len();
                        self.current.truncate(keep);
                        self.emit_current();
                    }
                    i += 1;
                }
                ScriptState::Quote(q) => {
                    self.current.push(b);
                    if self.escaped {
                        self.escaped = false;
                    } else if b == b'\\' && q != b'`' {
                        self.escaped = true;
                    } else if b == q {
                        self.state = ScriptState::Normal;
                    }
                    i += 1;
                }
                ScriptState::LineComment => {
                    self.current.push(b);
                    if b == b'\n' {
                        self.state = ScriptState::Normal;
                    }
                    i += 1;
                }
                ScriptState::BlockComment => {
                    self.current.push(b);
                    if b == b'*' && i + 1 < len && self.line_buf[i + 1] == b'/' {
                        self.current.push(b'/');
                        i += 2;
                        self.state = ScriptState::Normal;
                    } else {
                        i += 1;
                    }
                }
            }
        }
    }

    fn next_statement(&mut self) -> std::io::Result<Option<String>> {
        while self.ready.is_empty() && !self.eof {
            self.line_buf.clear();
            let n = self.reader.read_until(b'\n', &mut self.line_buf)?;
            if n == 0 {
                self.eof = true;
                self.emit_current();
                break;
            }
            if self.first_line {
                self.first_line = false;
                if self.line_buf.starts_with(&[0xEF, 0xBB, 0xBF]) {
                    self.line_buf.drain(..3);
                }
            }
            self.feed_line();
        }
        Ok(self.ready.pop_front())
    }
}

fn trim_ascii(mut bytes: &[u8]) -> &[u8] {
    while let Some((first, rest)) = bytes.split_first() {
        if first.is_ascii_whitespace() {
            bytes = rest;
        } else {
            break;
        }
    }
    while let Some((last, rest)) = bytes.split_last() {
        if last.is_ascii_whitespace() {
            bytes = rest;
        } else {
            break;
        }
    }
    bytes
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn collect_script(text: &[u8]) -> Vec<String> {
        let mut reader = SqlScriptReader::new(Cursor::new(text.to_vec()));
        let mut out = Vec::new();
        while let Some(stmt) = reader.next_statement().unwrap() {
            out.push(stmt);
        }
        out
    }

    #[test]
    fn escapes_special_characters() {
        let lit = sql_string_literal("a'b\\c\n\0\u{1A}好");
        assert_eq!(lit, "'a\\'b\\\\c\\n\\0\\Z好'");
    }

    #[test]
    fn splits_quotes_comments_and_semicolons() {
        let script = b"-- header ; comment\nSELECT 'a;b\\\'c', \"x;y\", `we;ird` FROM t; # tail ;\n/* block ; comment */ INSERT INTO t VALUES (1);";
        let stmts = collect_script(script);
        assert_eq!(stmts.len(), 2);
        assert!(stmts[0].contains("'a;b\\\'c'"));
        assert!(stmts[1].ends_with("INSERT INTO t VALUES (1)"));
    }

    #[test]
    fn handles_delimiter_directive_for_procedures() {
        let script = b"SET NAMES utf8mb4;\nDELIMITER $$\nCREATE PROCEDURE p()\nBEGIN\n  SELECT 1; -- inner ;\n  SELECT '$$;'; \nEND$$\nDELIMITER ;\nCALL p();\n";
        let stmts = collect_script(script);
        assert_eq!(stmts.len(), 3);
        assert_eq!(stmts[0], "SET NAMES utf8mb4");
        assert!(stmts[1].starts_with("CREATE PROCEDURE p()"));
        assert!(stmts[1].ends_with("END"));
        assert_eq!(stmts[2], "CALL p()");
    }

    #[test]
    fn handles_bom_and_empty_fragments() {
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend_from_slice(b"; ; SELECT 1; -- only comment\n");
        let stmts = collect_script(&bytes);
        assert_eq!(stmts, vec!["SELECT 1"]);
    }

    #[test]
    fn strips_extension_only_when_missing() {
        assert_eq!(ensure_sql_extension(PathBuf::from("a")), PathBuf::from("a.sql"));
        assert_eq!(
            ensure_sql_extension(PathBuf::from("a.SQL")),
            PathBuf::from("a.SQL")
        );
    }
}
