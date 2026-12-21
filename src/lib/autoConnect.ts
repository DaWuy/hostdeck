import type { ConnectionTestResult } from "./types";

interface Candidate { id: string; connected: boolean }

/** Connect in a bounded batch; abort prevents queued work and late UI updates. */
export async function connectServerBatch<T extends Candidate>(
  servers: T[],
  options: {
    signal: AbortSignal;
    shouldConnect: (server: T) => boolean;
    connect: (id: string) => Promise<ConnectionTestResult>;
    onResult: (server: T, result: ConnectionTestResult) => void;
    onError: (server: T, error: unknown) => void;
    onFinish: (server: T) => void;
  },
): Promise<void> {
  const queue = [...new Map(servers.filter((server) => !server.connected).map((server) => [server.id, server])).values()];
  let next = 0;
  const worker = async () => {
    while (!options.signal.aborted) {
      const server = queue[next++];
      if (!server) return;
      if (!options.shouldConnect(server)) {
        options.onFinish(server);
        continue;
      }
      try {
        const result = await options.connect(server.id);
        if (!options.signal.aborted) options.onResult(server, result);
      } catch (error) {
        if (!options.signal.aborted) options.onError(server, error);
      } finally {
        if (!options.signal.aborted) options.onFinish(server);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker));
}
