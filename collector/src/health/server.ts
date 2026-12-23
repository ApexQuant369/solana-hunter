import { createServer } from "node:http";
import { config } from "../config.js";
import { getMetrics } from "../metrics.js";

export function startHealthServer(): void {
  const server = createServer((req, res) => {
    if (req.url === "/health" && req.method === "GET") {
      const metrics = getMetrics();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", ...metrics }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.listen(config.healthPort, () => {
    console.log(`[health] listening on :${config.healthPort}/health`);
  });
}
