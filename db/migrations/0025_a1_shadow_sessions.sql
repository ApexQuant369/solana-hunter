-- Stage 6A: isolated shadow-runtime foundation. Purely additive -- no historical
-- migration touched, no existing column/table altered destructively.
--
-- Scope (see CLAUDE.md / Stage 6A spec): a minimal shadow-session model, a
-- lifecycle-correlation column on a1_opportunities, and bounded per-session
-- counters. NO analytics (percentiles/histograms/MFE-MAE/report generator) --
-- that is explicitly deferred to a future stage.

-- UUID is generated in application code (node:crypto randomUUID(), see
-- a1-engine/src/worker/session.ts) rather than a DB-side default -- avoids a
-- dependency on the pgcrypto extension (gen_random_uuid()) being available/
-- enabled on every target Postgres (including the pglite test instance used
-- to verify this migration -- see STAGE 6A report section D).
CREATE TABLE a1_shadow_sessions (
  shadow_session_id uuid PRIMARY KEY,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  status text NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING', 'COMPLETED', 'FAILED'))
);

-- Lifecycle correlation (STEP 9): nullable so every pre-Stage-6A row (and any
-- row ever written by the normal, non-shadow a1-engine worker) stays valid
-- with this column simply null. Only rows written while A1_SHADOW_MODE=true
-- get a non-null value (see a1-engine/src/worker/session.ts).
ALTER TABLE a1_opportunities
  ADD COLUMN shadow_session_id uuid REFERENCES a1_shadow_sessions(shadow_session_id);

CREATE INDEX idx_a1_opportunities_shadow_session_id ON a1_opportunities (shadow_session_id);

-- a1_positions deliberately does NOT get its own shadow_session_id column --
-- it already has a reliable FK to a1_opportunities (opportunity_id, from
-- Stage 3 / migration 0020), and every a1_positions row is created from an
-- ACCEPTED a1_opportunities row in the same transaction (see lifecycle.ts).
-- Session attribution for a paper position is derived via
-- `JOIN a1_opportunities ON a1_positions.opportunity_id = a1_opportunities.id`.
-- Duplicating the column would be redundant write-surface for no additional
-- correctness (see STAGE 6A report section I).

-- STEP 11/12: bounded per-session counters. One row per session, updated via
-- periodic flush from an in-memory struct (not one write per event -- see
-- a1-engine/src/worker/counters.ts). Exactly the 13 counters in the spec,
-- nothing more (no percentiles/histograms here).
CREATE TABLE a1_shadow_session_counters (
  shadow_session_id uuid PRIMARY KEY REFERENCES a1_shadow_sessions(shadow_session_id),
  provider_events_received bigint NOT NULL DEFAULT 0,
  cheap_filter_candidates bigint NOT NULL DEFAULT 0,
  queue_dropped bigint NOT NULL DEFAULT 0,
  parse_success bigint NOT NULL DEFAULT 0,
  parse_failure bigint NOT NULL DEFAULT 0,
  duplicates bigint NOT NULL DEFAULT 0,
  normalized_swaps bigint NOT NULL DEFAULT 0,
  enrichment_ready bigint NOT NULL DEFAULT 0,
  enrichment_incomplete bigint NOT NULL DEFAULT 0,
  a1_accepted bigint NOT NULL DEFAULT 0,
  a1_rejected bigint NOT NULL DEFAULT 0,
  paper_entries bigint NOT NULL DEFAULT 0,
  paper_exits bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
