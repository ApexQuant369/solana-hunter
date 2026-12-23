-- A1 Order-Flow / Low-Latency Opportunity Engine (paper-only, additive).
-- Tidak mengubah tabel/kolom/enum yang sudah ada. Kalau A1_ENGINE_ENABLED=false,
-- tabel ini tetap ada tapi selalu kosong -- tidak ada dampak ke service lain.

CREATE TABLE a1_opportunities (
  id bigserial PRIMARY KEY,
  mint_address text NOT NULL,
  detected_at timestamptz NOT NULL DEFAULT now(),
  trade_usd numeric NOT NULL,
  pool_liquidity_usd numeric NOT NULL,
  trade_to_liquidity_ratio numeric NOT NULL,
  estimated_impact_pct numeric,
  buy_pressure numeric,
  already_moved_pct numeric,
  remaining_impact_pct numeric,
  pipeline_latency_ms numeric,
  a1_score numeric,
  expected_net_edge_pct numeric,
  passed boolean NOT NULL,
  rejection_reasons text[] NOT NULL DEFAULT '{}',
  decision_snapshot jsonb NOT NULL
);

CREATE INDEX idx_a1_opportunities_mint ON a1_opportunities (mint_address);
CREATE INDEX idx_a1_opportunities_detected_at ON a1_opportunities (detected_at);

CREATE TABLE a1_positions (
  id bigserial PRIMARY KEY,
  opportunity_id bigint NOT NULL REFERENCES a1_opportunities(id) ON DELETE CASCADE,
  mint_address text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  entry_price numeric NOT NULL,
  exit_price numeric,
  gross_pnl_pct numeric,
  fees_pct numeric,
  simulated_slippage_pct numeric,
  net_pnl_pct numeric,
  hold_ms bigint,
  predicted_impact_pct numeric,
  realized_move_pct numeric,
  a1_score numeric NOT NULL,
  buy_pressure_at_entry numeric NOT NULL,
  pipeline_latency_ms numeric NOT NULL,
  exit_reason text CHECK (exit_reason IN ('MICRO_TP', 'FLOW_REVERSAL', 'MAX_HOLD', 'ADVERSE_MOVE'))
);

CREATE INDEX idx_a1_positions_mint ON a1_positions (mint_address);
CREATE INDEX idx_a1_positions_status ON a1_positions (status);
