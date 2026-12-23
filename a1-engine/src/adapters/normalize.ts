// Normalizer -- fungsi murni & sinkron (tidak ada network call di sini), jalur
// panas (hot path). Menerima bentuk swap mentah provider-independent
// (RawSwapEvent) dan mengembalikan NormalizedSwapEvent atau null kalau event
// harus diabaikan. TIDAK PERNAH mengarang tradeUsd/price/poolLiquidityUsd/pool
// kalau datanya tidak ada di input -- field itu dibiarkan undefined.

import { classifySwapSide } from "./classify.js";
import type { NormalizedSwapEvent, NormalizeIgnoreReason, RawSwapEvent } from "./types.js";

export interface NormalizeResult {
  event: NormalizedSwapEvent | null;
  reason?: NormalizeIgnoreReason;
}

const SIGNATURE_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/; // base58, panjang tx signature Solana
const MINT_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/; // base58, panjang pubkey Solana

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0;
}

function toStringOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function toOptionalFiniteNumber(value: unknown): number | undefined {
  return isFiniteNumber(value) ? value : undefined;
}

/** Terima ISO string, epoch ms, atau epoch detik. Return undefined kalau tidak
 * bisa diparse -- caller memakai observedAt (waktu lokal) sebagai fallback,
 * bukan menebak angka. */
function parseBlockTimeMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    // Heuristik umum: epoch detik jauh lebih kecil dari epoch ms untuk tanggal
    // modern (ambang 10^12 ~ tahun 2001 dalam ms vs epoch detik jauh sebelumnya
    // untuk timestamp valid saat ini).
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === "string" && value.length > 0) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

export function normalizeSwapEvent(
  raw: RawSwapEvent | null | undefined,
  options: { source: string; nowMs?: number },
): NormalizeResult {
  if (raw === null || raw === undefined || typeof raw !== "object") {
    return { event: null, reason: "MALFORMED" };
  }

  const signature = toStringOrUndefined(raw.signature);
  if (!signature || !SIGNATURE_PATTERN.test(signature)) {
    return { event: null, reason: "MISSING_SIGNATURE" };
  }

  const inputMint = toStringOrUndefined(raw.inputMint);
  const outputMint = toStringOrUndefined(raw.outputMint);
  if (!inputMint || !outputMint || !MINT_PATTERN.test(inputMint) || !MINT_PATTERN.test(outputMint)) {
    return { event: null, reason: "INVALID_MINT" };
  }
  if (inputMint === outputMint) {
    return { event: null, reason: "NOT_A_SWAP" };
  }

  const inputAmount = raw.inputAmount;
  const outputAmount = raw.outputAmount;
  if (typeof inputAmount !== "number" || typeof outputAmount !== "number") {
    return { event: null, reason: "INVALID_AMOUNT" };
  }
  if (!Number.isFinite(inputAmount) || !Number.isFinite(outputAmount)) {
    return { event: null, reason: "NON_FINITE_AMOUNT" };
  }
  if (!isPositiveFiniteNumber(inputAmount) || !isPositiveFiniteNumber(outputAmount)) {
    return { event: null, reason: "INVALID_AMOUNT" };
  }

  const classified = classifySwapSide(inputMint, inputAmount, outputMint, outputAmount);
  if (!classified) {
    return { event: null, reason: "AMBIGUOUS_QUOTE" };
  }

  const nowMs = options.nowMs ?? Date.now();
  const observedAt = parseBlockTimeMs(raw.blockTime) ?? nowMs;
  const slot = toOptionalFiniteNumber(raw.slot) ?? -1; // -1 = slot tidak tersedia dari sumber (lihat types.ts)

  const event: NormalizedSwapEvent = {
    signature,
    slot,
    observedAt,
    pool: toStringOrUndefined(raw.pool),
    dex: toStringOrUndefined(raw.dex),
    tokenMint: classified.tokenMint,
    quoteMint: classified.quoteMint,
    side: classified.side,
    baseAmount: classified.baseAmount,
    quoteAmount: classified.quoteAmount,
    tradeUsd: toOptionalFiniteNumber(raw.tradeUsd),
    price: toOptionalFiniteNumber(raw.priceUsd),
    poolLiquidityUsd: toOptionalFiniteNumber(raw.liquidityUsd),
    source: options.source,
    quoteAmountIsolated: raw.quoteAmountIsolated === true,
  };

  return { event };
}
