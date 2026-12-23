import { describe, it, expect } from "vitest";
import { ShadowCounterTracker, COUNTER_KEYS } from "./counters.js";
import type { Queryable, QueryResult } from "./persist.js";

class FakeCounterDb implements Queryable {
  row: Record<string, number> = Object.fromEntries(COUNTER_KEYS.map((k) => [k, 0]));
  flushCalls = 0;
  failNext = false;

  async query<T = unknown>(text: string, params: unknown[] = []): Promise<QueryResult<T>> {
    const sql = text.replace(/\s+/g, " ").trim();
    if (sql.startsWith("UPDATE a1_shadow_session_counters SET")) {
      this.flushCalls += 1;
      if (this.failNext) {
        this.failNext = false;
        throw new Error("transient DB error during flush");
      }
      // params[0] = shadow_session_id, rest = deltas in COUNTER_KEYS order
      COUNTER_KEYS.forEach((key, i) => {
        this.row[key] += params[i + 1] as number;
      });
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`FakeCounterDb: unhandled query: ${sql}`);
  }
}

describe("ShadowCounterTracker", () => {
  it("starts every counter at zero, scoped per session instance", () => {
    const tracker = new ShadowCounterTracker("session-a");
    const pending = tracker.peekPending();
    for (const key of COUNTER_KEYS) expect(pending[key]).toBe(0);
  });

  it("increments the named counter only, leaving others untouched", () => {
    const tracker = new ShadowCounterTracker("session-a");
    tracker.increment("a1Accepted");
    tracker.increment("a1Accepted");
    tracker.increment("paperEntries");
    const pending = tracker.peekPending();
    expect(pending.a1Accepted).toBe(2);
    expect(pending.paperEntries).toBe(1);
    expect(pending.a1Rejected).toBe(0);
  });

  it("rejects negative increments without corrupting the running total", () => {
    const tracker = new ShadowCounterTracker("session-a");
    tracker.increment("duplicates", 3);
    tracker.increment("duplicates", -5);
    expect(tracker.peekPending().duplicates).toBe(3);
  });

  it("rejects NaN/non-finite increments without corrupting the running total", () => {
    const tracker = new ShadowCounterTracker("session-a");
    tracker.increment("parseFailure", 2);
    tracker.increment("parseFailure", NaN);
    tracker.increment("parseFailure", Infinity);
    expect(tracker.peekPending().parseFailure).toBe(2);
  });

  it("flush() writes accumulated deltas and resets in-memory pending to zero", async () => {
    const db = new FakeCounterDb();
    const tracker = new ShadowCounterTracker("session-a");
    tracker.increment("providerEventsReceived", 10);
    tracker.increment("a1Accepted", 2);
    await tracker.flush(db);
    expect(db.row.providerEventsReceived).toBe(10);
    expect(db.row.a1Accepted).toBe(2);
    expect(tracker.peekPending().providerEventsReceived).toBe(0);
    expect(tracker.hasPending()).toBe(false);
  });

  it("flush() is additive across multiple flushes, not an overwrite", async () => {
    const db = new FakeCounterDb();
    const tracker = new ShadowCounterTracker("session-a");
    tracker.increment("normalizedSwaps", 5);
    await tracker.flush(db);
    tracker.increment("normalizedSwaps", 3);
    await tracker.flush(db);
    expect(db.row.normalizedSwaps).toBe(8);
    expect(db.flushCalls).toBe(2);
  });

  it("flush() with nothing pending is a no-op (no DB call)", async () => {
    const db = new FakeCounterDb();
    const tracker = new ShadowCounterTracker("session-a");
    await tracker.flush(db);
    expect(db.flushCalls).toBe(0);
  });

  it("a failed flush retains pending deltas for the next attempt (no silent loss on transient error)", async () => {
    const db = new FakeCounterDb();
    db.failNext = true;
    const tracker = new ShadowCounterTracker("session-a");
    tracker.increment("queueDropped", 4);
    await expect(tracker.flush(db)).rejects.toThrow("transient DB error during flush");
    expect(tracker.peekPending().queueDropped).toBe(4);
    await tracker.flush(db);
    expect(db.row.queueDropped).toBe(4);
  });

  it("two independent session trackers never share counters", () => {
    const a = new ShadowCounterTracker("session-a");
    const b = new ShadowCounterTracker("session-b");
    a.increment("a1Accepted", 5);
    expect(b.peekPending().a1Accepted).toBe(0);
  });
});
