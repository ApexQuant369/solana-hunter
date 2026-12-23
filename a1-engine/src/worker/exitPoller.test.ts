import { describe, expect, it } from "vitest";
import { runExitPollCycle } from "./exitPoller.js";
import { MockDb } from "./mockDb.js";
import type { MarketStateReader } from "./lifecycle.js";

const MINT = "9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E";

function baseDeps(market: MarketStateReader, overrides: Partial<Parameters<typeof runExitPollCycle>[0]> = {}) {
  return {
    db: new MockDb(),
    marketState: market,
    getRecentTrades: async () => [{ side: "buy" as const, usd: 1, timestampMs: Date.now() }],
    flowWindowMs: 30_000,
    microTpPct: 4,
    maxHoldMs: 120_000,
    flowReversalThreshold: 0.4,
    maxAdverseMovePct: -3,
    dexFeePct: 0.3,
    networkCostPct: 0.05,
    ...overrides,
  };
}

describe("runExitPollCycle", () => {
  it("closes a position on MICRO_TP and logs it", async () => {
    const db = new MockDb();
    db.positions.push({
      id: 1,
      opportunity_id: 1,
      mint_address: MINT,
      status: "open",
      entry_price: 1,
      opened_at: new Date(Date.now() - 1000),
      a1_score: 70,
      predicted_impact_pct: 2,
    });
    const deps = baseDeps({ async get() { return { tokenMint: MINT, priceUsd: 1.1, liquidityUsd: 50000, observedAtMs: Date.now(), source: "momentum_snapshots" }; } }, { db });
    const result = await runExitPollCycle(deps);
    expect(result.closed).toBe(1);
    expect(db.positions[0].status).toBe("closed");
    expect(db.positions[0].exit_reason).toBe("MICRO_TP");
  });

  it("fails closed: leaves position open when market state is unavailable (never fabricates an exit price)", async () => {
    const db = new MockDb();
    db.positions.push({
      id: 2,
      opportunity_id: 2,
      mint_address: MINT,
      status: "open",
      entry_price: 1,
      opened_at: new Date(Date.now() - 1000),
      a1_score: 70,
      predicted_impact_pct: 2,
    });
    const deps = baseDeps({ async get() { return null; } }, { db });
    const result = await runExitPollCycle(deps);
    expect(result.closed).toBe(0);
    expect(db.positions[0].status).toBe("open");
  });

  it("recovers holdMs across a simulated restart (MAX_HOLD fires even though opened_at is old)", async () => {
    const db = new MockDb();
    db.positions.push({
      id: 3,
      opportunity_id: 3,
      mint_address: MINT,
      status: "open",
      entry_price: 1,
      opened_at: new Date(Date.now() - 999_999),
      a1_score: 70,
      predicted_impact_pct: 2,
    });
    const deps = baseDeps({ async get() { return { tokenMint: MINT, priceUsd: 1.0, liquidityUsd: 50000, observedAtMs: Date.now(), source: "momentum_snapshots" }; } }, { db });
    const result = await runExitPollCycle(deps);
    expect(result.closed).toBe(1);
    expect(db.positions[0].exit_reason).toBe("MAX_HOLD");
  });
});
