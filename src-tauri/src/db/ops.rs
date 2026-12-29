//! Database and table management DDL/DML operations (create/alter/drop database,
//! rename/empty/truncate/duplicate/drop table) and the row edits made from the data grid.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use sqlx::{AssertSqlSafe, MySqlPool};

use super::{opt_text_cell, quote_ident, text_cell};
use crate::error::DbError;
use crate::i18n::{is_en, tr};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CharsetInfo {
    pub name: String,
    pub default_collation: String,
    pub collations: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseMeta {
    pub name: String,
    pub charset: Option<String>,
    pub collation: Option<String>,
}

fn validate_ident_name(name: &str, label: &str) -> Result<String, DbError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(DbError::new(if is_en() {
            format!("{label} cannot be empty")
        } else {
            format!("{label}不能为空")
        }));
    }
    if trimmed.contains('\0') {
        return Err(DbError::new(if is_en() {
            format!("{label} cannot contain null characters")
        } else {
            format!("{label}不能包含空字符")
        }));
    }
    Ok(trimmed.to_string())
}

fn validate_mysql_token(value: &str, label: &str) -> Result<String, DbError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(DbError::new(if is_en() {
            format!("{label} cannot be empty")
        } else {
            format!("{label}不能为空")
        }));
    }
    if !trimmed
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
    {
        return Err(DbError::new(if is_en() {
            format!("Invalid {label}: {trimmed}")
        } else {
            format!("非法的{label}：{trimmed}")
        }));
    }
    Ok(trimmed.to_string())
}

fn opt_token(value: Option<&str>, label: &str) -> Result<Option<String>, DbError> {
    match value.map(str::trim).filter(|v| !v.is_empty()) {
        Some(v) => Ok(Some(validate_mysql_token(v, label)?)),
        None => Ok(None),
    }
}

pub fn build_create_database_sql(
    name: &str,
    charset: Option<&str>,
    collation: Option<&str>,
) -> Result<String, DbError> {
    let name = validate_ident_name(name, tr("数据库名", "Database name"))?;
    let mut sql = format!("CREATE DATABASE {}", quote_ident(&name));
    if let Some(cs) = opt_token(charset, tr("字符集", "charset"))? {
        sql.push_str(&format!(" CHARACTER SET {cs}"));
    }
    if let Some(co) = opt_token(collation, tr("排序规则", "collation"))? {
        sql.push_str(&format!(" COLLATE {co}"));
    }
    Ok(sql)
}

pub fn build_alter_database_sql(
    name: &str,
    charset: Option<&str>,
    collation: Option<&str>,
) -> Result<String, DbError> {
    let name = validate_ident_name(name, tr("数据库名", "Database name"))?;
    let cs = opt_token(charset, tr("字符集", "charset"))?;
    let co = opt_token(collation, tr("排序规则", "collation"))?;
    if cs.is_none() && co.is_none() {
        return Err(DbError::new(tr(
            "请至少选择字符集或排序规则",
            "Select at least a charset or collation",
        )));
    }
    let mut sql = format!("ALTER DATABASE {}", quote_ident(&name));
    if let Some(cs) = cs {
        sql.push_str(&format!(" CHARACTER SET {cs}"));
    }
    if let Some(co) = co {
        sql.push_str(&format!(" COLLATE {co}"));
    }
    Ok(sql)
}

pub fn build_drop_database_sql(name: &str) -> Result<String, DbError> {
    let name = validate_ident_name(name, tr("数据库名", "Database name"))?;
    Ok(format!("DROP DATABASE {}", quote_ident(&name)))
}

pub fn build_rename_table_sql(
    database: &str,
    table: &str,
    new_name: &str,
) -> Result<String, DbError> {
    let database = validate_ident_name(database, tr("数据库名", "Database name"))?;
    let table = validate_ident_name(table, tr("原表名", "Original table name"))?;
    let new_name = validate_ident_name(new_name, tr("新表名", "New table name"))?;
    if table == new_name {
        return Err(DbError::new(tr(
            "新表名与原表名相同",
            "New table name matches the original name",
        )));
    }
    Ok(format!(
        "RENAME TABLE {}.{} TO {}.{}",
        quote_ident(&database),
        quote_ident(&table),
        quote_ident(&database),
        quote_ident(&new_name)
    ))
}

pub fn build_empty_table_sql(database: &str, table: &str) -> Result<String, DbError> {
    let database = validate_ident_name(database, tr("数据库名", "Database name"))?;
    let table = validate_ident_name(table, tr("表名", "Table name"))?;
    Ok(format!(
        "DELETE FROM {}.{}",
        quote_ident(&database),
        quote_ident(&table)
    ))
}

pub fn build_truncate_table_sql(database: &str, table: &str) -> Result<String, DbError> {
    let database = validate_ident_name(database, tr("数据库名", "Database name"))?;
    let table = validate_ident_name(table, tr("表名", "Table name"))?;
    Ok(format!(
        "TRUNCATE TABLE {}.{}",
        quote_ident(&database),
        quote_ident(&table)
    ))
}

pub fn build_drop_table_sql(database: &str, table: &str, is_view: bool) -> Result<String, DbError> {
    let database = validate_ident_name(database, tr("数据库名", "Database name"))?;
    let table = validate_ident_name(table, tr("表名", "Table name"))?;
    let keyword = if is_view { "VIEW" } else { "TABLE" };
    Ok(format!(
        "DROP {keyword} {}.{}",
        quote_ident(&database),
        quote_ident(&table)
    ))
}

pub fn build_duplicate_table_sql(
    database: &str,
    source_table: &str,
    new_table: &str,
    include_data: bool,
) -> Result<(String, Option<String>), DbError> {
    let database = validate_ident_name(database, tr("数据库名", "Database name"))?;
    let source_table = validate_ident_name(source_table, tr("源表名", "Source table name"))?;
    let new_table = validate_ident_name(new_table, tr("新表名", "New table name"))?;
    if source_table == new_table {
        return Err(DbError::new(tr(
            "新表名不能与源表名相同",
            "New table name cannot match the source table name",
        )));
    }
    let db = quote_ident(&database);
    let src = quote_ident(&source_table);
    let dst = quote_ident(&new_table);
    let create_sql = format!("CREATE TABLE {db}.{dst} LIKE {db}.{src}");
    let copy_sql = include_data.then(|| format!("INSERT INTO {db}.{dst} SELECT * FROM {db}.{src}"));
    Ok((create_sql, copy_sql))
}

pub async fn list_charsets(pool: &MySqlPool) -> Result<Vec<CharsetInfo>, DbError> {
    let cs_rows = sqlx::query(
        "SELECT CONVERT(character_set_name USING utf8mb4), \
         CONVERT(default_collate_name USING utf8mb4) \
         FROM information_schema.CHARACTER_SETS \
         ORDER BY character_set_name",
    )
    .fetch_all(pool)
    .await?;

    let col_rows = sqlx::query(
        "SELECT CONVERT(character_set_name USING utf8mb4), \
         CONVERT(collation_name USING utf8mb4) \
         FROM information_schema.COLLATIONS \
         ORDER BY character_set_name, collation_name",
    )
    .fetch_all(pool)
    .await?;

    let mut collations_map: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for row in &col_rows {
        let cs = text_cell(row, 0)?;
        let co = text_cell(row, 1)?;
        collations_map.entry(cs).or_default().push(co);
    }

    let mut result = Vec::with_capacity(cs_rows.len());
    for row in &cs_rows {
        let name = text_cell(row, 0)?;
        let default_collation = text_cell(row, 1)?;
        let collations = collations_map.remove(&name).unwrap_or_default();
        result.push(CharsetInfo {
            name,
            default_collation,
            collations,
        });
    }
    Ok(result)
}

pub async fn get_database_info(pool: &MySqlPool, database: &str) -> Result<DatabaseMeta, DbError> {
    let row = sqlx::query(
        "SELECT CONVERT(schema_name USING utf8mb4), \
         CONVERT(default_character_set_name USING utf8mb4), \
         CONVERT(default_collation_name USING utf8mb4) \
         FROM information_schema.SCHEMATA \
         WHERE schema_name = ?",
    )
    .bind(database)
    .fetch_optional(pool)
    .await?;

    match row {
        Some(row) => Ok(DatabaseMeta {
            name: text_cell(&row, 0)?,
            charset: opt_text_cell(&row, 1)?,
            collation: opt_text_cell(&row, 2)?,
        }),
        None => Err(DbError::new(if is_en() {
            format!("Database not found: {database}")
        } else {
            format!("数据库不存在：{database}")
        })),
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableMeta {
    /// `BASE TABLE` or `VIEW`.
    pub kind: String,
    pub comment: Option<String>,
}

/// Type and comment of a single table, without listing the whole schema. The data grid
/// uses the kind to decide whether rows may be edited.
pub async fn get_table_meta(
    pool: &MySqlPool,
    database: &str,
    table: &str,
) -> Result<TableMeta, DbError> {
    let database = validate_ident_name(database, tr("数据库名", "Database name"))?;
    let table = validate_ident_name(table, tr("表名", "Table name"))?;
    let row = sqlx::query(
        "SELECT CONVERT(table_type USING utf8mb4), CONVERT(table_comment USING utf8mb4) \
         FROM information_schema.tables \
         WHERE table_schema = ? AND table_name = ? AND table_type IN ('BASE TABLE', 'VIEW')",
    )
    .bind(&database)
    .bind(&table)
    .fetch_optional(pool)
    .await?;

    match row {
        Some(row) => Ok(TableMeta {
            kind: text_cell(&row, 0)?,
            comment: opt_text_cell(&row, 1)?,
        }),
        None => Err(DbError::new(if is_en() {
            format!("Table not found: {database}.{table}")
        } else {
            format!("表不存在：{database}.{table}")
        })),
    }
}

pub async fn create_database(
    pool: &MySqlPool,
    name: &str,
    charset: Option<&str>,
    collation: Option<&str>,
) -> Result<(), DbError> {
    let sql = build_create_database_sql(name, charset, collation)?;
    sqlx::query(AssertSqlSafe(sql)).execute(pool).await?;
    Ok(())
}

pub async fn alter_database(
    pool: &MySqlPool,
    name: &str,
    charset: Option<&str>,
    collation: Option<&str>,
) -> Result<(), DbError> {
    let sql = build_alter_database_sql(name, charset, collation)?;
    sqlx::query(AssertSqlSafe(sql)).execute(pool).await?;
    Ok(())
}

pub async fn drop_database(pool: &MySqlPool, name: &str) -> Result<(), DbError> {
    let sql = build_drop_database_sql(name)?;
    sqlx::query(AssertSqlSafe(sql)).execute(pool).await?;
    Ok(())
}

pub async fn rename_table(
    pool: &MySqlPool,
    database: &str,
    table: &str,
    new_name: &str,
) -> Result<(), DbError> {
    let sql = build_rename_table_sql(database, table, new_name)?;
    sqlx::query(AssertSqlSafe(sql)).execute(pool).await?;
    Ok(())
}

pub async fn empty_table(
    pool: &MySqlPool,
    database: &str,
    table: &str,
) -> Result<(), DbError> {
    let sql = build_empty_table_sql(database, table)?;
    sqlx::query(AssertSqlSafe(sql)).execute(pool).await?;
    Ok(())
}

pub async fn truncate_table(
    pool: &MySqlPool,
    database: &str,
    table: &str,
) -> Result<(), DbError> {
    let sql = build_truncate_table_sql(database, table)?;
    sqlx::query(AssertSqlSafe(sql)).execute(pool).await?;
    Ok(())
}

pub async fn drop_table(
    pool: &MySqlPool,
    database: &str,
    table: &str,
    is_view: bool,
) -> Result<(), DbError> {
    let sql = build_drop_table_sql(database, table, is_view)?;
    sqlx::query(AssertSqlSafe(sql)).execute(pool).await?;
    Ok(())
}

pub async fn duplicate_table(
    pool: &MySqlPool,
    database: &str,
    source_table: &str,
    new_table: &str,
    include_data: bool,
) -> Result<(), DbError> {
    let (create_sql, copy_sql) =
        build_duplicate_table_sql(database, source_table, new_table, include_data)?;
    let mut conn = pool.acquire().await?;
    sqlx::query(AssertSqlSafe(create_sql))
        .execute(&mut *conn)
        .await?;
    if let Some(copy_sql) = copy_sql {
        if let Err(err) = sqlx::query(AssertSqlSafe(copy_sql)).execute(&mut *conn).await {
            // Best-effort cleanup so a failed data copy doesn't leave an empty duplicate table behind.
            let cleanup = format!(
                "DROP TABLE IF EXISTS {}.{}",
                quote_ident(database.trim()),
                quote_ident(new_table.trim())
            );
            let _ = sqlx::query(AssertSqlSafe(cleanup)).execute(&mut *conn).await;
            return Err(err.into());
        }
    }
    Ok(())
}

/// One column written by a data grid edit. `None` stores SQL `NULL`.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CellChange {
    pub column: String,
    pub value: Option<String>,
}

/// A primary key column and the value identifying one row in the data grid.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RowKey {
    pub column: String,
    pub value: String,
}

/// Result of a grid edit. The connections enable `CLIENT_FOUND_ROWS`, so `rows_affected`
/// counts the rows an `UPDATE` matched, not only those whose values changed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RowEditOutcome {
    pub rows_affected: u64,
    pub last_insert_id: Option<String>,
}

fn qualified_table(database: &str, table: &str) -> Result<(String, String, String), DbError> {
    let database = validate_ident_name(database, tr("数据库名", "Database name"))?;
    let table = validate_ident_name(table, tr("表名", "Table name"))?;
    let qualified = format!("{}.{}", quote_ident(&database), quote_ident(&table));
    Ok((database, table, qualified))
}

fn validate_column_name(name: &str) -> Result<(), DbError> {
    if name.trim().is_empty() {
        return Err(DbError::new(tr("列名不能为空", "Column name cannot be empty")));
    }
    if name.contains('\0') {
        return Err(DbError::new(tr(
            "列名不能包含空字符",
            "Column name cannot contain null characters",
        )));
    }
    Ok(())
}

/// How a primary key value should be bound in `WHERE` comparisons. Binding numeric keys as
/// strings makes MySQL compare them as `DOUBLE`, which loses precision past 2^53 and can
/// bypass the primary key index.
#[derive(Debug, Clone, PartialEq, Eq)]
enum KeyBindKind {
    SignedInt,
    UnsignedInt,
    Decimal { cast_type: String },
    Text,
    Unsupported,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PrimaryKeyColumn {
    name: String,
    kind: KeyBindKind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum BindValue {
    Text(Option<String>),
    Signed(i64),
    Unsigned(u64),
}

fn classify_key_type(column_type: &str) -> KeyBindKind {
    let lower = column_type.trim().to_ascii_lowercase();
    let is_unsigned = lower.split_whitespace().any(|tok| tok == "unsigned");
    let base = lower
        .split(['(', ' ', '\t'])
        .next()
        .unwrap_or_default();
    match base {
        "tinyint" | "smallint" | "mediumint" | "int" | "integer" | "bigint" | "year" => {
            if is_unsigned {
                KeyBindKind::UnsignedInt
            } else {
                KeyBindKind::SignedInt
            }
        }
        "decimal" | "numeric" => {
            let cast_type = parse_decimal_cast(&lower).unwrap_or_else(|| "DECIMAL(65, 30)".into());
            KeyBindKind::Decimal { cast_type }
        }
        "bit" | "binary" | "varbinary" | "tinyblob" | "blob" | "mediumblob" | "longblob"
        | "geometry" | "point" | "linestring" | "polygon" | "multipoint" | "multilinestring"
        | "multipolygon" | "geometrycollection" | "vector" => KeyBindKind::Unsupported,
        _ => KeyBindKind::Text,
    }
}

fn parse_decimal_cast(lower_type: &str) -> Option<String> {
    let start = lower_type.find('(')?;
    let end = lower_type[start + 1..].find(')')? + start + 1;
    let mut parts = lower_type[start + 1..end].split(',').map(str::trim);
    let precision = parts.next()?.parse::<u8>().ok()?;
    let scale = match parts.next() {
        Some(s) => s.parse::<u8>().ok()?,
        None => 0,
    };
    if parts.next().is_some() || precision == 0 {
        return None;
    }
    Some(format!("DECIMAL({precision}, {scale})"))
}

fn bind_key_value(column: &PrimaryKeyColumn, raw: &str) -> Result<(String, BindValue), DbError> {
    let col_sql = quote_ident(&column.name);
    let trimmed = raw.trim();
    match &column.kind {
        KeyBindKind::SignedInt => {
            let value = trimmed.parse::<i64>().map_err(|_| {
                DbError::new(if is_en() {
                    format!("Invalid integer primary key value for {}: {raw}", column.name)
                } else {
                    format!("主键列 {} 的整数值无效：{raw}", column.name)
                })
            })?;
            Ok((format!("{col_sql} = ?"), BindValue::Signed(value)))
        }
        KeyBindKind::UnsignedInt => {
            let value = trimmed.parse::<u64>().map_err(|_| {
                DbError::new(if is_en() {
                    format!(
                        "Invalid unsigned integer primary key value for {}: {raw}",
                        column.name
                    )
                } else {
                    format!("主键列 {} 的无符号整数值无效：{raw}", column.name)
                })
            })?;
            Ok((format!("{col_sql} = ?"), BindValue::Unsigned(value)))
        }
        KeyBindKind::Decimal { cast_type } => Ok((
            format!("{col_sql} = CAST(? AS {cast_type})"),
            BindValue::Text(Some(trimmed.to_string())),
        )),
        KeyBindKind::Text => Ok((format!("{col_sql} = ?"), BindValue::Text(Some(raw.to_string())))),
        KeyBindKind::Unsupported => Err(DbError::new(if is_en() {
            format!(
                "Primary key column {} uses a binary/bit type that cannot be edited safely in the grid",
                column.name
            )
        } else {
            format!(
                "主键列 {} 的类型（二进制/BIT）不支持在表格中安全编辑",
                column.name
            )
        })),
    }
}

/// Columns of the table's primary key, in index order. It is empty for tables without one and
/// for views, which is what keeps both out of the grid's edit mode.
async fn primary_key_columns(
    pool: &MySqlPool,
    database: &str,
    table: &str,
) -> Result<Vec<PrimaryKeyColumn>, DbError> {
    let rows = sqlx::query(
        "SELECT CONVERT(s.column_name USING utf8mb4), CONVERT(c.column_type USING utf8mb4) \
         FROM information_schema.statistics s \
         LEFT JOIN information_schema.columns c \
           ON c.table_schema = s.table_schema \
          AND c.table_name = s.table_name \
          AND c.column_name = s.column_name \
         WHERE s.table_schema = ? AND s.table_name = ? AND s.index_name = 'PRIMARY' \
         ORDER BY s.seq_in_index",
    )
    .bind(database)
    .bind(table)
    .fetch_all(pool)
    .await?;
    rows.iter()
        .map(|row| {
            let name = text_cell(row, 0)?;
            let column_type = opt_text_cell(row, 1)?.unwrap_or_default();
            Ok(PrimaryKeyColumn {
                name,
                kind: classify_key_type(&column_type),
            })
        })
        .collect()
}

/// The comparisons matching one row by primary key, and the key values in bind order.
fn build_key_where(
    primary_key: &[PrimaryKeyColumn],
    keys: &[RowKey],
) -> Result<(String, Vec<BindValue>), DbError> {
    if primary_key.is_empty() {
        return Err(DbError::new(tr(
            "表没有主键，无法在表格中编辑",
            "The table has no primary key, so it cannot be edited in the grid",
        )));
    }
    let mut comparisons = Vec::with_capacity(primary_key.len());
    let mut values = Vec::with_capacity(primary_key.len());
    for column in primary_key {
        let key = keys
            .iter()
            .find(|key| key.column == column.name)
            .ok_or_else(|| {
                DbError::new(tr(
                    "缺少主键列的值，无法定位要修改的行",
                    "Missing primary key value, cannot locate the row",
                ))
            })?;
        let (comparison, bind) = bind_key_value(column, &key.value)?;
        comparisons.push(comparison);
        values.push(bind);
    }
    Ok((comparisons.join(" AND "), values))
}

/// `UPDATE` of the edited columns of one row, with the binds in order (new values first,
/// then the key values).
fn build_update_sql(
    qualified: &str,
    primary_key: &[PrimaryKeyColumn],
    changes: &[CellChange],
    keys: &[RowKey],
) -> Result<(String, Vec<BindValue>), DbError> {
    if changes.is_empty() {
        return Err(DbError::new(tr("没有要修改的列", "No columns to update")));
    }
    for change in changes {
        validate_column_name(&change.column)?;
    }
    if changes
        .iter()
        .any(|change| primary_key.iter().any(|pk| pk.name == change.column))
    {
        return Err(DbError::new(tr(
            "主键列不能在表格中修改",
            "Primary key columns cannot be edited in the grid",
        )));
    }
    let (where_sql, key_values) = build_key_where(primary_key, keys)?;
    let set_sql = changes
        .iter()
        .map(|change| format!("{} = ?", quote_ident(&change.column)))
        .collect::<Vec<_>>()
        .join(", ");
    let mut binds: Vec<BindValue> = changes
        .iter()
        .map(|change| BindValue::Text(change.value.clone()))
        .collect();
    binds.extend(key_values);
    Ok((
        format!("UPDATE {qualified} SET {set_sql} WHERE {where_sql}"),
        binds,
    ))
}

/// `DELETE` of the selected rows as one statement, so the call is all-or-nothing.
fn build_delete_sql(
    qualified: &str,
    primary_key: &[PrimaryKeyColumn],
    rows: &[Vec<RowKey>],
) -> Result<(String, Vec<BindValue>), DbError> {
    if rows.is_empty() {
        return Err(DbError::new(tr("没有要删除的行", "No rows to delete")));
    }
    let mut conditions = Vec::with_capacity(rows.len());
    let mut binds = Vec::with_capacity(rows.len() * primary_key.len());
    for keys in rows {
        let (where_sql, key_values) = build_key_where(primary_key, keys)?;
        conditions.push(format!("({where_sql})"));
        binds.extend(key_values);
    }
    Ok((
        format!(
            "DELETE FROM {qualified} WHERE {}",
            conditions.join(" OR ")
        ),
        binds,
    ))
}

/// `INSERT` of one row. Columns the user left untouched are omitted, so the server applies
/// their defaults.
fn build_insert_sql(
    qualified: &str,
    values: &[CellChange],
) -> Result<(String, Vec<BindValue>), DbError> {
    for value in values {
        validate_column_name(&value.column)?;
    }
    if values.is_empty() {
        return Ok((format!("INSERT INTO {qualified} () VALUES ()"), Vec::new()));
    }
    let columns = values
        .iter()
        .map(|value| quote_ident(&value.column))
        .collect::<Vec<_>>()
        .join(", ");
    let placeholders = vec!["?"; values.len()].join(", ");
    Ok((
        format!("INSERT INTO {qualified} ({columns}) VALUES ({placeholders})"),
        values
            .iter()
            .map(|value| BindValue::Text(value.value.clone()))
            .collect(),
    ))
}

/// Runs a statement with typed primary key binds and text binds for edited cell values.
async fn run_bound(
    pool: &MySqlPool,
    sql: String,
    binds: Vec<BindValue>,
) -> Result<RowEditOutcome, DbError> {
    let mut query = sqlx::query(AssertSqlSafe(sql));
    for value in binds {
        query = match value {
            BindValue::Text(v) => query.bind(v),
            BindValue::Signed(v) => query.bind(v),
            BindValue::Unsigned(v) => query.bind(v),
        };
    }
    let done = query.execute(pool).await?;
    let insert_id = done.last_insert_id();
    Ok(RowEditOutcome {
        rows_affected: done.rows_affected(),
        last_insert_id: (insert_id != 0).then(|| insert_id.to_string()),
    })
}

/// Applies the edit of one or more cells of a single row, located by primary key.
pub async fn update_table_row(
    pool: &MySqlPool,
    database: &str,
    table: &str,
    changes: &[CellChange],
    keys: &[RowKey],
) -> Result<RowEditOutcome, DbError> {
    let (database, table, qualified) = qualified_table(database, table)?;
    let primary_key = primary_key_columns(pool, &database, &table).await?;
    let (sql, binds) = build_update_sql(&qualified, &primary_key, changes, keys)?;
    run_bound(pool, sql, binds).await
}

/// Deletes the rows identified by their primary key values.
pub async fn delete_table_rows(
    pool: &MySqlPool,
    database: &str,
    table: &str,
    rows: &[Vec<RowKey>],
) -> Result<RowEditOutcome, DbError> {
    let (database, table, qualified) = qualified_table(database, table)?;
    let primary_key = primary_key_columns(pool, &database, &table).await?;
    let (sql, binds) = build_delete_sql(&qualified, &primary_key, rows)?;
    run_bound(pool, sql, binds).await
}

/// Inserts one row typed into the grid. No primary key lookup is needed since there is
/// no row to locate.
pub async fn insert_table_row(
    pool: &MySqlPool,
    database: &str,
    table: &str,
    values: &[CellChange],
) -> Result<RowEditOutcome, DbError> {
    let (_, _, qualified) = qualified_table(database, table)?;
    let (sql, binds) = build_insert_sql(&qualified, values)?;
    run_bound(pool, sql, binds).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn create_and_alter_database_sql() {
        assert_eq!(
            build_create_database_sql("my_db", Some("utf8mb4"), Some("utf8mb4_unicode_ci")).unwrap(),
            "CREATE DATABASE `my_db` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
        );
        assert_eq!(
            build_create_database_sql("a`b", None, None).unwrap(),
            "CREATE DATABASE `a``b`"
        );
        assert_eq!(
            build_alter_database_sql("my_db", Some("utf8mb4"), None).unwrap(),
            "ALTER DATABASE `my_db` CHARACTER SET utf8mb4"
        );
        assert!(build_alter_database_sql("my_db", None, Some("bad; DROP")).is_err());
        assert!(build_alter_database_sql("my_db", None, None).is_err());
        assert!(build_create_database_sql("   ", None, None).is_err());
    }

    #[test]
    fn table_ddl_builders() {
        assert_eq!(
            build_drop_database_sql("test_db").unwrap(),
            "DROP DATABASE `test_db`"
        );
        assert_eq!(
            build_rename_table_sql("db1", "old_t", "new_t").unwrap(),
            "RENAME TABLE `db1`.`old_t` TO `db1`.`new_t`"
        );
        assert!(build_rename_table_sql("db1", "same", "same").is_err());
        assert_eq!(
            build_empty_table_sql("db1", "logs").unwrap(),
            "DELETE FROM `db1`.`logs`"
        );
        assert_eq!(
            build_truncate_table_sql("db1", "logs").unwrap(),
            "TRUNCATE TABLE `db1`.`logs`"
        );
        assert_eq!(
            build_drop_table_sql("db1", "users", false).unwrap(),
            "DROP TABLE `db1`.`users`"
        );
        assert_eq!(
            build_drop_table_sql("db1", "v_users", true).unwrap(),
            "DROP VIEW `db1`.`v_users`"
        );
        let (create_sql, copy_sql) =
            build_duplicate_table_sql("db1", "orders", "orders_bak", true).unwrap();
        assert_eq!(create_sql, "CREATE TABLE `db1`.`orders_bak` LIKE `db1`.`orders`");
        assert_eq!(
            copy_sql.as_deref(),
            Some("INSERT INTO `db1`.`orders_bak` SELECT * FROM `db1`.`orders`")
        );
        let (_, no_copy) =
            build_duplicate_table_sql("db1", "orders", "orders_bak", false).unwrap();
        assert!(no_copy.is_none());
        assert!(build_duplicate_table_sql("db1", "orders", "orders", false).is_err());
    }

    fn change(column: &str, value: Option<&str>) -> CellChange {
        CellChange {
            column: column.into(),
            value: value.map(str::to_string),
        }
    }

    fn key(column: &str, value: &str) -> RowKey {
        RowKey {
            column: column.into(),
            value: value.into(),
        }
    }

    fn pk(name: &str, column_type: &str) -> PrimaryKeyColumn {
        PrimaryKeyColumn {
            name: name.into(),
            kind: classify_key_type(column_type),
        }
    }

    #[test]
    fn row_edits_are_keyed_by_the_full_primary_key() {
        let composite = vec![pk("a", "bigint"), pk("b", "bigint unsigned")];
        // Key values arrive in whatever order the grid holds them; binds follow the index.
        let keys = vec![key("b", "18446744073709551615"), key("a", "2038494114360160258")];

        let (sql, binds) = build_update_sql(
            "`db`.`t`",
            &composite,
            &[change("c`ol", Some("it's")), change("d", None)],
            &keys,
        )
        .unwrap();
        // NULL is a bound parameter like any other value, never inlined.
        assert_eq!(
            sql,
            "UPDATE `db`.`t` SET `c``ol` = ?, `d` = ? WHERE `a` = ? AND `b` = ?"
        );
        assert_eq!(
            binds,
            vec![
                BindValue::Text(Some("it's".into())),
                BindValue::Text(None),
                BindValue::Signed(2038494114360160258),
                BindValue::Unsigned(u64::MAX),
            ]
        );

        let (sql, binds) =
            build_delete_sql("`db`.`t`", &composite, &[keys.clone(), keys.clone()]).unwrap();
        assert_eq!(
            sql,
            "DELETE FROM `db`.`t` WHERE (`a` = ? AND `b` = ?) OR (`a` = ? AND `b` = ?)"
        );
        assert_eq!(binds.len(), 4);

        let decimal_pk = vec![pk("price", "decimal(10,2)")];
        let (sql, binds) = build_update_sql(
            "`db`.`t`",
            &decimal_pk,
            &[change("label", Some("sale"))],
            &[key("price", "12.30")],
        )
        .unwrap();
        assert_eq!(
            sql,
            "UPDATE `db`.`t` SET `label` = ? WHERE `price` = CAST(? AS DECIMAL(10, 2))"
        );
        assert_eq!(
            binds,
            vec![
                BindValue::Text(Some("sale".into())),
                BindValue::Text(Some("12.30".into())),
            ]
        );

        let (sql, binds) =
            build_insert_sql("`db`.`t`", &[change("c", Some("x")), change("d", None)]).unwrap();
        assert_eq!(sql, "INSERT INTO `db`.`t` (`c`, `d`) VALUES (?, ?)");
        assert_eq!(
            binds,
            vec![BindValue::Text(Some("x".into())), BindValue::Text(None)]
        );
        assert_eq!(
            build_insert_sql("`db`.`t`", &[]).unwrap(),
            ("INSERT INTO `db`.`t` () VALUES ()".to_string(), Vec::new())
        );
    }

    #[test]
    fn row_edits_refuse_what_the_grid_cannot_locate() {
        let single_pk = vec![pk("id", "int")];
        let keys = vec![key("id", "7")];

        // No primary key: views and keyless tables.
        assert!(build_update_sql("`db`.`v`", &[], &[change("c", None)], &keys).is_err());
        assert!(build_delete_sql("`db`.`v`", &[], &[keys.clone()]).is_err());
        // A key column missing from the grid.
        let composite = vec![pk("a", "int"), pk("b", "int")];
        assert!(build_update_sql("`db`.`t`", &composite, &[change("c", None)], &keys).is_err());
        // Binary / bit primary keys cannot be matched reliably from grid display text.
        assert!(build_update_sql(
            "`db`.`t`",
            &[pk("id", "varbinary(16)")],
            &[change("c", None)],
            &[key("id", "[BLOB 4 B] DE AD BE EF")]
        )
        .is_err());
        assert!(build_update_sql(
            "`db`.`t`",
            &[pk("id", "bit(8)")],
            &[change("c", None)],
            &[key("id", "5")]
        )
        .is_err());
        // Invalid integer key value and invalid column names.
        assert!(build_update_sql(
            "`db`.`t`",
            &single_pk,
            &[change("c", None)],
            &[key("id", "not-a-number")]
        )
        .is_err());
        assert!(build_update_sql("`db`.`t`", &single_pk, &[change("", None)], &keys).is_err());
        assert!(build_insert_sql("`db`.`t`", &[change("a\0b", None)]).is_err());
        // The key itself, and an empty change set.
        assert!(build_update_sql("`db`.`t`", &single_pk, &[change("id", Some("8"))], &keys).is_err());
        assert!(build_update_sql("`db`.`t`", &single_pk, &[], &keys).is_err());
        assert!(build_delete_sql("`db`.`t`", &single_pk, &[]).is_err());
        // Identifier validation still applies to the table.
        assert!(qualified_table("", "t").is_err());
        assert!(qualified_table("db", " ").is_err());
        assert_eq!(
            qualified_table(" db ", "a`b").unwrap().2,
            "`db`.`a``b`"
        );
    }
}
