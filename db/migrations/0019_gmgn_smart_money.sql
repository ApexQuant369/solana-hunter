CREATE TABLE gmgn_smart_money_events (
  id bigserial PRIMARY KEY,
  transaction_hash text NOT NULL,
  maker_address text NOT NULL,
  token_mint text NOT NULL,
  side wallet_event_side NOT NULL,
  amount_usd numeric,
  price_usd numeric,
  traded_at timestamptz NOT NULL,
  token_symbol text,
  maker_tags jsonb NOT NULL DEFAULT '[]'::jsonb,
  raw_event jsonb NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (transaction_hash, maker_address, token_mint, side)
);

CREATE INDEX idx_gmgn_smart_money_maker_time
  ON gmgn_smart_money_events (maker_address, traded_at DESC);

CREATE INDEX idx_gmgn_smart_money_token_time
  ON gmgn_smart_money_events (token_mint, traded_at DESC);

CREATE TABLE external_wallet_labels (
  provider text NOT NULL,
  wallet_address text NOT NULL,
  label text NOT NULL,
  tags jsonb NOT NULL DEFAULT '[]'::jsonb,
  first_seen timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, wallet_address)
);

