import { Pool } from "pg";
import type { SmartWallet, Token, TokenSource, WalletEventSide } from "@solanahunter/shared";
import { config } from "./config.js";

export const pool = new Pool({ connectionString: config.databaseUrl });

export interface NewTokenInput {
  mint_address: string;
  symbol?: string | null;
  name?: string | null;
  created_at?: string | null;
  deployer_address?: string | null;
  mint_authority_revoked?: boolean;
  freeze_authority_revoked?: boolean;
  source: TokenSource;
}

// ON CONFLICT DO NOTHING: token pertama kali terlihat (via pump.fun atau langsung di
// Raydium) yang menang menentukan `source` dan data dasarnya. Update authority/deployer
// dilakukan lewat updateTokenAuthorities setelah lookup RPC, bukan di sini.
export async function upsertToken(input: NewTokenInput): Promise<boolean> {
  const result = await pool.query(
    `INSERT INTO tokens (mint_address, symbol, name, created_at, deployer_address,
       mint_authority_revoked, freeze_authority_revoked, source)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (mint_address) DO NOTHING
     RETURNING mint_address`,
    [
      input.mint_address,
      input.symbol ?? null,
      input.name ?? null,
      input.created_at ?? null,
      input.deployer_address ?? null,
      input.mint_authority_revoked ?? false,
      input.freeze_authority_revoked ?? false,
      input.source,
    ],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function updateTokenAuthorities(
  mintAddress: string,
  deployerAddress: string | null,
  mintAuthorityRevoked: boolean,
  freezeAuthorityRevoked: boolean,
): Promise<void> {
  await pool.query(
    `UPDATE tokens
     SET deployer_address = COALESCE(deployer_address, $2),
         mint_authority_revoked = $3,
         freeze_authority_revoked = $4
     WHERE mint_address = $1`,
    [mintAddress, deployerAddress, mintAuthorityRevoked, freezeAuthorityRevoked],
  );
}

export async function updateTokenMetadata(
  mintAddress: string,
  symbol: string | null,
  name: string | null,
  imageUri: string | null = null,
  metadataUri: string | null = null,
): Promise<void> {
  await pool.query(
    `UPDATE tokens SET symbol = CASE
                         WHEN symbol IS NULL OR trim(symbol) = '' OR lower(symbol) IN ('unknown', 'unk')
                         THEN COALESCE($2, symbol) ELSE symbol END,
                       name = CASE
                         WHEN name IS NULL OR trim(name) = '' OR lower(name) IN ('unknown', 'unknown token')
                         THEN COALESCE($3, name) ELSE name END,
                       image_uri = COALESCE($4, image_uri),
                       metadata_uri = COALESCE($5, metadata_uri),
                       metadata_checked_at = now()
     WHERE mint_address = $1`,
    [mintAddress, symbol, name, imageUri, metadataUri],
  );
}

export async function getTokensMissingMetadata(limit: number): Promise<string[]> {
  const result = await pool.query<{ mint_address: string }>(
    `WITH relevant_events AS (
       SELECT token_mint, created_at AS seen_at FROM whale_signals
       UNION ALL SELECT token_mint, observed_at AS seen_at FROM wallet_discovery_observations
       UNION ALL SELECT token_mint, block_time AS seen_at FROM wallet_events
     ), relevant_mints AS (
       SELECT token_mint, max(seen_at) AS last_relevant_at
       FROM relevant_events GROUP BY token_mint
     )
     SELECT t.mint_address FROM tokens t
     LEFT JOIN relevant_mints relevant ON relevant.token_mint = t.mint_address
     WHERE (t.image_uri IS NULL OR t.symbol IS NULL OR t.name IS NULL)
       AND (t.metadata_checked_at IS NULL OR t.metadata_checked_at < now() - interval '6 hours')
     ORDER BY (relevant.token_mint IS NULL), relevant.last_relevant_at DESC NULLS LAST,
              t.metadata_checked_at NULLS FIRST, t.first_seen_at DESC
     LIMIT $1`,
    [limit],
  );
  return result.rows.map((row) => row.mint_address);
}

export async function insertWalletEvent(event: {
  wallet_address: string;
  token_mint: string;
  side: WalletEventSide;
  amount_sol: number;
  amount_token: number;
  tx_signature: string;
  block_time: string;
}): Promise<boolean> {
  const result = await pool.query(
    `INSERT INTO wallet_events
       (wallet_address, token_mint, side, amount_sol, amount_token, tx_signature, block_time)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (tx_signature) DO NOTHING
     RETURNING id`,
    [
      event.wallet_address,
      event.token_mint,
      event.side,
      event.amount_sol,
      event.amount_token,
      event.tx_signature,
      event.block_time,
    ],
  );
  return (result.rowCount ?? 0) > 0;
}

// Broad feed (Stage 4 a1-engine): swap dari SIAPA SAJA (tidak dibatasi ke
// smart_wallets) hasil subscribe program-log DEX secara luas. Lihat
// helius/broadSwapSubscriber.ts. ON CONFLICT (tx_signature) DO NOTHING adalah
// backstop idempotency lapis-DB kalau cheap-filter di WS meloloskan >1
// notifikasi untuk tx yang sama (satu tx bisa punya beberapa log line yang
// cocok marker).
export interface RawSwapEventInput {
  tx_signature: string;
  dex: string;
  program_id: string;
  trader_address: string;
  input_mint: string;
  output_mint: string;
  input_amount: number;
  output_amount: number;
  slot: number | null;
  block_time: string | null;
  collector_received_at: string;
  // Stage 5B: true only when the SOL/WSOL-side amount was isolated defensibly
  // (WSOL token-balance delta), not a raw native-SOL lamport delta -- see
  // rpc.ts BroadSwapTxDetails.quoteAmountIsolated. Defaults false for callers
  // still on the generic (pre-existing) heuristic.
  quote_amount_isolated?: boolean;
}

export async function insertRawSwapEvent(event: RawSwapEventInput): Promise<boolean> {
  const result = await pool.query(
    `INSERT INTO raw_swap_events
       (tx_signature, dex, program_id, trader_address, input_mint, output_mint,
        input_amount, output_amount, slot, block_time, collector_received_at, quote_amount_isolated)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     ON CONFLICT (tx_signature) DO NOTHING
     RETURNING id`,
    [
      event.tx_signature,
      event.dex,
      event.program_id,
      event.trader_address,
      event.input_mint,
      event.output_mint,
      event.input_amount,
      event.output_amount,
      event.slot,
      event.block_time,
      event.collector_received_at,
      event.quote_amount_isolated ?? false,
    ],
  );
  return (result.rowCount ?? 0) > 0;
}

// Stage 5B: SOL/USD reference, polled ~10s alongside momentum snapshots (see
// snapshot/momentumWorker.ts) -- a1-engine reads the latest row here instead of
// ever calling DexScreener itself per-swap (TASK step 11).
export async function insertSolUsdSnapshot(snapshot: {
  price_usd: number;
  liquidity_usd: number | null;
  dex_id: string | null;
  pair_address: string | null;
  observed_at: string;
}): Promise<void> {
  await pool.query(
    `INSERT INTO sol_usd_snapshots (price_usd, liquidity_usd, dex_id, pair_address, observed_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [snapshot.price_usd, snapshot.liquidity_usd, snapshot.dex_id, snapshot.pair_address, snapshot.observed_at],
  );
}

export async function insertFundingEdge(input: {
  source_address: string;
  target_address: string;
  amount_sol: number;
  tx_signature: string;
  block_time: string;
  min_amount_sol: number;
  max_hops: number;
}): Promise<boolean> {
  if (input.amount_sol < input.min_amount_sol || input.source_address === input.target_address) return false;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const parent = await client.query<{ entity_id: number; hop_depth: number; confidence: number }>(
      `SELECT wem.entity_id, wem.hop_depth, wem.confidence
       FROM wallet_entity_members wem
       WHERE wem.address = $1
       ORDER BY wem.confidence DESC LIMIT 1`,
      [input.source_address],
    );

    let entityId: number;
    let parentDepth: number;
    let parentConfidence: number;
    if (parent.rows[0]) {
      ({ entity_id: entityId, hop_depth: parentDepth, confidence: parentConfidence } = parent.rows[0]);
    } else {
      const entity = await client.query<{ id: number }>(
        `INSERT INTO wallet_entities (root_address, label, status)
         VALUES ($1, $2, 'watching')
         ON CONFLICT (root_address) DO UPDATE SET updated_at = now()
         RETURNING id`,
        [input.source_address, `Whale ${input.source_address.slice(0, 4)}…${input.source_address.slice(-4)}`],
      );
      entityId = entity.rows[0].id;
      parentDepth = 0;
      parentConfidence = 100;
      await client.query(
        `INSERT INTO wallet_entity_members (entity_id, address, role, hop_depth, confidence)
         VALUES ($1,$2,'root',0,100) ON CONFLICT DO NOTHING`,
        [entityId, input.source_address],
      );
    }

    const hopDepth = parentDepth + 1;
    if (hopDepth > input.max_hops) {
      await client.query("ROLLBACK");
      return false;
    }
    const confidence = Math.max(35, parentConfidence - 12);
    await client.query(
      `INSERT INTO smart_wallets (address, label, wallet_group, is_active)
       VALUES ($1, $2, 'whale_descendant', true)
       ON CONFLICT (address) DO UPDATE SET is_active = true`,
      [input.target_address, `Descendant L${hopDepth}`],
    );
    await client.query(
      `INSERT INTO wallet_entity_members (entity_id,address,role,hop_depth,confidence)
       VALUES ($1,$2,'descendant',$3,$4)
       ON CONFLICT (entity_id,address) DO UPDATE SET
         hop_depth = LEAST(wallet_entity_members.hop_depth, EXCLUDED.hop_depth),
         confidence = GREATEST(wallet_entity_members.confidence, EXCLUDED.confidence)`,
      [entityId, input.target_address, hopDepth, confidence],
    );
    const edge = await client.query(
      `INSERT INTO wallet_funding_edges
         (entity_id,source_address,target_address,amount_sol,tx_signature,block_time,hop_depth,confidence)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (tx_signature,source_address,target_address) DO NOTHING RETURNING id`,
      [entityId, input.source_address, input.target_address, input.amount_sol,
        input.tx_signature, input.block_time, hopDepth, confidence],
    );
    await client.query("COMMIT");
    return (edge.rowCount ?? 0) > 0;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function insertTokenSnapshot(snapshot: {
  token_mint: string;
  price_usd: number | null;
  liquidity_usd: number | null;
  market_cap: number | null;
  holder_count: number | null;
  top10_holder_pct: number | null;
  volume_1h: number | null;
}): Promise<void> {
  await pool.query(
    `INSERT INTO token_snapshots
       (token_mint, price_usd, liquidity_usd, market_cap, holder_count, top10_holder_pct, volume_1h)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      snapshot.token_mint,
      snapshot.price_usd,
      snapshot.liquidity_usd,
      snapshot.market_cap,
      snapshot.holder_count,
      snapshot.top10_holder_pct,
      snapshot.volume_1h,
    ],
  );
}

export async function insertMomentumSnapshot(snapshot: {
  token_mint: string;
  dex_id: string;
  pair_address: string | null;
  price_usd: number | null;
  liquidity_usd: number | null;
  buys_5m: number;
  sells_5m: number;
  volume_5m: number;
  price_change_5m: number | null;
}): Promise<void> {
  await pool.query(
    `INSERT INTO momentum_snapshots
       (token_mint, dex_id, pair_address, price_usd, liquidity_usd,
        buys_5m, sells_5m, volume_5m, price_change_5m)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [snapshot.token_mint, snapshot.dex_id, snapshot.pair_address, snapshot.price_usd,
      snapshot.liquidity_usd, snapshot.buys_5m, snapshot.sells_5m,
      snapshot.volume_5m, snapshot.price_change_5m],
  );
}

export async function getActiveSmartWallets(): Promise<SmartWallet[]> {
  const limitResult = await pool.query<{ value: number }>(
    `SELECT value FROM parameters WHERE key='gmgn_auto_track_limit' LIMIT 1`,
  );
  const gmgnLimit = Math.min(100, Math.max(1, Number(limitResult.rows[0]?.value ?? 25)));
  const result = await pool.query<SmartWallet>(
    `WITH selected_gmgn AS (
       SELECT ewl.wallet_address FROM external_wallet_labels ewl
       WHERE ewl.provider='gmgn' ORDER BY ewl.last_seen DESC LIMIT $1
     )
     SELECT sw.* FROM smart_wallets sw
     WHERE sw.is_active=true AND (
       NOT EXISTS (SELECT 1 FROM external_wallet_labels ewl WHERE ewl.provider='gmgn' AND ewl.wallet_address=sw.address)
       OR sw.address IN (SELECT wallet_address FROM selected_gmgn)
     )`,
    [gmgnLimit],
  );
  return result.rows;
}

export async function getWhaleTrackingParameters(): Promise<{ minFundingSol: number; maxHops: number }> {
  const result = await pool.query<{ key: string; value: number }>(
    `SELECT key, value FROM parameters WHERE key IN ('whale_min_funding_sol','whale_max_hops')`,
  );
  const values = Object.fromEntries(result.rows.map((row) => [row.key, Number(row.value)]));
  return { minFundingSol: values.whale_min_funding_sol ?? 0.25, maxHops: values.whale_max_hops ?? 3 };
}

export interface GmgnParameters {
  enabled: boolean;
  pollIntervalMs: number;
  importLimit: number;
  autoTrackLimit: number;
}

export async function getGmgnParameters(): Promise<GmgnParameters> {
  const result = await pool.query<{ key: string; value: number }>(
    `SELECT key, value FROM parameters WHERE key IN
      ('gmgn_smartmoney_enabled','gmgn_poll_interval_seconds','gmgn_import_limit','gmgn_auto_track_limit')`,
  );
  const values = Object.fromEntries(result.rows.map((row) => [row.key, Number(row.value)]));
  return {
    enabled: (values.gmgn_smartmoney_enabled ?? 1) === 1,
    pollIntervalMs: Math.max(30, values.gmgn_poll_interval_seconds ?? 60) * 1000,
    importLimit: Math.min(200, Math.max(1, values.gmgn_import_limit ?? 100)),
    autoTrackLimit: Math.min(100, Math.max(1, values.gmgn_auto_track_limit ?? 25)),
  };
}

export async function getYoungTokenMints(maxAgeMs: number): Promise<string[]> {
  const result = await pool.query<{ mint_address: string }>(
    `SELECT mint_address FROM tokens WHERE first_seen_at >= now() - ($1 || ' milliseconds')::interval`,
    [maxAgeMs],
  );
  return result.rows.map((r) => r.mint_address);
}

export async function getMomentumUniverseMints(maxAgeMs: number): Promise<string[]> {
  const result = await pool.query<{ mint_address: string }>(
    `SELECT mint_address FROM tokens
     WHERE first_seen_at >= now() - ($1 || ' milliseconds')::interval OR source = 'dex'`,
    [maxAgeMs],
  );
  return result.rows.map((row) => row.mint_address);
}

// PumpSwap gak pakai LP token yang bisa ditarik manusia (lihat migrationSubscriber.ts)
// -- migrasi sukses = lp_status locked secara struktural. WHERE lp_status != 'locked'
// biar UPDATE idempoten (retry MigrateV2 kedua utk mint yg sama gak nyalain trigger
// parameter_log-style logging berulang -- meskipun tokens gak punya trigger log,
// tetap best practice hindari write percuma).
export async function setLpStatusLocked(mintAddress: string): Promise<boolean> {
  const result = await pool.query(
    `UPDATE tokens SET lp_status = 'locked' WHERE mint_address = $1 AND lp_status != 'locked'`,
    [mintAddress],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function getTokenByMint(mintAddress: string): Promise<Token | null> {
  const result = await pool.query<Token>(`SELECT * FROM tokens WHERE mint_address = $1`, [
    mintAddress,
  ]);
  return result.rows[0] ?? null;
}
