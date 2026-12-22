use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::models::ExecCommandOutput;
use crate::modules::{shell_quote, validate_safe_path};
use crate::ssh::pool::SshPool;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerContainer {
    pub id: String,
    pub name: String,
    pub image: String,
    pub state: String, // running | exited | paused | restarting
    pub status: String,
    pub ports: String,
    pub cpu_pct: String,
    pub mem_usage: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerImage {
    pub id: String,
    pub repository: String,
    pub tag: String,
    pub size: String,
    pub created_since: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerVolume {
    pub name: String,
    pub driver: String,
    pub mountpoint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerNetwork {
    pub id: String,
    pub name: String,
    pub driver: String,
    pub scope: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerComposeStack {
    pub name: String,
    pub status: String,
    pub config_files: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerOverview {
    pub installed: bool,
    pub running: bool,
    pub server_version: String,
    pub compose_version: String,
    pub containers: Vec<DockerContainer>,
    pub images: Vec<DockerImage>,
    pub volumes: Vec<DockerVolume>,
    pub networks: Vec<DockerNetwork>,
    pub stacks: Vec<DockerComposeStack>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeployComposeInput {
    pub stack_name: String,
    pub stack_dir: String,
    pub compose_yaml: String,
    pub env_content: String,
    pub pull_first: bool,
}

pub fn validate_docker_identifier(val: &str) -> AppResult<&str> {
    let t = val.trim();
    if t.is_empty() || t.len() > 128 {
        return Err(AppError::InvalidInput("Invalid Docker identifier length.".into()));
    }
    if !t
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/' | ':' | '@'))
    {
        return Err(AppError::InvalidInput(format!(
            "Unsafe characters in Docker identifier: {t}"
        )));
    }
    Ok(t)
}

pub const DOCKER_OVERVIEW_CMD: &str = r#"if ! command -v docker >/dev/null 2>&1; then
  echo "DOCKER_NOT_INSTALLED"
  exit 0
fi
echo "===VER==="
docker version --format '{{.Server.Version}}' 2>/dev/null || echo "DOCKER_STOPPED"
echo "===COMPOSE_VER==="
docker compose version --short 2>/dev/null || echo "none"
echo "===CONTAINERS==="
docker ps -a --format '{{.ID}}|{{.Names}}|{{.Image}}|{{.State}}|{{.Status}}|{{.Ports}}' 2>/dev/null || true
echo "===STATS==="
docker stats --no-stream --format '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}' 2>/dev/null || true
echo "===IMAGES==="
docker images --format '{{.ID}}|{{.Repository}}|{{.Tag}}|{{.Size}}|{{.CreatedSince}}' 2>/dev/null || true
echo "===VOLUMES==="
docker volume ls --format '{{.Name}}|{{.Driver}}|{{.Mountpoint}}' 2>/dev/null || true
echo "===NETWORKS==="
docker network ls --format '{{.ID}}|{{.Name}}|{{.Driver}}|{{.Scope}}' 2>/dev/null || true
echo "===STACKS==="
docker compose ls --all --format '{{.Name}}|{{.Status}}|{{.ConfigFiles}}' 2>/dev/null || true"#;

pub async fn get_overview(pool: &SshPool, server_id: &str) -> AppResult<DockerOverview> {
    let out = pool.exec_command(server_id, DOCKER_OVERVIEW_CMD, 20).await?;
    Ok(parse_docker_overview(&out.stdout))
}

pub async fn container_action(
    pool: &SshPool,
    server_id: &str,
    container_id: &str,
    action: &str,
) -> AppResult<String> {
    let safe_id = validate_docker_identifier(container_id)?;
    let cmd = match action {
        "start" | "stop" | "restart" | "pause" | "unpause" => {
            format!("docker {action} {safe_id} 2>&1")
        }
        "remove" => format!("docker rm -f {safe_id} 2>&1"),
        other => {
            return Err(AppError::InvalidInput(format!(
                "Unsupported container action: {other}"
            )))
        }
    };
    let out = pool.exec_command(server_id, &cmd, 30).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!(
            "docker {action} {safe_id} failed: {}{}",
            out.stdout, out.stderr
        )));
    }
    Ok(format!("Container '{safe_id}': {action} succeeded."))
}

pub async fn container_logs(
    pool: &SshPool,
    server_id: &str,
    container_id: &str,
    tail: u32,
) -> AppResult<String> {
    let safe_id = validate_docker_identifier(container_id)?;
    let n = tail.clamp(10, 1000);
    let cmd = format!("docker logs --tail {n} --timestamps {safe_id} 2>&1");
    let out = pool.exec_command(server_id, &cmd, 15).await?;
    Ok(out.stdout)
}

pub async fn pull_image(pool: &SshPool, server_id: &str, image: &str) -> AppResult<ExecCommandOutput> {
    let safe_img = validate_docker_identifier(image)?;
    let cmd = format!("docker pull {safe_img} 2>&1");
    pool.exec_command(server_id, &cmd, 120).await
}

pub async fn remove_image(pool: &SshPool, server_id: &str, image_id: &str) -> AppResult<String> {
    let safe_id = validate_docker_identifier(image_id)?;
    let cmd = format!("docker rmi -f {safe_id} 2>&1");
    let out = pool.exec_command(server_id, &cmd, 25).await?;
    if out.exit_code != 0 {
        return Err(AppError::Ssh(format!(
            "docker rmi failed: {}{}",
            out.stdout, out.stderr
        )));
    }
    Ok(format!("Removed image {safe_id}"))
}

pub async fn prune_system(pool: &SshPool, server_id: &str) -> AppResult<ExecCommandOutput> {
    pool.exec_command(server_id, "docker system prune -f 2>&1", 60)
        .await
}

pub async fn deploy_compose_stack(
    pool: &SshPool,
    server_id: &str,
    input: &DeployComposeInput,
) -> AppResult<ExecCommandOutput> {
    let stack_name = input.stack_name.trim();
    if stack_name.is_empty()
        || !stack_name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
    {
        return Err(AppError::InvalidInput(
            "Stack name must contain only letters, digits, '-' or '_'.".into(),
        ));
    }
    let dir = if input.stack_dir.trim().is_empty() {
        format!("/opt/stacks/{stack_name}")
    } else {
        validate_safe_path(input.stack_dir.trim())?.to_string()
    };

    let pull_step = if input.pull_first {
        "docker compose pull && "
    } else {
        ""
    };

    // The form cannot show an existing .env, so an empty field means "keep it", not "erase it".
    let env_step = if input.env_content.trim().is_empty() {
        String::new()
    } else {
        format!("printf '%s' {} > .env && ", shell_quote(&input.env_content))
    };
    let cmd = format!(
        "mkdir -p {d} && cd {d} && umask 077 && \
         for f in docker-compose.yml .env; do [ ! -f $f ] || cp -p $f $f.hostdeck.bak || exit 1; done && \
         printf '%s' {yaml} > docker-compose.yml && {env_step}{pull_step}docker compose -p {p} up -d 2>&1",
        d = shell_quote(&dir),
        yaml = shell_quote(&input.compose_yaml),
        p = shell_quote(stack_name),
    );
    pool.exec_command(server_id, &cmd, 120).await
}

pub async fn compose_stack_action(
    pool: &SshPool,
    server_id: &str,
    stack_name: &str,
    config_file: &str,
    action: &str,
) -> AppResult<ExecCommandOutput> {
    let safe_name = validate_docker_identifier(stack_name)?;
    let safe_cfg = validate_safe_path(config_file)?;
    let dir = safe_cfg
        .rsplit_once('/')
        .map(|(d, _)| if d.is_empty() { "/" } else { d })
        .unwrap_or("/");
    let sub = match action {
        "up" => "up -d".to_string(),
        "down" => "down".to_string(),
        "restart" => "restart".to_string(),
        "pull_up" => format!("pull && docker compose -p {} up -d", shell_quote(safe_name)),
        other => {
            return Err(AppError::InvalidInput(format!(
                "Unsupported compose action: {other}"
            )))
        }
    };
    let cmd = format!(
        "cd {} && docker compose -p {} {sub} 2>&1",
        shell_quote(dir),
        shell_quote(safe_name)
    );
    pool.exec_command(server_id, &cmd, 120).await
}

pub fn parse_docker_overview(raw: &str) -> DockerOverview {
    if raw.contains("DOCKER_NOT_INSTALLED") {
        return DockerOverview {
            installed: false,
            running: false,
            server_version: String::new(),
            compose_version: String::new(),
            containers: Vec::new(),
            images: Vec::new(),
            volumes: Vec::new(),
            networks: Vec::new(),
            stacks: Vec::new(),
        };
    }

    let mut secs: HashMap<String, String> = HashMap::new();
    let mut cur: Option<String> = None;
    let mut buf = String::new();
    for line in raw.lines() {
        let t = line.trim();
        if t.starts_with("===") && t.ends_with("===") && t.len() > 6 {
            if let Some(k) = cur.take() {
                secs.insert(k, std::mem::take(&mut buf));
            }
            cur = Some(t.trim_matches('=').to_string());
        } else if cur.is_some() {
            buf.push_str(line);
            buf.push('\n');
        }
    }
    if let Some(k) = cur {
        secs.insert(k, buf);
    }

    let ver = secs
        .get("VER")
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let running = !ver.is_empty() && ver != "DOCKER_STOPPED";
    let compose_version = secs
        .get("COMPOSE_VER")
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| "none".into());

    let mut stats_map: HashMap<String, (String, String)> = HashMap::new();
    if let Some(st) = secs.get("STATS") {
        for line in st.lines() {
            let p: Vec<&str> = line.split('|').collect();
            if p.len() >= 3 {
                stats_map.insert(
                    p[0].trim().to_string(),
                    (p[1].trim().to_string(), p[2].trim().to_string()),
                );
            }
        }
    }

    let mut containers = Vec::new();
    if let Some(cs) = secs.get("CONTAINERS") {
        for line in cs.lines() {
            let p: Vec<&str> = line.split('|').collect();
            if p.len() >= 5 {
                let name = p[1].trim().to_string();
                let (cpu_pct, mem_usage) = stats_map
                    .get(&name)
                    .cloned()
                    .unwrap_or_else(|| ("0.0%".into(), "0B / 0B".into()));
                containers.push(DockerContainer {
                    id: p[0].trim().to_string(),
                    name,
                    image: p[2].trim().to_string(),
                    state: p[3].trim().to_lowercase(),
                    status: p[4].trim().to_string(),
                    ports: p.get(5).copied().unwrap_or("").trim().to_string(),
                    cpu_pct,
                    mem_usage,
                });
            }
        }
    }

    let mut images = Vec::new();
    if let Some(im) = secs.get("IMAGES") {
        for line in im.lines() {
            let p: Vec<&str> = line.split('|').collect();
            if p.len() >= 5 {
                images.push(DockerImage {
                    id: p[0].trim().to_string(),
                    repository: p[1].trim().to_string(),
                    tag: p[2].trim().to_string(),
                    size: p[3].trim().to_string(),
                    created_since: p[4].trim().to_string(),
                });
            }
        }
    }

    let mut volumes = Vec::new();
    if let Some(vs) = secs.get("VOLUMES") {
        for line in vs.lines() {
            let p: Vec<&str> = line.split('|').collect();
            if p.len() >= 2 {
                volumes.push(DockerVolume {
                    name: p[0].trim().to_string(),
                    driver: p[1].trim().to_string(),
                    mountpoint: p.get(2).copied().unwrap_or("").trim().to_string(),
                });
            }
        }
    }

    let mut networks = Vec::new();
    if let Some(ns) = secs.get("NETWORKS") {
        for line in ns.lines() {
            let p: Vec<&str> = line.split('|').collect();
            if p.len() >= 4 {
                networks.push(DockerNetwork {
                    id: p[0].trim().to_string(),
                    name: p[1].trim().to_string(),
                    driver: p[2].trim().to_string(),
                    scope: p[3].trim().to_string(),
                });
            }
        }
    }

    let mut stacks = Vec::new();
    if let Some(sts) = secs.get("STACKS") {
        for line in sts.lines() {
            let p: Vec<&str> = line.split('|').collect();
            if p.len() >= 3 {
                stacks.push(DockerComposeStack {
                    name: p[0].trim().to_string(),
                    status: p[1].trim().to_string(),
                    config_files: p[2].trim().to_string(),
                });
            }
        }
    }

    DockerOverview {
        installed: true,
        running,
        server_version: ver,
        compose_version,
        containers,
        images,
        volumes,
        networks,
        stacks,
    }
}
