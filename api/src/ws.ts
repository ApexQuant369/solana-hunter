import type { FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import { WS_POLL_INTERVAL_MS } from "./config.js";
import { getNewCandidatesSince, getParametersMap, getPositionsClosedSince, getPositionsOpenedSince } from "./db.js";

// Push event lewat polling DB (bukan Postgres LISTEN/NOTIFY) -- collector/engine/
// simulator (fase 2-4, sudah commit & terverifikasi) tidak perlu diubah buat
// nambah pg_notify. Trade-off: event nyampe dengan lag hingga WS_POLL_INTERVAL_MS,
// bukan push instan -- cukup buat dashboard private single-user, didokumentasikan
// di README.
export function registerWebSocket(app: FastifyInstance): void {
  const clients = new Set<WebSocket>();

  app.get("/ws", { websocket: true }, (socket) => {
    clients.add(socket);
    socket.on("close", () => clients.delete(socket));
  });

  function broadcast(event: Record<string, unknown>): void {
    const payload = JSON.stringify(event);
    for (const client of clients) {
      if (client.readyState === 1) client.send(payload);
    }
  }

  let lastPoll = new Date().toISOString();

  async function poll(): Promise<void> {
    const now = new Date().toISOString();
    try {
      const params = await getParametersMap();
      const [candidates, opened, closed] = await Promise.all([
        getNewCandidatesSince(lastPoll, params.smart_wallet_window_minutes),
        getPositionsOpenedSince(lastPoll),
        getPositionsClosedSince(lastPoll),
      ]);

      for (const candidate of candidates) broadcast({ type: "candidate", data: candidate });
      for (const position of opened) broadcast({ type: "position_open", data: position });
      for (const position of closed) broadcast({ type: "position_close", data: position });
    } catch (err) {
      app.log.error({ err }, "[ws] poll gagal");
    } finally {
      lastPoll = now;
    }
  }

  setInterval(() => void poll(), WS_POLL_INTERVAL_MS);
}
