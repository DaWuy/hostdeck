use serde::{Deserialize, Serialize};
use std::time::Instant;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::modules::shell_quote;
use crate::ssh::pool::SshPool;
use crate::ssh::sftp;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbConnSpec {
    pub engine: String, // "mysql" | "postgres" | "redis"
    #[serde(default = "default_host")]
    pub host: String,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub database: String,
    #[serde(default)]
    pub docker_container: String,
}

fn default_host() -> String {
    "127.0.0.1".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbConnectionProfile {
    pub id: String,
    pub server_id: String,
    pub name: String,
    pub engine: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
    pub database: String,
    pub docker_container: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertDbConnectionInput {
    pub id: Option<String>,
    pub server_id: String,
    pub name: String,
    pub engine: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
    pub database: String,
    pub docker_container: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredDbService {
    pub engine: String, // "mysql" | "postgres" | "redis"
    pub label: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub docker_container: String,
    pub source: String, // "docker" | "host"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbTableInfo {
    pub name: String,
    pub rows_approx: i64,
    pub extra: String, // size or Redis type/TTL
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbColumnDef {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    pub key: String, // "PRI" | "UNI" | "MUL" | ""
    pub default_val: String,
    pub extra: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbIndexDef {
    pub name: String,
    pub columns: String,
    pub unique: bool,
    pub index_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbTableStructure {
    pub table: String,
    pub primary_key: Option<String>,
    pub columns: Vec<DbColumnDef>,
    pub indexes: Vec<DbIndexDef>,
    pub create_sql: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbBrowseResult {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<String>>,
    pub total_count: i64,
    pub page: u32,
    pub page_size: u32,
    pub primary_key: Option<String>,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbQueryResult {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<String>>,
    pub raw: String,
    pub row_count: usize,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbRowFieldInput {
    pub column: String,
    pub value: Option<String>, // None = SQL NULL
}

fn validate_identifier(val: &str, label: &str) -> AppResult<String> {
    let t = val.trim();
    if t.is_empty() || t.len() > 128 {
        return Err(AppError::InvalidInput(format!("Invalid {label}.")));
    }
    if !t
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | ':' | '/'))
    {
        return Err(AppError::InvalidInput(format!(
            "Unsafe characters in {label}: {t}"
        )));
    }
    Ok(t.to_string())
}

pub fn sql_escape_literal(val: &str, engine: &str) -> String {
    if engine == "mysql" {
        let escaped = val.replace('\\', "\\\\").replace('\'', "\\'");
        format!("'{escaped}'")
    } else {
        let escaped = val.replace('\'', "''");
        format!("'{escaped}'")
    }
}

fn quote_ident(name: &str, engine: &str) -> String {
    if engine == "mysql" {
        format!("`{}`", name.replace('`', "``"))
    } else {
        format!("\"{}\"", name.replace('"', "\"\""))
    }
}

/// Statements that write data, plus words that reach files or hide identifiers.
const FORBIDDEN_SQL_WORDS: &[&str] = &[
    "INSERT", "UPDATE", "DELETE", "DROP", "ALTER", "TRUNCATE", "CREATE", "REPLACE", "GRANT",
    "REVOKE", "EXEC", "EXECUTE", "CALL", "COPY", "VACUUM", "MERGE", "INTO", "OUTFILE", "DUMPFILE",
    "UESCAPE", "DELIMITER", "TS_STAT", "TS_REWRITE", "XPATH_TABLE", "LOAD_FILE", "SYS_EXEC", "SYS_EVAL", "LOWRITE", "SETVAL", "NEXTVAL", "SET_CONFIG",
    "PG_STAT_FILE", "PG_TERMINATE_BACKEND", "PG_CANCEL_BACKEND", "PG_RELOAD_CONF",
    "PG_ROTATE_LOGFILE", "PG_PROMOTE", "PG_SWITCH_WAL",
];

/// PostgreSQL functions callable from a plain SELECT that administer the server, touch files,
/// or run a query given as text (which could hide any of the other names).
const FORBIDDEN_SQL_PREFIXES: &[&str] = &[
    "PG_READ_", "PG_LS_", "PG_FILE_", "PG_CREATE_", "PG_DROP_", "PG_REPLICATION_", "PG_LOGICAL_",
    "PG_STAT_RESET", "PG_WAL_REPLAY_", "PG_ADVISORY_", "LO_", "DBLINK", "CROSSTAB",
    "QUERY_TO_", "CURSOR_TO_",
];

/// Strictly validates that a SQL statement is read-only (for MCP `db_query_readonly` and Safe Mode).
pub fn validate_readonly_sql(sql: &str) -> AppResult<()> {
    let trimmed = sql.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("SQL query is empty.".into()));
    }
    let body = trimmed.trim_end_matches(';').trim();
    if body.contains(';') {
        return Err(AppError::InvalidInput(
            "Multiple SQL statements are not allowed in read-only mode.".into(),
        ));
    }
    let upper = body.to_ascii_uppercase();
    let allowed_prefix = upper.starts_with("SELECT ")
        || upper.starts_with("SELECT\n")
        || upper.starts_with("SHOW ")
        || upper.starts_with("DESCRIBE ")
        || upper.starts_with("DESC ")
        || upper.starts_with("EXPLAIN ")
        || upper.starts_with("WITH ");
    if !allowed_prefix {
        return Err(AppError::InvalidInput(
            "Read-only mode only allows SELECT, SHOW, DESCRIBE, EXPLAIN, or WITH queries.".into(),
        ));
    }

    // The mysql/mariadb client runs `\\!` (shell) and `\\T` (tee) itself, even inside `-e`.
    if body.contains('\\') {
        return Err(AppError::InvalidInput(
            "Backslashes are not allowed in read-only mode.".into(),
        ));
    }
    // MySQL executes the body of `/*! ... */` comments.
    if body.contains("/*!") || upper.contains("/*M!") {
        return Err(AppError::InvalidInput(
            "Executable comments are not allowed in read-only mode.".into(),
        ));
    }

    let words = upper
        .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .filter(|w| !w.is_empty());
    for word in words {
        if FORBIDDEN_SQL_WORDS.contains(&word)
            || FORBIDDEN_SQL_PREFIXES.iter().any(|p| word.starts_with(p))
        {
            return Err(AppError::InvalidInput(format!(
                "Forbidden SQL keyword in read-only mode: {word}"
            )));
        }
    }
    Ok(())
}

/// The mysql client runs its own commands (`system`, `source`) when they start a line.
fn single_line(sql: &str) -> String {
    sql.replace(|c: char| c.is_control(), " ")
}

/// A database name is passed to the client as an argument, so it must not turn into an option
/// (`--tee=...`) or a libpq connection string (`host=... options=...`).
fn validate_database_name(name: &str) -> AppResult<&str> {
    let t = name.trim();
    if t.starts_with('-') || t.contains('=') || t.contains("://") || t.chars().any(char::is_control) {
        return Err(AppError::InvalidInput(format!("Unsafe database name: {t}")));
    }
    Ok(t)
}

fn wrap_docker(spec: &DbConnSpec, inner_cmd: &str) -> AppResult<String> {
    let container = spec.docker_container.trim();
    if container.is_empty() {
        Ok(inner_cmd.to_string())
    } else {
        let safe_c = validate_identifier(container, "Docker container")?;
        Ok(format!(
            "docker exec {} sh -lc {}",
            shell_quote(&safe_c),
            shell_quote(inner_cmd)
        ))
    }
}

fn build_mysql_cmd(spec: &DbConnSpec, sql: &str, with_headers: bool, readonly: bool) -> AppResult<String> {
    let host = if spec.host.trim().is_empty() {
        "127.0.0.1"
    } else {
        spec.host.trim()
    };
    let port = if spec.port == 0 { 3306 } else { spec.port };
    let user = if spec.username.trim().is_empty() {
        "root"
    } else {
        spec.username.trim()
    };
    let mut parts = vec![
        "MYSQL_PWD=".to_string() + &shell_quote(&spec.password),
        "mysql".into(),
        "--batch".into(),
        if with_headers {
            "--column-names".into()
        } else {
            "--skip-column-names".into()
        },
        "-h".into(),
        shell_quote(host),
        "-P".into(),
        port.to_string(),
        "-u".into(),
        shell_quote(user),
    ];
    if readonly {
        parts.push("--init-command='SET SESSION TRANSACTION READ ONLY'".into());
    }
    let db = validate_database_name(&spec.database)?;
    if !db.is_empty() {
        parts.push(shell_quote(db));
    }
    parts.push("-e".into());
    parts.push(shell_quote(sql));
    wrap_docker(spec, &parts.join(" "))
}

fn build_postgres_cmd(spec: &DbConnSpec, sql: &str, with_headers: bool, readonly: bool) -> AppResult<String> {
    let host = if spec.host.trim().is_empty() {
        "127.0.0.1"
    } else {
        spec.host.trim()
    };
    let port = if spec.port == 0 { 5432 } else { spec.port };
    let user = if spec.username.trim().is_empty() {
        "postgres"
    } else {
        spec.username.trim()
    };
    let db = match validate_database_name(&spec.database)? {
        "" => "postgres",
        name => name,
    };
    let mut parts = vec![
        "PGPASSWORD=".to_string() + &shell_quote(&spec.password),
        "psql".into(),
        "-h".into(),
        shell_quote(host),
        "-p".into(),
        port.to_string(),
        "-U".into(),
        shell_quote(user),
        "-d".into(),
        shell_quote(db),
        "-A".into(),
        "-F".into(),
        "\"$(printf '\\t')\"".into(),
        "-P".into(),
        "footer=off".into(),
        "-P".into(),
        "null=NULL".into(),
    ];
    if readonly {
        parts.insert(0, "PGOPTIONS='-c default_transaction_read_only=on'".into());
    }
    if !with_headers {
        parts.push("-t".into());
    }
    parts.push("-c".into());
    parts.push(shell_quote(sql));
    wrap_docker(spec, &parts.join(" "))
}

fn build_redis_cmd(spec: &DbConnSpec, args_cli: &str) -> AppResult<String> {
    let host = if spec.host.trim().is_empty() {
        "127.0.0.1"
    } else {
        spec.host.trim()
    };
    let port = if spec.port == 0 { 6379 } else { spec.port };
    let db_idx = spec.database.trim().parse::<u16>().unwrap_or(0);
    let mut prefix = String::new();
    if !spec.password.is_empty() {
        prefix.push_str(&format!("REDISCLI_AUTH={} ", shell_quote(&spec.password)));
    }
    let cmd = format!(
        "{prefix}redis-cli --raw -h {} -p {port} -n {db_idx} {args_cli}",
        shell_quote(host)
    );
    wrap_docker(spec, &cmd)
}

async fn exec_sql_raw(
    pool: &SshPool,
    server_id: &str,
    spec: &DbConnSpec,
    sql: &str,
    with_headers: bool,
    timeout_secs: u64,
) -> AppResult<String> {
    exec_sql(pool, server_id, spec, sql, with_headers, timeout_secs, false).await
}

/// `readonly` also asks the database server itself to refuse writes for this session.
async fn exec_sql(
    pool: &SshPool,
    server_id: &str,
    spec: &DbConnSpec,
    sql: &str,
    with_headers: bool,
    timeout_secs: u64,
    readonly: bool,
) -> AppResult<String> {
    let sql = &if readonly { single_line(sql) } else { sql.to_string() };
    let cmd = match spec.engine.as_str() {
        "mysql" => build_mysql_cmd(spec, sql, with_headers, readonly)?,
        "postgres" => build_postgres_cmd(spec, sql, with_headers, readonly)?,
        other => return Err(AppError::InvalidInput(format!("Unsupported SQL engine: {other}"))),
    };
    let out = pool.exec_command(server_id, &cmd, timeout_secs).await?;
    if out.exit_code != 0 {
        let err = out.stderr.trim();
        let detail = if err.is_empty() { out.stdout.trim() } else { err };
        return Err(AppError::Ssh(format!(
            "{} error: {detail}",
            spec.engine.to_uppercase()
        )));
    }
    Ok(out.stdout)
}

pub fn parse_tsv_table(raw: &str, has_header: bool) -> (Vec<String>, Vec<Vec<String>>) {
    let lines: Vec<&str> = raw
        .lines()
        .map(|l| l.trim_end_matches('\r'))
        .filter(|l| !l.is_empty())
        .collect();
    if lines.is_empty() {
        return (Vec::new(), Vec::new());
    }
    if has_header {
        let cols: Vec<String> = lines[0].split('\t').map(|s| s.to_string()).collect();
        let rows: Vec<Vec<String>> = lines[1..]
            .iter()
            .take(500)
            .map(|l| l.split('\t').map(|s| s.to_string()).collect())
            .collect();
        (cols, rows)
    } else {
        let rows: Vec<Vec<String>> = lines
            .iter()
            .take(500)
            .map(|l| l.split('\t').map(|s| s.to_string()).collect())
            .collect();
        let cols = (0..rows.first().map(|r| r.len()).unwrap_or(0))
            .map(|i| format!("col_{}", i + 1))
            .collect();
        (cols, rows)
    }
}

pub fn parse_discovered_services(raw: &str) -> Vec<DiscoveredDbService> {
    let mut found = Vec::new();
    let mut section = "";
    for line in raw.lines() {
        let t = line.trim();
        if t == "===DOCKER===" {
            section = "docker";
            continue;
        }
        if t == "===PORTS===" {
            section = "ports";
            continue;
        }
        if t.is_empty() {
            continue;
        }
        if section == "docker" {
            let parts: Vec<&str> = line.split('\t').collect();
            let name = parts.first().copied().unwrap_or("").trim();
            let image = parts.get(1).copied().unwrap_or("").trim().to_ascii_lowercase();
            if name.is_empty() {
                continue;
            }
            if image.contains("mysql") || image.contains("mariadb") {
                found.push(DiscoveredDbService {
                    engine: "mysql".into(),
                    label: format!("Docker · {name} ({image})"),
                    host: "127.0.0.1".into(),
                    port: 3306,
                    username: "root".into(),
                    docker_container: name.to_string(),
                    source: "docker".into(),
                });
            } else if image.contains("postgres") || image.contains("postgis") || image.contains("timescale") {
                found.push(DiscoveredDbService {
                    engine: "postgres".into(),
                    label: format!("Docker · {name} ({image})"),
                    host: "127.0.0.1".into(),
                    port: 5432,
                    username: "postgres".into(),
                    docker_container: name.to_string(),
                    source: "docker".into(),
                });
            } else if image.contains("redis") || image.contains("valkey") || image.contains("keydb") {
                found.push(DiscoveredDbService {
                    engine: "redis".into(),
                    label: format!("Docker · {name} ({image})"),
                    host: "127.0.0.1".into(),
                    port: 6379,
                    username: String::new(),
                    docker_container: name.to_string(),
                    source: "docker".into(),
                });
            }
        } else if section == "ports" {
            if t.contains(":3306 ") || t.ends_with(":3306") {
                if !found.iter().any(|s| s.source == "host" && s.engine == "mysql") {
                    found.push(DiscoveredDbService {
                        engine: "mysql".into(),
                        label: "Host · MySQL / MariaDB (:3306)".into(),
                        host: "127.0.0.1".into(),
                        port: 3306,
                        username: "root".into(),
                        docker_container: String::new(),
                        source: "host".into(),
                    });
                }
            } else if t.contains(":5432 ") || t.ends_with(":5432") {
                if !found.iter().any(|s| s.source == "host" && s.engine == "postgres") {
                    found.push(DiscoveredDbService {
                        engine: "postgres".into(),
                        label: "Host · PostgreSQL (:5432)".into(),
                        host: "127.0.0.1".into(),
                        port: 5432,
                        username: "postgres".into(),
                        docker_container: String::new(),
                        source: "host".into(),
                    });
                }
            } else if t.contains(":6379 ") || t.ends_with(":6379") {
                if !found.iter().any(|s| s.source == "host" && s.engine == "redis") {
                    found.push(DiscoveredDbService {
                        engine: "redis".into(),
                        label: "Host · Redis (:6379)".into(),
                        host: "127.0.0.1".into(),
                        port: 6379,
                        username: String::new(),
                        docker_container: String::new(),
                        source: "host".into(),
                    });
                }
            }
        }
    }
    found
}

pub async fn discover_db_services(
    pool: &SshPool,
    server_id: &str,
) -> AppResult<Vec<DiscoveredDbService>> {
    let cmd = r#"echo "===DOCKER==="
docker ps --format '{{.Names}}\t{{.Image}}\t{{.Ports}}' 2>/dev/null || true
echo "===PORTS==="
ss -tln 2>/dev/null || netstat -tln 2>/dev/null || true"#;
    let out = pool.exec_command(server_id, cmd, 12).await?;
    Ok(parse_discovered_services(&out.stdout))
}

pub async fn list_databases(
    pool: &SshPool,
    server_id: &str,
    spec: &DbConnSpec,
) -> AppResult<Vec<String>> {
    match spec.engine.as_str() {
        "mysql" => {
            let stdout = exec_sql_raw(pool, server_id, spec, "SHOW DATABASES;", false, 15).await?;
            Ok(stdout
                .lines()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect())
        }
        "postgres" => {
            let stdout = exec_sql_raw(
                pool,
                server_id,
                spec,
                "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname;",
                false,
                15,
            )
            .await?;
            Ok(stdout
                .lines()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect())
        }
        "redis" => {
            let cmd = build_redis_cmd(spec, "INFO keyspace")?;
            let out = pool.exec_command(server_id, &cmd, 10).await?;
            if out.exit_code != 0 {
                return Err(AppError::Ssh(format!("Redis error: {}", out.stderr.trim())));
            }
            let mut dbs: Vec<String> = out
                .stdout
                .lines()
                .filter_map(|l| l.strip_prefix("db"))
                .filter_map(|rest| rest.split(':').next())
                .map(|n| n.trim().to_string())
                .collect();
            if dbs.is_empty() {
                dbs.push("0".into());
            }
            Ok(dbs)
        }
        other => Err(AppError::InvalidInput(format!("Unsupported DB engine: {other}"))),
    }
}

pub async fn list_tables(
    pool: &SshPool,
    server_id: &str,
    spec: &DbConnSpec,
) -> AppResult<Vec<DbTableInfo>> {
    match spec.engine.as_str() {
        "mysql" => {
            let db = validate_identifier(&spec.database, "database name")?;
            let sql = format!(
                "SELECT TABLE_NAME, IFNULL(TABLE_ROWS,0), CONCAT(ROUND(IFNULL(DATA_LENGTH+INDEX_LENGTH,0)/1024/1024, 2), ' MB') FROM information_schema.TABLES WHERE TABLE_SCHEMA = '{}' ORDER BY TABLE_NAME;",
                db.replace('\'', "")
            );
            let stdout = exec_sql_raw(pool, server_id, spec, &sql, false, 15).await?;
            let mut items = Vec::new();
            for line in stdout.lines() {
                let cols: Vec<&str> = line.split('\t').collect();
                if let Some(name) = cols.first() {
                    if !name.trim().is_empty() {
                        items.push(DbTableInfo {
                            name: name.trim().to_string(),
                            rows_approx: cols.get(1).and_then(|v| v.trim().parse().ok()).unwrap_or(0),
                            extra: cols.get(2).map(|v| v.trim().to_string()).unwrap_or_default(),
                        });
                    }
                }
            }
            Ok(items)
        }
        "postgres" => {
            let sql = "SELECT c.relname, COALESCE(s.n_live_tup, 0), pg_size_pretty(pg_total_relation_size(c.oid)) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid WHERE c.relkind IN ('r','p','v') AND n.nspname = 'public' ORDER BY c.relname;";
            let stdout = exec_sql_raw(pool, server_id, spec, sql, false, 15).await?;
            let mut items = Vec::new();
            for line in stdout.lines() {
                let cols: Vec<&str> = line.split('\t').collect();
                if let Some(name) = cols.first() {
                    if !name.trim().is_empty() {
                        items.push(DbTableInfo {
                            name: name.trim().to_string(),
                            rows_approx: cols.get(1).and_then(|v| v.trim().parse().ok()).unwrap_or(0),
                            extra: cols.get(2).map(|v| v.trim().to_string()).unwrap_or_default(),
                        });
                    }
                }
            }
            Ok(items)
        }
        "redis" => {
            let cmd = build_redis_cmd(spec, "SCAN 0 COUNT 200")?;
            let out = pool.exec_command(server_id, &cmd, 10).await?;
            if out.exit_code != 0 {
                return Err(AppError::Ssh(format!("Redis error: {}", out.stderr.trim())));
            }
            let mut items = Vec::new();
            for line in out.stdout.lines().skip(1) {
                let k = line.trim();
                if !k.is_empty() {
                    items.push(DbTableInfo {
                        name: k.to_string(),
                        rows_approx: 1,
                        extra: "key".into(),
                    });
                }
            }
            items.sort_by(|a, b| a.name.cmp(&b.name));
            Ok(items)
        }
        other => Err(AppError::InvalidInput(format!("Unsupported DB engine: {other}"))),
    }
}

pub async fn describe_table(
    pool: &SshPool,
    server_id: &str,
    spec: &DbConnSpec,
    table: &str,
) -> AppResult<DbTableStructure> {
    let safe_tbl = validate_identifier(table, "table name")?;
    match spec.engine.as_str() {
        "mysql" => {
            let qtbl = quote_ident(&safe_tbl, "mysql");
            let cols_raw = exec_sql_raw(pool, server_id, spec, &format!("SHOW FULL COLUMNS FROM {qtbl};"), false, 15).await?;
            let mut columns = Vec::new();
            let mut primary_key = None;
            for line in cols_raw.lines() {
                let p: Vec<&str> = line.split('\t').collect();
                if p.len() >= 6 {
                    let name = p[0].trim().to_string();
                    let key = p[4].trim().to_string();
                    if key == "PRI" && primary_key.is_none() {
                        primary_key = Some(name.clone());
                    }
                    columns.push(DbColumnDef {
                        name,
                        data_type: p[1].trim().to_string(),
                        nullable: p[3].trim().eq_ignore_ascii_case("YES"),
                        key,
                        default_val: if p[5].trim() == "NULL" { String::new() } else { p[5].trim().to_string() },
                        extra: p.get(6).map(|s| s.trim().to_string()).unwrap_or_default(),
                    });
                }
            }

            let idx_raw = exec_sql_raw(pool, server_id, spec, &format!("SHOW INDEX FROM {qtbl};"), false, 15)
                .await
                .unwrap_or_default();
            let mut idx_map: Vec<(String, bool, String, Vec<String>)> = Vec::new();
            for line in idx_raw.lines() {
                let p: Vec<&str> = line.split('\t').collect();
                if p.len() >= 11 {
                    let key_name = p[2].trim().to_string();
                    let non_unique = p[1].trim() != "0";
                    let col_name = p[4].trim().to_string();
                    let idx_type = p[10].trim().to_string();
                    if let Some(existing) = idx_map.iter_mut().find(|x| x.0 == key_name) {
                        existing.3.push(col_name);
                    } else {
                        idx_map.push((key_name, !non_unique, idx_type, vec![col_name]));
                    }
                }
            }
            let indexes = idx_map
                .into_iter()
                .map(|(name, unique, index_type, cols)| DbIndexDef {
                    name,
                    columns: cols.join(", "),
                    unique,
                    index_type,
                })
                .collect();

            let ddl_raw = exec_sql_raw(pool, server_id, spec, &format!("SHOW CREATE TABLE {qtbl};"), false, 15)
                .await
                .unwrap_or_default();
            let create_sql = ddl_raw
                .split_once('\t')
                .map(|(_, ddl)| ddl.replace("\\n", "\n").trim().to_string())
                .unwrap_or_default();

            Ok(DbTableStructure {
                table: safe_tbl,
                primary_key,
                columns,
                indexes,
                create_sql,
            })
        }
        "postgres" => {
            let esc_tbl = safe_tbl.replace('\'', "''");
            let col_sql = format!(
                "SELECT c.column_name, \
                 CASE WHEN c.character_maximum_length IS NOT NULL THEN c.data_type || '(' || c.character_maximum_length || ')' ELSE c.data_type END, \
                 c.is_nullable, \
                 COALESCE(c.column_default, ''), \
                 CASE WHEN tc.constraint_type = 'PRIMARY KEY' THEN 'PRI' WHEN tc.constraint_type = 'UNIQUE' THEN 'UNI' ELSE '' END \
                 FROM information_schema.columns c \
                 LEFT JOIN information_schema.key_column_usage kcu ON kcu.table_schema = c.table_schema AND kcu.table_name = c.table_name AND kcu.column_name = c.column_name \
                 LEFT JOIN information_schema.table_constraints tc ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = c.table_schema AND tc.constraint_type IN ('PRIMARY KEY', 'UNIQUE') \
                 WHERE c.table_schema = 'public' AND c.table_name = '{esc_tbl}' \
                 ORDER BY c.ordinal_position;"
            );
            let cols_raw = exec_sql_raw(pool, server_id, spec, &col_sql, false, 15).await?;
            let mut columns: Vec<DbColumnDef> = Vec::new();
            let mut primary_key = None;
            for line in cols_raw.lines() {
                let p: Vec<&str> = line.split('\t').collect();
                if p.len() >= 5 {
                    let name = p[0].trim().to_string();
                    let key = p[4].trim().to_string();
                    if key == "PRI" && primary_key.is_none() {
                        primary_key = Some(name.clone());
                    }
                    if let Some(ex) = columns.iter_mut().find(|c| c.name == name) {
                        if ex.key.is_empty() && !key.is_empty() {
                            ex.key = key;
                        }
                        continue;
                    }
                    let def = p[3].trim().to_string();
                    let extra = if def.starts_with("nextval(") {
                        "serial / sequence".into()
                    } else {
                        String::new()
                    };
                    columns.push(DbColumnDef {
                        name,
                        data_type: p[1].trim().to_string(),
                        nullable: p[2].trim().eq_ignore_ascii_case("YES"),
                        key,
                        default_val: if def == "NULL" { String::new() } else { def },
                        extra,
                    });
                }
            }

            let idx_sql = format!(
                "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = '{esc_tbl}' ORDER BY indexname;"
            );
            let idx_raw = exec_sql_raw(pool, server_id, spec, &idx_sql, false, 15)
                .await
                .unwrap_or_default();
            let mut indexes = Vec::new();
            for line in idx_raw.lines() {
                if let Some((iname, idef)) = line.split_once('\t') {
                    let unique = idef.to_ascii_uppercase().contains("CREATE UNIQUE INDEX");
                    let cols = idef
                        .rsplit_once('(')
                        .map(|(_, r)| r.trim_end_matches(')').to_string())
                        .unwrap_or_else(|| idef.to_string());
                    let index_type = if idef.contains("USING gin") {
                        "GIN"
                    } else if idef.contains("USING hash") {
                        "HASH"
                    } else {
                        "BTREE"
                    };
                    indexes.push(DbIndexDef {
                        name: iname.trim().to_string(),
                        columns: cols,
                        unique,
                        index_type: index_type.into(),
                    });
                }
            }

            let ddl_lines: Vec<String> = columns
                .iter()
                .map(|c| {
                    let mut line = format!("  \"{}\" {}", c.name, c.data_type);
                    if !c.nullable {
                        line.push_str(" NOT NULL");
                    }
                    if !c.default_val.is_empty() {
                        line.push_str(&format!(" DEFAULT {}", c.default_val));
                    }
                    if c.key == "PRI" {
                        line.push_str(" PRIMARY KEY");
                    }
                    line
                })
                .collect();
            let create_sql = format!(
                "CREATE TABLE \"public\".\"{safe_tbl}\" (\n{}\n);",
                ddl_lines.join(",\n")
            );

            Ok(DbTableStructure {
                table: safe_tbl,
                primary_key,
                columns,
                indexes,
                create_sql,
            })
        }
        other => Err(AppError::InvalidInput(format!("Describe not supported for {other}"))),
    }
}

/// Rows are edited and deleted by one key column, so a composite key must not offer editing:
/// matching on part of it would hit other rows.
fn single_primary_key(raw: &str) -> Option<String> {
    let mut cols = raw.lines().map(str::trim).filter(|l| !l.is_empty() && *l != "NULL");
    match (cols.next(), cols.next()) {
        (Some(col), None) => Some(col.to_string()),
        _ => None,
    }
}

pub async fn browse_table(
    pool: &SshPool,
    server_id: &str,
    spec: &DbConnSpec,
    table: &str,
    page: u32,
    page_size: u32,
    order_by: Option<&str>,
    order_dir: Option<&str>,
    filter_col: Option<&str>,
    filter_val: Option<&str>,
) -> AppResult<DbBrowseResult> {
    let t0 = Instant::now();
    let safe_tbl = validate_identifier(table, "table name")?;
    let p_size = page_size.clamp(10, 200);
    let p_num = page.max(1);
    let offset = (p_num - 1) * p_size;
    let qtbl = quote_ident(&safe_tbl, &spec.engine);

    let where_clause = match (filter_col.map(str::trim), filter_val.map(str::trim)) {
        (Some(col), Some(val)) if !col.is_empty() && !val.is_empty() => {
            let safe_col = validate_identifier(col, "filter column")?;
            let qcol = quote_ident(&safe_col, &spec.engine);
            let pattern = format!("%{val}%");
            let lit = sql_escape_literal(&pattern, &spec.engine);
            if spec.engine == "mysql" {
                format!(" WHERE CAST({qcol} AS CHAR) LIKE {lit}")
            } else {
                format!(" WHERE {qcol}::text ILIKE {lit}")
            }
        }
        _ => String::new(),
    };

    let order_clause = match order_by.map(str::trim).filter(|s| !s.is_empty()) {
        Some(col) => {
            let safe_col = validate_identifier(col, "order column")?;
            let dir = if order_dir
                .map(|d| d.eq_ignore_ascii_case("DESC"))
                .unwrap_or(false)
            {
                "DESC"
            } else {
                "ASC"
            };
            format!(" ORDER BY {} {dir}", quote_ident(&safe_col, &spec.engine))
        }
        None => String::new(),
    };

    // Detect Primary Key cheaply
    let pk_sql = if spec.engine == "mysql" {
        format!(
            "SELECT COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = '{}' AND TABLE_NAME = '{}' AND CONSTRAINT_NAME = 'PRIMARY' LIMIT 2;",
            spec.database.replace('\'', ""),
            safe_tbl.replace('\'', "")
        )
    } else {
        format!(
            "SELECT kcu.column_name FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema AND tc.table_name = kcu.table_name WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = 'public' AND tc.table_name = '{}' LIMIT 2;",
            safe_tbl.replace('\'', "''")
        )
    };
    let primary_key = exec_sql_raw(pool, server_id, spec, &pk_sql, false, 10)
        .await
        .ok()
        .and_then(|s| single_primary_key(&s));

    let count_sql = format!("SELECT COUNT(*) FROM {qtbl}{where_clause};");
    let total_count = exec_sql_raw(pool, server_id, spec, &count_sql, false, 15)
        .await
        .ok()
        .and_then(|s| s.lines().next().and_then(|l| l.trim().parse::<i64>().ok()))
        .unwrap_or(0);

    let data_sql = format!(
        "SELECT * FROM {qtbl}{where_clause}{order_clause} LIMIT {p_size} OFFSET {offset};"
    );
    let data_raw = exec_sql_raw(pool, server_id, spec, &data_sql, true, 25).await?;
    let (columns, rows) = parse_tsv_table(&data_raw, true);

    Ok(DbBrowseResult {
        columns,
        rows,
        total_count,
        page: p_num,
        page_size: p_size,
        primary_key,
        duration_ms: t0.elapsed().as_millis() as u64,
    })
}

pub async fn update_cell(
    pool: &SshPool,
    server_id: &str,
    spec: &DbConnSpec,
    table: &str,
    pk_col: &str,
    pk_val: &str,
    target_col: &str,
    new_value: Option<&str>,
) -> AppResult<String> {
    let safe_tbl = validate_identifier(table, "table name")?;
    let safe_pk = validate_identifier(pk_col, "primary key")?;
    let safe_col = validate_identifier(target_col, "column")?;
    let qtbl = quote_ident(&safe_tbl, &spec.engine);
    let qpk = quote_ident(&safe_pk, &spec.engine);
    let qcol = quote_ident(&safe_col, &spec.engine);

    let val_expr = match new_value {
        Some(v) => sql_escape_literal(v, &spec.engine),
        None => "NULL".to_string(),
    };
    let pk_expr = sql_escape_literal(pk_val, &spec.engine);
    let sql = format!("UPDATE {qtbl} SET {qcol} = {val_expr} WHERE {qpk} = {pk_expr};");
    exec_sql_raw(pool, server_id, spec, &sql, false, 15).await?;
    Ok(format!("Đã cập nhật {safe_tbl}.{safe_col} ({safe_pk}={pk_val})."))
}

pub async fn insert_row(
    pool: &SshPool,
    server_id: &str,
    spec: &DbConnSpec,
    table: &str,
    fields: &[DbRowFieldInput],
) -> AppResult<String> {
    let safe_tbl = validate_identifier(table, "table name")?;
    if fields.is_empty() {
        return Err(AppError::InvalidInput("Cần ít nhất 1 cột để thêm dòng.".into()));
    }
    let mut cols = Vec::new();
    let mut vals = Vec::new();
    for f in fields {
        let sc = validate_identifier(&f.column, "column")?;
        cols.push(quote_ident(&sc, &spec.engine));
        vals.push(match f.value.as_deref() {
            Some(v) => sql_escape_literal(v, &spec.engine),
            None => "NULL".to_string(),
        });
    }
    let qtbl = quote_ident(&safe_tbl, &spec.engine);
    let sql = format!(
        "INSERT INTO {qtbl} ({}) VALUES ({});",
        cols.join(", "),
        vals.join(", ")
    );
    exec_sql_raw(pool, server_id, spec, &sql, false, 15).await?;
    Ok(format!("Đã thêm 1 dòng mới vào {safe_tbl}."))
}

pub async fn delete_rows(
    pool: &SshPool,
    server_id: &str,
    spec: &DbConnSpec,
    table: &str,
    pk_col: &str,
    pk_vals: &[String],
) -> AppResult<String> {
    let safe_tbl = validate_identifier(table, "table name")?;
    let safe_pk = validate_identifier(pk_col, "primary key")?;
    if pk_vals.is_empty() {
        return Err(AppError::InvalidInput("Chưa chọn dòng nào để xóa.".into()));
    }
    let qtbl = quote_ident(&safe_tbl, &spec.engine);
    let qpk = quote_ident(&safe_pk, &spec.engine);
    let list: Vec<String> = pk_vals
        .iter()
        .map(|v| sql_escape_literal(v, &spec.engine))
        .collect();
    let sql = format!("DELETE FROM {qtbl} WHERE {qpk} IN ({});", list.join(", "));
    exec_sql_raw(pool, server_id, spec, &sql, false, 15).await?;
    Ok(format!("Đã xóa {} dòng khỏi {safe_tbl}.", pk_vals.len()))
}

pub async fn create_database(
    pool: &SshPool,
    server_id: &str,
    spec: &DbConnSpec,
    db_name: &str,
) -> AppResult<String> {
    let safe_db = validate_identifier(db_name, "database name")?;
    let qdb = quote_ident(&safe_db, &spec.engine);
    let sql = if spec.engine == "mysql" {
        format!("CREATE DATABASE {qdb} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;")
    } else {
        format!("CREATE DATABASE {qdb};")
    };
    let mut root_spec = spec.clone();
    if root_spec.engine == "mysql" {
        root_spec.database.clear();
    } else {
        root_spec.database = "postgres".into();
    }
    exec_sql_raw(pool, server_id, &root_spec, &sql, false, 15).await?;
    Ok(format!("Đã tạo database {safe_db}."))
}

pub async fn table_maintenance(
    pool: &SshPool,
    server_id: &str,
    spec: &DbConnSpec,
    table: &str,
    action: &str,
) -> AppResult<String> {
    let safe_tbl = validate_identifier(table, "table name")?;
    let qtbl = quote_ident(&safe_tbl, &spec.engine);
    let sql = match action {
        "truncate" => format!("TRUNCATE TABLE {qtbl};"),
        "drop" => format!("DROP TABLE {qtbl};"),
        other => return Err(AppError::InvalidInput(format!("Unsupported action: {other}"))),
    };
    exec_sql_raw(pool, server_id, spec, &sql, false, 20).await?;
    Ok(format!("Đã thực hiện {} trên bảng {safe_tbl}.", action.to_uppercase()))
}

pub async fn export_sql_dump(
    pool: &SshPool,
    server_id: &str,
    spec: &DbConnSpec,
    table_opt: Option<&str>,
    local_path: &str,
) -> AppResult<u64> {
    let db_name = validate_identifier(&spec.database, "database name")?;
    let host = if spec.host.trim().is_empty() { "127.0.0.1" } else { spec.host.trim() };
    let tmp_file = format!("/tmp/hostdeck_sqldump_{}.sql", Uuid::new_v4().simple());

    let inner = match spec.engine.as_str() {
        "mysql" => {
            let port = if spec.port == 0 { 3306 } else { spec.port };
            let user = if spec.username.trim().is_empty() { "root" } else { spec.username.trim() };
            let tbl_part = match table_opt.map(str::trim).filter(|s| !s.is_empty()) {
                Some(t) => format!(" {}", shell_quote(&validate_identifier(t, "table")?)),
                None => String::new(),
            };
            format!(
                "MYSQL_PWD={} mysqldump -h {} -P {port} -u {} --single-transaction --quick {}{tbl_part}",
                shell_quote(&spec.password),
                shell_quote(host),
                shell_quote(user),
                shell_quote(&db_name),
            )
        }
        "postgres" => {
            let port = if spec.port == 0 { 5432 } else { spec.port };
            let user = if spec.username.trim().is_empty() { "postgres" } else { spec.username.trim() };
            let tbl_part = match table_opt.map(str::trim).filter(|s| !s.is_empty()) {
                Some(t) => format!(" -t {}", shell_quote(&validate_identifier(t, "table")?)),
                None => String::new(),
            };
            format!(
                "PGPASSWORD={} pg_dump -h {} -p {port} -U {} -d {}{tbl_part}",
                shell_quote(&spec.password),
                shell_quote(host),
                shell_quote(user),
                shell_quote(&db_name),
            )
        }
        other => return Err(AppError::InvalidInput(format!("SQL export not supported for {other}"))),
    };

    let wrapped = wrap_docker(spec, &inner)?;
    let full = format!("umask 077; {wrapped} > {}", shell_quote(&tmp_file));
    let out = pool.exec_command(server_id, &full, 180).await?;
    if out.exit_code != 0 {
        let _ = pool
            .exec_command(server_id, &format!("rm -f {}", shell_quote(&tmp_file)), 10)
            .await;
        return Err(AppError::Ssh(format!(
            "Export SQL thất bại: {}{}",
            out.stdout, out.stderr
        )));
    }
    let dl = sftp::download_file(pool, server_id, &tmp_file, local_path).await;
    let _ = pool
        .exec_command(server_id, &format!("rm -f {}", shell_quote(&tmp_file)), 10)
        .await;
    dl
}

pub async fn redis_set_key(
    pool: &SshPool,
    server_id: &str,
    spec: &DbConnSpec,
    key: &str,
    value: &str,
    ttl_secs: Option<i64>,
) -> AppResult<String> {
    let k = key.trim();
    if k.is_empty() {
        return Err(AppError::InvalidInput("Redis key không được trống.".into()));
    }
    let mut args = format!("SET {} {}", shell_quote(k), shell_quote(value));
    if let Some(ttl) = ttl_secs.filter(|&t| t > 0) {
        args.push_str(&format!(" EX {ttl}"));
    }
    let cmd = build_redis_cmd(spec, &args)?;
    let out = pool.exec_command(server_id, &cmd, 10).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!("Redis SET error: {}", out.stderr.trim())));
    }
    Ok(format!("Đã lưu key {k}."))
}

pub async fn redis_delete_key(
    pool: &SshPool,
    server_id: &str,
    spec: &DbConnSpec,
    key: &str,
) -> AppResult<String> {
    let k = key.trim();
    if k.is_empty() {
        return Err(AppError::InvalidInput("Redis key không được trống.".into()));
    }
    let cmd = build_redis_cmd(spec, &format!("DEL {}", shell_quote(k)))?;
    let out = pool.exec_command(server_id, &cmd, 10).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!("Redis DEL error: {}", out.stderr.trim())));
    }
    Ok(format!("Đã xóa key {k}."))
}

pub async fn preview_table(
    pool: &SshPool,
    server_id: &str,
    spec: &DbConnSpec,
    table: &str,
    limit: u32,
) -> AppResult<DbQueryResult> {
    let lim = limit.clamp(1, 200);
    match spec.engine.as_str() {
        "mysql" => {
            let safe_tbl = validate_identifier(table, "table name")?;
            let sql = format!("SELECT * FROM `{safe_tbl}` LIMIT {lim};");
            run_query(pool, server_id, spec, &sql, true).await
        }
        "postgres" => {
            let safe_tbl = validate_identifier(table, "table name")?;
            let sql = format!("SELECT * FROM \"{safe_tbl}\" LIMIT {lim};");
            run_query(pool, server_id, spec, &sql, true).await
        }
        "redis" => {
            let t0 = Instant::now();
            let k = table.trim();
            if k.is_empty() {
                return Err(AppError::InvalidInput("Redis key is required.".into()));
            }
            let host = if spec.host.trim().is_empty() { "127.0.0.1" } else { spec.host.trim() };
            let port = if spec.port == 0 { 6379 } else { spec.port };
            let db_idx = spec.database.trim().parse::<u16>().unwrap_or(0);
            let auth = if spec.password.is_empty() {
                String::new()
            } else {
                format!("REDISCLI_AUTH={} ", shell_quote(&spec.password))
            };
            let cli = format!("{auth}redis-cli --raw -h {} -p {port} -n {db_idx}", shell_quote(host));
            let inner = format!(
                "T=$({cli} TYPE {q}); echo \"TYPE:$T\"; echo \"TTL:$({cli} TTL {q})\"; case \"$T\" in string) {cli} GET {q};; hash) {cli} HGETALL {q};; list) {cli} LRANGE {q} 0 49;; set) {cli} SMEMBERS {q};; zset) {cli} ZRANGE {q} 0 49 WITHSCORES;; *) echo '(unsupported type)';; esac",
                q = shell_quote(k)
            );
            let full = wrap_docker(spec, &inner)?;
            let out = pool.exec_command(server_id, &full, 10).await?;
            let mut lines = out.stdout.lines();
            let ktype = lines.next().unwrap_or("").strip_prefix("TYPE:").unwrap_or("unknown").to_string();
            let ttl = lines.next().unwrap_or("").strip_prefix("TTL:").unwrap_or("-1").to_string();
            let val: String = lines.collect::<Vec<_>>().join("\n");
            Ok(DbQueryResult {
                columns: vec!["Key".into(), "Type".into(), "TTL (s)".into(), "Value".into()],
                rows: vec![vec![k.to_string(), ktype, ttl, val]],
                raw: out.stdout,
                row_count: 1,
                duration_ms: t0.elapsed().as_millis() as u64,
            })
        }
        other => Err(AppError::InvalidInput(format!("Unsupported DB engine: {other}"))),
    }
}

pub async fn run_query(
    pool: &SshPool,
    server_id: &str,
    spec: &DbConnSpec,
    query: &str,
    readonly_only: bool,
) -> AppResult<DbQueryResult> {
    let t0 = Instant::now();
    let q = query.trim();
    if q.is_empty() {
        return Err(AppError::InvalidInput("Query cannot be empty.".into()));
    }

    match spec.engine.as_str() {
        "mysql" | "postgres" => {
            if readonly_only {
                validate_readonly_sql(q)?;
            }
            let stdout = exec_sql(pool, server_id, spec, q, true, 30, readonly_only).await?;
            let (columns, rows) = parse_tsv_table(&stdout, true);
            let row_count = rows.len();
            Ok(DbQueryResult {
                columns,
                rows,
                raw: stdout.chars().take(32_000).collect(),
                row_count,
                duration_ms: t0.elapsed().as_millis() as u64,
            })
        }
        "redis" => {
            let tokens: Vec<&str> = q.split_whitespace().collect();
            let verb = tokens.first().map(|s| s.to_ascii_uppercase()).unwrap_or_default();
            if readonly_only {
                let allowed = [
                    "GET", "TTL", "PTTL", "TYPE", "KEYS", "SCAN", "DBSIZE", "INFO", "PING",
                    "HGETALL", "LRANGE", "SMEMBERS", "ZRANGE", "LLEN", "SCARD", "HLEN",
                ];
                if !allowed.contains(&verb.as_str()) {
                    return Err(AppError::InvalidInput(format!(
                        "Redis command '{verb}' is blocked in read-only mode."
                    )));
                }
            }
            let quoted_args = tokens.iter().map(|t| shell_quote(t)).collect::<Vec<_>>().join(" ");
            let cmd = build_redis_cmd(spec, &quoted_args)?;
            let out = pool.exec_command(server_id, &cmd, 15).await?;
            if out.exit_code != 0 {
                return Err(AppError::Ssh(format!("Redis error: {}", out.stderr.trim())));
            }
            let rows: Vec<Vec<String>> = out
                .stdout
                .lines()
                .take(300)
                .map(|l| vec![l.to_string()])
                .collect();
            let row_count = rows.len();
            Ok(DbQueryResult {
                columns: vec!["Result".into()],
                rows,
                raw: out.stdout.chars().take(32_000).collect(),
                row_count,
                duration_ms: t0.elapsed().as_millis() as u64,
            })
        }
        other => Err(AppError::InvalidInput(format!("Unsupported DB engine: {other}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn readonly_sql_validator_blocks_mutations_and_allows_selects() {
        assert!(validate_readonly_sql("SELECT id, email FROM users LIMIT 10;").is_ok());
        assert!(validate_readonly_sql("SHOW TABLES").is_ok());
        assert!(validate_readonly_sql("EXPLAIN SELECT * FROM orders").is_ok());
        assert!(validate_readonly_sql("WITH top AS (SELECT 1) SELECT * FROM top").is_ok());

        assert!(validate_readonly_sql("DELETE FROM users WHERE id = 1").is_err());
        assert!(validate_readonly_sql("DROP TABLE users").is_err());
        assert!(validate_readonly_sql("UPDATE users SET role = 'admin'").is_err());
        assert!(validate_readonly_sql("SELECT 1; DROP TABLE users;").is_err());
        assert!(validate_readonly_sql("SELECT * FROM users INTO OUTFILE '/tmp/x'").is_err());
        for sql in [
            r"SELECT 1 \! id",
            r"SELECT 1 \T /tmp/x",
            "SELECT 'x' INTO DUMPFILE '/tmp/x'",
            "SELECT * INTO new_table FROM users",
            "SELECT 1 /*!50000INTO OUTFILE '/tmp/x'*/",
            "SELECT lo_export(1, '/tmp/x')",
            "SELECT pg_read_file('/etc/passwd')",
            "SELECT \"pg_read_file\"('/etc/passwd')",
            "SELECT U&\"!0070g_read_file\" UESCAPE '!'",
            "SELECT pg_terminate_backend(1)",
            "SELECT query_to_xml('x', true, true, '')",
            "SELECT dblink_exec('x', 'y')",
            "SELECT 1\ndelimiter zz\nsystem id",
            "SELECT * FROM ts_stat('SELECT to_tsvector(pg_re'||'ad_file(''/etc/passwd''))')",
            "SELECT lo_open(1, 131072)",
        ] {
            assert!(validate_readonly_sql(sql).is_err(), "should block: {sql}");
        }
        assert_eq!(single_line("SELECT 1\r\nsystem id"), "SELECT 1  system id");
        assert!(validate_readonly_sql("SELECT copy_count, updated_at FROM loans").is_ok());
        assert!(validate_readonly_sql("SELECT * FROM pg_stat_activity").is_ok());
    }

    fn spec(engine: &str, database: &str) -> DbConnSpec {
        DbConnSpec {
            engine: engine.into(),
            host: String::new(),
            port: 0,
            username: String::new(),
            password: String::new(),
            database: database.into(),
            docker_container: String::new(),
        }
    }

    #[test]
    fn composite_primary_keys_disable_row_editing() {
        assert_eq!(single_primary_key("id\n").as_deref(), Some("id"));
        assert_eq!(single_primary_key("order_id\nitem_id\n"), None);
        assert_eq!(single_primary_key("\n"), None);
    }

    #[test]
    fn readonly_sessions_are_enforced_by_the_database_server() {
        let my = build_mysql_cmd(&spec("mysql", "app"), "SELECT 1", true, true).unwrap();
        assert!(my.contains("SET SESSION TRANSACTION READ ONLY"));
        let pg = build_postgres_cmd(&spec("postgres", "app"), "SELECT 1", true, true).unwrap();
        assert!(pg.starts_with("PGOPTIONS='-c default_transaction_read_only=on' "));
        let rw = build_mysql_cmd(&spec("mysql", "app"), "SELECT 1", true, false).unwrap();
        assert!(!rw.contains("READ ONLY"));
    }

    #[test]
    fn database_name_cannot_inject_client_options() {
        assert!(build_mysql_cmd(&spec("mysql", "--tee=/tmp/x"), "SELECT 1", true, true).is_err());
        let conninfo = "host=evil options='-c default_transaction_read_only=off'";
        assert!(build_postgres_cmd(&spec("postgres", conninfo), "SELECT 1", true, true).is_err());
        assert!(build_postgres_cmd(&spec("postgres", "my-app_db"), "SELECT 1", true, true).is_ok());
    }

    #[test]
    fn parses_tsv_query_output() {
        let raw = "id\tname\tactive\n1\tAlice\t1\n2\tBob\t0\n";
        let (cols, rows) = parse_tsv_table(raw, true);
        assert_eq!(cols, vec!["id", "name", "active"]);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0][1], "Alice");
    }

    #[test]
    fn escapes_sql_literals_safely() {
        assert_eq!(sql_escape_literal("O'Reilly", "postgres"), "'O''Reilly'");
        assert_eq!(sql_escape_literal("a\\b'c", "mysql"), "'a\\\\b\\'c'");
    }

    #[test]
    fn discovers_docker_and_host_databases() {
        let raw = "===DOCKER===\npg-main\tpostgres:16-alpine\t5432/tcp\ncache-1\tredis:7\t6379/tcp\n===PORTS===\nLISTEN 0 128 127.0.0.1:3306 0.0.0.0:*\n";
        let found = parse_discovered_services(raw);
        assert_eq!(found.len(), 3);
        assert_eq!(found[0].engine, "postgres");
        assert_eq!(found[0].docker_container, "pg-main");
        assert_eq!(found[1].engine, "redis");
        assert_eq!(found[2].engine, "mysql");
        assert_eq!(found[2].source, "host");
    }
}
