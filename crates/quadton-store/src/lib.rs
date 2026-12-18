//! SQLite local store for the Quadton desktop shell.
//! Private tabs are never written to this store by the desktop core.

use std::fmt;
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Debug)]
pub enum StoreError {
    Sqlite(rusqlite::Error),
    Validation(String),
}

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            StoreError::Sqlite(err) => write!(f, "SQLite error: {err}"),
            StoreError::Validation(message) => write!(f, "{message}"),
        }
    }
}

impl std::error::Error for StoreError {}

impl From<rusqlite::Error> for StoreError {
    fn from(value: rusqlite::Error) -> Self {
        StoreError::Sqlite(value)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub theme: String,
    pub save_history: bool,
    pub homepage: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "system".into(),
            save_history: true,
            homepage: "quadton://newtab".into(),
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPatch {
    pub theme: Option<String>,
    pub save_history: Option<bool>,
    pub homepage: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: i64,
    pub url: String,
    pub title: String,
    pub visited_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkEntry {
    pub id: i64,
    pub url: String,
    pub title: String,
    pub created_at: i64,
}

pub struct Store {
    conn: Connection,
}

fn validate_text(value: &str, field: &str, max_len: usize) -> Result<String, StoreError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(StoreError::Validation(format!("{field} must not be empty.")));
    }
    if trimmed.chars().count() > max_len {
        return Err(StoreError::Validation(format!(
            "{field} must be {max_len} characters or fewer."
        )));
    }
    Ok(trimmed.to_string())
}

fn like_pattern(query: &str) -> String {
    let escaped = query
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{escaped}%")
}

impl Store {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, StoreError> {
        let conn = Connection::open(path)?;
        let store = Self { conn };
        store.migrate()?;
        Ok(store)
    }

    pub fn open_in_memory() -> Result<Self, StoreError> {
        let conn = Connection::open_in_memory()?;
        let store = Self { conn };
        store.migrate()?;
        Ok(store)
    }

    fn migrate(&self) -> Result<(), StoreError> {
        self.conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                url TEXT NOT NULL,
                title TEXT NOT NULL,
                visited_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_history_visited ON history(visited_at DESC, id DESC);
            CREATE TABLE IF NOT EXISTS bookmarks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                url TEXT NOT NULL UNIQUE,
                title TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_bookmarks_created ON bookmarks(created_at DESC, id DESC);
            PRAGMA user_version = 1;",
        )?;
        Ok(())
    }

    fn get_setting(&self, key: &str) -> Result<Option<String>, StoreError> {
        let value = self
            .conn
            .query_row("SELECT value FROM settings WHERE key = ?1", params![key], |row| {
                row.get::<_, String>(0)
            })
            .optional()?;
        Ok(value)
    }

    fn set_setting(&self, key: &str, value: &str) -> Result<(), StoreError> {
        self.conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn settings(&self) -> Result<Settings, StoreError> {
        let defaults = Settings::default();
        let theme = self.get_setting("theme")?.unwrap_or(defaults.theme);
        let save_history = self
            .get_setting("save_history")?
            .map(|raw| raw != "false" && raw != "0")
            .unwrap_or(defaults.save_history);
        let homepage = self.get_setting("homepage")?.unwrap_or(defaults.homepage);
        Ok(Settings {
            theme,
            save_history,
            homepage,
        })
    }

    pub fn update_settings(&self, patch: SettingsPatch) -> Result<Settings, StoreError> {
        let mut current = self.settings()?;
        if let Some(theme) = patch.theme {
            let theme = theme.trim().to_ascii_lowercase();
            if !matches!(theme.as_str(), "system" | "light" | "dark") {
                return Err(StoreError::Validation(
                    "theme must be system, light or dark.".into(),
                ));
            }
            if theme != current.theme {
                self.set_setting("theme", &theme)?;
                current.theme = theme;
            }
        }
        if let Some(save_history) = patch.save_history {
            if save_history != current.save_history {
                self.set_setting("save_history", if save_history { "true" } else { "false" })?;
                current.save_history = save_history;
            }
        }
        if let Some(homepage) = patch.homepage {
            let homepage = homepage.trim().to_string();
            if homepage.chars().count() > 500 {
                return Err(StoreError::Validation(
                    "homepage must be 500 characters or fewer.".into(),
                ));
            }
            if homepage != current.homepage {
                self.set_setting("homepage", &homepage)?;
                current.homepage = homepage;
            }
        }
        Ok(current)
    }

    pub fn add_history(&self, url: &str, title: &str, visited_at: i64) -> Result<HistoryEntry, StoreError> {
        let url = validate_text(url, "url", 2048)?;
        let title = if title.trim().is_empty() {
            url.clone()
        } else {
            title.trim().chars().take(300).collect::<String>()
        };
        self.conn.execute(
            "INSERT INTO history (url, title, visited_at) VALUES (?1, ?2, ?3)",
            params![url, title, visited_at],
        )?;
        let id = self.conn.last_insert_rowid();
        Ok(HistoryEntry {
            id,
            url,
            title,
            visited_at,
        })
    }

    pub fn list_history(&self, query: &str, limit: usize) -> Result<Vec<HistoryEntry>, StoreError> {
        let limit = limit.clamp(1, 500) as i64;
        let trimmed = query.trim();
        let mut out = Vec::new();
        if trimmed.is_empty() {
            let mut stmt = self.conn.prepare(
                "SELECT id, url, title, visited_at FROM history
                 ORDER BY visited_at DESC, id DESC LIMIT ?1",
            )?;
            let rows = stmt.query_map(params![limit], |row| {
                Ok(HistoryEntry {
                    id: row.get(0)?,
                    url: row.get(1)?,
                    title: row.get(2)?,
                    visited_at: row.get(3)?,
                })
            })?;
            for row in rows {
                out.push(row?);
            }
        } else {
            let pattern = like_pattern(trimmed);
            let mut stmt = self.conn.prepare(
                "SELECT id, url, title, visited_at FROM history
                 WHERE url LIKE ?1 ESCAPE '\\' OR title LIKE ?1 ESCAPE '\\'
                 ORDER BY visited_at DESC, id DESC LIMIT ?2",
            )?;
            let rows = stmt.query_map(params![pattern, limit], |row| {
                Ok(HistoryEntry {
                    id: row.get(0)?,
                    url: row.get(1)?,
                    title: row.get(2)?,
                    visited_at: row.get(3)?,
                })
            })?;
            for row in rows {
                out.push(row?);
            }
        }
        Ok(out)
    }

    pub fn delete_history(&self, id: i64) -> Result<bool, StoreError> {
        let changed = self
            .conn
            .execute("DELETE FROM history WHERE id = ?1", params![id])?;
        Ok(changed > 0)
    }

    pub fn clear_history(&self) -> Result<usize, StoreError> {
        let changed = self.conn.execute("DELETE FROM history", [])?;
        Ok(changed)
    }

    pub fn add_bookmark(&self, url: &str, title: &str, created_at: i64) -> Result<BookmarkEntry, StoreError> {
        let url = validate_text(url, "url", 2048)?;
        let title = if title.trim().is_empty() {
            url.clone()
        } else {
            title.trim().chars().take(300).collect::<String>()
        };
        self.conn.execute(
            "INSERT INTO bookmarks (url, title, created_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(url) DO UPDATE SET title = excluded.title",
            params![url, title, created_at],
        )?;
        let entry = self
            .conn
            .query_row(
                "SELECT id, url, title, created_at FROM bookmarks WHERE url = ?1",
                params![url],
                |row| {
                    Ok(BookmarkEntry {
                        id: row.get(0)?,
                        url: row.get(1)?,
                        title: row.get(2)?,
                        created_at: row.get(3)?,
                    })
                },
            )
            .optional()?
            .ok_or_else(|| StoreError::Validation("Bookmark could not be saved.".into()))?;
        Ok(entry)
    }

    pub fn list_bookmarks(&self, query: &str) -> Result<Vec<BookmarkEntry>, StoreError> {
        let trimmed = query.trim();
        let mut out = Vec::new();
        if trimmed.is_empty() {
            let mut stmt = self.conn.prepare(
                "SELECT id, url, title, created_at FROM bookmarks
                 ORDER BY created_at DESC, id DESC",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok(BookmarkEntry {
                    id: row.get(0)?,
                    url: row.get(1)?,
                    title: row.get(2)?,
                    created_at: row.get(3)?,
                })
            })?;
            for row in rows {
                out.push(row?);
            }
        } else {
            let pattern = like_pattern(trimmed);
            let mut stmt = self.conn.prepare(
                "SELECT id, url, title, created_at FROM bookmarks
                 WHERE url LIKE ?1 ESCAPE '\\' OR title LIKE ?1 ESCAPE '\\'
                 ORDER BY created_at DESC, id DESC",
            )?;
            let rows = stmt.query_map(params![pattern], |row| {
                Ok(BookmarkEntry {
                    id: row.get(0)?,
                    url: row.get(1)?,
                    title: row.get(2)?,
                    created_at: row.get(3)?,
                })
            })?;
            for row in rows {
                out.push(row?);
            }
        }
        Ok(out)
    }

    pub fn remove_bookmark(&self, id: i64) -> Result<bool, StoreError> {
        let changed = self
            .conn
            .execute("DELETE FROM bookmarks WHERE id = ?1", params![id])?;
        Ok(changed > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_default_and_update_with_validation() {
        let store = Store::open_in_memory().unwrap();
        assert_eq!(store.settings().unwrap(), Settings::default());
        let updated = store
            .update_settings(SettingsPatch {
                theme: Some("dark".into()),
                save_history: Some(false),
                homepage: Some(" https://example.com/ ".into()),
            })
            .unwrap();
        assert_eq!(updated.theme, "dark");
        assert!(!updated.save_history);
        assert_eq!(updated.homepage, "https://example.com/");
        assert_eq!(store.settings().unwrap(), updated);
        let bad = store.update_settings(SettingsPatch {
            theme: Some("neon".into()),
            ..SettingsPatch::default()
        });
        assert!(bad.is_err());
    }

    #[test]
    fn history_round_trip_search_and_clear() {
        let store = Store::open_in_memory().unwrap();
        let first = store
            .add_history("https://example.com/", "Example Domain", 1000)
            .unwrap();
        let second = store
            .add_history("https://www.debian.org/", "Debian", 2000)
            .unwrap();
        store.add_history("https://docs.rs/", "Rust docs", 3000).unwrap();
        let all = store.list_history("", 50).unwrap();
        assert_eq!(all.len(), 3);
        assert_eq!(all[0].url, "https://docs.rs/");
        assert_eq!(all[1], second);
        let search = store.list_history("example", 50).unwrap();
        assert_eq!(search, vec![first.clone()]);
        assert!(store.list_history("100%", 50).unwrap().is_empty());
        assert!(store.delete_history(first.id).unwrap());
        assert!(!store.delete_history(first.id).unwrap());
        assert_eq!(store.clear_history().unwrap(), 2);
        assert!(store.list_history("", 50).unwrap().is_empty());
    }

    #[test]
    fn bookmarks_upsert_search_and_remove() {
        let store = Store::open_in_memory().unwrap();
        let first = store
            .add_bookmark("https://example.com/", "Example", 100)
            .unwrap();
        let again = store
            .add_bookmark("https://example.com/", "Example Updated", 200)
            .unwrap();
        assert_eq!(first.id, again.id);
        assert_eq!(again.title, "Example Updated");
        assert_eq!(again.created_at, 100);
        let second = store.add_bookmark("https://rust-lang.org/", "Rust", 300).unwrap();
        assert_eq!(store.list_bookmarks("").unwrap().len(), 2);
        assert_eq!(store.list_bookmarks("rust").unwrap(), vec![second.clone()]);
        assert!(store.remove_bookmark(second.id).unwrap());
        assert!(!store.remove_bookmark(second.id).unwrap());
        assert_eq!(store.list_bookmarks("").unwrap().len(), 1);
    }

    #[test]
    fn persists_across_reopen() {
        let path = std::env::temp_dir().join(format!(
            "quadton-store-test-{}-{}.sqlite",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        {
            let store = Store::open(&path).unwrap();
            store
                .update_settings(SettingsPatch {
                    theme: Some("light".into()),
                    ..SettingsPatch::default()
                })
                .unwrap();
            store.add_bookmark("https://example.com/", "Example", 42).unwrap();
        }
        {
            let store = Store::open(&path).unwrap();
            assert_eq!(store.settings().unwrap().theme, "light");
            assert_eq!(store.list_bookmarks("").unwrap().len(), 1);
        }
        let _ = std::fs::remove_file(&path);
    }
}
