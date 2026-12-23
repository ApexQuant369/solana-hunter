ALTER TYPE wallet_group ADD VALUE IF NOT EXISTS 'whale_descendant';

CREATE TABLE wallet_entities (
  id bigserial PRIMARY KEY,
  root_address text NOT NULL UNIQUE,
  label text,
  confidence numeric NOT NULL DEFAULT 100 CHECK (confidence BETWEEN 0 AND 100),
  status text NOT NULL DEFAULT 'watching' CHECK (status IN ('watching', 'qualified', 'paused')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE wallet_entity_members (
  entity_id bigint NOT NULL REFERENCES wallet_entities(id) ON DELETE CASCADE,
  address text NOT NULL REFERENCES smart_wallets(address) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('root', 'funding', 'descendant')),
  hop_depth integer NOT NULL DEFAULT 0 CHECK (hop_depth BETWEEN 0 AND 8),
  confidence numeric NOT NULL CHECK (confidence BETWEEN 0 AND 100),
  discovered_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity_id, address)
);

CREATE INDEX idx_wallet_entity_members_address ON wallet_entity_members (address);

CREATE TABLE wallet_funding_edges (
  id bigserial PRIMARY KEY,
  entity_id bigint NOT NULL REFERENCES wallet_entities(id) ON DELETE CASCADE,
  source_address text NOT NULL,
  target_address text NOT NULL,
  amount_sol numeric NOT NULL CHECK (amount_sol > 0),
  tx_signature text NOT NULL,
  block_time timestamptz NOT NULL,
  hop_depth integer NOT NULL CHECK (hop_depth BETWEEN 1 AND 8),
  confidence numeric NOT NULL CHECK (confidence BETWEEN 0 AND 100),
  UNIQUE (tx_signature, source_address, target_address)
);

CREATE INDEX idx_wallet_funding_edges_target_time ON wallet_funding_edges (target_address, block_time DESC);
CREATE INDEX idx_wallet_funding_edges_entity_time ON wallet_funding_edges (entity_id, block_time DESC);

CREATE TABLE whale_signals (
  id bigserial PRIMARY KEY,
  entity_id bigint NOT NULL REFERENCES wallet_entities(id),
  wallet_event_id bigint NOT NULL UNIQUE REFERENCES wallet_events(id),
  wallet_address text NOT NULL,
  token_mint text NOT NULL,
  observed_at timestamptz NOT NULL,
  funding_confidence numeric NOT NULL CHECK (funding_confidence BETWEEN 0 AND 100),
  wallet_quality_score numeric NOT NULL CHECK (wallet_quality_score BETWEEN 0 AND 100),
  signal_score numeric NOT NULL CHECK (signal_score BETWEEN 0 AND 100),
  status text NOT NULL DEFAULT 'detected'
    CHECK (status IN ('detected', 'qualified', 'rejected', 'paper_opened', 'expired')),
  reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_whale_signals_created ON whale_signals (created_at DESC);
CREATE INDEX idx_whale_signals_status_score ON whale_signals (status, signal_score DESC);

