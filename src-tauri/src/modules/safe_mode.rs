//! Backend enforcement of Production Safe Mode.
//!
//! The title-bar shield used to be checked only by some React components. Every IPC command
//! that changes a server is now rejected here while Safe Mode is on, whatever the UI does.
//! Interactive terminals stay available on purpose.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

pub const SAFE_MODE_MESSAGE: &str =
    "Safe Mode (read-only) is on. Turn off the shield in the title bar to make changes.";

/// IPC commands that modify a remote server or its data.
/// `security_ufw_confirm_keep` is left out: blocking it would roll back a rule already applied.
const MUTATING_COMMANDS: &[&str] = &[
    "agent_install",
    "agent_uninstall",
    "ai_execute_tool",
    "backup_restore_from_local",
    "backup_restore_run",
    "caddy_save_config",
    "cf_tunnel_control",
    "cf_tunnel_install_binary",
    "cf_tunnel_save_config",
    "cf_tunnel_setup_token",
    "db_create_database",
    "db_delete_rows",
    "db_insert_row",
    "db_redis_delete_key",
    "db_redis_set_key",
    "db_table_maintenance",
    "db_update_cell",
    "delete_server",
    "deploy_run_project",
    "docker_compose_action",
    "docker_container_action",
    "docker_deploy_compose",
    "docker_prune_system",
    "docker_pull_image",
    "docker_remove_image",
    "fleet_batch_exec",
    "maint_create_swap",
    "maint_run_cron_now",
    "maint_save_cron",
    "maint_set_hostname",
    "maint_set_timezone",
    "maint_upgrade_packages",
    "pm2_control_process",
    "pm2_delete_process", // my-edition
    "process_kill",
    "proxy_delete_site",
    "proxy_issue_ssl",
    "proxy_renew_ssl",
    "proxy_save_site",
    "proxy_test_reload",
    "proxy_toggle_site",
    "restore_config_backup",
    "security_apply_sshd_hardening",
    "security_fail2ban_action",
    "security_save_authorized_keys",
    "security_ufw_add_rule",
    "security_ufw_delete_rule",
    "security_ufw_set_enabled",
    "sftp_chmod",
    "sftp_compress_path",
    "sftp_delete",
    "sftp_extract_archive",
    "sftp_mkdir",
    "sftp_rename",
    "sftp_upload_file",
    "sftp_upload_path",
    "sftp_write_file",
    "systemd_control_service",
];

/// Shared switch: the IPC layer and the local MCP server read the same flag.
#[derive(Clone, Default)]
pub struct SafeMode(Arc<AtomicBool>);

impl SafeMode {
    pub fn is_on(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }

    pub fn set(&self, on: bool) {
        self.0.store(on, Ordering::SeqCst);
    }

    pub fn blocks(&self, ipc_command: &str) -> bool {
        self.is_on() && MUTATING_COMMANDS.contains(&ipc_command)
    }
}

/// `exec_quick_command` runs any shell line, so in Safe Mode only plain inspection passes.
pub fn is_inspection_command(command: &str) -> bool {
    let c = command.trim();
    ["docker inspect ", "docker top "].iter().any(|p| c.starts_with(p))
        && !crate::modules::has_shell_metachars(c)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_mutations_only_while_enabled() {
        let sm = SafeMode::default();
        assert!(!sm.blocks("sftp_write_file"));
        sm.set(true);
        assert!(sm.blocks("sftp_write_file"));
        assert!(sm.blocks("docker_container_action"));
        assert!(!sm.blocks("sftp_read_file"));
        assert!(!sm.blocks("security_ufw_confirm_keep"));
        sm.set(false);
        assert!(!sm.blocks("sftp_write_file"));
    }

    #[test]
    fn every_listed_command_is_registered() {
        let lib = include_str!("../lib.rs");
        for name in MUTATING_COMMANDS {
            assert!(lib.contains(&format!("commands::{name},")), "unknown IPC command: {name}");
        }
    }

    #[test]
    fn quick_command_exception_is_narrow() {
        assert!(is_inspection_command("docker inspect web"));
        assert!(!is_inspection_command("docker inspect web; reboot"));
        assert!(!is_inspection_command("docker inspect $(reboot)"));
        assert!(!is_inspection_command("reboot"));
    }
}
