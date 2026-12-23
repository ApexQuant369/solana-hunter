// Stage 6A: verifies lifecycle.ts's shadow-session correlation (STEP 9) and
// counter increment points (STEP 13) without touching the pure pipeline
// (rules/) or the existing Stage 3-5B lifecycle tests, which stay green
// unmodified with shadowSessionId/shadowCounters simply absent (see
// lifecycle.test.ts -- still 9/9 passing after this stage).

import { describe, expect, it } from "vitest";
import { NATIVE_SOL_MINT } from "@solanahunter/shared";
import { LiveFeedProcessor, SwapDedupeCache } from "../adapters/index.js";
import { ConstantProductImpactAdapter, type PipelineConfig } from "../rules/index.js";
import { InMemoryPriceHistory, processRawSwapEvent, type LifecycleDeps, type MarketStateReader } from "./lifecycle.js";
import { MockDb } from "./mockDb.js";
import { ShadowCounterTracker } from "./counters.js";
import type { RawSwapEvent, MarketStateSnapshot } from "../adapters/types.js";

const TOKEN_MINT = "9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E";
const SIG_A = "5j7s6NiJS3JAkvgkoc18WVAsiSaci2pxB2A6ueCJP4tprA2TFg9wSyTLeYouxPBJEMzJinENTkpA52YStRW5Dia7";
const NOW = 1_800_000_000_000;
const SESSION_ID = "11111111-1111-4111-8111-111111111111";

const pipelineConfig: PipelineConfig = {
  detector: { minTradeUsd: 2000, minLiquidityUsd: 15000, minTradeLiquidityRatio: 0.02 },
  chase: { maxAlreadyMovedPct: 3, minRemainingImpactPct: 0.3, rejectLateEntry: true },
  latencyPenaltyPctPerSecond: 0.15,
  estimatedExecutionLatencyMs: 1500,
  dexFeePct: 0.3,
  networkCostPct: 0.05,
  safetyBufferPct: 0.5,
  weights: {
    weightSizeImpact: 25,
    weightFlow: 25,
    weightFreshness: 20,
    weightRemainingEdge: 15,
    weightSellPressurePenalty: 15,
    weightLatencyPenalty: 10,
    weightCostPenalty: 10,
  },
  minA1Score: 65,
  minNetEdgePct: 1.5,
  minRemainingImpactPct: 0.3,
  minBuyPressure: 0.55,
  maxPipelineLatencyMs: 800,
  minLiquidityUsd: 15000,
  poolStateMaxAgeMs: 5000,
  duplicateSignalWindowMs: 60_000,
};

function makeRaw(overrides: Partial<RawSwapEvent> = {}): RawSwapEvent {
  return {
    signature: SIG_A,
    slot: 123456,
    blockTime: new Date(NOW).toISOString(),
    inputMint: NATIVE_SOL_MINT,
    outputMint: TOKEN_MINT,
    inputAmount: 5,
    outputAmount: 50000,
    ...overrides,
  };
}

function makeDeps(overrides: Partial<LifecycleDeps> = {}): { db: MockDb; deps: LifecycleDeps } {
  const db = new MockDb();
  const dedupe = new SwapDedupeCache({ ttlMs: 60_000, maxEntries: 1000 });
  const liveFeed = new LiveFeedProcessor(dedupe);
  const marketState: MarketStateReader = {
    async get(): Promise<MarketStateSnapshot | null> {
      return { tokenMint: TOKEN_MINT, priceUsd: 0.5, liquidityUsd: 100_000, pool: "PoolX", dex: "raydium", observedAtMs: NOW - 1000, source: "momentum_snapshots" };
    },
  };
  const deps: LifecycleDeps = {
    db,
    liveFeed,
    marketState,
    priceHistory: new InMemoryPriceHistory(),
    getRecentTrades: async () => [
      { side: "buy", usd: 8000, timestampMs: NOW - 5000 },
      { side: "buy", usd: 6000, timestampMs: NOW - 4000 },
    ],
    impactAdapter: new ConstantProductImpactAdapter(),
    pipelineConfig,
    maxMarketStateAgeMs: 5000,
    flowWindowMs: 30_000,
    now: () => NOW,
    ...overrides,
  };
  return { db, deps };
}

describe("Stage 6A: lifecycle correlation + counters", () => {
  it("an ACCEPTED opportunity row is attributed to the correct shadow_session_id", async () => {
    const { db, deps } = makeDeps({ shadowSessionId: SESSION_ID });
    const outcome = await processRawSwapEvent(makeRaw(), "test", NOW - 200, deps);
    expect(outcome.kind).toBe("PERSISTED");
    const row = db.opportunities.find((o) => o.signature === SIG_A)!;
    expect(row.shadow_session_id).toBe(SESSION_ID);
    // a paper position is traceable to the same session via the existing
    // opportunity_id join (STEP 10 -- no duplicated column on a1_positions).
    const position = db.positions.find((p) => p.opportunity_id === row.id)!;
    expect(position).toBeDefined();
    const joinedSessionId = db.opportunities.find((o) => o.id === position.opportunity_id)!.shadow_session_id;
    expect(joinedSessionId).toBe(SESSION_ID);
  });

  it("shadow_session_id stays null for the normal (non-shadow) path -- unchanged historical behavior", async () => {
    const { db, deps } = makeDeps(); // no shadowSessionId
    await processRawSwapEvent(makeRaw(), "test", NOW - 200, deps);
    const row = db.opportunities.find((o) => o.signature === SIG_A)!;
    expect(row.shadow_session_id).toBeNull();
  });

  it("increments normalizedSwaps, enrichmentReady, a1Accepted and paperEntries for an ACCEPTED event", async () => {
    const counters = new ShadowCounterTracker(SESSION_ID);
    const { deps } = makeDeps({ shadowSessionId: SESSION_ID, shadowCounters: counters });
    await processRawSwapEvent(makeRaw(), "test", NOW - 200, deps);
    const pending = counters.peekPending();
    expect(pending.normalizedSwaps).toBe(1);
    expect(pending.enrichmentReady).toBe(1);
    expect(pending.enrichmentIncomplete).toBe(0);
    expect(pending.a1Accepted).toBe(1);
    expect(pending.a1Rejected).toBe(0);
    expect(pending.paperEntries).toBe(1);
  });

  it("increments a1Rejected (not a1Accepted/paperEntries) for a REJECTED event", async () => {
    const counters = new ShadowCounterTracker(SESSION_ID);
    const { deps } = makeDeps({
      shadowSessionId: SESSION_ID,
      shadowCounters: counters,
      marketState: {
        async get(): Promise<MarketStateSnapshot | null> {
          return { tokenMint: TOKEN_MINT, priceUsd: 0.5, liquidityUsd: 16_000, pool: "PoolX", dex: "raydium", observedAtMs: NOW - 1000, source: "momentum_snapshots" };
        },
      },
      getRecentTrades: async () => [{ side: "sell", usd: 9000, timestampMs: NOW - 1000 }, { side: "buy", usd: 1000, timestampMs: NOW - 1000 }],
    });
    await processRawSwapEvent(makeRaw(), "test", undefined, deps);
    const pending = counters.peekPending();
    expect(pending.a1Rejected).toBe(1);
    expect(pending.a1Accepted).toBe(0);
    expect(pending.paperEntries).toBe(0);
  });

  it("increments enrichmentIncomplete (not enrichmentReady) when market state is missing", async () => {
    const counters = new ShadowCounterTracker(SESSION_ID);
    const { deps } = makeDeps({
      shadowSessionId: SESSION_ID,
      shadowCounters: counters,
      marketState: { async get() { return null; } },
    });
    await processRawSwapEvent(makeRaw(), "test", undefined, deps);
    const pending = counters.peekPending();
    expect(pending.enrichmentIncomplete).toBe(1);
    expect(pending.enrichmentReady).toBe(0);
    expect(pending.normalizedSwaps).toBe(1);
  });

  it("increments duplicates for a signature already seen this run, without touching other counters", async () => {
    const counters = new ShadowCounterTracker(SESSION_ID);
    const { deps } = makeDeps({ shadowSessionId: SESSION_ID, shadowCounters: counters });
    await processRawSwapEvent(makeRaw(), "test", NOW - 200, deps);
    const afterFirst = { ...counters.peekPending() };
    await processRawSwapEvent(makeRaw(), "test", NOW - 200, deps); // same signature, same process
    const afterSecond = counters.peekPending();
    expect(afterSecond.duplicates).toBe(1);
    expect(afterSecond.a1Accepted).toBe(afterFirst.a1Accepted); // unchanged
  });

  it("counters/session fields are no-ops with zero behavior change when absent (regression guard)", async () => {
    const { db, deps } = makeDeps();
    expect(deps.shadowSessionId).toBeUndefined();
    expect(deps.shadowCounters).toBeUndefined();
    const outcome = await processRawSwapEvent(makeRaw(), "test", NOW - 200, deps);
    expect(outcome.kind).toBe("PERSISTED");
    expect(db.opportunities[0].shadow_session_id).toBeNull();
  });
});
