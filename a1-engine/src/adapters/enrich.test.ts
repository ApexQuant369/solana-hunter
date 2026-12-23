import { describe, expect, it } from "vitest";
import { NATIVE_SOL_MINT } from "@solanahunter/shared";
import { normalizeSwapEvent } from "./normalize.js";
import { enrichSwapEvent } from "./enrich.js";
import { toA1EngineInput } from "./engineInput.js";
import { MarketStateCache, type MarketStateProvider } from "./marketState.js";
import { USDC_MINT } from "./quoteAssets.js";
import type { MarketStateSnapshot, RawSwapEvent } from "./types.js";

const TOKEN_MINT = "9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E";
const SIG_A = "5j7s6NiJS3JAkvgkoc18WVAsiSaci2pxB2A6ueCJP4tprA2TFg9wSyTLeYouxPBJEMzJinENTkpA52YStRW5Dia7";
const NOW = 1_800_000_000_000;
const MAX_AGE_MS = 5_000;

function makeNormalized(overrides: Partial<RawSwapEvent> = {}) {
  const raw: RawSwapEvent = {
    signature: SIG_A,
    slot: 123456,
    blockTime: NOW,
    inputMint: NATIVE_SOL_MINT,
    outputMint: TOKEN_MINT,
    inputAmount: 1.5, // SOL paid
    outputAmount: 1000, // token received (UI amount)
    ...overrides,
  };
  const result = normalizeSwapEvent(raw, { source: "test", nowMs: NOW });
  if (!result.event) throw new Error(`normalize failed: ${result.reason}`);
  return result.event;
}

function market(overrides: Partial<MarketStateSnapshot> = {}): MarketStateSnapshot {
  return {
    tokenMint: TOKEN_MINT,
    priceUsd: 0.05,
    liquidityUsd: 50_000,
    pool: "PoolAddr111111111111111111111111111111111",
    dex: "raydium",
    observedAtMs: NOW - 1_000,
    source: "momentum_snapshots",
    ...overrides,
  };
}

describe("enrichSwapEvent", () => {
  it("USDC/USDT quote: tradeUsd derived directly from quote amount", () => {
    const normalized = makeNormalized({ inputMint: USDC_MINT, inputAmount: 250, outputAmount: 500 });
    const enriched = enrichSwapEvent(normalized, null, { maxMarketStateAgeMs: MAX_AGE_MS, nowMs: NOW });
    expect(enriched.tradeUsd).toBe(250);
    expect(enriched.priceKind).toBe("EXECUTION_PRICE");
    expect(enriched.priceUsd).toBeCloseTo(250 / 500);
    expect(enriched.confidence).toBe("LOW"); // no liquidity source (market=null)
  });

  it("SOL quote with a real token priceUsd reference: tradeUsd = baseAmount * priceUsd", () => {
    const normalized = makeNormalized();
    const snapshot = market();
    const enriched = enrichSwapEvent(normalized, snapshot, { maxMarketStateAgeMs: MAX_AGE_MS, nowMs: NOW });
    expect(enriched.tradeUsd).toBeCloseTo(1000 * 0.05);
    expect(enriched.priceKind).toBe("POOL_REFERENCE_PRICE");
    expect(enriched.liquidityUsd).toBe(50_000);
    expect(enriched.pool).toBe(snapshot.pool);
    expect(enriched.dex).toBe(snapshot.dex);
    expect(enriched.reasons).toEqual([]);
  });

  it("SOL quote with no market snapshot at all => MISSING_TRADE_USD (no SOL/USD source exists in repo)", () => {
    const normalized = makeNormalized();
    const enriched = enrichSwapEvent(normalized, null, { maxMarketStateAgeMs: MAX_AGE_MS, nowMs: NOW });
    expect(enriched.tradeUsd).toBeUndefined();
    expect(enriched.reasons).toContain("MISSING_TRADE_USD");
    expect(enriched.reasons).toContain("UNKNOWN_POOL_STATE");
  });

  it("stale market state => STALE_POOL_STATE, values not used", () => {
    const normalized = makeNormalized();
    const snapshot = market({ observedAtMs: NOW - (MAX_AGE_MS + 1) });
    const enriched = enrichSwapEvent(normalized, snapshot, { maxMarketStateAgeMs: MAX_AGE_MS, nowMs: NOW });
    expect(enriched.reasons).toContain("STALE_POOL_STATE");
    expect(enriched.priceUsd).toBeUndefined();
    expect(enriched.liquidityUsd).toBeUndefined();
    expect(enriched.tradeUsd).toBeUndefined();
    expect(enriched.pool).toBeUndefined();
  });

  it("missing liquidity in an otherwise-fresh snapshot => MISSING_LIQUIDITY", () => {
    const normalized = makeNormalized();
    const snapshot = market({ liquidityUsd: undefined });
    const enriched = enrichSwapEvent(normalized, snapshot, { maxMarketStateAgeMs: MAX_AGE_MS, nowMs: NOW });
    expect(enriched.reasons).toContain("MISSING_LIQUIDITY");
    expect(enriched.liquidityUsd).toBeUndefined();
    // price/tradeUsd still derivable independently of liquidity
    expect(enriched.tradeUsd).toBeDefined();
  });

  it("zero/negative liquidity rejected, not passed through as real", () => {
    const normalized = makeNormalized();
    const snapshot = market({ liquidityUsd: -10 });
    const enriched = enrichSwapEvent(normalized, snapshot, { maxMarketStateAgeMs: MAX_AGE_MS, nowMs: NOW });
    expect(enriched.liquidityUsd).toBeUndefined();
    expect(enriched.reasons).toContain("MISSING_LIQUIDITY");
  });

  it("NaN external priceUsd rejected", () => {
    const normalized = makeNormalized();
    const snapshot = market({ priceUsd: NaN });
    const enriched = enrichSwapEvent(normalized, snapshot, { maxMarketStateAgeMs: MAX_AGE_MS, nowMs: NOW });
    expect(enriched.priceUsd).toBeUndefined();
    expect(enriched.tradeUsd).toBeUndefined();
    expect(enriched.reasons).toContain("MISSING_PRICE");
    expect(enriched.reasons).toContain("MISSING_TRADE_USD");
  });

  it("fully valid enriched event => READY IncomingTrade+PoolState via toA1EngineInput", () => {
    const normalized = makeNormalized();
    const snapshot = market();
    const enriched = enrichSwapEvent(normalized, snapshot, { maxMarketStateAgeMs: MAX_AGE_MS, nowMs: NOW });
    const result = toA1EngineInput(enriched);
    expect(result.status).toBe("READY");
    expect(result.trade).toEqual({
      mintAddress: TOKEN_MINT,
      side: "buy",
      tradeUsd: 1000 * 0.05,
      timestampMs: normalized.observedAt,
    });
    expect(result.pool).toEqual({
      mintAddress: TOKEN_MINT,
      liquidityUsd: 50_000,
      priceUsd: 0.05,
      observedAtMs: snapshot.observedAtMs,
    });
  });

  it("unknown pool state never fabricates a dex/pool", () => {
    const normalized = makeNormalized();
    const enriched = enrichSwapEvent(normalized, null, { maxMarketStateAgeMs: MAX_AGE_MS, nowMs: NOW });
    expect(enriched.pool).toBeUndefined();
    expect(enriched.dex).toBeUndefined();
  });

  it("enrichment failure (all missing) doesn't throw, returns INCOMPLETE with reasons", () => {
    const normalized = makeNormalized();
    expect(() => enrichSwapEvent(normalized, null, { maxMarketStateAgeMs: MAX_AGE_MS, nowMs: NOW })).not.toThrow();
    const enriched = enrichSwapEvent(normalized, null, { maxMarketStateAgeMs: MAX_AGE_MS, nowMs: NOW });
    const result = toA1EngineInput(enriched);
    expect(result.status).toBe("INCOMPLETE");
    expect(result.reasons.length).toBeGreaterThan(0);
  });

  it("latency timestamps are monotonic and non-negative when provided", () => {
    const normalized = makeNormalized();
    const snapshot = market();
    const enriched = enrichSwapEvent(normalized, snapshot, {
      maxMarketStateAgeMs: MAX_AGE_MS,
      nowMs: NOW + 50,
      collectorReceivedAt: NOW,
      normalizedAt: NOW + 10,
      enrichmentStartedAt: NOW + 20,
    });
    expect(enriched.normalizationLatencyMs).toBe(10);
    expect(enriched.enrichmentLatencyMs).toBe(30);
    expect(enriched.normalizationLatencyMs).toBeGreaterThanOrEqual(0);
    expect(enriched.enrichmentLatencyMs).toBeGreaterThanOrEqual(0);
  });
});

describe("enrichSwapEvent — Stage 5B SOL/USD priority", () => {
  const SOL_USD_MAX_AGE = 25_000;
  function solUsdRef(overrides: Partial<{ priceUsd: number; observedAtMs: number }> = {}) {
    return { priceUsd: 150, observedAtMs: NOW - 1_000, source: "sol_usd_snapshots" as const, ...overrides };
  }

  it("isolated SOL quoteAmount x fresh SOL/USD outranks the token-snapshot fallback (tier 2 over tier 3)", () => {
    const normalized = makeNormalized({ quoteAmountIsolated: true }); // 1.5 SOL isolated
    const snapshot = market(); // would give tier-3 tradeUsd = 1000 * 0.05 = 50
    const enriched = enrichSwapEvent(normalized, snapshot, {
      maxMarketStateAgeMs: MAX_AGE_MS,
      nowMs: NOW,
      solUsd: solUsdRef(),
      maxSolUsdAgeMs: SOL_USD_MAX_AGE,
    });
    expect(enriched.tradeUsd).toBeCloseTo(1.5 * 150); // NOT 1000 * 0.05
    expect(enriched.priceKind).toBe("EXECUTION_PRICE");
    expect(enriched.priceUsd).toBeCloseTo((1.5 * 150) / 1000);
    expect(enriched.enrichmentSource.price).toBe("SOL_QUOTE_X_SOL_USD");
    // Reference (pool) price/liquidity from the token snapshot remain
    // available separately and are never confused with execution price.
    expect(enriched.liquidityUsd).toBe(50_000);
  });

  it("falls back to tier 3 (token-snapshot estimate) when quoteAmount is not isolated, even with a fresh SOL/USD reference", () => {
    const normalized = makeNormalized(); // quoteAmountIsolated defaults false
    const snapshot = market();
    const enriched = enrichSwapEvent(normalized, snapshot, {
      maxMarketStateAgeMs: MAX_AGE_MS,
      nowMs: NOW,
      solUsd: solUsdRef(),
      maxSolUsdAgeMs: SOL_USD_MAX_AGE,
    });
    expect(enriched.tradeUsd).toBeCloseTo(1000 * 0.05);
    expect(enriched.priceKind).toBe("POOL_REFERENCE_PRICE");
  });

  it("isolated quoteAmount but MISSING SOL/USD reference falls back to tier 3, tagged, not silently substituted", () => {
    const normalized = makeNormalized({ quoteAmountIsolated: true });
    const snapshot = market();
    const enriched = enrichSwapEvent(normalized, snapshot, {
      maxMarketStateAgeMs: MAX_AGE_MS,
      nowMs: NOW,
      solUsd: null,
      maxSolUsdAgeMs: SOL_USD_MAX_AGE,
    });
    expect(enriched.reasons).toContain("MISSING_SOL_USD_REFERENCE");
    expect(enriched.tradeUsd).toBeCloseTo(1000 * 0.05); // rescued by tier 3
    expect(enriched.priceKind).toBe("POOL_REFERENCE_PRICE");
  });

  it("isolated quoteAmount + STALE SOL/USD reference falls back to tier 3 with STALE reason recorded", () => {
    const normalized = makeNormalized({ quoteAmountIsolated: true });
    const snapshot = market();
    const enriched = enrichSwapEvent(normalized, snapshot, {
      maxMarketStateAgeMs: MAX_AGE_MS,
      nowMs: NOW,
      solUsd: solUsdRef({ observedAtMs: NOW - (SOL_USD_MAX_AGE + 1) }),
      maxSolUsdAgeMs: SOL_USD_MAX_AGE,
    });
    expect(enriched.reasons).toContain("STALE_SOL_USD_REFERENCE");
    expect(enriched.tradeUsd).toBeCloseTo(1000 * 0.05);
  });

  it("isolated quoteAmount + INVALID (zero/negative/NaN) SOL/USD price is rejected, never used", () => {
    const normalized = makeNormalized({ quoteAmountIsolated: true });
    const snapshot = market();
    for (const bad of [0, -5, NaN, Infinity]) {
      const enriched = enrichSwapEvent(normalized, snapshot, {
        maxMarketStateAgeMs: MAX_AGE_MS,
        nowMs: NOW,
        solUsd: solUsdRef({ priceUsd: bad }),
        maxSolUsdAgeMs: SOL_USD_MAX_AGE,
      });
      expect(enriched.reasons).toContain("INVALID_SOL_USD_REFERENCE");
      expect(enriched.tradeUsd).toBeCloseTo(1000 * 0.05); // rescued by tier 3, not corrupted
    }
  });

  it("isolated quoteAmount + fresh SOL/USD but no token-snapshot at all still produces a defensible tradeUsd (tier 2 alone is enough)", () => {
    const normalized = makeNormalized({ quoteAmountIsolated: true });
    const enriched = enrichSwapEvent(normalized, null, {
      maxMarketStateAgeMs: MAX_AGE_MS,
      nowMs: NOW,
      solUsd: solUsdRef(),
      maxSolUsdAgeMs: SOL_USD_MAX_AGE,
    });
    expect(enriched.tradeUsd).toBeCloseTo(1.5 * 150);
    expect(enriched.priceKind).toBe("EXECUTION_PRICE");
  });

  it("stablecoin-quoted swaps never touch SOL/USD logic at all (regression guard, step 16)", () => {
    const normalized = makeNormalized({ inputMint: USDC_MINT, inputAmount: 250, outputAmount: 500, quoteAmountIsolated: true });
    const enriched = enrichSwapEvent(normalized, null, {
      maxMarketStateAgeMs: MAX_AGE_MS,
      nowMs: NOW,
      solUsd: null, // even with a missing/bad reference, must not appear in reasons for stablecoin path
      maxSolUsdAgeMs: SOL_USD_MAX_AGE,
    });
    expect(enriched.tradeUsd).toBe(250);
    expect(enriched.priceKind).toBe("EXECUTION_PRICE");
    expect(enriched.reasons).not.toContain("MISSING_SOL_USD_REFERENCE");
    expect(enriched.enrichmentSource.price).toBe("stablecoin_quote");
  });
});

describe("MarketStateCache", () => {
  function fakeProvider(snapshot: MarketStateSnapshot | null) {
    let calls = 0;
    const provider: MarketStateProvider = {
      async getLatest() {
        calls += 1;
        return snapshot;
      },
    };
    return { provider, getCalls: () => calls };
  }

  it("cache hit avoids duplicate fetch", async () => {
    const { provider, getCalls } = fakeProvider(market());
    const cache = new MarketStateCache(provider, { ttlMs: 10_000, maxEntries: 10 });
    await cache.get(TOKEN_MINT, NOW);
    await cache.get(TOKEN_MINT, NOW + 100);
    expect(getCalls()).toBe(1);
  });

  it("expired cache triggers refresh", async () => {
    const { provider, getCalls } = fakeProvider(market());
    const cache = new MarketStateCache(provider, { ttlMs: 1_000, maxEntries: 10 });
    await cache.get(TOKEN_MINT, NOW);
    await cache.get(TOKEN_MINT, NOW + 2_000);
    expect(getCalls()).toBe(2);
  });

  it("cache stays bounded (maxEntries enforced)", async () => {
    const { provider } = fakeProvider(market());
    const cache = new MarketStateCache(provider, { ttlMs: 60_000, maxEntries: 2 });
    await cache.get("mintA", NOW);
    await cache.get("mintB", NOW);
    await cache.get("mintC", NOW);
    expect(cache.size()).toBeLessThanOrEqual(2);
  });
});
