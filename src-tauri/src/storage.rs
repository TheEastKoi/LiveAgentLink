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
             CREATE TABLE IF NOT EXISTS rules (
                 id TEXT PRIMARY KEY,
                 position INTEGER NOT NULL,
                 payload TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS settings (
                 key TEXT PRIMARY KEY,
                 payload TEXT NOT NULL
             );",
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

    fn lock(&self) -> Result<MutexGuard<'_, Connection>, Box<dyn Error + Send + Sync>> {
        self.connection
            .lock()
            .map_err(|error| format!("数据库锁不可用：{error}").into())
    }
}
