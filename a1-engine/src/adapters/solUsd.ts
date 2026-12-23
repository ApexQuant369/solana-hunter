// Stage 5B: SOL/USD reference reader, co-located with marketState.ts (same
// architecture: read-only Postgres read of a table a collector background
// worker already fills periodically, no network call from a1-engine itself).
//
// Source: sol_usd_snapshots (db/migrations/0023), written every ~10s by
// collector/src/snapshot/momentumWorker.ts (tickSolUsd) from DexScreener's
// SOL token endpoint, using a deterministic highest-liquidity-eligible-pair
// selection rule (see momentumWorker.ts fetchSolUsd for the exact rule).
//
// This module NEVER calls DexScreener itself (TASK step 11) -- it only reads
// the single latest row via Postgres, cached briefly so that even a burst of
// SOL-quoted swaps in the same tick reuses one query.

import { Pool, types } from "pg";

types.setTypeParser(types.builtins.NUMERIC, (value) => (value === null ? null : parseFloat(value)));

export interface SolUsdReference {
  priceUsd: number;
  observedAtMs: number;
  source: "sol_usd_snapshots";
  pairAddress?: string;
  dexId?: string;
  liquidityUsd?: number;
}

export type SolUsdState =
  | { status: "OK"; reference: SolUsdReference }
  | { status: "MISSING_SOL_USD_REFERENCE" }
  | { status: "STALE_SOL_USD_REFERENCE"; reference: SolUsdReference; ageMs: number }
  | { status: "INVALID_SOL_USD_REFERENCE"; reference: SolUsdReference };

export interface SolUsdProvider {
  getLatest(): Promise<SolUsdReference | null>;
}

interface SolUsdRow {
  price_usd: number;
  liquidity_usd: number | null;
  dex_id: string | null;
  pair_address: string | null;
  observed_at: Date;
}

export class PgSolUsdProvider implements SolUsdProvider {
  constructor(private readonly pool: Pool) {}

  async getLatest(): Promise<SolUsdReference | null> {
    const result = await this.pool.query<SolUsdRow>(
      `SELECT price_usd, liquidity_usd, dex_id, pair_address, observed_at
       FROM sol_usd_snapshots
       ORDER BY observed_at DESC
       LIMIT 1`,
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      priceUsd: row.price_usd,
      observedAtMs: row.observed_at.getTime(),
      source: "sol_usd_snapshots",
      pairAddress: row.pair_address ?? undefined,
      dexId: row.dex_id ?? undefined,
      liquidityUsd: row.liquidity_usd ?? undefined,
    };
  }
}

/**
 * Single global cache (not per-mint like MarketStateCache -- there is only
 * ONE SOL/USD reference, not one per token). TTL bounds how often the
 * underlying query actually runs; this is what makes "100 SOL-quoted swaps in
 * the same tick" cost at most one Postgres query, and (transitively) zero
 * DexScreener requests from a1-engine's hot path (TASK step 11/18).
 */
export class SolUsdCache {
  private cached: SolUsdReference | null = null;
  private fetchedAtMs = -Infinity;

  constructor(
    private readonly provider: SolUsdProvider,
    private readonly ttlMs: number,
  ) {}

  async get(nowMs: number = Date.now()): Promise<SolUsdReference | null> {
    if (nowMs - this.fetchedAtMs < this.ttlMs) return this.cached;
    this.cached = await this.provider.getLatest();
    this.fetchedAtMs = nowMs;
    return this.cached;
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Turn a raw (possibly null/cached) SolUsdReference into one of the
 * structured states TASK step 13 asks for -- never conflates "cache read
 * time" with "actual observation time" (ageMs is always nowMs - the row's own
 * observed_at, not the cache's fetch time).
 */
export function evaluateSolUsdFreshness(
  reference: SolUsdReference | null,
  nowMs: number,
  maxAgeMs: number,
): SolUsdState {
  if (!reference) return { status: "MISSING_SOL_USD_REFERENCE" };
  if (!isFiniteNumber(reference.priceUsd) || reference.priceUsd <= 0) {
    return { status: "INVALID_SOL_USD_REFERENCE", reference };
  }
  const ageMs = nowMs - reference.observedAtMs;
  if (ageMs < 0 || ageMs > maxAgeMs) {
    return { status: "STALE_SOL_USD_REFERENCE", reference, ageMs };
  }
  return { status: "OK", reference };
}
