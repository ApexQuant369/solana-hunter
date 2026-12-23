CREATE TABLE virtual_ledger (
  id bigserial PRIMARY KEY,
  ts timestamptz NOT NULL DEFAULT now(),
  type ledger_entry_type NOT NULL,
  amount_sol numeric NOT NULL,
  balance_after numeric NOT NULL,
  position_id bigint REFERENCES positions(id)
);

CREATE INDEX idx_virtual_ledger_position ON virtual_ledger (position_id);
