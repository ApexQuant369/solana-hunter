-- Stage 4 (A1 broad feed): tabel antrian event swap mentah dari SIAPA SAJA
-- (bukan hanya smart_wallets), hasil subscribe program-log DEX secara luas
-- (pump.fun + Raydium AMM v4) di collector, dikonsumsi a1-engine lewat polling
-- (pola sama seperti wallet_events, lihat 0017_whale_intelligence.sql). Additive
-- only -- tidak mengubah wallet_events/smart_wallets sama sekali.
CREATE TABLE IF NOT EXISTS raw_swap_events (
  id BIGSERIAL PRIMARY KEY,
  tx_signature TEXT NOT NULL UNIQUE,
  dex TEXT NOT NULL,
  program_id TEXT NOT NULL,
  trader_address TEXT NOT NULL,
  input_mint TEXT NOT NULL,
  output_mint TEXT NOT NULL,
  input_amount DOUBLE PRECISION NOT NULL,
  output_amount DOUBLE PRECISION NOT NULL,
  slot BIGINT,
  block_time TIMESTAMPTZ,
  collector_received_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_raw_swap_events_created_at ON raw_swap_events (created_at);
