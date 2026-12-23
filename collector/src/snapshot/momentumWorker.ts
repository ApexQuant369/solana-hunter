import { getMomentumUniverseMints, insertMomentumSnapshot, insertSolUsdSnapshot, updateTokenMetadata } from "../db.js";
import { SNAPSHOT_MAX_TOKEN_AGE_MS } from "../config.js";
import { NATIVE_SOL_MINT } from "@solanahunter/shared";

const INTERVAL_MS = 10_000;
const BATCH_SIZE = 30;

// Same mainnet mint addresses as a1-engine/src/adapters/quoteAssets.ts
// (USDC_MINT/USDT_MINT) -- duplicated here rather than cross-imported because
// collector and a1-engine are separate npm workspaces with no dependency edge
// between them today. Verified official mainnet-beta addresses, not guesses;
// keep in sync if either file changes.
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

// TASK step 12: minimum liquidity (USD) for a SOL/USD candidate pair to be
// considered eligible at all -- guards against a wafer-thin/dead pair
// reporting a technically-present but meaningless price. DexScreener's real
// SOL/USDC (Orca) pair verified in Stage 5A research had ~$23.8M liquidity;
// $50k is a conservative floor well below that, well above what a dead/rug
// pair would show, while still tolerant of temporary liquidity dips on a
// legitimate pair.
const SOL_USD_MIN_LIQUIDITY_USD = 50_000;

interface Pair {
  chainId?: string;
  dexId?: string;
  pairAddress?: string;
  baseToken?: { address?: string; symbol?: string; name?: string };
  quoteToken?: { address?: string; symbol?: string };
  priceUsd?: string;
  liquidity?: { usd?: number };
  txns?: { m5?: { buys?: number; sells?: number } };
  volume?: { m5?: number };
  priceChange?: { m5?: number };
}

function chunks<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size));
  return result;
}

async function fetchBatch(mints: string[]): Promise<Pair[]> {
  const url = `https://api.dexscreener.com/tokens/v1/solana/${mints.join(",")}`;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const res = await fetch(url);
    if (res.ok) return (await res.json()) as Pair[];
    if (res.status !== 429) return [];
    await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
  }
  return [];
}

/**
 * Fetch & select the SOL/USD reference from DexScreener's SOL token endpoint
 * (verified real response shape in Stage 5A research: one Orca SOL/USDC pair
 * with priceUsd/liquidity.usd). Eligibility rule (TASK step 12), applied
 * deterministically -- never "just take the first pair":
 *   (a) baseToken is native SOL/wSOL AND quoteToken is a verified USDC/USDT mint
 *   (b) priceUsd is finite and positive
 *   (c) liquidity.usd >= SOL_USD_MIN_LIQUIDITY_USD
 * Among eligible pairs, the highest-liquidity one wins (deterministic tie
 * order: DexScreener response order for exact ties, which will not happen in
 * practice for genuinely distinct pools). Unrelated SOL/<memecoin> pairs are
 * rejected by rule (a) even though they technically appear in the response.
 */
export async function fetchSolUsd(): Promise<{ priceUsd: number; liquidityUsd: number | null; dexId: string | null; pairAddress: string | null } | null> {
  const url = `https://api.dexscreener.com/tokens/v1/solana/${NATIVE_SOL_MINT}`;
  let pairs: Pair[];
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    pairs = (await res.json()) as Pair[];
  } catch {
    return null;
  }

  let best: { pair: Pair; priceUsd: number; liquidityUsd: number } | null = null;
  for (const pair of pairs) {
    if (pair.chainId !== "solana") continue;
    if (pair.baseToken?.address !== NATIVE_SOL_MINT) continue;
    const quoteAddress = pair.quoteToken?.address;
    if (quoteAddress !== USDC_MINT && quoteAddress !== USDT_MINT) continue;

    const priceUsd = pair.priceUsd !== undefined ? Number(pair.priceUsd) : NaN;
    if (!Number.isFinite(priceUsd) || priceUsd <= 0) continue;

    const liquidityUsd = pair.liquidity?.usd ?? 0;
    if (!Number.isFinite(liquidityUsd) || liquidityUsd < SOL_USD_MIN_LIQUIDITY_USD) continue;

    if (!best || liquidityUsd > best.liquidityUsd) {
      best = { pair, priceUsd, liquidityUsd };
    }
  }

  if (!best) return null;
  return {
    priceUsd: best.priceUsd,
    liquidityUsd: best.liquidityUsd,
    dexId: best.pair.dexId ?? null,
    pairAddress: best.pair.pairAddress ?? null,
  };
}

async function tickSolUsd(): Promise<void> {
  const result = await fetchSolUsd();
  if (!result) return; // no eligible pair this cycle -- next 10s tick will retry, never fabricate
  await insertSolUsdSnapshot({
    price_usd: result.priceUsd,
    liquidity_usd: result.liquidityUsd,
    dex_id: result.dexId,
    pair_address: result.pairAddress,
    observed_at: new Date().toISOString(),
  });
}

async function tick(): Promise<void> {
  const mints = await getMomentumUniverseMints(SNAPSHOT_MAX_TOKEN_AGE_MS);
  for (const batch of chunks(mints, BATCH_SIZE)) {
    const pairs = await fetchBatch(batch);
    const best = new Map<string, Pair>();
    for (const pair of pairs) {
      const mint = pair.baseToken?.address;
      if (!mint || pair.chainId !== "solana") continue;
      if ((pair.liquidity?.usd ?? 0) > (best.get(mint)?.liquidity?.usd ?? -1)) best.set(mint, pair);
    }
    await Promise.all([...best.entries()].map(async ([mint, pair]) => {
      await Promise.all([
        updateTokenMetadata(mint, pair.baseToken?.symbol ?? null, pair.baseToken?.name ?? null),
        insertMomentumSnapshot({
          token_mint: mint,
          dex_id: pair.dexId ?? "unknown",
          pair_address: pair.pairAddress ?? null,
          price_usd: pair.priceUsd ? Number(pair.priceUsd) : null,
          liquidity_usd: pair.liquidity?.usd ?? null,
          buys_5m: pair.txns?.m5?.buys ?? 0,
          sells_5m: pair.txns?.m5?.sells ?? 0,
          volume_5m: pair.volume?.m5 ?? 0,
          price_change_5m: pair.priceChange?.m5 ?? null,
        }),
      ]);
    }));
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

export function startMomentumWorker(): void {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try { await tick(); }
    catch (error) { console.error("[momentum] snapshot gagal:", error); }
    // Same ~10s cadence, separate try/catch so a momentum-fetch failure never
    // blocks the SOL/USD reference (and vice versa) -- no separate per-swap
    // external call anywhere in a1-engine's hot path (TASK step 11/18).
    try { await tickSolUsd(); }
    catch (error) { console.error("[momentum] sol/usd snapshot gagal:", error); }
    finally { running = false; }
  };
  void run();
  setInterval(() => void run(), INTERVAL_MS);
}
