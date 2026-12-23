import type { FastifyInstance } from "fastify";
import { getClosedPaperPositions, getDailyPnl, getEquityCurve } from "../db.js";
import { buildOverviewStats, buildSignalBreakdown, type ClosedTrade, type SignalBucketTrade } from "../stats.js";

function extractSmartWalletCount(triggerSignal: Record<string, unknown> | null): number | null {
  const value = triggerSignal?.smart_wallet_count;
  return typeof value === "number" ? value : null;
}

export default async function statsRoutes(app: FastifyInstance): Promise<void> {
  app.get("/stats/overview", async () => {
    const positions = await getClosedPaperPositions();
    const equityCurve = await getEquityCurve();

    const trades: ClosedTrade[] = positions
      .filter((p) => p.pnl_sol !== null && p.pnl_pct !== null)
      .map((p) => ({
        pnl_sol: p.pnl_sol as number,
        pnl_pct: p.pnl_pct as number,
        opened_at: p.opened_at,
        closed_at: p.closed_at as string,
      }));

    const overview = buildOverviewStats(
      trades,
      equityCurve.map((p) => p.balance),
    );

    // equity_curve mentah (dengan timestamp) diikutkan buat chart di dashboard
    // (fase 6) -- gak eksplisit disebut di daftar endpoint fase 5, tapi
    // "equity curve virtual balance" adalah requirement eksplisit /stats fase 6.
    return { ...overview, equity_curve: equityCurve };
  });

  app.get("/stats/by-signal", async () => {
    const positions = await getClosedPaperPositions();

    const trades: SignalBucketTrade[] = positions
      .filter((p) => p.pnl_sol !== null && p.pnl_pct !== null)
      .map((p) => ({
        pnl_sol: p.pnl_sol as number,
        pnl_pct: p.pnl_pct as number,
        opened_at: p.opened_at,
        closed_at: p.closed_at as string,
        smart_wallet_count: extractSmartWalletCount(p.trigger_signal),
        score_at_entry: p.score_at_entry,
      }));

    return buildSignalBreakdown(trades);
  });

  app.get("/stats/daily", async () => getDailyPnl());
}
