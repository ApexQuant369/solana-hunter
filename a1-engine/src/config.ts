import { config as loadEnv } from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
loadEnv({ path: resolve(__dirname, "../../.env") });

function envFloat(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function envBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return raw === "1" || raw.toLowerCase() === "true";
}

// Semua angka di sini adalah DEFAULT konservatif untuk paper trading. Nilai final
// yang dipakai runtime worker HARUS datang dari tabel `parameters` (lihat
// db/seed/0009_a1_engine_parameters.sql) supaya tercatat di parameter_log kalau
// diubah lewat UI/API -- konstanta di sini cuma fallback kalau baris parameter
// belum ada (mis. sebelum migration/seed dijalankan). Rule murni (src/rules/*)
// TIDAK mengandung angka ajaib -- semua threshold masuk lewat parameter fungsi.
export const config = {
  databaseUrl: process.env.DATABASE_URL ?? "",

  // Stage 6A: isolated shadow-observation runtime. OFF by default -- when
  // false, nothing in shadowDb.ts/session.ts/counters.ts is ever invoked and
  // behavior is byte-for-byte identical to before Stage 6A. See
  // a1-engine/src/worker/shadowDb.ts for the fail-closed gate this feeds.
  shadowMode: envBool("A1_SHADOW_MODE", false),
  shadowDatabaseUrl: process.env.A1_SHADOW_DATABASE_URL,

  // Master switch. false = engine ini tidak melakukan apa pun: tidak subscribe,
  // tidak scoring, tidak membuka posisi paper. Semua service lain (engine,
  // simulator, collector, api, dashboard fase 0-6) berjalan persis seperti
  // sebelum A1 ada.
  enabled: envBool("A1_ENGINE_ENABLED", false),

  // Stage 4: sumber raw event. "wallet_events" (default, KONSERVATIF) = jalur
  // lama Stage 3 -- polling wallet_events, cuma melihat smart_wallets, sudah
  // terverifikasi jalan end-to-end. "broad" = jalur baru Stage 4 -- polling
  // raw_swap_events (diisi collector broadSwapSubscriber.ts, swap dari SIAPA
  // SAJA). Default dipertahankan ke "wallet_events" supaya perilaku yang sudah
  // diverifikasi Stage 3 tidak berubah tanpa operator secara sadar pindah ke
  // "broad" lewat env var ini.
  feedSource: (process.env.A1_FEED_SOURCE === "broad" ? "broad" : "wallet_events") as "wallet_events" | "broad",

  // 1. Candidate detector
  minTradeUsd: envFloat("A1_MIN_TRADE_USD", 2000),
  minLiquidityUsd: envFloat("A1_MIN_LIQUIDITY_USD", 15000),
  minTradeLiquidityRatio: envFloat("A1_MIN_TRADE_LIQUIDITY_RATIO", 0.02),

  // 3. Order-flow pressure window
  flowWindowMs: envFloat("A1_FLOW_WINDOW_MS", 30_000),

  // 4. Late-entry / chase protection
  maxAlreadyMovedPct: envFloat("A1_MAX_ALREADY_MOVED_PCT", 3),
  minRemainingImpactPct: envFloat("A1_MIN_REMAINING_IMPACT_PCT", 0.3),
  rejectLateEntry: envBool("A1_REJECT_LATE_ENTRY", true),

  // 5. Latency model
  maxPipelineLatencyMs: envFloat("A1_MAX_PIPELINE_LATENCY_MS", 800),
  estimatedExecutionLatencyMs: envFloat("A1_ESTIMATED_EXECUTION_LATENCY_MS", 1500),
  latencyPenaltyPctPerSecond: envFloat("A1_LATENCY_PENALTY_PCT_PER_SECOND", 0.15),

  // 6. All-in cost model
  dexFeePct: envFloat("A1_DEX_FEE_PCT", 0.3),
  networkCostPct: envFloat("A1_NETWORK_COST_PCT", 0.05),
  safetyBufferPct: envFloat("A1_SAFETY_BUFFER_PCT", 0.5),

  // 7. Score weights (harus totalnya masuk akal tapi tidak divalidasi keras --
  // operator yang bertanggung jawab lewat parameter_log).
  weightSizeImpact: envFloat("A1_WEIGHT_SIZE_IMPACT", 25),
  weightFlow: envFloat("A1_WEIGHT_FLOW", 25),
  weightFreshness: envFloat("A1_WEIGHT_FRESHNESS", 20),
  weightRemainingEdge: envFloat("A1_WEIGHT_REMAINING_EDGE", 15),
  weightSellPressurePenalty: envFloat("A1_WEIGHT_SELL_PRESSURE_PENALTY", 15),
  weightLatencyPenalty: envFloat("A1_WEIGHT_LATENCY_PENALTY", 10),
  weightCostPenalty: envFloat("A1_WEIGHT_COST_PENALTY", 10),

  // 8. Risk gate
  minA1Score: envFloat("A1_MIN_SCORE", 65),
  minNetEdgePct: envFloat("A1_MIN_NET_EDGE_PCT", 1.5),
  minBuyPressure: envFloat("A1_MIN_BUY_PRESSURE", 0.55),
  poolStateMaxAgeMs: envFloat("A1_POOL_STATE_MAX_AGE_MS", 5_000),
  duplicateSignalWindowMs: envFloat("A1_DUPLICATE_SIGNAL_WINDOW_MS", 60_000),

  // 10. Exit engine
  microTpPct: envFloat("A1_MICRO_TP_PCT", 4),
  maxHoldMs: envFloat("A1_MAX_HOLD_MS", 120_000),
  flowReversalThreshold: envFloat("A1_FLOW_REVERSAL_THRESHOLD", 0.4),
  maxAdverseMovePct: envFloat("A1_MAX_ADVERSE_MOVE_PCT", -3),

  // Worker
  pollIntervalMs: envFloat("A1_POLL_INTERVAL_MS", 2_000),

  // Stage 2 -- enrichment (adapters/enrich.ts, adapters/marketState.ts). Dipakai
  // buat menolak snapshot pasar yang terlalu basi SEBELUM event masuk risk gate
  // (riskGate.ts sendiri juga re-cek staleness lewat poolStateMaxAgeMs di atas --
  // dua-duanya sengaja dibiarkan terpisah: enrichment menolak lebih awal supaya
  // tidak buang kerja skor untuk data yang sudah pasti bakal ditolak, default
  // sama dengan poolStateMaxAgeMs supaya tidak ada kejutan perilaku).
  maxMarketStateAgeMs: envFloat("A1_MAX_MARKET_STATE_AGE_MS", 5_000),
  // Cache market-state in-memory (adapters/marketState.ts MarketStateCache) --
  // TTL pendek karena momentum_snapshots di-refresh tiap 10s (lihat
  // collector/src/snapshot/momentumWorker.ts), jadi cache lebih lama dari itu
  // cuma bikin data makin basi tanpa untung performa berarti.
  marketStateCacheTtlMs: envFloat("A1_MARKET_STATE_CACHE_TTL_MS", 3_000),
  marketStateCacheMaxEntries: envFloat("A1_MARKET_STATE_CACHE_MAX_ENTRIES", 2_000),

  // Stage 5B -- SOL/USD reference (adapters/solUsd.ts), written by collector's
  // momentumWorker.ts tickSolUsd() every ~10s (same cadence as
  // momentum_snapshots). NOT reused unmodified from maxMarketStateAgeMs
  // (5_000ms): that value was tuned for a 10s source too but leaves almost no
  // margin (a single slow/missed poll cycle already exceeds it). SOL/USD sits
  // on the hot path of every single non-stablecoin trade's tradeUsd -- being
  // needlessly strict here would silently demote most SOL-quoted swaps back
  // to the lower-fidelity token-snapshot fallback. 25_000ms tolerates roughly
  // two full missed/slow ~10s poll cycles before treating the reference as
  // stale, while still catching a genuinely dead/stalled worker well before
  // it becomes minutes-old.
  solUsdMaxAgeMs: envFloat("SOL_USD_MAX_AGE_MS", 25_000),
  // Cache TTL for the single global SOL/USD reference (adapters/solUsd.ts
  // SolUsdCache) -- short relative to the ~10s source cadence, same reasoning
  // as marketStateCacheTtlMs, so a burst of swaps in the same tick reuses one
  // Postgres read instead of one per swap.
  solUsdCacheTtlMs: envFloat("A1_SOL_USD_CACHE_TTL_MS", 3_000),
};
