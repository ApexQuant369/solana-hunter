import {
  SNAPSHOT_CONCURRENCY,
  SNAPSHOT_INTERVAL_MS,
  SNAPSHOT_MAX_TOKEN_AGE_MS,
} from "../config.js";
import { getYoungTokenMints, insertTokenSnapshot } from "../db.js";
import { getHolderStats } from "../helius/rpc.js";

interface DexScreenerPair {
  dexId?: string;
  priceUsd?: string;
  liquidity?: { usd?: number };
  fdv?: number;
  volume?: { h1?: number };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const DEXSCREENER_MAX_RETRIES = 3;
const DEXSCREENER_BASE_DELAY_MS = 500;

// DexScreener (free tier) gampang kena rate limit (Cloudflare 429/1015) begitu
// volume request naik -- tanpa retry, satu 429 langsung dianggap "gak ada
// liquidity" (null), padahal cuma lagi dibatasi sesaat. Retry dgn backoff biar
// data yang ke-null itu beneran karena gak ada pair, bukan karena rate limit.
async function fetchDexScreenerData(mint: string): Promise<{
  priceUsd: number | null;
  liquidityUsd: number | null;
  marketCap: number | null;
  volume1h: number | null;
} | null> {
  let delay = DEXSCREENER_BASE_DELAY_MS;

  for (let attempt = 0; attempt <= DEXSCREENER_MAX_RETRIES; attempt++) {
    try {
      const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${mint}`);

      if (res.status === 429) {
        if (attempt === DEXSCREENER_MAX_RETRIES) return null;
        await sleep(delay);
        delay *= 2;
        continue;
      }
      if (!res.ok) return null;

      const data = (await res.json()) as { pairs?: DexScreenerPair[] };
      // Beberapa token migrasi punya banyak pair (pumpswap, meteora, orca, dst) --
      // ambil yang liquidity-nya paling tinggi, bukan asal index [0] (urutan
      // DexScreener gak dijamin taruh pair utama duluan).
      const pair = (data.pairs ?? []).reduce<DexScreenerPair | null>((best, p) => {
        const liq = p.liquidity?.usd ?? 0;
        const bestLiq = best?.liquidity?.usd ?? -1;
        return liq > bestLiq ? p : best;
      }, null);
      if (!pair) return null;

      return {
        priceUsd: pair.priceUsd ? Number(pair.priceUsd) : null,
        liquidityUsd: pair.liquidity?.usd ?? null,
        marketCap: pair.fdv ?? null,
        volume1h: pair.volume?.h1 ?? null,
      };
    } catch (err) {
      // Respons non-JSON (mis. body error text-nya Cloudflare) atau network error --
      // jangan throw ke pemanggil, snapshotOneToken butuh ini selalu resolve null
      // supaya data holder yang udah berhasil diambil gak ikut kebuang.
      if (attempt === DEXSCREENER_MAX_RETRIES) {
        console.error(`[snapshot] DexScreener gagal permanen utk ${mint}:`, err);
        return null;
      }
      await sleep(delay);
      delay *= 2;
    }
  }
  return null;
}

async function snapshotOneToken(mint: string): Promise<void> {
  try {
    const [market, holders] = await Promise.all([
      fetchDexScreenerData(mint),
      getHolderStats(mint).catch((err) => {
        console.error(`[snapshot] holder stats gagal untuk ${mint}:`, err);
        return null;
      }),
    ]);

    if (!market && !holders) return;

    await insertTokenSnapshot({
      token_mint: mint,
      price_usd: market?.priceUsd ?? null,
      liquidity_usd: market?.liquidityUsd ?? null,
      market_cap: market?.marketCap ?? null,
      holder_count: holders?.holderCount ?? null,
      top10_holder_pct: holders?.top10HolderPct ?? null,
      volume_1h: market?.volume1h ?? null,
    });
  } catch (err) {
    console.error(`[snapshot] gagal snapshot ${mint}:`, err);
  }
}

/** Proses antrian dengan concurrency terbatas supaya gak hammer RPC/DexScreener. */
async function processWithConcurrency(mints: string[], concurrency: number): Promise<void> {
  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < mints.length) {
      const mint = mints[cursor++];
      await snapshotOneToken(mint);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
}

export function startSnapshotWorker(): void {
  async function tick(): Promise<void> {
    try {
      const mints = await getYoungTokenMints(SNAPSHOT_MAX_TOKEN_AGE_MS);
      if (mints.length === 0) return;
      console.log(`[snapshot] memproses ${mints.length} token (<6 jam)...`);
      await processWithConcurrency(mints, SNAPSHOT_CONCURRENCY);
    } catch (err) {
      console.error("[snapshot] tick gagal:", err);
    }
  }

  void tick();
  setInterval(() => void tick(), SNAPSHOT_INTERVAL_MS);
}
