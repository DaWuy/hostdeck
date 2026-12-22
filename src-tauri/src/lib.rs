pub mod commands;
pub mod db;
pub mod error;
pub mod mock_vps;
pub mod models;
pub mod modules;
pub mod monitor;
pub mod ssh;
pub mod vault;

use std::sync::Arc;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager};

use crate::db::Database;
use crate::mock_vps::DemoVpsManager;
use crate::modules::mcp_server::McpLocalServer;
use crate::modules::safe_mode::{SafeMode, SAFE_MODE_MESSAGE};
use crate::monitor::MonitorCache;
use crate::ssh::pool::SshPool;
use crate::ssh::terminal::TerminalManager;
use crate::ssh::tunnel::TunnelManager;
use crate::vault::VaultState;

pub struct AppState {
    pub db: Arc<Database>,
    pub vault: Arc<VaultState>,
    pub ssh_pool: Arc<SshPool>,
    pub terminals: TerminalManager,
    pub tunnels: Arc<TunnelManager>,
    pub monitor: Arc<MonitorCache>,
    pub demo_vps: DemoVpsManager,
    pub mcp_server: McpLocalServer,
    pub safe_mode: SafeMode,
}

type IpcHandler = Box<dyn Fn(tauri::ipc::Invoke) -> bool + Send + Sync>;

/// Rejects server-changing commands while Safe Mode is on, before they reach their handler.
fn guard_safe_mode(handler: IpcHandler) -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync {
    move |invoke| {
        let blocked = invoke
            .message
            .webview()
            .try_state::<AppState>()
            .is_some_and(|st| st.safe_mode.blocks(invoke.message.command()));
        if blocked {
            invoke.resolver.reject(SAFE_MODE_MESSAGE);
            return true;
        }
        handler(invoke)
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Must be the first plugin: a second launch (e.g. the shortcut clicked while the
        // window is hidden in the tray) exits at once and brings the running window back.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("Failed to resolve Tauri app_data_dir");
            let db_path = data_dir.join("nodepilot.db");
            let db = Database::open(&db_path).expect("Failed to initialize Hostdeck SQLite DB");
            let safe_mode = SafeMode::default();
            let mcp_server = McpLocalServer::with_safe_mode(safe_mode.clone());
            mcp_server.set_app_handle(app.handle().clone());

            // my-edition: lost SSH connections come back on their own (ssh/reconnect.rs)
            let db = Arc::new(db);
            let vault = Arc::new(VaultState::default());
            let ssh_pool = Arc::new(SshPool::new_locked());
            let events = app.handle().clone();
            ssh_pool.enable_auto_reconnect(Arc::clone(&db), Arc::clone(&vault), move |ev| {
                let _ = events.emit("ssh:reconnect", ev);
            });
            tauri::async_runtime::spawn(ssh::reconnect::supervise(Arc::clone(&ssh_pool)));

            app.manage(AppState {
                db,
                vault,
                ssh_pool,
                terminals: TerminalManager::default(),
                tunnels: Arc::new(TunnelManager::default()),
                monitor: Arc::new(MonitorCache::default()),
                demo_vps: DemoVpsManager::default(),
                mcp_server,
                safe_mode,
            });

            // Native System Tray (keeps MCP Server & SSH Tunnels alive in background)
            if let Ok(show_item) = MenuItem::with_id(app, "tray_show", "Mở Hostdeck", true, None::<&str>) {
                if let Ok(quit_item) = MenuItem::with_id(app, "tray_quit", "Thoát Hostdeck", true, None::<&str>) {
                    if let Ok(menu) = Menu::with_items(app, &[&show_item, &quit_item]) {
                        let mut builder = TrayIconBuilder::with_id("hostdeck-tray")
                            .tooltip("Hostdeck — Linux VPS & MCP")
                            .menu(&menu)
                            .show_menu_on_left_click(false)
                            .on_menu_event(|app_handle, event| match event.id.as_ref() {
                                "tray_show" => {
                                    if let Some(win) = app_handle.get_webview_window("main") {
                                        let _ = win.unminimize();
                                        let _ = win.show();
                                        let _ = win.set_focus();
                                    }
                                }
                                "tray_quit" => {
                                    app_handle.exit(0);
                                }
                                _ => {}
                            })
                            .on_tray_icon_event(|tray, event| {
                                if let TrayIconEvent::Click {
                                    button: MouseButton::Left,
                                    button_state: MouseButtonState::Up,
                                    ..
                                } = event
                                {
                                    let app_handle = tray.app_handle();
                                    if let Some(win) = app_handle.get_webview_window("main") {
                                        let _ = win.unminimize();
                                        let _ = win.show();
                                        let _ = win.set_focus();
                                    }
                                }
                            });
                        if let Some(icon) = app.default_window_icon() {
                            builder = builder.icon(icon.clone());
                        }
                        let _ = builder.build(app);
                    }
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let minimize = window
                    .try_state::<AppState>()
                    .and_then(|st| st.db.get_app_settings().ok())
                    .map(|s| s.minimize_to_tray)
                    .unwrap_or(false);
                if minimize {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(guard_safe_mode(Box::new(tauri::generate_handler![
            commands::safe_mode_set,
            commands::vault_status,
            commands::vault_setup,
            commands::vault_unlock,
            commands::vault_lock,
            commands::list_servers,
            commands::upsert_server,
            commands::delete_server,
            commands::test_connection,
            commands::connect_server,
            commands::disconnect_server,
            commands::list_ssh_keys,
            commands::generate_ssh_key,
            commands::import_ssh_key,
            commands::delete_ssh_key,
            commands::collect_server_metrics,
            commands::get_metric_history,
            commands::exec_quick_command,
            commands::terminal_open,
            commands::terminal_write,
            commands::terminal_resize,
            commands::terminal_close,
            commands::sftp_list_dir,
            commands::sftp_read_file,
            commands::sftp_read_file_base64,
            commands::sftp_write_file,
            commands::sftp_mkdir,
            commands::sftp_rename,
            commands::sftp_delete,
            commands::sftp_chmod,
            commands::sftp_upload_file,
            commands::sftp_upload_path,
            commands::sftp_download_file,
            commands::list_config_backups,
            commands::restore_config_backup,
            commands::list_snippets,
            commands::upsert_snippet,
            commands::delete_snippet,
            commands::list_audit_logs,
            commands::demo_vps_status,
            commands::start_demo_vps,
            commands::stop_demo_vps,
            // Phase 2
            commands::systemd_list_services,
            commands::systemd_control_service,
            commands::systemd_get_unit_file,
            commands::logs_query_journal,
            commands::logs_tail_file,
            commands::network_list_ports,
            commands::security_ufw_status,
            commands::security_ufw_set_enabled,
            commands::security_ufw_add_rule,
            commands::security_ufw_delete_rule,
            commands::security_ufw_confirm_keep,
            commands::security_fail2ban_status,
            commands::security_fail2ban_action,
            commands::security_run_audit,
            commands::maint_list_cron,
            commands::maint_save_cron,
            commands::maint_run_cron_now,
            commands::maint_list_packages,
            commands::maint_upgrade_packages,
            commands::maint_disk_usage,
            commands::maint_get_info,
            commands::maint_set_hostname,
            commands::maint_set_timezone,
            commands::maint_create_swap,
            // Phase 3
            commands::docker_overview,
            commands::docker_container_action,
            commands::docker_container_logs,
            commands::docker_pull_image,
            commands::docker_remove_image,
            commands::docker_prune_system,
            commands::docker_deploy_compose,
            commands::docker_compose_action,
            commands::proxy_overview,
            commands::proxy_save_site,
            commands::proxy_toggle_site,
            commands::proxy_delete_site,
            commands::proxy_test_reload,
            commands::proxy_issue_ssl,
            commands::proxy_renew_ssl,
            commands::cf_tunnel_overview,
            commands::cf_tunnel_install_binary,
            commands::cf_tunnel_setup_token,
            commands::cf_tunnel_control,
            commands::cf_tunnel_save_config,
            commands::cf_tunnel_logs,
            commands::backup_list_jobs,
            commands::backup_upsert_job,
            commands::backup_delete_job,
            commands::backup_run_job,
            commands::backup_list_runs,
            commands::backup_restore_run,
            commands::fleet_batch_exec,
            // Phase 4
            commands::alerts_list_channels,
            commands::alerts_upsert_channel,
            commands::alerts_delete_channel,
            commands::alerts_test_channel,
            commands::alerts_list_rules,
            commands::alerts_upsert_rule,
            commands::alerts_delete_rule,
            commands::alerts_list_events,
            commands::diag_run_benchmark,
            commands::diag_run_network_tool,
            commands::ai_get_settings,
            commands::ai_save_settings,
            commands::ai_gather_vps_context,
            commands::ai_analyze_logs,
            commands::ai_chat,
            commands::ai_execute_tool,
            commands::mcp_list_servers,
            commands::mcp_upsert_server,
            commands::mcp_delete_server,
            commands::mcp_test_server,
            commands::mcp_local_status,
            commands::mcp_local_start,
            commands::mcp_local_stop,
            commands::mcp_local_set_allow_exec,
            commands::mcp_local_set_permission_mode,
            commands::mcp_local_resolve_approval,
            commands::mcp_local_set_auto_start,
            commands::mcp_local_regenerate_token,
            commands::mcp_local_clear_calls,
            commands::mcp_local_test,
            commands::pm2_get_overview,
            commands::pm2_control_process,
            commands::pm2_delete_process,
            commands::pm2_get_logs,
            commands::tunnel_list,
            commands::tunnel_start,
            commands::tunnel_stop,
            commands::ssh_config_discover,
            commands::ssh_parse_command,
            commands::ssh_config_import,
            commands::agent_get_status,
            commands::agent_install,
            commands::agent_uninstall,
            // Phase 5
            commands::settings_get,
            commands::settings_save,
            commands::storage_get_stats,
            commands::storage_prune_metrics,
            commands::storage_prune_audit_logs,
            commands::vault_change_master_password,
            commands::vault_export_backup,
            commands::vault_import_backup,
            commands::local_list_dir,
            commands::local_read_file,
            commands::local_write_file,
            commands::local_read_file_base64,
            commands::local_open_path,
            commands::open_external_url,
            commands::db_list_databases,
            commands::db_list_tables,
            commands::db_preview_table,
            commands::db_run_query,
            commands::deploy_list_projects,
            commands::deploy_upsert_project,
            commands::deploy_delete_project,
            commands::deploy_inspect_repo,
            commands::deploy_run_project,
            commands::uptime_list_monitors,
            commands::uptime_upsert_monitor,
            commands::uptime_delete_monitor,
            commands::uptime_check_now,
            commands::server_note_get,
            commands::server_note_save,
            commands::mcp_list_auto_approve_rules,
            commands::mcp_add_auto_approve_rule,
            commands::mcp_delete_auto_approve_rule,
            commands::security_list_connections,
            commands::security_users_overview,
            commands::security_get_authorized_keys,
            commands::security_save_authorized_keys,
            commands::security_apply_sshd_hardening,
            commands::process_kill,
            commands::sftp_grep_search,
            commands::sftp_extract_archive,
            commands::sftp_compress_path,
            commands::caddy_overview,
            commands::caddy_save_config,
            commands::vpn_overview,
            commands::app_check_update,
            commands::app_install_update,
            commands::terminal_append_session_log,
            commands::terminal_open_logs_dir,
            commands::backup_default_local_dir,
            commands::backup_open_local_dir,
            commands::backup_list_local_files,
            commands::backup_pull_run_to_local,
            commands::backup_restore_from_local,
            commands::db_discover_services,
            commands::db_list_connections,
            commands::db_upsert_connection,
            commands::db_delete_connection,
            commands::db_describe_table,
            commands::db_browse_table,
            commands::db_update_cell,
            commands::db_insert_row,
            commands::db_delete_rows,
            commands::db_create_database,
            commands::db_table_maintenance,
            commands::db_export_sql,
            commands::db_redis_set_key,
            commands::db_redis_delete_key,
        ])))
        .run(tauri::generate_context!())
        .expect("error while running NodePilot application");
}

#[cfg(test)]
mod integration_tests {
    use super::*;
    use crate::models::UpsertServerInput;
    use crate::monitor::METRICS_BATCH_COMMAND;
    use crate::ssh::sftp;
    use crate::vault::{create_verifier, derive_master_key, generate_salt, verify_key};

    #[tokio::test]
    async fn end_to_end_vault_ssh_monitor_sftp_timemachine() {
        let tmp_db = std::env::temp_dir().join(format!(
            "nodepilot_e2e_{}.db",
            uuid::Uuid::new_v4()
        ));
        let db = Database::open(&tmp_db).expect("open temp db");

        // 1. Setup & unlock vault
        let salt = generate_salt();
        let master_key = derive_master_key("nodepilot-test-master-123!", &salt).unwrap();
        let (v_ct, v_nonce) = create_verifier(&master_key).unwrap();
        db.init_vault_meta(&salt, &v_ct, &v_nonce).unwrap();
        verify_key(&master_key, &v_ct, &v_nonce).unwrap();

        // 2. Start embedded real SSH-2.0 / SFTP v3 demo Ubuntu VPS
        let demo = DemoVpsManager::default();
        let demo_status = demo
            .start(|port, password| {
                db.upsert_server(
                    &UpsertServerInput {
                        id: None,
                        name: "E2E Demo VPS".into(),
                        group_name: "Test".into(),
                        tags: vec!["e2e".into()],
                        host: "127.0.0.1".into(),
                        port,
                        username: "root".into(),
                        auth_type: "password".into(),
                        password: Some(password.to_string()),
                        private_key: None,
                        passphrase: None,
                        ssh_key_id: None,
                        jump_server_id: None,
                        cloudflare_tunnel: false,
                        cloudflared_path: None,
                        notes: String::new(),
                    },
                    &master_key,
                )
            })
            .await
            .expect("start demo vps");
        let server_id = demo_status.server_id.clone().unwrap();

        // 3. First connect without trusting host key must trigger TOFU "unknown"
        let pool = SshPool::default();
        let first = pool
            .connect_or_test(&db, &master_key, &server_id, false, true)
            .await
            .expect("tofu probe");
        assert!(!first.ok);
        assert_eq!(first.host_key_status, "unknown");
        assert!(first.fingerprint.starts_with("SHA256:"));

        // 4. Trust host key & connect
        let second = pool
            .connect_or_test(&db, &master_key, &server_id, true, true)
            .await
            .expect("trusted connect");
        assert!(second.ok);
        assert_eq!(second.host_key_status, "trusted");
        assert!(second.os_info.contains("Ubuntu"));

        // 5. Collect live metrics via batched SSH command
        let monitor = MonitorCache::default();
        let out = pool
            .exec_command(&server_id, METRICS_BATCH_COMMAND, 10)
            .await
            .expect("exec metrics");
        let metrics = monitor.parse_and_update(&server_id, &out.stdout);
        assert_eq!(metrics.hostname, "demo-ubuntu-sg01");
        assert_eq!(metrics.cpu_cores, 4);
        assert!(metrics.mem_total_mb > 7000.0);
        assert!(!metrics.disks.is_empty());
        assert!(!metrics.processes.is_empty());
        db.save_metric_snapshot(&metrics).unwrap();
        let hist = db.get_metric_history(&server_id, 10).unwrap();
        assert_eq!(hist.len(), 1);

        // 6. SFTP list, read, write with Config Time-Machine snapshot, and restore
        let entries = sftp::list_dir(&pool, &server_id, "/etc/nginx")
            .await
            .expect("sftp list /etc/nginx");
        assert!(entries.iter().any(|e| e.name == "nginx.conf"));

        let orig = sftp::read_text_file(&pool, &server_id, "/etc/nginx/nginx.conf")
            .await
            .expect("sftp read nginx.conf");
        assert!(orig.contains("worker_processes auto;"));

        let updated = orig.replace("worker_connections 2048;", "worker_connections 4096;");
        let write_res = sftp::write_text_file_with_backup(
            &pool,
            &db,
            &master_key,
            &server_id,
            "/etc/nginx/nginx.conf",
            &updated,
            "E2E tuning test",
        )
        .await
        .expect("sftp write nginx.conf");
        let backup_id = write_res.backup_id.expect("backup snapshot created");

        let reread = sftp::read_text_file(&pool, &server_id, "/etc/nginx/nginx.conf")
            .await
            .expect("sftp reread");
        assert!(reread.contains("worker_connections 4096;"));

        // Verify Config Time-Machine backup content matches original
        let backup = db.get_config_backup(&master_key, &backup_id).unwrap();
        assert_eq!(backup.content, orig);

        // 7. Phase 2 E2E: Systemd Services & Log Center
        let svcs = modules::systemd::list_services(&pool, &server_id)
            .await
            .expect("systemd list");
        assert!(svcs.iter().any(|s| s.unit == "demo-worker.service" && s.active_state == "failed"));
        modules::systemd::control_service(&pool, &server_id, "demo-worker.service", "restart")
            .await
            .expect("restart demo-worker");
        let svcs_after = modules::systemd::list_services(&pool, &server_id)
            .await
            .expect("systemd list after");
        assert!(svcs_after
            .iter()
            .any(|s| s.unit == "demo-worker.service" && s.active_state == "active"));

        let jlogs = modules::systemd::query_journal_logs(
            &pool,
            &server_id,
            Some("nginx.service"),
            50,
            Some("err"),
            None,
        )
        .await
        .expect("journalctl query");
        assert!(!jlogs.lines.is_empty());

        // 8. Phase 2 E2E: Visual Port Map
        let ports = modules::network::list_listening_ports(&pool, &server_id)
            .await
            .expect("list ports");
        assert!(ports.iter().any(|p| p.port == 22 && p.exposure == "public"));
        assert!(ports.iter().any(|p| p.port == 5432 && p.exposure == "localhost"));

        // 9. Phase 2 E2E: UFW Firewall (Anti-Lockout) + Fail2Ban + Security Audit Score
        let ufw_before = modules::security::get_ufw_status(&pool, &server_id)
            .await
            .expect("ufw status");
        assert!(ufw_before.active);
        let add_res = modules::security::add_ufw_rule(
            &pool,
            &server_id,
            &modules::security::AddUfwRuleInput {
                action: "deny".into(),
                port: "9090".into(),
                protocol: "tcp".into(),
                from_ip: "any".into(),
                comment: "Block Prometheus".into(),
                anti_lockout: true,
            },
        )
        .await
        .expect("ufw add deny 9090");
        let tok = add_res.rollback_token.expect("anti-lockout token returned");
        modules::security::confirm_firewall_keep(&pool, &server_id, &tok)
            .await
            .expect("confirm firewall");

        let f2b = modules::security::get_fail2ban_status(&pool, &server_id)
            .await
            .expect("fail2ban status");
        assert!(f2b.running);
        assert!(f2b.jails.iter().any(|j| j.name == "sshd"));
        modules::security::fail2ban_ip_action(&pool, &server_id, "sshd", "185.220.101.14", "unban")
            .await
            .expect("fail2ban unban");

        let audit = modules::security::run_security_audit(&pool, &server_id)
            .await
            .expect("security audit");
        assert!(audit.score >= 50 && audit.score <= 100);
        assert!(!audit.checks.is_empty());

        // 10. Phase 2 E2E: Cron Jobs, Packages, Disk Analyzer & System Maintenance
        let crons = modules::maintenance::list_cron_jobs(&pool, &server_id)
            .await
            .expect("list cron");
        assert!(!crons.is_empty());
        let mut updated_crons = crons.clone();
        updated_crons.push(modules::maintenance::CronJob {
            index: crons.len(),
            schedule: "*/15 * * * *".into(),
            command: "echo healthcheck".into(),
            enabled: true,
            comment: "Health ping".into(),
        });
        let saved_crons = modules::maintenance::save_cron_jobs(&pool, &server_id, &updated_crons)
            .await
            .expect("save cron");
        assert_eq!(saved_crons.len(), crons.len() + 1);

        let pkgs = modules::maintenance::list_packages(&pool, &server_id)
            .await
            .expect("list packages");
        assert_eq!(pkgs.manager, "apt");
        assert!(!pkgs.upgradable.is_empty());

        let disk_entries = modules::maintenance::analyze_disk_usage(&pool, &server_id, "/")
            .await
            .expect("disk analyzer");
        assert!(disk_entries.iter().any(|d| d.path == "/var"));

        let maint_info = modules::maintenance::get_maintenance_info(&pool, &server_id)
            .await
            .expect("maintenance info");
        assert_eq!(maint_info.hostname, "demo-ubuntu-sg01");

        // 11. Phase 3 E2E: Docker Containers, Compose Deploy, Nginx Proxy & SSL, Backup & Restore, Batch Exec
        let docker_ov = modules::docker::get_overview(&pool, &server_id)
            .await
            .expect("docker overview");
        assert!(docker_ov.installed && docker_ov.running);
        assert!(docker_ov.containers.iter().any(|c| c.name == "demo-api"));
        modules::docker::container_action(&pool, &server_id, "demo-worker-old", "start")
            .await
            .expect("start stopped container");
        let deploy_out = modules::docker::deploy_compose_stack(
            &pool,
            &server_id,
            &modules::docker::DeployComposeInput {
                stack_name: "e2e-redis".into(),
                stack_dir: "/opt/stacks/e2e-redis".into(),
                compose_yaml: "services:\n  redis:\n    image: redis:7-alpine\n".into(),
                env_content: "REDIS_PASSWORD=secret\n".into(),
                pull_first: false,
            },
        )
        .await
        .expect("deploy compose");
        assert_eq!(deploy_out.exit_code, 0);

        let proxy_ov = modules::proxy::get_overview(&pool, &server_id)
            .await
            .expect("proxy overview");
        assert!(proxy_ov.nginx_installed && proxy_ov.nginx_running);
        modules::proxy::create_or_update_site(
            &pool,
            &db,
            &master_key,
            &server_id,
            &modules::proxy::CreateProxySiteInput {
                site_name: "billing.conf".into(),
                domain: "billing.demo.local".into(),
                upstream_url: "http://127.0.0.1:4000".into(),
                websocket: true,
                client_max_body_mb: 50,
                enable_site: true,
            },
        )
        .await
        .expect("create nginx site");
        let proxy_after = modules::proxy::get_overview(&pool, &server_id)
            .await
            .expect("proxy overview after");
        assert!(proxy_after
            .sites
            .iter()
            .any(|s| s.name == "billing.conf" && s.enabled));

        let ssl_out = modules::proxy::issue_ssl_cert(
            &pool,
            &server_id,
            "billing.demo.local",
            "ops@demo.local",
        )
        .await
        .expect("issue ssl");
        assert_eq!(ssl_out.exit_code, 0);

        let bjob = db
            .upsert_backup_job(&modules::backup::UpsertBackupJobInput {
                id: None,
                server_id: server_id.clone(),
                name: "E2E Postgres Backup".into(),
                kind: "postgres".into(),
                source_target: "app".into(),
                docker_container: "demo-postgres".into(),
                db_user: "postgres".into(),
                dest_dir: "/var/backups/nodepilot".into(),
                local_dir: String::new(),
                rclone_remote: String::new(),
                keep_last: 5,
            })
            .expect("create backup job");
        let brun = modules::backup::run_backup_job(&pool, &db, &bjob)
            .await
            .expect("run backup job");
        assert_eq!(brun.status, "ok");
        assert!(brun.size_bytes > 0);
        modules::backup::restore_backup_run(&pool, &bjob, &brun)
            .await
            .expect("restore backup");

        let batch = modules::fleet_ops::batch_exec_across_fleet(
            &pool,
            vec![(server_id.clone(), "E2E Demo VPS".into())],
            "hostname && whoami",
            15,
        )
        .await
        .expect("batch exec");
        assert_eq!(batch.len(), 1);
        assert!(batch[0].ok);
        assert!(batch[0].stdout.contains("demo-ubuntu-sg01"));

        // 12. Phase 4 E2E: Alert Engine, VPS Benchmark & Diagnostics, AI Ops, Lightweight Agent
        let ch = db
            .upsert_alert_channel(
                &modules::alerts::UpsertAlertChannelInput {
                    id: None,
                    name: "E2E Webhook".into(),
                    kind: "webhook".into(),
                    enabled: true,
                    webhook_url: Some("https://hooks.example.test/nodepilot".into()),
                    telegram_bot_token: None,
                    telegram_chat_id: None,
                },
                &master_key,
            )
            .expect("upsert alert channel");
        assert_eq!(ch.kind, "webhook");
        let decrypted_chs = db
            .get_decrypted_alert_channels(&master_key)
            .expect("decrypt alert channels");
        assert_eq!(decrypted_chs.len(), 1);
        assert_eq!(
            decrypted_chs[0].webhook_url,
            "https://hooks.example.test/nodepilot"
        );

        let rule = db
            .upsert_alert_rule(&modules::alerts::UpsertAlertRuleInput {
                id: None,
                name: "E2E Any CPU Alert".into(),
                server_id: server_id.clone(),
                metric: "cpu_pct".into(),
                threshold: 0.0,
                cooldown_mins: 5,
                enabled: true,
            })
            .expect("upsert alert rule");
        let triggered = modules::alerts::evaluate_metrics_against_rules(
            &db,
            &server_id,
            "E2E Demo VPS",
            &metrics,
        )
        .expect("evaluate alert rules");
        assert_eq!(triggered.len(), 1);
        assert_eq!(triggered[0].rule_id, rule.id);
        let stored_events = db.list_alert_events(10).expect("list alert events");
        assert!(!stored_events.is_empty());

        let bench = modules::diagnostics::run_benchmark(&pool, &server_id)
            .await
            .expect("run benchmark");
        assert_eq!(bench.cpu_cores, 4);
        assert!(bench.disk_write_mbps > 0.0);

        let ssl_diag =
            modules::diagnostics::run_network_diagnostic(&pool, &server_id, "ssl", "example.com")
                .await
                .expect("run ssl diagnostic");
        assert!(ssl_diag.ok);
        assert!(ssl_diag.output.contains("Let's Encrypt"));

        let ai_ctx = modules::ai_ops::gather_vps_error_context(&pool, &server_id)
            .await
            .expect("gather ai context");
        assert!(!ai_ctx.trim().is_empty());
        let ai_res = modules::ai_ops::run_offline_heuristics(&ai_ctx, "");
        assert!(!ai_res.suggested_commands.is_empty());

        let saved_ai = db
            .save_ai_settings(
                &modules::ai_ops::SaveAiSettingsInput {
                    provider: "openai".into(),
                    endpoint_url: "https://api.openai.com/v1".into(),
                    model: "gpt-4o-mini".into(),
                    api_key: Some("sk-test-encrypted-vault-key".into()),
                },
                &master_key,
            )
            .expect("save ai settings");
        assert!(saved_ai.has_api_key);
        let (_, dec_key) = db.get_ai_settings(&master_key).expect("get ai settings");
        assert_eq!(dec_key.as_deref(), Some("sk-test-encrypted-vault-key"));

        let agent_before = modules::agent::get_agent_status(&pool, &server_id)
            .await
            .expect("agent status before");
        assert!(!agent_before.installed);
        modules::agent::install_lightweight_agent(&pool, &server_id)
            .await
            .expect("install agent");
        let agent_after = modules::agent::get_agent_status(&pool, &server_id)
            .await
            .expect("agent status after");
        assert!(agent_after.installed && agent_after.running);
        assert!(agent_after.live_sample_json.is_some());
        modules::agent::uninstall_agent(&pool, &server_id)
            .await
            .expect("uninstall agent");
        let agent_removed = modules::agent::get_agent_status(&pool, &server_id)
            .await
            .expect("agent status removed");
        assert!(!agent_removed.installed);

        // 13. Phase 5 E2E: App Settings, Storage Stats, Encrypted .npvault Export/Import & Master Password Rotation
        let saved_prefs = db
            .save_app_settings(&modules::vault_ops::AppSettings {
                auto_lock_mins: 30,
                default_monitor_interval_secs: 5,
                terminal_font_size: 14,
                default_ssh_timeout_secs: 20,
                confirm_dangerous_commands: true,
                minimize_to_tray: false,
                auto_connect_on_unlock: false,
            })
            .expect("save app settings");
        assert_eq!(saved_prefs.auto_lock_mins, 30);
        assert_eq!(db.get_app_settings().unwrap().terminal_font_size, 14);

        let ssh_key = db
            .insert_ssh_key(
                "E2E Deploy Key",
                "ed25519",
                "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestPublicKey e2e@nodepilot",
                "-----BEGIN OPENSSH PRIVATE KEY-----\nTEST_PRIVATE_KEY_MATERIAL\n-----END OPENSSH PRIVATE KEY-----",
                Some("key-pass-123"),
                "SHA256:e2etestfp",
                &master_key,
            )
            .expect("insert ssh key");

        let stats = db.get_storage_stats().expect("storage stats");
        assert_eq!(stats.servers_count, 1);
        assert_eq!(stats.ssh_keys_count, 1);
        assert!(stats.db_size_bytes > 0);

        let tmp_npvault = std::env::temp_dir().join(format!(
            "nodepilot_e2e_{}.npvault",
            uuid::Uuid::new_v4()
        ));
        let exp = modules::vault_ops::export_encrypted_vault(
            &db,
            &master_key,
            "export-backup-pass-99!",
            &tmp_npvault,
        )
        .expect("export .npvault");
        assert_eq!(exp.servers_exported, 1);
        assert_eq!(exp.ssh_keys_exported, 1);
        assert_eq!(exp.alert_channels_exported, 1);
        assert_eq!(exp.alert_rules_exported, 1);
        assert!(exp.included_ai_settings);

        // Rotate Master Password atomically across all 5 encrypted tables
        let vault_state = VaultState::default();
        vault_state.set_key(master_key.clone()).unwrap();
        modules::vault_ops::change_master_password(
            &db,
            &vault_state,
            "nodepilot-test-master-123!",
            "rotated-new-master-456!",
        )
        .expect("rotate master password");

        let (rot_salt, rot_v_ct, rot_v_nonce) = db.get_vault_meta().unwrap().unwrap();
        let old_key_recheck = derive_master_key("nodepilot-test-master-123!", &rot_salt).unwrap();
        assert!(verify_key(&old_key_recheck, &rot_v_ct, &rot_v_nonce).is_err());

        let rotated_key = vault_state.get_key().unwrap();
        let (dec_priv, dec_pp) = db
            .get_ssh_key_decrypted(&ssh_key.id, &rotated_key)
            .expect("decrypt ssh key with rotated key");
        assert!(dec_priv.contains("TEST_PRIVATE_KEY_MATERIAL"));
        assert_eq!(dec_pp.as_deref(), Some("key-pass-123"));
        let (_, dec_ai_after_rot) = db
            .get_ai_settings(&rotated_key)
            .expect("decrypt ai key with rotated key");
        assert_eq!(dec_ai_after_rot.as_deref(), Some("sk-test-encrypted-vault-key"));

        // Import .npvault into a completely fresh second DB with an independent Master Key
        let tmp_db2 = std::env::temp_dir().join(format!(
            "nodepilot_e2e_restore_{}.db",
            uuid::Uuid::new_v4()
        ));
        let db2 = Database::open(&tmp_db2).expect("open second temp db");
        let salt2 = generate_salt();
        let key2 = derive_master_key("fresh-machine-pass-789!", &salt2).unwrap();
        let (v2_ct, v2_nonce) = create_verifier(&key2).unwrap();
        db2.init_vault_meta(&salt2, &v2_ct, &v2_nonce).unwrap();

        // Wrong backup passphrase must fail
        assert!(modules::vault_ops::import_encrypted_vault(
            &db2,
            &key2,
            "wrong-export-pass",
            &tmp_npvault
        )
        .is_err());

        // Correct backup passphrase restores all entities cleanly
        let imp = modules::vault_ops::import_encrypted_vault(
            &db2,
            &key2,
            "export-backup-pass-99!",
            &tmp_npvault,
        )
        .expect("import .npvault");
        assert_eq!(imp.servers_imported, 1);
        assert_eq!(imp.ssh_keys_imported, 1);
        assert_eq!(imp.backup_jobs_imported, 1);
        assert_eq!(imp.alert_channels_imported, 1);
        assert_eq!(imp.alert_rules_imported, 1);
        assert!(imp.ai_settings_imported);

        let restored_chs = db2
            .get_decrypted_alert_channels(&key2)
            .expect("decrypt restored channels");
        assert_eq!(restored_chs[0].webhook_url, "https://hooks.example.test/nodepilot");
        let (_, restored_ai_key) = db2.get_ai_settings(&key2).expect("decrypt restored ai key");
        assert_eq!(restored_ai_key.as_deref(), Some("sk-test-encrypted-vault-key"));

        let pruned = db.prune_old_metrics(0).expect("prune metrics");
        assert!(pruned >= 1);

        // Cleanup
        pool.disconnect_all().await;
        demo.stop().await;
        drop(db2);
        drop(db);
        let _ = std::fs::remove_file(&tmp_db);
        let _ = std::fs::remove_file(&tmp_db2);
        let _ = std::fs::remove_file(&tmp_npvault);
    }
}
