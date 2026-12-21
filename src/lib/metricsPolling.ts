/** Fetch immediately, then poll after each request completes (never overlap requests). */
export function startMetricsPolling<T>(
  fetchMetrics: () => Promise<T>,
  onMetrics: (metrics: T) => void,
  intervalMs: () => number,
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let firstSample = true;

  const poll = async () => {
    let delay = intervalMs();
    try {
      const metrics = await fetchMetrics();
      if (stopped) return;
      onMetrics(metrics);
      // CPU usage needs two samples. Take the second shortly after connecting.
      if (firstSample) {
        firstSample = false;
        delay = 1000;
      }
    } catch {
      // A transient SSH failure should not stop polling or flood the UI with toasts.
    } finally {
      if (!stopped) timer = setTimeout(() => void poll(), delay);
    }
  };

  void poll();
  return () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
  };
}
