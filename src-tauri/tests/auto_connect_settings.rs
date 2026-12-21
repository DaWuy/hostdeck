use std::path::Path;

use nodepilot_lib::db::Database;
use nodepilot_lib::modules::vault_ops::AppSettings;

#[test]
fn auto_connect_defaults_off_and_round_trips_without_changing_other_preferences() {
    let db = Database::open(Path::new(":memory:")).unwrap();
    assert!(!db.get_app_settings().unwrap().auto_connect_on_unlock);
    let mut settings = AppSettings::default();
    settings.auto_connect_on_unlock = true;
    settings.auto_lock_mins = 30;
    let saved = db.save_app_settings(&settings).unwrap();
    assert!(saved.auto_connect_on_unlock);
    let loaded = db.get_app_settings().unwrap();
    assert!(loaded.auto_connect_on_unlock);
    assert_eq!(loaded.auto_lock_mins, 30);
    settings.auto_connect_on_unlock = false;
    db.save_app_settings(&settings).unwrap();
    assert!(!db.get_app_settings().unwrap().auto_connect_on_unlock);
}

#[test]
fn existing_database_and_older_settings_payloads_default_off() {
    let old_payload = serde_json::json!({
        "autoLockMins": 15, "defaultMonitorIntervalSecs": 3, "terminalFontSize": 13,
        "defaultSshTimeoutSecs": 15, "confirmDangerousCommands": true
    });
    let settings: AppSettings = serde_json::from_value(old_payload).unwrap();
    assert!(!settings.auto_connect_on_unlock);

    let path =
        std::env::temp_dir().join(format!("hostdeck-auto-connect-{}.db", uuid::Uuid::new_v4()));
    {
        let db = Database::open(&path).unwrap();
        db.save_app_settings(&settings).unwrap();
    }
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch("ALTER TABLE app_settings DROP COLUMN auto_connect_on_unlock;")
            .unwrap();
    }
    for _ in 0..2 {
        let db = Database::open(&path).unwrap();
        assert!(!db.get_app_settings().unwrap().auto_connect_on_unlock);
    }
    std::fs::remove_file(path).unwrap();
}
