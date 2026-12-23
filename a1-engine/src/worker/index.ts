// Worker I/O A1 -- terpisah dari rules/ (fungsi murni). Kalau A1_ENGINE_ENABLED
// bukan true, worker ini keluar segera tanpa membuka koneksi DB, tanpa subscribe
// apa pun: SEMUA service lain (collector/engine/simulator/api/dashboard fase 0-6)
// tetap berjalan persis seperti sebelum A1 ada.
//
// Stage 3 wiring (paper-only, minimal): sumber raw event yang dipakai adalah
// polling tabel `wallet_events` (sudah diisi collector fase 2 Subscriber B) --
// BUKAN subscriber market-wide baru, dan BUKAN perubahan apa pun ke collector/.
// Ini konsisten dengan batasan Stage 2 (feed cuma melihat wallet yang dilacak)
// dan dengan pola polling yang sudah dipakai engine/simulator (poll DB tiap N
// detik) -- lihat FINAL REPORT bagian G/O untuk batasan yang masih ada.

import { config } from "../config.js";
import { pool, txDb, createShadowPool, wrapTxDb } from "./db.js";
import { evaluateShadowGate } from "./shadowDb.js";
import { startShadowSession, completeShadowSession, failShadowSession } from "./session.js";
import { ShadowCounterTracker } from "./counters.js";
import { SwapDedupeCache, LiveFeedProcessor, fromCollectorWalletTrade, fromCollectorBroadSwapRow } from "../adapters/index.js";
import { MarketStateCache, PgMarketStateProvider } from "../adapters/marketState.js";
import { SolUsdCache, PgSolUsdProvider } from "../adapters/solUsd.js";
import { ConstantProductImpactAdapter, type PipelineConfig } from "../rules/index.js";
import { InMemoryPriceHistory, processRawSwapEvent, type LifecycleDeps } from "./lifecycle.js";
import { runExitPollCycle } from "./exitPoller.js";
import { getRecentWalletTrades, getRawSwapEventsSince, getMaxRawSwapEventId, loadA1Parameters } from "./persist.js";

function buildPipelineConfig(overrides: Record<string, number>): PipelineConfig {
  const p = (key: string, fallback: number): number => overrides[key] ?? fallback;
  return {
    detector: {
      minTradeUsd: p("a1_min_trade_usd", config.minTradeUsd),
      minLiquidityUsd: p("a1_min_liquidity_usd", config.minLiquidityUsd),
      minTradeLiquidityRatio: p("a1_min_trade_liquidity_ratio", config.minTradeLiquidityRatio),
    },
    chase: {
      maxAlreadyMovedPct: p("a1_max_already_moved_pct", config.maxAlreadyMovedPct),
      minRemainingImpactPct: p("a1_min_remaining_impact_pct", config.minRemainingImpactPct),
      rejectLateEntry: config.rejectLateEntry,
    },
    latencyPenaltyPctPerSecond: p("a1_latency_penalty_pct_per_second", config.latencyPenaltyPctPerSecond),
    estimatedExecutionLatencyMs: p("a1_estimated_execution_latency_ms", config.estimatedExecutionLatencyMs),
    dexFeePct: p("a1_dex_fee_pct", config.dexFeePct),
    networkCostPct: p("a1_network_cost_pct", config.networkCostPct),
    safetyBufferPct: p("a1_safety_buffer_pct", config.safetyBufferPct),
    weights: {
      weightSizeImpact: p("a1_weight_size_impact", config.weightSizeImpact),
      weightFlow: p("a1_weight_flow", config.weightFlow),
      weightFreshness: p("a1_weight_freshness", config.weightFreshness),
      weightRemainingEdge: p("a1_weight_remaining_edge", config.weightRemainingEdge),
      weightSellPressurePenalty: p("a1_weight_sell_pressure_penalty", config.weightSellPressurePenalty),
      weightLatencyPenalty: p("a1_weight_latency_penalty", config.weightLatencyPenalty),
      weightCostPenalty: p("a1_weight_cost_penalty", config.weightCostPenalty),
    },
    minA1Score: p("a1_min_score", config.minA1Score),
    minNetEdgePct: p("a1_min_net_edge_pct", config.minNetEdgePct),
    minRemainingImpactPct: p("a1_min_remaining_impact_pct", config.minRemainingImpactPct),
    minBuyPressure: p("a1_min_buy_pressure", config.minBuyPressure),
    maxPipelineLatencyMs: p("a1_max_pipeline_latency_ms", config.maxPipelineLatencyMs),
    minLiquidityUsd: p("a1_min_liquidity_usd", config.minLiquidityUsd),
    poolStateMaxAgeMs: p("a1_pool_state_max_age_ms", config.poolStateMaxAgeMs),
    duplicateSignalWindowMs: p("a1_duplicate_signal_window_ms", config.duplicateSignalWindowMs),
  };
}

interface WalletEventRow {
  id: number;
  wallet_address: string;
  token_mint: string;
  side: "buy" | "sell";
  amount_sol: number;
  amount_token: number;
  tx_signature: string;
  block_time: Date;
}

async function main(): Promise<void> {
  if (!config.enabled) {
    console.log("[a1-engine] A1_ENGINE_ENABLED=false — worker tidak melakukan apa pun (perilaku lama dipertahankan).");
    return;
  }

  console.log(
    `[a1-engine] enabled=true — paper-only, wiring persistence aktif (sumber event: ${config.feedSource === "broad" ? "polling raw_swap_events (broad feed, Stage 4)" : "polling wallet_events (Stage 3, default konservatif)"}).`,
  );

  // Stage 6A: fail-closed shadow gate. evaluateShadowGate() either returns
  // {active:false} immediately (A1_SHADOW_MODE not requested -- everything
  // below is byte-for-byte the old Stage 3-5B path against `pool`/`txDb`),
  // or throws (missing config / same-DB-as-normal / bad feed source), or
  // returns a validated, DIFFERENT-from-`config.databaseUrl` connection
  // string. There is no other branch -- shadow mode can never silently fall
  // back to `pool`/`config.databaseUrl`.
  const shadowGate = evaluateShadowGate({
    engineEnabled: config.enabled,
    feedSource: config.feedSource,
    shadowModeRequested: config.shadowMode,
    databaseUrl: config.databaseUrl,
    shadowDatabaseUrl: config.shadowDatabaseUrl,
  });

  const activePool = shadowGate.active ? createShadowPool(shadowGate.shadowDatabaseUrl!) : pool;
  const activeTxDb = shadowGate.active ? wrapTxDb(activePool) : txDb;

  let shadowSessionId: string | undefined;
  let shadowCounters: ShadowCounterTracker | undefined;
  if (shadowGate.active) {
    shadowSessionId = await startShadowSession(activeTxDb);
    shadowCounters = new ShadowCounterTracker(shadowSessionId);
    console.log(`[a1-shadow] session dimulai: ${shadowSessionId}`);
  }

  try {
    await runWorkerBody(shadowGate, pool, activePool, activeTxDb, shadowSessionId, shadowCounters);
  } catch (err) {
    // STEP 8 failure path: best-effort mark FAILED. If THIS write itself
    // fails, the ORIGINAL error must still propagate -- never swallowed by
    // a session-finalization problem.
    if (shadowGate.active && shadowSessionId) {
      try {
        await failShadowSession(activeTxDb, shadowSessionId);
      } catch (finalizeErr) {
        console.error("[a1-shadow] gagal menandai session FAILED (error asli tetap dilempar)", finalizeErr);
      }
    }
    throw err;
  }
}

async function runWorkerBody(
  shadowGate: ReturnType<typeof evaluateShadowGate>,
  sourcePool: typeof pool,
  activePool: typeof pool,
  activeTxDb: typeof txDb,
  shadowSessionId: string | undefined,
  shadowCounters: ShadowCounterTracker | undefined,
): Promise<void> {
  const dedupe = new SwapDedupeCache({ ttlMs: config.duplicateSignalWindowMs, maxEntries: 10_000 });
  const liveFeed = new LiveFeedProcessor(dedupe);
  // Feed dan market reference selalu berasal dari database utama yang diisi
  // collector. Shadow DB hanya menjadi target persistence A1. Tanpa pemisahan
  // ini shadow runtime akan hidup tetapi polling tabel feed yang kosong.
  const marketStateProvider = new PgMarketStateProvider(sourcePool);
  const marketState = new MarketStateCache(marketStateProvider, {
    ttlMs: config.marketStateCacheTtlMs,
    maxEntries: config.marketStateCacheMaxEntries,
  });
  const solUsd = new SolUsdCache(new PgSolUsdProvider(sourcePool), config.solUsdCacheTtlMs);
  const priceHistory = new InMemoryPriceHistory();
  const impactAdapter = new ConstantProductImpactAdapter();

  let pipelineConfig = buildPipelineConfig(await loadA1Parameters(sourcePool).catch(() => ({})));

  const deps: LifecycleDeps = {
    db: activeTxDb,
    liveFeed,
    marketState,
    priceHistory,
    getRecentTrades: (mint, nowMs, windowMs) => getRecentWalletTrades(sourcePool, mint, nowMs - windowMs),
    impactAdapter,
    pipelineConfig,
    maxMarketStateAgeMs: config.maxMarketStateAgeMs,
    flowWindowMs: config.flowWindowMs,
    solUsd,
    maxSolUsdAgeMs: config.solUsdMaxAgeMs,
    shadowSessionId,
    shadowCounters,
  };

  // Startup: mulai dari event TERBARU, bukan reprocess seluruh histori
  // (yang bisa jadi sudah ribuan baris lama) -- keputusan desain sadar, sama
  // semangatnya dengan collector fase 2 yang tidak mem-backfill data lama
  // saat restart. Berlaku utk kedua sumber (wallet_events maupun raw_swap_events).
  const startResult = await sourcePool.query<{ max_id: number | null }>(`SELECT max(id) AS max_id FROM wallet_events`);
  let lastSeenId = startResult.rows[0]?.max_id ?? 0;
  let lastSeenBroadId = await getMaxRawSwapEventId(sourcePool).catch(() => 0);

  async function pollNewWalletEvents(): Promise<void> {
    const result = await sourcePool.query<WalletEventRow>(
      `SELECT id, wallet_address, token_mint, side, amount_sol, amount_token, tx_signature, block_time
       FROM wallet_events WHERE id > $1 ORDER BY id ASC LIMIT 200`,
      [lastSeenId],
    );
    for (const row of result.rows) {
      lastSeenId = row.id;
      const raw = fromCollectorWalletTrade(
        {
          side: row.side,
          tokenMint: row.token_mint,
          amountSol: row.amount_sol,
          amountToken: row.amount_token,
          blockTime: row.block_time.toISOString(),
        },
        row.tx_signature,
      );
      try {
        await processRawSwapEvent(raw, "wallet_events_poll", undefined, deps);
      } catch (err) {
        // Kegagalan pemrosesan satu event tidak boleh menghentikan worker atau
        // diam-diam dianggap sukses -- dilog, event berikutnya tetap diproses.
        console.error("[a1-engine] gagal memproses wallet_event", { id: row.id, signature: row.tx_signature }, err);
      }
    }
  }

  // Stage 4 broad feed: swap dari SIAPA SAJA (raw_swap_events, diisi collector
  // broadSwapSubscriber.ts). `collectorReceivedAtMs` NYATA di sini (bukan
  // undefined seperti jalur wallet_events) karena broadSwapSubscriber mencatat
  // waktu penerimaan notifikasi WS asli sebelum RPC/parse/insert -- lihat
  // FINAL REPORT bagian H.
  async function pollNewBroadSwapEvents(): Promise<void> {
    const rows = await getRawSwapEventsSince(sourcePool, lastSeenBroadId, 200);
    for (const row of rows) {
      lastSeenBroadId = row.id;
      const raw = fromCollectorBroadSwapRow({
        tx_signature: row.tx_signature,
        input_mint: row.input_mint,
        output_mint: row.output_mint,
        input_amount: row.input_amount,
        output_amount: row.output_amount,
        slot: row.slot,
        block_time: row.block_time,
        dex: row.dex,
        quote_amount_isolated: row.quote_amount_isolated,
      });
      const collectorReceivedAtMs = row.collector_received_at.getTime();
      try {
        await processRawSwapEvent(raw, "broad_feed_poll", collectorReceivedAtMs, deps);
      } catch (err) {
        console.error("[a1-engine] gagal memproses raw_swap_event", { id: row.id, signature: row.tx_signature }, err);
      }
    }
  }

  async function tick(): Promise<void> {
    try {
      if (config.feedSource === "broad") {
        await pollNewBroadSwapEvents();
      } else {
        await pollNewWalletEvents();
      }
      await runExitPollCycle({
        db: activePool,
        marketState,
        getRecentTrades: (mint, nowMs, windowMs) => getRecentWalletTrades(sourcePool, mint, nowMs - windowMs),
        flowWindowMs: deps.flowWindowMs,
        microTpPct: config.microTpPct,
        maxHoldMs: config.maxHoldMs,
        flowReversalThreshold: config.flowReversalThreshold,
        maxAdverseMovePct: config.maxAdverseMovePct,
        dexFeePct: pipelineConfig.dexFeePct,
        networkCostPct: pipelineConfig.networkCostPct,
        shadowCounters,
      });
      // Parameter bisa diubah lewat UI/API kapan saja (parameter_log) -- refresh
      // tiap tick supaya perubahan berlaku tanpa restart, sama seperti
      // simulator/engine yang query `parameters` tiap siklus.
      pipelineConfig = buildPipelineConfig(await loadA1Parameters(sourcePool).catch(() => ({})));
      deps.pipelineConfig = pipelineConfig;

      // Stage 6A STEP 12: piggyback the bounded counter flush on this tick's
      // existing natural boundary instead of writing to the DB on every
      // single provider event. Failure to flush is logged but does not stop
      // the tick loop -- pending deltas are simply retried on the next tick.
      if (shadowGate.active && shadowCounters) {
        try {
          await shadowCounters.flush(activeTxDb);
        } catch (err) {
          console.error("[a1-shadow] gagal flush counters (akan dicoba lagi tick berikutnya)", err);
        }
      }
    } catch (err) {
      console.error("[a1-engine] fatal di siklus worker (siklus berikutnya tetap dicoba)", err);
    }
  }

  const intervalHandle = setInterval(() => {
    void tick();
  }, config.pollIntervalMs);
  await tick();

  if (shadowGate.active && shadowSessionId) {
    let stopping = false;
    const gracefulStop = async (signal: string): Promise<void> => {
      if (stopping) return;
      stopping = true;
      console.log(`[a1-shadow] menerima ${signal} -- menutup session ${shadowSessionId} dengan bersih`);
      clearInterval(intervalHandle);
      try {
        if (shadowCounters) await shadowCounters.flush(activeTxDb);
        await completeShadowSession(activeTxDb, shadowSessionId!);
      } finally {
        await activePool.end().catch(() => undefined);
        process.exit(0);
      }
    };
    process.on("SIGINT", () => void gracefulStop("SIGINT"));
    process.on("SIGTERM", () => void gracefulStop("SIGTERM"));
  }
}

main().catch((err) => {
  console.error("[a1-engine] fatal", err);
  process.exit(1);
});
