import React, { useCallback, useEffect, useMemo, useState } from "react";
import Editor from "@monaco-editor/react";
import { save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Bookmark,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Code2,
  Copy,
  Database,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  Key,
  Layers,
  Loader2,
  Play,
  Plug,
  Plus,
  Radar,
  RefreshCw,
  Save,
  Search,
  Settings2,
  ShieldCheck,
  Table2,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../../lib/api";
import { extractErrorMessage, formatBytes } from "../../lib/format";
import type {
  DbBrowseResult,
  DbConnSpec,
  DbConnectionProfile,
  DbQueryResult,
  DbRowFieldInput,
  DbTableInfo,
  DbTableStructure,
  DiscoveredDbService,
} from "../../lib/types";
import { useAppStore } from "../../stores/appStore";
import { StatusBadge } from "../ui/Primitives";
import {
  InsertRowModal,
  RowInspectorModal,
  buildCsvContent,
  buildJsonContent,
  buildSqlInsertsContent,
  saveTextExport,
} from "./DbStudioModals";

type WorkspaceTab = "data" | "structure" | "sql";

const SQL_HISTORY_KEY = "hostdeck_sql_history_v1";

function loadSqlHistory(): string[] {
  try {
    const raw = localStorage.getItem(SQL_HISTORY_KEY);
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

export const DbViewerView: React.FC = () => {
  const {
    servers,
    selectedServerId,
    lang,
    theme,
    safeMode,
    setHostKeyPrompt,
    refreshServers,
    pushToast,
    askConfirm,
  } = useAppStore();
  const server = servers.find((s) => s.id === selectedServerId) ?? null;

  // Connection configuration & saved encrypted profiles
  const [engine, setEngine] = useState<"mysql" | "postgres" | "redis">("mysql");
  const [host, setHost] = useState("127.0.0.1");
  const [port, setPort] = useState("3306");
  const [username, setUsername] = useState("root");
  const [password, setPassword] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [database, setDatabase] = useState("");
  const [dockerContainer, setDockerContainer] = useState("");
  const [readonlyOnly, setReadonlyOnly] = useState(true);
  const [configOpen, setConfigOpen] = useState(true);
  const [isConnectedDb, setIsConnectedDb] = useState(false);

  const [profiles, setProfiles] = useState<DbConnectionProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string>("");
  const [saveProfileOpen, setSaveProfileOpen] = useState(false);
  const [profileNameDraft, setProfileNameDraft] = useState("");

  const [discovered, setDiscovered] = useState<DiscoveredDbService[] | null>(null);
  const [discovering, setDiscovering] = useState(false);

  // Schema explorer state
  const [databases, setDatabases] = useState<string[]>([]);
  const [tables, setTables] = useState<DbTableInfo[]>([]);
  const [tableFilter, setTableFilter] = useState("");
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [createDbOpen, setCreateDbOpen] = useState(false);
  const [newDbName, setNewDbName] = useState("");

  // Workspace tab state
  const [wsTab, setWsTab] = useState<WorkspaceTab>("data");
  const [loading, setLoading] = useState(false);
  const [connecting, setConnecting] = useState(false);

  // Data Grid state (pagination, sorting, filtering, inline editing, selection)
  const [browseRes, setBrowseRes] = useState<DbBrowseResult | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [orderBy, setOrderBy] = useState<string | null>(null);
  const [orderDir, setOrderDir] = useState<"ASC" | "DESC">("ASC");
  const [filterCol, setFilterCol] = useState("");
  const [filterVal, setFilterVal] = useState("");
  const [selectedRowIdxs, setSelectedRowIdxs] = useState<Set<number>>(new Set());
  const [editingCell, setEditingCell] = useState<{
    rowIdx: number;
    colIdx: number;
    value: string;
    isNull: boolean;
  } | null>(null);
  const [inspectRowIdx, setInspectRowIdx] = useState<number | null>(null);
  const [insertModalOpen, setInsertModalOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);

  // Structure & DDL state
  const [structure, setStructure] = useState<DbTableStructure | null>(null);
  const [loadingStruct, setLoadingStruct] = useState(false);

  // SQL Console state
  const [queryText, setQueryText] = useState("SELECT * FROM users LIMIT 50;");
  const [sqlResult, setSqlResult] = useState<DbQueryResult | null>(null);
  const [sqlViewMode, setSqlViewMode] = useState<"table" | "raw">("table");
  const [sqlHistory, setSqlHistory] = useState<string[]>(() => loadSqlHistory());
  const [historyOpen, setHistoryOpen] = useState(false);

  // Redis key inspector state
  const [redisKeyMeta, setRedisKeyMeta] = useState<{
    key: string;
    type: string;
    ttl: string;
    value: string;
  } | null>(null);
  const [redisEditVal, setRedisEditVal] = useState("");
  const [redisEditTtl, setRedisEditTtl] = useState("");
  const [newRedisModal, setNewRedisModal] = useState(false);
  const [newRedisKey, setNewRedisKey] = useState("");
  const [newRedisVal, setNewRedisVal] = useState("");
  const [newRedisTtl, setNewRedisTtl] = useState("");

  const effectiveReadonly = readonlyOnly || safeMode;

  const buildSpec = useCallback(
    (overrides?: Partial<DbConnSpec>): DbConnSpec => ({
      engine,
      host: host.trim() || "127.0.0.1",
      port: Number(port) || (engine === "mysql" ? 3306 : engine === "postgres" ? 5432 : 6379),
      username: username.trim(),
      password,
      database: database.trim(),
      dockerContainer: dockerContainer.trim(),
      ...overrides,
    }),
    [engine, host, port, username, password, database, dockerContainer]
  );

  // Load saved profiles whenever server changes
  const refreshProfiles = useCallback(async () => {
    if (!server) {
      setProfiles([]);
      return;
    }
    try {
      const list = await api.dbListConnections(server.id);
      setProfiles(list);
    } catch {
      setProfiles([]);
    }
  }, [server]);

  useEffect(() => {
    setDatabases([]);
    setTables([]);
    setSelectedTable(null);
    setBrowseRes(null);
    setStructure(null);
    setSqlResult(null);
    setRedisKeyMeta(null);
    setDiscovered(null);
    setIsConnectedDb(false);
    setActiveProfileId("");
    setConfigOpen(true);
    void refreshProfiles();
  }, [server?.id, refreshProfiles]);

  const handleEngineChange = (next: "mysql" | "postgres" | "redis") => {
    setEngine(next);
    setDatabases([]);
    setTables([]);
    setSelectedTable(null);
    setBrowseRes(null);
    setStructure(null);
    setSqlResult(null);
    setRedisKeyMeta(null);
    setIsConnectedDb(false);
    if (next === "mysql") {
      setPort("3306");
      setUsername("root");
      setDatabase("");
      setQueryText("SHOW TABLES;");
    } else if (next === "postgres") {
      setPort("5432");
      setUsername("postgres");
      setDatabase("postgres");
      setQueryText("SELECT tablename FROM pg_tables WHERE schemaname = 'public' LIMIT 50;");
    } else {
      setPort("6379");
      setUsername("");
      setDatabase("0");
      setQueryText("INFO keyspace");
    }
  };

  const handleDiscover = async () => {
    if (!server?.connected) return;
    setDiscovering(true);
    try {
      const items = await api.dbDiscoverServices(server.id);
      setDiscovered(items);
      if (items.length === 0) {
        pushToast(
          "info",
          lang === "vi"
            ? "Không phát hiện dịch vụ MySQL / PostgreSQL / Redis nào đang chạy."
            : "No running MySQL / PostgreSQL / Redis service detected."
        );
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setDiscovering(false);
    }
  };

  const applyDiscovered = (svc: DiscoveredDbService) => {
    const eng = (svc.engine === "postgres" || svc.engine === "redis" ? svc.engine : "mysql") as
      | "mysql"
      | "postgres"
      | "redis";
    setEngine(eng);
    setHost(svc.host);
    setPort(String(svc.port));
    setUsername(svc.username);
    setDockerContainer(svc.dockerContainer);
    setDatabase(eng === "postgres" ? "postgres" : eng === "redis" ? "0" : "");
    setDiscovered(null);
    setConfigOpen(true);
    pushToast("info", `${lang === "vi" ? "Đã điền cấu hình" : "Filled"}: ${svc.label}`);
  };

  const applyProfile = (prof: DbConnectionProfile) => {
    const eng = (prof.engine === "postgres" || prof.engine === "redis" ? prof.engine : "mysql") as
      | "mysql"
      | "postgres"
      | "redis";
    setActiveProfileId(prof.id);
    setEngine(eng);
    setHost(prof.host);
    setPort(String(prof.port));
    setUsername(prof.username);
    setPassword(prof.password);
    setDatabase(prof.database);
    setDockerContainer(prof.dockerContainer);
    void connectAndLoad(
      {
        engine: eng,
        host: prof.host,
        port: prof.port,
        username: prof.username,
        password: prof.password,
        database: prof.database,
        dockerContainer: prof.dockerContainer,
      },
      eng
    );
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!server || !profileNameDraft.trim()) return;
    const sp = buildSpec();
    try {
      const saved = await api.dbUpsertConnection({
        id: activeProfileId || null,
        serverId: server.id,
        name: profileNameDraft.trim(),
        engine: sp.engine,
        host: sp.host,
        port: sp.port,
        username: sp.username,
        password: sp.password,
        database: sp.database,
        dockerContainer: sp.dockerContainer,
      });
      setActiveProfileId(saved.id);
      setSaveProfileOpen(false);
      setProfileNameDraft("");
      await refreshProfiles();
      pushToast("success", lang === "vi" ? "Đã lưu kết nối (mật khẩu mã hóa trong két)." : "Profile saved.");
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleDeleteProfile = async () => {
    if (!activeProfileId) return;
    const prof = profiles.find((p) => p.id === activeProfileId);
    const ok = await askConfirm({
      title: lang === "vi" ? `Xóa cấu hình "${prof?.name}"?` : `Delete profile "${prof?.name}"?`,
      confirmLabel: lang === "vi" ? "Xóa" : "Delete",
      danger: true,
    });
    if (!ok) return;
    await api.dbDeleteConnection(activeProfileId);
    setActiveProfileId("");
    await refreshProfiles();
  };

  const connectAndLoad = async (
    specOverride?: DbConnSpec,
    engineOverride?: "mysql" | "postgres" | "redis"
  ) => {
    if (!server?.connected) return;
    const sp = specOverride ?? buildSpec();
    const eng = engineOverride ?? engine;
    setLoading(true);
    try {
      const dbs = await api.dbListDatabases(server.id, sp);
      setDatabases(dbs);
      setIsConnectedDb(true);
      setConfigOpen(false);
      const firstDb =
        sp.database && dbs.includes(sp.database)
          ? sp.database
          : dbs.find(
              (d) => !["information_schema", "performance_schema", "sys", "mysql"].includes(d)
            ) ??
            dbs[0] ??
            "";
      setDatabase(firstDb);
      setSelectedTable(null);
      setBrowseRes(null);
      setStructure(null);
      setRedisKeyMeta(null);
      if (firstDb || eng === "redis") {
        const tbls = await api.dbListTables(server.id, { ...sp, database: firstDb });
        setTables(tbls);
      }
      pushToast(
        "success",
        `${eng.toUpperCase()} · ${dbs.length} ${eng === "redis" ? "keyspace" : "database"}`
      );
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const handleSelectDb = async (dbName: string) => {
    if (!server?.connected) return;
    setDatabase(dbName);
    setSelectedTable(null);
    setBrowseRes(null);
    setStructure(null);
    setRedisKeyMeta(null);
    setLoading(true);
    try {
      const tbls = await api.dbListTables(server.id, buildSpec({ database: dbName }));
      setTables(tbls);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const loadBrowse = useCallback(
    async (
      tableName: string,
      opts?: {
        page?: number;
        pageSize?: number;
        orderBy?: string | null;
        orderDir?: "ASC" | "DESC";
        filterCol?: string;
        filterVal?: string;
      }
    ) => {
      if (!server?.connected) return;
      const nextPage = opts?.page ?? page;
      const nextSize = opts?.pageSize ?? pageSize;
      const nextOrderBy = opts?.orderBy !== undefined ? opts.orderBy : orderBy;
      const nextOrderDir = opts?.orderDir ?? orderDir;
      const nextFilterCol = opts?.filterCol !== undefined ? opts.filterCol : filterCol;
      const nextFilterVal = opts?.filterVal !== undefined ? opts.filterVal : filterVal;

      setLoading(true);
      setSelectedRowIdxs(new Set());
      setEditingCell(null);
      try {
        const res = await api.dbBrowseTable(server.id, buildSpec(), tableName, {
          page: nextPage,
          pageSize: nextSize,
          orderBy: nextOrderBy,
          orderDir: nextOrderDir,
          filterCol: nextFilterCol || null,
          filterVal: nextFilterVal || null,
        });
        setBrowseRes(res);
        setPage(res.page);
        setPageSize(res.pageSize);
        if (!nextFilterCol && res.columns.length > 0) {
          setFilterCol(res.columns[0]);
        }
      } catch (err) {
        pushToast("error", extractErrorMessage(err));
      } finally {
        setLoading(false);
      }
    },
    [server, buildSpec, page, pageSize, orderBy, orderDir, filterCol, filterVal, pushToast]
  );

  const loadStructure = useCallback(
    async (tableName: string) => {
      if (!server?.connected || engine === "redis") return;
      setLoadingStruct(true);
      try {
        const st = await api.dbDescribeTable(server.id, buildSpec(), tableName);
        setStructure(st);
      } catch (err) {
        pushToast("error", extractErrorMessage(err));
      } finally {
        setLoadingStruct(false);
      }
    },
    [server, engine, buildSpec, pushToast]
  );

  const handleSelectTable = async (tbl: string) => {
    if (!server?.connected) return;
    setSelectedTable(tbl);
    setOrderBy(null);
    setOrderDir("ASC");
    setFilterCol("");
    setFilterVal("");
    setPage(1);

    if (engine === "redis") {
      setLoading(true);
      try {
        const res = await api.dbPreviewTable(server.id, buildSpec(), tbl, 50);
        const row = res.rows[0] ?? [tbl, "string", "-1", ""];
        setRedisKeyMeta({ key: row[0], type: row[1], ttl: row[2], value: row[3] ?? "" });
        setRedisEditVal(row[3] ?? "");
        setRedisEditTtl(row[2] === "-1" ? "" : row[2]);
      } catch (err) {
        pushToast("error", extractErrorMessage(err));
      } finally {
        setLoading(false);
      }
      return;
    }

    setQueryText(
      engine === "mysql"
        ? `SELECT * FROM \`${tbl}\` LIMIT 50;`
        : `SELECT * FROM "${tbl}" LIMIT 50;`
    );
    await Promise.all([
      loadBrowse(tbl, { page: 1, orderBy: null, filterCol: "", filterVal: "" }),
      loadStructure(tbl),
    ]);
  };

  const handleSortColumn = (col: string) => {
    if (!selectedTable) return;
    let nextDir: "ASC" | "DESC" = "ASC";
    if (orderBy === col) {
      nextDir = orderDir === "ASC" ? "DESC" : "ASC";
    }
    setOrderBy(col);
    setOrderDir(nextDir);
    void loadBrowse(selectedTable, { page: 1, orderBy: col, orderDir: nextDir });
  };

  const handleSaveInlineCell = async () => {
    if (!server || !selectedTable || !browseRes?.primaryKey || !editingCell) return;
    const pkIdx = browseRes.columns.indexOf(browseRes.primaryKey);
    if (pkIdx < 0) return;
    const pkVal = browseRes.rows[editingCell.rowIdx]?.[pkIdx];
    const targetCol = browseRes.columns[editingCell.colIdx];
    if (pkVal === undefined || !targetCol) return;

    try {
      const msg = await api.dbUpdateCell(
        server.id,
        buildSpec(),
        selectedTable,
        browseRes.primaryKey,
        pkVal,
        targetCol,
        editingCell.isNull ? null : editingCell.value
      );
      pushToast("success", msg);
      setEditingCell(null);
      await loadBrowse(selectedTable);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleInsertRow = async (fields: DbRowFieldInput[]) => {
    if (!server || !selectedTable) return;
    const msg = await api.dbInsertRow(server.id, buildSpec(), selectedTable, fields);
    pushToast("success", msg);
    await loadBrowse(selectedTable);
  };

  const handleDeleteSelectedRows = async () => {
    if (!server || !selectedTable || !browseRes?.primaryKey || selectedRowIdxs.size === 0) return;
    const pkIdx = browseRes.columns.indexOf(browseRes.primaryKey);
    if (pkIdx < 0) return;
    const pkVals = Array.from(selectedRowIdxs)
      .map((i) => browseRes.rows[i]?.[pkIdx])
      .filter((v): v is string => v !== undefined);
    const ok = await askConfirm({
      title:
        lang === "vi"
          ? `Xóa ${pkVals.length} dòng khỏi ${selectedTable}?`
          : `Delete ${pkVals.length} row(s) from ${selectedTable}?`,
      message: `${browseRes.primaryKey} IN (${pkVals.slice(0, 6).join(", ")}${pkVals.length > 6 ? "..." : ""})`,
      confirmLabel: lang === "vi" ? "Xóa" : "Delete",
      danger: true,
    });
    if (!ok) return;
    try {
      const msg = await api.dbDeleteRows(
        server.id,
        buildSpec(),
        selectedTable,
        browseRes.primaryKey,
        pkVals
      );
      pushToast("success", msg);
      await loadBrowse(selectedTable);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleCreateDatabase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!server || !newDbName.trim()) return;
    try {
      const msg = await api.dbCreateDatabase(server.id, buildSpec(), newDbName.trim());
      pushToast("success", msg);
      setCreateDbOpen(false);
      const created = newDbName.trim();
      setNewDbName("");
      await connectAndLoad(buildSpec({ database: created }));
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleTableMaint = async (action: "truncate" | "drop") => {
    if (!server || !selectedTable) return;
    const ok = await askConfirm({
      title:
        action === "drop"
          ? lang === "vi"
            ? `XÓA VĨNH VIỄN bảng "${selectedTable}"?`
            : `DROP table "${selectedTable}"?`
          : lang === "vi"
          ? `Làm trống toàn bộ dữ liệu "${selectedTable}"?`
          : `TRUNCATE table "${selectedTable}"?`,
      message:
        lang === "vi"
          ? "Thao tác không thể hoàn tác nếu chưa sao lưu."
          : "This action cannot be undone without a backup.",
      confirmLabel: action.toUpperCase(),
      danger: true,
    });
    if (!ok) return;
    try {
      const msg = await api.dbTableMaintenance(server.id, buildSpec(), selectedTable, action);
      pushToast("success", msg);
      if (action === "drop") {
        setSelectedTable(null);
        setBrowseRes(null);
        setStructure(null);
        await handleSelectDb(database);
      } else {
        await loadBrowse(selectedTable, { page: 1 });
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleExportSqlDump = async (tableOpt: string | null) => {
    if (!server?.connected) return;
    const fname = tableOpt ? `${database}_${tableOpt}.sql` : `${database || "dump"}.sql`;
    try {
      const dest = await saveFileDialog({
        defaultPath: fname,
        filters: [{ name: "SQL Dump", extensions: ["sql"] }],
      });
      if (!dest) return;
      setLoading(true);
      const bytes = await api.dbExportSql(server.id, buildSpec(), tableOpt, dest);
      pushToast("success", `${fname} (${formatBytes(bytes)})`);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const handleRunSql = useCallback(
    async (sqlOverride?: string) => {
      const q = (sqlOverride ?? queryText).trim();
      if (!server?.connected || !q) return;
      setLoading(true);
      try {
        const res = await api.dbRunQuery(server.id, buildSpec(), q, effectiveReadonly);
        setSqlResult(res);
        setSqlHistory((prev) => {
          const next = [q, ...prev.filter((x) => x !== q)].slice(0, 20);
          localStorage.setItem(SQL_HISTORY_KEY, JSON.stringify(next));
          return next;
        });
        if (res.columns.length === 0 && !res.raw.trim()) {
          pushToast("success", `${lang === "vi" ? "Thực thi thành công" : "Executed"} (${res.durationMs}ms)`);
        }
      } catch (err) {
        pushToast("error", extractErrorMessage(err));
      } finally {
        setLoading(false);
      }
    },
    [server, queryText, buildSpec, effectiveReadonly, lang, pushToast]
  );

  const handleRedisSave = async () => {
    if (!server || !redisKeyMeta) return;
    try {
      const ttl = redisEditTtl.trim() ? Number(redisEditTtl.trim()) : null;
      const msg = await api.dbRedisSetKey(server.id, buildSpec(), redisKeyMeta.key, redisEditVal, ttl);
      pushToast("success", msg);
      await handleSelectTable(redisKeyMeta.key);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleRedisCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!server || !newRedisKey.trim()) return;
    try {
      const ttl = newRedisTtl.trim() ? Number(newRedisTtl.trim()) : null;
      const msg = await api.dbRedisSetKey(server.id, buildSpec(), newRedisKey.trim(), newRedisVal, ttl);
      pushToast("success", msg);
      setNewRedisModal(false);
      const createdKey = newRedisKey.trim();
      setNewRedisKey("");
      setNewRedisVal("");
      setNewRedisTtl("");
      await handleSelectDb(database);
      await handleSelectTable(createdKey);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleRedisDelete = async (key: string) => {
    if (!server) return;
    const ok = await askConfirm({
      title: lang === "vi" ? `Xóa Redis key "${key}"?` : `Delete Redis key "${key}"?`,
      confirmLabel: lang === "vi" ? "Xóa" : "Delete",
      danger: true,
    });
    if (!ok) return;
    try {
      const msg = await api.dbRedisDeleteKey(server.id, buildSpec(), key);
      pushToast("success", msg);
      setRedisKeyMeta(null);
      setSelectedTable(null);
      await handleSelectDb(database);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  const handleConnectServer = async () => {
    if (!server) return;
    setConnecting(true);
    try {
      const res = await api.connectServer(server.id, false);
      if (res.hostKeyStatus === "unknown" || res.hostKeyStatus === "mismatch") {
        setHostKeyPrompt({
          serverId: server.id,
          serverName: server.name,
          action: "connect",
          result: res,
        });
      } else if (res.ok) {
        await refreshServers();
      } else {
        pushToast("error", res.message);
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setConnecting(false);
    }
  };

  const filteredTables = useMemo(() => {
    const q = tableFilter.trim().toLowerCase();
    if (!q) return tables;
    return tables.filter((t) => t.name.toLowerCase().includes(q));
  }, [tables, tableFilter]);

  const totalPages = browseRes ? Math.max(1, Math.ceil(browseRes.totalCount / browseRes.pageSize)) : 1;

  const sqlSnippets = useMemo(() => {
    if (engine === "mysql") {
      return [
        { label: "SHOW TABLES", sql: "SHOW TABLES;" },
        { label: "Processlist", sql: "SHOW FULL PROCESSLIST;" },
        {
          label: "Top Table Sizes",
          sql: "SELECT TABLE_NAME, TABLE_ROWS, ROUND((DATA_LENGTH+INDEX_LENGTH)/1024/1024, 2) AS size_mb FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY (DATA_LENGTH+INDEX_LENGTH) DESC LIMIT 20;",
        },
        { label: "Variables", sql: "SHOW VARIABLES LIKE 'max_connections';" },
      ];
    }
    return [
      { label: "Tables", sql: "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename;" },
      { label: "Active Queries", sql: "SELECT pid, usename, state, now() - query_start AS duration, left(query, 120) AS query FROM pg_stat_activity WHERE state != 'idle' ORDER BY duration DESC LIMIT 20;" },
      { label: "Top Table Sizes", sql: "SELECT relname AS table_name, n_live_tup AS rows, pg_size_pretty(pg_total_relation_size(relid)) AS total_size FROM pg_stat_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 20;" },
      { label: "DB Sizes", sql: "SELECT datname, pg_size_pretty(pg_database_size(datname)) AS size FROM pg_database ORDER BY pg_database_size(datname) DESC;" },
    ];
  }, [engine]);

  if (!server) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-muted">
        {lang === "vi" ? "Chọn một VPS bên trái." : "Select a server from the sidebar."}
      </div>
    );
  }

  if (!server.connected) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-3 rounded-xl border border-border bg-surface p-6 text-center">
          <div className="text-sm font-semibold text-foreground">
            {server.name} · {lang === "vi" ? "Ngoại tuyến" : "Offline"}
          </div>
          <button
            onClick={() => void handleConnectServer()}
            disabled={connecting}
            className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-4 text-xs font-medium"
          >
            {connecting ? <Loader2 className="size-3.5 animate-spin" /> : <Plug className="size-3.5" />}
            <span>{lang === "vi" ? "Kết nối SSH" : "Connect SSH"}</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-3 overflow-hidden p-4 lg:p-5">
      {/* Studio Top Bar: Saved Profiles + Auto-Discover + Status + Guard */}
      <div className="shrink-0 space-y-2.5 rounded-xl border border-border bg-surface p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-2 pr-1">
              <Database className="size-4 text-primary" />
              <span className="text-xs font-semibold text-foreground">Database Studio</span>
              {isConnectedDb && (
                <StatusBadge tone="success">
                  {engine.toUpperCase()} · {database || (dockerContainer || host)}
                </StatusBadge>
              )}
            </div>

            {profiles.length > 0 && (
              <div className="flex items-center gap-1">
                <select
                  value={activeProfileId}
                  onChange={(e) => {
                    const prof = profiles.find((p) => p.id === e.target.value);
                    if (prof) applyProfile(prof);
                    else setActiveProfileId("");
                  }}
                  className="np-input h-8 max-w-[190px] rounded-lg px-2 text-xs"
                >
                  <option value="">{lang === "vi" ? "Kết nối đã lưu..." : "Saved profiles..."}</option>
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      [{p.engine.toUpperCase()}] {p.name}
                    </option>
                  ))}
                </select>
                {activeProfileId && (
                  <button
                    type="button"
                    onClick={() => void handleDeleteProfile()}
                    className="np-btn inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted hover:text-danger"
                    title={lang === "vi" ? "Xóa kết nối đã lưu" : "Delete profile"}
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                )}
              </div>
            )}

            <button
              type="button"
              disabled={discovering}
              onClick={() => void handleDiscover()}
              className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
              title={lang === "vi" ? "Tự động quét MySQL / PostgreSQL / Redis trên VPS & Docker" : "Auto-detect DBs on VPS & Docker"}
            >
              {discovering ? (
                <Loader2 className="size-3.5 animate-spin text-primary" />
              ) : (
                <Radar className="size-3.5 text-primary" />
              )}
              <span>{lang === "vi" ? "Quét DB trên VPS" : "Auto-Detect"}</span>
            </button>

            <button
              type="button"
              onClick={() => setConfigOpen((o) => !o)}
              className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium ${
                configOpen ? "bg-secondary text-foreground" : "np-btn"
              }`}
            >
              <Settings2 className="size-3.5 text-muted" />
              <span>{lang === "vi" ? "Kết nối" : "Connection"}</span>
              <ChevronDown className={`size-3 transition ${configOpen ? "rotate-180" : ""}`} />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label
              className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs ${
                effectiveReadonly
                  ? "border-warning/30 bg-warning-bg text-warning"
                  : "border-border text-muted hover:text-foreground"
              }`}
              title={
                safeMode
                  ? lang === "vi"
                    ? "Đang khóa bởi Safe Mode trên thanh tiêu đề"
                    : "Locked by Safe Mode"
                  : undefined
              }
            >
              <input
                type="checkbox"
                checked={effectiveReadonly}
                disabled={safeMode}
                onChange={(e) => setReadonlyOnly(e.target.checked)}
                className="rounded accent-primary"
              />
              <ShieldCheck className="size-3.5" />
              <span>{lang === "vi" ? "Chỉ đọc" : "Read-only"}</span>
            </label>

            {isConnectedDb && engine !== "redis" && database && (
              <button
                type="button"
                disabled={loading}
                onClick={() => void handleExportSqlDump(null)}
                className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
                title={lang === "vi" ? "Xuất toàn bộ Database ra tệp .sql về máy" : "Dump full DB to local .sql file"}
              >
                <Download className="size-3.5 text-muted" />
                <span>Dump DB (.sql)</span>
              </button>
            )}
          </div>
        </div>

        {/* Auto-Discovered DB Services Chips */}
        {discovered && discovered.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-background px-3 py-2 text-xs">
            <span className="text-[11px] font-medium text-muted">
              {lang === "vi" ? "Tìm thấy trên VPS:" : "Detected:"}
            </span>
            {discovered.map((svc, idx) => (
              <button
                key={`${svc.label}-${idx}`}
                type="button"
                onClick={() => applyDiscovered(svc)}
                className="np-btn inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-[11px] font-medium hover:border-primary/40 hover:text-primary"
              >
                <span className="uppercase text-primary">{svc.engine}</span>
                <span>{svc.label}</span>
              </button>
            ))}
            <button
              type="button"
              onClick={() => setDiscovered(null)}
              className="ml-auto cursor-pointer text-muted hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          </div>
        )}

        {/* Collapsible Connection Config Form */}
        {configOpen && (
          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2.5">
            <div className="seg-track inline-flex rounded-lg p-0.5 text-xs">
              {(["mysql", "postgres", "redis"] as const).map((eng) => (
                <button
                  key={eng}
                  type="button"
                  onClick={() => handleEngineChange(eng)}
                  className={`h-7 cursor-pointer rounded-md px-2.5 font-medium uppercase ${
                    engine === eng ? "seg-active" : "text-muted hover:text-foreground"
                  }`}
                >
                  {eng}
                </button>
              ))}
            </div>

            <input
              value={host}
              onChange={(e) => setHost(e.target.value)}
              placeholder="127.0.0.1"
              aria-label="Host"
              className="np-input h-8 w-28 rounded-lg px-2.5 font-mono-code text-xs"
            />
            <input
              value={port}
              onChange={(e) => setPort(e.target.value)}
              placeholder="Port"
              aria-label="Port"
              className="np-input h-8 w-16 rounded-lg px-2 font-mono-code text-xs"
            />
            {engine !== "redis" && (
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="User"
                aria-label="User"
                className="np-input h-8 w-24 rounded-lg px-2.5 font-mono-code text-xs"
              />
            )}
            <div className="relative">
              <input
                type={showPass ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={lang === "vi" ? "Mật khẩu" : "Password"}
                className="np-input h-8 w-36 rounded-lg pl-2.5 pr-7 text-xs"
              />
              <button
                type="button"
                onClick={() => setShowPass((v) => !v)}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer text-muted hover:text-foreground"
              >
                {showPass ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
              </button>
            </div>
            <input
              value={dockerContainer}
              onChange={(e) => setDockerContainer(e.target.value)}
              placeholder={lang === "vi" ? "Docker container (nếu có)" : "Docker container (opt)"}
              className="np-input h-8 w-44 rounded-lg px-2.5 font-mono-code text-xs"
            />

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={loading}
                onClick={() => void connectAndLoad()}
                className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium"
              >
                {loading ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
                <span>{lang === "vi" ? "Kết nối" : "Connect"}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setProfileNameDraft(
                    profiles.find((p) => p.id === activeProfileId)?.name ??
                      `${engine.toUpperCase()} ${dockerContainer || server.name}`
                  );
                  setSaveProfileOpen(true);
                }}
                className="np-btn inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-xs"
                title={lang === "vi" ? "Lưu cấu hình kết nối (mã hóa trong két)" : "Save encrypted profile"}
              >
                <Bookmark className="size-3.5 text-muted" />
                <span>{lang === "vi" ? "Lưu" : "Save"}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Main Split: Left Schema Explorer + Right Studio Workspace */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-hidden lg:grid-cols-12">
        {/* LEFT SIDEBAR: Database + Searchable Table/Key List */}
        <aside className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-surface lg:col-span-3">
          <div className="space-y-2 border-b border-border p-2.5">
            <div className="flex items-center gap-1.5">
              <select
                value={database}
                onChange={(e) => void handleSelectDb(e.target.value)}
                className="np-input h-8 min-w-0 flex-1 rounded-lg px-2 font-mono-code text-xs"
              >
                <option value="">
                  {databases.length === 0
                    ? lang === "vi"
                      ? "Bấm Kết nối ở trên..."
                      : "Click Connect above..."
                    : lang === "vi"
                    ? "Chọn database..."
                    : "Select database..."}
                </option>
                {databases.map((db) => (
                  <option key={db} value={db}>
                    {engine === "redis" ? `db${db}` : db}
                  </option>
                ))}
              </select>
              {isConnectedDb && engine !== "redis" && !effectiveReadonly && (
                <button
                  type="button"
                  onClick={() => setCreateDbOpen(true)}
                  className="np-btn inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted hover:text-foreground"
                  title={lang === "vi" ? "Tạo Database mới" : "New Database"}
                >
                  <Plus className="size-3.5" />
                </button>
              )}
              {isConnectedDb && engine === "redis" && !effectiveReadonly && (
                <button
                  type="button"
                  onClick={() => setNewRedisModal(true)}
                  className="np-btn inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted hover:text-foreground"
                  title={lang === "vi" ? "Thêm Key mới" : "New Redis Key"}
                >
                  <Plus className="size-3.5" />
                </button>
              )}
              <button
                type="button"
                disabled={!isConnectedDb || loading}
                onClick={() => void handleSelectDb(database)}
                className="np-btn inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted hover:text-foreground disabled:opacity-40"
                title={lang === "vi" ? "Tải lại danh sách" : "Refresh"}
              >
                <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
              </button>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted" />
              <input
                value={tableFilter}
                onChange={(e) => setTableFilter(e.target.value)}
                placeholder={
                  engine === "redis"
                    ? lang === "vi"
                      ? `Lọc key (${tables.length})...`
                      : `Filter keys (${tables.length})...`
                    : lang === "vi"
                    ? `Lọc bảng (${tables.length})...`
                    : `Filter tables (${tables.length})...`
                }
                className="np-input h-7 w-full rounded-md pl-8 pr-2 text-[11px]"
              />
            </div>
          </div>

          <div className="min-h-0 flex-1 divide-y divide-border/50 overflow-y-auto">
            {filteredTables.length === 0 ? (
              <div className="px-4 py-10 text-center text-xs text-muted">
                {!isConnectedDb
                  ? lang === "vi"
                    ? "Bấm Quét DB hoặc Kết nối để duyệt bảng."
                    : "Click Auto-Detect or Connect to browse."
                  : engine === "redis"
                  ? lang === "vi"
                    ? "Không có key nào."
                    : "No keys found."
                  : lang === "vi"
                  ? "Không có bảng nào."
                  : "No tables found."}
              </div>
            ) : (
              filteredTables.map((t) => {
                const active = selectedTable === t.name;
                return (
                  <button
                    key={t.name}
                    type="button"
                    onClick={() => void handleSelectTable(t.name)}
                    className={`group flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-xs transition ${
                      active
                        ? "bg-secondary font-medium text-foreground"
                        : "text-foreground hover:bg-item-hover"
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <Table2 className={`size-3.5 shrink-0 ${active ? "text-primary" : "text-muted"}`} />
                        <span className="truncate font-mono-code">{t.name}</span>
                      </div>
                      {engine !== "redis" && t.extra && (
                        <div className="mt-0.5 pl-5 font-mono-code text-[10px] text-muted">
                          {t.rowsApprox.toLocaleString()} {lang === "vi" ? "dòng" : "rows"} · {t.extra}
                        </div>
                      )}
                    </div>
                    {engine === "redis" && (
                      <span className="shrink-0 rounded bg-background px-1.5 py-0.5 font-mono-code text-[10px] text-muted">
                        {t.extra}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* RIGHT WORKSPACE: Redis Inspector OR Full SQL Studio (Data / Structure / SQL Console) */}
        <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-surface lg:col-span-9">
          {engine === "redis" ? (
            /* REDIS WORKSPACE */
            <div className="flex min-h-0 flex-1 flex-col divide-y divide-border overflow-hidden">
              <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4">
                {redisKeyMeta ? (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-mono-code text-sm font-semibold text-foreground">
                          {redisKeyMeta.key}
                        </span>
                        <StatusBadge tone="primary">{redisKeyMeta.type.toUpperCase()}</StatusBadge>
                        <span className="font-mono-code text-xs text-muted">
                          TTL: {redisKeyMeta.ttl === "-1" ? "∞" : `${redisKeyMeta.ttl}s`}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {!effectiveReadonly && redisKeyMeta.type === "string" && (
                          <>
                            <input
                              value={redisEditTtl}
                              onChange={(e) => setRedisEditTtl(e.target.value)}
                              placeholder="TTL (s)"
                              className="np-input h-8 w-20 rounded-lg px-2 font-mono-code text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => void handleRedisSave()}
                              className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg px-3 text-xs font-medium"
                            >
                              <Save className="size-3.5" />
                              <span>{lang === "vi" ? "Lưu" : "Save"}</span>
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard.writeText(redisKeyMeta.value);
                            pushToast("info", lang === "vi" ? "Đã sao chép." : "Copied.");
                          }}
                          className="np-btn inline-flex size-8 cursor-pointer items-center justify-center rounded-lg"
                          title="Copy"
                        >
                          <Copy className="size-3.5" />
                        </button>
                        {!effectiveReadonly && (
                          <button
                            type="button"
                            onClick={() => void handleRedisDelete(redisKeyMeta.key)}
                            className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg bg-danger-bg px-2.5 text-xs font-medium text-danger hover:bg-danger-bg-hover"
                          >
                            <Trash2 className="size-3.5" />
                            <span>{lang === "vi" ? "Xóa" : "Delete"}</span>
                          </button>
                        )}
                      </div>
                    </div>
                    <textarea
                      rows={10}
                      readOnly={effectiveReadonly || redisKeyMeta.type !== "string"}
                      value={redisEditVal}
                      onChange={(e) => setRedisEditVal(e.target.value)}
                      className="np-input min-h-[220px] flex-1 rounded-xl p-3 font-mono-code text-xs"
                    />
                  </>
                ) : (
                  <div className="flex flex-1 items-center justify-center text-xs text-muted">
                    {lang === "vi"
                      ? "Chọn một Redis key bên trái để xem/sửa giá trị, hoặc chạy lệnh CLI bên dưới."
                      : "Select a Redis key on the left, or run a Redis command below."}
                  </div>
                )}
              </div>

              {/* Redis CLI Strip */}
              <div className="shrink-0 space-y-2 p-3">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleRunSql();
                  }}
                  className="flex gap-2"
                >
                  <input
                    value={queryText}
                    onChange={(e) => setQueryText(e.target.value)}
                    placeholder="INFO keyspace · DBSIZE · GET my_key"
                    className="np-input h-8 flex-1 rounded-lg px-3 font-mono-code text-xs"
                  />
                  <button
                    type="submit"
                    disabled={loading}
                    className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
                  >
                    <Play className="size-3.5" />
                    <span>Redis CLI</span>
                  </button>
                </form>
                {sqlResult && (
                  <pre className="term-panel max-h-40 overflow-auto whitespace-pre-wrap rounded-lg p-3 font-mono-code text-[11px] text-[#e6edf3]">
                    {sqlResult.raw || "(empty)"}
                  </pre>
                )}
              </div>
            </div>
          ) : (
            /* SQL STUDIO WORKSPACE (MySQL & PostgreSQL) */
            <>
              {/* Workspace Tabs Header */}
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-3.5 py-2">
                <div className="flex items-center gap-3">
                  <div className="seg-track inline-flex rounded-lg p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setWsTab("data")}
                      className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 transition-colors ${
                        wsTab === "data" ? "seg-active" : "text-muted hover:text-foreground"
                      }`}
                    >
                      <Table2 className="size-3.5" />
                      <span>{lang === "vi" ? "Dữ liệu" : "Data"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setWsTab("structure")}
                      className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 transition-colors ${
                        wsTab === "structure" ? "seg-active" : "text-muted hover:text-foreground"
                      }`}
                    >
                      <Layers className="size-3.5" />
                      <span>{lang === "vi" ? "Cấu trúc" : "Structure"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setWsTab("sql")}
                      className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 transition-colors ${
                        wsTab === "sql" ? "seg-active" : "text-muted hover:text-foreground"
                      }`}
                    >
                      <Code2 className="size-3.5" />
                      <span>SQL Console</span>
                    </button>
                  </div>

                  {selectedTable && (
                    <span className="hidden font-mono-code text-xs text-muted md:inline">
                      {database}.{selectedTable}
                    </span>
                  )}
                </div>

                {selectedTable && wsTab === "data" && (
                  <div className="relative flex flex-wrap items-center gap-1.5">
                    {!effectiveReadonly && structure && (
                      <button
                        type="button"
                        onClick={() => setInsertModalOpen(true)}
                        className="np-btn inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2.5 text-[11px] font-medium"
                      >
                        <Plus className="size-3 text-primary" />
                        <span>{lang === "vi" ? "Thêm dòng" : "Insert"}</span>
                      </button>
                    )}
                    {!effectiveReadonly && selectedRowIdxs.size > 0 && browseRes?.primaryKey && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteSelectedRows()}
                        className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md bg-danger-bg px-2.5 text-[11px] font-medium text-danger hover:bg-danger-bg-hover"
                      >
                        <Trash2 className="size-3" />
                        <span>
                          {lang === "vi" ? `Xóa (${selectedRowIdxs.size})` : `Delete (${selectedRowIdxs.size})`}
                        </span>
                      </button>
                    )}

                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setExportMenuOpen((o) => !o)}
                        className="np-btn inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2.5 text-[11px]"
                      >
                        <Download className="size-3 text-muted" />
                        <span>{lang === "vi" ? "Xuất" : "Export"}</span>
                        <ChevronDown className="size-3" />
                      </button>
                      {exportMenuOpen && browseRes && (
                        <div
                          className="absolute right-0 top-8 z-30 w-44 rounded-xl border border-border bg-surface-overlay p-1 text-xs shadow-popover"
                          onMouseLeave={() => setExportMenuOpen(false)}
                        >
                          <button
                            type="button"
                            onClick={async () => {
                              setExportMenuOpen(false);
                              const saved = await saveTextExport(
                                `${selectedTable}.csv`,
                                "csv",
                                buildCsvContent(browseRes.columns, browseRes.rows)
                              );
                              if (saved) pushToast("success", `CSV: ${saved}`);
                            }}
                            className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-item-hover"
                          >
                            <span>CSV (.csv)</span>
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              setExportMenuOpen(false);
                              const saved = await saveTextExport(
                                `${selectedTable}.json`,
                                "json",
                                buildJsonContent(browseRes.columns, browseRes.rows)
                              );
                              if (saved) pushToast("success", `JSON: ${saved}`);
                            }}
                            className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-item-hover"
                          >
                            <span>JSON (.json)</span>
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              setExportMenuOpen(false);
                              const saved = await saveTextExport(
                                `${selectedTable}_inserts.sql`,
                                "sql",
                                buildSqlInsertsContent(selectedTable, engine, browseRes.columns, browseRes.rows)
                              );
                              if (saved) pushToast("success", `SQL: ${saved}`);
                            }}
                            className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-item-hover"
                          >
                            <span>SQL INSERT (.sql)</span>
                          </button>
                          <div className="my-1 border-t border-border" />
                          <button
                            type="button"
                            onClick={() => {
                              setExportMenuOpen(false);
                              void handleExportSqlDump(selectedTable);
                            }}
                            className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium text-primary hover:bg-item-hover"
                          >
                            <span>Dump toàn bảng (.sql)</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* TAB 1: DATA GRID */}
              {wsTab === "data" && (
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  {selectedTable && browseRes ? (
                    <>
                      {/* Filter Toolbar */}
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void loadBrowse(selectedTable, { page: 1 });
                        }}
                        className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-background/50 px-3.5 py-2"
                      >
                        <select
                          value={filterCol}
                          onChange={(e) => setFilterCol(e.target.value)}
                          className="np-input h-7 w-36 rounded-md px-2 font-mono-code text-[11px]"
                        >
                          {browseRes.columns.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                        <div className="relative min-w-[180px] flex-1">
                          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3 -translate-y-1/2 text-muted" />
                          <input
                            value={filterVal}
                            onChange={(e) => setFilterVal(e.target.value)}
                            placeholder={
                              lang === "vi" ? "Lọc theo giá trị cột (LIKE)..." : "Filter column value..."
                            }
                            className="np-input h-7 w-full rounded-md pl-7 pr-2 font-mono-code text-[11px]"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={loading}
                          className="np-btn h-7 cursor-pointer rounded-md px-2.5 text-[11px] font-medium"
                        >
                          {lang === "vi" ? "Lọc" : "Filter"}
                        </button>
                        {filterVal && (
                          <button
                            type="button"
                            onClick={() => {
                              setFilterVal("");
                              void loadBrowse(selectedTable, { page: 1, filterVal: "" });
                            }}
                            className="cursor-pointer text-[11px] text-muted hover:text-foreground"
                          >
                            {lang === "vi" ? "Xóa lọc" : "Clear"}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void loadBrowse(selectedTable)}
                          className="np-btn inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted hover:text-foreground"
                          title={lang === "vi" ? "Tải lại" : "Refresh"}
                        >
                          <RefreshCw className={`size-3 ${loading ? "animate-spin" : ""}`} />
                        </button>
                      </form>

                      {/* Data Table */}
                      <div className="min-h-0 flex-1 overflow-auto">
                        <table className="w-full border-collapse text-left font-mono-code text-xs">
                          <thead className="sticky top-0 z-10 bg-surface">
                            <tr className="border-b border-border text-[11px] text-muted">
                              {!effectiveReadonly && browseRes.primaryKey && (
                                <th className="w-8 px-2.5 py-2 text-center">
                                  <input
                                    type="checkbox"
                                    checked={
                                      browseRes.rows.length > 0 &&
                                      selectedRowIdxs.size === browseRes.rows.length
                                    }
                                    onChange={(e) => {
                                      if (e.target.checked) {
                                        setSelectedRowIdxs(
                                          new Set(browseRes.rows.map((_, i) => i))
                                        );
                                      } else {
                                        setSelectedRowIdxs(new Set());
                                      }
                                    }}
                                  />
                                </th>
                              )}
                              <th className="w-10 px-2 py-2 text-right text-[10px]">#</th>
                              {browseRes.columns.map((col) => {
                                const isPk = col === browseRes.primaryKey;
                                const sorted = orderBy === col;
                                return (
                                  <th
                                    key={col}
                                    onClick={() => handleSortColumn(col)}
                                    className="cursor-pointer select-none whitespace-nowrap px-3 py-2 font-medium hover:bg-item-hover hover:text-foreground"
                                  >
                                    <span className="inline-flex items-center gap-1">
                                      {isPk && <Key className="size-3 text-warning" />}
                                      <span>{col}</span>
                                      {sorted ? (
                                        orderDir === "ASC" ? (
                                          <ArrowUp className="size-3 text-primary" />
                                        ) : (
                                          <ArrowDown className="size-3 text-primary" />
                                        )
                                      ) : (
                                        <ArrowUpDown className="size-2.5 opacity-30" />
                                      )}
                                    </span>
                                  </th>
                                );
                              })}
                              <th className="w-10 px-2 py-2"></th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border/60">
                            {browseRes.rows.map((row, ri) => {
                              const rowSelected = selectedRowIdxs.has(ri);
                              return (
                                <tr
                                  key={ri}
                                  className={`group transition-colors ${
                                    rowSelected ? "bg-primary-light/40" : "hover:bg-surface-hover"
                                  }`}
                                >
                                  {!effectiveReadonly && browseRes.primaryKey && (
                                    <td className="px-2.5 py-1.5 text-center">
                                      <input
                                        type="checkbox"
                                        checked={rowSelected}
                                        onChange={() =>
                                          setSelectedRowIdxs((prev) => {
                                            const n = new Set(prev);
                                            if (n.has(ri)) n.delete(ri);
                                            else n.add(ri);
                                            return n;
                                          })
                                        }
                                      />
                                    </td>
                                  )}
                                  <td className="px-2 py-1.5 text-right text-[10px] tabular-nums text-muted">
                                    {(browseRes.page - 1) * browseRes.pageSize + ri + 1}
                                  </td>
                                  {browseRes.columns.map((col, ci) => {
                                    const val = row[ci] ?? "";
                                    const isNull = val === "NULL";
                                    const isEditing =
                                      editingCell?.rowIdx === ri && editingCell?.colIdx === ci;
                                    const canInlineEdit =
                                      !effectiveReadonly &&
                                      Boolean(browseRes.primaryKey) &&
                                      col !== browseRes.primaryKey;

                                    return (
                                      <td
                                        key={ci}
                                        onDoubleClick={() => {
                                          if (!canInlineEdit) return;
                                          setEditingCell({
                                            rowIdx: ri,
                                            colIdx: ci,
                                            value: isNull ? "" : val,
                                            isNull,
                                          });
                                        }}
                                        title={isNull ? "NULL" : val}
                                        className="max-w-[260px] truncate px-3 py-1.5 text-foreground"
                                      >
                                        {isEditing ? (
                                          <div className="flex items-center gap-1">
                                            <input
                                              type="text"
                                              autoFocus
                                              disabled={editingCell.isNull}
                                              value={editingCell.isNull ? "NULL" : editingCell.value}
                                              onChange={(e) =>
                                                setEditingCell((p) =>
                                                  p ? { ...p, value: e.target.value } : null
                                                )
                                              }
                                              onKeyDown={(e) => {
                                                if (e.key === "Enter") void handleSaveInlineCell();
                                                if (e.key === "Escape") setEditingCell(null);
                                              }}
                                              className="np-input h-6 w-40 rounded px-1.5 text-xs"
                                            />
                                            <button
                                              type="button"
                                              onClick={() => void handleSaveInlineCell()}
                                              className="np-btn-primary h-6 cursor-pointer rounded px-1.5 text-[10px]"
                                            >
                                              OK
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => setEditingCell(null)}
                                              className="np-btn h-6 cursor-pointer rounded px-1.5 text-[10px]"
                                            >
                                              ✕
                                            </button>
                                          </div>
                                        ) : isNull ? (
                                          <span className="rounded bg-secondary px-1 py-0.5 text-[10px] italic text-muted">
                                            NULL
                                          </span>
                                        ) : (
                                          val
                                        )}
                                      </td>
                                    );
                                  })}
                                  <td className="px-2 py-1.5 text-right">
                                    <button
                                      type="button"
                                      onClick={() => setInspectRowIdx(ri)}
                                      title={lang === "vi" ? "Xem chi tiết dòng" : "Inspect row"}
                                      className="cursor-pointer rounded p-1 text-muted opacity-0 transition-opacity hover:bg-item-hover hover:text-foreground group-hover:opacity-100"
                                    >
                                      <Eye className="size-3.5" />
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                            {browseRes.rows.length === 0 && (
                              <tr>
                                <td
                                  colSpan={browseRes.columns.length + 3}
                                  className="py-12 text-center font-sans text-xs text-muted"
                                >
                                  {lang === "vi" ? "Bảng chưa có dữ liệu khớp bộ lọc." : "No matching rows."}
                                </td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>

                      {/* Pagination Footer */}
                      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border px-3.5 py-2 text-[11px] text-muted">
                        <div className="flex items-center gap-3 tabular-nums">
                          <span>
                            {lang === "vi" ? "Tổng" : "Total"}{" "}
                            <strong className="text-foreground">
                              {browseRes.totalCount.toLocaleString()}
                            </strong>{" "}
                            {lang === "vi" ? "dòng" : "rows"} · {browseRes.durationMs} ms
                          </span>
                          {!effectiveReadonly && browseRes.primaryKey && (
                            <span className="hidden xl:inline">
                              · {lang === "vi" ? "Nháy đúp ô để sửa" : "Double-click cell to edit"}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <select
                            value={pageSize}
                            onChange={(e) => {
                              const sz = Number(e.target.value);
                              setPageSize(sz);
                              void loadBrowse(selectedTable, { page: 1, pageSize: sz });
                            }}
                            className="np-input h-7 rounded-md px-1.5 font-mono-code text-[11px]"
                          >
                            {[25, 50, 100, 200].map((n) => (
                              <option key={n} value={n}>
                                {n} / {lang === "vi" ? "trang" : "page"}
                              </option>
                            ))}
                          </select>
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={page <= 1 || loading}
                              onClick={() => void loadBrowse(selectedTable, { page: page - 1 })}
                              className="np-btn inline-flex size-7 cursor-pointer items-center justify-center rounded-md disabled:opacity-40"
                            >
                              <ChevronLeft className="size-3.5" />
                            </button>
                            <span className="px-1.5 font-mono-code tabular-nums text-foreground">
                              {page} / {totalPages}
                            </span>
                            <button
                              type="button"
                              disabled={page >= totalPages || loading}
                              onClick={() => void loadBrowse(selectedTable, { page: page + 1 })}
                              className="np-btn inline-flex size-7 cursor-pointer items-center justify-center rounded-md disabled:opacity-40"
                            >
                              <ChevronRight className="size-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </>
                  ) : (
                    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-xs text-muted">
                      <Database className="size-7 opacity-40" />
                      <p>
                        {lang === "vi"
                          ? "Chọn một bảng ở danh sách bên trái để duyệt dữ liệu, sắp xếp, lọc và chỉnh sửa trực tiếp."
                          : "Select a table on the left to browse, sort, filter, and edit rows."}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {/* TAB 2: STRUCTURE, INDEXES & DDL */}
              {wsTab === "structure" && (
                <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
                  {!selectedTable ? (
                    <div className="py-16 text-center text-xs text-muted">
                      {lang === "vi" ? "Chọn một bảng bên trái để xem cấu trúc." : "Select a table first."}
                    </div>
                  ) : loadingStruct ? (
                    <div className="flex items-center justify-center gap-2 py-16 text-xs text-muted">
                      <Loader2 className="size-4 animate-spin" />
                      <span>{lang === "vi" ? "Đang đọc cấu trúc bảng..." : "Loading schema..."}</span>
                    </div>
                  ) : structure ? (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono-code text-sm font-semibold text-foreground">
                            {structure.table}
                          </span>
                          <StatusBadge tone="neutral">
                            {structure.columns.length} {lang === "vi" ? "cột" : "columns"}
                          </StatusBadge>
                          <StatusBadge tone="neutral">
                            {structure.indexes.length} index
                          </StatusBadge>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleExportSqlDump(selectedTable)}
                            className="np-btn inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2.5 text-[11px]"
                          >
                            <Download className="size-3" />
                            <span>Dump .sql</span>
                          </button>
                          {!effectiveReadonly && (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleTableMaint("truncate")}
                                className="inline-flex h-7 cursor-pointer items-center rounded-md bg-warning-bg px-2.5 text-[11px] font-medium text-warning"
                              >
                                TRUNCATE
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleTableMaint("drop")}
                                className="inline-flex h-7 cursor-pointer items-center rounded-md bg-danger-bg px-2.5 text-[11px] font-medium text-danger"
                              >
                                DROP TABLE
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {/* Columns Table */}
                      <div className="overflow-hidden rounded-xl border border-border">
                        <div className="border-b border-border bg-background/60 px-3.5 py-2 text-xs font-semibold text-foreground">
                          {lang === "vi" ? "Các cột (Columns)" : "Columns"}
                        </div>
                        <table className="w-full text-left font-mono-code text-xs">
                          <thead className="border-b border-border text-[11px] text-muted">
                            <tr>
                              <th className="px-3.5 py-2 font-medium">{lang === "vi" ? "Tên cột" : "Name"}</th>
                              <th className="px-3 py-2 font-medium">{lang === "vi" ? "Kiểu dữ liệu" : "Type"}</th>
                              <th className="px-3 py-2 font-medium">Nullable</th>
                              <th className="px-3 py-2 font-medium">Key</th>
                              <th className="px-3 py-2 font-medium">Default</th>
                              <th className="px-3 py-2 font-medium">Extra</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border/60">
                            {structure.columns.map((c) => (
                              <tr key={c.name} className="hover:bg-surface-hover">
                                <td className="px-3.5 py-2 font-medium text-foreground">
                                  <span className="inline-flex items-center gap-1.5">
                                    {c.key === "PRI" && <Key className="size-3 text-warning" />}
                                    <span>{c.name}</span>
                                  </span>
                                </td>
                                <td className="px-3 py-2 text-primary">{c.dataType}</td>
                                <td className="px-3 py-2 text-muted">{c.nullable ? "YES" : "NO"}</td>
                                <td className="px-3 py-2">
                                  {c.key ? (
                                    <StatusBadge tone={c.key === "PRI" ? "warning" : "primary"}>
                                      {c.key}
                                    </StatusBadge>
                                  ) : (
                                    <span className="text-muted">—</span>
                                  )}
                                </td>
                                <td className="px-3 py-2 text-muted">{c.defaultVal || "—"}</td>
                                <td className="px-3 py-2 text-muted">{c.extra || "—"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      {/* Indexes Table */}
                      {structure.indexes.length > 0 && (
                        <div className="overflow-hidden rounded-xl border border-border">
                          <div className="border-b border-border bg-background/60 px-3.5 py-2 text-xs font-semibold text-foreground">
                            {lang === "vi" ? "Chỉ mục (Indexes)" : "Indexes"}
                          </div>
                          <table className="w-full text-left font-mono-code text-xs">
                            <thead className="border-b border-border text-[11px] text-muted">
                              <tr>
                                <th className="px-3.5 py-2 font-medium">Index</th>
                                <th className="px-3 py-2 font-medium">{lang === "vi" ? "Cột" : "Columns"}</th>
                                <th className="px-3 py-2 font-medium">Unique</th>
                                <th className="px-3 py-2 font-medium">Type</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-border/60">
                              {structure.indexes.map((ix) => (
                                <tr key={ix.name} className="hover:bg-surface-hover">
                                  <td className="px-3.5 py-2 font-medium text-foreground">{ix.name}</td>
                                  <td className="px-3 py-2 text-muted">{ix.columns}</td>
                                  <td className="px-3 py-2">
                                    {ix.unique ? (
                                      <StatusBadge tone="success">UNIQUE</StatusBadge>
                                    ) : (
                                      <span className="text-muted">No</span>
                                    )}
                                  </td>
                                  <td className="px-3 py-2 text-muted">{ix.indexType}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}

                      {/* CREATE TABLE DDL */}
                      {structure.createSql && (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                              <FileCode2 className="size-3.5 text-primary" />
                              <span>CREATE TABLE DDL</span>
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                void navigator.clipboard.writeText(structure.createSql);
                                pushToast("info", lang === "vi" ? "Đã sao chép DDL." : "DDL copied.");
                              }}
                              className="np-btn inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px]"
                            >
                              <Copy className="size-3" />
                              <span>Copy SQL</span>
                            </button>
                          </div>
                          <pre className="term-panel max-h-64 overflow-auto whitespace-pre-wrap rounded-xl p-3.5 font-mono-code text-xs leading-relaxed text-[#e6edf3]">
                            {structure.createSql}
                          </pre>
                        </div>
                      )}
                    </>
                  ) : null}
                </div>
              )}

              {/* TAB 3: MONACO SQL CONSOLE */}
              {wsTab === "sql" && (
                <div className="flex min-h-0 flex-1 flex-col divide-y divide-border overflow-hidden">
                  {/* Editor Section */}
                  <div className="flex shrink-0 flex-col">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-background/50 px-3 py-1.5">
                      <div className="flex flex-wrap items-center gap-1">
                        {sqlSnippets.map((sn) => (
                          <button
                            key={sn.label}
                            type="button"
                            onClick={() => setQueryText(sn.sql)}
                            className="cursor-pointer rounded-md px-2 py-0.5 text-[11px] text-muted hover:bg-item-hover hover:text-foreground"
                          >
                            {sn.label}
                          </button>
                        ))}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setHistoryOpen((o) => !o)}
                          className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] ${
                            historyOpen ? "bg-secondary text-foreground" : "np-btn"
                          }`}
                        >
                          <Clock className="size-3 text-muted" />
                          <span>
                            {lang === "vi" ? "Lịch sử" : "History"} ({sqlHistory.length})
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={loading}
                          onClick={() => void handleRunSql()}
                          className="np-btn-primary inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-3 text-xs font-medium"
                        >
                          {loading ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <Play className="size-3.5" />
                          )}
                          <span>{lang === "vi" ? "Chạy (Ctrl+Enter)" : "Run (Ctrl+Enter)"}</span>
                        </button>
                      </div>
                    </div>

                    {historyOpen && sqlHistory.length > 0 && (
                      <div className="max-h-28 divide-y divide-border overflow-y-auto border-b border-border bg-background px-3 py-1">
                        {sqlHistory.map((q, i) => (
                          <button
                            key={i}
                            type="button"
                            onClick={() => {
                              setQueryText(q);
                              setHistoryOpen(false);
                            }}
                            className="block w-full cursor-pointer truncate py-1.5 text-left font-mono-code text-[11px] text-muted hover:text-foreground"
                          >
                            {q}
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="h-44 w-full">
                      <Editor
                        value={queryText}
                        onChange={(v) => setQueryText(v ?? "")}
                        language={engine === "postgres" ? "pgsql" : "mysql"}
                        theme={theme === "dark" ? "vs-dark" : "vs"}
                        onMount={(ed, monacoInstance) => {
                          ed.addCommand(
                            monacoInstance.KeyMod.CtrlCmd | monacoInstance.KeyCode.Enter,
                            () => {
                              void handleRunSql(ed.getValue());
                            }
                          );
                        }}
                        options={{
                          minimap: { enabled: false },
                          fontSize: 12,
                          lineNumbersMinChars: 3,
                          scrollBeyondLastLine: false,
                          wordWrap: "on",
                          padding: { top: 8, bottom: 8 },
                        }}
                      />
                    </div>
                  </div>

                  {/* Query Results Section */}
                  <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3.5 py-1.5 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-foreground">
                          {lang === "vi" ? "Kết quả" : "Result"}
                        </span>
                        {sqlResult && (
                          <StatusBadge tone="neutral">
                            {sqlResult.rowCount} {lang === "vi" ? "dòng" : "rows"} · {sqlResult.durationMs} ms
                          </StatusBadge>
                        )}
                      </div>
                      {sqlResult && (
                        <div className="flex items-center gap-1.5">
                          <div className="seg-track inline-flex rounded-md p-0.5 text-[11px]">
                            <button
                              type="button"
                              onClick={() => setSqlViewMode("table")}
                              className={`h-6 cursor-pointer rounded px-2 ${
                                sqlViewMode === "table" ? "seg-active" : "text-muted"
                              }`}
                            >
                              {lang === "vi" ? "Bảng" : "Table"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setSqlViewMode("raw")}
                              className={`h-6 cursor-pointer rounded px-2 ${
                                sqlViewMode === "raw" ? "seg-active" : "text-muted"
                              }`}
                            >
                              Raw
                            </button>
                          </div>
                          {sqlResult.columns.length > 0 && (
                            <>
                              <button
                                type="button"
                                onClick={async () => {
                                  const saved = await saveTextExport(
                                    "query_result.csv",
                                    "csv",
                                    buildCsvContent(sqlResult.columns, sqlResult.rows)
                                  );
                                  if (saved) pushToast("success", `CSV: ${saved}`);
                                }}
                                className="np-btn h-6 cursor-pointer rounded px-2 text-[11px]"
                              >
                                CSV
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  const saved = await saveTextExport(
                                    "query_result.json",
                                    "json",
                                    buildJsonContent(sqlResult.columns, sqlResult.rows)
                                  );
                                  if (saved) pushToast("success", `JSON: ${saved}`);
                                }}
                                className="np-btn h-6 cursor-pointer rounded px-2 text-[11px]"
                              >
                                JSON
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="min-h-0 flex-1 overflow-auto">
                      {!sqlResult ? (
                        <div className="py-12 text-center text-xs text-muted">
                          {lang === "vi"
                            ? "Viết truy vấn SQL phía trên rồi nhấn Ctrl+Enter để chạy."
                            : "Write a SQL query above and press Ctrl+Enter to execute."}
                        </div>
                      ) : sqlViewMode === "raw" || sqlResult.columns.length === 0 ? (
                        <pre className="term-panel m-3 whitespace-pre-wrap rounded-lg p-3 font-mono-code text-xs text-[#e6edf3]">
                          {sqlResult.raw || "(Query executed successfully)"}
                        </pre>
                      ) : (
                        <table className="w-full border-collapse text-left font-mono-code text-xs">
                          <thead className="sticky top-0 z-10 bg-surface">
                            <tr className="border-b border-border text-[11px] text-muted">
                              {sqlResult.columns.map((c, idx) => (
                                <th key={idx} className="whitespace-nowrap px-3 py-2 font-medium">
                                  {c}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border/60">
                            {sqlResult.rows.map((r, ri) => (
                              <tr key={ri} className="hover:bg-surface-hover">
                                {r.map((cell, ci) => (
                                  <td
                                    key={ci}
                                    className="max-w-[280px] truncate px-3 py-1.5 text-foreground"
                                    title={cell}
                                  >
                                    {cell === "NULL" ? (
                                      <span className="rounded bg-secondary px-1 py-0.5 text-[10px] italic text-muted">
                                        NULL
                                      </span>
                                    ) : (
                                      cell
                                    )}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Modals */}
      {insertModalOpen && selectedTable && structure && (
        <InsertRowModal
          table={selectedTable}
          columns={structure.columns}
          lang={lang}
          onClose={() => setInsertModalOpen(false)}
          onSubmit={handleInsertRow}
        />
      )}

      {inspectRowIdx !== null && selectedTable && browseRes && browseRes.rows[inspectRowIdx] && (
        <RowInspectorModal
          table={selectedTable}
          columns={browseRes.columns}
          row={browseRes.rows[inspectRowIdx]}
          primaryKey={browseRes.primaryKey}
          canEdit={!effectiveReadonly && Boolean(browseRes.primaryKey)}
          lang={lang}
          onClose={() => setInspectRowIdx(null)}
          onCopied={() => pushToast("info", lang === "vi" ? "Đã sao chép." : "Copied.")}
          onSaveCell={async (col, val) => {
            if (!server || !browseRes.primaryKey) return;
            const pkIdx = browseRes.columns.indexOf(browseRes.primaryKey);
            const pkVal = browseRes.rows[inspectRowIdx]?.[pkIdx];
            if (pkVal === undefined) return;
            const msg = await api.dbUpdateCell(
              server.id,
              buildSpec(),
              selectedTable,
              browseRes.primaryKey,
              pkVal,
              col,
              val
            );
            pushToast("success", msg);
            await loadBrowse(selectedTable);
          }}
        />
      )}

      {/* Save Connection Profile Modal */}
      {saveProfileOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setSaveProfileOpen(false)}
        >
          <form
            onSubmit={(e) => void handleSaveProfile(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm space-y-4 rounded-2xl border border-border bg-surface p-5 shadow-modal"
          >
            <h3 className="text-sm font-semibold text-foreground">
              {lang === "vi" ? "Lưu cấu hình kết nối DB" : "Save DB Connection Profile"}
            </h3>
            <input
              required
              autoFocus
              value={profileNameDraft}
              onChange={(e) => setProfileNameDraft(e.target.value)}
              placeholder="MySQL Production"
              className="np-input h-9 w-full rounded-lg px-3 text-xs"
            />
            <p className="text-[11px] text-muted">
              {lang === "vi"
                ? "Mật khẩu được mã hóa AES-256-GCM trong két cục bộ."
                : "Password is encrypted with AES-256-GCM inside your local vault."}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSaveProfileOpen(false)}
                className="np-btn h-8 cursor-pointer rounded-lg px-3 text-xs"
              >
                {lang === "vi" ? "Hủy" : "Cancel"}
              </button>
              <button
                type="submit"
                className="np-btn-primary h-8 cursor-pointer rounded-lg px-4 text-xs font-medium"
              >
                {lang === "vi" ? "Lưu" : "Save"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Create New Database Modal */}
      {createDbOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setCreateDbOpen(false)}
        >
          <form
            onSubmit={(e) => void handleCreateDatabase(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm space-y-4 rounded-2xl border border-border bg-surface p-5 shadow-modal"
          >
            <h3 className="text-sm font-semibold text-foreground">
              {lang === "vi" ? "Tạo Database mới" : "Create Database"}
            </h3>
            <input
              required
              autoFocus
              value={newDbName}
              onChange={(e) => setNewDbName(e.target.value)}
              placeholder="app_production"
              className="np-input h-9 w-full rounded-lg px-3 font-mono-code text-xs"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCreateDbOpen(false)}
                className="np-btn h-8 cursor-pointer rounded-lg px-3 text-xs"
              >
                {lang === "vi" ? "Hủy" : "Cancel"}
              </button>
              <button
                type="submit"
                className="np-btn-primary h-8 cursor-pointer rounded-lg px-4 text-xs font-medium"
              >
                {lang === "vi" ? "Tạo" : "Create"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* New Redis Key Modal */}
      {newRedisModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setNewRedisModal(false)}
        >
          <form
            onSubmit={(e) => void handleRedisCreate(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md space-y-3 rounded-2xl border border-border bg-surface p-5 shadow-modal"
          >
            <h3 className="text-sm font-semibold text-foreground">
              {lang === "vi" ? "Thêm Redis Key mới" : "New Redis Key"}
            </h3>
            <input
              required
              autoFocus
              value={newRedisKey}
              onChange={(e) => setNewRedisKey(e.target.value)}
              placeholder="cache:user:1001"
              className="np-input h-9 w-full rounded-lg px-3 font-mono-code text-xs"
            />
            <textarea
              rows={4}
              value={newRedisVal}
              onChange={(e) => setNewRedisVal(e.target.value)}
              placeholder='{"role":"admin"}'
              className="np-input w-full rounded-lg p-2.5 font-mono-code text-xs"
            />
            <input
              value={newRedisTtl}
              onChange={(e) => setNewRedisTtl(e.target.value)}
              placeholder={lang === "vi" ? "TTL (giây, để trống = không hết hạn)" : "TTL seconds (optional)"}
              className="np-input h-9 w-full rounded-lg px-3 font-mono-code text-xs"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setNewRedisModal(false)}
                className="np-btn h-8 cursor-pointer rounded-lg px-3 text-xs"
              >
                {lang === "vi" ? "Hủy" : "Cancel"}
              </button>
              <button
                type="submit"
                className="np-btn-primary h-8 cursor-pointer rounded-lg px-4 text-xs font-medium"
              >
                {lang === "vi" ? "Lưu key" : "Save key"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
