// Stage 2: sumber data pasar (harga/likuiditas/pool/dex) untuk enrichment.
//
// AUDIT (lihat FINAL REPORT bagian B): repo ini SUDAH mengumpulkan data pasar
// periodik untuk token yang dilacak, lewat dua tabel:
// - `token_snapshots` (db/migrations/0003) -- diisi collector fase 2 tiap 60s,
//   kolom price_usd/liquidity_usd (sumbernya belum tentu DexScreener, lihat
//   collector/src/snapshot -- tapi tetap satu-satunya histori jangka panjang).
// - `momentum_snapshots` (db/migrations/0014) -- diisi
//   collector/src/snapshot/momentumWorker.ts tiap 10s dari DexScreener
//   (`https://api.dexscreener.com/tokens/v1/solana/...`), kolom price_usd,
//   liquidity_usd, dex_id, pair_address -- SATU-SATUNYA tempat di repo yang
//   punya identifikasi pool+DEX per token yang bisa dipakai tanpa menebak.
//
// Modul ini TIDAK memanggil RPC/API eksternal apa pun sendiri -- ini cuma
// pembacaan read-only ke Postgres yang sudah dikonfigurasi (DATABASE_URL, sama
// seperti service lain: collector/simulator/api/engine). Tidak ada dependency
// baru: pakai `pg`, sudah ada di a1-engine/package.json.

import { Pool, types } from "pg";

// Kolom `numeric` balik sebagai string secara default di node-postgres --
// pola yang sama dipakai simulator/src/db.ts dan engine/src/db.ts.
types.setTypeParser(types.builtins.NUMERIC, (value) => (value === null ? null : parseFloat(value)));

import type { MarketStateSnapshot } from "./types.js";

export interface MarketStateProvider {
  getLatest(tokenMint: string): Promise<MarketStateSnapshot | null>;
}

interface MomentumRow {
  price_usd: number | null;
  liquidity_usd: number | null;
  dex_id: string | null;
  pair_address: string | null;
  ts: Date;
}

interface TokenSnapshotRow {
  price_usd: number | null;
  liquidity_usd: number | null;
  ts: Date;
}

/**
 * Baca snapshot pasar TERBARU untuk satu mint dari Postgres. Prioritas:
 * momentum_snapshots (10s, punya dex/pool, sumber DexScreener yang sama
 * dipakai fase-lanjut momentum) lebih dulu; kalau kosong (token belum pernah
 * ditemukan momentum worker, mis. token yang sangat baru), fallback ke
 * token_snapshots (60s, fase 2, tidak punya pool/dex).
 *
 * Read-only, satu query per panggilan -- caller (enrich.ts lewat
 * MarketStateCache) yang bertanggung jawab supaya ini tidak dipanggil
 * berulang untuk mint yang sama dalam waktu singkat (lihat cache TTL di bawah).
 */
export class PgMarketStateProvider implements MarketStateProvider {
  constructor(private readonly pool: Pool) {}

  async getLatest(tokenMint: string): Promise<MarketStateSnapshot | null> {
    const momentum = await this.pool.query<MomentumRow>(
      `SELECT price_usd, liquidity_usd, dex_id, pair_address, ts
       FROM momentum_snapshots
       WHERE token_mint = $1
       ORDER BY ts DESC
       LIMIT 1`,
      [tokenMint],
    );
    const momentumRow = momentum.rows[0];
    if (momentumRow) {
      return {
        tokenMint,
        priceUsd: momentumRow.price_usd ?? undefined,
        liquidityUsd: momentumRow.liquidity_usd ?? undefined,
        pool: momentumRow.pair_address ?? undefined,
        dex: momentumRow.dex_id ?? undefined,
        observedAtMs: momentumRow.ts.getTime(),
        source: "momentum_snapshots",
      };
    }

    const legacy = await this.pool.query<TokenSnapshotRow>(
      `SELECT price_usd, liquidity_usd, ts
       FROM token_snapshots
       WHERE token_mint = $1
       ORDER BY ts DESC
       LIMIT 1`,
      [tokenMint],
    );
    const legacyRow = legacy.rows[0];
    if (!legacyRow) return null;

    return {
      tokenMint,
      priceUsd: legacyRow.price_usd ?? undefined,
      liquidityUsd: legacyRow.liquidity_usd ?? undefined,
      // token_snapshots (fase 2) tidak pernah mencatat pool/dex -- jangan
      // pernah diisi lewat tebakan/konvensi.
      pool: undefined,
      dex: undefined,
      observedAtMs: legacyRow.ts.getTime(),
      source: "token_snapshots",
    };
  }
}

export interface MarketStateCacheOptions {
  ttlMs: number;
  maxEntries: number;
}

interface CacheEntry {
  value: MarketStateSnapshot | null;
  expiresAt: number;
}

/**
 * Cache in-memory bounded (TTL + max entries), gaya sama seperti
 * adapters/dedupe.ts (SwapDedupeCache) -- supaya token yang sama tidak
 * memicu query Postgres berulang-ulang dalam window waktu pendek (mis. banyak
 * swap wallet-tracked untuk mint yang sama beruntun). Cache negatif (null,
 * "tidak ada snapshot") juga disimpan supaya token yang genuinely belum
 * pernah di-snapshot tidak memicu query berulang tiap event.
 */
export class MarketStateCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(
    private readonly provider: MarketStateProvider,
    options: MarketStateCacheOptions,
  ) {
    this.ttlMs = options.ttlMs;
    this.maxEntries = options.maxEntries;
  }

  async get(tokenMint: string, nowMs: number = Date.now()): Promise<MarketStateSnapshot | null> {
    this.evictExpired(nowMs);

    const cached = this.entries.get(tokenMint);
    if (cached && cached.expiresAt > nowMs) {
      return cached.value;
    }

    const value = await this.provider.getLatest(tokenMint);
    this.entries.set(tokenMint, { value, expiresAt: nowMs + this.ttlMs });
    this.enforceMaxSize();
    return value;
  }

  size(): number {
    return this.entries.size;
  }

  private evictExpired(nowMs: number): void {
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= nowMs) this.entries.delete(key);
    }
  }

  private enforceMaxSize(): void {
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
  }
}
