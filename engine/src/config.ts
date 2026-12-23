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
  heliusApiKey: requireEnv("HELIUS_API_KEY"),
  databaseUrl: requireEnv("DATABASE_URL"),
  fallbackRpcUrl: process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com",

  get heliusRpcUrl(): string {
    return `https://mainnet.helius-rpc.com/?api-key=${this.heliusApiKey}`;
  },
};

// Interval poll worker: cari token dengan snapshot baru yang belum dievaluasi.
export const EVALUATE_POLL_INTERVAL_MS = 15_000;
export const EVALUATE_CONCURRENCY = 3;
