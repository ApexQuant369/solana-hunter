import { Pool, types } from "pg";
import type { FilterResult, Parameter, ParameterLogEntry, Position, Token, TokenSnapshot } from "@solanahunter/shared";
import type { WalletEntity, WhaleSignal } from "@solanahunter/shared";
import { config } from "./config.js";

// Sama seperti engine & simulator -- kolom `numeric` balik sebagai string secara
// default di node-postgres, endpoint stats butuh number buat aritmatika/JSON.
types.setTypeParser(types.builtins.NUMERIC, (value) => parseFloat(value));

export const pool = new Pool({ connectionString: config.databaseUrl });
export const a1Pool = new Pool({ connectionString: config.a1DatabaseUrl ?? config.databaseUrl });

export interface A1Overview {
  mode: "shadow" | "paper";
  opportunities_total: number;
  accepted_total: number;
  rejected_total: number;
  incomplete_total: number;
  open_positions: number;
  closed_positions: number;
  latest_event_at: string | null;
  latest_session: null | { shadow_session_id: string; started_at: string; ended_at: string | null; status: string };
  counters: Record<string, number> | null;
}

export async function getA1Overview(): Promise<A1Overview> {
  const [counts, session] = await Promise.all([
    a1Pool.query<{
      opportunities_total: number; accepted_total: number; rejected_total: number; incomplete_total: number;
      open_positions: number; closed_positions: number; latest_event_at: string | null;
    }>(`SELECT
      (SELECT count(*)::int FROM a1_opportunities) opportunities_total,
      (SELECT count(*)::int FROM a1_opportunities WHERE status='ACCEPTED') accepted_total,
      (SELECT count(*)::int FROM a1_opportunities WHERE status='REJECTED') rejected_total,
      (SELECT count(*)::int FROM a1_opportunities WHERE status='INCOMPLETE') incomplete_total,
      (SELECT count(*)::int FROM a1_positions WHERE status='open') open_positions,
      (SELECT count(*)::int FROM a1_positions WHERE status='closed') closed_positions,
      (SELECT max(detected_at) FROM a1_opportunities) latest_event_at`),
    a1Pool.query<{ shadow_session_id: string; started_at: string; ended_at: string | null; status: string }>(
      `SELECT shadow_session_id,started_at,ended_at,status FROM a1_shadow_sessions ORDER BY started_at DESC LIMIT 1`,
    ),
  ]);
  const latestSession = session.rows[0] ?? null;
  const counterResult = latestSession ? await a1Pool.query<Record<string, number>>(
    `SELECT provider_events_received,cheap_filter_candidates,queue_dropped,parse_success,parse_failure,
      duplicates,normalized_swaps,enrichment_ready,enrichment_incomplete,a1_accepted,a1_rejected,paper_entries,paper_exits
     FROM a1_shadow_session_counters WHERE shadow_session_id=$1`, [latestSession.shadow_session_id],
  ) : { rows: [] as Record<string, number>[] };
  return { mode: config.a1DatabaseUrl ? "shadow" : "paper", ...counts.rows[0], latest_session: latestSession, counters: counterResult.rows[0] ?? null };
}

export async function getA1Opportunities(limit = 100): Promise<Record<string, unknown>[]> {
  return (await a1Pool.query(
    `SELECT id,signature,mint_address,status,side,trade_usd,pool_liquidity_usd,trade_to_liquidity_ratio,
      estimated_impact_pct,buy_pressure,remaining_impact_pct,a1_score,expected_net_edge_pct,
      rejection_reasons,dex,confidence,total_latency_ms,detected_at
     FROM a1_opportunities ORDER BY detected_at DESC LIMIT $1`, [limit],
  )).rows as Record<string, unknown>[];
}

export async function getA1Positions(limit = 100): Promise<Record<string, unknown>[]> {
  return (await a1Pool.query(
    `SELECT p.*,o.signature,o.dex FROM a1_positions p JOIN a1_opportunities o ON o.id=p.opportunity_id
     ORDER BY p.opened_at DESC LIMIT $1`, [limit],
  )).rows as Record<string, unknown>[];
}

export async function getA1Sessions(limit = 25): Promise<Record<string, unknown>[]> {
  return (await a1Pool.query(
    `SELECT s.*,c.provider_events_received,c.cheap_filter_candidates,c.queue_dropped,c.parse_success,
      c.parse_failure,c.duplicates,c.normalized_swaps,c.enrichment_ready,c.enrichment_incomplete,
      c.a1_accepted,c.a1_rejected,c.paper_entries,c.paper_exits
     FROM a1_shadow_sessions s LEFT JOIN a1_shadow_session_counters c USING (shadow_session_id)
     ORDER BY s.started_at DESC LIMIT $1`, [limit],
  )).rows as Record<string, unknown>[];
}

export interface DailyPnl {
  trade_date: string;
  realized_pnl_sol: number;
  gross_pnl_sol: number;
  total_fee_sol: number;
  trade_count: number;
  win_count: number;
  loss_count: number;
  updated_at: string;
}

export async function getDailyPnl(limit = 30): Promise<DailyPnl[]> {
  const result = await pool.query<DailyPnl>(
    `SELECT trade_date::text AS trade_date, realized_pnl_sol, gross_pnl_sol, total_fee_sol,
            trade_count, win_count, loss_count, updated_at
     FROM daily_pnl ORDER BY trade_date DESC LIMIT $1`,
    [limit],
  );
  return result.rows;
}

// Saldo virtual saat ini (baris terakhir virtual_ledger) -- endpoint ringan
// khusus (bukan lewat /stats/overview) supaya Nav bisa nampilin ini di semua
// halaman tanpa nge-load seluruh kalkulasi statistik tiap render.
export async function getCurrentBalance(): Promise<number> {
  const result = await pool.query<{ balance_after: number }>(
    `SELECT balance_after FROM virtual_ledger ORDER BY ts DESC, id DESC LIMIT 1`,
  );
  return result.rows[0]?.balance_after ?? 0;
}

export async function getClosedPaperPositions(): Promise<Position[]> {
  const result = await pool.query<Position>(
    `SELECT * FROM positions WHERE mode = 'paper' AND closed_at IS NOT NULL ORDER BY closed_at`,
  );
  return result.rows;
}

export interface PositionsPage {
  rows: PositionWithFinancials[];
  total: number;
}

export interface PositionWithFinancials extends Position {
  entry_fee_sol: number;
  exit_fee_sol: number;
  total_fee_sol: number;
  gross_pnl_sol: number;
}

const POSITION_WITH_FINANCIALS = `
  SELECT p.*,
    COALESCE(f.entry_fee_sol, 0) AS entry_fee_sol,
    COALESCE(f.total_fee_sol - f.entry_fee_sol, 0) AS exit_fee_sol,
    COALESCE(f.total_fee_sol, 0) AS total_fee_sol,
    COALESCE(f.gross_pnl_sol, 0) AS gross_pnl_sol
  FROM positions p
  LEFT JOIN LATERAL (
    SELECT
      COALESCE(ABS((
        SELECT vl_first.amount_sol
        FROM virtual_ledger vl_first
        WHERE vl_first.position_id = p.id AND vl_first.type = 'fee'
        ORDER BY vl_first.ts, vl_first.id LIMIT 1
      )), 0) AS entry_fee_sol,
      COALESCE(ABS(SUM(vl.amount_sol) FILTER (WHERE vl.type = 'fee')), 0) AS total_fee_sol,
      COALESCE(SUM(vl.amount_sol) FILTER (WHERE vl.type IN ('buy', 'sell')), 0) AS gross_pnl_sol
    FROM virtual_ledger vl
    WHERE vl.position_id = p.id
  ) f ON true`;

export async function getPositionsPage(input: {
  status: "open" | "closed";
  limit: number;
  offset: number;
}): Promise<PositionsPage> {
  const statusClause = input.status === "open" ? "closed_at IS NULL" : "closed_at IS NOT NULL";
  const rows = await pool.query<PositionWithFinancials>(
    `${POSITION_WITH_FINANCIALS} WHERE ${statusClause} ORDER BY opened_at DESC LIMIT $1 OFFSET $2`,
    [input.limit, input.offset],
  );
  const total = await pool.query<{ count: string }>(`SELECT count(*) FROM positions WHERE ${statusClause}`);
  return { rows: rows.rows, total: Number(total.rows[0].count) };
}

export async function getPositionById(id: number): Promise<Position | null> {
  const result = await pool.query<PositionWithFinancials>(`${POSITION_WITH_FINANCIALS} WHERE p.id = $1`, [id]);
  return result.rows[0] ?? null;
}

// Dipakai buat hitung unrealized PnL posisi terbuka (GET /positions?status=open) --
// sama seperti pola di simulator/src/db.ts (getEntryFeeSol, hasPartialExit).
export async function getParametersMap(): Promise<Record<string, number>> {
  const result = await pool.query<{ key: string; value: number }>(
    `SELECT key, value FROM parameters WHERE key != 'trading_enabled'`,
  );
  return Object.fromEntries(result.rows.map((r) => [r.key, r.value]));
}

export async function getEntryFeeSol(positionId: number): Promise<number> {
  const result = await pool.query<{ amount_sol: number }>(
    `SELECT amount_sol FROM virtual_ledger WHERE position_id = $1 AND type = 'fee' ORDER BY ts ASC LIMIT 1`,
    [positionId],
  );
  return Math.abs(result.rows[0]?.amount_sol ?? 0);
}

export async function hasPartialExit(positionId: number): Promise<boolean> {
  const result = await pool.query(
    `SELECT 1 FROM virtual_ledger WHERE position_id = $1 AND type = 'sell' LIMIT 1`,
    [positionId],
  );
  return (result.rowCount ?? 0) > 0;
}

export interface EquityPoint {
  ts: string;
  balance: number;
}

// Seluruh saldo berjalan virtual_ledger, urut waktu -- dasar equity curve chart
// (fase 6) & max drawdown. Semua baris saat ini otomatis mode=paper (simulator
// belum bisa live), jadi tidak perlu join ke positions buat filter mode.
export async function getEquityCurve(): Promise<EquityPoint[]> {
  const result = await pool.query<{ ts: string; balance_after: number }>(
    `SELECT ts, balance_after FROM virtual_ledger ORDER BY ts, id`,
  );
  return result.rows.map((r) => ({ ts: r.ts, balance: r.balance_after }));
}

export async function getToken(mintAddress: string): Promise<Token | null> {
  const result = await pool.query<Token>(`SELECT * FROM tokens WHERE mint_address = $1`, [mintAddress]);
  return result.rows[0] ?? null;
}

// Snapshot terdekat SEBELUM/SAAT posisi dibuka -- representasi "kondisi token saat entry".
export async function getSnapshotAtOrBefore(mintAddress: string, ts: string): Promise<TokenSnapshot | null> {
  const result = await pool.query<TokenSnapshot>(
    `SELECT * FROM token_snapshots WHERE token_mint = $1 AND ts <= $2 ORDER BY ts DESC LIMIT 1`,
    [mintAddress, ts],
  );
  return result.rows[0] ?? null;
}

export async function getLatestSnapshot(mintAddress: string): Promise<TokenSnapshot | null> {
  const result = await pool.query<TokenSnapshot>(
    `SELECT * FROM token_snapshots WHERE token_mint = $1 ORDER BY ts DESC LIMIT 1`,
    [mintAddress],
  );
  return result.rows[0] ?? null;
}

export interface LiveCandidate extends FilterResult {
  symbol: string | null;
  name: string | null;
  image_uri: string | null;
  source: string;
  first_seen_at: string;
  liquidity_usd: number | null;
  smart_wallet_count: number;
}

// liquidity_usd (dari snapshot terbaru) & smart_wallet_count (unique buyer dalam
// window yang sama dengan scoring fase 3) gak ada langsung di filter_results --
// dibutuhkan buat kolom live feed fase 6 ("jumlah smart wallet masuk", "liquidity"),
// jadi di-JOIN/subquery di sini. windowParamIndex = posisi placeholder $N buat
// smart_wallet_window_minutes (beda-beda tergantung berapa param lain di query induk).
function candidateSelectExtra(windowParamIndex: number): string {
  return `
    (SELECT ts.liquidity_usd FROM token_snapshots ts
     WHERE ts.token_mint = t.mint_address ORDER BY ts.ts DESC LIMIT 1) AS liquidity_usd,
    (SELECT count(DISTINCT we.wallet_address) FROM wallet_events we
     WHERE we.token_mint = t.mint_address AND we.side = 'buy'
       AND we.block_time >= now() - ($${windowParamIndex} || ' minutes')::interval) AS smart_wallet_count
  `;
}

// Evaluasi TERBARU per token (dalam window) -- SEMUA hasil (lolos maupun reject),
// bukan tiap baris filter_results (engine re-evaluasi tiap token berkali-kali
// tiap ada snapshot baru). Dibatasi LIMIT + urut waktu terbaru dulu karena ini
// "feed" (live activity), bukan arsip -- mayoritas evaluasi reject, jadi tanpa
// batas bisa jadi ratusan baris per jam dan query per-baris (candidateSelectExtra)
// jadi berat.
export async function getLiveCandidates(
  sinceIso: string,
  smartWalletWindowMinutes: number,
  limit: number,
): Promise<LiveCandidate[]> {
  const result = await pool.query<LiveCandidate>(
    `WITH latest AS (
       SELECT DISTINCT ON (token_mint) *
       FROM filter_results
       WHERE ts >= $1
       ORDER BY token_mint, ts DESC
     )
     SELECT l.*, t.symbol, t.name, t.image_uri, t.source, t.first_seen_at, ${candidateSelectExtra(2)}
     FROM latest l
     JOIN tokens t ON t.mint_address = l.token_mint
     ORDER BY l.ts DESC
     LIMIT $3`,
    [sinceIso, smartWalletWindowMinutes, limit],
  );
  return result.rows;
}

export async function getParameters(): Promise<Parameter[]> {
  const result = await pool.query<Parameter>(`SELECT * FROM parameters ORDER BY key`);
  return result.rows;
}

export async function getParameter(key: string): Promise<Parameter | null> {
  const result = await pool.query<Parameter>(`SELECT * FROM parameters WHERE key = $1`, [key]);
  return result.rows[0] ?? null;
}

// changed_via='ui' -- trigger parameter_log (fase 1) baca session var ini, kalau
// tidak di-set jatuh ke default 'manual'. Semua PATCH lewat API ini datang dari
// dashboard/klien HTTP, jadi selalu 'ui'.
export async function updateParameter(key: string, value: unknown): Promise<Parameter | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SET LOCAL solanahunter.changed_via = 'ui'`);
    const result = await client.query<Parameter>(
      `UPDATE parameters SET value = $2 WHERE key = $1 RETURNING *`,
      [key, JSON.stringify(value)],
    );
    await client.query("COMMIT");
    return result.rows[0] ?? null;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function getParameterLog(limit: number): Promise<ParameterLogEntry[]> {
  const result = await pool.query<ParameterLogEntry>(
    `SELECT * FROM parameter_log ORDER BY ts DESC LIMIT $1`,
    [limit],
  );
  return result.rows;
}

// Push WS "candidate" buat SEMUA evaluasi baru (lolos maupun reject) -- dashboard
// yang nentuin baris mana yang di-highlight (cuma yang lolos), lihat page.tsx.
export async function getNewCandidatesSince(sinceIso: string, smartWalletWindowMinutes: number): Promise<LiveCandidate[]> {
  const result = await pool.query<LiveCandidate>(
    `SELECT fr.*, t.symbol, t.name, t.image_uri, t.source, t.first_seen_at, ${candidateSelectExtra(2)}
     FROM filter_results fr
     JOIN tokens t ON t.mint_address = fr.token_mint
     WHERE fr.ts > $1
     ORDER BY fr.ts`,
    [sinceIso, smartWalletWindowMinutes],
  );
  return result.rows;
}

export async function getPositionsOpenedSince(sinceIso: string): Promise<Position[]> {
  const result = await pool.query<Position>(`SELECT * FROM positions WHERE opened_at > $1 ORDER BY opened_at`, [
    sinceIso,
  ]);
  return result.rows;
}

export async function getPositionsClosedSince(sinceIso: string): Promise<Position[]> {
  const result = await pool.query<Position>(
    `SELECT * FROM positions WHERE closed_at > $1 ORDER BY closed_at`,
    [sinceIso],
  );
  return result.rows;
}

export interface WhaleSignalView extends WhaleSignal {
  entity_label: string | null; entity_root_address: string; symbol: string | null;
  name: string | null; image_uri: string | null; amount_sol: number; hop_depth: number;
}
export async function getWhaleSignals(limit: number, status?: string): Promise<WhaleSignalView[]> {
  const result = await pool.query<WhaleSignalView>(
    `SELECT sig.*, ent.label AS entity_label, ent.root_address AS entity_root_address,
            t.symbol, t.name, t.image_uri, we.amount_sol, wem.hop_depth
     FROM whale_signals sig JOIN wallet_entities ent ON ent.id = sig.entity_id
     JOIN wallet_events we ON we.id = sig.wallet_event_id
     JOIN wallet_entity_members wem ON wem.entity_id = sig.entity_id AND wem.address = sig.wallet_address
     LEFT JOIN tokens t ON t.mint_address = sig.token_mint
     WHERE ($2::text IS NULL OR sig.status = $2) ORDER BY sig.created_at DESC LIMIT $1`,
    [limit, status ?? null],
  );
  return result.rows;
}
export interface WalletEntityView extends WalletEntity { member_count: number; funding_edge_count: number; latest_activity: string | null; }
export async function getWalletEntities(): Promise<WalletEntityView[]> {
  const result = await pool.query<WalletEntityView>(
    `SELECT ent.*, count(DISTINCT wem.address)::int AS member_count,
            count(DISTINCT wfe.id)::int AS funding_edge_count, max(wfe.block_time) AS latest_activity
     FROM wallet_entities ent LEFT JOIN wallet_entity_members wem ON wem.entity_id = ent.id
     LEFT JOIN wallet_funding_edges wfe ON wfe.entity_id = ent.id
     GROUP BY ent.id ORDER BY latest_activity DESC NULLS LAST`,
  );
  return result.rows;
}

export interface WalletEntityDetail {
  entity: WalletEntityView & { source: string; gmgn_trade_count: number; gmgn_last_seen: string | null };
  members: Array<{ address: string; role: string; hop_depth: number; confidence: number; discovered_at: string }>;
  funding_edges: Array<{ source_address: string; target_address: string; amount_sol: number; tx_signature: string; block_time: string; hop_depth: number }>;
  recent_trades: Array<{ transaction_hash: string; token_mint: string; symbol: string | null; image_uri: string | null; side: string; amount_usd: number | null; price_usd: number | null; traded_at: string }>;
  recent_onchain_events: Array<{ tx_signature: string; wallet_address: string; token_mint: string; symbol: string | null; image_uri: string | null; side: string; amount_sol: number; block_time: string }>;
}

export async function getWalletEntityDetail(id: number): Promise<WalletEntityDetail | null> {
  const entityResult = await pool.query<WalletEntityDetail["entity"]>(
    `SELECT ent.*, count(DISTINCT wem.address)::int AS member_count,
       count(DISTINCT wfe.id)::int AS funding_edge_count, max(wfe.block_time) AS latest_activity,
       COALESCE(max(ewl.provider),'manual/discovery') AS source,
       count(DISTINCT gse.id)::int AS gmgn_trade_count, max(gse.traded_at) AS gmgn_last_seen
     FROM wallet_entities ent
     LEFT JOIN wallet_entity_members wem ON wem.entity_id=ent.id
     LEFT JOIN wallet_funding_edges wfe ON wfe.entity_id=ent.id
     LEFT JOIN external_wallet_labels ewl ON ewl.wallet_address=ent.root_address
     LEFT JOIN gmgn_smart_money_events gse ON gse.maker_address=ent.root_address
     WHERE ent.id=$1 GROUP BY ent.id`,
    [id],
  );
  const entity = entityResult.rows[0];
  if (!entity) return null;
  const [members, edges, trades, onchainEvents] = await Promise.all([
    pool.query<WalletEntityDetail["members"][number]>(
      `SELECT address,role,hop_depth,confidence,discovered_at FROM wallet_entity_members
       WHERE entity_id=$1 ORDER BY hop_depth,discovered_at DESC`, [id]),
    pool.query<WalletEntityDetail["funding_edges"][number]>(
      `SELECT source_address,target_address,amount_sol,tx_signature,block_time,hop_depth
       FROM wallet_funding_edges WHERE entity_id=$1 ORDER BY block_time DESC LIMIT 50`, [id]),
    pool.query<WalletEntityDetail["recent_trades"][number]>(
      `SELECT g.transaction_hash,g.token_mint,COALESCE(t.symbol,g.token_symbol) AS symbol,t.image_uri,
        g.side,g.amount_usd,g.price_usd,g.traded_at
       FROM gmgn_smart_money_events g LEFT JOIN tokens t ON t.mint_address=g.token_mint
       WHERE g.maker_address=$1 ORDER BY g.traded_at DESC LIMIT 50`, [entity.root_address]),
    pool.query<WalletEntityDetail["recent_onchain_events"][number]>(
      `SELECT we.tx_signature,we.wallet_address,we.token_mint,t.symbol,t.image_uri,we.side,we.amount_sol,we.block_time
       FROM wallet_events we
       JOIN wallet_entity_members wem ON wem.address=we.wallet_address
       LEFT JOIN tokens t ON t.mint_address=we.token_mint
       WHERE wem.entity_id=$1 ORDER BY we.block_time DESC LIMIT 50`, [id]),
  ]);
  return { entity, members: members.rows, funding_edges: edges.rows, recent_trades: trades.rows, recent_onchain_events: onchainEvents.rows };
}

export async function createRootWalletEntity(address: string, label: string | null): Promise<WalletEntity> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO smart_wallets (address,label,wallet_group,is_active)
       VALUES ($1,$2,'early_accumulator',true)
       ON CONFLICT (address) DO UPDATE SET label = COALESCE(EXCLUDED.label, smart_wallets.label), is_active = true`,
      [address, label],
    );
    const entity = await client.query<WalletEntity>(
      `INSERT INTO wallet_entities (root_address,label,confidence,status)
       VALUES ($1,$2,100,'watching')
       ON CONFLICT (root_address) DO UPDATE SET label = COALESCE(EXCLUDED.label,wallet_entities.label), updated_at = now()
       RETURNING *`,
      [address, label],
    );
    await client.query(
      `INSERT INTO wallet_entity_members (entity_id,address,role,hop_depth,confidence)
       VALUES ($1,$2,'root',0,100) ON CONFLICT DO NOTHING`,
      [entity.rows[0].id, address],
    );
    await client.query("COMMIT");
    return entity.rows[0];
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}

export interface DiscoveryCandidateView { wallet_address: string; distinct_tokens: number; winning_tokens: number; win_rate: number; average_return_pct: number; discovery_score: number; status: string; last_seen: string; }
export async function getDiscoveryCandidates(): Promise<DiscoveryCandidateView[]> {
  const result = await pool.query<DiscoveryCandidateView>(
    `SELECT wallet_address,distinct_tokens,winning_tokens,win_rate,average_return_pct,discovery_score,status,last_seen
     FROM wallet_discovery_candidates ORDER BY CASE status WHEN 'qualified' THEN 0 WHEN 'promoted' THEN 1 ELSE 2 END, discovery_score DESC LIMIT 100`,
  );
  return result.rows;
}

export interface DiscoveryTokenView {
  token_mint: string; symbol: string | null; name: string | null; image_uri: string | null; observed_at: string;
  entry_price_usd: number | null; current_price_usd: number | null;
  highest_price_usd: number | null; return_pct: number | null;
}
export async function getDiscoveryCandidateTokens(wallet: string): Promise<DiscoveryTokenView[]> {
  const result = await pool.query<DiscoveryTokenView>(
    `SELECT o.token_mint,t.symbol,t.name,t.image_uri,o.observed_at,o.entry_price_usd,
       latest.price_usd AS current_price_usd,perf.highest_price_usd,
       CASE WHEN o.entry_price_usd > 0 THEN 100*(perf.highest_price_usd/o.entry_price_usd-1) END AS return_pct
     FROM wallet_discovery_observations o JOIN tokens t ON t.mint_address=o.token_mint
     LEFT JOIN LATERAL (SELECT price_usd FROM token_snapshots ts WHERE ts.token_mint=o.token_mint ORDER BY ts.ts DESC LIMIT 1) latest ON true
     LEFT JOIN LATERAL (SELECT max(price_usd) AS highest_price_usd FROM token_snapshots ts WHERE ts.token_mint=o.token_mint AND ts.ts>=o.observed_at) perf ON true
     WHERE o.wallet_address=$1 ORDER BY o.observed_at DESC`,
    [wallet],
  );
  return result.rows;
}
