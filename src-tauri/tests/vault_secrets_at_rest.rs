use std::path::PathBuf;

use nodepilot_lib::db::Database;
use nodepilot_lib::models::UpsertServerInput;
use nodepilot_lib::modules::database::UpsertDbConnectionInput;
use nodepilot_lib::modules::vault_ops::change_master_password;
use nodepilot_lib::vault::{create_verifier, derive_master_key, generate_salt, VaultState};

const SECRET: &str = "DB_PASSWORD=plaintext-marker-7f3a";

struct Fixture {
    path: PathBuf,
    db: Database,
    vault: VaultState,
    server_id: String,
}

fn fixture(name: &str) -> Fixture {
    let path = std::env::temp_dir().join(format!("hostdeck-{name}-{}.db", uuid::Uuid::new_v4()));
    let db = Database::open(&path).unwrap();
    let salt = generate_salt();
    let key = derive_master_key("old-password", &salt).unwrap();
    let (ct, nonce) = create_verifier(&key).unwrap();
    db.init_vault_meta(&salt, &ct, &nonce).unwrap();
    let server_id = db
        .upsert_server(
            &UpsertServerInput {
                id: None,
                name: "vps".into(),
                group_name: "Test".into(),
                tags: vec![],
                host: "127.0.0.1".into(),
                port: 22,
                username: "root".into(),
                auth_type: "password".into(),
                password: Some("ssh-secret".into()),
                private_key: None,
                passphrase: None,
                ssh_key_id: None,
                jump_server_id: None,
                cloudflare_tunnel: false,
                cloudflared_path: None,
                notes: String::new(),
            },
            &key,
        )
        .unwrap();
    let vault = VaultState::default();
    vault.set_key(key).unwrap();
    Fixture { path, db, vault, server_id }
}

/// Looks for the marker in the database file and its write-ahead log.
fn secret_on_disk(path: &PathBuf) -> bool {
    let wal = PathBuf::from(format!("{}-wal", path.display()));
    [path, &wal].iter().filter_map(|p| std::fs::read(p).ok()).any(|bytes| {
        bytes.windows(SECRET.len()).any(|w| w == SECRET.as_bytes())
    })
}

fn cleanup(path: PathBuf) {
    for suffix in ["", "-wal", "-shm"] {
        let _ = std::fs::remove_file(format!("{}{suffix}", path.display()));
    }
}

#[test]
fn changing_master_password_keeps_notes_db_passwords_and_snapshots_readable() {
    let f = fixture("rekey");
    let key = f.vault.get_key().unwrap();
    f.db.save_server_note(&f.server_id, "runbook", &key).unwrap();
    f.db.upsert_db_connection(
        &UpsertDbConnectionInput {
            id: None,
            server_id: f.server_id.clone(),
            name: "main".into(),
            engine: "postgres".into(),
            host: "127.0.0.1".into(),
            port: 5432,
            username: "app".into(),
            password: "db-secret".into(),
            database: "app".into(),
            docker_container: String::new(),
        },
        &key,
    )
    .unwrap();
    let backup_id =
        f.db.save_config_backup(&key, &f.server_id, "/app/.env", SECRET, "").unwrap().unwrap();

    change_master_password(&f.db, &f.vault, "old-password", "new-password").unwrap();

    let new_key = f.vault.get_key().unwrap();
    assert_ne!(*key, *new_key);
    assert_eq!(f.db.get_server_note(&f.server_id, &new_key).unwrap(), "runbook");
    let conns = f.db.list_db_connections(&f.server_id, &new_key).unwrap();
    assert_eq!(conns[0].password, "db-secret");
    assert_eq!(f.db.get_config_backup(&new_key, &backup_id).unwrap().content, SECRET);

    // A second change must work too.
    change_master_password(&f.db, &f.vault, "new-password", "third-password").unwrap();
    let third = f.vault.get_key().unwrap();
    assert_eq!(f.db.get_server_note(&f.server_id, &third).unwrap(), "runbook");

    let Fixture { path, db, .. } = f;
    drop(db);
    cleanup(path);
}

#[test]
fn snapshots_are_encrypted_on_disk_and_deduplicated() {
    let f = fixture("snapshot");
    let key = f.vault.get_key().unwrap();
    let save = |content: &str| {
        f.db.save_config_backup(&key, &f.server_id, "/app/.env", content, "").unwrap()
    };
    assert!(save(SECRET).is_some());
    assert!(save(SECRET).is_none(), "an unchanged file is not stored twice");
    assert!(save("other").is_some());
    assert!(!secret_on_disk(&f.path));

    let list = f.db.list_config_backups(&key, &f.server_id, None).unwrap();
    assert_eq!(list.len(), 2);
    assert_eq!(list[0].content, "other");
    assert_eq!(f.db.list_config_backups(&key, &f.server_id, Some("/none")).unwrap().len(), 0);

    let Fixture { path, db, .. } = f;
    drop(db);
    cleanup(path);
}

#[test]
fn legacy_plaintext_snapshots_are_encrypted_once() {
    let f = fixture("legacy");
    let key = f.vault.get_key().unwrap();
    {
        let raw = rusqlite::Connection::open(&f.path).unwrap();
        raw.execute(
            "INSERT INTO config_backups (id, server_id, remote_path, content, sha256, note, created_at)
             VALUES ('old', ?1, '/app/.env', ?2, 'hash', '', 1)",
            [f.server_id.as_str(), SECRET],
        )
        .unwrap();
    }
    assert!(secret_on_disk(&f.path));
    assert_eq!(f.db.get_config_backup(&key, "old").unwrap().content, SECRET);

    assert_eq!(f.db.encrypt_legacy_config_backups(&key).unwrap(), 1);
    assert_eq!(f.db.encrypt_legacy_config_backups(&key).unwrap(), 0);
    assert!(!secret_on_disk(&f.path));
    assert_eq!(f.db.get_config_backup(&key, "old").unwrap().content, SECRET);

    let Fixture { path, db, .. } = f;
    drop(db);
    cleanup(path);
}
