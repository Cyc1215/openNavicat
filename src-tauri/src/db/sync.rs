//! Table structure comparison and DDL generation for schema synchronization.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use std::time::Duration;

use serde::Serialize;
use sqlx::mysql::MySqlPoolOptions;
use sqlx::{AssertSqlSafe, MySqlPool};

use super::{
    connect_options, list_databases, list_tables, opt_count_cell, quote_ident, raw_text_cell,
    text_cell, ConnectParams, TableInfo,
};
use crate::error::DbError;
use crate::i18n::tr;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DiffKind {
    Create,
    Alter,
    Drop,
    Same,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableDiff {
    pub name: String,
    pub kind: DiffKind,
    pub statements: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncExecOutcome {
    pub ok: bool,
    pub error: Option<String>,
}

async fn open_pool(params: &ConnectParams, database: Option<&str>) -> Result<MySqlPool, DbError> {
    let mut params = params.clone();
    if let Some(db) = database {
        params.database = Some(db.to_string());
    }
    let options = connect_options(&params)?;
    tokio::time::timeout(
        Duration::from_secs(10),
        MySqlPoolOptions::new()
            .max_connections(1)
            .acquire_timeout(Duration::from_secs(10))
            .connect_with(options),
    )
    .await
    .map_err(|_| {
        DbError::new(tr(
            "连接数据库超过 10 秒没有响应",
            "Database connection timed out after 10 seconds",
        ))
    })?
    .map_err(Into::into)
}

#[derive(Debug, Clone)]
struct ColumnMeta {
    name: String,
    default_value: Option<String>,
    nullable: bool,
    column_type: String,
    extra: String,
    comment: String,
    collation: Option<String>,
}

fn norm_default_value(default_value: Option<&str>) -> String {
    let Some(raw) = default_value else {
        return String::new();
    };
    let trimmed = raw.trim();
    // MariaDB reports SQL `DEFAULT NULL` as the unquoted string `"NULL"`.
    if trimmed.eq_ignore_ascii_case("NULL") {
        return String::new();
    }
    if trimmed.eq_ignore_ascii_case("current_timestamp")
        || trimmed.eq_ignore_ascii_case("current_timestamp()")
    {
        return "CURRENT_TIMESTAMP".to_string();
    }
    // MariaDB wraps string literal defaults in single quotes (e.g. `'active'`), whereas MySQL does not.
    if trimmed.len() >= 2 && trimmed.starts_with('\'') && trimmed.ends_with('\'') {
        let inner = &trimmed[1..trimmed.len() - 1];
        return inner.replace("''", "'");
    }
    trimmed.to_string()
}

impl ColumnMeta {
    fn signature(&self) -> String {
        let default = norm_default_value(self.default_value.as_deref());
        let extra = self
            .extra
            .to_ascii_lowercase()
            .replace("default_generated", "")
            .replace("current_timestamp()", "current_timestamp");
        let extra = extra.split_whitespace().collect::<Vec<_>>().join(" ");
        let collation = self
            .collation
            .as_deref()
            .unwrap_or_default()
            .to_ascii_lowercase();
        format!(
            "{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}",
            norm_col_type(&self.column_type),
            self.nullable,
            default,
            extra,
            self.comment,
            collation
        )
    }
}

#[derive(Debug, Clone)]
struct IndexMeta {
    name: String,
    unique: bool,
    index_type: String,
    columns: Vec<String>,
}

impl IndexMeta {
    fn signature(&self) -> String {
        format!(
            "{}|{}|{}",
            self.unique,
            self.index_type.to_ascii_uppercase(),
            self.columns.join(",")
        )
    }

    fn add_sql(&self) -> String {
        let cols = self.columns.join(", ");
        if self.name == "PRIMARY" {
            return format!("ADD PRIMARY KEY ({cols})");
        }
        let kind = if self.index_type.eq_ignore_ascii_case("FULLTEXT") {
            "FULLTEXT INDEX"
        } else if self.index_type.eq_ignore_ascii_case("SPATIAL") {
            "SPATIAL INDEX"
        } else if self.unique {
            "UNIQUE INDEX"
        } else {
            "INDEX"
        };
        format!("ADD {kind} {} ({cols})", quote_ident(&self.name))
    }

    fn drop_sql(&self) -> String {
        if self.name == "PRIMARY" {
            "DROP PRIMARY KEY".to_string()
        } else {
            format!("DROP INDEX {}", quote_ident(&self.name))
        }
    }
}

fn norm_col_type(column_type: &str) -> String {
    let lower = column_type.to_ascii_lowercase();
    for base in ["tinyint", "smallint", "mediumint", "int", "bigint"] {
        if let Some(rest) = lower.strip_prefix(base) {
            if let Some(inner) = rest.strip_prefix('(') {
                if let Some(close) = inner.find(')') {
                    let digits = &inner[..close];
                    if !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit()) {
                        return format!("{base}{}", &inner[close + 1..]);
                    }
                }
            }
        }
    }
    lower
}

fn parse_leading_ident(line: &str) -> Option<(String, usize)> {
    let rest = line.strip_prefix('`')?;
    let mut name = String::new();
    let mut chars = rest.char_indices().peekable();
    while let Some((idx, ch)) = chars.next() {
        if ch == '`' {
            if chars.peek().map(|(_, c)| *c) == Some('`') {
                chars.next();
                name.push('`');
            } else {
                return Some((name, idx + 2));
            }
        } else {
            name.push(ch);
        }
    }
    None
}

/// Pulls the verbatim column definitions out of `SHOW CREATE TABLE` so generated
/// `ADD`/`MODIFY` clauses preserve charset, collation, expression defaults and comments.
fn extract_column_defs(create_sql: &str) -> HashMap<String, String> {
    let mut defs = HashMap::new();
    for line in create_sql.lines().skip(1) {
        let trimmed = line.trim().trim_end_matches(',').trim_end();
        if let Some((name, end)) = parse_leading_ident(trimmed) {
            let tail = trimmed[end..].trim_start();
            if !tail.is_empty() {
                defs.insert(name, trimmed.to_string());
            }
        }
    }
    defs
}

pub(super) fn strip_auto_increment(create_sql: &str) -> String {
    let mut sql = create_sql.to_string();
    if let Some(pos) = sql.find("AUTO_INCREMENT=") {
        let digits_start = pos + "AUTO_INCREMENT=".len();
        let mut digits_end = digits_start;
        for ch in sql[digits_start..].chars() {
            if ch.is_ascii_digit() {
                digits_end += 1;
            } else {
                break;
            }
        }
        let remove_start = if pos > 0 && sql.as_bytes()[pos - 1] == b' ' {
            pos - 1
        } else {
            pos
        };
        sql.replace_range(remove_start..digits_end, "");
    }
    sql
}

async fn show_create_table(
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

async fn load_columns(
    pool: &MySqlPool,
    database: &str,
) -> Result<HashMap<String, Vec<ColumnMeta>>, DbError> {
    let rows = sqlx::query(
        "SELECT CONVERT(table_name USING utf8mb4), CONVERT(column_name USING utf8mb4), \
         CONVERT(column_default USING utf8mb4), CONVERT(is_nullable USING utf8mb4), \
         CONVERT(column_type USING utf8mb4), CONVERT(extra USING utf8mb4), \
         CONVERT(column_comment USING utf8mb4), CONVERT(collation_name USING utf8mb4) \
         FROM information_schema.columns WHERE table_schema = ? \
         ORDER BY table_name, ordinal_position",
    )
    .bind(database)
    .fetch_all(pool)
    .await?;

    let mut map: HashMap<String, Vec<ColumnMeta>> = HashMap::new();
    for row in &rows {
        let table = text_cell(row, 0)?;
        map.entry(table).or_default().push(ColumnMeta {
            name: text_cell(row, 1)?,
            default_value: raw_text_cell(row, 2)?,
            nullable: text_cell(row, 3)? == "YES",
            column_type: text_cell(row, 4)?,
            extra: text_cell(row, 5)?,
            comment: text_cell(row, 6)?,
            collation: raw_text_cell(row, 7)?,
        });
    }
    Ok(map)
}

async fn load_indexes(
    pool: &MySqlPool,
    database: &str,
) -> Result<HashMap<String, BTreeMap<String, IndexMeta>>, DbError> {
    let rows = sqlx::query(
        "SELECT CONVERT(table_name USING utf8mb4), CONVERT(index_name USING utf8mb4), \
         non_unique, CONVERT(column_name USING utf8mb4), sub_part, \
         CONVERT(index_type USING utf8mb4) \
         FROM information_schema.statistics WHERE table_schema = ? \
         ORDER BY table_name, (index_name <> 'PRIMARY'), index_name, seq_in_index",
    )
    .bind(database)
    .fetch_all(pool)
    .await?;

    let mut result: HashMap<String, BTreeMap<String, IndexMeta>> = HashMap::new();
    for row in &rows {
        let table = text_cell(row, 0)?;
        let name = text_cell(row, 1)?;
        let non_unique = opt_count_cell(row, 2)?.unwrap_or(1);
        let column = raw_text_cell(row, 3)?;
        let sub_part = opt_count_cell(row, 4)?;
        let index_type = text_cell(row, 5)?;

        let indexes = result.entry(table).or_default();
        let entry = indexes.entry(name.clone()).or_insert_with(|| IndexMeta {
            name: name.clone(),
            unique: non_unique == 0,
            index_type: index_type.clone(),
            columns: Vec::new(),
        });
        let col_label = match column {
            Some(col) => match sub_part.filter(|part| *part > 0) {
                Some(part) => format!("{}({part})", quote_ident(&col)),
                None => quote_ident(&col),
            },
            None => "(expr)".to_string(),
        };
        entry.columns.push(col_label);
    }
    Ok(result)
}

fn build_alter(
    table: &str,
    source_cols: &[ColumnMeta],
    target_cols: &[ColumnMeta],
    source_defs: &HashMap<String, String>,
    source_indexes: &BTreeMap<String, IndexMeta>,
    target_indexes: &BTreeMap<String, IndexMeta>,
) -> Vec<String> {
    let target_col_map: HashMap<&str, &ColumnMeta> = target_cols
        .iter()
        .map(|col| (col.name.as_str(), col))
        .collect();
    let source_col_names: BTreeSet<&str> = source_cols.iter().map(|c| c.name.as_str()).collect();

    let mut drop_index_clauses = Vec::new();
    let mut add_index_clauses = Vec::new();
    for (name, target_idx) in target_indexes {
        match source_indexes.get(name) {
            None => drop_index_clauses.push(target_idx.drop_sql()),
            Some(source_idx) if source_idx.signature() != target_idx.signature() => {
                drop_index_clauses.push(target_idx.drop_sql());
                add_index_clauses.push(source_idx.add_sql());
            }
            _ => {}
        }
    }
    for (name, source_idx) in source_indexes {
        if !target_indexes.contains_key(name) {
            add_index_clauses.push(source_idx.add_sql());
        }
    }

    let mut drop_col_clauses = Vec::new();
    let mut modify_col_clauses = Vec::new();
    let mut add_col_clauses = Vec::new();

    for target_col in target_cols {
        if !source_col_names.contains(target_col.name.as_str()) {
            drop_col_clauses.push(format!("DROP COLUMN {}", quote_ident(&target_col.name)));
        }
    }

    let can_reorder = drop_col_clauses.is_empty() && source_cols.len() == target_cols.len();

    for (index, source_col) in source_cols.iter().enumerate() {
        let position = if index == 0 {
            "FIRST".to_string()
        } else {
            format!("AFTER {}", quote_ident(&source_cols[index - 1].name))
        };
        let def = match source_defs.get(&source_col.name) {
            Some(def) => def.as_str(),
            None => continue,
        };
        match target_col_map.get(source_col.name.as_str()) {
            None => add_col_clauses.push(format!("ADD COLUMN {def} {position}")),
            Some(target_col) => {
                let differs = source_col.signature() != target_col.signature();
                let moved =
                    can_reorder && common_position_changed(source_cols, target_cols, &source_col.name);
                if differs || moved {
                    modify_col_clauses.push(format!("MODIFY COLUMN {def} {position}"));
                }
            }
        }
    }

    let mut clauses = Vec::new();
    clauses.extend(drop_index_clauses);
    clauses.extend(drop_col_clauses);
    clauses.extend(add_col_clauses);
    clauses.extend(modify_col_clauses);
    clauses.extend(add_index_clauses);

    if clauses.is_empty() {
        return Vec::new();
    }
    vec![format!(
        "ALTER TABLE {} {}",
        quote_ident(table),
        clauses.join(",\n  ")
    )]
}

fn common_position_changed(
    source_cols: &[ColumnMeta],
    target_cols: &[ColumnMeta],
    name: &str,
) -> bool {
    let source_prev = previous_common(source_cols, target_cols, name);
    let target_prev = previous_common(target_cols, source_cols, name);
    source_prev != target_prev
}

fn previous_common<'a>(
    ordered: &'a [ColumnMeta],
    other: &[ColumnMeta],
    name: &str,
) -> Option<&'a str> {
    let pos = ordered.iter().position(|col| col.name == name)?;
    ordered[..pos]
        .iter()
        .rev()
        .find(|col| other.iter().any(|o| o.name == col.name))
        .map(|col| col.name.as_str())
}

pub async fn compare_schema(
    source_pool: &MySqlPool,
    source_database: &str,
    target_pool: &MySqlPool,
    target_database: &str,
) -> Result<Vec<TableDiff>, DbError> {
    let source_tables: BTreeSet<String> = list_tables(source_pool, source_database)
        .await?
        .into_iter()
        .filter(|t: &TableInfo| t.kind == "BASE TABLE")
        .map(|t| t.name)
        .collect();
    let target_tables: BTreeSet<String> = list_tables(target_pool, target_database)
        .await?
        .into_iter()
        .filter(|t: &TableInfo| t.kind == "BASE TABLE")
        .map(|t| t.name)
        .collect();

    let all_names: BTreeSet<String> = source_tables.union(&target_tables).cloned().collect();
    if all_names.is_empty() {
        return Ok(Vec::new());
    }

    let source_columns = load_columns(source_pool, source_database).await?;
    let target_columns = load_columns(target_pool, target_database).await?;
    let source_indexes = load_indexes(source_pool, source_database).await?;
    let target_indexes = load_indexes(target_pool, target_database).await?;

    let mut diffs = Vec::new();
    for name in all_names {
        let in_source = source_tables.contains(&name);
        let in_target = target_tables.contains(&name);

        if in_source && !in_target {
            let create_sql = show_create_table(source_pool, source_database, &name).await?;
            diffs.push(TableDiff {
                name,
                kind: DiffKind::Create,
                statements: vec![strip_auto_increment(&create_sql)],
            });
            continue;
        }

        if in_target && !in_source {
            diffs.push(TableDiff {
                name: name.clone(),
                kind: DiffKind::Drop,
                statements: vec![format!("DROP TABLE IF EXISTS {}", quote_ident(&name))],
            });
            continue;
        }

        let empty_cols = Vec::new();
        let source_cols = source_columns.get(&name).unwrap_or(&empty_cols);
        let target_cols = target_columns.get(&name).unwrap_or(&empty_cols);
        let empty_idx = BTreeMap::new();
        let source_idx = source_indexes.get(&name).unwrap_or(&empty_idx);
        let target_idx = target_indexes.get(&name).unwrap_or(&empty_idx);

        let cols_same = source_cols.len() == target_cols.len()
            && source_cols
                .iter()
                .zip(target_cols.iter())
                .all(|(a, b)| a.name == b.name && a.signature() == b.signature());
        let idx_same = source_idx.len() == target_idx.len()
            && source_idx
                .iter()
                .all(|(k, v)| target_idx.get(k).map(|t| t.signature()) == Some(v.signature()));

        if cols_same && idx_same {
            diffs.push(TableDiff {
                name,
                kind: DiffKind::Same,
                statements: Vec::new(),
            });
            continue;
        }

        let create_sql = show_create_table(source_pool, source_database, &name).await?;
        let defs = extract_column_defs(&create_sql);
        let statements = build_alter(&name, source_cols, target_cols, &defs, source_idx, target_idx);
        diffs.push(TableDiff {
            name,
            kind: if statements.is_empty() {
                DiffKind::Same
            } else {
                DiffKind::Alter
            },
            statements,
        });
    }

    diffs.sort_by(|a, b| {
        let rank = |kind: DiffKind| match kind {
            DiffKind::Create => 0,
            DiffKind::Alter => 1,
            DiffKind::Drop => 2,
            DiffKind::Same => 3,
        };
        rank(a.kind).cmp(&rank(b.kind)).then_with(|| a.name.cmp(&b.name))
    });
    Ok(diffs)
}

pub async fn list_databases_direct(params: &ConnectParams) -> Result<Vec<String>, DbError> {
    let pool = open_pool(params, None).await?;
    let result = list_databases(&pool).await;
    pool.close().await;
    result
}

pub async fn compare_schema_direct(
    source_params: &ConnectParams,
    source_database: &str,
    target_params: &ConnectParams,
    target_database: &str,
) -> Result<Vec<TableDiff>, DbError> {
    let source_pool = open_pool(source_params, Some(source_database)).await?;
    let target_pool = match open_pool(target_params, Some(target_database)).await {
        Ok(pool) => pool,
        Err(error) => {
            source_pool.close().await;
            return Err(error);
        }
    };
    let result = compare_schema(
        &source_pool,
        source_database,
        &target_pool,
        target_database,
    )
    .await;
    source_pool.close().await;
    target_pool.close().await;
    result
}

pub async fn execute_sync(
    target_params: &ConnectParams,
    target_database: &str,
    statements: Vec<String>,
) -> Result<Vec<SyncExecOutcome>, DbError> {
    let pool = open_pool(target_params, Some(target_database)).await?;
    let mut outcomes = Vec::with_capacity(statements.len());
    for sql in statements {
        match sqlx::query(AssertSqlSafe(sql.as_str())).execute(&pool).await {
            Ok(_) => outcomes.push(SyncExecOutcome {
                ok: true,
                error: None,
            }),
            Err(error) => {
                let db_error = DbError::from(error);
                outcomes.push(SyncExecOutcome {
                    ok: false,
                    error: Some(db_error.to_string()),
                });
            }
        }
    }
    pool.close().await;
    Ok(outcomes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn col(name: &str, col_type: &str, nullable: bool, default: Option<&str>) -> ColumnMeta {
        ColumnMeta {
            name: name.to_string(),
            default_value: default.map(str::to_string),
            nullable,
            column_type: col_type.to_string(),
            extra: String::new(),
            comment: String::new(),
            collation: None,
        }
    }

    #[test]
    fn integer_display_width_is_ignored() {
        assert_eq!(norm_col_type("int(11)"), "int");
        assert_eq!(norm_col_type("BIGINT(20) UNSIGNED"), "bigint unsigned");
        assert_eq!(norm_col_type("varchar(50)"), "varchar(50)");
    }

    #[test]
    fn extracts_only_column_lines_from_show_create() {
        let create = "CREATE TABLE `t` (\n  `id` bigint NOT NULL AUTO_INCREMENT,\n  `name` varchar(20) DEFAULT NULL,\n  PRIMARY KEY (`id`),\n  KEY `idx_name` (`name`)\n) ENGINE=InnoDB";
        let defs = extract_column_defs(create);
        assert_eq!(defs.len(), 2);
        assert_eq!(defs["name"], "`name` varchar(20) DEFAULT NULL");
    }

    #[test]
    fn drops_indexes_before_columns_and_combines_one_alter() {
        let source_cols = vec![col("id", "int", false, None)];
        let target_cols = vec![col("id", "int", false, None), col("old", "varchar(10)", true, None)];
        let defs = HashMap::from([("id".to_string(), "`id` int NOT NULL".to_string())]);
        let source_idx = BTreeMap::new();
        let target_idx = BTreeMap::from([(
            "idx_old".to_string(),
            IndexMeta {
                name: "idx_old".to_string(),
                unique: false,
                index_type: "BTREE".to_string(),
                columns: vec!["`old`".to_string()],
            },
        )]);
        let statements = build_alter("t", &source_cols, &target_cols, &defs, &source_idx, &target_idx);
        assert_eq!(statements.len(), 1);
        let sql = &statements[0];
        let idx_pos = sql.find("DROP INDEX").unwrap();
        let col_pos = sql.find("DROP COLUMN").unwrap();
        assert!(idx_pos < col_pos);
    }

    #[test]
    fn strips_table_auto_increment_counter_only() {
        let sql = "CREATE TABLE `t` (\n  `id` int AUTO_INCREMENT\n) ENGINE=InnoDB AUTO_INCREMENT=42 DEFAULT CHARSET=utf8mb4";
        let stripped = strip_auto_increment(sql);
        assert!(!stripped.contains("AUTO_INCREMENT=42"));
        assert!(stripped.contains("`id` int AUTO_INCREMENT"));
    }

    #[test]
    fn normalizes_mariadb_and_mysql_column_defaults() {
        assert_eq!(norm_default_value(None), "");
        assert_eq!(norm_default_value(Some("NULL")), "");
        assert_eq!(norm_default_value(Some("'NULL'")), "NULL");
        assert_eq!(norm_default_value(Some("'active'")), "active");
        assert_eq!(norm_default_value(Some("active")), "active");
        assert_eq!(norm_default_value(Some("'it''s'")), "it's");
        assert_eq!(norm_default_value(Some("''")), "");
        assert_eq!(
            norm_default_value(Some("current_timestamp()")),
            "CURRENT_TIMESTAMP"
        );
        assert_eq!(
            norm_default_value(Some("CURRENT_TIMESTAMP")),
            "CURRENT_TIMESTAMP"
        );
    }
}
