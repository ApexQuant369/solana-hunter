ALTER TABLE tokens
  ADD COLUMN IF NOT EXISTS image_uri text,
  ADD COLUMN IF NOT EXISTS metadata_uri text,
  ADD COLUMN IF NOT EXISTS metadata_checked_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_tokens_metadata_pending
  ON tokens (metadata_checked_at NULLS FIRST)
  WHERE image_uri IS NULL OR symbol IS NULL OR name IS NULL;
