// Stage 6A: minimal shadow-session lifecycle. No strategy/optimization
// fields, no analytics -- just an identity + status row a1_opportunities can
// be attributed to (see migration 0025).

import { randomUUID } from "node:crypto";
import type { Queryable } from "./persist.js";

export type ShadowSessionStatus = "RUNNING" | "COMPLETED" | "FAILED";

/**
 * STEP 7: creates exactly one session row when the shadow worker starts
 * successfully (i.e. after evaluateShadowGate() in shadowDb.ts has already
 * passed). STEP 17 design choice: every process start always creates a
 * BRAND NEW session -- there is no "resume the previous RUNNING session"
 * logic. A prior crash that left a session stuck in RUNNING is simply left
 * alone (it is never silently reused or mutated by a later process) --
 * distinguishing a genuinely-still-running session from a crashed one is
 * out of scope for Stage 6A.
 */
export async function startShadowSession(db: Queryable): Promise<string> {
  const shadowSessionId = randomUUID();
  await db.query(`INSERT INTO a1_shadow_sessions (shadow_session_id, status) VALUES ($1, 'RUNNING')`, [
    shadowSessionId,
  ]);
  await db.query(`INSERT INTO a1_shadow_session_counters (shadow_session_id) VALUES ($1)`, [shadowSessionId]);
  return shadowSessionId;
}

/** STEP 8 (graceful path): mark a session COMPLETED with ended_at = now(). */
export async function completeShadowSession(db: Queryable, shadowSessionId: string): Promise<void> {
  await db.query(
    `UPDATE a1_shadow_sessions SET status = 'COMPLETED', ended_at = now() WHERE shadow_session_id = $1`,
    [shadowSessionId],
  );
}

/**
 * STEP 8 (failure path): best-effort mark FAILED. If this write itself
 * fails, the ORIGINAL error must still propagate -- callers must not let a
 * failure here swallow the real failure (see worker/index.ts fatal handler).
 */
export async function failShadowSession(db: Queryable, shadowSessionId: string): Promise<void> {
  await db.query(
    `UPDATE a1_shadow_sessions SET status = 'FAILED', ended_at = now() WHERE shadow_session_id = $1`,
    [shadowSessionId],
  );
}
