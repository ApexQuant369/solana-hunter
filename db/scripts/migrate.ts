import { config } from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readdirSync, readFileSync } from "node:fs";
import { Client } from "pg";

const __dirname = dirname(fileURLToPath(import.meta.url));
config({ path: resolve(__dirname, "../../.env") });

const MIGRATIONS_DIR = resolve(__dirname, "../migrations");

async function main() {
  const databaseUrl = process.env.DATABASE_URL_OVERRIDE ?? process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL tidak ditemukan di .env");
  }

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const applied = new Set(
      (await client.query("SELECT name FROM schema_migrations")).rows.map(
        (row: { name: string }) => row.name,
      ),
    );

    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    for (const file of files) {
      if (applied.has(file)) {
        console.log(`[migrate] skip ${file} (sudah diterapkan)`);
        continue;
      }

      const sql = readFileSync(resolve(MIGRATIONS_DIR, file), "utf8");
      console.log(`[migrate] menjalankan ${file}...`);

      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
        console.log(`[migrate] ${file} sukses`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }

    console.log("[migrate] selesai");
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("[migrate] gagal:", err);
  process.exit(1);
});
