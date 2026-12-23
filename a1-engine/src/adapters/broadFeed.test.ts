// Stage 4: bukti bahwa event dari broad feed collector (raw_swap_events, hasil
// broadSwapSubscriber.ts di collector) benar-benar mengalir lewat pipa Stage 1/2/3
// YANG SUDAH ADA (normalize -> dedupe -> enrich -> pipeline -> persist), tanpa
// pipa kedua yang terpisah, dan TANPA pernah menyentuh smart_wallets.

import { describe, expect, it } from "vitest";
import { fromCollectorBroadSwapRow } from "./collectorMapping.js";
import { normalizeSwapEvent } from "./normalize.js";
import { classifySwapSide } from "./classify.js";
import { NATIVE_SOL_MINT } from "@solanahunter/shared";
import { LiveFeedProcessor } from "./liveFeed.js";
import { SwapDedupeCache } from "./dedupe.js";
import { processRawSwapEvent, InMemoryPriceHistory, type LifecycleDeps, type MarketStateReader } from "../worker/lifecycle.js";
import { MockDb } from "../worker/mockDb.js";
import { ConstantProductImpactAdapter, type PipelineConfig } from "../rules/index.js";
import type { MarketStateSnapshot } from "./types.js";

const TOKEN_MINT = "9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E";
const OTHER_TOKEN_MINT = "3mNkQxJt7Y9nR2sD5wF8pC1uA6eB4gH2iK2oL7yZ9xVm";
const SIG = "5j7s6NiJS3JAkvgkoc18WVAsiSaci2pxB2A6ueCJP4tprA2TFg9wSyTLeYouxPBJEMzJinENTkpA52YStRW5Dia7";
const ARBITRARY_WALLET_NOT_IN_SMART_WALLETS = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";

describe("fromCollectorBroadSwapRow — mapping correctness", () => {
  it("maps a raw_swap_events row 1:1 into RawSwapEvent, preserving UI-unit amounts", () => {
    const raw = fromCollectorBroadSwapRow({
      tx_signature: SIG,
      input_mint: NATIVE_SOL_MINT,
      output_mint: TOKEN_MINT,
      input_amount: 1.5,
      output_amount: 123456,
      slot: 42,
      block_time: new Date(1_800_000_000_000).toISOString(),
      dex: "pumpfun",
    });
    expect(raw.signature).toBe(SIG);
    expect(raw.inputMint).toBe(NATIVE_SOL_MINT);
    expect(raw.outputMint).toBe(TOKEN_MINT);
    expect(raw.inputAmount).toBe(1.5);
    expect(raw.outputAmount).toBe(123456);
    expect(raw.slot).toBe(42);
    expect(raw.dex).toBe("pumpfun");
  });

  it("broad SOL->TOKEN event reaches the existing BUY classifier", () => {
    const raw = fromCollectorBroadSwapRow({
      tx_signature: SIG,
      input_mint: NATIVE_SOL_MINT,
      output_mint: TOKEN_MINT,
      input_amount: 1,
      output_amount: 100,
      slot: 1,
      block_time: null,
      dex: "pumpfun",
    });
    const result = normalizeSwapEvent(raw, { source: "broad_feed_poll" });
    expect(result.event?.side).toBe("BUY");
    expect(result.event?.tokenMint).toBe(TOKEN_MINT);
  });

  it("broad TOKEN->SOL event reaches the existing SELL classifier", () => {
    const raw = fromCollectorBroadSwapRow({
      tx_signature: SIG,
      input_mint: TOKEN_MINT,
      output_mint: NATIVE_SOL_MINT,
      input_amount: 100,
      output_amount: 1,
      slot: 1,
      block_time: null,
      dex: "raydium_amm_v4",
    });
    const result = normalizeSwapEvent(raw, { source: "broad_feed_poll" });
    expect(result.event?.side).toBe("SELL");
  });

  it("broad token-to-token (ambiguous quote) event is rejected, not guessed", () => {
    const raw = fromCollectorBroadSwapRow({
      tx_signature: SIG,
      input_mint: TOKEN_MINT,
      output_mint: OTHER_TOKEN_MINT,
      input_amount: 100,
      output_amount: 50,
      slot: 1,
      block_time: null,
      dex: "raydium_amm_v4",
    });
    const result = normalizeSwapEvent(raw, { source: "broad_feed_poll" });
    expect(result.event).toBeNull();
    expect(result.reason).toBe("AMBIGUOUS_QUOTE");
    // Also sanity-check the underlying classifier directly, matching item 10.
    expect(classifySwapSide(TOKEN_MINT, 100, OTHER_TOKEN_MINT, 50)).toBeNull();
  });

  it("no smart_wallets structure is referenced by this mapping path (structural check)", () => {
    const source = fromCollectorBroadSwapRow.toString();
    expect(source).not.toMatch(/smart_wallets/);
  });
});

const NOW = 1_800_000_000_000;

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

describe("broad feed event reaches the full A1 pipeline end-to-end", () => {
  it("a complete broad-feed event (arbitrary wallet, not in smart_wallets) is enriched and persisted, and collectorReceivedAt is preserved", async () => {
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
    };

    // This row's trader_address (ARBITRARY_WALLET_NOT_IN_SMART_WALLETS) is never
    // read by fromCollectorBroadSwapRow/normalizeSwapEvent -- it exists purely
    // as evidence that the source wallet is arbitrary; the pipeline itself never
    // looks it up anywhere.
    void ARBITRARY_WALLET_NOT_IN_SMART_WALLETS;
    const raw = fromCollectorBroadSwapRow({
      tx_signature: SIG,
      input_mint: NATIVE_SOL_MINT,
      output_mint: TOKEN_MINT,
      input_amount: 5,
      output_amount: 50000,
      slot: 123456,
      block_time: new Date(NOW).toISOString(),
      dex: "raydium_amm_v4",
    });

    const collectorReceivedAtMs = NOW - 250;
    const outcome = await processRawSwapEvent(raw, "broad_feed_poll", collectorReceivedAtMs, deps);
    expect(outcome.kind).toBe("PERSISTED");

    const row = db.opportunities.find((o) => o.signature === SIG);
    expect(row).toBeDefined();
    expect(row!.mint_address).toBe(TOKEN_MINT);
    // collectorReceivedAt genuinely threaded through (real value, not undefined) --
    // persist.ts converts the ms timestamp to an ISO string before storage.
    expect(row!.collector_received_at).toBe(new Date(collectorReceivedAtMs).toISOString());
  });

  it("incomplete enrichment (no market state yet) fails closed even for a broad-feed event", async () => {
    const db = new MockDb();
    const dedupe = new SwapDedupeCache({ ttlMs: 60_000, maxEntries: 1000 });
    const liveFeed = new LiveFeedProcessor(dedupe);
    const deps: LifecycleDeps = {
      db,
      liveFeed,
      marketState: { async get() { return null; } },
      priceHistory: new InMemoryPriceHistory(),
      getRecentTrades: async () => [],
      impactAdapter: new ConstantProductImpactAdapter(),
      pipelineConfig,
      maxMarketStateAgeMs: 5000,
      flowWindowMs: 30_000,
      now: () => NOW,
    };
    const raw = fromCollectorBroadSwapRow({
      tx_signature: SIG,
      input_mint: NATIVE_SOL_MINT,
      output_mint: TOKEN_MINT,
      input_amount: 5,
      output_amount: 50000,
      slot: 1,
      block_time: null,
      dex: "pumpfun",
    });
    const outcome = await processRawSwapEvent(raw, "broad_feed_poll", NOW - 100, deps);
    expect(outcome).toMatchObject({ kind: "PERSISTED", status: "INCOMPLETE" });
    const row = db.opportunities[0];
    expect(row.trade_usd).toBeNull();
    expect(row.price_usd).toBeNull();
  });
});

describe("Stage 5B: PumpSwap broad-feed event end-to-end (arbitrary wallet, real pipeline decision)", () => {
  it("a PumpSwap fixture with an isolated SOL quoteAmount travels provider-event -> normalize -> dedupe -> SOL/USD-aware enrichment -> A1 pipeline -> persistence", async () => {
    const db = new MockDb();
    const dedupe = new SwapDedupeCache({ ttlMs: 60_000, maxEntries: 1000 });
    const liveFeed = new LiveFeedProcessor(dedupe);
    const marketState: MarketStateReader = {
      async get(): Promise<MarketStateSnapshot | null> {
        return { tokenMint: TOKEN_MINT, priceUsd: 0.02, liquidityUsd: 40_000, pool: "PoolPumpSwap", dex: "pumpswap", observedAtMs: NOW - 1000, source: "momentum_snapshots" };
      },
    };
    const deps: LifecycleDeps = {
      db,
      liveFeed,
      marketState,
      priceHistory: new InMemoryPriceHistory(),
      getRecentTrades: async () => [
        { side: "buy", usd: 9000, timestampMs: NOW - 5000 },
        { side: "buy", usd: 7000, timestampMs: NOW - 4000 },
      ],
      impactAdapter: new ConstantProductImpactAdapter(),
      pipelineConfig, // real, unweakened thresholds -- ACCEPTED or REJECTED both acceptable outcomes
      maxMarketStateAgeMs: 5000,
      flowWindowMs: 30_000,
      now: () => NOW,
      solUsd: { async get() { return { priceUsd: 150, observedAtMs: NOW - 500, source: "sol_usd_snapshots" }; } },
      maxSolUsdAgeMs: 25_000,
    };

    // Signer-restricted PumpSwap parser output shape: quote_amount_isolated=true
    // (WSOL-delta-isolated), trader is an arbitrary wallet never in smart_wallets.
    const raw = fromCollectorBroadSwapRow({
      tx_signature: SIG,
      input_mint: NATIVE_SOL_MINT,
      output_mint: TOKEN_MINT,
      input_amount: 40, // isolated SOL leg -> tradeUsd should be 40 * 150 = 6000, not baseAmount*0.02=1000
      output_amount: 50000,
      slot: 999,
      block_time: new Date(NOW).toISOString(),
      dex: "pumpswap",
      quote_amount_isolated: true,
    });

    const outcome = await processRawSwapEvent(raw, "broad_feed_poll", NOW - 300, deps);
    expect(outcome.kind).toBe("PERSISTED");

    const row = db.opportunities.find((o) => o.signature === SIG);
    expect(row).toBeDefined();
    expect(row!.dex).toBe("pumpswap");
    // Tier 2 (isolated SOL amount x fresh SOL/USD) outranks tier 3 -- 6000, not 1000.
    expect(row!.trade_usd).toBeCloseTo(40 * 150);
    expect(row!.price_kind).toBe("EXECUTION_PRICE");
  });
});
