import { invoke } from "@tauri-apps/api/core";
import type {
  ActiveConnectionGroup,
  AddUfwRuleInput,
  AgentStatus,
  AiAnalysisResult,
  AiChatRequest,
  AiChatResponse,
  AiSettings,
  AiToolCall,
  AlertChannel,
  AlertEvent,
  AlertRule,
  AppSettings,
  AppUpdateInfo,
  AuditLogRecord,
  BackupJob,
  BackupRunRecord,
  BatchExecItemResult,
  BenchmarkReport,
  CaddyOverview,
  CloudflareOverview,
  ConfigBackupRecord,
  ConnectionTestResult,
  CreateProxySiteInput,
  CreateTunnelInput,
  CronJob,
  DbConnSpec,
  DbQueryResult,
  DbTableInfo,
  DemoVpsStatus,
  DeployComposeInput,
  DeployProjectRecord,
  DeployRunResult,
  DiagnosticOutput,
  DiskUsageEntry,
  DockerOverview,
  Fail2BanStatus,
  FirewallActionResult,
  GitRepoStatus,
  ListeningPort,
  LocalDirListing,
  LogQueryResult,
  McpAutoApproveRule,
  McpLocalSelfTestResult,
  McpLocalServerStatus,
  McpServerRecord,
  McpTestResult,
  MetricHistoryPoint,
  PackageStatus,
  Pm2Overview,
  ProxyOverview,
  RemoteGrepMatch,
  SaveAiSettingsInput,
  SecurityAuditReport,
  ServerMetrics,
  ServerRecord,
  SftpEntry,
  SnippetRecord,
  SshConfigCandidate,
  SshKeyRecord,
  SshTunnelInfo,
  StorageStats,
  SystemMaintenanceInfo,
  SystemdService,
  UfwStatus,
  UploadPathResult,
  UpsertAlertChannelInput,
  UpsertAlertRuleInput,
  UpsertBackupJobInput,
  UpsertDeployProjectInput,
  UpsertMcpServerInput,
  UpsertServerInput,
  UpsertUptimeMonitorInput,
  UptimeCheckResult,
  UptimeMonitorRecord,
  UsersAndSshOverview,
  VaultExportSummary,
  VaultImportSummary,
  VaultStatus,
  VpnOverview,
  LocalBackupFile,
  DbBrowseResult,
  DbConnectionProfile,
  DbRowFieldInput,
  DbTableStructure,
  DiscoveredDbService,
  UpsertDbConnectionInput,
} from "./types";

export const api = {
  // Vault
  vaultStatus: () => invoke<VaultStatus>("vault_status"),
  vaultSetup: (masterPassword: string) =>
    invoke<VaultStatus>("vault_setup", { masterPassword }),
  vaultUnlock: (masterPassword: string) =>
    invoke<VaultStatus>("vault_unlock", { masterPassword }),
  vaultLock: () => invoke<VaultStatus>("vault_lock"),

  // Servers (Fleet)
  listServers: () => invoke<ServerRecord[]>("list_servers"),
  upsertServer: (input: UpsertServerInput) =>
    invoke<ServerRecord>("upsert_server", { input }),
  deleteServer: (serverId: string) =>
    invoke<void>("delete_server", { serverId }),
  testConnection: (serverId: string, trustHostKey = false) =>
    invoke<ConnectionTestResult>("test_connection", { serverId, trustHostKey }),
  connectServer: (serverId: string, trustHostKey = false) =>
    invoke<ConnectionTestResult>("connect_server", { serverId, trustHostKey }),
  disconnectServer: (serverId: string) =>
    invoke<void>("disconnect_server", { serverId }),

  // SSH Key Vault
  listSshKeys: () => invoke<SshKeyRecord[]>("list_ssh_keys"),
  generateSshKey: (name: string) =>
    invoke<SshKeyRecord>("generate_ssh_key", { name }),
  importSshKey: (name: string, privateKey: string, passphrase?: string | null) =>
    invoke<SshKeyRecord>("import_ssh_key", {
      name,
      privateKey,
      passphrase: passphrase ?? null,
    }),
  deleteSshKey: (keyId: string) => invoke<void>("delete_ssh_key", { keyId }),

  // Monitoring & Quick Exec
  collectServerMetrics: (serverId: string) =>
    invoke<ServerMetrics>("collect_server_metrics", { serverId }),
  getMetricHistory: (serverId: string, limit = 60) =>
    invoke<MetricHistoryPoint[]>("get_metric_history", { serverId, limit }),
  safeModeSet: (enabled: boolean) => invoke<void>("safe_mode_set", { enabled }),

  execQuickCommand: (serverId: string, command: string) =>
    invoke<{ stdout: string; stderr: string; exitCode: number }>(
      "exec_quick_command",
      { serverId, command }
    ),

  // Interactive PTY Terminal
  terminalOpen: (serverId: string, cols: number, rows: number) =>
    invoke<string>("terminal_open", { serverId, cols, rows }),
  terminalWrite: (sessionId: string, data: string) =>
    invoke<void>("terminal_write", { sessionId, data }),
  terminalResize: (sessionId: string, cols: number, rows: number) =>
    invoke<void>("terminal_resize", { sessionId, cols, rows }),
  terminalClose: (sessionId: string) =>
    invoke<void>("terminal_close", { sessionId }),

  // SFTP File Manager & Config Time-Machine
  sftpListDir: (serverId: string, path: string) =>
    invoke<SftpEntry[]>("sftp_list_dir", { serverId, path }),
  sftpReadFile: (serverId: string, path: string) =>
    invoke<string>("sftp_read_file", { serverId, path }),
  sftpReadFileBase64: (serverId: string, path: string) =>
    invoke<string>("sftp_read_file_base64", { serverId, path }),
  sftpWriteFile: (
    serverId: string,
    path: string,
    content: string,
    backupNote?: string
  ) =>
    invoke<{ backupId: string | null }>("sftp_write_file", {
      serverId,
      path,
      content,
      backupNote: backupNote ?? "",
    }),
  sftpMkdir: (serverId: string, path: string) =>
    invoke<void>("sftp_mkdir", { serverId, path }),
  sftpRename: (serverId: string, oldPath: string, newPath: string) =>
    invoke<void>("sftp_rename", { serverId, oldPath, newPath }),
  sftpDelete: (serverId: string, path: string) =>
    invoke<void>("sftp_delete", { serverId, path }),
  sftpChmod: (serverId: string, path: string, modeOctal: string) =>
    invoke<void>("sftp_chmod", { serverId, path, modeOctal }),
  sftpUploadFile: (serverId: string, localPath: string, remotePath: string) =>
    invoke<number>("sftp_upload_file", { serverId, localPath, remotePath }),
  sftpUploadPath: (serverId: string, localPath: string, remoteDir: string) =>
    invoke<UploadPathResult>("sftp_upload_path", { serverId, localPath, remoteDir }),
  sftpDownloadFile: (serverId: string, remotePath: string, localPath: string) =>
    invoke<number>("sftp_download_file", { serverId, remotePath, localPath }),

  listConfigBackups: (serverId: string, remotePath?: string | null) =>
    invoke<ConfigBackupRecord[]>("list_config_backups", {
      serverId,
      remotePath: remotePath ?? null,
    }),
  restoreConfigBackup: (backupId: string) =>
    invoke<void>("restore_config_backup", { backupId }),

  // Snippets & Audit
  listSnippets: () => invoke<SnippetRecord[]>("list_snippets"),
  upsertSnippet: (input: {
    id?: string | null;
    name: string;
    category: string;
    command: string;
    description: string;
  }) => invoke<SnippetRecord>("upsert_snippet", { input }),
  deleteSnippet: (snippetId: string) =>
    invoke<void>("delete_snippet", { snippetId }),
  listAuditLogs: (limit = 100) =>
    invoke<AuditLogRecord[]>("list_audit_logs", { limit }),

  // Built-in Local Demo Linux VPS (russh::server)
  demoVpsStatus: () => invoke<DemoVpsStatus>("demo_vps_status"),
  startDemoVps: () => invoke<DemoVpsStatus>("start_demo_vps"),
  stopDemoVps: () => invoke<DemoVpsStatus>("stop_demo_vps"),

  // Phase 2: Systemd Services & Log Center
  systemdListServices: (serverId: string) =>
    invoke<SystemdService[]>("systemd_list_services", { serverId }),
  systemdControlService: (
    serverId: string,
    unit: string,
    action: "start" | "stop" | "restart" | "reload" | "enable" | "disable"
  ) => invoke<string>("systemd_control_service", { serverId, unit, action }),
  systemdGetUnitFile: (serverId: string, unit: string) =>
    invoke<string>("systemd_get_unit_file", { serverId, unit }),
  logsQueryJournal: (
    serverId: string,
    opts?: { unit?: string | null; lines?: number; priority?: string | null; grep?: string | null }
  ) =>
    invoke<LogQueryResult>("logs_query_journal", {
      serverId,
      unit: opts?.unit ?? null,
      lines: opts?.lines ?? 100,
      priority: opts?.priority ?? null,
      grep: opts?.grep ?? null,
    }),
  logsTailFile: (
    serverId: string,
    path: string,
    lines = 100,
    grep?: string | null
  ) =>
    invoke<LogQueryResult>("logs_tail_file", {
      serverId,
      path,
      lines,
      grep: grep ?? null,
    }),

  // Phase 2: Visual Port & Socket Map
  networkListPorts: (serverId: string) =>
    invoke<ListeningPort[]>("network_list_ports", { serverId }),

  // Phase 2: Security, UFW Firewall (Anti-Lockout), Fail2Ban, Audit Score
  securityUfwStatus: (serverId: string) =>
    invoke<UfwStatus>("security_ufw_status", { serverId }),
  securityUfwSetEnabled: (serverId: string, enable: boolean, antiLockout = true) =>
    invoke<FirewallActionResult>("security_ufw_set_enabled", {
      serverId,
      enable,
      antiLockout,
    }),
  securityUfwAddRule: (serverId: string, input: AddUfwRuleInput) =>
    invoke<FirewallActionResult>("security_ufw_add_rule", { serverId, input }),
  securityUfwDeleteRule: (serverId: string, ruleNumber: number, antiLockout = true) =>
    invoke<FirewallActionResult>("security_ufw_delete_rule", {
      serverId,
      ruleNumber,
      antiLockout,
    }),
  securityUfwConfirmKeep: (serverId: string, token: string) =>
    invoke<void>("security_ufw_confirm_keep", { serverId, token }),
  securityFail2banStatus: (serverId: string) =>
    invoke<Fail2BanStatus>("security_fail2ban_status", { serverId }),
  securityFail2banAction: (
    serverId: string,
    jail: string,
    ip: string,
    action: "ban" | "unban"
  ) => invoke<string>("security_fail2ban_action", { serverId, jail, ip, action }),
  securityRunAudit: (serverId: string) =>
    invoke<SecurityAuditReport>("security_run_audit", { serverId }),

  // Phase 2: Cron Jobs, Packages, Disk Analyzer, System Maintenance
  maintListCron: (serverId: string) =>
    invoke<CronJob[]>("maint_list_cron", { serverId }),
  maintSaveCron: (serverId: string, jobs: CronJob[]) =>
    invoke<CronJob[]>("maint_save_cron", { serverId, input: { jobs } }),
  maintRunCronNow: (serverId: string, command: string) =>
    invoke<{ stdout: string; stderr: string; exitCode: number }>(
      "maint_run_cron_now",
      { serverId, command }
    ),
  maintListPackages: (serverId: string) =>
    invoke<PackageStatus>("maint_list_packages", { serverId }),
  maintUpgradePackages: (serverId: string, refreshOnly = false) =>
    invoke<{ stdout: string; stderr: string; exitCode: number }>(
      "maint_upgrade_packages",
      { serverId, refreshOnly }
    ),
  maintDiskUsage: (serverId: string, path: string) =>
    invoke<DiskUsageEntry[]>("maint_disk_usage", { serverId, path }),
  maintGetInfo: (serverId: string) =>
    invoke<SystemMaintenanceInfo>("maint_get_info", { serverId }),
  maintSetHostname: (serverId: string, hostname: string) =>
    invoke<string>("maint_set_hostname", { serverId, hostname }),
  maintSetTimezone: (serverId: string, timezone: string) =>
    invoke<string>("maint_set_timezone", { serverId, timezone }),
  maintCreateSwap: (serverId: string, sizeGb: number) =>
    invoke<string>("maint_create_swap", { serverId, sizeGb }),

  // Phase 3: Docker & Compose
  dockerOverview: (serverId: string) =>
    invoke<DockerOverview>("docker_overview", { serverId }),
  dockerContainerAction: (
    serverId: string,
    containerId: string,
    action: "start" | "stop" | "restart" | "remove"
  ) => invoke<string>("docker_container_action", { serverId, containerId, action }),
  dockerContainerLogs: (serverId: string, containerId: string, tail = 120) =>
    invoke<string>("docker_container_logs", { serverId, containerId, tail }),
  dockerPullImage: (serverId: string, image: string) =>
    invoke<{ stdout: string; stderr: string; exitCode: number }>(
      "docker_pull_image",
      { serverId, image }
    ),
  dockerRemoveImage: (serverId: string, imageId: string) =>
    invoke<string>("docker_remove_image", { serverId, imageId }),
  dockerPruneSystem: (serverId: string) =>
    invoke<{ stdout: string; stderr: string; exitCode: number }>(
      "docker_prune_system",
      { serverId }
    ),
  dockerDeployCompose: (serverId: string, input: DeployComposeInput) =>
    invoke<{ stdout: string; stderr: string; exitCode: number }>(
      "docker_deploy_compose",
      { serverId, input }
    ),
  dockerComposeAction: (
    serverId: string,
    stackName: string,
    configFile: string,
    action: "up" | "down" | "restart" | "pull_up"
  ) =>
    invoke<{ stdout: string; stderr: string; exitCode: number }>(
      "docker_compose_action",
      { serverId, stackName, configFile, action }
    ),

  // Phase 3: Nginx Reverse Proxy & SSL
  proxyOverview: (serverId: string) =>
    invoke<ProxyOverview>("proxy_overview", { serverId }),
  proxySaveSite: (serverId: string, input: CreateProxySiteInput) =>
    invoke<{ stdout: string; stderr: string; exitCode: number }>(
      "proxy_save_site",
      { serverId, input }
    ),
  proxyToggleSite: (serverId: string, siteName: string, enable: boolean) =>
    invoke<string>("proxy_toggle_site", { serverId, siteName, enable }),
  proxyDeleteSite: (serverId: string, siteName: string) =>
    invoke<string>("proxy_delete_site", { serverId, siteName }),
  proxyTestReload: (serverId: string) =>
    invoke<{ stdout: string; stderr: string; exitCode: number }>(
      "proxy_test_reload",
      { serverId }
    ),
  proxyIssueSsl: (serverId: string, domain: string, email: string) =>
    invoke<{ stdout: string; stderr: string; exitCode: number }>(
      "proxy_issue_ssl",
      { serverId, domain, email }
    ),
  proxyRenewSsl: (serverId: string) =>
    invoke<{ stdout: string; stderr: string; exitCode: number }>(
      "proxy_renew_ssl",
      { serverId }
    ),

  // Cloudflare Tunnel (cloudflared)
  cfTunnelOverview: (serverId: string) =>
    invoke<CloudflareOverview>("cf_tunnel_overview", { serverId }),
  cfTunnelInstallBinary: (serverId: string) =>
    invoke<{ stdout: string; stderr: string; exitCode: number }>(
      "cf_tunnel_install_binary",
      { serverId }
    ),
  cfTunnelSetupToken: (serverId: string, token: string) =>
    invoke<{ stdout: string; stderr: string; exitCode: number }>(
      "cf_tunnel_setup_token",
      { serverId, token }
    ),
  cfTunnelControl: (
    serverId: string,
    action: "start" | "stop" | "restart" | "uninstall",
    dockerContainer?: string | null
  ) =>
    invoke<string>("cf_tunnel_control", {
      serverId,
      action,
      dockerContainer: dockerContainer ?? null,
    }),
  cfTunnelSaveConfig: (serverId: string, configPath: string, content: string) =>
    invoke<{ stdout: string; stderr: string; exitCode: number }>(
      "cf_tunnel_save_config",
      { serverId, configPath, content }
    ),
  cfTunnelLogs: (
    serverId: string,
    dockerContainer?: string | null,
    lines = 120
  ) =>
    invoke<string>("cf_tunnel_logs", {
      serverId,
      dockerContainer: dockerContainer ?? null,
      lines,
    }),

  // Phase 3: Backup & Restore Engine
  backupListJobs: (serverId: string) =>
    invoke<BackupJob[]>("backup_list_jobs", { serverId }),
  backupUpsertJob: (input: UpsertBackupJobInput) =>
    invoke<BackupJob>("backup_upsert_job", { input }),
  backupDeleteJob: (jobId: string) =>
    invoke<void>("backup_delete_job", { jobId }),
  backupRunJob: (jobId: string) =>
    invoke<BackupRunRecord>("backup_run_job", { jobId }),
  backupListRuns: (serverId: string, limit = 40) =>
    invoke<BackupRunRecord[]>("backup_list_runs", { serverId, limit }),
  backupRestoreRun: (runId: string) =>
    invoke<string>("backup_restore_run", { runId }),

  // Phase 3: Fleet Batch Execution
  fleetBatchExec: (serverIds: string[], command: string) =>
    invoke<BatchExecItemResult[]>("fleet_batch_exec", { serverIds, command }),

  // Phase 4: Alerting Engine
  alertsListChannels: () => invoke<AlertChannel[]>("alerts_list_channels"),
  alertsUpsertChannel: (input: UpsertAlertChannelInput) =>
    invoke<AlertChannel>("alerts_upsert_channel", { input }),
  alertsDeleteChannel: (channelId: string) =>
    invoke<void>("alerts_delete_channel", { channelId }),
  alertsTestChannel: (channelId: string) =>
    invoke<string>("alerts_test_channel", { channelId }),
  alertsListRules: () => invoke<AlertRule[]>("alerts_list_rules"),
  alertsUpsertRule: (input: UpsertAlertRuleInput) =>
    invoke<AlertRule>("alerts_upsert_rule", { input }),
  alertsDeleteRule: (ruleId: string) =>
    invoke<void>("alerts_delete_rule", { ruleId }),
  alertsListEvents: (limit = 50) =>
    invoke<AlertEvent[]>("alerts_list_events", { limit }),

  // Phase 4: VPS Benchmarks & Network Diagnostics
  diagRunBenchmark: (serverId: string) =>
    invoke<BenchmarkReport>("diag_run_benchmark", { serverId }),
  diagRunNetworkTool: (
    serverId: string,
    tool: "ping" | "dns" | "ssl" | "http",
    target: string
  ) => invoke<DiagnosticOutput>("diag_run_network_tool", { serverId, tool, target }),

  // Phase 4: AI Ops Troubleshooter
  aiGetSettings: () => invoke<AiSettings>("ai_get_settings"),
  aiSaveSettings: (input: SaveAiSettingsInput) =>
    invoke<AiSettings>("ai_save_settings", { input }),
  aiGatherVpsContext: (serverId: string) =>
    invoke<string>("ai_gather_vps_context", { serverId }),
  aiAnalyzeLogs: (logs: string, question: string) =>
    invoke<AiAnalysisResult>("ai_analyze_logs", { logs, question }),
  aiChat: (request: AiChatRequest) =>
    invoke<AiChatResponse>("ai_chat", { request }),
  aiExecuteTool: (serverId: string | null, toolCall: AiToolCall) =>
    invoke<string>("ai_execute_tool", { serverId, toolCall }),

  // MCP Client (External Stdio / HTTP MCP Servers)
  mcpListServers: () => invoke<McpServerRecord[]>("mcp_list_servers"),
  mcpUpsertServer: (input: UpsertMcpServerInput) =>
    invoke<McpServerRecord>("mcp_upsert_server", { input }),
  mcpDeleteServer: (serverId: string) =>
    invoke<void>("mcp_delete_server", { serverId }),
  mcpTestServer: (serverId: string) =>
    invoke<McpTestResult>("mcp_test_server", { serverId }),

  // MCP Local Server (Expose Hostdeck to Antigravity / Cursor / Claude Desktop / Claude Code)
  mcpLocalStatus: () => invoke<McpLocalServerStatus>("mcp_local_status"),
  mcpLocalStart: (port: number, allowExec: boolean, permissionMode?: string) =>
    invoke<McpLocalServerStatus>("mcp_local_start", {
      port,
      allowExec,
      permissionMode: permissionMode ?? null,
    }),
  mcpLocalStop: () => invoke<McpLocalServerStatus>("mcp_local_stop"),
  mcpLocalSetAllowExec: (allowExec: boolean) =>
    invoke<McpLocalServerStatus>("mcp_local_set_allow_exec", { allowExec }),
  mcpLocalSetPermissionMode: (mode: "read_only" | "ask" | "full") =>
    invoke<McpLocalServerStatus>("mcp_local_set_permission_mode", { mode }),
  mcpLocalResolveApproval: (approvalId: string, approved: boolean) =>
    invoke<boolean>("mcp_local_resolve_approval", { approvalId, approved }),
  mcpLocalSetAutoStart: (autoStart: boolean) =>
    invoke<McpLocalServerStatus>("mcp_local_set_auto_start", { autoStart }),
  mcpLocalRegenerateToken: () =>
    invoke<McpLocalServerStatus>("mcp_local_regenerate_token"),
  mcpLocalClearCalls: () =>
    invoke<McpLocalServerStatus>("mcp_local_clear_calls"),
  mcpLocalTest: () => invoke<McpLocalSelfTestResult>("mcp_local_test"),

  // PM2 & Node.js Manager
  pm2GetOverview: (serverId: string) =>
    invoke<Pm2Overview>("pm2_get_overview", { serverId }),
  pm2ControlProcess: (
    serverId: string,
    target: string,
    action: "reload" | "restart" | "stop" | "start" | "flush"
  ) => invoke<string>("pm2_control_process", { serverId, target, action }),
  pm2DeleteProcess: (serverId: string, pmId: number, name: string) =>
    invoke<string>("pm2_delete_process", { serverId, pmId, name }),
  pm2GetLogs: (serverId: string, target: string, lines = 100) =>
    invoke<string>("pm2_get_logs", { serverId, target, lines }),

  // SSH Local Port Forwarding
  tunnelList: (serverId?: string | null) =>
    invoke<SshTunnelInfo[]>("tunnel_list", { serverId: serverId ?? null }),
  tunnelStart: (input: CreateTunnelInput) =>
    invoke<SshTunnelInfo>("tunnel_start", { input }),
  tunnelStop: (tunnelId: string) =>
    invoke<boolean>("tunnel_stop", { tunnelId }),

  // Quick Import from ~/.ssh/config & Pasted SSH CLI
  sshConfigDiscover: () => invoke<SshConfigCandidate[]>("ssh_config_discover"),
  sshParseCommand: (command: string) =>
    invoke<SshConfigCandidate>("ssh_parse_command", { command }),
  sshConfigImport: (entries: SshConfigCandidate[], groupName?: string) =>
    invoke<number>("ssh_config_import", {
      entries,
      groupName: groupName ?? null,
    }),

  // Phase 4: Lightweight Loopback Agent
  agentGetStatus: (serverId: string) =>
    invoke<AgentStatus>("agent_get_status", { serverId }),
  agentInstall: (serverId: string) =>
    invoke<string>("agent_install", { serverId }),
  agentUninstall: (serverId: string) =>
    invoke<string>("agent_uninstall", { serverId }),

  // Phase 5: App Settings, Storage Maintenance & Vault Portability
  settingsGet: () => invoke<AppSettings>("settings_get"),
  settingsSave: (settings: AppSettings) =>
    invoke<AppSettings>("settings_save", { settings }),
  storageGetStats: () => invoke<StorageStats>("storage_get_stats"),
  storagePruneMetrics: (keepDays: number) =>
    invoke<number>("storage_prune_metrics", { keepDays }),
  storagePruneAuditLogs: (keepDays: number) =>
    invoke<number>("storage_prune_audit_logs", { keepDays }),
  vaultChangeMasterPassword: (currentPassword: string, newPassword: string) =>
    invoke<void>("vault_change_master_password", { currentPassword, newPassword }),
  vaultExportBackup: (exportPassphrase: string, destPath: string) =>
    invoke<VaultExportSummary>("vault_export_backup", { exportPassphrase, destPath }),
  vaultImportBackup: (importPassphrase: string, srcPath: string) =>
    invoke<VaultImportSummary>("vault_import_backup", { importPassphrase, srcPath }),
  localListDir: (path?: string | null) =>
    invoke<LocalDirListing>("local_list_dir", { path: path ?? null }),
  localReadFile: (path: string) =>
    invoke<string>("local_read_file", { path }),
  localWriteFile: (path: string, content: string) =>
    invoke<void>("local_write_file", { path, content }),
  localReadFileBase64: (path: string) =>
    invoke<string>("local_read_file_base64", { path }),
  localOpenPath: (path: string) =>
    invoke<void>("local_open_path", { path }),
  openExternalUrl: (url: string) =>
    invoke<void>("open_external_url", { url }),

  // v1.2 Database Viewer
  dbListDatabases: (serverId: string, spec: DbConnSpec) =>
    invoke<string[]>("db_list_databases", { serverId, spec }),
  dbListTables: (serverId: string, spec: DbConnSpec) =>
    invoke<DbTableInfo[]>("db_list_tables", { serverId, spec }),
  dbPreviewTable: (serverId: string, spec: DbConnSpec, table: string, limit = 50) =>
    invoke<DbQueryResult>("db_preview_table", { serverId, spec, table, limit }),
  dbRunQuery: (serverId: string, spec: DbConnSpec, query: string, readonlyOnly = false) =>
    invoke<DbQueryResult>("db_run_query", { serverId, spec, query, readonlyOnly }),

  // v1.2 Git Deploy
  deployListProjects: (serverId?: string | null) =>
    invoke<DeployProjectRecord[]>("deploy_list_projects", { serverId: serverId ?? null }),
  deployUpsertProject: (input: UpsertDeployProjectInput) =>
    invoke<DeployProjectRecord>("deploy_upsert_project", { input }),
  deployDeleteProject: (id: string) =>
    invoke<void>("deploy_delete_project", { id }),
  deployInspectRepo: (serverId: string, repoDir: string) =>
    invoke<GitRepoStatus>("deploy_inspect_repo", { serverId, repoDir }),
  deployRunProject: (
    projectId: string,
    serverId: string,
    repoDir: string,
    branch: string,
    buildCmd: string
  ) =>
    invoke<DeployRunResult>("deploy_run_project", {
      projectId,
      serverId,
      repoDir,
      branch,
      buildCmd,
    }),

  // v1.2 Uptime & Healthcheck
  uptimeListMonitors: () => invoke<UptimeMonitorRecord[]>("uptime_list_monitors"),
  uptimeUpsertMonitor: (input: UpsertUptimeMonitorInput) =>
    invoke<UptimeMonitorRecord>("uptime_upsert_monitor", { input }),
  uptimeDeleteMonitor: (id: string) => invoke<void>("uptime_delete_monitor", { id }),
  uptimeCheckNow: (id: string, url: string, expectedStatus: number) =>
    invoke<UptimeCheckResult>("uptime_check_now", { id, url, expectedStatus }),

  // v1.2 Encrypted VPS Runbook Notes
  serverNoteGet: (serverId: string) => invoke<string>("server_note_get", { serverId }),
  serverNoteSave: (serverId: string, content: string) =>
    invoke<void>("server_note_save", { serverId, content }),

  // v1.2 MCP Auto-Approve Rules
  mcpListAutoApproveRules: () =>
    invoke<McpAutoApproveRule[]>("mcp_list_auto_approve_rules"),
  mcpAddAutoApproveRule: (toolName: string, pattern: string) =>
    invoke<McpAutoApproveRule>("mcp_add_auto_approve_rule", { toolName, pattern }),
  mcpDeleteAutoApproveRule: (id: string) =>
    invoke<void>("mcp_delete_auto_approve_rule", { id }),

  // v1.2 Security: Connections, Users & SSHD Hardening
  securityListConnections: (serverId: string) =>
    invoke<ActiveConnectionGroup[]>("security_list_connections", { serverId }),
  securityUsersOverview: (serverId: string) =>
    invoke<UsersAndSshOverview>("security_users_overview", { serverId }),
  securityGetAuthorizedKeys: (serverId: string, username: string) =>
    invoke<string>("security_get_authorized_keys", { serverId, username }),
  securitySaveAuthorizedKeys: (serverId: string, username: string, content: string) =>
    invoke<string>("security_save_authorized_keys", { serverId, username, content }),
  securityApplySshdHardening: (
    serverId: string,
    port: number,
    permitRootLogin: string,
    passwordAuth: boolean
  ) =>
    invoke<string>("security_apply_sshd_hardening", {
      serverId,
      port,
      permitRootLogin,
      passwordAuth,
    }),

  // v1.2 Process Kill, SFTP Grep/Archive, Caddy, VPN, Update & Session Logs
  processKill: (serverId: string, pid: number, force = false) =>
    invoke<string>("process_kill", { serverId, pid, force }),
  sftpGrepSearch: (serverId: string, dir: string, query: string) =>
    invoke<RemoteGrepMatch[]>("sftp_grep_search", { serverId, dir, query }),
  sftpExtractArchive: (serverId: string, archivePath: string) =>
    invoke<string>("sftp_extract_archive", { serverId, archivePath }),
  sftpCompressPath: (serverId: string, targetPath: string) =>
    invoke<string>("sftp_compress_path", { serverId, targetPath }),
  caddyOverview: (serverId: string) =>
    invoke<CaddyOverview>("caddy_overview", { serverId }),
  caddySaveConfig: (serverId: string, content: string) =>
    invoke<string>("caddy_save_config", { serverId, content }),
  vpnOverview: (serverId: string) =>
    invoke<VpnOverview>("vpn_overview", { serverId }),
  appCheckUpdate: () => invoke<AppUpdateInfo>("app_check_update"),
  appInstallUpdate: () => invoke<void>("app_install_update"),
  terminalAppendSessionLog: (serverName: string, chunk: string) =>
    invoke<string>("terminal_append_session_log", { serverName, chunk }),
  terminalOpenLogsDir: () => invoke<string>("terminal_open_logs_dir"),

  // Local PC Backup & Restore
  backupDefaultLocalDir: () => invoke<string>("backup_default_local_dir"),
  backupOpenLocalDir: (dir: string) => invoke<string>("backup_open_local_dir", { dir }),
  backupListLocalFiles: (dir: string) =>
    invoke<LocalBackupFile[]>("backup_list_local_files", { dir }),
  backupPullRunToLocal: (runId: string, localDir: string) =>
    invoke<string>("backup_pull_run_to_local", { runId, localDir }),
  backupRestoreFromLocal: (jobId: string, localFilePath: string) =>
    invoke<string>("backup_restore_from_local", { jobId, localFilePath }),

  // Database Studio (Discovery, Profiles, Browse, Schema, CRUD, Dump, Redis)
  dbDiscoverServices: (serverId: string) =>
    invoke<DiscoveredDbService[]>("db_discover_services", { serverId }),
  dbListConnections: (serverId: string) =>
    invoke<DbConnectionProfile[]>("db_list_connections", { serverId }),
  dbUpsertConnection: (input: UpsertDbConnectionInput) =>
    invoke<DbConnectionProfile>("db_upsert_connection", { input }),
  dbDeleteConnection: (id: string) => invoke<void>("db_delete_connection", { id }),
  dbDescribeTable: (serverId: string, spec: DbConnSpec, table: string) =>
    invoke<DbTableStructure>("db_describe_table", { serverId, spec, table }),
  dbBrowseTable: (
    serverId: string,
    spec: DbConnSpec,
    table: string,
    opts?: {
      page?: number;
      pageSize?: number;
      orderBy?: string | null;
      orderDir?: "ASC" | "DESC" | null;
      filterCol?: string | null;
      filterVal?: string | null;
    }
  ) =>
    invoke<DbBrowseResult>("db_browse_table", {
      serverId,
      spec,
      table,
      page: opts?.page ?? 1,
      pageSize: opts?.pageSize ?? 50,
      orderBy: opts?.orderBy ?? null,
      orderDir: opts?.orderDir ?? null,
      filterCol: opts?.filterCol ?? null,
      filterVal: opts?.filterVal ?? null,
    }),
  dbUpdateCell: (
    serverId: string,
    spec: DbConnSpec,
    table: string,
    pkCol: string,
    pkVal: string,
    targetCol: string,
    newValue: string | null
  ) =>
    invoke<string>("db_update_cell", {
      serverId,
      spec,
      table,
      pkCol,
      pkVal,
      targetCol,
      newValue,
    }),
  dbInsertRow: (
    serverId: string,
    spec: DbConnSpec,
    table: string,
    fields: DbRowFieldInput[]
  ) => invoke<string>("db_insert_row", { serverId, spec, table, fields }),
  dbDeleteRows: (
    serverId: string,
    spec: DbConnSpec,
    table: string,
    pkCol: string,
    pkVals: string[]
  ) => invoke<string>("db_delete_rows", { serverId, spec, table, pkCol, pkVals }),
  dbCreateDatabase: (serverId: string, spec: DbConnSpec, dbName: string) =>
    invoke<string>("db_create_database", { serverId, spec, dbName }),
  dbTableMaintenance: (
    serverId: string,
    spec: DbConnSpec,
    table: string,
    action: "truncate" | "drop"
  ) => invoke<string>("db_table_maintenance", { serverId, spec, table, action }),
  dbExportSql: (
    serverId: string,
    spec: DbConnSpec,
    table: string | null,
    localPath: string
  ) => invoke<number>("db_export_sql", { serverId, spec, table, localPath }),
  dbRedisSetKey: (
    serverId: string,
    spec: DbConnSpec,
    key: string,
    value: string,
    ttlSecs?: number | null
  ) =>
    invoke<string>("db_redis_set_key", {
      serverId,
      spec,
      key,
      value,
      ttlSecs: ttlSecs ?? null,
    }),
  dbRedisDeleteKey: (serverId: string, spec: DbConnSpec, key: string) =>
    invoke<string>("db_redis_delete_key", { serverId, spec, key }),
};
