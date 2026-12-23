// Pool Postgres A1 -- pola identik simulator/src/db.ts & engine/src/db.ts
// (types.setTypeParser NUMERIC -> parseFloat supaya rules bisa aritmatika
// langsung). Hanya dipakai oleh worker/ (I/O); rules/ dan adapters/ tidak
// pernah mengimpor file ini.

import { Pool, types } from "pg";
import { config } from "../config.js";
import type { TransactionalQueryable } from "./persist.js";

types.setTypeParser(types.builtins.NUMERIC, (value) => (value === null ? null : parseFloat(value)));

export const pool = new Pool({ connectionString: config.databaseUrl });

/**
 * Stage 6A: build a SEPARATE pool for the isolated shadow database. Never
 * called with `config.databaseUrl` -- worker/index.ts only calls this with
 * the connection string already validated by shadowDb.ts's fail-closed gate
 * (evaluateShadowGate/resolveShadowDatabaseUrl), which guarantees it is not
 * the same target as `config.databaseUrl`.
 */
export function createShadowPool(shadowDatabaseUrl: string): Pool {
  return new Pool({ connectionString: shadowDatabaseUrl });
}

export function wrapTxDb(p: Pool): TransactionalQueryable {
  return {
    query: (async <T = unknown>(text: string, params?: unknown[]) => {
      const result = await p.query(text, params);
      return result as unknown as { rows: T[]; rowCount: number | null };
    }) as TransactionalQueryable["query"],
    async withTransaction(fn) {
      const client = await p.connect();
      try {
        await client.query("BEGIN");
        const result = await fn(client);
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    },
  };
}

/**
 * Wrapper tipis di atas `pool` yang menambahkan `withTransaction` (checkout
 * satu client, BEGIN/COMMIT/ROLLBACK, selalu release) -- lihat catatan di
 * persist.ts. `.query` di sini tetap delegasi langsung ke `pool.query`
 * (perilaku pooling normal untuk query yang bukan bagian transaksi), jadi
 * semua pemanggil lama yang cuma butuh `.query` tidak terpengaruh.
 */
export const txDb: TransactionalQueryable = wrapTxDb(pool);
