import type { FastifyInstance } from "fastify";
import { getA1Opportunities, getA1Overview, getA1Positions, getA1Sessions } from "../db.js";

function limitOf(raw: unknown, fallback: number): number {
  const value = Number(raw ?? fallback);
  return Math.min(250, Math.max(1, Number.isFinite(value) ? value : fallback));
}

export default async function a1Routes(app: FastifyInstance): Promise<void> {
  app.get("/a1/overview", async () => getA1Overview());
  app.get("/a1/opportunities", async (request) => getA1Opportunities(limitOf((request.query as { limit?: string }).limit, 100)));
  app.get("/a1/positions", async (request) => getA1Positions(limitOf((request.query as { limit?: string }).limit, 100)));
  app.get("/a1/sessions", async (request) => getA1Sessions(limitOf((request.query as { limit?: string }).limit, 25)));
}
