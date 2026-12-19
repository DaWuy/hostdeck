export function formatBytes(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB", "PB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
  return `${(bytes / Math.pow(k, i)).toFixed(i === 0 ? 0 : decimals)} ${sizes[i]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  return `${formatBytes(Math.max(0, bytesPerSec))}/s`;
}

export function formatUptime(totalSecs: number): string {
  if (!Number.isFinite(totalSecs) || totalSecs < 0) return "—";
  const days = Math.floor(totalSecs / 86400);
  const hours = Math.floor((totalSecs % 86400) / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m ${Math.floor(totalSecs % 60)}s`;
}

export function formatTime(epochSecs: number): string {
  if (!epochSecs) return "—";
  const ms = epochSecs > 1e12 ? epochSecs : epochSecs * 1000;
  return new Date(ms).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function formatDateTime(epochSecs: number): string {
  if (!epochSecs) return "—";
  const ms = epochSecs > 1e12 ? epochSecs : epochSecs * 1000;
  return new Date(ms).toLocaleString([], {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function guessMonacoLanguage(path: string): string {
  const lower = path.toLowerCase();
  const base = lower.split("/").pop() ?? lower;
  if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
  if (base.endsWith(".yml") || base.endsWith(".yaml")) return "yaml";
  if (base.endsWith(".json")) return "json";
  if (base.endsWith(".sh") || base.endsWith(".bash") || base.endsWith(".zsh") || base === ".bashrc" || base === ".profile") return "shell";
  if (base.endsWith(".toml")) return "ini";
  if (base.endsWith(".ini") || base.endsWith(".service") || base.endsWith(".timer") || base.endsWith(".socket")) return "ini";
  if (base.endsWith(".conf") || base.endsWith(".cfg") || base.includes("nginx") || base.includes("sshd_config")) return "ini";
  if (base.endsWith(".env") || base.startsWith(".env.")) return "ini";
  if (base.endsWith(".py")) return "python";
  if (base.endsWith(".rs")) return "rust";
  if (base.endsWith(".go")) return "go";
  if (base.endsWith(".ts") || base.endsWith(".tsx")) return "typescript";
  if (base.endsWith(".js") || base.endsWith(".mjs") || base.endsWith(".cjs")) return "javascript";
  if (base.endsWith(".sql")) return "sql";
  if (base.endsWith(".xml") || base.endsWith(".html")) return "xml";
  if (base.endsWith(".md")) return "markdown";
  return "plaintext";
}

export function extractErrorMessage(err: unknown): string {
  if (typeof err === "string") return err;
  if (err && typeof err === "object" && "message" in err) {
    return String((err as { message: unknown }).message);
  }
  return String(err);
}

export function maskHost(host: string, hideIps: boolean): string {
  if (!hideIps) return host;
  return "•••.•••.•••.•••";
}
