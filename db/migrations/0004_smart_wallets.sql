CREATE TABLE smart_wallets (
  address text PRIMARY KEY,
  label text,
  wallet_group wallet_group NOT NULL,
  first_seen timestamptz NOT NULL DEFAULT now(),
  last_evaluated timestamptz,
  rolling_pnl_30d numeric,
  win_rate_30d numeric,
  is_active boolean NOT NULL DEFAULT true
);
