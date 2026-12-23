import type { FastifyInstance } from "fastify";
import { getParameter, getParameterLog, getParameters, updateParameter } from "../db.js";

export default async function parametersRoutes(app: FastifyInstance): Promise<void> {
  app.get("/parameters", async () => getParameters());

  // Tidak eksplisit disebut di daftar endpoint fase 5, tapi fase 6 butuh ini buat
  // "tabel riwayat parameter_log" di /settings -- diekspos sekarang, bukan
  // scope creep, cuma bikin data yang trigger fase 1 sudah catat jadi bisa dibaca.
  app.get("/parameters/log", async (req) => {
    const query = req.query as { limit?: string };
    const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 500);
    return getParameterLog(limit);
  });

  app.patch("/parameters/:key", async (req, reply) => {
    const { key } = req.params as { key: string };
    const body = req.body as { value?: unknown };

    if (body?.value === undefined) {
      reply.code(400);
      return { error: "body harus { value: ... }" };
    }

    const existing = await getParameter(key);
    if (!existing) {
      reply.code(404);
      return { error: `parameter '${key}' tidak ditemukan` };
    }

    return updateParameter(key, body.value);
  });
}
