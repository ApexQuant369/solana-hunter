import type { FastifyInstance } from "fastify";
import { getParametersMap, getPositionsPage } from "../db.js";
import { computeUnrealized } from "../unrealized.js";

const MAX_LIMIT = 250;
const DEFAULT_LIMIT = 20;

export default async function positionsRoutes(app: FastifyInstance): Promise<void> {
  app.get("/positions", async (req, reply) => {
    const query = req.query as { status?: string; limit?: string; offset?: string };

    if (query.status !== "open" && query.status !== "closed") {
      reply.code(400);
      return { error: "query param 'status' wajib 'open' atau 'closed'" };
    }

    const limit = Math.min(Math.max(Number(query.limit) || DEFAULT_LIMIT, 1), MAX_LIMIT);
    const offset = Math.max(Number(query.offset) || 0, 0);

    const page = await getPositionsPage({ status: query.status, limit, offset });

    // Posisi terbuka: tambahin unrealized PnL live (quote Jupiter real-time) --
    // gak eksplisit disebut di daftar endpoint fase 5, ditambahkan buat fase 6
    // ("PnL unrealized live" di /positions dashboard). Posisi closed sudah punya
    // pnl_sol/pnl_pct final, gak perlu quote lagi.
    let data: Array<(typeof page.rows)[number] & Partial<Awaited<ReturnType<typeof computeUnrealized>>>> = page.rows;
    if (query.status === "open" && page.rows.length > 0) {
      const params = await getParametersMap();
      data = await Promise.all(page.rows.map(async (position) => {
        const strategy = position.trigger_signal?.strategy;
        if (strategy !== "momentum_rider" && strategy !== "pumpfun_early_buyer") {
          return {
            ...position,
            current_value_sol: null,
            unrealized_pnl_sol: null,
            unrealized_pnl_pct: null,
            position_status: "tertahan",
            hold_reason: "strategi_warisan",
          };
        }
        const unrealized = await computeUnrealized(position, params);
        const target = params.take_profit_trigger_pct;
        const holdReason = unrealized.current_value_sol === null
          ? "route_jual_tidak_tersedia"
          : (unrealized.unrealized_pnl_pct ?? -Infinity) < target
            ? position.trigger_signal?.strategy === "pumpfun_early_buyer"
              ? "menunggu_buyer_dan_profit"
              : "menunggu_target_profit"
            : "menunggu_eksekusi_tp";
        return { ...position, ...unrealized, position_status: "tertahan", hold_reason: holdReason };
      }));
    }

    return { data, total: page.total, limit, offset };
  });
}
