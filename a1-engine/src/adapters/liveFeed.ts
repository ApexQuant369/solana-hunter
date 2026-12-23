// Titik masuk tunggal Stage 1: terima satu RawSwapEvent (bentuk provider-
// independent), jalankan normalize -> dedupe, dan kembalikan hasil + counters.
// Ini BUKAN worker/subscriber -- tidak ada I/O, tidak menyentuh DB, tidak
// memanggil executor paper a1-engine mana pun. worker/index.ts (stub, lihat
// komentar di dalamnya) sengaja tidak diubah di stage ini.

import { SwapDedupeCache } from "./dedupe.js";
import { normalizeSwapEvent } from "./normalize.js";
import type { NormalizeCounters, NormalizedSwapEvent, NormalizeIgnoreReason, RawSwapEvent } from "./types.js";

export interface LiveFeedProcessResult {
  event: NormalizedSwapEvent | null;
  reason?: NormalizeIgnoreReason;
}

export class LiveFeedProcessor {
  private readonly dedupe: SwapDedupeCache;
  private readonly counters: NormalizeCounters = {
    received: 0,
    normalized: 0,
    ignored: 0,
    malformed: 0,
    duplicatesDropped: 0,
  };

  constructor(dedupe: SwapDedupeCache) {
    this.dedupe = dedupe;
  }

  process(raw: RawSwapEvent | null | undefined, options: { source: string; nowMs?: number }): LiveFeedProcessResult {
    this.counters.received += 1;

    const result = normalizeSwapEvent(raw, options);
    if (!result.event) {
      this.counters.ignored += 1;
      if (result.reason === "MALFORMED") this.counters.malformed += 1;
      return result;
    }

    if (this.dedupe.seen(result.event.signature, options.nowMs)) {
      this.counters.ignored += 1;
      this.counters.duplicatesDropped += 1;
      return { event: null, reason: "DUPLICATE" };
    }

    this.counters.normalized += 1;
    return { event: result.event };
  }

  getCounters(): NormalizeCounters {
    return { ...this.counters };
  }
}
