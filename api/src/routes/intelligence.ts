import type { FastifyInstance } from "fastify";
import { createRootWalletEntity, getDiscoveryCandidateTokens, getDiscoveryCandidates, getWalletEntities, getWalletEntityDetail, getWhaleSignals } from "../db.js";

export default async function intelligenceRoutes(app: FastifyInstance): Promise<void> {
  app.get("/intelligence/signals", async (request) => {
    const query = request.query as { limit?: string; status?: string };
    const limit = Math.min(Math.max(Number(query.limit ?? 100), 1), 250);
    return getWhaleSignals(limit, query.status);
  });
  app.get("/intelligence/entities", async () => getWalletEntities());
  app.get("/intelligence/entities/:id", async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    if (!Number.isSafeInteger(id) || id < 1) return reply.code(400).send({ error: "ID tracker tidak valid" });
    const detail = await getWalletEntityDetail(id);
    return detail ?? reply.code(404).send({ error: "Tracker tidak ditemukan" });
  });
  app.get("/intelligence/discovery", async () => getDiscoveryCandidates());
  app.get("/intelligence/discovery/:wallet/tokens", async (request, reply) => {
    const { wallet } = request.params as { wallet: string };
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) return reply.code(400).send({ error: "Alamat wallet Solana tidak valid" });
    return getDiscoveryCandidateTokens(wallet);
  });
  app.post("/intelligence/entities", async (request, reply) => {
    const body = request.body as { address?: string; label?: string };
    const address = body.address?.trim() ?? "";
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) {
      return reply.code(400).send({ error: "Alamat wallet Solana tidak valid" });
    }
    return reply.code(201).send(await createRootWalletEntity(address, body.label?.trim() || null));
  });
}
