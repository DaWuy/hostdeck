use std::collections::HashMap;
use std::path::Path;

use nodepilot_lib::db::Database;
use nodepilot_lib::models::UpsertServerInput;
use nodepilot_lib::modules::vault_ops::PortableVaultPayload;

fn server_input() -> UpsertServerInput {
    serde_json::from_value(serde_json::json!({
        "name": "Cloudflare VPS", "groupName": "Test", "tags": [],
        "host": "ssh.example.com", "port": 22, "username": "root",
        "authType": "password", "password": "test-password",
        "cloudflareTunnel": true, "cloudflaredPath": "C:\\Tools With Spaces\\cloudflared.exe",
        "notes": ""
    }))
    .unwrap()
}

#[test]
fn cloudflare_settings_survive_create_edit_and_vault_transfer() {
    let db = Database::open(Path::new(":memory:")).unwrap();
    let key = [42; 32];
    let mut input = server_input();
    let id = db.upsert_server(&input, &key).unwrap();
    let secrets = db.get_server_secrets(&id).unwrap();
    assert!(secrets.cloudflare_tunnel);
    assert_eq!(secrets.cloudflared_path, input.cloudflared_path);
    let listed = db.list_servers(&HashMap::new()).unwrap();
    assert!(listed[0].cloudflare_tunnel);
    assert_eq!(listed[0].cloudflared_path, input.cloudflared_path);

    let payload = db.export_vault_payload(&key).unwrap();
    let encoded = serde_json::to_string(&payload).unwrap();
    let payload: PortableVaultPayload = serde_json::from_str(&encoded).unwrap();
    let restored = Database::open(Path::new(":memory:")).unwrap();
    restored.import_vault_payload(&payload, &key).unwrap();
    let restored_server = restored.get_server_secrets(&id).unwrap();
    assert!(restored_server.cloudflare_tunnel);
    // The path names a program to run, so it is never taken from an imported file.
    assert_eq!(restored_server.cloudflared_path, None);

    input.id = Some(id.clone());
    input.cloudflare_tunnel = false;
    input.cloudflared_path = None;
    db.upsert_server(&input, &key).unwrap();
    assert!(!db.get_server_secrets(&id).unwrap().cloudflare_tunnel);

    // Importing over an existing row must update the transport, too.
    db.import_vault_payload(&payload, &key).unwrap();
    assert!(db.get_server_secrets(&id).unwrap().cloudflare_tunnel);
}

#[test]
fn older_vaults_and_inputs_default_to_direct_ssh() {
    let mut old_input = serde_json::to_value(serde_json::json!({
        "name": "Old VPS", "groupName": "Test", "tags": [],
        "host": "127.0.0.1", "port": 22, "username": "root",
        "authType": "password", "password": "test-password", "notes": ""
    }))
    .unwrap();
    let input: UpsertServerInput = serde_json::from_value(old_input.take()).unwrap();
    assert!(!input.cloudflare_tunnel);
    let db = Database::open(Path::new(":memory:")).unwrap();
    db.upsert_server(&input, &[42; 32]).unwrap();
    let mut payload = serde_json::to_value(db.export_vault_payload(&[42; 32]).unwrap()).unwrap();
    for server in payload["servers"].as_array_mut().unwrap() {
        let server = server.as_object_mut().unwrap();
        server.remove("cloudflareTunnel");
        server.remove("cloudflaredPath");
    }
    let payload: PortableVaultPayload = serde_json::from_value(payload).unwrap();
    assert!(!payload.servers[0].cloudflare_tunnel);
    assert!(payload.servers[0].cloudflared_path.is_none());
}

#[test]
fn migrates_existing_database_without_changing_direct_connections() {
    let path =
        std::env::temp_dir().join(format!("hostdeck-cloudflare-{}.db", uuid::Uuid::new_v4()));
    let key = [42; 32];
    let id;
    {
        let db = Database::open(&path).unwrap();
        let mut input = server_input();
        input.cloudflare_tunnel = false;
        input.cloudflared_path = None;
        id = db.upsert_server(&input, &key).unwrap();
    }
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch("ALTER TABLE servers DROP COLUMN cloudflare_tunnel; ALTER TABLE servers DROP COLUMN cloudflared_path;").unwrap();
    }
    for _ in 0..2 {
        let db = Database::open(&path).unwrap();
        let server = db.get_server_secrets(&id).unwrap();
        assert!(!server.cloudflare_tunnel);
        assert!(server.cloudflared_path.is_none());
        assert_eq!(server.host, "ssh.example.com");
    }
    std::fs::remove_file(path).unwrap();
}

#[test]
fn rejects_conflicting_cloudflare_and_jump_host_settings() {
    let db = Database::open(Path::new(":memory:")).unwrap();
    let mut input = server_input();
    input.jump_server_id = Some("jump-host".into());
    assert!(db.upsert_server(&input, &[42; 32]).is_err());
    assert!(db.list_servers(&HashMap::new()).unwrap().is_empty());
}

#[test]
fn replacing_private_key_clears_old_passphrase_but_metadata_edits_keep_it() {
    let db = Database::open(Path::new(":memory:")).unwrap();
    let key = [42; 32];
    let mut input = server_input();
    input.auth_type = "key".into();
    input.password = None;
    input.private_key = Some(include_str!("fixtures/id_rsa_3072_enc.ppk").into());
    input.passphrase = Some("123".into());
    let id = db.upsert_server(&input, &key).unwrap();
    input.id = Some(id.clone());
    input.private_key = None;
    input.passphrase = None;
    input.name = "Renamed".into();
    db.upsert_server(&input, &key).unwrap();
    assert!(db.get_server_secrets(&id).unwrap().passphrase_ct.is_some());
    input.private_key = Some(include_str!("fixtures/id_rsa_3072.ppk").into());
    db.upsert_server(&input, &key).unwrap();
    let updated = db.get_server_secrets(&id).unwrap();
    assert!(updated.passphrase_ct.is_none());
    assert!(updated.passphrase_nonce.is_none());
}
