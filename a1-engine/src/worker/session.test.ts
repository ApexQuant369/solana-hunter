import { describe, it, expect } from "vitest";
import { startShadowSession, completeShadowSession, failShadowSession } from "./session.js";
import type { Queryable, QueryResult } from "./persist.js";

// Minimal in-memory Queryable implementing exactly the SQL shapes
// session.ts issues -- NOT a Postgres/pglite integration test (that lives in
// the separate pglite verification described in the FINAL REPORT section D).
// This exercises session.ts's own logic (id generation, status transitions)
// in isolation.
class FakeSessionDb implements Queryable {
  sessions = new Map<string, { shadow_session_id: string; status: string; ended_at: Date | null }>();
  counterRows = new Set<string>();

  async query<T = unknown>(text: string, params: unknown[] = []): Promise<QueryResult<T>> {
    const sql = text.replace(/\s+/g, " ").trim();
    if (sql.startsWith("INSERT INTO a1_shadow_sessions")) {
      const [id] = params as [string];
      this.sessions.set(id, { shadow_session_id: id, status: "RUNNING", ended_at: null });
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith("INSERT INTO a1_shadow_session_counters")) {
      const [id] = params as [string];
      this.counterRows.add(id);
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith("UPDATE a1_shadow_sessions SET status = 'COMPLETED'")) {
      const [id] = params as [string];
      const row = this.sessions.get(id);
      if (row) {
        row.status = "COMPLETED";
        row.ended_at = new Date();
      }
      return { rows: [], rowCount: row ? 1 : 0 };
    }
    if (sql.startsWith("UPDATE a1_shadow_sessions SET status = 'FAILED'")) {
      const [id] = params as [string];
      const row = this.sessions.get(id);
      if (row) {
        row.status = "FAILED";
        row.ended_at = new Date();
      }
      return { rows: [], rowCount: row ? 1 : 0 };
    }
    throw new Error(`FakeSessionDb: unhandled query: ${sql}`);
  }
}

describe("startShadowSession", () => {
  it("creates exactly one RUNNING session row and one counters row with a real UUID", async () => {
    const db = new FakeSessionDb();
    const id = await startShadowSession(db);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(db.sessions.size).toBe(1);
    expect(db.sessions.get(id)?.status).toBe("RUNNING");
    expect(db.counterRows.has(id)).toBe(true);
  });

  it("two independent sessions never collide (STEP 17 restart behavior)", async () => {
    const db = new FakeSessionDb();
    const idA = await startShadowSession(db);
    const idB = await startShadowSession(db);
    expect(idA).not.toBe(idB);
    expect(db.sessions.size).toBe(2);
  });
});

describe("completeShadowSession", () => {
  it("marks a session COMPLETED with ended_at set", async () => {
    const db = new FakeSessionDb();
    const id = await startShadowSession(db);
    await completeShadowSession(db, id);
    const row = db.sessions.get(id)!;
    expect(row.status).toBe("COMPLETED");
    expect(row.ended_at).not.toBeNull();
  });
});

describe("failShadowSession", () => {
  it("marks a session FAILED with ended_at set", async () => {
    const db = new FakeSessionDb();
    const id = await startShadowSession(db);
    await failShadowSession(db, id);
    const row = db.sessions.get(id)!;
    expect(row.status).toBe("FAILED");
    expect(row.ended_at).not.toBeNull();
  });

  it("propagates the finalize error rather than swallowing it when the write itself fails", async () => {
    const db: Queryable = {
      query: async () => {
        throw new Error("DB unreachable mid-finalize");
      },
    };
    await expect(failShadowSession(db, "does-not-matter")).rejects.toThrow("DB unreachable mid-finalize");
  });
});
