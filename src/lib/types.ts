export interface VaultStatus {
  initialized: boolean;
  unlocked: boolean;
}

export type AuthType = "password" | "key" | "saved_key";

export interface ServerRecord {
  id: string;
  name: string;
  groupName: string;
  tags: string[];
  host: string;
  port: number;
  username: string;
  authType: AuthType;
  sshKeyId: string | null;
  jumpServerId: string | null;
  cloudflareTunnel: boolean;
  cloudflaredPath: string | null;
  hostKeyFingerprint: string | null;
  osInfo: string | null;
  notes: string;
  hasPassword: boolean;
  hasPrivateKey: boolean;
  hasPassphrase: boolean;
  connected: boolean;
  latencyMs: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface UpsertServerInput {
  id?: string | null;
  name: string;
  groupName: string;
  tags: string[];
  host: string;
  port: number;
  username: string;
  authType: AuthType;
  password?: string | null;
  privateKey?: string | null;
  passphrase?: string | null;
  sshKeyId?: string | null;
  jumpServerId?: string | null;
  cloudflareTunnel?: boolean;
  cloudflaredPath?: string | null;
  notes: string;
}

export interface SshKeyRecord {
  id: string;
  name: string;
  keyType: string;
  publicKey: string;
  fingerprint: string;
  createdAt: number;
}

export interface ConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  osInfo: string;
  fingerprint: string;
  hostKeyStatus: "trusted" | "unknown" | "mismatch";
  previousFingerprint: string | null;
  message: string;
}

export interface DiskPartition {
  filesystem: string;
  mountPoint: string;
  usedBytes: number;
  totalBytes: number;
  availBytes: number;
  usedPct: number;
}

export interface NetInterfaceStat {
  name: string;
  rxBytes: number;
  txBytes: number;
  rxBps: number;
  txBps: number;
}

export interface ProcessItem {
  pid: number;
  ppid: number;
  user: string;
  cpuPct: number;
  memPct: number;
  state: string;
  command: string;
}

export interface ServerMetrics {
  serverId: string;
  timestamp: number;
  hostname: string;
  osPretty: string;
  kernel: string;
  arch: string;
  uptimeSecs: number;
  cpuPct: number;
  cpuPerCore: number[];
  cpuCores: number;
  load1: number;
  load5: number;
  load15: number;
  memUsedMb: number;
  memTotalMb: number;
  memCachedMb: number;
  memAvailableMb: number;
  swapUsedMb: number;
  swapTotalMb: number;
  disks: DiskPartition[];
  netInterfaces: NetInterfaceStat[];
  totalRxBps: number;
  totalTxBps: number;
  processes: ProcessItem[];
}

export interface MetricHistoryPoint {
  ts: number;
  cpuPct: number;
  memUsedMb: number;
  memTotalMb: number;
  diskUsedGb: number;
  diskTotalGb: number;
  netRxBps: number;
  netTxBps: number;
  load1: number;
}

export interface SftpEntry {
  name: string;
  path: string;
  isDir: boolean;
  isSymlink: boolean;
  size: number;
  permissions: string;
  modeOctal: string;
  uid: number;
  gid: number;
  modifiedAt: number;
}

export interface UploadPathResult {
  filesCount: number;
  totalBytes: number;
  isDir: boolean;
}

export interface ConfigBackupRecord {
  id: string;
  serverId: string;
  remotePath: string;
  content: string;
  sha256: string;
  note: string;
  createdAt: number;
}

export interface SnippetRecord {
  id: string;
  name: string;
  category: string;
  command: string;
  description: string;
  createdAt: number;
}

export interface AuditLogRecord {
  id: string;
  serverId: string | null;
  action: string;
  target: string;
  status: string;
  detail: string;
  createdAt: number;
}

export interface DemoVpsStatus {
  running: boolean;
  host: string;
  port: number;
  username: string;
  password: string;
  serverId: string | null;
}

export interface TerminalDataEvent {
  sessionId: string;
  data: string;
}

export interface TerminalClosedEvent {
  sessionId: string;
  reason: string;
}

export type ActiveSection =
  | "fleet"
  | "monitor"
  | "terminal"
  | "files"
  | "services"
  | "ports"
  | "security"
  | "maintenance"
  | "docker"
  | "proxy"
  | "backups"
  | "batch"
  | "alerts"
  | "diagnostics"
  | "ai"
  | "agent"
  | "keys"
  | "audit"
  | "settings"
  | "about";

// --- Phase 2: Systemd, Logs, Ports, Security, Maintenance ---

export interface SystemdService {
  unit: string;
  loadState: string;
  activeState: string;
  subState: string;
  enabledState: string;
  description: string;
}

export interface LogQueryResult {
  source: string;
  lines: string[];
}

export interface ListeningPort {
  protocol: string;
  localAddress: string;
  port: number;
  exposure: "public" | "localhost" | "private" | string;
  processName: string;
  pid: number | null;
  firewallStatus: "allowed" | "blocked" | "ufw_inactive" | "local_only" | string;
}

export interface UfwRule {
  number: number;
  to: string;
  action: string;
  from: string;
  comment: string;
}

export interface UfwStatus {
  installed: boolean;
  active: boolean;
  defaultIncoming: string;
  defaultOutgoing: string;
  rules: UfwRule[];
}

export interface AddUfwRuleInput {
  action: "allow" | "deny" | "limit";
  port: string;
  protocol: "tcp" | "udp" | "any";
  fromIp: string;
  comment: string;
  antiLockout: boolean;
}

export interface FirewallActionResult {
  message: string;
  rollbackToken: string | null;
  rollbackSecs: number;
}

export interface Fail2BanJail {
  name: string;
  currentlyFailed: number;
  totalFailed: number;
  currentlyBanned: number;
  totalBanned: number;
  bannedIps: string[];
}

export interface Fail2BanStatus {
  installed: boolean;
  running: boolean;
  jails: Fail2BanJail[];
}

export interface AuditCheckItem {
  id: string;
  category: string;
  title: string;
  status: "pass" | "warn" | "critical" | string;
  weight: number;
  detail: string;
  recommendation: string;
}

export interface SecurityAuditReport {
  score: number;
  grade: string;
  sshPort: string;
  rootLogin: string;
  passwordAuth: string;
  failedLoginsRecent: number;
  checks: AuditCheckItem[];
}

export interface CronJob {
  index: number;
  schedule: string;
  command: string;
  enabled: boolean;
  comment: string;
}

export interface UpgradablePackage {
  name: string;
  currentVersion: string;
  newVersion: string;
  isSecurity: boolean;
}

export interface PackageStatus {
  manager: string;
  upgradable: UpgradablePackage[];
  rebootRequired: boolean;
}

export interface DiskUsageEntry {
  path: string;
  name: string;
  sizeBytes: number;
  pctOfParent: number;
}

export interface SystemMaintenanceInfo {
  hostname: string;
  timezone: string;
  swapTotalMb: number;
  swapUsedMb: number;
  swapFiles: string[];
  rebootRequired: boolean;
}

// --- Phase 3: Docker, Reverse Proxy/SSL, Backup Engine, Multi-VPS Batch Ops ---

export interface DockerContainer {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  ports: string;
  cpuPct: string;
  memUsage: string;
}

export interface DockerImage {
  id: string;
  repository: string;
  tag: string;
  size: string;
  createdSince: string;
}

export interface DockerVolume {
  name: string;
  driver: string;
  mountpoint: string;
}

export interface DockerNetwork {
  id: string;
  name: string;
  driver: string;
  scope: string;
}

export interface DockerComposeStack {
  name: string;
  status: string;
  configFiles: string;
}

export interface DockerOverview {
  installed: boolean;
  running: boolean;
  serverVersion: string;
  composeVersion: string;
  containers: DockerContainer[];
  images: DockerImage[];
  volumes: DockerVolume[];
  networks: DockerNetwork[];
  stacks: DockerComposeStack[];
}

export interface DeployComposeInput {
  stackName: string;
  stackDir: string;
  composeYaml: string;
  envContent: string;
  pullFirst: boolean;
}

export interface NginxSite {
  name: string;
  configPath: string;
  enabled: boolean;
  domains: string[];
  upstream: string;
  sslEnabled: boolean;
  rawConfig: string;
}

export interface SslCertificate {
  name: string;
  domains: string[];
  expiryDate: string;
  daysRemaining: number;
  certPath: string;
}

export interface CfIngressRule {
  hostname: string;
  service: string;
  path: string;
}

export interface CfNamedTunnel {
  id: string;
  name: string;
  created: string;
  connections: string;
}

export interface CloudflareOverview {
  installed: boolean;
  version: string;
  serviceInstalled: boolean;
  serviceState: string;
  mode: "token" | "config" | "docker" | "none" | string;
  dockerContainer: string | null;
  configPath: string | null;
  rawConfig: string;
  ingressRules: CfIngressRule[];
  namedTunnels: CfNamedTunnel[];
  activeConnections: number;
  edgeLocations: string[];
  recentLogs: string;
}

export interface ProxyOverview {
  nginxInstalled: boolean;
  nginxRunning: boolean;
  nginxVersion: string;
  certbotInstalled: boolean;
  sites: NginxSite[];
  certificates: SslCertificate[];
}

export interface CreateProxySiteInput {
  siteName: string;
  domain: string;
  upstreamUrl: string;
  websocket: boolean;
  clientMaxBodyMb: number;
  enableSite: boolean;
}

export interface BackupJob {
  id: string;
  serverId: string;
  name: string;
  kind: "files" | "postgres" | "mysql" | "mongodb" | string;
  sourceTarget: string;
  dockerContainer: string;
  dbUser: string;
  destDir: string;
  rcloneRemote: string;
  keepLast: number;
  createdAt: number;
}

export interface UpsertBackupJobInput {
  id?: string | null;
  serverId: string;
  name: string;
  kind: string;
  sourceTarget: string;
  dockerContainer: string;
  dbUser: string;
  destDir: string;
  rcloneRemote: string;
  keepLast: number;
}

export interface BackupRunRecord {
  id: string;
  jobId: string;
  serverId: string;
  jobName: string;
  kind: string;
  archivePath: string;
  sizeBytes: number;
  status: string;
  durationMs: number;
  outputLog: string;
  createdAt: number;
}

export interface BatchExecItemResult {
  serverId: string;
  serverName: string;
  ok: boolean;
  exitCode: number;
  durationMs: number;
  stdout: string;
  stderr: string;
  error: string | null;
}

// --- Phase 4: Alerting, Diagnostics & Benchmarks, AI Ops, Lightweight Agent ---

export interface AlertChannel {
  id: string;
  name: string;
  kind: "telegram" | "discord" | "webhook" | string;
  enabled: boolean;
  targetPreview: string;
  createdAt: number;
}

export interface UpsertAlertChannelInput {
  id?: string | null;
  name: string;
  kind: "telegram" | "discord" | "webhook";
  enabled: boolean;
  webhookUrl?: string | null;
  telegramBotToken?: string | null;
  telegramChatId?: string | null;
}

export interface AlertRule {
  id: string;
  name: string;
  serverId: string;
  metric: "cpu_pct" | "mem_pct" | "disk_pct" | "load1" | string;
  threshold: number;
  cooldownMins: number;
  enabled: boolean;
  lastTriggeredAt: number | null;
  createdAt: number;
}

export interface UpsertAlertRuleInput {
  id?: string | null;
  name: string;
  serverId: string;
  metric: "cpu_pct" | "mem_pct" | "disk_pct" | "load1";
  threshold: number;
  cooldownMins: number;
  enabled: boolean;
}

export interface AlertEvent {
  id: string;
  ruleId: string;
  ruleName: string;
  serverId: string;
  serverName: string;
  metric: string;
  observedValue: number;
  threshold: number;
  severity: "warning" | "critical" | string;
  message: string;
  deliveredChannels: number;
  createdAt: number;
}

export interface BenchmarkReport {
  cpuModel: string;
  cpuCores: number;
  virtualization: string;
  aesNi: boolean;
  diskWriteMbps: number;
  diskReadMbps: number;
  cpuHashMs: number;
  pingCloudflareMs: number | null;
  pingGoogleMs: number | null;
  publicIp: string;
  rawSummary: string;
}

export interface DiagnosticOutput {
  tool: string;
  target: string;
  ok: boolean;
  durationMs: number;
  output: string;
}

export interface AiSettings {
  provider: "offline" | "ollama" | "openai" | "gemini" | string;
  endpointUrl: string;
  model: string;
  hasApiKey: boolean;
}

export interface SaveAiSettingsInput {
  provider: string;
  endpointUrl: string;
  model: string;
  apiKey?: string | null;
}

export interface SuggestedCommand {
  label: string;
  command: string;
  risk: "safe" | "caution" | string;
}

export interface AiAnalysisResult {
  providerUsed: string;
  summary: string;
  rootCause: string;
  recommendations: string[];
  suggestedCommands: SuggestedCommand[];
}

export interface AiToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  source: "vps" | "mcp" | string;
  risk: "read" | "write" | string;
  serverName?: string | null;
  mcpServerId?: string | null;
  mcpToolName?: string | null;
  thoughtSignature?: string | null;
}

export interface AiExecutedTool {
  id: string;
  name: string;
  source: string;
  arguments: Record<string, unknown>;
  output: string;
  ok: boolean;
}

export interface AiChatMessage {
  role: "user" | "assistant" | "tool";
  content: string;
  toolCalls?: AiToolCall[];
  toolCallId?: string | null;
  toolName?: string | null;
}

export interface AiChatRequest {
  messages: AiChatMessage[];
  serverId: string | null;
  includeMcp: boolean;
  autoRunReadonly: boolean;
  lang: string;
}

export interface AiChatResponse {
  providerUsed: string;
  assistantMessage: string;
  executedTools: AiExecutedTool[];
  pendingToolCalls: AiToolCall[];
}

export interface McpServerRecord {
  id: string;
  name: string;
  transport: "stdio" | "http" | string;
  command: string;
  args: string[];
  url: string;
  secretKeys: string[];
  hasSecrets: boolean;
  enabled: boolean;
  createdAt: number;
}

export interface UpsertMcpServerInput {
  id?: string | null;
  name: string;
  transport: "stdio" | "http";
  command: string;
  args: string[];
  url: string;
  secrets?: Record<string, string> | null;
  enabled: boolean;
}

export interface McpToolInfo {
  serverId: string;
  serverName: string;
  name: string;
  fullName: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpTestResult {
  ok: boolean;
  serverName: string;
  protocolVersion: string;
  tools: McpToolInfo[];
  message: string;
}

export interface McpServerCallLog {
  id?: string;
  ts: number;
  tool: string;
  serverId: string | null;
  serverName?: string | null;
  ok: boolean;
  summary: string;
  argsPreview?: string;
  outputPreview?: string;
  backupId?: string | null;
}

export interface McpApprovalRequest {
  id: string;
  tool: string;
  serverId: string;
  serverName: string;
  summary: string;
  command: string | null;
  path: string | null;
  contentPreview: string | null;
  createdAt: number;
}

export interface McpExposedTool {
  name: string;
  description: string;
  write: boolean;
}

export interface McpLocalServerStatus {
  running: boolean;
  port: number;
  endpoint: string;
  token: string;
  allowExec: boolean;
  permissionMode: "read_only" | "ask" | "full" | string;
  autoStart: boolean;
  requestCount: number;
  exposedTools: string[];
  exposedToolDetails?: McpExposedTool[];
  recentCalls: McpServerCallLog[];
  pendingApprovals?: McpApprovalRequest[];
}

export interface McpLocalSelfTestResult {
  ok: boolean;
  latencyMs: number;
  toolCount: number;
  message: string;
}

export interface Pm2Process {
  pmId: number;
  name: string;
  status: string;
  mode: string;
  pid: number;
  cpu: number;
  memoryBytes: number;
  uptimeMs: number;
  restarts: number;
  script: string;
  cwd: string;
  nodeVersion: string;
}

export interface Pm2Overview {
  installed: boolean;
  version: string;
  processes: Pm2Process[];
}

export interface SshTunnelInfo {
  id: string;
  serverId: string;
  label: string;
  localPort: number;
  remoteHost: string;
  remotePort: number;
  activeConnections: number;
  totalConnections: number;
  createdAt: number;
}

export interface CreateTunnelInput {
  serverId: string;
  label: string;
  localPort: number;
  remoteHost: string;
  remotePort: number;
}

export interface SshConfigCandidate {
  name: string;
  host: string;
  port: number;
  username: string;
  identityFile: string | null;
  hasIdentityContent: boolean;
  cloudflareTunnel: boolean;
  cloudflaredPath: string | null;
  unsupportedProxy: boolean;
}

export interface AgentStatus {
  installed: boolean;
  running: boolean;
  version: string;
  endpoint: string;
  memRssKb: number;
  liveSampleJson: string | null;
}

// --- Phase 5: Settings, Storage Maintenance & Encrypted Vault Portability ---

export interface AppSettings {
  autoLockMins: number;
  defaultMonitorIntervalSecs: number;
  terminalFontSize: number;
  defaultSshTimeoutSecs: number;
  confirmDangerousCommands: boolean;
  minimizeToTray?: boolean;
}

export interface StorageStats {
  dbPath: string;
  dbSizeBytes: number;
  serversCount: number;
  sshKeysCount: number;
  metricSnapshotsCount: number;
  configBackupsCount: number;
  auditLogsCount: number;
  alertEventsCount: number;
}

export interface VaultExportSummary {
  filePath: string;
  serversExported: number;
  sshKeysExported: number;
  snippetsExported: number;
  backupJobsExported: number;
  alertChannelsExported: number;
  alertRulesExported: number;
  includedAiSettings: boolean;
}

export interface VaultImportSummary {
  serversImported: number;
  sshKeysImported: number;
  snippetsImported: number;
  backupJobsImported: number;
  alertChannelsImported: number;
  alertRulesImported: number;
  aiSettingsImported: boolean;
}

export interface LocalFileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modified: number | null;
}

export interface LocalDirListing {
  path: string;
  parent: string | null;
  entries: LocalFileEntry[];
}
