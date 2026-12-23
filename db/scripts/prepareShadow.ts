import { config as loadEnv } from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

const __dirname = dirname(fileURLToPath(import.meta.url));
loadEnv({ path: resolve(__dirname, "../../.env") });

function shadowUrl(): URL {
  const configured = process.env.A1_SHADOW_DATABASE_URL;
  const normal = process.env.DATABASE_URL;
  if (!configured && !normal) throw new Error("DATABASE_URL tidak ditemukan");
  const url = new URL(configured ?? normal!);
  if (!configured) url.pathname = "/solanahunter_shadow";
  return url;
}

async function main(): Promise<void> {
  const target = shadowUrl();
  const database = target.pathname.replace(/^\//, "");
  if (!/^[a-zA-Z0-9_]+$/.test(database)) throw new Error("Nama shadow database tidak aman");
  const admin = new URL(target);
  admin.pathname = "/postgres";
  const client = new Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    const found = await client.query("SELECT 1 FROM pg_database WHERE datname=$1", [database]);
    if (found.rowCount === 0) {
      await client.query(`CREATE DATABASE "${database}"`);
      console.log(`[shadow-db] database ${database} dibuat`);
    } else {
      console.log(`[shadow-db] database ${database} sudah tersedia`);
    }
  } finally {
    await client.end();
  }
  console.log(`[shadow-db] target siap: ${target.hostname}:${target.port || "5432"}/${database}`);
}

main().catch((error) => {
  console.error("[shadow-db] gagal:", error instanceof Error ? error.message : error);
  process.exit(1);
});
