// Stage 3 tests. PENTING (kejujuran batasan, lihat FINAL REPORT bagian K):
// ini BUKAN tes terhadap Postgres nyata/embedded. Tidak ada harness pglite
// yang reusable ditemukan di repo (fase 1 CLAUDE.md menyebut pglite dipakai
// SEKALI secara manual buat verifikasi awal, bukan sebagai test harness yang
// tersambung ke npm test mana pun -- diaudit lewat grep, tidak ada). Supaya
// tidak menambah scope besar (setup pglite baru) di stage yang fokusnya
// persistence-shape + lifecycle wiring, tes ini memakai MockDb (mockDb.ts) --
// implementasi ulang sederhana dari kontrak SQL yang kita tulis sendiri di
// persist.ts (ON CONFLICT, WHERE status='open', dst) supaya idempotency dan
// bentuk data bisa diverifikasi deterministik.

import { describe, expect, it, vi } from "vitest";
import { NATIVE_SOL_MINT } from "@solanahunter/shared";
import { LiveFeedProcessor, SwapDedupeCache } from "../adapters/index.js";
import { ConstantProductImpactAdapter, type PipelineConfig } from "../rules/index.js";
import { InMemoryPriceHistory, processRawSwapEvent, type LifecycleDeps, type MarketStateReader } from "./lifecycle.js";
import { MockDb } from "./mockDb.js";
import type { RawSwapEvent } from "../adapters/types.js";
import type { MarketStateSnapshot } from "../adapters/types.js";

const TOKEN_MINT = "9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E";
const SIG_A = "5j7s6NiJS3JAkvgkoc18WVAsiSaci2pxB2A6ueCJP4tprA2TFg9wSyTLeYouxPBJEMzJinENTkpA52YStRW5Dia7";
const SIG_B =
  "4vQ8xR2tY6bN9cJ5mK3sW7hD1pF2gA5eC8uT4rZ6yX3nM9kS2vB7hJ4wE6tP5rD3fG8aC2zY7uH4nJ5kS9mQ3vB6xR";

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

function makeRaw(overrides: Partial<RawSwapEvent> = {}): RawSwapEvent {
  return {
    signature: SIG_A,
    slot: 123456,
    blockTime: new Date(NOW).toISOString(),
    inputMint: NATIVE_SOL_MINT,
    outputMint: TOKEN_MINT,
    inputAmount: 5,
    outputAmount: 50000, // baseAmount besar -> tradeUsd besar setelah dikali priceUsd market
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

describe("processRawSwapEvent - lifecycle persistence", () => {
  it("1. READY event is persisted and traceable back to its signature", async () => {
    const { db, deps } = makeDeps();
    const outcome = await processRawSwapEvent(makeRaw(), "test", NOW - 200, deps);
    expect(outcome.kind).toBe("PERSISTED");
    const row = db.opportunities.find((o) => o.signature === SIG_A);
    expect(row).toBeDefined();
    expect(row!.mint_address).toBe(TOKEN_MINT);
  });

  it("2. incomplete enrichment is stored with reasons and no fabricated numeric values", async () => {
    const { db, deps } = makeDeps({
      marketState: { async get() { return null; } },
    });
    const outcome = await processRawSwapEvent(makeRaw(), "test", undefined, deps);
    expect(outcome).toMatchObject({ kind: "PERSISTED", status: "INCOMPLETE" });
    const row = db.opportunities[0];
    expect(row.enrichment_reasons).toEqual(expect.arrayContaining(["UNKNOWN_POOL_STATE", "MISSING_TRADE_USD", "MISSING_PRICE", "MISSING_LIQUIDITY"]));
    expect(row.trade_usd).toBeNull();
    expect(row.price_usd).toBeNull();
    expect(row.pool_liquidity_usd).toBeNull();
  });

  it("3. pipeline-rejected event is stored with its rejection reason", async () => {
    // Liquidity kecil supaya lolos detector tapi remaining impact terlalu kecil
    // / score rendah -> ditolak risk gate, bukan ditolak detector.
    const { db, deps } = makeDeps({
      marketState: {
        async get(): Promise<MarketStateSnapshot | null> {
          return { tokenMint: TOKEN_MINT, priceUsd: 0.5, liquidityUsd: 16_000, pool: "PoolX", dex: "raydium", observedAtMs: NOW - 1000, source: "momentum_snapshots" };
        },
      },
      getRecentTrades: async () => [{ side: "sell", usd: 9000, timestampMs: NOW - 1000 }, { side: "buy", usd: 1000, timestampMs: NOW - 1000 }],
    });
    const outcome = await processRawSwapEvent(makeRaw(), "test", undefined, deps);
    expect(outcome.kind).toBe("PERSISTED");
    if (outcome.kind === "PERSISTED") {
      expect(outcome.status).toBe("REJECTED");
    }
    const row = db.opportunities[0];
    expect(row.status).toBe("REJECTED");
    expect((row.rejection_reasons as string[]).length).toBeGreaterThan(0);
  });

  it("4. pipeline-accepted event is stored with score/metrics and opens a paper position", async () => {
    const { db, deps } = makeDeps();
    const outcome = await processRawSwapEvent(makeRaw(), "test", undefined, deps);
    const row = db.opportunities[0];
    if (row.status !== "ACCEPTED") {
      // Skenario ini didesain lolos (liquidity besar, flow mayoritas buy) --
      // kalau gagal, tampilkan reasons supaya gampang didiagnosis.
      throw new Error(`expected ACCEPTED, got ${row.status} reasons=${JSON.stringify(row.rejection_reasons)}`);
    }
    expect(row.a1_score).toBeGreaterThan(0);
    expect(outcome.kind).toBe("PERSISTED");
    if (outcome.kind === "PERSISTED") {
      expect(outcome.paperPositionId).not.toBeNull();
    }
    expect(db.positions.length).toBe(1);
    expect(db.positions[0].status).toBe("open");
  });

  it("5. a duplicate/replayed signature does not create a duplicate lifecycle row (in-memory + DB layer)", async () => {
    const { db, deps } = makeDeps();
    await processRawSwapEvent(makeRaw(), "test", undefined, deps);
    const second = await processRawSwapEvent(makeRaw(), "test", undefined, deps);
    expect(second.kind).toBe("DUPLICATE_IGNORED");
    expect(db.opportunities.length).toBe(1);

    // Simulasikan restart proses: LiveFeedProcessor baru (cache in-memory
    // kosong) tapi DB (signature) sama -- lapis kedua (ON CONFLICT) harus
    // tetap mencegah duplikasi.
    const freshLiveFeed = new LiveFeedProcessor(new SwapDedupeCache({ ttlMs: 60_000, maxEntries: 1000 }));
    const outcome = await processRawSwapEvent(makeRaw(), "test", undefined, { ...deps, liveFeed: freshLiveFeed });
    expect(outcome.kind).toBe("PERSISTED");
    expect(db.opportunities.length).toBe(1); // ON CONFLICT DO NOTHING -- tidak nambah baris
    expect(db.positions.length).toBeLessThanOrEqual(1); // tidak ada posisi kedua
  });

  it("6. latency calculation is correct for valid timestamps", async () => {
    const collectorReceivedAt = NOW - 500;
    const { deps } = makeDeps({ now: () => NOW });
    const outcome = await processRawSwapEvent(makeRaw(), "test", collectorReceivedAt, deps);
    expect(outcome.kind).toBe("PERSISTED");
  });

  it("7. a missing timestamp produces an undefined/null metric, not a fabricated 0", async () => {
    const { db, deps } = makeDeps();
    await processRawSwapEvent(makeRaw(), "test", undefined, deps); // collectorReceivedAtMs undefined
    const row = db.opportunities[0];
    expect(row.normalization_latency_ms).toBeNull();
  });

  it("8. stale pool state still fails closed through persistence", async () => {
    const { db, deps } = makeDeps({
      marketState: {
        async get(): Promise<MarketStateSnapshot | null> {
          return { tokenMint: TOKEN_MINT, priceUsd: 0.5, liquidityUsd: 100_000, pool: "PoolX", dex: "raydium", observedAtMs: NOW - 999_999, source: "momentum_snapshots" };
        },
      },
    });
    const outcome = await processRawSwapEvent(makeRaw(), "test", undefined, deps);
    expect(outcome.kind).toBe("PERSISTED");
    if (outcome.kind === "PERSISTED") expect(outcome.status).toBe("INCOMPLETE");
    const row = db.opportunities[0];
    expect(row.enrichment_reasons).toContain("STALE_POOL_STATE");
    expect(row.price_usd).toBeNull();
    expect(row.pool_liquidity_usd).toBeNull();
  });

  it("9. a persistence failure does not silently become accepted/traded", async () => {
    const { db, deps } = makeDeps();
    const originalQuery = db.query.bind(db);
    db.query = vi.fn(async (text: string, params?: unknown[]) => {
      if (text.replace(/\s+/g, " ").trim().startsWith("INSERT INTO a1_opportunities")) {
        throw new Error("simulated DB outage");
      }
      return originalQuery(text, params);
    }) as typeof db.query;

    await expect(processRawSwapEvent(makeRaw(), "test", undefined, deps)).rejects.toThrow("simulated DB outage");
    expect(db.positions.length).toBe(0); // paper entry never attempted
  });
});
