import type { FastifyInstance } from "fastify";
import { getCurrentBalance } from "../db.js";

// Endpoint ringan khusus, dipisah dari /stats/overview -- Nav dashboard nge-fetch
// ini di setiap halaman, gak perlu ikut trigger kalkulasi stats yang lebih berat.
export default async function balanceRoutes(app: FastifyInstance): Promise<void> {
  app.get("/balance", async () => {
    const balanceSol = await getCurrentBalance();
    return { balance_sol: balanceSol };
  });
}
