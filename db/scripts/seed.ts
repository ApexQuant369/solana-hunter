import { config } from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readdirSync, readFileSync } from "node:fs";
import { Client } from "pg";

const __dirname = dirname(fileURLToPath(import.meta.url));
config({ path: resolve(__dirname, "../../.env") });

const SEED_DIR = resolve(__dirname, "../seed");

async function main() {
  const databaseUrl = process.env.DATABASE_URL_OVERRIDE ?? process.env.DATABASE_URL;
  const preserveExisting = process.env.SEED_PRESERVE_EXISTING === "true";
  if (!databaseUrl) {
    throw new Error("DATABASE_URL tidak ditemukan di .env");
  }

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    const files = readdirSync(SEED_DIR)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    for (const file of files) {
      let sql = readFileSync(resolve(SEED_DIR, file), "utf8");
      if (preserveExisting) {
        sql = sql.replace(
          /ON CONFLICT\s*\(key\)\s*DO UPDATE SET value\s*=\s*EXCLUDED\.value/gi,
          "ON CONFLICT (key) DO NOTHING",
        );
      }
      console.log(`[seed] menjalankan ${file}...`);
      await client.query(sql);
    }

    console.log("[seed] selesai");
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("[seed] gagal:", err);
  process.exit(1);
});
