CREATE TABLE filter_results (
  id bigserial PRIMARY KEY,
  token_mint text NOT NULL REFERENCES tokens(mint_address),
  ts timestamptz NOT NULL DEFAULT now(),
  passed_hard_filter boolean NOT NULL,
  reject_reason text,
  score integer,
  score_breakdown jsonb
);

CREATE INDEX idx_filter_results_mint_ts ON filter_results (token_mint, ts);
