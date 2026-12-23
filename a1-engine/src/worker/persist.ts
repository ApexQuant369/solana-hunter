// Persistence layer Stage 3 -- semua fungsi di sini menerima `Queryable`
// (subset minimal dari pg.Pool/PoolClient: hanya `.query`) lewat dependency
// injection, bukan mengimpor `pool` dari db.ts langsung. Ini sengaja supaya:
// (1) lifecycle.ts/exitPoller.ts bisa dites dengan mock DB client tanpa
//     Postgres nyata (lihat FINAL REPORT bagian K soal batasan ini -- jujur
//     bukan pengujian terhadap Postgres asli kecuali dijalankan manual);
// (2) worker/index.ts tetap yang memutuskan pool nyata mana yang dipakai.
//
// FAIL-CLOSED (lanjutan Stage 2): setiap kolom yang datanya tidak ada HARUS
// dikirim sebagai `null`/`undefined`, tidak pernah 0 atau string kosong yang
// menyaru sebagai data asli. Idempotency: insertLifecycleRecord memakai
// ON CONFLICT (signature) DO NOTHING supaya replay/duplicate signature tidak
// pernah menggandakan baris (index unik parsial dibuat di migration 0021).

export interface QueryResult<T> {
  rows: T[];
  rowCount: number | null;
}

export interface Queryable {
  query<T = unknown>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
}

/**
 * Ekstensi opsional dari Queryable: DB nyata (lihat worker/db.ts) mengekspos
 * `withTransaction` lewat client tunggal (pool.connect()) supaya beberapa
 * write yang saling bergantung (insert opportunity ACCEPTED + insert paper
 * position, lihat lifecycle.ts) atomik -- tidak pernah ada opportunity
 * ACCEPTED tanpa posisi paper akibat kegagalan di tengah jalan (lihat STEP 12
 * FINAL REPORT). MockDb (test) TIDAK mengimplementasikan ini secara sengaja:
 * `isTransactional` mengembalikan false untuknya, jadi 68 test lama yang
 * sudah ada tetap jalan lewat jalur non-transaksional lama tanpa perubahan.
 */
export interface TransactionalQueryable extends Queryable {
  withTransaction<T>(fn: (client: Queryable) => Promise<T>): Promise<T>;
}

export function isTransactional(db: Queryable): db is TransactionalQueryable {
  return typeof (db as Partial<TransactionalQueryable>).withTransaction === "function";
}

export type LifecycleStatus =
  | "NORMALIZE_FAILED"
  | "INCOMPLETE"
  | "NOT_CANDIDATE"
  | "REJECTED"
  | "ACCEPTED";

export interface LifecycleRecord {
  signature: string;
  status: LifecycleStatus;
  mintAddress: string;
  side?: "BUY" | "SELL";
  baseAmount?: number;
  quoteAmount?: number;
  tradeUsd?: number;
  priceUsd?: number;
  priceKind?: string;
  poolLiquidityUsd?: number;
  dex?: string;
  poolAddress?: string;
  confidence?: string;
  enrichmentSource?: Record<string, unknown>;
  marketStateAgeMs?: number;
  enrichmentReasons: string[];
  slot?: number;
  observedAtMs: number;
  collectorReceivedAtMs?: number;
  normalizedAtMs?: number;
  enrichmentStartedAtMs?: number;
  enrichmentCompletedAtMs?: number;
  pipelineStartedAtMs?: number;
  pipelineCompletedAtMs?: number;
  normalizationLatencyMs?: number;
  enrichmentLatencyMs?: number;
  // Pipeline output -- hanya diisi kalau candidateDetected true.
  tradeToLiquidityRatio?: number;
  estimatedImpactPct?: number;
  buyPressure?: number;
  alreadyMovedPct?: number;
  remainingImpactPct?: number;
  measuredPipelineLatencyMs?: number;
  a1Score?: number;
  expectedNetEdgePct?: number;
  passed?: boolean;
  rejectionReasons: string[];
  decisionSnapshot?: Record<string, unknown>;
  /** Stage 6A: attribution to a shadow session (see migration 0025). Always
   * undefined/null for the normal (non-shadow) worker path -- historical
   * rows and non-shadow rows keep this column null exactly as before. */
  shadowSessionId?: string;
}

export interface InsertLifecycleOutcome {
  id: number | null;
  inserted: boolean;
}

function toIso(ms: number | undefined): string | null {
  return ms === undefined ? null : new Date(ms).toISOString();
}

/**
 * Idempotent insert. ON CONFLICT (signature) DO NOTHING: kalau signature ini
 * sudah pernah dipersist (replay, restart proses, duplicate pesan WS), tidak
 * ada baris baru yang dibuat dan `inserted` kembali false -- caller (lifecycle.ts)
 * memakai ini untuk memutuskan apakah lanjut ke paper entry atau berhenti
 * (mencegah entry ganda utk opportunity yang sama, lihat uq_a1_positions_opportunity
 * di migration 0021 sebagai lapis kedua).
 */
export async function insertLifecycleRecord(
  db: Queryable,
  record: LifecycleRecord,
  persistedAtMs: number,
): Promise<InsertLifecycleOutcome> {
  const result = await db.query<{ id: number }>(
    `INSERT INTO a1_opportunities (
       mint_address, detected_at, trade_usd, pool_liquidity_usd, trade_to_liquidity_ratio,
       estimated_impact_pct, buy_pressure, already_moved_pct, remaining_impact_pct,
       pipeline_latency_ms, a1_score, expected_net_edge_pct, passed, rejection_reasons,
       decision_snapshot, signature, status, side, base_amount, quote_amount, price_usd,
       price_kind, dex, pool_address, confidence, enrichment_source, market_state_age_ms,
       enrichment_reasons, slot, observed_at, collector_received_at, normalized_at,
       enrichment_started_at, enrichment_completed_at, pipeline_started_at,
       pipeline_completed_at, persisted_at, normalization_latency_ms, enrichment_latency_ms,
       persistence_latency_ms, total_latency_ms, shadow_session_id
     ) VALUES (
       $1, to_timestamp($2 / 1000.0), $3, $4, $5,
       $6, $7, $8, $9,
       $10, $11, $12, $13, $14,
       $15, $16, $17, $18, $19, $20, $21,
       $22, $23, $24, $25, $26, $27,
       $28, $29, to_timestamp($30 / 1000.0), $31, $32,
       $33, $34, $35,
       $36, now(), $37, $38,
       $39, $40, $41
     )
     ON CONFLICT (signature) WHERE signature IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      record.mintAddress,
      record.observedAtMs,
      record.tradeUsd ?? null,
      record.poolLiquidityUsd ?? null,
      record.tradeToLiquidityRatio ?? null,
      record.estimatedImpactPct ?? null,
      record.buyPressure ?? null,
      record.alreadyMovedPct ?? null,
      record.remainingImpactPct ?? null,
      record.measuredPipelineLatencyMs ?? null,
      record.a1Score ?? null,
      record.expectedNetEdgePct ?? null,
      record.passed ?? false,
      record.rejectionReasons,
      record.decisionSnapshot ? JSON.stringify(record.decisionSnapshot) : null,
      record.signature,
      record.status,
      record.side ?? null,
      record.baseAmount ?? null,
      record.quoteAmount ?? null,
      record.priceUsd ?? null,
      record.priceKind ?? null,
      record.dex ?? null,
      record.poolAddress ?? null,
      record.confidence ?? null,
      record.enrichmentSource ? JSON.stringify(record.enrichmentSource) : null,
      record.marketStateAgeMs ?? null,
      record.enrichmentReasons,
      record.slot ?? null,
      record.observedAtMs,
      toIso(record.collectorReceivedAtMs),
      toIso(record.normalizedAtMs),
      toIso(record.enrichmentStartedAtMs),
      toIso(record.enrichmentCompletedAtMs),
      toIso(record.pipelineStartedAtMs),
      toIso(record.pipelineCompletedAtMs),
      record.normalizationLatencyMs ?? null,
      record.enrichmentLatencyMs ?? null,
      null, // persistence_latency_ms diisi lewat updatePersistenceLatency setelah INSERT (butuh durasi INSERT itu sendiri)
      null, // total_latency_ms sama alasannya
      record.shadowSessionId ?? null,
    ],
  );

  const id = result.rows[0]?.id ?? null;
  return { id, inserted: id !== null };
}

/**
 * persistence_latency_ms (durasi INSERT itu sendiri) dan total_latency_ms
 * (dari collectorReceivedAt/normalizedAt sampai persist selesai) baru bisa
 * diketahui SETELAH insertLifecycleRecord selesai -- diisi lewat UPDATE
 * terpisah yang idempoten (WHERE id = $1, aman dipanggil ulang). Kalau
 * anchorMs (collectorReceivedAtMs ?? normalizedAtMs) tidak ada, totalLatencyMs
 * tetap null -- tidak pernah ditebak dari waktu lain.
 */
export async function updateLifecycleLatency(
  db: Queryable,
  id: number,
  latencies: { persistenceLatencyMs: number; totalLatencyMs: number | null },
): Promise<void> {
  await db.query(
    `UPDATE a1_opportunities SET persistence_latency_ms = $2, total_latency_ms = $3 WHERE id = $1`,
    [id, latencies.persistenceLatencyMs, latencies.totalLatencyMs],
  );
}

export async function getLastCandidateTimestampMs(db: Queryable, mintAddress: string): Promise<number | undefined> {
  const result = await db.query<{ observed_at: Date }>(
    `SELECT observed_at FROM a1_opportunities
     WHERE mint_address = $1 AND status IN ('ACCEPTED', 'REJECTED')
     ORDER BY observed_at DESC LIMIT 1`,
    [mintAddress],
  );
  const row = result.rows[0];
  return row ? new Date(row.observed_at).getTime() : undefined;
}

export interface PaperEntryInput {
  opportunityId: number;
  mintAddress: string;
  entryPrice: number;
  a1Score: number;
  buyPressureAtEntry: number;
  pipelineLatencyMs: number;
  predictedImpactPct?: number;
}

export interface InsertPositionOutcome {
  id: number | null;
  inserted: boolean;
}

/**
 * ON CONFLICT (opportunity_id) DO NOTHING: satu opportunity ACCEPTED tidak
 * pernah bisa membuka lebih dari satu posisi paper, walau lifecycle.ts
 * dipanggil ulang (replay dari sisi caller) untuk opportunity_id yang sama.
 */
export async function insertPaperEntry(db: Queryable, input: PaperEntryInput): Promise<InsertPositionOutcome> {
  const result = await db.query<{ id: number }>(
    `INSERT INTO a1_positions (
       opportunity_id, mint_address, status, entry_price, a1_score,
       buy_pressure_at_entry, pipeline_latency_ms, predicted_impact_pct
     ) VALUES ($1, $2, 'open', $3, $4, $5, $6, $7)
     ON CONFLICT (opportunity_id) DO NOTHING
     RETURNING id`,
    [
      input.opportunityId,
      input.mintAddress,
      input.entryPrice,
      input.a1Score,
      input.buyPressureAtEntry,
      input.pipelineLatencyMs,
      input.predictedImpactPct ?? null,
    ],
  );
  const id = result.rows[0]?.id ?? null;
  return { id, inserted: id !== null };
}

export interface OpenPaperPositionRow {
  id: number;
  opportunity_id: number;
  mint_address: string;
  entry_price: number;
  opened_at: Date;
  a1_score: number;
  predicted_impact_pct: number | null;
}

export async function getOpenPaperPositions(db: Queryable): Promise<OpenPaperPositionRow[]> {
  const result = await db.query<OpenPaperPositionRow>(
    `SELECT id, opportunity_id, mint_address, entry_price, opened_at, a1_score, predicted_impact_pct
     FROM a1_positions WHERE status = 'open'`,
  );
  return result.rows;
}

export interface PaperExitInput {
  id: number;
  exitPrice: number;
  grossPnlPct: number;
  feesPct: number;
  simulatedSlippagePct: number;
  netPnlPct: number;
  holdMs: number;
  realizedMovePct: number;
  exitReason: "MICRO_TP" | "FLOW_REVERSAL" | "MAX_HOLD" | "ADVERSE_MOVE";
}

/**
 * WHERE status = 'open' membuat UPDATE ini idempoten juga: memanggilnya dua
 * kali untuk posisi yang sama tidak akan menimpa exit yang sudah tercatat
 * (baris kedua kena rowCount 0).
 */
/**
 * Sumber recentTrades untuk rules/flow.ts (buyPressure). wallet_events (fase
 * 2, collector Subscriber B) adalah SATU-SATUNYA riwayat trade per-mint yang
 * sudah ada di repo -- tapi cuma mencatat wallet yang dilacak (`smart_wallets`),
 * bukan seluruh order flow pasar (batasan yang sama seperti Stage 2, lihat
 * FINAL REPORT bagian O). `amount_sol` dipakai sebagai proksi volume (bukan
 * `usd`, nama field `usd` di FlowWindowTrade generik) -- ini SAH untuk
 * buyPressure karena itu rasio (buyVolume/(buyVolume+sellVolume)): satuan apa
 * pun yang konsisten di kedua sisi tidak mengubah rasionya. Tidak pernah
 * dikonversi ke USD palsu.
 */
export async function getRecentWalletTrades(
  db: Queryable,
  mintAddress: string,
  sinceMs: number,
): Promise<{ side: "buy" | "sell"; usd: number; timestampMs: number }[]> {
  const result = await db.query<{ side: "buy" | "sell"; amount_sol: number; block_time: Date }>(
    `SELECT side, amount_sol, block_time FROM wallet_events
     WHERE token_mint = $1 AND block_time >= to_timestamp($2 / 1000.0)
     ORDER BY block_time DESC LIMIT 200`,
    [mintAddress, sinceMs],
  );
  return result.rows.map((r) => ({ side: r.side, usd: r.amount_sol, timestampMs: new Date(r.block_time).getTime() }));
}

/**
 * Stage 4 broad feed: baca `raw_swap_events` (diisi collector
 * broadSwapSubscriber.ts, hasil subscribe program-log DEX secara luas --
 * SIAPA SAJA, bukan cuma smart_wallets). Dipakai worker/index.ts sebagai
 * pengganti pollNewWalletEvents ketika A1_FEED_SOURCE=broad. Baris ini SUDAH
 * dalam bentuk input/output mint+amount langsung (bukan buy/sell dari sudut
 * pandang satu wallet tertentu seperti wallet_events), jadi konversi ke
 * RawSwapEvent adalah pemetaan 1:1 murni, tanpa inferensi tambahan.
 */
export interface RawSwapEventRow {
  id: number;
  tx_signature: string;
  dex: string;
  trader_address: string;
  input_mint: string;
  output_mint: string;
  input_amount: number;
  output_amount: number;
  slot: number | null;
  block_time: Date | null;
  collector_received_at: Date;
  /** Stage 5B (db/migrations/0024) -- see adapters/types.ts RawSwapEvent.quoteAmountIsolated. */
  quote_amount_isolated: boolean;
}

export async function getRawSwapEventsSince(db: Queryable, afterId: number, limit = 200): Promise<RawSwapEventRow[]> {
  const result = await db.query<RawSwapEventRow>(
    `SELECT id, tx_signature, dex, trader_address, input_mint, output_mint,
            input_amount, output_amount, slot, block_time, collector_received_at,
            quote_amount_isolated
     FROM raw_swap_events WHERE id > $1 ORDER BY id ASC LIMIT $2`,
    [afterId, limit],
  );
  return result.rows;
}

export async function getMaxRawSwapEventId(db: Queryable): Promise<number> {
  const result = await db.query<{ max_id: number | null }>(`SELECT max(id) AS max_id FROM raw_swap_events`);
  return result.rows[0]?.max_id ?? 0;
}

/** Sama seperti simulator/src/db.ts::getParameters -- baca tabel `parameters`
 * supaya perubahan lewat UI/API (parameter_log otomatis) benar-benar dipakai
 * runtime, bukan cuma default env di config.ts. */
export async function loadA1Parameters(db: Queryable): Promise<Record<string, number>> {
  const result = await db.query<{ key: string; value: number }>(
    `SELECT key, value FROM parameters WHERE key LIKE 'a1_%' AND key != 'a1_engine_enabled'`,
  );
  return Object.fromEntries(result.rows.map((r) => [r.key, r.value]));
}

export async function closePaperPosition(db: Queryable, input: PaperExitInput): Promise<{ closed: boolean }> {
  const result = await db.query(
    `UPDATE a1_positions SET
       status = 'closed', closed_at = now(), exit_price = $2, gross_pnl_pct = $3,
       fees_pct = $4, simulated_slippage_pct = $5, net_pnl_pct = $6, hold_ms = $7,
       realized_move_pct = $8, exit_reason = $9
     WHERE id = $1 AND status = 'open'`,
    [
      input.id,
      input.exitPrice,
      input.grossPnlPct,
      input.feesPct,
      input.simulatedSlippagePct,
      input.netPnlPct,
      input.holdMs,
      input.realizedMovePct,
      input.exitReason,
    ],
  );
  return { closed: (result.rowCount ?? 0) > 0 };
}
