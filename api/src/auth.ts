import type { FastifyReply, FastifyRequest } from "fastify";
import { config } from "./config.js";

// Auth: satu token statis dari env var (sistem pribadi di belakang SSH tunnel,
// lihat CLAUDE.md). Bearer header buat request HTTP biasa; query param ?token=
// buat koneksi WebSocket (browser tidak bisa set header custom saat upgrade WS).
export async function checkAuth(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const header = req.headers.authorization;
  const bearerToken = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
  const queryToken = (req.query as { token?: string } | undefined)?.token;
  const token = bearerToken ?? queryToken;

  if (token !== config.apiAuthToken) {
    reply.code(401).send({ error: "unauthorized" });
  }
}
