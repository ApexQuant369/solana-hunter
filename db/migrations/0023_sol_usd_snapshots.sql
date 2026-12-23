-- Stage 5B (A1 engine): SOL/USD reference snapshots, polled ~10s from
-- DexScreener alongside momentum_snapshots (see
-- collector/src/snapshot/momentumWorker.ts). a1-engine reads the latest row
-- here (adapters/solUsd.ts) instead of ever calling DexScreener itself per
-- swap. Additive only -- does not touch momentum_snapshots/token_snapshots.
CREATE TABLE IF NOT EXISTS sol_usd_snapshots (
  id BIGSERIAL PRIMARY KEY,
  price_usd DOUBLE PRECISION NOT NULL,
  liquidity_usd DOUBLE PRECISION,
  dex_id TEXT,
  pair_address TEXT,
  observed_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sol_usd_snapshots_observed_at ON sol_usd_snapshots (observed_at DESC);
