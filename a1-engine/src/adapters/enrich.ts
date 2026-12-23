// Stage 2: NormalizedSwapEvent + MarketStateSnapshot (sudah diambil terpisah,
// lihat marketState.ts) -> EnrichedSwapEvent. Fungsi murni & sinkron (tidak ada
// I/O di sini, sama seperti normalize.ts) supaya bisa dites tanpa DB/network
// dan supaya jalur panas tidak diam-diam melakukan network call baru per event.
//
// PRINSIP (CLAUDE.md + instruksi stage ini): tidak pernah mengarang
// price/liquidity/tradeUsd. Kalau data yang dibutuhkan tidak ada atau basi,
// return reasons yang jelas (MISSING_*, STALE_POOL_STATE, dst) -- tidak pernah
// NaN/Infinity/0 pengganti.
//
// CATATAN PERHITUNGAN DESIMAL (audit, lihat FINAL REPORT bagian E): baik
// `WalletTradeDetails.amountToken` (collector/src/helius/rpc.ts) maupun
// `NormalizedSwapEvent.baseAmount/quoteAmount` (adapters/normalize.ts, diisi
// dari classify.ts) SUDAH dalam unit UI (uiTokenAmount.uiAmount, desimal sudah
// dikoreksi RPC/web3.js) -- BUKAN unit atomik mentah. Jadi tidak perlu lookup
// `decimals` mint terpisah di sini: priceUsd = tradeUsd / baseAmount sudah
// benar tanpa konversi desimal tambahan, selama baseAmount memang datang dari
// jalur yang sama (satu-satunya jalur nyata hari ini). Kalau suatu saat ada
// sumber baru yang memberi amount ATOMIK, itu harus dikonversi ke UI amount di
// adapter mapping-nya sendiri (mis. collectorMapping.ts), bukan di sini --
// enrich.ts mengasumsikan kontrak NormalizedSwapEvent (UI units) sudah dipegang
// oleh normalize.ts/classify.ts.

import { USDC_MINT, USDT_MINT } from "./quoteAssets.js";
import { evaluateSolUsdFreshness, type SolUsdReference } from "./solUsd.js";
import type {
  EnrichedSwapEvent,
  EnrichmentReason,
  MarketStateSnapshot,
  NormalizedSwapEvent,
} from "./types.js";

const USD_STABLE_QUOTE_MINTS = new Set([USDC_MINT, USDT_MINT]);

export interface EnrichOptions {
  maxMarketStateAgeMs: number;
  nowMs?: number;
  /** Timestamp opsional untuk pengukuran latensi (Stage 2 pt.9) -- hanya
   * dipakai kalau memang tersedia dari caller, tidak pernah ditebak. */
  collectorReceivedAt?: number;
  normalizedAt?: number;
  enrichmentStartedAt?: number;
  /** Stage 5B: SOL/USD reference read from the shared cache (adapters/solUsd.ts
   * SolUsdCache) by the caller -- enrich.ts itself never calls DexScreener or
   * touches Postgres (stays a pure/sync function, TASK step 11). null means no
   * reference is cached yet (MISSING). */
  solUsd?: SolUsdReference | null;
  /** Max age (ms) for solUsd to be considered fresh -- see config.ts
   * solUsdMaxAgeMs for the default and its justification (~10s poll cadence). */
  maxSolUsdAgeMs?: number;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0;
}

export function enrichSwapEvent(
  normalized: NormalizedSwapEvent,
  market: MarketStateSnapshot | null,
  options: EnrichOptions,
): EnrichedSwapEvent {
  const nowMs = options.nowMs ?? Date.now();
  const enrichmentStartedAt = options.enrichmentStartedAt ?? nowMs;
  const reasons: EnrichmentReason[] = [];

  // Amount dasar sudah divalidasi finite/positive oleh normalize.ts, tapi
  // enrich.ts tidak boleh percaya buta ke pemanggil lain -- cek ulang di sini
  // sebelum dipakai sebagai pembagi/pengali.
  if (!isPositiveFiniteNumber(normalized.baseAmount) || !isPositiveFiniteNumber(normalized.quoteAmount)) {
    reasons.push("INVALID_AMOUNT");
    return buildResult(normalized, {}, reasons, nowMs, enrichmentStartedAt, options);
  }

  const isStableQuote = USD_STABLE_QUOTE_MINTS.has(normalized.quoteMint);

  // Kesegaran market state dicek DULUAN -- kalau basi, jangan dipakai sama
  // sekali untuk price/liquidity/pool/dex (fail-closed lebih awal daripada
  // membiarkan riskGate menemukan ini belakangan).
  let freshMarket: MarketStateSnapshot | null = null;
  let marketStateAgeMs: number | undefined;
  if (market) {
    marketStateAgeMs = nowMs - market.observedAtMs;
    if (marketStateAgeMs < 0) {
      // Jam sistem/DB tidak sinkron -- tidak pernah dianggap "fresh" secara
      // tidak sengaja karena umur negatif.
      reasons.push("STALE_POOL_STATE");
    } else if (marketStateAgeMs > options.maxMarketStateAgeMs) {
      reasons.push("STALE_POOL_STATE");
    } else {
      freshMarket = market;
    }
  } else {
    reasons.push("UNKNOWN_POOL_STATE");
  }

  // --- tradeUsd ---------------------------------------------------------
  // Stage 5B priority order (TASK step 17), explicit -- never a silent
  // overwrite between tiers:
  //   (1) stablecoin quote -- unchanged regression-safe path (step 16), never
  //       touches SOL/USD logic at all.
  //   (2) SOL/wSOL quote with a defensibly isolated quoteAmount (step 6) AND a
  //       fresh/valid SOL/USD reference -- actual trade notional, EXECUTION_PRICE.
  //   (3) SOL/wSOL quote fallback -- token-snapshot-based POOL_REFERENCE_PRICE
  //       estimate (Stage 2, unchanged), clearly source-tagged as the lower-
  //       priority estimate it is.
  //   (4) neither -- MISSING_TRADE_USD/MISSING_PRICE (+ whichever SOL/USD
  //       reason explains why tier 2 wasn't available, kept for observability
  //       even if tier 3 rescues tradeUsd).
  let tradeUsd: number | undefined;
  let priceSourceTag: string | undefined;
  let priceKind: EnrichedSwapEvent["priceKind"];

  const solUsdState = evaluateSolUsdFreshness(
    options.solUsd ?? null,
    nowMs,
    options.maxSolUsdAgeMs ?? Number.POSITIVE_INFINITY,
  );
  if (!isStableQuote && normalized.quoteAmountIsolated && solUsdState.status !== "OK") {
    reasons.push(solUsdState.status);
  }

  if (isStableQuote) {
    // USDC/USDT: quoteAmount SUDAH dalam USD (1 unit stablecoin ~= 1 USD, sama
    // seperti asumsi tradeUsd langsung dari jumlah quote -- ini bukan tebakan,
    // ini definisi stablecoin yang dipakai Jupiter/DexScreener juga). Tidak
    // pernah melalui jalur SOL/USD sama sekali (regression guard step 16).
    tradeUsd = normalized.quoteAmount;
    priceSourceTag = "stablecoin_quote";
  } else if (normalized.quoteAmountIsolated && solUsdState.status === "OK") {
    // Tier 2: actual isolated SOL quoteAmount x fresh verified SOL/USD.
    tradeUsd = normalized.quoteAmount * solUsdState.reference.priceUsd;
    priceSourceTag = "SOL_QUOTE_X_SOL_USD";
  } else if (freshMarket?.priceUsd !== undefined && isPositiveFiniteNumber(freshMarket.priceUsd)) {
    // Tier 3 (Stage 2, unchanged): repo tidak selalu punya SOL/USD
    // terverifikasi atau quoteAmount yang defensibly isolated -- daripada
    // menebak, dipakai priceUsd TOKEN dari momentum_snapshots (DexScreener)
    // yang sudah dikumpulkan terpisah: tradeUsd = baseAmount (token, UI unit)
    // x priceUsd token. Ini defensible karena priceUsd itu sendiri sudah USD
    // per definisi sumbernya -- tapi merupakan ESTIMASI referensi pool, bukan
    // harga eksekusi trade ini, dan ditandai sebagai itu di bawah.
    tradeUsd = normalized.baseAmount * freshMarket.priceUsd;
    priceSourceTag = `${freshMarket.source}.price_usd`;
  } else {
    reasons.push("MISSING_TRADE_USD");
  }

  if (tradeUsd !== undefined && (!isFiniteNumber(tradeUsd) || tradeUsd <= 0)) {
    tradeUsd = undefined;
    priceSourceTag = undefined;
    if (!reasons.includes("MISSING_TRADE_USD")) reasons.push("MISSING_TRADE_USD");
  }

  // --- priceUsd -----------------------------------------------------------
  let priceUsd: number | undefined;
  if (tradeUsd !== undefined && (isStableQuote || priceSourceTag === "SOL_QUOTE_X_SOL_USD")) {
    // Harga eksekusi langsung dari trade ini sendiri (bukan referensi pool) --
    // baik stablecoin-quote (selalu, tak berubah) maupun SOL-quote tier 2 baru
    // (actual isolated SOL amount x fresh SOL/USD, TASK step 15).
    priceUsd = tradeUsd / normalized.baseAmount;
    priceKind = "EXECUTION_PRICE";
  } else if (freshMarket?.priceUsd !== undefined && isPositiveFiniteNumber(freshMarket.priceUsd)) {
    // Harga acuan dari snapshot pool terpisah -- BUKAN harga eksekusi trade
    // ini. Tetap tersedia terpisah (POOL_REFERENCE_PRICE) dan tidak pernah
    // menimpa/tercampur dengan EXECUTION_PRICE (step 15).
    priceUsd = freshMarket.priceUsd;
    priceKind = "POOL_REFERENCE_PRICE";
  } else {
    if (!reasons.includes("MISSING_PRICE")) reasons.push("MISSING_PRICE");
  }

  if (priceUsd !== undefined && (!isFiniteNumber(priceUsd) || priceUsd <= 0)) {
    priceUsd = undefined;
    priceKind = undefined;
    if (!reasons.includes("MISSING_PRICE")) reasons.push("MISSING_PRICE");
  }

  // --- liquidityUsd ---------------------------------------------------------
  let liquidityUsd: number | undefined;
  let liquiditySourceTag: string | undefined;
  if (freshMarket?.liquidityUsd !== undefined) {
    if (isPositiveFiniteNumber(freshMarket.liquidityUsd)) {
      liquidityUsd = freshMarket.liquidityUsd;
      liquiditySourceTag = `${freshMarket.source}.liquidity_usd`;
    } else {
      // Nol/negatif/NaN -- tidak defensible, jangan diteruskan sebagai 0 asli.
      reasons.push("MISSING_LIQUIDITY");
    }
  } else if (!reasons.includes("STALE_POOL_STATE") && !reasons.includes("UNKNOWN_POOL_STATE")) {
    reasons.push("MISSING_LIQUIDITY");
  }

  // --- pool/dex -- hanya dari sumber yang benar-benar tahu (momentum_snapshots
  // via DexScreener); token_snapshots (fase 2) tidak pernah mengisi ini, dan
  // enrich.ts tidak pernah menginferensi DEX dari konvensi/nama.
  const pool = freshMarket?.pool;
  const dex = freshMarket?.dex;

  const enrichmentSource: EnrichedSwapEvent["enrichmentSource"] = {
    price: priceSourceTag,
    liquidity: liquiditySourceTag,
    pool: pool ? freshMarket?.source : undefined,
    dex: dex ? freshMarket?.source : undefined,
  };

  const confidence = computeConfidence({
    priceKind,
    marketStateAgeMs,
    maxMarketStateAgeMs: options.maxMarketStateAgeMs,
    hasLiquidity: liquidityUsd !== undefined,
  });

  return buildResult(
    normalized,
    {
      pool,
      dex,
      priceUsd,
      priceKind,
      tradeUsd,
      liquidityUsd,
      marketStateObservedAt: market?.observedAtMs,
      marketStateAgeMs,
      enrichmentSource,
      confidence,
    },
    reasons,
    nowMs,
    enrichmentStartedAt,
    options,
  );
}

function computeConfidence(input: {
  priceKind: EnrichedSwapEvent["priceKind"];
  marketStateAgeMs: number | undefined;
  maxMarketStateAgeMs: number;
  hasLiquidity: boolean;
}): EnrichedSwapEvent["confidence"] {
  if (!input.hasLiquidity || input.priceKind === undefined) return "LOW";
  if (input.priceKind === "EXECUTION_PRICE") return "HIGH";
  // POOL_REFERENCE_PRICE: makin dekat ke batas umur, makin rendah confidence.
  if (input.marketStateAgeMs === undefined) return "LOW";
  const freshFraction = input.marketStateAgeMs / Math.max(input.maxMarketStateAgeMs, 1);
  return freshFraction <= 0.5 ? "MEDIUM" : "LOW";
}

function buildResult(
  normalized: NormalizedSwapEvent,
  partial: Partial<EnrichedSwapEvent>,
  reasons: EnrichmentReason[],
  nowMs: number,
  enrichmentStartedAt: number,
  options: EnrichOptions,
): EnrichedSwapEvent {
  const enrichmentCompletedAt = nowMs;
  const normalizedAt = options.normalizedAt;
  const collectorReceivedAt = options.collectorReceivedAt;

  return {
    normalized,
    slot: normalized.slot >= 0 ? normalized.slot : undefined,
    pool: partial.pool,
    dex: partial.dex,
    priceUsd: partial.priceUsd,
    priceKind: partial.priceKind,
    tradeUsd: partial.tradeUsd,
    liquidityUsd: partial.liquidityUsd,
    marketStateObservedAt: partial.marketStateObservedAt,
    marketStateAgeMs: partial.marketStateAgeMs,
    enrichmentSource: partial.enrichmentSource ?? {},
    confidence: partial.confidence ?? "LOW",
    reasons,
    collectorReceivedAt,
    normalizedAt,
    enrichmentStartedAt,
    enrichmentCompletedAt,
    normalizationLatencyMs:
      collectorReceivedAt !== undefined && normalizedAt !== undefined
        ? Math.max(0, normalizedAt - collectorReceivedAt)
        : undefined,
    enrichmentLatencyMs: Math.max(0, enrichmentCompletedAt - enrichmentStartedAt),
  };
}
