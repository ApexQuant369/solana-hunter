import { config as loadEnv } from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
loadEnv({ path: resolve(__dirname, "../../.env") });

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Env var ${name} wajib diisi (lihat .env.example)`);
  }
  return value;
}

export const config = {
  databaseUrl: requireEnv("DATABASE_URL"),
  jupiterApiUrl: requireEnv("JUPITER_API_URL"),
  heliusRpcUrl: `https://mainnet.helius-rpc.com/?api-key=${requireEnv("HELIUS_API_KEY")}`,
  fallbackRpcUrl: process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com",
};

// Candidate (filter_results lolos) lebih tua dari ini tidak dipertimbangkan lagi --
// hindari buka posisi dari evaluasi basi kalau simulator sempat berhenti lama.
export const CANDIDATE_LOOKBACK_MS = 10 * 60_000;
export const OPEN_POSITION_POLL_INTERVAL_MS = 1_000;
export const MANAGE_POSITION_POLL_INTERVAL_MS = 1_000;
// Delay eksekusi disimulasikan acak 2-5 detik (lihat build-plan) tiap kali fill
// (buka posisi ATAU jual, parsial maupun penuh) diambil dari quote Jupiter.
export const FILL_DELAY_MIN_MS = 0;
export const FILL_DELAY_MAX_MS = 500;
