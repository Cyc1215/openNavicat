//! Live MySQL round-trip test. Skipped unless `OPEN_NAVICAT_TEST_MYSQL_URL` points at a MySQL or
//! MariaDB server where the test may create and drop a scratch schema:
//!
//! ```text
//! OPEN_NAVICAT_TEST_MYSQL_URL=mysql://root:secret@127.0.0.1:3306 cargo test --test mysql_live
//! ```

use std::error::Error;
use std::str::FromStr;
use std::time::{SystemTime, UNIX_EPOCH};

use open_navicat_lib::db;
use serde_json::{Value, json};
use sqlx::mysql::{MySqlConnectOptions, MySqlPool};

const URL_VAR: &str = "OPEN_NAVICAT_TEST_MYSQL_URL";

type TestResult<T> = Result<T, Box<dyn Error>>;

async fn open_pool() -> Option<MySqlPool> {
    let url = match std::env::var(URL_VAR) {
        Ok(url) => url,
        Err(_) => {
            eprintln!("skipping: {URL_VAR} is not set");
            return None;
        }
    };
    let options = MySqlConnectOptions::from_str(&url)
        .expect("invalid test URL")
        .timezone(None);
    Some(
        MySqlPool::connect_with(options)
            .await
            .expect("cannot connect to the test server"),
    )
}

fn names(columns: &[db::ResultColumn]) -> Vec<&str> {
    columns.iter().map(|column| column.name.as_str()).collect()
}

fn cell<'a>(result: &'a db::QueryResult, row: usize, column: &str) -> TestResult<&'a Value> {
    let index = result
        .columns
        .iter()
        .position(|candidate| candidate.name == column)
        .ok_or_else(|| format!("missing column {column}"))?;
    Ok(&result.rows[row][index])
}

#[tokio::test]
async fn round_trips_values_and_metadata() {
    let Some(pool) = open_pool().await else {
        return;
    };
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let schema = format!("open_navicat_test_{nanos:x}");

    let outcome = exercise(&pool, &schema).await;
    let cleanup = format!("DROP SCHEMA IF EXISTS {}", db::quote_ident(&schema));
    let _ = sqlx::query(sqlx::AssertSqlSafe(cleanup.as_str()))
        .execute(&pool)
        .await;
    outcome.expect("round trip failed");
}

async fn exercise(pool: &MySqlPool, schema: &str) -> TestResult<()> {
    let table = format!("{}.{}", db::quote_ident(schema), db::quote_ident("probe"));

    let created = db::run_sql(pool, None, &format!("CREATE SCHEMA {}", db::quote_ident(schema))).await?;
    assert_eq!(created.rows_affected, Some(0));

    db::run_sql(pool, None, &format!(
            r#"
            CREATE TABLE {table} (
                id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
                seq BIGINT UNSIGNED NOT NULL AUTO_INCREMENT KEY,
                big_signed BIGINT,
                big_unsigned BIGINT UNSIGNED,
                tiny_signed TINYINT,
                tiny_unsigned TINYINT UNSIGNED,
                flag BOOLEAN,
                price DECIMAL(65, 20),
                ratio DOUBLE,
                day DATE,
                moment DATETIME(6),
                stamp TIMESTAMP NULL DEFAULT NULL,
                span TIME(3),
                negative TIME,
                body VARBINARY(64),
                doc JSON,
                label VARCHAR(50) COMMENT '标签',
                note TEXT,
                made YEAR,
                bin_label VARCHAR(50) COLLATE utf8mb4_bin
            ) COMMENT = '测试表'"#
        ),
    )
    .await?;

    let inserted = db::run_sql(pool, None, &format!("INSERT INTO {table} (id) VALUES (1), (2), (3), (4)"),
    )
    .await?;
    assert_eq!(inserted.rows_affected, Some(4));
    assert_eq!(inserted.last_insert_id.as_deref(), Some("1"));

    let rich = db::run_sql(pool, None, &format!(
            "INSERT INTO {table} (id, big_signed, big_unsigned, tiny_signed, tiny_unsigned, flag, \
             price, ratio, day, moment, stamp, span, negative, body, doc, label, note, made) VALUES (\
                18446744073709551615, -9223372036854775808, 18446744073709551615, -128, 255, TRUE, \
                123456789012345678901234567890.12345678901234567890, 1.5, '2024-02-29', \
                '2024-02-29 23:59:59.123456', '2024-02-29 23:59:59', '838:59:59.123', '-12:30:00', \
                X'DEADBEEF', '{{\"a\": [1, 2]}}', '你好', NULL, 2024)"
        ),
    )
    .await?;
    assert_eq!(rich.rows_affected, Some(1));
    assert_eq!(rich.last_insert_id.as_deref(), Some("5"));

    let result = db::run_sql(pool, None, &format!("SELECT * FROM {table} ORDER BY id")).await?;
    assert_eq!(result.rows.len(), 5);
    assert!(!result.truncated);

    // Rows are ordered by id, so the fully populated one is last.
    let full = 4;
    assert_eq!(cell(&result, full, "id")?, &json!("18446744073709551615"));
    assert_eq!(
        cell(&result, full, "big_signed")?,
        &json!("-9223372036854775808")
    );
    assert_eq!(
        cell(&result, full, "big_unsigned")?,
        &json!("18446744073709551615")
    );
    assert_eq!(cell(&result, full, "tiny_signed")?, &json!(-128));
    assert_eq!(cell(&result, full, "tiny_unsigned")?, &json!(255));
    assert_eq!(cell(&result, full, "flag")?, &json!(1));
    assert_eq!(
        cell(&result, full, "price")?,
        &json!("123456789012345678901234567890.12345678901234567890")
    );
    assert_eq!(cell(&result, full, "ratio")?, &json!(1.5));
    assert_eq!(cell(&result, full, "day")?, &json!("2024-02-29"));
    assert_eq!(
        cell(&result, full, "moment")?,
        &json!("2024-02-29 23:59:59.123456")
    );
    assert_eq!(cell(&result, full, "stamp")?, &json!("2024-02-29 23:59:59"));
    assert_eq!(cell(&result, full, "span")?, &json!("838:59:59.123"));
    assert_eq!(cell(&result, full, "negative")?, &json!("-12:30:00"));
    assert_eq!(
        cell(&result, full, "body")?,
        &json!("[BLOB 4 B] DE AD BE EF")
    );
    assert_eq!(cell(&result, full, "doc")?, &json!("{\"a\": [1, 2]}"));
    assert_eq!(cell(&result, full, "label")?, &json!("你好"));
    assert_eq!(cell(&result, full, "note")?, &Value::Null);
    assert_eq!(cell(&result, full, "made")?, &json!(2024));
    assert_eq!(cell(&result, 0, "id")?, &json!(1));
    assert_eq!(cell(&result, 0, "label")?, &Value::Null);

    let first = db::fetch_table_page(pool, schema, "probe", 0, 2, &[]).await?;
    assert_eq!(first.rows.len(), 2);
    assert_eq!(first.total_rows, json!(5));
    assert_eq!(names(&first.columns), ["id", "seq", "big_signed"]);
    let tail = db::fetch_table_page(pool, schema, "probe", 4, 2, &[]).await?;
    assert_eq!(tail.rows.len(), 1);
    let filtered = db::fetch_table_page(
        pool,
        schema,
        "probe",
        0,
        2,
        &[db::FilterCondition {
            column: "id".into(),
            op: ">=".into(),
            value: "4".into(),
            logic: String::new(),
        }],
    )
    .await?;
    assert_eq!(filtered.total_rows, json!(2));

    // Zero-row results have no row to take the column list from.
    let none = db::run_sql(pool, None, &format!("SELECT id, label FROM {table} WHERE id = 999"),
    )
    .await?;
    assert!(none.rows.is_empty());
    assert_eq!(names(&none.columns), ["id", "label"]);
    assert_eq!(none.columns[1].type_name, "VARCHAR");

    db::run_sql(pool, None, &format!(
            "CREATE TABLE {}.{} (a INT, b VARCHAR(10))",
            db::quote_ident(schema),
            db::quote_ident("empty")
        ),
    )
    .await?;
    let empty = db::fetch_table_page(pool, schema, "empty", 0, 10, &[]).await?;
    assert!(empty.rows.is_empty());
    assert_eq!(names(&empty.columns), ["a", "b"]);

    let updated = db::run_sql(pool, None, &format!("UPDATE {table} SET label = 'x' WHERE id < 3"),
    )
    .await?;
    assert_eq!(updated.rows_affected, Some(2));

    let error = db::run_sql(pool, None, "SELEC 1").await.unwrap_err();
    assert_eq!(error.code.as_deref(), Some("1064"));

    let databases = db::list_databases(pool).await?;
    assert!(databases.iter().any(|name| name.as_str() == schema));
    let tables = db::list_tables(pool, schema).await?;
    let probe = tables
        .iter()
        .find(|candidate| candidate.name == "probe")
        .expect("probe is listed");
    assert_eq!(probe.kind, "BASE TABLE");
    assert_eq!(probe.comment.as_deref(), Some("测试表"));
    let columns = db::list_columns(pool, schema, "probe").await?;
    assert_eq!(columns[0].name, "id");
    assert_eq!(columns[0].column_type.to_lowercase(), "bigint unsigned");
    assert_eq!(columns[0].key, "PRI");
    assert_eq!(columns[1].extra.to_lowercase(), "auto_increment");
    assert_eq!(columns[15].comment, "标签");
    assert!(!columns[0].nullable);
    assert_eq!(columns[2].name, "big_signed");
    assert!(columns[2].nullable);

    db::run_sql(pool, None, &format!("UPDATE {table} SET bin_label = '二进制排序文本' WHERE id = 1"),
    )
    .await?;
    let bin_result = db::run_sql(pool, None, &format!("SELECT bin_label FROM {table} WHERE id = 1")).await?;
    assert_eq!(cell(&bin_result, 0, "bin_label")?, &json!("二进制排序文本"));
    let bin_page = db::fetch_table_page(pool, schema, "probe", 0, 1, &[]).await?;
    let bin_col = bin_page.columns.iter().find(|c| c.name == "bin_label").unwrap();
    assert_eq!(bin_col.type_name, "VARCHAR");
    assert!(bin_page.rows.iter().any(|row| row[19] == json!("二进制排序文本")));

    Ok(())
}

#[tokio::test]
async fn compare_schema_syncs_tables_columns_and_indexes() -> TestResult<()> {
    let Some(pool) = open_pool().await else {
        return Ok(());
    };
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let src_db = format!("open_navicat_sync_src_{nanos:x}");
    let tgt_db = format!("open_navicat_sync_tgt_{nanos:x}");

    let result: TestResult<()> = async {
        db::run_sql(&pool, None, &format!("CREATE DATABASE `{src_db}`")).await?;
        db::run_sql(&pool, None, &format!("CREATE DATABASE `{tgt_db}`")).await?;

        db::run_sql(&pool, None, &format!("CREATE TABLE `{src_db}`.new_t (id int PRIMARY KEY, name varchar(32) NOT NULL DEFAULT 'a') ENGINE=InnoDB")).await?;
        db::run_sql(&pool, None, &format!("CREATE TABLE `{src_db}`.changed_t (id int PRIMARY KEY, added_col varchar(20) DEFAULT NULL, mod_col bigint NOT NULL, KEY idx_added (added_col)) ENGINE=InnoDB")).await?;
        db::run_sql(&pool, None, &format!("CREATE TABLE `{tgt_db}`.changed_t (id int PRIMARY KEY, old_col varchar(5), mod_col int DEFAULT '1') ENGINE=InnoDB")).await?;
        db::run_sql(&pool, None, &format!("CREATE TABLE `{tgt_db}`.extra_t (id int PRIMARY KEY) ENGINE=InnoDB")).await?;

        let diffs = db::sync::compare_schema(&pool, &src_db, &pool, &tgt_db).await?;
        assert_eq!(diffs.len(), 3);
        for diff in &diffs {
            for sql in &diff.statements {
                db::run_sql(&pool, Some(&tgt_db), sql.as_str()).await?;
            }
        }
        let after = db::sync::compare_schema(&pool, &src_db, &pool, &tgt_db).await?;
        assert!(after.iter().all(|d| d.kind != db::sync::DiffKind::Create && d.kind != db::sync::DiffKind::Alter));
        Ok(())
    }
    .await;

    let _ = db::run_sql(&pool, None, &format!("DROP DATABASE IF EXISTS `{src_db}`")).await;
    let _ = db::run_sql(&pool, None, &format!("DROP DATABASE IF EXISTS `{tgt_db}`")).await;
    result?;
    Ok(())
}
