//! Turning MySQL values into JSON cells for the result grid.
//!
//! sqlx 0.9 keeps the wire type and the raw bytes of a value private, so dispatching happens
//! on the public type name (`TypeInfo::name`) and decoding goes through the `Decode` impls.

use bigdecimal::BigDecimal;
use chrono::{NaiveDate, NaiveDateTime};
use serde_json::{Value, json};
use sqlx::decode::Decode;
use sqlx::mysql::types::MySqlTime;
use sqlx::mysql::{MySql, MySqlValueRef};
use sqlx::{TypeInfo, ValueRef};

/// Integers beyond this magnitude are not exact as JavaScript numbers, so they cross the
/// IPC boundary as strings instead (BIGINT ids are commonly larger).
const JS_MAX_SAFE_INT: u64 = 9_007_199_254_740_991;

/// Leading bytes shown when previewing a binary value.
const BINARY_PREVIEW_BYTES: usize = 16;

/// Renders one value as a grid cell: `null`, a number, or display text.
pub fn cell_to_json(value: &MySqlValueRef<'_>) -> Value {
    if value.is_null() {
        return Value::Null;
    }

    let type_info = value.type_info();
    match type_info.name() {
        "BOOLEAN" | "TINYINT" | "SMALLINT" | "MEDIUMINT" | "INT" | "BIGINT" => {
            render_or_raw::<i64>(value, json_int)
        }
        "TINYINT UNSIGNED" | "SMALLINT UNSIGNED" | "MEDIUMINT UNSIGNED" | "INT UNSIGNED"
        | "BIGINT UNSIGNED" | "YEAR" | "BIT" => render_or_raw::<u64>(value, json_uint),
        "FLOAT" => render_or_raw::<f32>(value, |v| json_float(v as f64)),
        "DOUBLE" => render_or_raw::<f64>(value, json_float),
        // Sent as text, and wider than any fixed-width Rust decimal type: keep the exact digits.
        "DECIMAL" => render_or_raw::<BigDecimal>(value, |d| Value::String(d.to_string())),
        "DATE" => render_or_raw::<NaiveDate>(value, |d| Value::String(d.to_string())),
        // Decoded as wall-clock components on purpose. The session keeps the server time zone,
        // so this is exactly what the server itself would print for the value.
        "DATETIME" | "TIMESTAMP" => {
            render_or_raw::<NaiveDateTime>(value, |dt| Value::String(format_datetime(dt)))
        }
        // `NaiveTime` would reject negative and 24h+ values, `MySqlTime` covers the whole range.
        "TIME" => render_or_raw::<MySqlTime>(value, |t| Value::String(t.to_string())),
        "BINARY" | "VARBINARY" | "TINYBLOB" | "BLOB" | "MEDIUMBLOB" | "LONGBLOB" | "GEOMETRY"
        | "VECTOR" => render_or_raw::<Vec<u8>>(value, binary_cell),
        // CHAR, VARCHAR, ENUM, SET, the TEXT family, JSON and anything unrecognised.
        _ => render_or_raw::<String>(value, Value::String),
    }
}

/// Decodes the value as `T` and renders it; falls back to the raw bytes if the server sent
/// something the decoder for that type does not accept.
fn render_or_raw<T: for<'r> Decode<'r, MySql>>(
    value: &MySqlValueRef<'_>,
    render: impl FnOnce(T) -> Value,
) -> Value {
    match T::decode(value.clone()) {
        Ok(decoded) => render(decoded),
        Err(_) => render_raw(value),
    }
}

/// Last resort for a value: the bytes as text when they are valid UTF-8, a binary preview otherwise.
fn render_raw(value: &MySqlValueRef<'_>) -> Value {
    match <Vec<u8> as Decode<MySql>>::decode(value.clone()) {
        Ok(bytes) => match String::from_utf8(bytes) {
            Ok(text) => Value::String(text),
            Err(err) => Value::String(binary_preview(err.as_bytes())),
        },
        Err(_) => Value::String("<unreadable>".into()),
    }
}

fn json_int(v: i64) -> Value {
    if v.unsigned_abs() <= JS_MAX_SAFE_INT {
        json!(v)
    } else {
        Value::String(v.to_string())
    }
}

fn json_uint(v: u64) -> Value {
    if v <= JS_MAX_SAFE_INT {
        json!(v)
    } else {
        Value::String(v.to_string())
    }
}

fn json_float(v: f64) -> Value {
    if v.is_finite() {
        json!(v)
    } else {
        Value::String(v.to_string())
    }
}

/// `YYYY-MM-DD HH:MM:SS`, plus the fraction without trailing zeros when there is one.
pub(crate) fn format_datetime(dt: NaiveDateTime) -> String {
    let mut text = dt.format("%Y-%m-%d %H:%M:%S").to_string();
    let micros = dt.and_utc().timestamp_micros().rem_euclid(1_000_000);
    if micros > 0 {
        text.push('.');
        text.push_str(format!("{micros:06}").trim_end_matches('0'));
    }
    text
}

/// Columns using a binary collation (such as `utf8mb4_bin`) carry the protocol `BINARY` flag
/// even for `VARCHAR`/`TEXT`, which sqlx reports as `VARBINARY`/`BLOB`. Printable UTF-8 bytes are
/// therefore shown as text and only non-text bytes get a hex preview.
fn binary_cell(bytes: Vec<u8>) -> Value {
    if let Ok(text) = std::str::from_utf8(&bytes) {
        if !text.is_empty()
            && !text
                .chars()
                .any(|ch| ch.is_control() && !matches!(ch, '\t' | '\n' | '\r'))
        {
            return Value::String(text.to_owned());
        }
    }
    Value::String(binary_preview(&bytes))
}

fn binary_preview(bytes: &[u8]) -> String {
    let mut out = format!("[BLOB {}]", human_size(bytes.len()));
    let shown = &bytes[..bytes.len().min(BINARY_PREVIEW_BYTES)];
    if !shown.is_empty() {
        for byte in shown {
            out.push_str(&format!(" {byte:02X}"));
        }
        if shown.len() < bytes.len() {
            out.push_str(" ...");
        }
    }
    out
}

fn human_size(len: usize) -> String {
    let len = len as f64;
    if len < 1024.0 {
        format!("{len:.0} B")
    } else if len < 1024.0 * 1024.0 {
        format!("{:.1} KB", len / 1024.0)
    } else {
        format!("{:.1} MB", len / (1024.0 * 1024.0))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ints_within_safe_range_stay_numbers() {
        assert_eq!(json_int(42), json!(42));
        assert_eq!(json_int(-42), json!(-42));
        assert_eq!(
            json_int(-(JS_MAX_SAFE_INT as i64)),
            json!(-9_007_199_254_740_991i64)
        );
        assert_eq!(json_uint(JS_MAX_SAFE_INT), json!(9_007_199_254_740_991u64));
    }

    #[test]
    fn ints_beyond_safe_range_become_strings() {
        assert_eq!(
            json_int(JS_MAX_SAFE_INT as i64 + 1),
            json!("9007199254740992")
        );
        assert_eq!(json_int(i64::MIN), json!("-9223372036854775808"));
        assert_eq!(json_uint(JS_MAX_SAFE_INT + 1), json!("9007199254740992"));
        assert_eq!(json_uint(u64::MAX), json!("18446744073709551615"));
    }

    #[test]
    fn non_finite_floats_become_strings() {
        assert_eq!(json_float(1.5), json!(1.5));
        assert_eq!(json_float(0.0), json!(0.0));
        assert_eq!(json_float(f64::NAN), json!("NaN"));
        assert_eq!(json_float(f64::INFINITY), json!("inf"));
    }

    #[test]
    fn datetime_fraction_loses_only_trailing_zeros() {
        let with_fraction =
            NaiveDateTime::parse_from_str("2024-01-02 03:04:05.120000", "%Y-%m-%d %H:%M:%S%.f")
                .unwrap();
        assert_eq!(format_datetime(with_fraction), "2024-01-02 03:04:05.12");

        let whole =
            NaiveDateTime::parse_from_str("2024-01-02 03:04:05", "%Y-%m-%d %H:%M:%S%.f").unwrap();
        assert_eq!(format_datetime(whole), "2024-01-02 03:04:05");
    }

    #[test]
    fn binary_preview_shows_size_and_leading_bytes() {
        assert_eq!(binary_preview(b"hi"), "[BLOB 2 B] 68 69");
        assert_eq!(binary_preview(b""), "[BLOB 0 B]");

        let long = vec![0xAB; 40];
        assert_eq!(
            binary_preview(&long),
            format!("[BLOB 40 B] {} ...", vec!["AB"; 16].join(" "))
        );
    }

    #[test]
    fn utf8_text_flagged_binary_renders_as_text() {
        assert_eq!(binary_cell("代码生成".as_bytes().to_vec()), json!("代码生成"));
        assert_eq!(binary_cell(b"varchar".to_vec()), json!("varchar"));
        assert_eq!(binary_cell(vec![0xDE, 0xAD, 0xBE, 0xEF]), json!("[BLOB 4 B] DE AD BE EF"));
        assert_eq!(binary_cell(vec![b'a', 0, b'b']), json!("[BLOB 3 B] 61 00 62"));
    }

    #[test]
    fn human_size_picks_a_unit() {
        assert_eq!(human_size(999), "999 B");
        assert_eq!(human_size(1536), "1.5 KB");
        assert_eq!(human_size(5 * 1024 * 1024), "5.0 MB");
    }
}
