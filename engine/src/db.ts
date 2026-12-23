import { Pool, types } from "pg";
import type { Token, TokenSnapshot, WalletEvent } from "@solanahunter/shared";
import { config } from "./config.js";
import { scoreDiscovery } from "./intelligence/discoveryScoring.js";

// node-postgres balikin kolom `numeric` sebagai string secara default (buat jaga
// presisi arbitrary). Rules/scoring engine butuh number buat perbandingan & aritmatika,
// jadi di-parse jadi float di level driver -- satu-satunya tempat ini perlu diatur.
types.setTypeParser(types.builtins.NUMERIC, (value) => parseFloat(value));

export const pool = new Pool({ connectionString: config.databaseUrl });

// parameters.value adalah jsonb — node-postgres otomatis parse ke tipe JS aslinya
// (number, di semua parameter fase 3 ini), jadi tidak perlu JSON.parse manual.
export async function getParameters(): Promise<Record<string, number>> {
  const result = await pool.query<{ key: string; value: number }>(`SELECT key, value FROM parameters`);
  return Object.fromEntries(result.rows.map((r) => [r.key, r.value]));
}

// Token dengan snapshot lebih baru dari evaluasi filter_results terakhirnya
// (atau belum pernah dievaluasi sama sekali).
export async function getTokensNeedingEvaluation(): Promise<string[]> {
  const result = await pool.query<{ mint_address: string }>(
    `SELECT t.mint_address
     FROM tokens t
     JOIN LATERAL (
       SELECT ts.ts FROM token_snapshots ts
       WHERE ts.token_mint = t.mint_address ORDER BY ts.ts DESC LIMIT 1
     ) latest_snap ON true
     LEFT JOIN LATERAL (
       SELECT fr.ts FROM filter_results fr
       WHERE fr.token_mint = t.mint_address ORDER BY fr.ts DESC LIMIT 1
     ) latest_filter ON true
     WHERE latest_filter.ts IS NULL OR latest_snap.ts > latest_filter.ts`,
  );
  return result.rows.map((r) => r.mint_address);
}

export async function getTokenByMint(mintAddress: string): Promise<Token | null> {
  const result = await pool.query<Token>(`SELECT * FROM tokens WHERE mint_address = $1`, [mintAddress]);
  return result.rows[0] ?? null;
}

export async function getLatestSnapshot(mintAddress: string): Promise<TokenSnapshot | null> {
  const result = await pool.query<TokenSnapshot>(
    `SELECT * FROM token_snapshots WHERE token_mint = $1 ORDER BY ts DESC LIMIT 1`,
    [mintAddress],
  );
  return result.rows[0] ?? null;
}

// Dipakai buat rule holder_growth: riwayat holder_count buat deteksi lonjakan.
export async function getSnapshotHistory(mintAddress: string, limit: number): Promise<TokenSnapshot[]> {
  const result = await pool.query<TokenSnapshot>(
    `SELECT * FROM token_snapshots WHERE token_mint = $1 ORDER BY ts DESC LIMIT $2`,
    [mintAddress, limit],
  );
  return result.rows.reverse(); // urut lama -> baru
}

export async function getSmartWalletBuys(mintAddress: string, sinceIso: string): Promise<WalletEvent[]> {
  const result = await pool.query<WalletEvent>(
    `SELECT * FROM wallet_events
     WHERE token_mint = $1 AND side = 'buy' AND block_time >= $2`,
    [mintAddress, sinceIso],
  );
  return result.rows;
}

export interface DeployerPastToken {
  mint_address: string;
  latest_liquidity_usd: number | null;
}

// Token lain sebelumnya (created_at lebih awal) dari deployer yang sama, plus
// liquidity_usd TERAKHIR yang tercatat (buat cek "semuanya mati" di rule serial_deployer).
export async function getDeployerPastTokens(
  deployerAddress: string,
  beforeCreatedAt: string,
  excludeMintAddress: string,
): Promise<DeployerPastToken[]> {
  const result = await pool.query<DeployerPastToken>(
    `SELECT t.mint_address,
            (SELECT ts.liquidity_usd FROM token_snapshots ts
             WHERE ts.token_mint = t.mint_address ORDER BY ts.ts DESC LIMIT 1) AS latest_liquidity_usd
     FROM tokens t
     WHERE t.deployer_address = $1
       AND t.mint_address != $2
       AND t.created_at IS NOT NULL
       AND t.created_at < $3`,
    [deployerAddress, excludeMintAddress, beforeCreatedAt],
  );
  return result.rows;
}

export interface FilterResultInput {
  token_mint: string;
  passed_hard_filter: boolean;
  reject_reason: string | null;
  score: number | null;
  score_breakdown: Record<string, number> | null;
}

export async function insertFilterResult(input: FilterResultInput): Promise<void> {
  await pool.query(
    `INSERT INTO filter_results (token_mint, passed_hard_filter, reject_reason, score, score_breakdown)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      input.token_mint,
      input.passed_hard_filter,
      input.reject_reason,
      input.score,
      input.score_breakdown ? JSON.stringify(input.score_breakdown) : null,
    ],
  );
}

export interface UnprocessedWhaleBuy {
  wallet_event_id: number;
  entity_id: number;
  wallet_address: string;
  token_mint: string;
  block_time: string;
  amount_sol: number;
  hop_depth: number;
  funding_confidence: number;
  rolling_pnl_30d: number | null;
  win_rate_30d: number | null;
}

export async function getUnprocessedWhaleBuys(limit = 100): Promise<UnprocessedWhaleBuy[]> {
  const result = await pool.query<UnprocessedWhaleBuy>(
    `SELECT we.id AS wallet_event_id, wem.entity_id, we.wallet_address, we.token_mint,
            we.block_time, we.amount_sol, wem.hop_depth, wem.confidence AS funding_confidence,
            sw.rolling_pnl_30d, sw.win_rate_30d
     FROM wallet_events we
     JOIN wallet_entity_members wem ON wem.address = we.wallet_address
     JOIN smart_wallets sw ON sw.address = we.wallet_address
     LEFT JOIN whale_signals sig ON sig.wallet_event_id = we.id
     WHERE we.side = 'buy' AND sig.id IS NULL
     ORDER BY we.block_time ASC LIMIT $1`,
    [limit],
  );
  return result.rows;
}

export async function insertWhaleSignal(input: UnprocessedWhaleBuy & {
  wallet_quality_score: number;
  signal_score: number;
  status: "qualified" | "rejected";
  reasons: string[];
}): Promise<void> {
  await pool.query(
    `INSERT INTO whale_signals
      (entity_id,wallet_event_id,wallet_address,token_mint,observed_at,funding_confidence,
       wallet_quality_score,signal_score,status,reasons)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (wallet_event_id) DO NOTHING`,
    [input.entity_id, input.wallet_event_id, input.wallet_address, input.token_mint,
      input.block_time, input.funding_confidence, input.wallet_quality_score,
      input.signal_score, input.status, JSON.stringify(input.reasons)],
  );
}

export interface DiscoveryToken { token_mint: string; entry_price_usd: number | null; }
export async function getDiscoveryToken(lookbackHours: number, minLiquidityUsd: number): Promise<DiscoveryToken | null> {
  const result = await pool.query<DiscoveryToken>(
    `SELECT t.mint_address AS token_mint, snap.price_usd AS entry_price_usd
     FROM tokens t JOIN LATERAL (SELECT price_usd, liquidity_usd FROM token_snapshots ts
       WHERE ts.token_mint=t.mint_address ORDER BY ts.ts DESC LIMIT 1) snap ON true
     LEFT JOIN wallet_discovery_scans scan ON scan.token_mint=t.mint_address
     WHERE (scan.token_mint IS NULL OR (scan.status='failed' AND scan.scanned_at < now()-interval '2 minutes'))
       AND t.first_seen_at >= now()-($1||' hours')::interval
       AND snap.liquidity_usd >= $2 ORDER BY t.first_seen_at DESC LIMIT 1`,
    [lookbackHours, minLiquidityUsd],
  );
  return result.rows[0] ?? null;
}

export async function recordDiscoveryScan(token: DiscoveryToken, wallets: string[], status: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO wallet_discovery_scans(token_mint,buyer_count,status) VALUES($1,$2,$3)
       ON CONFLICT(token_mint) DO UPDATE SET scanned_at=now(),buyer_count=$2,status=$3`,
      [token.token_mint, wallets.length, status],
    );
    for (const wallet of wallets) await client.query(
      `INSERT INTO wallet_discovery_observations(wallet_address,token_mint,entry_price_usd)
       VALUES($1,$2,$3) ON CONFLICT(wallet_address,token_mint) DO NOTHING`,
      [wallet, token.token_mint, token.entry_price_usd],
    );
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}

export async function refreshDiscoveryCandidates(params: Record<string, number>): Promise<void> {
  const rows = await pool.query<{ wallet_address: string; distinct_tokens: number; winning_tokens: number; win_rate: number; average_return_pct: number }>(
    `SELECT o.wallet_address, count(*)::int AS distinct_tokens,
       count(*) FILTER (WHERE perf.return_pct >= $1)::int AS winning_tokens,
       100.0*count(*) FILTER (WHERE perf.return_pct >= $1)/GREATEST(count(*),1) AS win_rate,
       COALESCE(avg(perf.return_pct),0) AS average_return_pct
     FROM wallet_discovery_observations o
     LEFT JOIN LATERAL (SELECT 100*(max(ts.price_usd)/NULLIF(o.entry_price_usd,0)-1) AS return_pct
       FROM token_snapshots ts WHERE ts.token_mint=o.token_mint AND ts.ts>=o.observed_at) perf ON true
     GROUP BY o.wallet_address`,
    [params.wallet_discovery_winner_return_pct],
  );
  for (const row of rows.rows) {
    const score = scoreDiscovery({ distinctTokens: row.distinct_tokens, winRate: row.win_rate, averageReturnPct: row.average_return_pct });
    const qualified = row.distinct_tokens >= params.wallet_discovery_min_distinct_tokens && row.win_rate >= params.wallet_discovery_min_win_rate_pct && score >= params.wallet_discovery_min_score;
    const status = qualified ? "qualified" : "observing";
    await pool.query(
      `INSERT INTO wallet_discovery_candidates(wallet_address,distinct_tokens,winning_tokens,win_rate,average_return_pct,discovery_score,status,evidence)
       VALUES($1,$2,$3,$4,$5,$6,$7,jsonb_build_object('method','repeat_early_buyer'))
       ON CONFLICT(wallet_address) DO UPDATE SET last_seen=now(),distinct_tokens=$2,winning_tokens=$3,win_rate=$4,average_return_pct=$5,discovery_score=$6,status=CASE WHEN wallet_discovery_candidates.status='promoted' THEN 'promoted' ELSE $7 END,evidence=EXCLUDED.evidence`,
      [row.wallet_address,row.distinct_tokens,row.winning_tokens,row.win_rate,row.average_return_pct,score,status],
    );
    if (qualified) await promoteDiscoveredWallet(row.wallet_address, score);
  }
}

async function promoteDiscoveredWallet(address: string, score: number): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`INSERT INTO smart_wallets(address,label,wallet_group,is_active) VALUES($1,$2,'early_accumulator',true) ON CONFLICT(address) DO UPDATE SET is_active=true`, [address, `Auto whale ${address.slice(0,4)}…${address.slice(-4)}`]);
    const entity = await client.query<{id:number}>(`INSERT INTO wallet_entities(root_address,label,confidence,status) VALUES($1,$2,$3,'qualified') ON CONFLICT(root_address) DO UPDATE SET confidence=GREATEST(wallet_entities.confidence,$3),status='qualified',updated_at=now() RETURNING id`, [address, `Auto whale ${address.slice(0,4)}…${address.slice(-4)}`, score]);
    await client.query(`INSERT INTO wallet_entity_members(entity_id,address,role,hop_depth,confidence) VALUES($1,$2,'root',0,$3) ON CONFLICT DO NOTHING`, [entity.rows[0].id,address,score]);
    await client.query(`UPDATE wallet_discovery_candidates SET status='promoted' WHERE wallet_address=$1`, [address]);
    await client.query("COMMIT");
  } catch(error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}
