import type { FastifyInstance } from "fastify";
import { getLatestSnapshot, getPositionById, getSnapshotAtOrBefore, getToken } from "../db.js";

export default async function journalRoutes(app: FastifyInstance): Promise<void> {
  app.get("/journal/:positionId", async (req, reply) => {
    const { positionId } = req.params as { positionId: string };
    const id = Number(positionId);

    if (!Number.isInteger(id)) {
      reply.code(400);
      return { error: "positionId harus integer" };
    }

    const position = await getPositionById(id);
    if (!position) {
      reply.code(404);
      return { error: "posisi tidak ditemukan" };
    }

    const [token, entrySnapshot, currentSnapshot] = await Promise.all([
      getToken(position.token_mint),
      getSnapshotAtOrBefore(position.token_mint, position.opened_at),
      getLatestSnapshot(position.token_mint),
    ]);

    return {
      position,
      token,
      entry_snapshot: entrySnapshot,
      current_snapshot: currentSnapshot,
    };
  });
}
