import type { FastifyInstance } from "fastify";
import { updateParameter } from "../db.js";

export default async function killswitchRoutes(app: FastifyInstance): Promise<void> {
  app.post("/killswitch", async (req, reply) => {
    const body = req.body as { enabled?: boolean };

    if (typeof body?.enabled !== "boolean") {
      reply.code(400);
      return { error: "body harus { enabled: boolean }" };
    }

    return updateParameter("trading_enabled", body.enabled);
  });
}
