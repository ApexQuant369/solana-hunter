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
  a1DatabaseUrl: process.env.A1_SHADOW_DATABASE_URL,
  apiAuthToken: requireEnv("API_AUTH_TOKEN"),
  jupiterApiUrl: requireEnv("JUPITER_API_URL"),
  port: Number(process.env.API_PORT ?? 4000),
};

// WebSocket push event dari polling (bukan Postgres LISTEN/NOTIFY) -- lihat
// README buat alasannya. Poll tiap 3 detik cukup responsif buat dashboard private
// single-user tanpa perlu ubah collector/engine/simulator yang udah jalan.
export const WS_POLL_INTERVAL_MS = 3_000;
export const CANDIDATES_LIVE_WINDOW_MS = 60 * 60_000;
// Live feed nampilin SEMUA evaluasi (lolos + reject), bukan cuma yang lolos --
// dibatasi biar tetap ringan (mayoritas evaluasi reject, lihat db.ts getLiveCandidates).
export const LIVE_FEED_LIMIT = 150;
