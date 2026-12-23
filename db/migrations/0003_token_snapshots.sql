CREATE TABLE token_snapshots (
  id bigserial PRIMARY KEY,
  token_mint text NOT NULL REFERENCES tokens(mint_address),
  ts timestamptz NOT NULL DEFAULT now(),
  price_usd numeric,
  liquidity_usd numeric,
  market_cap numeric,
  holder_count integer,
  top10_holder_pct numeric,
  volume_1h numeric
);

CREATE INDEX idx_token_snapshots_mint_ts ON token_snapshots (token_mint, ts);
