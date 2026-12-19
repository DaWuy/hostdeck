import React, { useState } from "react";
import {
  Gauge,
  Cpu,
  HardDrive,
  Globe,
  ShieldCheck,
  Zap,
  Play,
  Loader2,
  Plug,
  Clock,
} from "lucide-react";
import { useAppStore } from "../../stores/appStore";
import { api } from "../../lib/api";
import { extractErrorMessage, maskHost } from "../../lib/format";
import type { BenchmarkReport, DiagnosticOutput } from "../../lib/types";

export const DiagnosticsView: React.FC = () => {
  const { servers, selectedServerId, lang, hideIps, setHostKeyPrompt, refreshServers, pushToast } =
    useAppStore();
  const server = servers.find((s) => s.id === selectedServerId) ?? null;

  const [bench, setBench] = useState<BenchmarkReport | null>(null);
  const [runningBench, setRunningBench] = useState(false);

  const [tool, setTool] = useState<"ping" | "dns" | "ssl" | "http">("ping");
  const [target, setTarget] = useState("1.1.1.1");
  const [runningDiag, setRunningDiag] = useState(false);
  const [diagResult, setDiagResult] = useState<DiagnosticOutput | null>(null);
  const [connecting, setConnecting] = useState(false);

  const handleBenchmark = async () => {
    if (!server) return;
    setRunningBench(true);
    try {
      const report = await api.diagRunBenchmark(server.id);
      setBench(report);
      pushToast(
        "success",
        lang === "vi" ? `Đã đo hiệu năng ${server.name}.` : `Benchmark done on ${server.name}.`
      );
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setRunningBench(false);
    }
  };

  const handleRunTool = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!server || !target.trim()) return;
    setRunningDiag(true);
    try {
      const res = await api.diagRunNetworkTool(server.id, tool, target.trim());
      setDiagResult(res);
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setRunningDiag(false);
    }
  };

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
        pushToast("success", `${server.name} (${res.latencyMs}ms)`);
      } else {
        pushToast("error", res.message);
      }
    } catch (err) {
      pushToast("error", extractErrorMessage(err));
    } finally {
      setConnecting(false);
    }
  };

  if (!server || !server.connected) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-center">
        <div className="max-w-sm rounded-xl border border-border bg-surface p-7">
          <Gauge className="mx-auto mb-3 size-8 text-muted" />
          <h3 className="text-sm font-semibold text-foreground">
            {lang === "vi" ? "Kiểm tra mạng & Hiệu năng" : "Network & Benchmark"}
          </h3>
          <p className="mt-1 text-xs text-muted">
            {server
              ? lang === "vi"
                ? `${server.name} đang offline.`
                : `${server.name} is offline.`
              : lang === "vi"
                ? "Chọn một VPS bên trái."
                : "Select a server on the left."}
          </p>
          {server && (
            <button
              type="button"
              onClick={() => void handleConnect()}
              disabled={connecting}
              className="np-btn-primary mt-4 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium"
            >
              {connecting ? <Loader2 className="size-3.5 animate-spin" /> : <Plug className="size-3.5" />}
              <span>{lang === "vi" ? "Kết nối" : "Connect"}</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="h-full space-y-4 overflow-y-auto p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Gauge className="size-4 text-primary" />
          <h1 className="text-sm font-semibold text-foreground">
            {lang === "vi" ? "Kiểm tra mạng & Hiệu năng" : "Network & Benchmark"}
          </h1>
          <span className="text-xs text-muted">{server.name}</span>
        </div>

        <button
          type="button"
          onClick={() => void handleBenchmark()}
          disabled={runningBench}
          className="np-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium disabled:opacity-40"
        >
          {runningBench ? <Loader2 className="size-3.5 animate-spin" /> : <Zap className="size-3.5" />}
          <span>
            {runningBench
              ? lang === "vi" ? "Đang đo..." : "Benchmarking..."
              : lang === "vi" ? "Đo hiệu năng VPS" : "Run Benchmark"}
          </span>
        </button>
      </div>

      {/* Benchmark Results */}
      {bench && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          <div className="space-y-1 rounded-xl border border-border bg-surface p-4">
            <div className="flex items-center gap-1.5 text-xs text-muted">
              <Cpu className="size-3.5" /> CPU
            </div>
            <div className="truncate text-sm font-semibold text-foreground" title={bench.cpuModel}>
              {bench.cpuModel || "Linux CPU"}
            </div>
            <div className="font-mono-code text-xs text-muted">
              {bench.cpuCores} core · {bench.virtualization} · AES:{" "}
              <span className={bench.aesNi ? "text-success" : "text-warning"}>
                {bench.aesNi ? "ON" : "OFF"}
              </span>
            </div>
          </div>

          <div className="space-y-1 rounded-xl border border-border bg-surface p-4">
            <div className="flex items-center gap-1.5 text-xs text-muted">
              <HardDrive className="size-3.5 text-warning" /> Disk I/O
            </div>
            <div className="font-mono-code text-lg font-bold text-success">
              W: {bench.diskWriteMbps.toFixed(0)} MB/s
            </div>
            <div className="font-mono-code text-xs text-primary">
              R: {bench.diskReadMbps.toFixed(0)} MB/s
            </div>
          </div>

          <div className="space-y-1 rounded-xl border border-border bg-surface p-4">
            <div className="flex items-center gap-1.5 text-xs text-muted">
              <Zap className="size-3.5 text-primary" /> SHA-256 (128 MB)
            </div>
            <div className="font-mono-code text-lg font-bold text-foreground">
              {bench.cpuHashMs} ms
            </div>
          </div>

          <div className="space-y-1 rounded-xl border border-border bg-surface p-4">
            <div className="flex items-center gap-1.5 text-xs text-muted">
              <Globe className="size-3.5 text-primary" /> {lang === "vi" ? "Mạng & IP" : "Network"}
            </div>
            <div className="font-mono-code text-sm font-semibold text-foreground">
              {bench.publicIp ? maskHost(bench.publicIp, hideIps) : "N/A"}
            </div>
            <div className="font-mono-code text-xs text-muted">
              1.1.1.1: <span className="text-success">{bench.pingCloudflareMs ?? "—"}ms</span>{" "}
              · 8.8.8.8: <span className="text-primary">{bench.pingGoogleMs ?? "—"}ms</span>
            </div>
          </div>
        </div>
      )}

      {/* Interactive Network Diagnostics */}
      <div className="space-y-4 rounded-xl border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-xs font-semibold text-foreground">
            <ShieldCheck className="size-4 text-success" />
            <span>{lang === "vi" ? "Kiểm tra từ VPS" : "Remote Probe"}</span>
          </h3>
          <div className="seg-track inline-flex rounded-lg p-0.5 text-xs">
            {(
              [
                ["ping", "Ping", "1.1.1.1"],
                ["dns", "DNS", "github.com"],
                ["ssl", "SSL", "github.com"],
                ["http", "HTTP", "https://cloudflare.com"],
              ] as const
            ).map(([id, label, defTarget]) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setTool(id);
                  setTarget(defTarget);
                }}
                className={`h-7 cursor-pointer rounded-md px-3 font-medium transition ${
                  tool === id ? "seg-active" : "text-muted hover:text-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <form onSubmit={handleRunTool} className="flex gap-2">
          <input
            required
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            placeholder={lang === "vi" ? "Tên miền, IP hoặc URL..." : "Domain, IP, or URL..."}
            className="np-input h-9 flex-1 rounded-lg px-3 font-mono-code text-xs"
          />
          <button
            type="submit"
            disabled={runningDiag}
            className="np-btn-primary inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-4 text-xs font-medium"
          >
            {runningDiag ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
            <span>{lang === "vi" ? "Chạy" : "Run"}</span>
          </button>
        </form>

        {diagResult && (
          <div className="overflow-hidden rounded-xl border border-border">
            <div className="flex items-center justify-between border-b border-border bg-background px-4 py-2 text-xs">
              <span className="font-mono-code text-primary">
                {diagResult.tool.toUpperCase()} → {diagResult.target}
              </span>
              <span className="flex items-center gap-1 font-mono-code text-muted">
                <Clock className="size-3" /> {diagResult.durationMs}ms
              </span>
            </div>
            <pre className="term-panel overflow-x-auto p-4 font-mono-code text-xs whitespace-pre-wrap text-[#e6edf3]">
              {diagResult.output || "(trống)"}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
};
