CREATE TABLE wallet_events (
  id bigserial PRIMARY KEY,
  wallet_address text NOT NULL REFERENCES smart_wallets(address),
  token_mint text NOT NULL,
  side wallet_event_side NOT NULL,
  amount_sol numeric NOT NULL,
  amount_token numeric NOT NULL,
  tx_signature text NOT NULL UNIQUE,
  block_time timestamptz NOT NULL
);

CREATE INDEX idx_wallet_events_token_time ON wallet_events (token_mint, block_time);
CREATE INDEX idx_wallet_events_wallet_time ON wallet_events (wallet_address, block_time);
