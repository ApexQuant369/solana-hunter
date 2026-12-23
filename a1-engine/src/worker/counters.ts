// Stage 6A: bounded, per-session in-memory counters + periodic flush.
// STRICT SCOPE (spec STEP 11): exactly these 13 integer counters, nothing
// else -- no percentiles, no histograms, no MFE/MAE, no report generator.
//
// Design (STEP 12): a running-integer struct per session (bounded memory --
// no per-event list is ever kept), flushed to `a1_shadow_session_counters`
// on a periodic boundary (piggybacked on the worker's existing poll tick,
// see worker/index.ts) plus a final flush on graceful stop. Some tail loss
// between the last flush and an ungraceful crash is ACCEPTED for Stage 6A,
// not solved here.

import type { Queryable } from "./persist.js";

export interface ShadowCounters {
  providerEventsReceived: number;
  cheapFilterCandidates: number;
  queueDropped: number;
  parseSuccess: number;
  parseFailure: number;
  duplicates: number;
  normalizedSwaps: number;
  enrichmentReady: number;
  enrichmentIncomplete: number;
  a1Accepted: number;
  a1Rejected: number;
  paperEntries: number;
  paperExits: number;
}

export const COUNTER_KEYS: (keyof ShadowCounters)[] = [
  "providerEventsReceived",
  "cheapFilterCandidates",
  "queueDropped",
  "parseSuccess",
  "parseFailure",
  "duplicates",
  "normalizedSwaps",
  "enrichmentReady",
  "enrichmentIncomplete",
  "a1Accepted",
  "a1Rejected",
  "paperEntries",
  "paperExits",
];

function zeroCounters(): ShadowCounters {
  return {
    providerEventsReceived: 0,
    cheapFilterCandidates: 0,
    queueDropped: 0,
    parseSuccess: 0,
    parseFailure: 0,
    duplicates: 0,
    normalizedSwaps: 0,
    enrichmentReady: 0,
    enrichmentIncomplete: 0,
    a1Accepted: 0,
    a1Rejected: 0,
    paperEntries: 0,
    paperExits: 0,
  };
}

const COLUMN_BY_KEY: Record<keyof ShadowCounters, string> = {
  providerEventsReceived: "provider_events_received",
  cheapFilterCandidates: "cheap_filter_candidates",
  queueDropped: "queue_dropped",
  parseSuccess: "parse_success",
  parseFailure: "parse_failure",
  duplicates: "duplicates",
  normalizedSwaps: "normalized_swaps",
  enrichmentReady: "enrichment_ready",
  enrichmentIncomplete: "enrichment_incomplete",
  a1Accepted: "a1_accepted",
  a1Rejected: "a1_rejected",
  paperEntries: "paper_entries",
  paperExits: "paper_exits",
};

/**
 * Per-session in-memory counter set with bounded (O(1)) memory. `increment`
 * guards against negative/NaN input: an adversarial/buggy call site cannot
 * corrupt the running total (bad calls are dropped and logged once, the
 * total keeps counting correctly). `flush()` writes the accumulated deltas
 * onto the persisted row (additive UPDATE) and resets the in-memory deltas
 * to zero -- so a slow consumer / periodic flush never double-counts.
 */
export class ShadowCounterTracker {
  private readonly shadowSessionId: string;
  private pending: ShadowCounters = zeroCounters();

  constructor(shadowSessionId: string) {
    this.shadowSessionId = shadowSessionId;
  }

  increment(key: keyof ShadowCounters, amount = 1): void {
    if (!Number.isFinite(amount) || amount < 0) {
      console.error(`[a1-shadow-counters] increment ditolak (nilai tidak valid): ${key}=${amount}`);
      return;
    }
    this.pending[key] += amount;
  }

  /** Snapshot of not-yet-flushed deltas (read-only, for tests/inspection). */
  peekPending(): Readonly<ShadowCounters> {
    return { ...this.pending };
  }

  hasPending(): boolean {
    return COUNTER_KEYS.some((k) => this.pending[k] !== 0);
  }

  /**
   * Additive flush: adds the pending deltas onto the DB row via SQL `+`
   * (not an overwrite), then zeroes the in-memory deltas only after the
   * write succeeds -- if the write throws, deltas are retained and will be
   * included in the next flush attempt (no silent loss on a transient DB
   * error, only on an ungraceful process crash -- see module doc above).
   */
  async flush(db: Queryable): Promise<void> {
    if (!this.hasPending()) return;
    const snapshot = this.pending;
    const setClauses = COUNTER_KEYS.map((k, i) => `${COLUMN_BY_KEY[k]} = ${COLUMN_BY_KEY[k]} + $${i + 2}`).join(
      ", ",
    );
    await db.query(
      `UPDATE a1_shadow_session_counters SET ${setClauses}, updated_at = now() WHERE shadow_session_id = $1`,
      [this.shadowSessionId, ...COUNTER_KEYS.map((k) => snapshot[k])],
    );
    this.pending = zeroCounters();
  }
}
