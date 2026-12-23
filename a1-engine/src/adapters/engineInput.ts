// Adapter terakhir: NormalizedSwapEvent (provider-independent) -> bentuk input
// yang benar-benar dipakai src/rules/pipeline.ts (`IncomingTrade` + `PoolState`,
// lihat src/rules/types.ts). TIDAK memanggil runA1Pipeline maupun executor
// paper apa pun -- tujuan stage ini cuma membuktikan bentuknya cocok, atau
// melaporkan secara jujur data apa yang belum tersedia dari collector hari ini
// (untuk diisi enrichment pool-state di stage berikutnya) -- tidak pernah
// mengarang angka pengganti.

import type { IncomingTrade, PoolState } from "../rules/types.js";
import type { EnrichedSwapEvent, EnrichmentReason, NormalizedSwapEvent } from "./types.js";

export type MissingEnrichmentReason = "MISSING_TRADE_USD" | "MISSING_PRICE" | "MISSING_LIQUIDITY";

export interface A1AdapterResult {
  ok: boolean;
  trade?: IncomingTrade;
  missing: MissingEnrichmentReason[];
}

/**
 * runA1Pipeline (src/rules/pipeline.ts) butuh IncomingTrade.tradeUsd dan
 * PoolState.{liquidityUsd, priceUsd} untuk lolos detector (detectA1Candidate
 * menolak tradeUsd/liquidityUsd <= 0 atau non-finite, lihat rules/detector.ts).
 * Kolom itu sengaja opsional di NormalizedSwapEvent karena collector saat ini
 * (walletSubscriber.ts jalur wallet-trade) tidak menghasilkannya -- lihat
 * collectorMapping.ts. Adapter ini TIDAK mengisi 0/placeholder untuk data yang
 * hilang: fungsi riskGate a1-engine sudah didesain fail-closed untuk data yang
 * hilang/tidak valid (mis. via simulationValid, liquidityUsd check) -- tugas
 * stage ini cuma melaporkan dengan jujur field mana yang belum ada, bukan
 * menyamarkan lubang datanya.
 */
export function toA1IncomingTrade(event: NormalizedSwapEvent): A1AdapterResult {
  const missing: MissingEnrichmentReason[] = [];
  if (event.tradeUsd === undefined) missing.push("MISSING_TRADE_USD");
  if (event.price === undefined) missing.push("MISSING_PRICE");
  if (event.poolLiquidityUsd === undefined) missing.push("MISSING_LIQUIDITY");

  if (missing.length > 0) {
    return { ok: false, missing };
  }

  const trade: IncomingTrade = {
    mintAddress: event.tokenMint,
    side: event.side === "BUY" ? "buy" : "sell",
    tradeUsd: event.tradeUsd as number,
    timestampMs: event.observedAt,
  };

  return { ok: true, trade, missing: [] };
}

// ---------------------------------------------------------------------------
// Stage 2: versi yang menerima EnrichedSwapEvent (types.ts) -- dipakai setelah
// enrich.ts mengisi tradeUsd/priceUsd/liquidityUsd dari sumber pasar nyata.
// toA1IncomingTrade di atas TETAP ADA UTUH (dan tesnya di liveFeed.test.ts /
// pipeline.test.ts tetap lolos tanpa perubahan) supaya kontrak Stage 1 tidak
// berubah -- fungsi ini adalah tambahan, bukan pengganti.

export type EngineInputStatus = "READY" | "INCOMPLETE";

export interface EngineInputResult {
  status: EngineInputStatus;
  trade?: IncomingTrade;
  pool?: PoolState;
  reasons: EnrichmentReason[];
}

/**
 * EnrichedSwapEvent -> {trade, pool} yang dibutuhkan
 * src/rules/pipeline.ts::runA1Pipeline (PipelineRunInput.trade +
 * PipelineRunInput.pool). Tidak memanggil runA1Pipeline sendiri -- itu tetap
 * tanggung jawab worker/ (I/O), bukan adapter ini. riskGate.ts (src/rules)
 * TIDAK disentuh sama sekali; fungsi ini murni menyiapkan bentuk input yang
 * sudah tervalidasi dan melaporkan alasan terstruktur kalau belum siap,
 * termasuk reasons yang sudah dikumpulkan enrich.ts sendiri (STALE_POOL_STATE,
 * UNKNOWN_POOL_STATE, dst) supaya tidak hilang di tahap ini.
 */
export function toA1EngineInput(event: EnrichedSwapEvent): EngineInputResult {
  const reasons: EnrichmentReason[] = [...event.reasons];

  if (event.tradeUsd === undefined && !reasons.includes("MISSING_TRADE_USD")) {
    reasons.push("MISSING_TRADE_USD");
  }
  if (event.priceUsd === undefined && !reasons.includes("MISSING_PRICE")) {
    reasons.push("MISSING_PRICE");
  }
  if (event.liquidityUsd === undefined && !reasons.includes("MISSING_LIQUIDITY")) {
    reasons.push("MISSING_LIQUIDITY");
  }
  if (event.marketStateObservedAt === undefined && !reasons.includes("UNKNOWN_POOL_STATE")) {
    reasons.push("UNKNOWN_POOL_STATE");
  }

  if (reasons.length > 0) {
    return { status: "INCOMPLETE", reasons };
  }

  const trade: IncomingTrade = {
    mintAddress: event.normalized.tokenMint,
    side: event.normalized.side === "BUY" ? "buy" : "sell",
    tradeUsd: event.tradeUsd as number,
    timestampMs: event.normalized.observedAt,
  };

  const pool: PoolState = {
    mintAddress: event.normalized.tokenMint,
    liquidityUsd: event.liquidityUsd as number,
    priceUsd: event.priceUsd as number,
    observedAtMs: event.marketStateObservedAt as number,
  };

  return { status: "READY", trade, pool, reasons: [] };
}
