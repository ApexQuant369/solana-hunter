// Entry point /api. REST + WebSocket, read-heavy: /stats/*, /positions, /journal/:id,
// /candidates/live, /parameters (+ PATCH), /killswitch. Auth: token statis API_AUTH_TOKEN.

import cors from "@fastify/cors";
import websocketPlugin from "@fastify/websocket";
import Fastify from "fastify";
import { checkAuth } from "./auth.js";
import { config } from "./config.js";
import balanceRoutes from "./routes/balance.js";
import a1Routes from "./routes/a1.js";
import candidatesRoutes from "./routes/candidates.js";
import journalRoutes from "./routes/journal.js";
import intelligenceRoutes from "./routes/intelligence.js";
import killswitchRoutes from "./routes/killswitch.js";
import parametersRoutes from "./routes/parameters.js";
import positionsRoutes from "./routes/positions.js";
import statsRoutes from "./routes/stats.js";
import { registerWebSocket } from "./ws.js";

const app = Fastify({ logger: true });

await app.register(cors, { origin: true });
await app.register(websocketPlugin);

app.addHook("onRequest", checkAuth);

await app.register(balanceRoutes);
await app.register(a1Routes);
await app.register(statsRoutes);
await app.register(positionsRoutes);
await app.register(journalRoutes);
await app.register(intelligenceRoutes);
await app.register(candidatesRoutes);
await app.register(parametersRoutes);
await app.register(killswitchRoutes);

registerWebSocket(app);

await app.listen({ port: config.port, host: "0.0.0.0" });
console.log(`[api] listening on :${config.port}`);
