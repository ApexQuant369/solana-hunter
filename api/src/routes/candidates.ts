import type { FastifyInstance } from "fastify";
import { CANDIDATES_LIVE_WINDOW_MS, LIVE_FEED_LIMIT } from "../config.js";
import { getLiveCandidates, getParametersMap } from "../db.js";

export default async function candidatesRoutes(app: FastifyInstance): Promise<void> {
  app.get("/candidates/live", async () => {
    const since = new Date(Date.now() - CANDIDATES_LIVE_WINDOW_MS).toISOString();
    const params = await getParametersMap();
    return getLiveCandidates(since, params.smart_wallet_window_minutes, LIVE_FEED_LIMIT);
  });
}
