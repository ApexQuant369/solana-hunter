CREATE TABLE wallet_discovery_scans (
  token_mint text PRIMARY KEY REFERENCES tokens(mint_address),
  scanned_at timestamptz NOT NULL DEFAULT now(),
  buyer_count integer NOT NULL DEFAULT 0,
  status text NOT NULL CHECK (status IN ('completed','undeterminable','failed'))
);

CREATE TABLE wallet_discovery_observations (
  id bigserial PRIMARY KEY,
  wallet_address text NOT NULL,
  token_mint text NOT NULL REFERENCES tokens(mint_address),
  observed_at timestamptz NOT NULL DEFAULT now(),
  entry_price_usd numeric,
  UNIQUE (wallet_address, token_mint)
);

CREATE INDEX idx_wallet_discovery_observations_wallet ON wallet_discovery_observations (wallet_address, observed_at DESC);

CREATE TABLE wallet_discovery_candidates (
  wallet_address text PRIMARY KEY,
  first_seen timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now(),
  distinct_tokens integer NOT NULL DEFAULT 0,
  winning_tokens integer NOT NULL DEFAULT 0,
  win_rate numeric NOT NULL DEFAULT 0,
  average_return_pct numeric NOT NULL DEFAULT 0,
  discovery_score numeric NOT NULL DEFAULT 0 CHECK (discovery_score BETWEEN 0 AND 100),
  status text NOT NULL DEFAULT 'observing' CHECK (status IN ('observing','qualified','promoted','rejected')),
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX idx_wallet_discovery_candidates_score ON wallet_discovery_candidates (status, discovery_score DESC);

