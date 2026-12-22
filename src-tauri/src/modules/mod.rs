pub mod agent;
pub mod ai_ops;
pub mod alerts;
pub mod backup;
pub mod cloudflare;
pub mod command_guard;
pub mod database;
pub mod diagnostics;
pub mod docker;
pub mod fleet_ops;
pub mod maintenance;
pub mod mcp_client;
pub mod mcp_server;
pub mod network;
pub mod ops;
pub mod pm2;
pub mod proxy;
pub mod safe_mode;
pub mod security;
pub mod self_update;
pub mod ssh_import;
pub mod systemd;
pub mod vault_ops;

use crate::error::{AppError, AppResult};

/// Strict whitelist validation for systemd unit names to prevent command injection.
pub fn validate_unit_name(unit: &str) -> AppResult<&str> {
    let trimmed = unit.trim();
    if trimmed.is_empty() || trimmed.len() > 160 {
        return Err(AppError::InvalidInput("Invalid systemd unit name length.".into()));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '@'))
    {
        return Err(AppError::InvalidInput(format!(
            "Unsafe characters in unit name: {trimmed}"
        )));
    }
    Ok(trimmed)
}

/// Strict whitelist validation for safe POSIX file paths (no shell metacharacters).
pub fn validate_safe_path(path: &str) -> AppResult<&str> {
    let trimmed = path.trim();
    if trimmed.is_empty() || !trimmed.starts_with('/') || trimmed.len() > 512 {
        return Err(AppError::InvalidInput("Path must be an absolute path starting with '/'.".into()));
    }
    if trimmed.contains("..") {
        return Err(AppError::InvalidInput("Path traversal '..' is not allowed.".into()));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '-' | '_' | '+'))
    {
        return Err(AppError::InvalidInput(format!(
            "Unsafe characters in path: {trimmed}"
        )));
    }
    Ok(trimmed)
}

/// Strict validation for IPv4 / IPv6 / CIDR / 'any'.
pub fn validate_ip_or_cidr(val: &str) -> AppResult<String> {
    let trimmed = val.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("any") {
        return Ok("any".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_hexdigit() || matches!(c, '.' | ':' | '/'))
    {
        return Err(AppError::InvalidInput(format!(
            "Invalid IP address or CIDR: {trimmed}"
        )));
    }
    Ok(trimmed.to_string())
}

/// Strict validation for port or port range (e.g. "80", "443", "8000:8100").
pub fn validate_port_spec(port: &str) -> AppResult<String> {
    let trimmed = port.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("Port specification is required.".into()));
    }
    if let Some((start_s, end_s)) = trimmed.split_once(':') {
        let start: u16 = start_s
            .parse()
            .map_err(|_| AppError::InvalidInput(format!("Invalid start port: {start_s}")))?;
        let end: u16 = end_s
            .parse()
            .map_err(|_| AppError::InvalidInput(format!("Invalid end port: {end_s}")))?;
        if start == 0 || end == 0 || start >= end {
            return Err(AppError::InvalidInput("Invalid port range.".into()));
        }
        return Ok(format!("{start}:{end}"));
    }
    let p: u16 = trimmed
        .parse()
        .map_err(|_| AppError::InvalidInput(format!("Invalid port number: {trimmed}")))?;
    if p == 0 {
        return Err(AppError::InvalidInput("Port must be between 1 and 65535.".into()));
    }
    Ok(p.to_string())
}

/// True when a line could chain, substitute, or redirect into another shell command.
pub fn has_shell_metachars(s: &str) -> bool {
    s.chars().any(|c| {
        matches!(c, ';' | '&' | '|' | '`' | '$' | '<' | '>' | '(' | ')' | '\\') || c.is_control()
    })
}

/// POSIX single-quote escaping for arbitrary text passed safely as a shell argument.
pub fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\"'\"'"))
}
