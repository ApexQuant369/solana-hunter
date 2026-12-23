// Tipe adapter Stage 1: normalisasi event swap dari collector (implementasi
// Helius) menjadi kontrak yang provider-independent, supaya a1-engine/src/rules
// (fungsi murni) tidak pernah bergantung langsung pada bentuk data Helius.
//
// PENTING (batas arsitektur): file-file di folder ini TIDAK boleh mengimpor apa
// pun dari collector/. Arah dependensi: collector -> (mapping, di luar folder ini
// atau lewat fungsi murni di sini yang menerima data polos) -> adapters/ ->
// rules/. Tes di rules/*.test.ts tetap sintetis, tidak butuh Helius.

/** Bentuk mentah swap generik, provider-independent, dua sisi mint+amount --
 * ini yang diterima `normalizeSwapEvent`. Dibuat generik (bukan meniru bentuk
 * Helius) supaya normalizer bisa dipakai untuk DEX/provider apa pun, bukan cuma
 * Helius. Lihat collectorMapping.ts untuk fungsi yang mengubah event collector
 * NYATA (WalletTradeDetails dari collector/src/helius/rpc.ts) ke bentuk ini. */
export interface RawSwapEvent {
  signature?: unknown;
  /** Slot on-chain. Catatan audit: LogsNotification collector (wsClient.ts) saat
   * ini TIDAK menyertakan slot (hanya { signature, err, logs }), walau field ini
   * ada di level context pesan JSON-RPC Helius yang lebih luas dan belum
   * di-surface. Jadi field ini opsional di sini, dan dilaporkan sebagai gap di
   * FINAL REPORT, bukan diisi angka palsu. */
  slot?: unknown;
  /** ISO string, epoch ms, atau epoch detik -- mengikuti apa pun yang tersedia
   * dari sumbernya. Kalau tidak ada, dipakai waktu observasi lokal (observedAt). */
  blockTime?: unknown;
  pool?: unknown;
  dex?: unknown;
  inputMint?: unknown;
  outputMint?: unknown;
  inputAmount?: unknown;
  outputAmount?: unknown;
  /** Opsional -- enrichment yang belum tentu tersedia dari collector saat ini
   * (lihat FINAL REPORT bagian H). Tidak boleh diisi/ditebak oleh normalizer. */
  priceUsd?: unknown;
  liquidityUsd?: unknown;
  tradeUsd?: unknown;
  /** Stage 5B: true only when the SOL/WSOL-side amount (quoteAmount, when
   * quoteMint is SOL/wSOL) was isolated defensibly from a WSOL token-balance
   * delta rather than a raw native-SOL lamport delta -- see
   * collector/src/helius/rpc.ts BroadSwapTxDetails.quoteAmountIsolated. Never
   * inferred/guessed by the normalizer; defaults to false when absent. */
  quoteAmountIsolated?: unknown;
}

export type SwapSide = "BUY" | "SELL";

export interface NormalizedSwapEvent {
  signature: string;
  slot: number;
  observedAt: number;
  pool?: string;
  dex?: string;
  tokenMint: string;
  quoteMint: string;
  side: SwapSide;
  baseAmount: number;
  quoteAmount: number;
  tradeUsd?: number;
  price?: number;
  poolLiquidityUsd?: number;
  source: string;
  /** Stage 5B -- see RawSwapEvent.quoteAmountIsolated. Only ever true for
   * SOL/wSOL-quoted swaps whose quoteAmount was isolated from a WSOL
   * token-balance delta (PumpSwap parser). Always false for stablecoin-quoted
   * swaps (irrelevant there -- see enrich.ts step 16 regression guard). */
  quoteAmountIsolated: boolean;
}

export type NormalizeIgnoreReason =
  | "MALFORMED"
  | "MISSING_SIGNATURE"
  | "INVALID_AMOUNT"
  | "NON_FINITE_AMOUNT"
  | "INVALID_MINT"
  | "AMBIGUOUS_QUOTE"
  | "NOT_A_SWAP"
  | "DUPLICATE";

export interface NormalizeCounters {
  received: number;
  normalized: number;
  ignored: number;
  malformed: number;
  duplicatesDropped: number;
}

// ---------------------------------------------------------------------------
// Stage 2: enrichment (market/pool data). Lihat adapters/marketState.ts (cache +
// pembaca Postgres read-only dari token_snapshots/momentum_snapshots) dan
// adapters/enrich.ts (fungsi murni yang menghitung EnrichedSwapEvent dari
// NormalizedSwapEvent + snapshot pasar yang sudah diambil). TIDAK PERNAH
// mengarang priceUsd/liquidityUsd/tradeUsd -- field yang tidak bisa dibuktikan
// dari sumber data nyata dibiarkan undefined dan dilaporkan lewat
// EnrichmentReason, bukan ditebak.

/** Kelas harga yang dihasilkan -- penting supaya konsumen tahu seberapa kuat
 * priceUsd ini: EXECUTION_PRICE (dihitung langsung dari trade itu sendiri,
 * hanya mungkin kalau quote asset sudah dalam USD seperti USDC/USDT),
 * POOL_REFERENCE_PRICE (harga acuan dari snapshot pool/DEX yang sudah dikumpulkan
 * terpisah, mis. momentum_snapshots hasil DexScreener), atau
 * EXTERNAL_REFERENCE_PRICE (dari sumber eksternal lain di luar dua itu). */
export type PriceKind = "EXECUTION_PRICE" | "POOL_REFERENCE_PRICE" | "EXTERNAL_REFERENCE_PRICE";

export type EnrichmentReason =
  | "MISSING_TRADE_USD"
  | "MISSING_PRICE"
  | "MISSING_LIQUIDITY"
  | "STALE_POOL_STATE"
  | "INVALID_DECIMALS"
  | "INVALID_AMOUNT"
  | "UNKNOWN_POOL_STATE"
  | "ENRICHMENT_TIMEOUT"
  | "MISSING_SOL_USD_REFERENCE"
  | "STALE_SOL_USD_REFERENCE"
  | "INVALID_SOL_USD_REFERENCE";

/** Snapshot pasar untuk satu token mint, dibaca dari sumber yang SUDAH ada di
 * repo (token_snapshots dan/atau momentum_snapshots -- lihat marketState.ts).
 * Bukan panggilan RPC/API baru per-transaksi: ini pembacaan cache/DB yang sudah
 * dikumpulkan periodik oleh worker collector fase 2 & dex-discovery/momentum. */
export interface MarketStateSnapshot {
  tokenMint: string;
  priceUsd?: number;
  liquidityUsd?: number;
  pool?: string;
  dex?: string;
  /** epoch ms kapan baris snapshot ini dicatat (kolom `ts` di DB). */
  observedAtMs: number;
  /** dari tabel mana snapshot ini diambil -- dipakai buat enrichmentSource. */
  source: "momentum_snapshots" | "token_snapshots";
}

export interface EnrichmentSourceTags {
  price?: string;
  liquidity?: string;
  pool?: string;
  dex?: string;
}

export interface EnrichedSwapEvent {
  normalized: NormalizedSwapEvent;
  slot?: number;
  pool?: string;
  dex?: string;
  priceUsd?: number;
  priceKind?: PriceKind;
  tradeUsd?: number;
  liquidityUsd?: number;
  marketStateObservedAt?: number;
  marketStateAgeMs?: number;
  enrichmentSource: EnrichmentSourceTags;
  confidence: "HIGH" | "MEDIUM" | "LOW";
  reasons: EnrichmentReason[];

  // Latency measurement only (Stage 2 pt.9) -- never persisted this stage.
  collectorReceivedAt?: number;
  normalizedAt?: number;
  enrichmentStartedAt?: number;
  enrichmentCompletedAt?: number;
  normalizationLatencyMs?: number;
  enrichmentLatencyMs?: number;
}
