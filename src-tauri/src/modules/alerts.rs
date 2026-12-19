use std::time::Duration;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::models::ServerMetrics;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlertChannel {
    pub id: String,
    pub name: String,
    pub kind: String, // "telegram" | "discord" | "webhook"
    pub enabled: bool,
    pub target_preview: String, // masked URL or chat_id
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertAlertChannelInput {
    pub id: Option<String>,
    pub name: String,
    pub kind: String,
    pub enabled: bool,
    pub webhook_url: Option<String>,
    pub telegram_bot_token: Option<String>,
    pub telegram_chat_id: Option<String>,
}

/// Decrypted channel configuration used for actual HTTP delivery
#[derive(Debug, Clone)]
pub struct DecryptedChannelSecret {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub enabled: bool,
    pub webhook_url: String,
    pub telegram_bot_token: String,
    pub telegram_chat_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlertRule {
    pub id: String,
    pub name: String,
    pub server_id: String, // "*" for all servers or specific UUID
    pub metric: String,    // "cpu_pct" | "mem_pct" | "disk_pct" | "load1"
    pub threshold: f64,
    pub cooldown_mins: u32,
    pub enabled: bool,
    pub last_triggered_at: Option<i64>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertAlertRuleInput {
    pub id: Option<String>,
    pub name: String,
    pub server_id: String,
    pub metric: String,
    pub threshold: f64,
    pub cooldown_mins: u32,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlertEvent {
    pub id: String,
    pub rule_id: String,
    pub rule_name: String,
    pub server_id: String,
    pub server_name: String,
    pub metric: String,
    pub observed_value: f64,
    pub threshold: f64,
    pub severity: String, // "warning" | "critical"
    pub message: String,
    pub delivered_channels: u32,
    pub created_at: i64,
}

pub fn evaluate_metrics_against_rules(
    db: &Database,
    server_id: &str,
    server_name: &str,
    metrics: &ServerMetrics,
) -> AppResult<Vec<AlertEvent>> {
    let rules = db.list_alert_rules()?;
    let now = Utc::now().timestamp();
    let mut triggered = Vec::new();

    let mem_pct = if metrics.mem_total_mb > 0.0 {
        (metrics.mem_used_mb / metrics.mem_total_mb * 100.0).clamp(0.0, 100.0)
    } else {
        0.0
    };
    let disk_pct = metrics
        .disks
        .iter()
        .find(|d| d.mount_point == "/")
        .or_else(|| metrics.disks.first())
        .map(|d| d.used_pct)
        .unwrap_or(0.0);

    for rule in rules {
        if !rule.enabled {
            continue;
        }
        if rule.server_id != "*" && rule.server_id != server_id {
            continue;
        }
        if let Some(last_ts) = rule.last_triggered_at {
            if now - last_ts < (rule.cooldown_mins as i64) * 60 {
                continue;
            }
        }

        let (observed, unit) = match rule.metric.as_str() {
            "cpu_pct" => (metrics.cpu_pct, "%"),
            "mem_pct" => (mem_pct, "%"),
            "disk_pct" => (disk_pct, "%"),
            "load1" => (metrics.load1, ""),
            _ => continue,
        };

        if observed >= rule.threshold {
            let severity = if observed >= rule.threshold + 10.0 || observed >= 95.0 {
                "critical"
            } else {
                "warning"
            };
            let msg = format!(
                "[NodePilot {}] {} on {} ({}): {:.1}{} >= threshold {:.1}{}",
                severity.to_uppercase(),
                rule.name,
                server_name,
                metrics.hostname,
                observed,
                unit,
                rule.threshold,
                unit
            );

            let ev = AlertEvent {
                id: Uuid::new_v4().to_string(),
                rule_id: rule.id.clone(),
                rule_name: rule.name.clone(),
                server_id: server_id.to_string(),
                server_name: server_name.to_string(),
                metric: rule.metric.clone(),
                observed_value: (observed * 10.0).round() / 10.0,
                threshold: rule.threshold,
                severity: severity.to_string(),
                message: msg,
                delivered_channels: 0,
                created_at: now,
            };

            db.mark_alert_rule_triggered(&rule.id, now)?;
            db.insert_alert_event(&ev)?;
            triggered.push(ev);
        }
    }

    Ok(triggered)
}

pub async fn dispatch_to_channels(
    channels: &[DecryptedChannelSecret],
    title: &str,
    message: &str,
) -> (u32, Vec<String>) {
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
    {
        Ok(c) => c,
        Err(e) => return (0, vec![format!("HTTP client error: {e}")]),
    };

    let mut delivered = 0u32;
    let mut errors = Vec::new();

    for ch in channels.iter().filter(|c| c.enabled) {
        let res = match ch.kind.as_str() {
            "telegram" => {
                let url = format!(
                    "https://api.telegram.org/bot{}/sendMessage",
                    ch.telegram_bot_token.trim()
                );
                let body = serde_json::json!({
                    "chat_id": ch.telegram_chat_id.trim(),
                    "text": format!("🚨 {title}\n{message}"),
                });
                client.post(&url).json(&body).send().await
            }
            "discord" => {
                let body = serde_json::json!({
                    "username": "NodePilot Alerts",
                    "embeds": [{
                        "title": title,
                        "description": message,
                        "color": 15158332
                    }]
                });
                client.post(ch.webhook_url.trim()).json(&body).send().await
            }
            "webhook" => {
                let body = serde_json::json!({
                    "source": "nodepilot",
                    "title": title,
                    "text": message,
                    "message": message,
                    "timestamp": Utc::now().to_rfc3339()
                });
                client.post(ch.webhook_url.trim()).json(&body).send().await
            }
            _ => continue,
        };

        match res {
            Ok(resp) if resp.status().is_success() => delivered += 1,
            Ok(resp) => errors.push(format!("{} returned HTTP {}", ch.name, resp.status())),
            Err(e) => errors.push(format!("{} failed: {e}", ch.name)),
        }
    }

    (delivered, errors)
}

pub async fn send_test_channel(channel: &DecryptedChannelSecret) -> AppResult<String> {
    let mut clone = channel.clone();
    clone.enabled = true;
    let (ok, errs) = dispatch_to_channels(
        &[clone],
        "NodePilot Test Notification",
        "Your alert channel is configured and reachable from NodePilot Desktop.",
    )
    .await;
    if ok > 0 {
        Ok(format!("Test notification delivered via '{}'.", channel.name))
    } else {
        Err(AppError::Ssh(
            errs.into_iter()
                .next()
                .unwrap_or_else(|| "Delivery failed".into()),
        ))
    }
}
