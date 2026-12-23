const eventTimestamps: number[] = [];
let lastEventAt: number | null = null;
let wsConnected = false;

const WINDOW_MS = 60_000;

export function recordEvent(): void {
  const now = Date.now();
  lastEventAt = now;
  eventTimestamps.push(now);
  const cutoff = now - WINDOW_MS;
  while (eventTimestamps.length > 0 && eventTimestamps[0] < cutoff) {
    eventTimestamps.shift();
  }
}

export function setWsConnected(connected: boolean): void {
  wsConnected = connected;
}

export function getMetrics() {
  const now = Date.now();
  const cutoff = now - WINDOW_MS;
  const recentCount = eventTimestamps.filter((t) => t >= cutoff).length;
  return {
    ws_connected: wsConnected,
    events_per_minute: recentCount,
    lag_ms: lastEventAt ? now - lastEventAt : null,
  };
}
