// Dedupe cache bounded by TTL DAN jumlah entry maksimum -- tidak boleh tumbuh
// tanpa batas. Key = signature saja (bukan signature+tokenMint): satu tx
// signature Solana adalah satu transaksi yang sudah final on-chain, dan
// normalizer di sini menghasilkan tepat satu NormalizedSwapEvent per tx (satu
// pasangan input/output mint per event mentah -- lihat normalize.ts/classify.ts,
// tidak ada kasus "satu signature menghasilkan >1 swap independen" pada bentuk
// data yang dipakai stage ini). Kalau retry/replay mengirim event yang sama
// lagi dengan signature yang sama, itu pasti swap yang sama persis, jadi
// signature saja sudah cukup unik untuk tujuan dedupe di stage ini.

export interface DedupeCacheOptions {
  ttlMs: number;
  maxEntries: number;
}

export class SwapDedupeCache {
  private readonly entries = new Map<string, number>(); // signature -> expiresAt
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(options: DedupeCacheOptions) {
    this.ttlMs = options.ttlMs;
    this.maxEntries = options.maxEntries;
  }

  /** Return true kalau signature ini sudah pernah dilihat (dan masih valid TTL) --
   * caller harus drop event tsb. Return false kalau ini kemunculan pertama (atau
   * TTL sebelumnya sudah lewat), dan langsung mencatatnya sebagai "sudah dilihat". */
  seen(signature: string, nowMs: number = Date.now()): boolean {
    this.evictExpired(nowMs);

    const expiresAt = this.entries.get(signature);
    if (expiresAt !== undefined && expiresAt > nowMs) {
      return true;
    }

    this.entries.set(signature, nowMs + this.ttlMs);
    this.enforceMaxSize();
    return false;
  }

  size(): number {
    return this.entries.size;
  }

  private evictExpired(nowMs: number): void {
    for (const [key, expiresAt] of this.entries) {
      if (expiresAt <= nowMs) this.entries.delete(key);
    }
  }

  /** Map di JS mempertahankan urutan insersi -- entry pertama yang di-iterate
   * adalah yang paling lama dimasukkan (FIFO eviction) kalau cache penuh. */
  private enforceMaxSize(): void {
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
  }
}
