import { config as loadEnv } from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";

const __dirname = dirname(fileURLToPath(import.meta.url));
loadEnv({ path: resolve(__dirname, "../../.env") });

function optionalGmgnApiKey(): string | undefined {
  if (process.env.GMGN_API_KEY) return process.env.GMGN_API_KEY;
  const globalEnv = resolve(homedir(), ".config", "gmgn", ".env");
  if (!existsSync(globalEnv)) return undefined;
  const line = readFileSync(globalEnv, "utf8")
    .split(/\r?\n/)
    .find((value) => value.startsWith("GMGN_API_KEY="));
  return line?.slice("GMGN_API_KEY=".length).trim() || undefined;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Env var ${name} wajib diisi (lihat .env.example)`);
  }
  return value;
}

export const config = {
  heliusApiKey: requireEnv("HELIUS_API_KEY"),
  databaseUrl: requireEnv("DATABASE_URL"),
  healthPort: Number(process.env.COLLECTOR_PORT ?? 4001),
  gmgnApiKey: optionalGmgnApiKey(),
  // Broad feed (Stage 4 a1-engine, lihat helius/broadSwapSubscriber.ts): subscribe
  // program-log DEX secara luas (bukan per-wallet) supaya a1-engine bisa melihat
  // swap dari SIAPA SAJA, bukan cuma smart_wallets. Sengaja pakai flag YANG SAMA
  // dengan a1-engine (A1_ENGINE_ENABLED, dibaca dari .env root yang sama) supaya
  // "A1_ENGINE_ENABLED=false berarti A1 tidak melakukan apa pun sama sekali"
  // benar-benar berlaku juga untuk bagian yang hidup di proses collector ini --
  // bukan flag terpisah yang bisa lupa disinkronkan operator.
  a1BroadFeedEnabled: process.env.A1_ENGINE_ENABLED === "1" || process.env.A1_ENGINE_ENABLED?.toLowerCase() === "true",

  get heliusWsUrl(): string {
    return `wss://mainnet.helius-rpc.com/?api-key=${this.heliusApiKey}`;
  },
  // Helius kadang menolak WebSocket dengan 429 walaupun endpoint RPC masih
  // sehat. Endpoint publik ini menjaga ingestion tetap berjalan; RPC berat
  // tetap memakai Helius.
  fallbackWsUrl: process.env.SOLANA_WS_URL ?? "wss://api.mainnet-beta.solana.com",
  fallbackRpcUrl: process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com",
  get heliusRpcUrl(): string {
    return `https://mainnet.helius-rpc.com/?api-key=${this.heliusApiKey}`;
  },
};

export const SNAPSHOT_INTERVAL_MS = 90_000;
// Awalnya 24 jam -- ternyata gak sustainable begitu jumlah token yang dilacak
// tumbuh besar dari sesi panjang (>1000 token): tiap siklus nyoba re-snapshot
// SEMUA token itu ke DexScreener + Helius RPC, dua-duanya kena rate limit
// (429), bikin liquidity_usd/top10_holder_pct kebaca null/ngaco alih-alih data
// asli -- token yang sebenarnya sehat jadi ke-reject liquidity_too_low gara-gara
// datanya rusak, bukan karena liquidity-nya beneran rendah. Token yang belum
// migrasi/lolos rule dasar dalam 6 jam kemungkinan besar emang gak akan jadi
// kandidat bagus, jadi gak rugi berhenti dilacak setelah itu.
export const SNAPSHOT_MAX_TOKEN_AGE_MS = 6 * 60 * 60 * 1000;
export const SNAPSHOT_CONCURRENCY = 2;
export const WALLET_REFRESH_INTERVAL_MS = 5 * 60_000;
