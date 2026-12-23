CREATE TABLE tokens (
  mint_address text PRIMARY KEY,
  symbol text,
  name text,
  created_at timestamptz,
  deployer_address text,
  mint_authority_revoked boolean NOT NULL DEFAULT false,
  freeze_authority_revoked boolean NOT NULL DEFAULT false,
  lp_status lp_status NOT NULL DEFAULT 'unknown',
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  source token_source NOT NULL
);

CREATE INDEX idx_tokens_deployer ON tokens (deployer_address);
