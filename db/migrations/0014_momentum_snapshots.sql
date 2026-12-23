CREATE TABLE IF NOT EXISTS momentum_snapshots (
  id bigserial PRIMARY KEY,
  token_mint text NOT NULL REFERENCES tokens(mint_address),
  ts timestamptz NOT NULL DEFAULT now(),
  dex_id text NOT NULL,
  pair_address text,
  price_usd numeric,
  liquidity_usd numeric,
  buys_5m integer NOT NULL DEFAULT 0,
  sells_5m integer NOT NULL DEFAULT 0,
  volume_5m numeric NOT NULL DEFAULT 0,
  price_change_5m numeric
);

CREATE INDEX IF NOT EXISTS idx_momentum_snapshots_mint_ts
  ON momentum_snapshots (token_mint, ts DESC);
CREATE INDEX IF NOT EXISTS idx_momentum_snapshots_ts
  ON momentum_snapshots (ts DESC);
