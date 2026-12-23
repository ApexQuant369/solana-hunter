import { randomUUID } from "node:crypto";
import { config } from "../config.js";
import { getGmgnParameters, pool, upsertToken, updateTokenMetadata } from "../db.js";

interface GmgnTrade {
  transaction_hash?: string;
  maker?: string;
  base_address?: string;
  amount_usd?: number;
  price_usd?: number;
  timestamp?: number;
  side?: "buy" | "sell";
  base_token?: { symbol?: string };
  maker_info?: { name?: string; twitter_name?: string; tags?: string[] };
}

interface GmgnResponse {
  code: number;
  message?: string;
  data?: { list?: GmgnTrade[] };
}

const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
let timer: NodeJS.Timeout | undefined;
let running = false;

function displayLabel(trade: GmgnTrade): string {
  const identity = trade.maker_info?.twitter_name?.trim() || trade.maker_info?.name?.trim();
  return identity ? `GMGN · ${identity}` : "GMGN Smart Money";
}

async function fetchTrades(limit: number): Promise<GmgnTrade[]> {
  const query = new URLSearchParams({
    chain: "sol",
    limit: String(limit),
    timestamp: String(Math.floor(Date.now() / 1000)),
    client_id: randomUUID(),
  });
  const response = await fetch(`https://openapi.gmgn.ai/v1/user/smartmoney?${query}`, {
    headers: { "X-APIKEY": config.gmgnApiKey!, "User-Agent": "SolanaHunter/0.1" },
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await response.json()) as GmgnResponse;
  if (!response.ok || body.code !== 0) {
    throw new Error(`GMGN read gagal (HTTP ${response.status}, code ${body.code})`);
  }
  return body.data?.list ?? [];
}

async function persistTrade(trade: GmgnTrade, promote: boolean): Promise<boolean> {
  if (!trade.transaction_hash || !trade.maker || !trade.base_address || !trade.side || !trade.timestamp) return false;
  if (!SOLANA_ADDRESS.test(trade.maker) || !SOLANA_ADDRESS.test(trade.base_address)) return false;
  const tags = trade.maker_info?.tags ?? [];
  const label = displayLabel(trade);

  await upsertToken({ mint_address: trade.base_address, symbol: trade.base_token?.symbol, source: "dex" });
  await updateTokenMetadata(trade.base_address, trade.base_token?.symbol ?? null, null);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const inserted = await client.query(
      `INSERT INTO gmgn_smart_money_events
        (transaction_hash,maker_address,token_mint,side,amount_usd,price_usd,traded_at,token_symbol,maker_tags,raw_event)
       VALUES ($1,$2,$3,$4,$5,$6,to_timestamp($7),$8,$9,$10)
       ON CONFLICT (transaction_hash,maker_address,token_mint,side) DO NOTHING RETURNING id`,
      [trade.transaction_hash, trade.maker, trade.base_address, trade.side,
        trade.amount_usd ?? null, trade.price_usd ?? null, trade.timestamp,
        trade.base_token?.symbol ?? null, JSON.stringify(tags), JSON.stringify(trade)],
    );
    await client.query(
      `INSERT INTO external_wallet_labels (provider,wallet_address,label,tags)
       VALUES ('gmgn',$1,$2,$3)
       ON CONFLICT (provider,wallet_address) DO UPDATE SET
         label=EXCLUDED.label, tags=EXCLUDED.tags, last_seen=now()`,
      [trade.maker, label, JSON.stringify(tags)],
    );
    if (promote) {
      await client.query(
        `INSERT INTO smart_wallets (address,label,wallet_group,is_active)
         VALUES ($1,$2,'early_accumulator',true)
         ON CONFLICT (address) DO UPDATE SET label=EXCLUDED.label,is_active=true`,
        [trade.maker, label],
      );
      const entity = await client.query<{ id: number }>(
        `INSERT INTO wallet_entities (root_address,label,confidence,status)
         VALUES ($1,$2,80,'qualified')
         ON CONFLICT (root_address) DO UPDATE SET label=EXCLUDED.label,
           confidence=GREATEST(wallet_entities.confidence,80),updated_at=now()
         RETURNING id`,
        [trade.maker, label],
      );
      await client.query(
        `INSERT INTO wallet_entity_members (entity_id,address,role,hop_depth,confidence)
         VALUES ($1,$2,'root',0,80) ON CONFLICT (entity_id,address) DO UPDATE SET confidence=GREATEST(wallet_entity_members.confidence,80)`,
        [entity.rows[0].id, trade.maker],
      );
    }
    await client.query("COMMIT");
    return (inserted.rowCount ?? 0) > 0;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function tick(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const parameters = await getGmgnParameters();
    if (!parameters.enabled) return;
    const trades = await fetchTrades(parameters.importLimit);
    const trackedResult = await pool.query<{ count: number }>(
      `SELECT count(DISTINCT sw.address)::int AS count
       FROM smart_wallets sw JOIN external_wallet_labels ewl ON ewl.wallet_address=sw.address
       WHERE sw.is_active=true AND ewl.provider='gmgn'`,
    );
    const availableSlots = Math.max(0, parameters.autoTrackLimit - Number(trackedResult.rows[0]?.count ?? 0));
    const promoted = new Set<string>();
    let inserted = 0;
    for (const trade of trades) {
      const promote = Boolean(trade.maker) && !promoted.has(trade.maker!) && promoted.size < availableSlots;
      if (promote) promoted.add(trade.maker!);
      if (await persistTrade(trade, promote)) inserted += 1;
    }
    console.log(`[gmgn] ${trades.length} trade dibaca, ${inserted} baru, ${promoted.size} wallet dipantau`);
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void tick().catch(reportError), parameters.pollIntervalMs);
  } finally {
    running = false;
  }
}

function reportError(error: unknown): void {
  console.error("[gmgn] siklus gagal:", error instanceof Error ? error.message : error);
  timer = setTimeout(() => void tick().catch(reportError), 60_000);
}

export function startGmgnSmartMoneyWorker(): void {
  if (!config.gmgnApiKey) {
    console.warn("[gmgn] dilewati: GMGN_API_KEY belum dikonfigurasi");
    return;
  }
  void tick().catch(reportError);
}
