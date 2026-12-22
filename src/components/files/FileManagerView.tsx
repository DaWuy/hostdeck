import React, { useCallback, useEffect, useRef, useState } from "react";
import Editor, { DiffEditor, loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import editorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import jsonWorker from "monaco-editor/esm/vs/language/json/json.worker?worker";
import { open as openFileDialog, save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Folder,
  FileText,
  Image as ImageIcon,
  Upload,
  FolderUp,
  Download,
  FolderPlus,
  FilePlus,
  RefreshCw,
  ChevronDown,
  Save,
  History,
  GitCompare,
  RotateCcw,
  Trash2,
  Pencil,
  Eye,
  ExternalLink,
  X,
  Plug,
  Loader2,
  CheckCircle2,
  ArrowUp,
  Search,
  Archive,
  FolderArchive,
  ArrowLeftRight,
  Table2,
  Code2,
  CornerDownLeft,
} from "lucide-react";
import { EnvTableEditor, FolderSyncModal, RemoteGrepModal } from "./FilePowerModals";
import { useAppStore } from "../../stores/appStore";
import { useT } from "../../lib/i18n";
import { api } from "../../lib/api";
import { toLocalFileName } from "../../lib/localFileName";
import {
  extractErrorMessage,
  formatBytes,
  formatDateTime,
  guessMonacoLanguage,
} from "../../lib/format";
import type {
  ConfigBackupRecord,
  LocalDirListing,
  LocalFileEntry,
  SftpEntry,
} from "../../lib/types";

(self as unknown as { MonacoEnvironment?: unknown }).MonacoEnvironment = {
  getWorker(_: string, label: string) {
    if (label === "json") return new jsonWorker();
    return new editorWorker();
  },
};
loader.config({ monaco });

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico"]);
const BINARY_EXTS = new Set([
  "zip", "gz", "tgz", "tar", "bz2", "xz", "7z", "rar",
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
  "mp4", "mkv", "avi", "mov", "webm", "mp3", "wav", "flac",
  "exe", "dll", "so", "bin", "deb", "rpm", "dmg", "iso", "wasm", "sqlite", "db",
]);

function isEnvFileName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === ".env" || lower.startsWith(".env.") || lower.endsWith(".env");
}

function isArchiveFileName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower.endsWith(".zip") ||
    lower.endsWith(".tar.gz") ||
    lower.endsWith(".tgz") ||
    lower.endsWith(".tar.xz") ||
    lower.endsWith(".tar")
  );
}

function getFileExt(name: string): string {
  const idx = name.lastIndexOf(".");
  if (idx <= 0 || idx === name.length - 1) return "";
  return name.slice(idx + 1).toLowerCase();
}

function getImageMime(name: string): string {
  const ext = getFileExt(name);
  if (ext === "svg") return "image/svg+xml";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "ico") return "image/x-icon";
  return `image/${ext || "png"}`;
}

interface TransferItem {
  id: string;
  label: string;
  direction: "upload" | "download";
  status: "active" | "completed" | "error";
  sizeBytes: number;
  error?: string;
}

interface EditorState {
  scope: "remote" | "local";
  path: string;
  name: string;
  original: string;
  content: string;
}

interface ImagePreviewState {
  scope: "remote" | "local";
  path: string;
  name: string;
  size: number;
  dataUrl: string;
}

interface InputDialogState {
  mode: "mkdir" | "mkfile" | "rename";
  title: string;
  placeholder: string;
  value: string;
  targetEntry?: SftpEntry;
}

interface InternalDragState {
  kind: "local" | "remote";
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  active: boolean;
}

export const FileManagerView: React.FC = () => {
  const {
    servers,
    selectedServerId,
    setHostKeyPrompt,
    refreshServers,
    askConfirm,
    pushToast,
  } = useAppStore();
  const { t, lang } = useT();
  const server = servers.find((s) => s.id === selectedServerId) ?? null;

  // Local pane state
  const [localListing, setLocalListing] = useState<LocalDirListing | null>(null);
  const [localPathInput, setLocalPathInput] = useState("");
  const [selectedLocal, setSelectedLocal] = useState<LocalFileEntry | null>(null);
  const [loadingLocal, setLoadingLocal] = useState(false);

  // Remote pane state — universal root "/"
  const [remotePath, setRemotePath] = useState("/");
  const [remotePathInput, setRemotePathInput] = useState("/");
  const [remoteEntries, setRemoteEntries] = useState<SftpEntry[]>([]);
  const [selectedRemote, setSelectedRemote] = useState<SftpEntry | null>(null);
  const [loadingRemote, setLoadingRemote] = useState(false);
  const [openingPath, setOpeningPath] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(true);
  const [connecting, setConnecting] = useState(false);

  // Drag & Drop state (OS external + internal pane-to-pane)
  const [osDragOver, setOsDragOver] = useState(false);
  const [internalDrag, setInternalDrag] = useState<InternalDragState | null>(null);
  const [dropHoverPane, setDropHoverPane] = useState<"local" | "remote" | null>(null);
  const localPaneRef = useRef<HTMLDivElement>(null);
  const remotePaneRef = useRef<HTMLDivElement>(null);

  // Transfer Queue state
  const [transfers, setTransfers] = useState<TransferItem[]>([]);
  const [queueOpen, setQueueOpen] = useState(false);

  // Viewer / Editor / Dialogs
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [savingFile, setSavingFile] = useState(false);
  const [diffMode, setDiffMode] = useState(false);
  const [diffSnapshot, setDiffSnapshot] = useState<ConfigBackupRecord | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [backups, setBackups] = useState<ConfigBackupRecord[]>([]);
  const [imagePreview, setImagePreview] = useState<ImagePreviewState | null>(null);
  const [binaryPrompt, setBinaryPrompt] = useState<SftpEntry | null>(null);
  const [inputDialog, setInputDialog] = useState<InputDialogState | null>(null);
  const [inputBusy, setInputBusy] = useState(false);

  // v1.2 SFTP Power Features (.env table, remote grep, folder sync, cross-VPS diff, archive)
  const [envTableMode, setEnvTableMode] = useState(false);
  const [grepModalOpen, setGrepModalOpen] = useState(false);
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [crossDiffServerId, setCrossDiffServerId] = useState("");
  const [crossDiffContent, setCrossDiffContent] = useState<string | null>(null);
  const [loadingCrossDiff, setLoadingCrossDiff] = useState(false);
  const [archivingPath, setArchivingPath] = useState<string | null>(null);

  // Refs for stable access inside Tauri drag-drop listener
  const remotePathRef = useRef(remotePath);
  remotePathRef.current = remotePath;
  const serverRef = useRef(server);
  serverRef.current = server;

  const loadLocal = useCallback(
    async (path?: string | null) => {
      setLoadingLocal(true);
      try {
        const res = await api.localListDir(path);
        setLocalListing(res);
        setLocalPathInput(res.path);
        setSelectedLocal(null);
      } catch (err) {
        pushToast("error", extractErrorMessage(err));
      } finally {
        setLoadingLocal(false);
      }
    },
    [pushToast]
  );

  const loadRemote = useCallback(
    async (path: string) => {
      const srv = serverRef.current;
      if (!srv?.connected) return;
      setLoadingRemote(true);
      try {
        const items = await api.sftpListDir(srv.id, path);
        setRemotePath(path);
        setRemotePathInput(path);
        setRemoteEntries(items);
        setSelectedRemote(null);
      } catch (err) {
        pushToast("error", extractErrorMessage(err));
      } finally {
        setLoadingRemote(false);
      }
    },
    [pushToast]
  );

  useEffect(() => {
    void loadLocal(null);
  }, [loadLocal]);

  useEffect(() => {
    if (server?.connected) {
      void loadRemote("/");
    }
  }, [server?.id, server?.connected, loadRemote]);

  // Upload one or more local file/folder paths into current remote VPS folder
  const uploadLocalPaths = useCallback(
    async (paths: string[]) => {
      const srv = serverRef.current;
      if (!srv?.connected || paths.length === 0) return;
      const destDir = remotePathRef.current;
      setQueueOpen(true);

      let uploadedAny = false;
      for (const localPath of paths) {
        const fileName = localPath.split(/[\\/]/).pop() || "upload";
        const tid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        setTransfers((prev) => [
          {
            id: tid,
            label: `${fileName} → ${destDir}`,
            direction: "upload",
            status: "active",
            sizeBytes: 0,
          },
          ...prev.slice(0, 12),
        ]);

        try {
          const res = await api.sftpUploadPath(srv.id, localPath, destDir);
          uploadedAny = true;
          setTransfers((prev) =>
            prev.map((item) =>
              item.id === tid
                ? {
                    ...item,
                    label: res.isDir
                      ? `${fileName}/ (${res.filesCount} tệp) → ${destDir}`
                      : item.label,
                    status: "completed",
                    sizeBytes: res.totalBytes,
                  }
                : item
            )
          );
        } catch (err) {
          const msg = extractErrorMessage(err);
          setTransfers((prev) =>
            prev.map((item) =>
              item.id === tid ? { ...item, status: "error", error: msg } : item
            )
          );
          pushToast("error", `${fileName}: ${msg}`);
        }
      }

      if (uploadedAny) {
        await loadRemote(destDir);
        pushToast(
          "success",
          lang === "vi"
            ? `Đã tải lên ${paths.length} mục vào ${destDir}.`
            : `Uploaded ${paths.length} item(s) to ${destDir}.`
        );
      }
    },
    [loadRemote, pushToast, lang]
  );

  // Download a remote file either via Windows Save dialog or directly into a local dir
  const downloadRemoteEntry = useCallback(
    async (entry: SftpEntry, directLocalDir?: string | null) => {
      const srv = serverRef.current;
      if (!srv?.connected || entry.isDir) return;

      let destLocal: string | null = null;
      if (directLocalDir) {
        const sep = directLocalDir.includes("\\") ? "\\" : "/";
        destLocal = `${directLocalDir.replace(/[\\/]$/, "")}${sep}${toLocalFileName(entry.name)}`;
      } else {
        destLocal = await saveFileDialog({
          defaultPath: toLocalFileName(entry.name),
          title: lang === "vi" ? "Lưu tệp về máy" : "Save file",
        });
      }
      if (!destLocal) return;

      setQueueOpen(true);
      const tid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setTransfers((prev) => [
        {
          id: tid,
          label: `${entry.name} → ${destLocal}`,
          direction: "download",
          status: "active",
          sizeBytes: entry.size,
        },
        ...prev.slice(0, 12),
      ]);
      try {
        const bytes = await api.sftpDownloadFile(srv.id, entry.path, destLocal);
        setTransfers((prev) =>
          prev.map((item) =>
            item.id === tid ? { ...item, status: "completed", sizeBytes: bytes } : item
          )
        );
        if (localListing?.path) await loadLocal(localListing.path);
        pushToast("success", lang === "vi" ? `Đã tải xuống ${entry.name}.` : `Downloaded ${entry.name}.`);
      } catch (err) {
        const msg = extractErrorMessage(err);
        setTransfers((prev) =>
          prev.map((item) =>
            item.id === tid ? { ...item, status: "error", error: msg } : item
          )
        );
        pushToast("error", msg);
      }
    },
    [localListing?.path, loadLocal, pushToast, lang]
  );

  // Native Tauri v2 OS Drag-and-Drop (drag files/folders directly from Windows Explorer!)
  useEffect(() => {
    if (!isTauriRuntime() || !server?.connected) return;
    let active = true;
    let unlisten: (() => void) | undefined;

    try {
      getCurrentWindow()
        .onDragDropEvent((event) => {
          if (!active) return;
          if (event.payload.type === "enter" || event.payload.type === "over") {
            setOsDragOver(true);
          } else if (event.payload.type === "leave") {
            setOsDragOver(false);
          } else if (event.payload.type === "drop") {
            setOsDragOver(false);
            const droppedPaths = event.payload.paths ?? [];
            if (droppedPaths.length > 0) {
              void uploadLocalPaths(droppedPaths);
            }
          }
        })
        .then((fn) => {
          if (active) unlisten = fn;
          else fn();
        })
        .catch(() => {});
    } catch {
      // Ignore outside Tauri
    }

    return () => {
      active = false;
      setOsDragOver(false);
      if (unlisten) unlisten();
    };
  }, [server?.id, server?.connected, uploadLocalPaths]);

  // Internal pointer drag-and-drop between Local pane <-> Remote pane
  useEffect(() => {
    if (!internalDrag) return;

    const onMove = (e: MouseEvent) => {
      const dist = Math.hypot(e.clientX - internalDrag.startX, e.clientY - internalDrag.startY);
      const isActive = internalDrag.active || dist > 6;
      setInternalDrag((prev) =>
        prev ? { ...prev, x: e.clientX, y: e.clientY, active: isActive } : null
      );
      if (!isActive) return;

      const inRect = (el: HTMLDivElement | null) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      };

      if (internalDrag.kind === "local" && inRect(remotePaneRef.current)) {
        setDropHoverPane("remote");
      } else if (internalDrag.kind === "remote" && !internalDrag.isDir && inRect(localPaneRef.current)) {
        setDropHoverPane("local");
      } else {
        setDropHoverPane(null);
      }
    };

    const onUp = () => {
      const current = internalDrag;
      const target = dropHoverPane;
      setInternalDrag(null);
      setDropHoverPane(null);
      if (!current.active || !target) return;

      if (current.kind === "local" && target === "remote") {
        void uploadLocalPaths([current.path]);
      } else if (current.kind === "remote" && target === "local" && !current.isDir) {
        const entry = remoteEntries.find((r) => r.path === current.path);
        if (entry) {
          void downloadRemoteEntry(entry, localListing?.path ?? null);
        }
      }
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [internalDrag, dropHoverPane, uploadLocalPaths, downloadRemoteEntry, remoteEntries, localListing?.path]);

  // Ctrl+S save & Esc close for Editor / Preview modals
  useEffect(() => {
    if (!editor && !imagePreview && !binaryPrompt && !inputDialog) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (inputDialog) setInputDialog(null);
        else if (binaryPrompt) setBinaryPrompt(null);
        else if (imagePreview) setImagePreview(null);
        else if (editor) setEditor(null);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && editor) {
        e.preventDefault();
        void handleSaveEditor();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const handleConnect = async () => {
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

  // Open Remote Entry (Folder, Image, Text/Code, or Binary Prompt)
  const openRemoteEntry = async (entry: SftpEntry, forceText = false) => {
    if (!server) return;
    if (entry.isDir) {
      await loadRemote(entry.path);
      return;
    }

    const ext = getFileExt(entry.name);
    if (!forceText && IMAGE_EXTS.has(ext)) {
      setOpeningPath(entry.path);
      try {
        const b64 = await api.sftpReadFileBase64(server.id, entry.path);
        setImagePreview({
          scope: "remote",
          path: entry.path,
          name: entry.name,
          size: entry.size,
          dataUrl: `data:${getImageMime(entry.name)};base64,${b64}`,
        });
      } catch (err) {
        pushToast("error", extractErrorMessage(err));
      } finally {
        setOpeningPath(null);
      }
      return;
    }

    if (!forceText && BINARY_EXTS.has(ext)) {
      setBinaryPrompt(entry);
      return;
    }

    setOpeningPath(entry.path);
    try {
      const content = await api.sftpReadFile(server.id, entry.path);
      setEditor({
        scope: "remote",
        path: entry.path,
        name: entry.name,
        original: content,
        content,
      });
      setEnvTableMode(isEnvFileName(entry.name));
      setCrossDiffServerId("");
      setCrossDiffContent(null);
      setDiffMode(false);
      setHistoryOpen(false);
      void api
        .listConfigBackups(server.id, entry.path)
        .then(setBackups)
        .catch(() => setBackups([]));
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setOpeningPath(null);
    }
  };

  const openRemotePathDirectly = async (filePath: string) => {
    if (!server) return;
    const name = filePath.split("/").filter(Boolean).pop() ?? filePath;
    setOpeningPath(filePath);
    try {
      const content = await api.sftpReadFile(server.id, filePath);
      setEditor({
        scope: "remote",
        path: filePath,
        name,
        original: content,
        content,
      });
      setEnvTableMode(isEnvFileName(name));
      setCrossDiffServerId("");
      setCrossDiffContent(null);
      setDiffMode(false);
      setHistoryOpen(false);
      void api
        .listConfigBackups(server.id, filePath)
        .then(setBackups)
        .catch(() => setBackups([]));
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setOpeningPath(null);
    }
  };

  const handleExtractArchive = async (entry: SftpEntry) => {
    if (!server) return;
    setArchivingPath(entry.path);
    try {
      const msg = await api.sftpExtractArchive(server.id, entry.path);
      pushToast("success", msg);
      await loadRemote(remotePath);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setArchivingPath(null);
    }
  };

  const handleCompressEntry = async (entry: SftpEntry) => {
    if (!server) return;
    setArchivingPath(entry.path);
    try {
      const msg = await api.sftpCompressPath(server.id, entry.path);
      pushToast("success", msg);
      await loadRemote(remotePath);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setArchivingPath(null);
    }
  };

  const handleLoadCrossVpsDiff = async (otherId: string) => {
    setCrossDiffServerId(otherId);
    if (!otherId || !editor) {
      setCrossDiffContent(null);
      return;
    }
    setLoadingCrossDiff(true);
    try {
      const text = await api.sftpReadFile(otherId, editor.path);
      setCrossDiffContent(text);
      setDiffSnapshot(null);
      setEnvTableMode(false);
      setDiffMode(true);
    } catch (err) {
      pushToast(
        "error",
        lang === "vi"
          ? `Không đọc được ${editor.path} trên VPS đích: ${extractErrorMessage(err)}`
          : `Could not read ${editor.path} on target VPS: ${extractErrorMessage(err)}`
      );
      setCrossDiffServerId("");
      setCrossDiffContent(null);
    } finally {
      setLoadingCrossDiff(false);
    }
  };

  // Open Local Entry (Folder, Image, Text/Code, or OS Default App)
  const openLocalEntry = async (entry: LocalFileEntry) => {
    if (entry.isDir) {
      await loadLocal(entry.path);
      return;
    }
    const ext = getFileExt(entry.name);
    if (IMAGE_EXTS.has(ext)) {
      setOpeningPath(entry.path);
      try {
        const b64 = await api.localReadFileBase64(entry.path);
        setImagePreview({
          scope: "local",
          path: entry.path,
          name: entry.name,
          size: entry.size,
          dataUrl: `data:${getImageMime(entry.name)};base64,${b64}`,
        });
      } catch (err) {
        pushToast("error", extractErrorMessage(err));
      } finally {
        setOpeningPath(null);
      }
      return;
    }

    if (BINARY_EXTS.has(ext)) {
      try {
        await api.localOpenPath(entry.path);
      } catch (err) {
        pushToast("error", extractErrorMessage(err));
      }
      return;
    }

    setOpeningPath(entry.path);
    try {
      const content = await api.localReadFile(entry.path);
      setEditor({
        scope: "local",
        path: entry.path,
        name: entry.name,
        original: content,
        content,
      });
      setEnvTableMode(isEnvFileName(entry.name));
      setCrossDiffServerId("");
      setCrossDiffContent(null);
      setDiffMode(false);
      setHistoryOpen(false);
      setBackups([]);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setOpeningPath(null);
    }
  };

  const handleSaveEditor = async () => {
    if (!editor) return;
    setSavingFile(true);
    try {
      if (editor.scope === "remote") {
        if (!server) return;
        await api.sftpWriteFile(server.id, editor.path, editor.content, "Edited in Hostdeck");
        setEditor((prev) => (prev ? { ...prev, original: prev.content } : null));
        const bks = await api.listConfigBackups(server.id, editor.path);
        setBackups(bks);
        await loadRemote(remotePath);
      } else {
        await api.localWriteFile(editor.path, editor.content);
        setEditor((prev) => (prev ? { ...prev, original: prev.content } : null));
        if (localListing?.path) await loadLocal(localListing.path);
      }
      pushToast("success", lang === "vi" ? `Đã lưu ${editor.name}.` : `Saved ${editor.name}.`);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setSavingFile(false);
    }
  };

  // Native Windows File Picker -> Upload 1 or many files!
  const handlePickFilesUpload = async () => {
    if (!server) return;
    const picked = await openFileDialog({
      multiple: true,
      directory: false,
      title: lang === "vi" ? "Chọn tệp tải lên VPS" : "Select files to upload",
    });
    if (!picked) return;
    const list = Array.isArray(picked) ? picked : [picked];
    if (list.length > 0) {
      await uploadLocalPaths(list);
    }
  };

  // Native Windows Folder Picker -> Upload folder(s) recursively!
  const handlePickFolderUpload = async () => {
    if (!server) return;
    const picked = await openFileDialog({
      multiple: true,
      directory: true,
      title: lang === "vi" ? "Chọn thư mục tải lên VPS" : "Select folders to upload",
    });
    if (!picked) return;
    const list = Array.isArray(picked) ? picked : [picked];
    if (list.length > 0) {
      await uploadLocalPaths(list);
    }
  };

  // Safe Delete using blocking React ConfirmModal (NEVER window.confirm!)
  const handleDeleteEntry = async (entry: SftpEntry) => {
    if (!server) return;
    const ok = await askConfirm({
      title:
        lang === "vi"
          ? `Xóa ${entry.isDir ? "thư mục" : "tệp"} "${entry.name}"?`
          : `Delete "${entry.name}"?`,
      message: entry.isDir && !entry.isSymlink
        ? lang === "vi"
          ? `Toàn bộ nội dung bên trong ${entry.path} sẽ bị xóa vĩnh viễn.`
          : `All contents inside ${entry.path} will be permanently deleted.`
        : entry.path,
      confirmLabel: lang === "vi" ? "Xóa" : "Delete",
      danger: true,
    });
    if (!ok) return;

    try {
      await api.sftpDelete(server.id, entry.path);
      await loadRemote(remotePath);
      pushToast("success", lang === "vi" ? `Đã xóa ${entry.name}.` : `Deleted ${entry.name}.`);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    }
  };

  // Safe Input Modal submit (mkdir / mkfile / rename — NEVER window.prompt!)
  const handleInputDialogSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!server || !inputDialog || !inputDialog.value.trim()) return;
    const val = inputDialog.value.trim();
    const baseRemote = remotePath === "/" ? "" : remotePath.replace(/\/$/, "");

    setInputBusy(true);
    try {
      if (inputDialog.mode === "mkdir") {
        await api.sftpMkdir(server.id, `${baseRemote}/${val}`);
        await loadRemote(remotePath);
      } else if (inputDialog.mode === "mkfile") {
        const full = `${baseRemote}/${val}`;
        await api.sftpWriteFile(server.id, full, "", "Created file");
        await loadRemote(remotePath);
        setEditor({ scope: "remote", path: full, name: val, original: "", content: "" });
        setBackups([]);
      } else if (inputDialog.mode === "rename" && inputDialog.targetEntry) {
        const oldPath = inputDialog.targetEntry.path;
        const parent = oldPath.slice(0, oldPath.lastIndexOf("/")) || "";
        const nextPath = `${parent}/${val}`;
        await api.sftpRename(server.id, oldPath, nextPath);
        await loadRemote(remotePath);
      }
      setInputDialog(null);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setInputBusy(false);
    }
  };

  if (!server) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-muted">
        {t("common.selectServer")}
      </div>
    );
  }

  if (!server.connected) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-3 rounded-2xl border border-border bg-surface p-6 text-center">
          <div className="text-sm font-semibold text-foreground">{server.name} · Offline</div>
          <button
            onClick={() => void handleConnect()}
            disabled={connecting}
            className="np-btn-primary inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-4 text-xs font-medium"
          >
            {connecting ? <Loader2 className="size-3.5 animate-spin" /> : <Plug className="size-3.5" />}
            {t("common.connect")}
          </button>
        </div>
      </div>
    );
  }

  const visibleLocal = (localListing?.entries ?? []).filter(
    (e) => showHidden || !e.name.startsWith(".")
  );
  const visibleRemote = remoteEntries.filter(
    (e) => showHidden || !e.name.startsWith(".")
  );
  const remoteSegments = remotePath.split("/").filter(Boolean);
  const activeCount = transfers.filter((tr) => tr.status === "active").length;

  const handleLocalPathSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = localPathInput.trim();
    if (!trimmed) {
      setLocalPathInput(localListing?.path ?? "");
      return;
    }
    void loadLocal(trimmed);
  };

  const handleRemotePathSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    let p = remotePathInput.trim().replace(/\\/g, "/");
    if (!p) {
      p = "/";
    } else if (p === "~" || p.startsWith("~/")) {
      const homeBase = server.username === "root" ? "/root" : `/home/${server.username || "root"}`;
      p = p === "~" ? homeBase : `${homeBase}${p.slice(1)}`;
    }
    if (!p.startsWith("/")) p = `/${p}`;
    p = p.replace(/\/{2,}/g, "/");
    if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
    setRemotePathInput(p);
    void loadRemote(p);
  };

  return (
    <div className="relative flex h-full flex-col gap-3 overflow-hidden p-4 select-none">
      {/* Top Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handlePickFilesUpload()}
            className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
          >
            <Upload className="size-3.5" />
            <span>{t("sftp.upload")}</span>
          </button>

          <button
            type="button"
            onClick={() => void handlePickFolderUpload()}
            className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
          >
            <FolderUp className="size-3.5 text-muted" />
            <span>{lang === "vi" ? "Tải thư mục" : "Upload folder"}</span>
          </button>

          <button
            type="button"
            onClick={() => selectedRemote && void downloadRemoteEntry(selectedRemote, null)}
            disabled={!selectedRemote || selectedRemote.isDir}
            className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium disabled:opacity-40"
          >
            <Download className="size-3.5 text-muted" />
            <span>{t("sftp.download")}</span>
          </button>

          <button
            type="button"
            onClick={() =>
              setInputDialog({
                mode: "mkdir",
                title: t("sftp.newFolder"),
                placeholder: lang === "vi" ? "Tên thư mục..." : "Folder name...",
                value: "",
              })
            }
            className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
          >
            <FolderPlus className="size-3.5 text-muted" />
            <span>{t("sftp.newFolder")}</span>
          </button>

          <button
            type="button"
            onClick={() =>
              setInputDialog({
                mode: "mkfile",
                title: t("sftp.newFile"),
                placeholder: lang === "vi" ? "Tên tệp..." : "File name...",
                value: "",
              })
            }
            className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
          >
            <FilePlus className="size-3.5 text-muted" />
            <span>{t("sftp.newFile")}</span>
          </button>

          <button
            type="button"
            onClick={() => setGrepModalOpen(true)}
            className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
            title={lang === "vi" ? "Tìm chữ trong tệp trên VPS (grep)" : "Search text in remote files (grep)"}
          >
            <Search className="size-3.5 text-muted" />
            <span>{lang === "vi" ? "Tìm chữ" : "Grep"}</span>
          </button>

          <button
            type="button"
            onClick={() => setSyncModalOpen(true)}
            disabled={!localListing}
            className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium disabled:opacity-40"
            title={lang === "vi" ? "So sánh & đồng bộ tệp từ máy lên thư mục VPS hiện tại" : "Sync changed files from local to remote folder"}
          >
            <ArrowLeftRight className="size-3.5 text-muted" />
            <span>{lang === "vi" ? "Đồng bộ" : "Sync"}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              void loadLocal(localListing?.path);
              void loadRemote(remotePath);
            }}
            title={t("common.refresh")}
            className="np-btn inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted hover:text-foreground"
          >
            <RefreshCw className={`size-3.5 ${loadingRemote || loadingLocal ? "animate-spin" : ""}`} />
          </button>

          <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-xs text-muted hover:text-foreground">
            <input
              type="checkbox"
              checked={showHidden}
              onChange={(e) => setShowHidden(e.target.checked)}
              className="rounded"
            />
            <span>{t("sftp.showHidden")}</span>
          </label>
        </div>

        {selectedRemote && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void openRemoteEntry(selectedRemote)}
              className="np-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
            >
              <Eye className="size-3.5 text-muted" />
              <span>{lang === "vi" ? "Mở" : "Open"}</span>
            </button>
            <button
              type="button"
              onClick={() =>
                setInputDialog({
                  mode: "rename",
                  title: lang === "vi" ? "Đổi tên" : "Rename",
                  placeholder: selectedRemote.name,
                  value: selectedRemote.name,
                  targetEntry: selectedRemote,
                })
              }
              className="np-btn inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted hover:text-foreground"
              title={lang === "vi" ? "Đổi tên" : "Rename"}
            >
              <Pencil className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void handleDeleteEntry(selectedRemote)}
              className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg bg-danger-bg px-2.5 text-xs font-medium text-danger hover:bg-danger-bg-hover"
            >
              <Trash2 className="size-3.5" />
              <span>{t("common.delete")}</span>
            </button>
          </div>
        )}
      </div>

      {/* Dual-Pane Explorer: Local (left) + Remote VPS (right) */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-hidden lg:grid-cols-2">
        {/* LEFT PANE: LOCAL WINDOWS */}
        <div
          ref={localPaneRef}
          className={`relative flex min-h-0 flex-col overflow-hidden rounded-xl border bg-surface transition-colors ${
            dropHoverPane === "local" ? "border-primary ring-2 ring-primary/20" : "border-border"
          }`}
        >
          <div className="flex items-center justify-between gap-2 border-b border-border px-3.5 py-2">
            <span className="truncate text-xs font-semibold text-foreground">
              {t("sftp.local")}
            </span>
            {localListing?.parent && (
              <button
                type="button"
                onClick={() => void loadLocal(localListing.parent)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted hover:bg-item-hover hover:text-foreground"
                title={lang === "vi" ? "Lên 1 cấp" : "Parent folder"}
              >
                <ArrowUp className="size-3" />
                <span>..</span>
              </button>
            )}
          </div>

          {/* Local Editable Path Bar */}
          <form
            onSubmit={handleLocalPathSubmit}
            className="flex items-center gap-1.5 border-b border-border px-2.5 py-1.5"
          >
            <input
              type="text"
              value={localPathInput}
              onChange={(e) => setLocalPathInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setLocalPathInput(localListing?.path ?? "");
                  (e.currentTarget as HTMLInputElement).blur();
                }
              }}
              placeholder="C:\Users\..."
              aria-label={lang === "vi" ? "Đường dẫn trên máy" : "Local path"}
              className="np-input h-7 min-w-0 flex-1 select-text rounded-md px-2.5 font-mono-code text-[11px]"
            />
            <button
              type="submit"
              disabled={loadingLocal}
              title={lang === "vi" ? "Đi tới đường dẫn (Enter)" : "Go to path (Enter)"}
              className="np-btn inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted hover:text-foreground disabled:opacity-40"
            >
              <CornerDownLeft className="size-3.5" />
            </button>
          </form>

          <div className="min-h-0 flex-1 overflow-y-auto">
            <table className="w-full border-collapse text-left">
              <thead className="sticky top-0 z-10 bg-surface">
                <tr className="border-b border-border text-[11px] text-muted">
                  <th className="py-2 pl-3.5 pr-2 font-medium">{t("sftp.name")}</th>
                  <th className="py-2 pr-2 text-right font-medium">{t("sftp.size")}</th>
                  <th className="py-2 pr-3 text-right font-medium"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border text-xs">
                {visibleLocal.map((entry) => {
                  const sel = selectedLocal?.path === entry.path;
                  const isImg = !entry.isDir && IMAGE_EXTS.has(getFileExt(entry.name));
                  const isOpening = openingPath === entry.path;
                  return (
                    <tr
                      key={entry.path}
                      onClick={() => setSelectedLocal(entry)}
                      onDoubleClick={() => void openLocalEntry(entry)}
                      onMouseDown={(e) => {
                        if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
                        setInternalDrag({
                          kind: "local",
                          name: entry.name,
                          path: entry.path,
                          isDir: entry.isDir,
                          size: entry.size,
                          startX: e.clientX,
                          startY: e.clientY,
                          x: e.clientX,
                          y: e.clientY,
                          active: false,
                        });
                      }}
                      className={`group cursor-pointer transition ${
                        sel ? "bg-secondary text-foreground" : "text-foreground hover:bg-surface-hover"
                      }`}
                    >
                      <td className="max-w-[240px] truncate py-1.5 pl-3.5 pr-2">
                        <span className="inline-flex items-center gap-2">
                          {isOpening ? (
                            <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />
                          ) : entry.isDir ? (
                            <Folder className="size-3.5 shrink-0 text-primary/80" />
                          ) : isImg ? (
                            <ImageIcon className="size-3.5 shrink-0 text-muted" />
                          ) : (
                            <FileText className="size-3.5 shrink-0 text-muted" />
                          )}
                          <span className="truncate">{entry.name}</span>
                        </span>
                      </td>
                      <td className="whitespace-nowrap py-1.5 pr-2 text-right font-mono-code text-[11px] text-muted">
                        {entry.isDir ? "—" : formatBytes(entry.size)}
                      </td>
                      <td
                        className="whitespace-nowrap py-1.5 pr-3 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                          {!entry.isDir && (
                            <button
                              type="button"
                              onClick={() => void openLocalEntry(entry)}
                              title={lang === "vi" ? "Mở tệp" : "Open"}
                              className="cursor-pointer rounded p-1 text-muted hover:bg-item-hover hover:text-foreground"
                            >
                              <Eye className="size-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void uploadLocalPaths([entry.path])}
                            title={lang === "vi" ? `Tải lên ${remotePath}` : `Upload to ${remotePath}`}
                            className="cursor-pointer rounded p-1 text-muted hover:bg-primary-light hover:text-primary"
                          >
                            <Upload className="size-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {dropHoverPane === "local" && (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-primary/10 backdrop-blur-[1px]">
              <div className="rounded-xl bg-surface px-4 py-2.5 text-xs font-medium text-primary shadow-popover">
                {lang === "vi" ? "Thả để tải về thư mục này" : "Drop to download here"}
              </div>
            </div>
          )}
        </div>

        {/* RIGHT PANE: REMOTE VPS SFTP */}
        <div
          ref={remotePaneRef}
          className={`relative flex min-h-0 flex-col overflow-hidden rounded-xl border bg-surface transition-colors ${
            osDragOver || dropHoverPane === "remote"
              ? "border-primary ring-2 ring-primary/25"
              : "border-border"
          }`}
        >
          <div className="flex items-center justify-between gap-2 border-b border-border px-3.5 py-2">
            <span className="truncate text-xs font-semibold text-foreground">
              {server.name}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              {["/", "/root", "/home", "/var/www", "/etc", "/var/log"].map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => void loadRemote(p)}
                  className={`cursor-pointer rounded-md px-1.5 py-0.5 font-mono-code text-[11px] transition-colors ${
                    remotePath === p
                      ? "bg-secondary font-medium text-foreground"
                      : "text-muted hover:bg-item-hover hover:text-foreground"
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>

          {/* Remote Editable Path Bar + Parent Up */}
          <form
            onSubmit={handleRemotePathSubmit}
            className="flex items-center gap-1.5 border-b border-border px-2.5 py-1.5"
          >
            {remotePath !== "/" && (
              <button
                type="button"
                onClick={() => {
                  const parent =
                    "/" + remoteSegments.slice(0, Math.max(0, remoteSegments.length - 1)).join("/");
                  void loadRemote(parent || "/");
                }}
                title={lang === "vi" ? "Lên 1 cấp" : "Parent folder"}
                className="np-btn inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted hover:text-foreground"
              >
                <ArrowUp className="size-3.5" />
              </button>
            )}
            <input
              type="text"
              value={remotePathInput}
              onChange={(e) => setRemotePathInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setRemotePathInput(remotePath);
                  (e.currentTarget as HTMLInputElement).blur();
                }
              }}
              placeholder="/var/www/..."
              aria-label={lang === "vi" ? "Đường dẫn trên VPS" : "Remote VPS path"}
              className="np-input h-7 min-w-0 flex-1 select-text rounded-md px-2.5 font-mono-code text-[11px]"
            />
            <button
              type="submit"
              disabled={loadingRemote}
              title={lang === "vi" ? "Đi tới đường dẫn (Enter)" : "Go to path (Enter)"}
              className="np-btn inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted hover:text-foreground disabled:opacity-40"
            >
              <CornerDownLeft className="size-3.5" />
            </button>
          </form>

          <div className="min-h-0 flex-1 overflow-y-auto">
            <table className="w-full border-collapse text-left">
              <thead className="sticky top-0 z-10 bg-surface">
                <tr className="border-b border-border text-[11px] text-muted">
                  <th className="py-2 pl-3.5 pr-2 font-medium">{t("sftp.name")}</th>
                  <th className="py-2 pr-2 text-right font-medium">{t("sftp.size")}</th>
                  <th className="hidden py-2 pr-2 font-medium xl:table-cell">{t("sftp.permissions")}</th>
                  <th className="py-2 pr-3 text-right font-medium"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border text-xs">
                {remotePath !== "/" && (
                  <tr
                    onDoubleClick={() => {
                      const parent =
                        "/" + remoteSegments.slice(0, Math.max(0, remoteSegments.length - 1)).join("/");
                      void loadRemote(parent || "/");
                    }}
                    className="cursor-pointer text-muted hover:bg-surface-hover"
                  >
                    <td className="py-1.5 pl-3.5 pr-2 font-mono-code" colSpan={4}>
                      ..
                    </td>
                  </tr>
                )}
                {visibleRemote.map((entry) => {
                  const sel = selectedRemote?.path === entry.path;
                  const isImg = !entry.isDir && IMAGE_EXTS.has(getFileExt(entry.name));
                  const isOpening = openingPath === entry.path;
                  return (
                    <tr
                      key={entry.path}
                      onClick={() => setSelectedRemote(entry)}
                      onDoubleClick={() => void openRemoteEntry(entry)}
                      onMouseDown={(e) => {
                        if (e.button !== 0 || entry.isDir || (e.target as HTMLElement).closest("button")) return;
                        setInternalDrag({
                          kind: "remote",
                          name: entry.name,
                          path: entry.path,
                          isDir: false,
                          size: entry.size,
                          startX: e.clientX,
                          startY: e.clientY,
                          x: e.clientX,
                          y: e.clientY,
                          active: false,
                        });
                      }}
                      className={`group cursor-pointer transition ${
                        sel ? "bg-secondary text-foreground" : "text-foreground hover:bg-surface-hover"
                      }`}
                    >
                      <td className="max-w-[220px] truncate py-1.5 pl-3.5 pr-2">
                        <span className="inline-flex items-center gap-2">
                          {isOpening ? (
                            <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />
                          ) : entry.isDir ? (
                            <Folder className="size-3.5 shrink-0 text-primary/80" />
                          ) : isImg ? (
                            <ImageIcon className="size-3.5 shrink-0 text-muted" />
                          ) : (
                            <FileText className="size-3.5 shrink-0 text-muted" />
                          )}
                          <span className="truncate">{entry.name}</span>
                          {entry.isSymlink && (
                            <span className="text-[10px] text-muted">→</span>
                          )}
                        </span>
                      </td>
                      <td className="whitespace-nowrap py-1.5 pr-2 text-right font-mono-code text-[11px] text-muted">
                        {entry.isDir ? "—" : formatBytes(entry.size)}
                      </td>
                      <td className="hidden whitespace-nowrap py-1.5 pr-2 font-mono-code text-[11px] text-muted xl:table-cell">
                        {entry.permissions || "—"}
                      </td>
                      <td
                        className="whitespace-nowrap py-1.5 pr-3 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                          <button
                            type="button"
                            onClick={() => void openRemoteEntry(entry)}
                            title={lang === "vi" ? "Mở" : "Open"}
                            className="cursor-pointer rounded p-1 text-muted hover:bg-item-hover hover:text-foreground"
                          >
                            <Eye className="size-3.5" />
                          </button>
                          {!entry.isDir && isArchiveFileName(entry.name) && (
                            <button
                              type="button"
                              disabled={archivingPath === entry.path}
                              onClick={() => void handleExtractArchive(entry)}
                              title={lang === "vi" ? "Giải nén tại đây" : "Extract here"}
                              className="cursor-pointer rounded p-1 text-muted hover:bg-primary-light hover:text-primary disabled:opacity-40"
                            >
                              {archivingPath === entry.path ? (
                                <Loader2 className="size-3.5 animate-spin" />
                              ) : (
                                <FolderArchive className="size-3.5" />
                              )}
                            </button>
                          )}
                          {entry.isDir && (
                            <button
                              type="button"
                              disabled={archivingPath === entry.path}
                              onClick={() => void handleCompressEntry(entry)}
                              title={lang === "vi" ? "Nén thành .tar.gz" : "Compress to .tar.gz"}
                              className="cursor-pointer rounded p-1 text-muted hover:bg-primary-light hover:text-primary disabled:opacity-40"
                            >
                              {archivingPath === entry.path ? (
                                <Loader2 className="size-3.5 animate-spin" />
                              ) : (
                                <Archive className="size-3.5" />
                              )}
                            </button>
                          )}
                          {!entry.isDir && (
                            <button
                              type="button"
                              onClick={() => void downloadRemoteEntry(entry, null)}
                              title={t("sftp.download")}
                              className="cursor-pointer rounded p-1 text-muted hover:bg-item-hover hover:text-foreground"
                            >
                              <Download className="size-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setInputDialog({
                                mode: "rename",
                                title: lang === "vi" ? "Đổi tên" : "Rename",
                                placeholder: entry.name,
                                value: entry.name,
                                targetEntry: entry,
                              })
                            }
                            title={lang === "vi" ? "Đổi tên" : "Rename"}
                            className="cursor-pointer rounded p-1 text-muted hover:bg-item-hover hover:text-foreground"
                          >
                            <Pencil className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteEntry(entry)}
                            title={t("common.delete")}
                            className="cursor-pointer rounded p-1 text-muted hover:bg-danger-bg hover:text-danger"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {visibleRemote.length === 0 && !loadingRemote && (
                  <tr>
                    <td colSpan={4} className="py-10 text-center text-xs text-muted">
                      {lang === "vi"
                        ? "Thư mục trống · Kéo tệp từ Windows thả vào đây để tải lên."
                        : "Empty folder · Drop files from Windows here to upload."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Drop Overlay (OS Explorer OR Local Pane drag) */}
          {(osDragOver || dropHoverPane === "remote") && (
            <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-primary/10 backdrop-blur-[1px]">
              <div className="flex items-center gap-2 rounded-xl border border-primary/30 bg-surface px-4 py-2.5 text-xs font-medium text-primary shadow-popover">
                <Upload className="size-4" />
                <span>
                  {lang === "vi"
                    ? `Thả để tải lên ${remotePath}`
                    : `Drop to upload to ${remotePath}`}
                </span>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Compact Transfer Queue Bar */}
      <div className="shrink-0 rounded-xl border border-border bg-surface">
        <button
          type="button"
          onClick={() => setQueueOpen((o) => !o)}
          className="flex w-full cursor-pointer items-center justify-between px-3.5 py-2 text-xs text-muted hover:text-foreground"
        >
          <span>
            {t("sftp.transferQueue")}
            {activeCount > 0
              ? ` · ${activeCount} ${lang === "vi" ? "đang truyền" : "active"}`
              : transfers.length > 0
              ? ` · ${transfers.length}`
              : lang === "vi"
              ? " · Kéo thả tệp/thư mục từ Windows vào khung VPS để tải lên"
              : " · Drag files or folders from Windows onto the VPS pane"}
          </span>
          <ChevronDown className={`size-3.5 transition ${queueOpen ? "" : "-rotate-90"}`} />
        </button>

        {queueOpen && (
          <div className="max-h-28 space-y-1.5 overflow-y-auto border-t border-border px-3.5 py-2">
            {transfers.length === 0 ? (
              <div className="py-1 text-[11px] text-muted">{t("sftp.noTransfers")}</div>
            ) : (
              transfers.map((tr) => (
                <div
                  key={tr.id}
                  className="flex items-center justify-between gap-3 font-mono-code text-xs"
                >
                  <span className="truncate text-foreground">{tr.label}</span>
                  <div className="flex shrink-0 items-center gap-2.5">
                    {tr.status === "active" && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-primary">
                        <Loader2 className="size-3 animate-spin" />
                        {tr.direction === "upload" ? "↑" : "↓"}
                      </span>
                    )}
                    {tr.status === "completed" && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-success">
                        <CheckCircle2 className="size-3" />
                        OK
                      </span>
                    )}
                    {tr.status === "error" && (
                      <span className="max-w-[200px] truncate text-[11px] text-danger">
                        {tr.error || "Error"}
                      </span>
                    )}
                    <span className="w-16 text-right text-[11px] text-muted">
                      {formatBytes(tr.sizeBytes)}
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Floating Ghost Pill for Internal Pane-to-Pane Drag */}
      {internalDrag?.active && (
        <div
          style={{ left: internalDrag.x + 12, top: internalDrag.y + 12 }}
          className="pointer-events-none fixed z-[80] flex items-center gap-1.5 rounded-lg border border-primary/40 bg-surface-overlay px-2.5 py-1 text-xs font-medium text-foreground shadow-popover"
        >
          {internalDrag.kind === "local" ? (
            <Upload className="size-3.5 text-primary" />
          ) : (
            <Download className="size-3.5 text-primary" />
          )}
          <span className="max-w-[200px] truncate">{internalDrag.name}</span>
        </div>
      )}

      {/* Create Folder / Create File / Rename Modal (replaces window.prompt) */}
      {inputDialog && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => !inputBusy && setInputDialog(null)}
        >
          <form
            onSubmit={(e) => void handleInputDialogSubmit(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm space-y-4 rounded-2xl border border-border bg-surface p-5 shadow-modal"
          >
            <h3 className="text-sm font-semibold text-foreground">{inputDialog.title}</h3>
            <input
              type="text"
              autoFocus
              required
              value={inputDialog.value}
              onChange={(e) => setInputDialog({ ...inputDialog, value: e.target.value })}
              placeholder={inputDialog.placeholder}
              className="np-input h-9 w-full rounded-lg px-3 font-mono-code text-xs"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={inputBusy}
                onClick={() => setInputDialog(null)}
                className="np-btn h-8 cursor-pointer rounded-lg px-3 text-xs font-medium"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={inputBusy}
                className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium"
              >
                {inputBusy && <Loader2 className="size-3.5 animate-spin" />}
                <span>{t("common.save")}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Binary File Action Prompt */}
      {binaryPrompt && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => setBinaryPrompt(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm space-y-4 rounded-2xl border border-border bg-surface p-5 shadow-modal"
          >
            <div>
              <h3 className="truncate text-sm font-semibold text-foreground">{binaryPrompt.name}</h3>
              <p className="mt-1 text-xs text-muted">
                {formatBytes(binaryPrompt.size)} ·{" "}
                {lang === "vi" ? "Tệp nhị phân" : "Binary file"}
              </p>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  const target = binaryPrompt;
                  setBinaryPrompt(null);
                  void openRemoteEntry(target, true);
                }}
                className="np-btn h-8 cursor-pointer rounded-lg px-3 text-xs font-medium"
              >
                {lang === "vi" ? "Mở dạng chữ" : "Open as text"}
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = binaryPrompt;
                  setBinaryPrompt(null);
                  void downloadRemoteEntry(target, null);
                }}
                className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium"
              >
                <Download className="size-3.5" />
                <span>{t("sftp.download")}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Image Preview Modal */}
      {imagePreview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6"
          onClick={() => setImagePreview(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[86vh] max-w-4xl flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-modal"
          >
            <div className="flex items-center justify-between gap-4 border-b border-border px-4 py-2.5">
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-foreground">
                  {imagePreview.name}
                </div>
                <div className="font-mono-code text-[11px] text-muted">
                  {formatBytes(imagePreview.size)}
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                {imagePreview.scope === "remote" ? (
                  <button
                    type="button"
                    onClick={() => {
                      const entry = remoteEntries.find((r) => r.path === imagePreview.path);
                      if (entry) void downloadRemoteEntry(entry, null);
                    }}
                    className="np-btn inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs"
                  >
                    <Download className="size-3.5" />
                    <span>{t("sftp.download")}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void api.localOpenPath(imagePreview.path)}
                    className="np-btn inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs"
                  >
                    <ExternalLink className="size-3.5" />
                    <span>Windows</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setImagePreview(null)}
                  className="cursor-pointer rounded-lg p-1 text-muted hover:bg-item-hover hover:text-foreground"
                >
                  <X className="size-4" />
                </button>
              </div>
            </div>
            <div className="flex min-h-[260px] flex-1 items-center justify-center overflow-auto bg-[#0d1117] p-6">
              <img
                src={imagePreview.dataUrl}
                alt={imagePreview.name}
                className="max-h-[70vh] max-w-full rounded object-contain"
              />
            </div>
          </div>
        </div>
      )}

      {/* Inline Monaco File Editor Modal (Remote & Local) */}
      {editor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-5">
          <div className="flex h-[82vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-modal">
            <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <FileText className="size-4 shrink-0 text-muted" />
                <span className="truncate font-mono-code text-xs text-foreground">
                  {editor.path}
                </span>
                {editor.content !== editor.original && (
                  <span className="rounded bg-warning-bg px-1.5 py-0.5 text-[10px] font-medium text-warning">
                    {lang === "vi" ? "Chưa lưu" : "Modified"}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {isEnvFileName(editor.name) && (
                  <button
                    type="button"
                    onClick={() => {
                      setDiffMode(false);
                      setEnvTableMode((m) => !m);
                    }}
                    className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-xs ${
                      envTableMode && !diffMode ? "bg-primary-light text-primary" : "np-btn"
                    }`}
                  >
                    {envTableMode ? <Code2 className="size-3.5" /> : <Table2 className="size-3.5" />}
                    <span>{envTableMode ? "Code" : (lang === "vi" ? "Bảng .env" : ".env Table")}</span>
                  </button>
                )}
                {editor.scope === "remote" &&
                  servers.filter((s) => s.connected && s.id !== server.id).length > 0 && (
                    <select
                      value={crossDiffServerId}
                      disabled={loadingCrossDiff}
                      onChange={(e) => void handleLoadCrossVpsDiff(e.target.value)}
                      className="np-input h-7 max-w-[160px] rounded-lg px-2 text-xs"
                      title={lang === "vi" ? "So sánh cùng đường dẫn này với VPS khác" : "Compare same path with another VPS"}
                    >
                      <option value="">
                        {loadingCrossDiff
                          ? lang === "vi"
                            ? "Đang tải..."
                            : "Loading..."
                          : lang === "vi"
                          ? "So sánh VPS..."
                          : "Diff VPS..."}
                      </option>
                      {servers
                        .filter((s) => s.connected && s.id !== server.id)
                        .map((other) => (
                          <option key={other.id} value={other.id}>
                            vs {other.name}
                          </option>
                        ))}
                    </select>
                  )}
                <button
                  type="button"
                  onClick={() => {
                    setDiffSnapshot(null);
                    setCrossDiffServerId("");
                    setCrossDiffContent(null);
                    setDiffMode((d) => !d);
                  }}
                  className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-xs ${
                    diffMode ? "bg-primary-light text-primary" : "np-btn"
                  }`}
                >
                  <GitCompare className="size-3.5" />
                  <span>
                    {crossDiffServerId
                      ? `Diff (${servers.find((s) => s.id === crossDiffServerId)?.name ?? "VPS"})`
                      : diffSnapshot
                      ? `Diff (${formatDateTime(diffSnapshot.createdAt)})`
                      : "Diff"}
                  </span>
                </button>
                {editor.scope === "remote" && (
                  <button
                    type="button"
                    onClick={() => setHistoryOpen((h) => !h)}
                    className="np-btn inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-xs"
                  >
                    <History className="size-3.5" />
                    <span>{backups.length}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleSaveEditor()}
                  disabled={savingFile}
                  className="np-btn-primary inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
                >
                  {savingFile ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
                  <span>{t("common.save")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDiffSnapshot(null);
                    setCrossDiffServerId("");
                    setCrossDiffContent(null);
                    setEnvTableMode(false);
                    setEditor(null);
                  }}
                  className="cursor-pointer rounded-lg p-1 text-muted hover:bg-item-hover hover:text-foreground"
                >
                  <X className="size-4" />
                </button>
              </div>
            </div>

            <div className="flex min-h-0 flex-1 overflow-hidden">
              <div className="min-w-0 flex-1">
                {diffMode ? (
                  <DiffEditor
                    original={
                      crossDiffContent !== null
                        ? crossDiffContent
                        : diffSnapshot
                        ? diffSnapshot.content
                        : editor.original
                    }
                    modified={editor.content}
                    language={guessMonacoLanguage(editor.path)}
                    theme="vs-dark"
                    options={{ readOnly: false, minimap: { enabled: false }, fontSize: 12 }}
                  />
                ) : envTableMode ? (
                  <EnvTableEditor
                    content={editor.content}
                    onChange={(next) =>
                      setEditor((prev) => (prev ? { ...prev, content: next } : null))
                    }
                    lang={lang}
                    onCopied={() =>
                      pushToast("success", lang === "vi" ? "Đã sao chép giá trị." : "Value copied.")
                    }
                  />
                ) : (
                  <Editor
                    value={editor.content}
                    onChange={(v) =>
                      setEditor((prev) => (prev ? { ...prev, content: v ?? "" } : null))
                    }
                    language={guessMonacoLanguage(editor.path)}
                    theme="vs-dark"
                    options={{ minimap: { enabled: false }, fontSize: 12, wordWrap: "on" }}
                  />
                )}
              </div>

              {historyOpen && editor.scope === "remote" && (
                <div className="w-60 space-y-2 overflow-y-auto border-l border-border bg-surface p-3">
                  <div className="text-[11px] font-medium text-muted">{t("sftp.history")}</div>
                  {backups.length === 0 ? (
                    <div className="text-xs text-muted">
                      {lang === "vi" ? "Chưa có bản sao lưu." : "No snapshots yet."}
                    </div>
                  ) : (
                    backups.map((bk) => (
                      <div key={bk.id} className="space-y-1.5 rounded-lg bg-background p-2.5">
                        <div className="font-mono-code text-[11px] text-foreground">
                          {formatDateTime(bk.createdAt)}
                        </div>
                        {bk.note && (
                          <div className="truncate text-[10px] text-muted">{bk.note}</div>
                        )}
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setDiffSnapshot(bk);
                              setDiffMode(true);
                            }}
                            className={`flex h-7 flex-1 cursor-pointer items-center justify-center gap-1 rounded-md text-[11px] ${
                              diffSnapshot?.id === bk.id
                                ? "bg-primary-light text-primary"
                                : "np-btn"
                            }`}
                          >
                            <GitCompare className="size-3" />
                            <span>Diff</span>
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await api.restoreConfigBackup(bk.id);
                              setDiffSnapshot(null);
                              setEditor((prev) =>
                                prev ? { ...prev, content: bk.content, original: bk.content } : null
                              );
                              pushToast("success", lang === "vi" ? "Đã khôi phục." : "Restored.");
                            }}
                            className="np-btn flex h-7 flex-1 cursor-pointer items-center justify-center gap-1 rounded-md text-[11px]"
                          >
                            <RotateCcw className="size-3" />
                            <span>{lang === "vi" ? "Khôi phục" : "Restore"}</span>
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Remote Grep Modal */}
      {grepModalOpen && (
        <RemoteGrepModal
          serverId={server.id}
          dir={remotePath}
          lang={lang}
          onClose={() => setGrepModalOpen(false)}
          onOpenFile={(path) => void openRemotePathDirectly(path)}
          onError={(msg) => pushToast("error", msg)}
        />
      )}

      {/* Local -> Remote Folder Sync Modal */}
      {syncModalOpen && localListing && (
        <FolderSyncModal
          localDir={localListing.path}
          localEntries={localListing.entries}
          remoteDir={remotePath}
          remoteEntries={remoteEntries}
          lang={lang}
          onClose={() => setSyncModalOpen(false)}
          onUploadPaths={uploadLocalPaths}
        />
      )}
    </div>
  );
};
