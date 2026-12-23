import { upsertToken } from "../db.js";

const INTERVAL_MS = 60_000;
const ENDPOINTS = [
  "https://api.dexscreener.com/token-boosts/latest/v1",
  "https://api.dexscreener.com/token-boosts/top/v1",
  "https://api.dexscreener.com/token-profiles/latest/v1",
];

interface DiscoveredToken {
  chainId?: string;
  tokenAddress?: string;
}

async function tick(): Promise<void> {
  const responses = await Promise.all(ENDPOINTS.map(async (url) => {
    const response = await fetch(url);
    if (!response.ok) return [];
    return (await response.json()) as DiscoveredToken[];
  }));
  const addresses = new Set(
    responses.flat().filter((item) => item.chainId === "solana" && item.tokenAddress).map((item) => item.tokenAddress!),
  );
  let inserted = 0;
  for (const mint of addresses) {
    if (await upsertToken({ mint_address: mint, source: "dex" })) inserted += 1;
  }
  if (inserted > 0) console.log(`[dex-discovery] ${inserted} token aktif baru ditambahkan ke universe`);
}

export function startDexDiscoveryWorker(): void {
  void tick().catch((error) => console.error("[dex-discovery] gagal:", error));
  setInterval(() => void tick().catch((error) => console.error("[dex-discovery] gagal:", error)), INTERVAL_MS);
}
