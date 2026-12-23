CREATE TABLE positions (
  id bigserial PRIMARY KEY,
  token_mint text NOT NULL REFERENCES tokens(mint_address),
  mode position_mode NOT NULL DEFAULT 'paper',
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  entry_price numeric NOT NULL,
  exit_price numeric,
  size_sol numeric NOT NULL,
  simulated_slippage_pct numeric,
  trigger_signal jsonb,
  score_at_entry integer,
  pnl_sol numeric,
  pnl_pct numeric,
  close_reason text
);

CREATE INDEX idx_positions_token ON positions (token_mint);
CREATE INDEX idx_positions_open ON positions (closed_at) WHERE closed_at IS NULL;
