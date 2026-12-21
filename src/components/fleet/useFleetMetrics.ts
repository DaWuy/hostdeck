import { useEffect, useRef } from "react";
import { api } from "../../lib/api";
import { startMetricsPolling } from "../../lib/metricsPolling";
import { useAppStore } from "../../stores/appStore";

/** Collect fleet metrics while the server list is visible, including after host-key approval. */
export function useFleetMetrics() {
  const connectedIds = useAppStore((state) => JSON.stringify(
    state.vault.unlocked ? state.servers.filter((server) => server.connected).map((server) => server.id).sort() : [],
  ));
  const workers = useRef(new Map<string, () => void>());

  useEffect(() => {
    const activeWorkers = workers.current;
    return () => {
      for (const stop of activeWorkers.values()) stop();
      activeWorkers.clear();
    };
  }, []);

  useEffect(() => {
    const ids = new Set<string>(JSON.parse(connectedIds));
    for (const [id, stop] of workers.current) {
      if (!ids.has(id)) {
        stop();
        workers.current.delete(id);
      }
    }
    for (const id of ids) {
      if (workers.current.has(id)) continue;
      const stop = startMetricsPolling(
        () => api.collectServerMetrics(id),
        (metrics) => {
          const state = useAppStore.getState();
          if (state.vault.unlocked && state.servers.some((server) => server.id === id && server.connected)) {
            state.setServerMetrics(id, metrics);
          }
        },
        () => Math.max(2, useAppStore.getState().appSettings.defaultMonitorIntervalSecs || 5) * 1000,
      );
      workers.current.set(id, stop);
    }
  }, [connectedIds]);
}
