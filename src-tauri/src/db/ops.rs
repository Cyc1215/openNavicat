//! Database and table management DDL/DML operations (create/alter/drop database,
//! rename/empty/truncate/duplicate/drop table).

use std::collections::BTreeMap;

use serde::Serialize;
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
}
