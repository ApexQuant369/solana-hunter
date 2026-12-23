ALTER TABLE positions
  ADD COLUMN IF NOT EXISTS entry_token_amount_raw text;

ALTER TABLE positions
  DROP CONSTRAINT IF EXISTS positions_entry_token_amount_raw_valid;

ALTER TABLE positions
  ADD CONSTRAINT positions_entry_token_amount_raw_valid
  CHECK (entry_token_amount_raw IS NULL OR entry_token_amount_raw ~ '^[0-9]+$');
