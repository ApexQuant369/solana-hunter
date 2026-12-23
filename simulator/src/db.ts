import { Pool, types } from "pg";
import type { Position, TokenSnapshot } from "@solanahunter/shared";
import { config } from "./config.js";

// Sama seperti engine/src/db.ts -- kolom `numeric` balik sebagai string secara
// default di node-postgres, rules butuh number buat aritmatika.
types.setTypeParser(types.builtins.NUMERIC, (value) => parseFloat(value));

export const pool = new Pool({ connectionString: config.databaseUrl });

// Semua parameter numerik (mayoritas). trading_enabled (boolean) diakses terpisah
// lewat isTradingEnabled/setTradingEnabled supaya nggak perlu union type di semua
// pemanggil.
export async function getParameters(): Promise<Record<string, number>> {
  const result = await pool.query<{ key: string; value: number }>(
    `SELECT key, value FROM parameters WHERE key != 'trading_enabled'`,
  );
  return Object.fromEntries(result.rows.map((r) => [r.key, r.value]));
}

export async function isTradingEnabled(): Promise<boolean> {
  const result = await pool.query<{ value: boolean }>(`SELECT value FROM parameters WHERE key = 'trading_enabled'`);
  return result.rows[0]?.value ?? false;
}

export async function setTradingEnabled(enabled: boolean): Promise<void> {
  await pool.query(`UPDATE parameters SET value = $1 WHERE key = 'trading_enabled'`, [JSON.stringify(enabled)]);
}

export interface Candidate {
  token_mint: string;
  liquidity_usd: number | null;
  source: "pumpfun" | "raydium" | "dex";
  entry_strategy?: "momentum_rider" | "whale_follower";
  whale_signal_id?: number;
  whale_signal_score?: number;
  whale_wallet_address?: string;
  whale_entity_id?: number;
  dex_id?: string;
  buys_5m?: number;
  sells_5m?: number;
  volume_5m?: number;
  price_change_5m?: number | null;
}

export async function getWhaleCandidates(maxAgeSeconds: number): Promise<Candidate[]> {
  const result = await pool.query<Candidate>(
    `SELECT sig.token_mint, snap.liquidity_usd, t.source, 'whale_follower' AS entry_strategy,
            sig.id AS whale_signal_id, sig.signal_score AS whale_signal_score,
            sig.wallet_address AS whale_wallet_address, sig.entity_id AS whale_entity_id
     FROM whale_signals sig JOIN tokens t ON t.mint_address = sig.token_mint
     LEFT JOIN LATERAL (SELECT liquidity_usd FROM token_snapshots ts
       WHERE ts.token_mint = sig.token_mint ORDER BY ts.ts DESC LIMIT 1) snap ON true
     WHERE sig.status = 'qualified'
       AND sig.created_at >= now() - ($1 || ' seconds')::interval
       AND NOT EXISTS (SELECT 1 FROM positions p WHERE p.token_mint = sig.token_mint AND p.closed_at IS NULL)
     ORDER BY sig.signal_score DESC, sig.created_at ASC LIMIT 40`,
    [maxAgeSeconds],
  );
  return result.rows;
}

export async function markWhaleSignalOpened(signalId: number, positionId: number): Promise<void> {
  await pool.query(
    `UPDATE whale_signals SET status = 'paper_opened',
       reasons = reasons || jsonb_build_array(jsonb_build_object('position_id', $2::bigint))
     WHERE id = $1 AND status = 'qualified'`,
    [signalId, positionId],
  );
}

export async function getMomentumCandidates(input: {
  minimumBuys: number;
  minimumBuySellRatio: number;
  minimumLiquidityUsd: number;
  minimumVolume5m: number;
  minimumPriceChangePct: number;
  maximumPriceChangePct: number;
  cooldownSeconds: number;
}): Promise<Candidate[]> {
  const result = await pool.query<Candidate>(
    `WITH latest AS (
       SELECT DISTINCT ON (ms.token_mint) ms.*
       FROM momentum_snapshots ms
       WHERE ms.ts >= now() - interval '45 seconds'
       ORDER BY ms.token_mint, ms.ts DESC
     )
     SELECT l.token_mint, l.liquidity_usd, t.source, 'momentum_rider' AS entry_strategy,
            l.dex_id, l.buys_5m, l.sells_5m, l.volume_5m, l.price_change_5m
     FROM latest l
     JOIN tokens t ON t.mint_address = l.token_mint
     WHERE l.buys_5m >= $1
       AND l.buys_5m::numeric / GREATEST(l.sells_5m, 1) >= $2
       AND l.liquidity_usd >= $3
       AND l.volume_5m >= $4
       AND l.price_change_5m BETWEEN $5 AND $6
       AND NOT EXISTS (
         SELECT 1 FROM positions p WHERE p.token_mint = l.token_mint AND p.closed_at IS NULL
       )
       AND NOT EXISTS (
         SELECT 1 FROM positions p WHERE p.token_mint = l.token_mint
           AND p.opened_at >= now() - ($7 || ' seconds')::interval
       )
     ORDER BY l.price_change_5m DESC, l.buys_5m DESC, l.volume_5m DESC
     LIMIT 40`,
    [input.minimumBuys, input.minimumBuySellRatio, input.minimumLiquidityUsd,
      input.minimumVolume5m, input.minimumPriceChangePct, input.maximumPriceChangePct, input.cooldownSeconds],
  );
  return result.rows;
}

// Ambil langsung dari discovery collector supaya tidak menunggu snapshot 90 detik.
// Jupiter round-trip gate menjadi bukti bahwa market dan route jual sudah hidup.
export async function getCandidates(lookbackIso: string): Promise<Candidate[]> {
  const result = await pool.query<Candidate>(
    `SELECT t.mint_address AS token_mint, snap.liquidity_usd, t.source
     FROM tokens t
     LEFT JOIN LATERAL (
       SELECT ts.liquidity_usd, ts.ts
       FROM token_snapshots ts
       WHERE ts.token_mint = t.mint_address
       ORDER BY ts.ts DESC LIMIT 1
     ) snap ON true
     WHERE (t.first_seen_at >= $1 OR snap.ts >= $1)
       AND NOT EXISTS (SELECT 1 FROM positions p WHERE p.token_mint = t.mint_address)
     ORDER BY t.first_seen_at DESC
     LIMIT 50`,
    [lookbackIso],
  );
  return result.rows;
}

export async function getSmartWalletBuyerCount(mintAddress: string, sinceIso: string): Promise<number> {
  const result = await pool.query<{ count: string }>(
    `SELECT count(DISTINCT wallet_address) FROM wallet_events
     WHERE token_mint = $1 AND side = 'buy' AND block_time >= $2`,
    [mintAddress, sinceIso],
  );
  return Number(result.rows[0].count);
}

export async function getLatestSnapshot(mintAddress: string): Promise<TokenSnapshot | null> {
  const result = await pool.query<TokenSnapshot>(
    `SELECT * FROM token_snapshots WHERE token_mint = $1 ORDER BY ts DESC LIMIT 1`,
    [mintAddress],
  );
  return result.rows[0] ?? null;
}

export async function countOpenPositions(minimumSizeSol = 0): Promise<number> {
  const result = await pool.query<{ count: string }>(
    `SELECT count(*) FROM positions WHERE closed_at IS NULL AND size_sol >= $1`,
    [minimumSizeSol],
  );
  return Number(result.rows[0].count);
}

export async function countOpenPositionsByStrategy(strategy: string): Promise<number> {
  const result = await pool.query<{ count: string }>(
    `SELECT count(*) FROM positions WHERE closed_at IS NULL AND trigger_signal->>'strategy' = $1`,
    [strategy],
  );
  return Number(result.rows[0].count);
}

// "Hari ini" dalam UTC -- cukup buat sistem private single-user, tidak perlu timezone lokal.
export async function countTodayLosses(): Promise<number> {
  const result = await pool.query<{ count: string }>(
    `SELECT count(*) FROM positions
     WHERE closed_at >= date_trunc('day', now()) AND pnl_sol < 0`,
  );
  return Number(result.rows[0].count);
}

export async function getOpenPositions(): Promise<Position[]> {
  const result = await pool.query<Position>(
    `SELECT * FROM positions
     WHERE closed_at IS NULL
       AND trigger_signal->>'strategy' IN ('momentum_rider', 'whale_follower')
     ORDER BY CASE trigger_signal->>'strategy'
       WHEN 'whale_follower' THEN 0
       WHEN 'momentum_rider' THEN 1
       WHEN 'pumpfun_early_buyer' THEN 2
       ELSE 2 END,
       opened_at DESC`,
  );
  return result.rows;
}

export interface OpenPositionInput {
  token_mint: string;
  entry_price: number;
  entry_token_amount_raw: string;
  size_sol: number;
  simulated_slippage_pct: number | null;
  trigger_signal: Record<string, unknown>;
  score_at_entry: number;
}

export async function openPosition(input: OpenPositionInput): Promise<number> {
  const result = await pool.query<{ id: number }>(
    `INSERT INTO positions
       (token_mint, entry_price, entry_token_amount_raw, size_sol, simulated_slippage_pct, trigger_signal, score_at_entry)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id`,
    [
      input.token_mint,
      input.entry_price,
      input.entry_token_amount_raw,
      input.size_sol,
      input.simulated_slippage_pct,
      JSON.stringify(input.trigger_signal),
      input.score_at_entry,
    ],
  );
  return result.rows[0].id;
}

export async function closePosition(input: {
  id: number;
  exit_price: number;
  pnl_sol: number;
  pnl_pct: number;
  close_reason: string;
}): Promise<void> {
  await pool.query(
    `UPDATE positions
     SET closed_at = now(), exit_price = $2, pnl_sol = $3, pnl_pct = $4, close_reason = $5
     WHERE id = $1`,
    [input.id, input.exit_price, input.pnl_sol, input.pnl_pct, input.close_reason],
  );
}

// Rekalkulasi satu hari penuh bersifat idempoten: aman dipanggil ulang setelah
// retry/restart dan tidak mungkin menggandakan PnL harian.
export async function refreshDailyPnlForPosition(positionId: number): Promise<void> {
  await pool.query(
    `WITH target_day AS (
       SELECT (closed_at AT TIME ZONE 'Asia/Bangkok')::date AS trade_date
       FROM positions WHERE id = $1 AND closed_at IS NOT NULL
     ), daily AS (
       SELECT
         (p.closed_at AT TIME ZONE 'Asia/Bangkok')::date AS trade_date,
         SUM(p.pnl_sol) AS realized_pnl_sol,
         SUM(p.pnl_sol + COALESCE(f.total_fee_sol, 0)) AS gross_pnl_sol,
         SUM(COALESCE(f.total_fee_sol, 0)) AS total_fee_sol,
         COUNT(*)::integer AS trade_count,
         COUNT(*) FILTER (WHERE p.pnl_sol > 0)::integer AS win_count,
         COUNT(*) FILTER (WHERE p.pnl_sol < 0)::integer AS loss_count
       FROM positions p
       JOIN target_day td ON (p.closed_at AT TIME ZONE 'Asia/Bangkok')::date = td.trade_date
       LEFT JOIN LATERAL (
         SELECT ABS(COALESCE(SUM(vl.amount_sol) FILTER (WHERE vl.type = 'fee'), 0)) AS total_fee_sol
         FROM virtual_ledger vl WHERE vl.position_id = p.id
       ) f ON true
       WHERE p.closed_at IS NOT NULL AND p.pnl_sol IS NOT NULL
       GROUP BY (p.closed_at AT TIME ZONE 'Asia/Bangkok')::date
     )
     INSERT INTO daily_pnl (
       trade_date, realized_pnl_sol, gross_pnl_sol, total_fee_sol,
       trade_count, win_count, loss_count, updated_at
     )
     SELECT trade_date, realized_pnl_sol, gross_pnl_sol, total_fee_sol,
            trade_count, win_count, loss_count, now()
     FROM daily
     ON CONFLICT (trade_date) DO UPDATE SET
       realized_pnl_sol = EXCLUDED.realized_pnl_sol,
       gross_pnl_sol = EXCLUDED.gross_pnl_sol,
       total_fee_sol = EXCLUDED.total_fee_sol,
       trade_count = EXCLUDED.trade_count,
       win_count = EXCLUDED.win_count,
       loss_count = EXCLUDED.loss_count,
       updated_at = EXCLUDED.updated_at`,
    [positionId],
  );
}

export async function refreshAllDailyPnl(): Promise<void> {
  const result = await pool.query<{ id: number }>(
    `SELECT id FROM positions WHERE closed_at IS NOT NULL AND pnl_sol IS NOT NULL`,
  );
  const ids = [...new Set(result.rows.map((row) => row.id))];
  for (const id of ids) await refreshDailyPnlForPosition(id);
}

// Sinyal "sudah partial-TP" diturunkan dari ledger (bukan kolom baru di positions):
// entry sell-ledger-row hanya bisa muncul lewat take-profit parsial selagi posisi
// masih terbuka -- final close selalu nutup posisi di transaksi yang sama.
export async function hasPartialExit(positionId: number): Promise<boolean> {
  const result = await pool.query(
    `SELECT 1 FROM virtual_ledger WHERE position_id = $1 AND type = 'sell' LIMIT 1`,
    [positionId],
  );
  return (result.rowCount ?? 0) > 0;
}

// Fee entry (baris ledger type='fee' pertama utk posisi ini) dipakai buat menurunkan
// netSwapSol saat entry -> jumlah token yang benar-benar diterima (entry_price sudah
// didefinisikan sebagai netSwapSol/tokensReceived saat open).
export async function getEntryFeeSol(positionId: number): Promise<number> {
  const result = await pool.query<{ amount_sol: number }>(
    `SELECT amount_sol FROM virtual_ledger
     WHERE position_id = $1 AND type = 'fee' ORDER BY ts ASC LIMIT 1`,
    [positionId],
  );
  return Math.abs(result.rows[0]?.amount_sol ?? 0);
}

export async function insertLedgerEntry(input: {
  type: "deposit" | "buy" | "sell" | "fee";
  amount_sol: number;
  position_id: number | null;
}): Promise<void> {
  await pool.query(
    `INSERT INTO virtual_ledger (type, amount_sol, balance_after, position_id)
     VALUES ($1, $2, (SELECT COALESCE(
        (SELECT balance_after FROM virtual_ledger ORDER BY ts DESC, id DESC LIMIT 1), 0
      ) + $2), $3)`,
    [input.type, input.amount_sol, input.position_id],
  );
}

export async function getCurrentBalance(): Promise<number> {
  const result = await pool.query<{ balance_after: number }>(
    `SELECT balance_after FROM virtual_ledger ORDER BY ts DESC, id DESC LIMIT 1`,
  );
  return result.rows[0]?.balance_after ?? 0;
}

export async function hasAnyLedgerEntry(): Promise<boolean> {
  const result = await pool.query(`SELECT 1 FROM virtual_ledger LIMIT 1`);
  return (result.rowCount ?? 0) > 0;
}

// Jumlah semua arus SOL (buy negatif, sell positif, fee negatif) utk 1 posisi =
// pnl_sol yang benar secara otomatis, termasuk take-profit parsial kalau ada --
// satu-satunya sumber kebenaran finansial, gak perlu kolom pnl terpisah per leg.
export async function sumLedgerFlow(positionId: number): Promise<number> {
  const result = await pool.query<{ total: number }>(
    `SELECT COALESCE(SUM(amount_sol), 0) AS total FROM virtual_ledger WHERE position_id = $1`,
    [positionId],
  );
  return result.rows[0].total;
}
