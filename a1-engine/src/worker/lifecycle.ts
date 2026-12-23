// Stage 3: orkestrasi I/O yang menghubungkan Stage 1 (normalize/dedupe) + Stage
// 2 (enrich) + rules/pipeline.ts (keputusan) + persistence (persist.ts) +
// structured log (log.ts). Ini SATU-SATUNYA tempat efek samping (DB, log)
// terjadi untuk satu event masuk -- rules/ dan adapters/ tetap fungsi murni,
// tidak disentuh. Dipanggil oleh worker/index.ts per raw event.
//
// PAPER-ONLY: fungsi ini tidak pernah menandatangani/mengirim transaksi. Satu
// hasil "ACCEPTED" hanya berarti satu baris a1_positions status='open' dibuat
// (virtual), persis seperti simulator fase 4.

import {
  LiveFeedProcessor,
  enrichSwapEvent,
  toA1EngineInput,
  type EnrichedSwapEvent,
  type MarketStateSnapshot,
  type RawSwapEvent,
} from "../adapters/index.js";
import type { SolUsdReference } from "../adapters/solUsd.js";
import { ConstantProductImpactAdapter, runA1Pipeline, type FlowWindowTrade, type PipelineConfig } from "../rules/index.js";
import { logA1Detected, logA1PaperEntry, logA1Rejected, logA1Scored } from "../log.js";
import {
  getLastCandidateTimestampMs,
  insertLifecycleRecord,
  insertPaperEntry,
  isTransactional,
  updateLifecycleLatency,
  type LifecycleRecord,
  type LifecycleStatus,
  type PaperEntryInput,
  type Queryable,
} from "./persist.js";
import type { ShadowCounterTracker } from "./counters.js";

export interface PriceHistoryTracker {
  get(mintAddress: string): { priceUsd: number; atMs: number } | undefined;
  set(mintAddress: string, priceUsd: number, atMs: number): void;
}

/** In-memory, bounded seperti MarketStateCache/SwapDedupeCache -- referensi
 * harga "sebelum trade ini" dipakai chaseProtection utk alreadyMovedPct.
 * Kalau belum pernah ada observasi utk mint ini, alreadyMovedPct = 0 (bukan
 * ditebak -- ini benar-benar observasi pertama, tidak ada baseline). */
export class InMemoryPriceHistory implements PriceHistoryTracker {
  private readonly entries = new Map<string, { priceUsd: number; atMs: number }>();
  constructor(private readonly maxEntries = 5000) {}

  get(mintAddress: string) {
    return this.entries.get(mintAddress);
  }

  set(mintAddress: string, priceUsd: number, atMs: number): void {
    this.entries.set(mintAddress, { priceUsd, atMs });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}

export interface MarketStateReader {
  get(tokenMint: string, nowMs: number): Promise<MarketStateSnapshot | null>;
}

/** Stage 5B: single global SOL/USD reference reader -- NOT per-mint (unlike
 * MarketStateReader). Implemented by adapters/solUsd.ts SolUsdCache, which
 * itself never calls DexScreener (only reads Postgres, TTL-coalesced). */
export interface SolUsdReader {
  get(nowMs: number): Promise<SolUsdReference | null>;
}

export interface LifecycleDeps {
  db: Queryable;
  liveFeed: LiveFeedProcessor;
  marketState: MarketStateReader;
  priceHistory: PriceHistoryTracker;
  getRecentTrades: (mintAddress: string, nowMs: number, windowMs: number) => Promise<FlowWindowTrade[]>;
  impactAdapter: ConstantProductImpactAdapter;
  pipelineConfig: PipelineConfig;
  maxMarketStateAgeMs: number;
  flowWindowMs: number;
  now?: () => number;
  /** Optional so existing callers/tests (wallet_events path, mockDb-based
   * tests) keep working unmodified -- when absent, enrich.ts treats SOL/USD as
   * MISSING and falls back to the existing tier-3 token-snapshot estimate
   * exactly as before Stage 5B. */
  solUsd?: SolUsdReader;
  maxSolUsdAgeMs?: number;
  /** Stage 6A: both optional so every existing caller/test (non-shadow path)
   * is completely unaffected -- when absent, no shadow_session_id is ever
   * written and no counter is ever incremented. See worker/counters.ts for
   * the exact contract of each counter and worker/index.ts for wiring. */
  shadowSessionId?: string;
  shadowCounters?: ShadowCounterTracker;
}

export type LifecycleOutcome =
  | { kind: "DUPLICATE_IGNORED" }
  | { kind: "NORMALIZE_FAILED_UNTRACEABLE"; reason: string }
  | { kind: "PERSISTED"; status: LifecycleStatus; opportunityId: number | null; paperPositionId?: number | null };

function toIsoOrUndefined(ms: number | undefined): number | undefined {
  return ms;
}

export async function processRawSwapEvent(
  raw: RawSwapEvent,
  source: string,
  collectorReceivedAtMs: number | undefined,
  deps: LifecycleDeps,
): Promise<LifecycleOutcome> {
  const now = deps.now ?? Date.now;
  const observeMs = now();

  const liveFeedResult = deps.liveFeed.process(raw, { source, nowMs: observeMs });
  if (!liveFeedResult.event) {
    if (liveFeedResult.reason === "DUPLICATE") {
      // Counter contract (STEP 13): `duplicates` increments here -- the
      // in-process dedupe layer (adapters/dedupe.ts, via LiveFeedProcessor)
      // rejecting a signature it has already seen this run. The DB-level
      // ON CONFLICT (signature) in persist.ts is a second idempotency layer
      // (cross-restart) but is NOT counted here (it never reaches this
      // function as a distinguishable "duplicate" outcome -- see STEP 18).
      deps.shadowCounters?.increment("duplicates");
      // Lapis 1 idempotency (in-memory, lihat adapters/dedupe.ts) sudah cukup
      // di sini -- signature ini sudah pernah diproses di proses yang sama,
      // tidak perlu round-trip DB. Lapis 2 (ON CONFLICT signature) di
      // persist.ts menjaga replay lintas-restart.
      return { kind: "DUPLICATE_IGNORED" };
    }
    // MALFORMED/MISSING_SIGNATURE/INVALID_MINT/NOT_A_SWAP/AMBIGUOUS_QUOTE:
    // event ini TIDAK PERNAH menjadi NormalizedSwapEvent, jadi tidak ada
    // mint_address yang bisa dipercaya untuk baris a1_opportunities (kolom
    // NOT NULL) -- membuatnya akan berarti menebak/mengosongkan mint asli.
    // "Tidak pernah didiamkan" dipenuhi lewat counter LiveFeedProcessor
    // (getCounters()) + log ini, bukan lewat baris DB yang datanya sendiri
    // tidak bisa dipercaya. Didokumentasikan sebagai batasan di FINAL REPORT.
    console.warn("[a1-engine] event gagal normalize, tidak dipersist (tidak ada mint terpercaya)", {
      reason: liveFeedResult.reason,
      source,
    });
    return { kind: "NORMALIZE_FAILED_UNTRACEABLE", reason: liveFeedResult.reason ?? "UNKNOWN" };
  }

  const normalized = liveFeedResult.event;
  const normalizedAtMs = observeMs;
  // Counter contract: `normalizedSwaps` increments once normalization
  // succeeded (a NormalizedSwapEvent exists) -- independent of what happens
  // to it afterwards (enrichment/pipeline outcome is counted separately).
  deps.shadowCounters?.increment("normalizedSwaps");

  const enrichmentStartedAtMs = now();
  const market = await deps.marketState.get(normalized.tokenMint, enrichmentStartedAtMs);
  const solUsd = deps.solUsd ? await deps.solUsd.get(enrichmentStartedAtMs) : null;
  const enrichCompletedNow = now();
  const enriched: EnrichedSwapEvent = enrichSwapEvent(normalized, market, {
    maxMarketStateAgeMs: deps.maxMarketStateAgeMs,
    nowMs: enrichCompletedNow,
    collectorReceivedAt: toIsoOrUndefined(collectorReceivedAtMs),
    normalizedAt: normalizedAtMs,
    enrichmentStartedAt: enrichmentStartedAtMs,
    solUsd,
    maxSolUsdAgeMs: deps.maxSolUsdAgeMs,
  });

  const priorPrice = deps.priceHistory.get(normalized.tokenMint);
  if (enriched.priceUsd !== undefined) {
    deps.priceHistory.set(normalized.tokenMint, enriched.priceUsd, enrichCompletedNow);
  }

  const engineInput = toA1EngineInput(enriched);

  const baseRecord: Omit<LifecycleRecord, "status" | "enrichmentReasons" | "rejectionReasons"> = {
    signature: normalized.signature,
    mintAddress: normalized.tokenMint,
    side: normalized.side,
    baseAmount: normalized.baseAmount,
    quoteAmount: normalized.quoteAmount,
    tradeUsd: enriched.tradeUsd,
    priceUsd: enriched.priceUsd,
    priceKind: enriched.priceKind,
    poolLiquidityUsd: enriched.liquidityUsd,
    dex: enriched.dex,
    poolAddress: enriched.pool,
    confidence: enriched.confidence,
    enrichmentSource: enriched.enrichmentSource as Record<string, unknown>,
    marketStateAgeMs: enriched.marketStateAgeMs,
    slot: normalized.slot >= 0 ? normalized.slot : undefined,
    observedAtMs: normalized.observedAt,
    collectorReceivedAtMs,
    normalizedAtMs,
    enrichmentStartedAtMs,
    enrichmentCompletedAtMs: enrichCompletedNow,
    normalizationLatencyMs: enriched.normalizationLatencyMs,
    enrichmentLatencyMs: enriched.enrichmentLatencyMs,
  };

  const persistStartedAtMs = now();

  if (engineInput.status === "INCOMPLETE") {
    deps.shadowCounters?.increment("enrichmentIncomplete");
    const record: LifecycleRecord = {
      ...baseRecord,
      status: "INCOMPLETE",
      enrichmentReasons: engineInput.reasons,
      rejectionReasons: [],
      shadowSessionId: deps.shadowSessionId,
    };
    const outcome = await persistAndTimeLatency(deps.db, record, persistStartedAtMs, collectorReceivedAtMs, normalizedAtMs, now);
    return { kind: "PERSISTED", status: "INCOMPLETE", opportunityId: outcome.id };
  }
  // Counter contract: `enrichmentReady` = enrichment status reached READY
  // (i.e. NOT "INCOMPLETE" -- the only two values toA1EngineInput() emits,
  // see adapters/enrich.ts) -- checked exactly once, past the branch above.
  deps.shadowCounters?.increment("enrichmentReady");

  // status READY -- jalankan pipeline keputusan (fungsi murni, tidak diubah).
  const trade = engineInput.trade!;
  const pool = engineInput.pool!;
  const referencePriceUsd = priorPrice?.priceUsd ?? pool.priceUsd;
  const recentTrades = await deps.getRecentTrades(normalized.tokenMint, enrichCompletedNow, deps.flowWindowMs);
  const lastSignalTimestampMs = await getLastCandidateTimestampMs(deps.db, normalized.tokenMint);

  const pipelineStartedAtMs = now();
  const measuredPipelineLatencyMs = Math.max(0, pipelineStartedAtMs - normalized.observedAt);

  const result = runA1Pipeline(
    {
      trade,
      pool,
      referencePriceUsd,
      recentTrades,
      measuredPipelineLatencyMs,
      nowMs: pipelineStartedAtMs,
      lastSignalTimestampMs,
      impactAdapter: deps.impactAdapter,
    },
    deps.pipelineConfig,
  );
  const pipelineCompletedAtMs = now();

  if (!result.candidateDetected) {
    const record: LifecycleRecord = {
      ...baseRecord,
      status: "NOT_CANDIDATE",
      enrichmentReasons: [],
      rejectionReasons: [],
      pipelineStartedAtMs,
      pipelineCompletedAtMs,
      shadowSessionId: deps.shadowSessionId,
    };
    const outcome = await persistAndTimeLatency(deps.db, record, persistStartedAtMs, collectorReceivedAtMs, normalizedAtMs, now);
    return { kind: "PERSISTED", status: "NOT_CANDIDATE", opportunityId: outcome.id };
  }

  const estimatedImpactPct = deps.impactAdapter.estimate(
    pool,
    trade.tradeUsd,
    pipelineStartedAtMs,
    deps.pipelineConfig.poolStateMaxAgeMs,
  ).estimatedImpactPct;
  const tradeToLiquidityRatio = trade.tradeUsd / pool.liquidityUsd;

  const correlation = { signature: normalized.signature, mintAddress: normalized.tokenMint };
  logA1Detected({ ...correlation, tradeUsd: trade.tradeUsd, poolLiquidityUsd: pool.liquidityUsd, tradeToLiquidityRatio });

  const status: LifecycleStatus = result.passed ? "ACCEPTED" : "REJECTED";
  // Counter contract: a1Accepted/a1Rejected mirror exactly this ACCEPTED/
  // REJECTED status (result.passed from rules/pipeline.ts) -- the same
  // decision lifecycle.ts already persists as `status`, not a separately
  // invented definition.
  deps.shadowCounters?.increment(result.passed ? "a1Accepted" : "a1Rejected");
  if (result.passed) {
    logA1Scored({
      ...correlation,
      score: result.score,
      netEdgePct: result.netEdgePct,
      buyPressure: result.buyPressure,
      remainingImpactPct: result.remainingImpactPct,
    });
  } else {
    logA1Rejected({ ...correlation, reasons: result.reasons, score: result.score, netEdgePct: result.netEdgePct });
  }

  const record: LifecycleRecord = {
    ...baseRecord,
    status,
    enrichmentReasons: [],
    rejectionReasons: result.reasons,
    tradeToLiquidityRatio,
    estimatedImpactPct,
    buyPressure: result.buyPressure,
    alreadyMovedPct: result.alreadyMovedPct,
    remainingImpactPct: result.remainingImpactPct,
    measuredPipelineLatencyMs: result.pipelineLatencyMs,
    a1Score: result.score,
    expectedNetEdgePct: result.netEdgePct,
    passed: result.passed,
    pipelineStartedAtMs,
    pipelineCompletedAtMs,
    decisionSnapshot: result as unknown as Record<string, unknown>,
    shadowSessionId: deps.shadowSessionId,
  };

  if (status !== "ACCEPTED") {
    const outcome = await persistAndTimeLatency(deps.db, record, persistStartedAtMs, collectorReceivedAtMs, normalizedAtMs, now);
    return { kind: "PERSISTED", status, opportunityId: outcome.id };
  }

  // ACCEPTED: insert opportunity + insert paper position harus atomik --
  // kalau insert posisi gagal setelah opportunity ke-insert, tidak boleh
  // tersisa baris ACCEPTED tanpa posisi paper (lifecycle setengah-tertulis,
  // lihat STEP 12 FINAL REPORT). `db.withTransaction` (real Postgres, lihat
  // worker/db.ts) checkout satu client & BEGIN/COMMIT/ROLLBACK; kalau `deps.db`
  // tidak mendukungnya (MockDb di test), fallback ke jalur sekuensial lama
  // supaya 68 test lama yang sudah ada tidak berubah perilakunya.
  const paperInput: Omit<PaperEntryInput, "opportunityId"> = {
    mintAddress: normalized.tokenMint,
    entryPrice: pool.priceUsd,
    a1Score: result.score,
    buyPressureAtEntry: result.buyPressure,
    pipelineLatencyMs: result.pipelineLatencyMs,
    predictedImpactPct: estimatedImpactPct,
  };

  const runAccepted = async (client: Queryable): Promise<{ id: number | null; paperPositionId: number | null | undefined }> => {
    const outcome = await persistAndTimeLatency(client, record, persistStartedAtMs, collectorReceivedAtMs, normalizedAtMs, now);
    let paperPositionId: number | null | undefined;
    if (outcome.id !== null) {
      const entry = await insertPaperEntry(client, { opportunityId: outcome.id, ...paperInput });
      paperPositionId = entry.id;
      if (entry.inserted) {
        // Counter contract: `paperEntries` increments only after the paper
        // position row is CONFIRMED persisted (entry.inserted), not merely
        // after the ACCEPTED decision (that's a1Accepted, above) -- an
        // idempotent no-op re-insert (already-open position) must not
        // double count.
        deps.shadowCounters?.increment("paperEntries");
        logA1PaperEntry({
          ...correlation,
          opportunityId: outcome.id,
          positionId: entry.id,
          entryPrice: pool.priceUsd,
          score: result.score,
        });
      }
    }
    return { id: outcome.id, paperPositionId };
  };

  const { id, paperPositionId } = isTransactional(deps.db) ? await deps.db.withTransaction(runAccepted) : await runAccepted(deps.db);

  return { kind: "PERSISTED", status, opportunityId: id, paperPositionId };
}

async function persistAndTimeLatency(
  db: Queryable,
  record: LifecycleRecord,
  persistStartedAtMs: number,
  collectorReceivedAtMs: number | undefined,
  normalizedAtMs: number,
  now: () => number,
): Promise<{ id: number | null }> {
  const outcome = await insertLifecycleRecord(db, record, persistStartedAtMs);
  const persistCompletedAtMs = now();
  const persistenceLatencyMs = Math.max(0, persistCompletedAtMs - persistStartedAtMs);

  const anchorMs = collectorReceivedAtMs ?? normalizedAtMs;
  let totalLatencyMs: number | null = null;
  const rawTotal = persistCompletedAtMs - anchorMs;
  if (rawTotal < 0) {
    // Clock skew antara proses/DB -- tidak pernah dipaksa jadi angka valid.
    console.warn("[a1-engine] latency negatif terdeteksi (kemungkinan clock skew) -- total_latency_ms diset null", {
      signature: record.signature,
      rawTotal,
    });
  } else {
    totalLatencyMs = rawTotal;
  }

  if (outcome.id !== null) {
    await updateLifecycleLatency(db, outcome.id, { persistenceLatencyMs, totalLatencyMs });
  }
  return { id: outcome.id };
}
