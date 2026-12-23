use std::fmt::{self, Display, Formatter};

use serde::Serialize;

/// Error returned to the frontend across the Tauri command boundary.
/// `code` is the database error code (e.g. "1064") when the server reported one.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbError {
    pub message: String,
    pub code: Option<String>,
}

impl DbError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: None,
        }
    }
}

impl Display for DbError {
    fn fmt(&self, f: &mut Formatter<'_>) -> fmt::Result {
        match &self.code {
            Some(code) => write!(f, "[{code}] {}", self.message),
            None => f.write_str(&self.message),
        }
    }
}

impl std::error::Error for DbError {}

impl From<sqlx::Error> for DbError {
    fn from(err: sqlx::Error) -> Self {
        match &err {
            sqlx::Error::Database(db) => Self {
                message: db.message().to_string(),
                code: db.code().map(|code| code.into_owned()),
            },
            other => Self::new(other.to_string()),
        }
    }
}
