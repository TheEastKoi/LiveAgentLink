use std::{
    error::Error,
    fs,
    path::Path,
    sync::{Mutex, MutexGuard},
};

use rusqlite::{params, Connection};

use crate::domain::{AppSettings, LiveEventType, TriggerRule};

pub struct Repository {
    connection: Mutex<Connection>,
}

impl Repository {
    pub fn open(path: &Path) -> Result<Self, Box<dyn Error + Send + Sync>> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let connection = Connection::open(path)?;
        connection.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA busy_timeout = 5000;
             CREATE TABLE IF NOT EXISTS rules (
                 id TEXT PRIMARY KEY,
                 position INTEGER NOT NULL,
                 payload TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS settings (
                 key TEXT PRIMARY KEY,
                 payload TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS audience_records (
                 user_id TEXT PRIMARY KEY,
                 nickname TEXT NOT NULL DEFAULT '',
                 record_json TEXT NOT NULL,
                 updated_at INTEGER NOT NULL DEFAULT 0
             );
             CREATE INDEX IF NOT EXISTS idx_audience_updated ON audience_records(updated_at DESC);",
        )?;
        connection.execute_batch(
            "CREATE TABLE IF NOT EXISTS conversion_events (
                 id TEXT PRIMARY KEY,
                 action_kind TEXT NOT NULL,
                 action_label TEXT NOT NULL,
                 triggered_at INTEGER NOT NULL,
                 window_end_at INTEGER NOT NULL,
                 likes_delta INTEGER NOT NULL DEFAULT 0,
                 chats_delta INTEGER NOT NULL DEFAULT 0,
                 follows_delta INTEGER NOT NULL DEFAULT 0,
                 diamonds_delta INTEGER NOT NULL DEFAULT 0
             );
             CREATE INDEX IF NOT EXISTS idx_conversion_ts ON conversion_events(triggered_at DESC);",
        )?;
        let repository = Self {
            connection: Mutex::new(connection),
        };
        if repository.load_rules()?.is_empty() {
            repository.seed_rules()?;
        }
        Ok(repository)
    }

    pub fn load_rules(&self) -> Result<Vec<TriggerRule>, Box<dyn Error + Send + Sync>> {
        let connection = self.lock()?;
        let mut statement = connection.prepare("SELECT payload FROM rules ORDER BY position")?;
        let rules = statement
            .query_map([], |row| row.get::<_, String>(0))?
            .map(|row| Ok(serde_json::from_str(&row?)?))
            .collect::<Result<Vec<_>, Box<dyn Error + Send + Sync>>>()?;
        Ok(rules)
    }

    pub fn save_rule(&self, rule: &TriggerRule) -> Result<(), Box<dyn Error + Send + Sync>> {
        let payload = serde_json::to_string(rule)?;
        self.lock()?.execute(
            "INSERT OR REPLACE INTO rules (id, position, payload)
             VALUES (
                 ?1,
                 COALESCE(
                     (SELECT position FROM rules WHERE id = ?1),
                     (SELECT COALESCE(MAX(position) + 1, 0) FROM rules)
                 ),
                 ?2
             )",
            params![rule.id, payload],
        )?;
        Ok(())
    }

    pub fn delete_rule(&self, rule_id: &str) -> Result<(), Box<dyn Error + Send + Sync>> {
        self.lock()?
            .execute("DELETE FROM rules WHERE id = ?1", [rule_id])?;
        Ok(())
    }

    pub fn load_settings(&self) -> Result<AppSettings, Box<dyn Error + Send + Sync>> {
        let connection = self.lock()?;
        let payload = connection.query_row(
            "SELECT payload FROM settings WHERE key = 'app'",
            [],
            |row| row.get::<_, String>(0),
        );
        match payload {
            Ok(payload) => Ok(serde_json::from_str(&payload)?),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(AppSettings::default()),
            Err(error) => Err(error.into()),
        }
    }

    pub fn save_settings(
        &self,
        settings: &AppSettings,
    ) -> Result<(), Box<dyn Error + Send + Sync>> {
        let payload = serde_json::to_string(settings)?;
        self.lock()?.execute(
            "INSERT OR REPLACE INTO settings (key, payload) VALUES ('app', ?1)",
            [payload],
        )?;
        Ok(())
    }

    pub fn load_json_setting(
        &self,
        key: &str,
    ) -> Result<Option<serde_json::Value>, Box<dyn Error + Send + Sync>> {
        let connection = self.lock()?;
        let payload = connection.query_row(
            "SELECT payload FROM settings WHERE key = ?1",
            [key],
            |row| row.get::<_, String>(0),
        );
        match payload {
            Ok(payload) => Ok(Some(serde_json::from_str(&payload)?)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    pub fn save_json_setting(
        &self,
        key: &str,
        value: &serde_json::Value,
    ) -> Result<(), Box<dyn Error + Send + Sync>> {
        let payload = serde_json::to_string(value)?;
        self.lock()?.execute(
            "INSERT OR REPLACE INTO settings (key, payload) VALUES (?1, ?2)",
            params![key, payload],
        )?;
        Ok(())
    }

    pub fn delete_json_setting(&self, key: &str) -> Result<(), Box<dyn Error + Send + Sync>> {
        self.lock()?
            .execute("DELETE FROM settings WHERE key = ?1", [key])?;
        Ok(())
    }

    /// 读取全部规范化观众记录（user_id, record_json）
    pub fn load_audience_records(
        &self,
    ) -> Result<Vec<(String, String)>, Box<dyn Error + Send + Sync>> {
        let connection = self.lock()?;
        let mut statement = connection.prepare(
            "SELECT user_id, record_json FROM audience_records ORDER BY updated_at DESC",
        )?;
        let rows = statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// 单条观众记录写入（高并发事件下 O(1) 行更新，替代全量 JSON 覆写）
    pub fn upsert_audience_record(
        &self,
        user_id: &str,
        nickname: &str,
        record_json: &str,
        updated_at: i64,
    ) -> Result<(), Box<dyn Error + Send + Sync>> {
        self.lock()?.execute(
            "INSERT OR REPLACE INTO audience_records (user_id, nickname, record_json, updated_at)
             VALUES (?1, ?2, ?3, ?4)",
            params![user_id, nickname, record_json, updated_at],
        )?;
        Ok(())
    }

    /// 单事务批量写入观众记录（用于旧版 JSON 迁移）
    pub fn upsert_audience_batch(
        &self,
        rows: &[(String, String, String, i64)],
    ) -> Result<(), Box<dyn Error + Send + Sync>> {
        if rows.is_empty() {
            return Ok(());
        }
        let mut connection = self.lock()?;
        let tx = connection.transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT OR REPLACE INTO audience_records (user_id, nickname, record_json, updated_at)
                 VALUES (?1, ?2, ?3, ?4)",
            )?;
            for (user_id, nickname, record_json, updated_at) in rows {
                stmt.execute(params![user_id, nickname, record_json, updated_at])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// 按主键批量删除观众记录，返回受影响行数
    pub fn delete_audience_records(
        &self,
        user_ids: &[String],
    ) -> Result<usize, Box<dyn Error + Send + Sync>> {
        if user_ids.is_empty() {
            return Ok(0);
        }
        let mut connection = self.lock()?;
        let tx = connection.transaction()?;
        let mut removed = 0;
        {
            let mut stmt = tx.prepare("DELETE FROM audience_records WHERE user_id = ?1")?;
            for id in user_ids {
                removed += stmt.execute([id])?;
            }
        }
        tx.commit()?;
        Ok(removed)
    }

    pub fn clear_audience_records(&self) -> Result<(), Box<dyn Error + Send + Sync>> {
        self.lock()?.execute("DELETE FROM audience_records", [])?;
        Ok(())
    }

    pub fn bridge_token(&self) -> Result<String, Box<dyn Error + Send + Sync>> {
        if let Some(value) = self.load_json_setting("bridge_token")? {
            if let Some(token) = value.as_str() {
                if token.len() >= 32 {
                    return Ok(token.to_owned());
                }
            }
        }
        let token = format!("{}{}", uuid::Uuid::new_v4(), uuid::Uuid::new_v4()).replace('-', "");
        self.save_json_setting("bridge_token", &serde_json::Value::String(token.clone()))?;
        Ok(token)
    }

    fn seed_rules(&self) -> Result<(), Box<dyn Error + Send + Sync>> {
        let defaults = [
            TriggerRule {
                id: uuid::Uuid::new_v4().to_string(),
                name: "进场欢迎".to_owned(),
                enabled: true,
                event_type: LiveEventType::Enter,
                keyword: None,
                template: "欢迎 {nick} 来到直播间".to_owned(),
            },
            TriggerRule {
                id: uuid::Uuid::new_v4().to_string(),
                name: "礼物感谢".to_owned(),
                enabled: true,
                event_type: LiveEventType::Gift,
                keyword: None,
                template: "感谢 {nick} 送出的 {giftCount} 个 {giftName}".to_owned(),
            },
            TriggerRule {
                id: uuid::Uuid::new_v4().to_string(),
                name: "你好关键词回复".to_owned(),
                enabled: true,
                event_type: LiveEventType::Danmu,
                keyword: Some("你好|hello".to_owned()),
                template: "你好呀 {nick}，欢迎来到直播间".to_owned(),
            },
        ];
        for rule in defaults {
            self.save_rule(&rule)?;
        }
        Ok(())
    }

    pub fn insert_conversion_event(
        &self,
        rec: &crate::analytics::ConversionRecord,
    ) -> Result<(), Box<dyn Error + Send + Sync>> {
        self.lock()?.execute(
            "INSERT OR REPLACE INTO conversion_events (
                 id, action_kind, action_label, triggered_at, window_end_at,
                 likes_delta, chats_delta, follows_delta, diamonds_delta
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                rec.id,
                rec.action_kind,
                rec.action_label,
                rec.triggered_at,
                rec.window_end_at,
                rec.likes_delta,
                rec.chats_delta,
                rec.follows_delta,
                rec.diamonds_delta
            ],
        )?;
        Ok(())
    }

    pub fn list_conversion_events(
        &self,
        limit: usize,
    ) -> Result<Vec<crate::analytics::ConversionRecord>, Box<dyn Error + Send + Sync>> {
        let connection = self.lock()?;
        let mut stmt = connection.prepare(
            "SELECT id, action_kind, action_label, triggered_at, window_end_at,
                    likes_delta, chats_delta, follows_delta, diamonds_delta
             FROM conversion_events
             ORDER BY triggered_at DESC
             LIMIT ?1",
        )?;
        let rows = stmt
            .query_map([limit as i64], |row| {
                Ok(crate::analytics::ConversionRecord {
                    id: row.get(0)?,
                    action_kind: row.get(1)?,
                    action_label: row.get(2)?,
                    triggered_at: row.get(3)?,
                    window_end_at: row.get(4)?,
                    likes_delta: row.get(5)?,
                    chats_delta: row.get(6)?,
                    follows_delta: row.get(7)?,
                    diamonds_delta: row.get(8)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn clear_conversion_events(&self) -> Result<(), Box<dyn Error + Send + Sync>> {
        self.lock()?.execute("DELETE FROM conversion_events", [])?;
        Ok(())
    }

    fn lock(&self) -> Result<MutexGuard<'_, Connection>, Box<dyn Error + Send + Sync>> {
        self.connection
            .lock()
            .map_err(|error| format!("数据库锁不可用：{error}").into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_db(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!(
            "liveagentlink-{name}-{}-{}.db",
            std::process::id(),
            uuid::Uuid::new_v4()
        ))
    }

    #[test]
    fn audience_table_supports_upsert_batch_delete_and_clear() {
        let path = temp_db("audience");
        let repo = Repository::open(&path).expect("open repo");

        repo.upsert_audience_record("u1", "小明", r#"{"userId":"u1"}"#, 100)
            .expect("upsert 1");
        repo.upsert_audience_batch(&[
            (
                "u2".to_owned(),
                "小红".to_owned(),
                r#"{"userId":"u2"}"#.to_owned(),
                200,
            ),
            (
                "u3".to_owned(),
                "阿强".to_owned(),
                r#"{"userId":"u3"}"#.to_owned(),
                300,
            ),
        ])
        .expect("batch");

        let rows = repo.load_audience_records().expect("load");
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].0, "u3", "按 updated_at 降序读取");

        let removed = repo
            .delete_audience_records(&["u1".to_owned(), "u3".to_owned()])
            .expect("delete");
        assert_eq!(removed, 2);
        assert_eq!(
            repo.load_audience_records()
                .expect("load after delete")
                .len(),
            1
        );

        repo.clear_audience_records().expect("clear");
        assert!(repo
            .load_audience_records()
            .expect("load after clear")
            .is_empty());

        drop(repo);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn conversion_events_round_trip() {
        let path = temp_db("conv");
        let repo = Repository::open(&path).expect("open repo");
        let rec = crate::analytics::ConversionRecord {
            id: "c1".to_owned(),
            action_kind: "flame_burst".to_owned(),
            action_label: "紫焰觉醒".to_owned(),
            triggered_at: 1000,
            window_end_at: 61000,
            likes_delta: 8,
            chats_delta: 3,
            follows_delta: 1,
            diamonds_delta: 120,
        };
        repo.insert_conversion_event(&rec).unwrap();
        let rows = repo.list_conversion_events(10).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].diamonds_delta, 120);
        repo.clear_conversion_events().unwrap();
        assert!(repo.list_conversion_events(10).unwrap().is_empty());
        drop(repo);
        let _ = std::fs::remove_file(&path);
    }
}
