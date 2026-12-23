// Stage 3: eksekusi paper exit untuk posisi a1_positions yang masih 'open'.
// Memakai rules/exit.ts (fungsi murni, tidak diubah) + rules/recovery.ts
// (dipakai supaya holdMs benar setelah restart proses, bukan dihitung ulang
// dari 0). Paper-only: tidak ada order/transaksi nyata, cuma UPDATE baris DB
// (persist.ts::closePaperPosition) + log [A1_PAPER_EXIT].

import { evaluateExit, recoverOpenPositions } from "../rules/index.js";
import { logA1PaperExit } from "../log.js";
import {
  closePaperPosition,
  getOpenPaperPositions,
  type OpenPaperPositionRow,
  type Queryable,
} from "./persist.js";
import type { MarketStateReader } from "./lifecycle.js";
import type { ShadowCounterTracker } from "./counters.js";

export interface ExitPollerDeps {
  db: Queryable;
  marketState: MarketStateReader;
  getRecentTrades: (mintAddress: string, nowMs: number, windowMs: number) => Promise<{ side: "buy" | "sell"; usd: number; timestampMs: number }[]>;
  flowWindowMs: number;
  microTpPct: number;
  maxHoldMs: number;
  flowReversalThreshold: number;
  maxAdverseMovePct: number;
  dexFeePct: number;
  networkCostPct: number;
  now?: () => number;
  /** Stage 6A: optional, undefined for the normal (non-shadow) worker --
   * counter contract: `paperExits` increments only after closePaperPosition
   * CONFIRMS the row was actually closed (result.closed), not merely after
   * an exit reason was decided. */
  shadowCounters?: ShadowCounterTracker;
}

export interface ExitPollResult {
  checked: number;
  closed: number;
}

function computeFlowBuyPressure(trades: { side: "buy" | "sell"; usd: number }[]): number {
  let buy = 0;
  let sell = 0;
  for (const t of trades) {
    if (t.side === "buy") buy += t.usd;
    else sell += t.usd;
  }
  const total = buy + sell;
  return total > 0 ? buy / total : 0.5;
}

/**
 * Satu siklus poll: ambil semua posisi open, evaluasi exit utk masing-masing
 * yang MARKET STATE-nya tersedia (fail-closed: kalau harga terkini tidak ada,
 * posisi dibiarkan open, tidak pernah ditutup dengan harga tebakan). UPDATE
 * closePaperPosition sendiri idempoten (WHERE status='open'), jadi aman
 * dipanggil ulang tumpang tindih.
 */
export async function runExitPollCycle(deps: ExitPollerDeps): Promise<ExitPollResult> {
  const now = deps.now ?? Date.now;
  const nowMs = now();
  const openPositions = await getOpenPaperPositions(deps.db);

  const recovered = recoverOpenPositions(
    openPositions.map((p) => ({ id: String(p.id), mintAddress: p.mint_address, openedAtMs: new Date(p.opened_at).getTime() })),
    nowMs,
    deps.maxHoldMs,
  );
  const holdByPositionId = new Map(recovered.map((r) => [r.id, r.holdMs]));

  let closed = 0;
  for (const position of openPositions) {
    const outcome = await evaluateAndMaybeClose(position, holdByPositionId.get(String(position.id)) ?? 0, nowMs, deps);
    if (outcome) closed += 1;
  }

  return { checked: openPositions.length, closed };
}

async function evaluateAndMaybeClose(
  position: OpenPaperPositionRow,
  holdMs: number,
  nowMs: number,
  deps: ExitPollerDeps,
): Promise<boolean> {
  const market = await deps.marketState.get(position.mint_address, nowMs);
  // Fail-closed: tanpa harga terkini yang valid, tidak ada keputusan exit yang
  // bisa dipercaya -- posisi tetap open sampai market state tersedia lagi.
  if (!market || market.priceUsd === undefined || !Number.isFinite(market.priceUsd) || market.priceUsd <= 0) {
    return false;
  }

  const currentPnlPct = ((market.priceUsd - position.entry_price) / position.entry_price) * 100;
  const recentTrades = await deps.getRecentTrades(position.mint_address, nowMs, deps.flowWindowMs);
  const currentBuyPressure = computeFlowBuyPressure(recentTrades);

  const exitReason = evaluateExit({
    currentPnlPct,
    currentBuyPressure,
    holdMs,
    microTpPct: deps.microTpPct,
    maxHoldMs: deps.maxHoldMs,
    flowReversalThreshold: deps.flowReversalThreshold,
    maxAdverseMovePct: deps.maxAdverseMovePct,
  });

  if (!exitReason) return false;

  // Model biaya keluar konsisten dengan rules/pipeline.ts (exitSlippagePct =
  // impact * 0.25 dari estimasi impact SAAT ENTRY -- satu-satunya estimasi
  // impact yang nyata tersedia utk posisi paper ini, bukan angka baru yang
  // diarang). feesPct dari parameter cost model yang sama dipakai saat entry.
  const predictedImpactPct = position.predicted_impact_pct ?? 0;
  const simulatedSlippagePct = predictedImpactPct * 0.25;
  const grossPnlPct = currentPnlPct;
  const feesPct = deps.dexFeePct + deps.networkCostPct;
  const netPnlPct = grossPnlPct - feesPct - simulatedSlippagePct;

  const result = await closePaperPosition(deps.db, {
    id: position.id,
    exitPrice: market.priceUsd,
    grossPnlPct,
    feesPct,
    simulatedSlippagePct,
    netPnlPct,
    holdMs,
    realizedMovePct: grossPnlPct,
    exitReason,
  });

  if (result.closed) {
    deps.shadowCounters?.increment("paperExits");
    logA1PaperExit({
      positionId: position.id,
      opportunityId: position.opportunity_id,
      mintAddress: position.mint_address,
      exitReason,
      grossPnlPct,
      netPnlPct,
      holdMs,
    });
  }
  return result.closed;
}
