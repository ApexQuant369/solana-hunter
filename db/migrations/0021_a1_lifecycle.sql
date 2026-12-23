-- Stage 3: A1 lifecycle persistence + correlation + latency wiring.
-- Additive only -- tidak mengubah/menghapus kolom yang sudah ada di 0020.
-- a1_opportunities menjadi satu-satunya tabel yang menyimpan SETIAP event A1
-- yang sempat ternormalisasi (punya signature), termasuk yang gagal enrichment
-- atau ditolak pipeline -- bukan cuma yang lolos (kolom `passed` lama tetap ada
-- dan tetap benar utk kasus itu, tapi sekarang `status` adalah sumber kebenaran
-- lifecycle yang lebih presisi, lihat CHECK di bawah).

ALTER TABLE a1_opportunities
  ADD COLUMN signature text,
  ADD COLUMN status text NOT NULL DEFAULT 'PIPELINE_EVALUATED'
    CHECK (status IN ('NORMALIZE_FAILED', 'INCOMPLETE', 'NOT_CANDIDATE', 'REJECTED', 'ACCEPTED', 'PIPELINE_EVALUATED')),
  ADD COLUMN side text CHECK (side IN ('BUY', 'SELL')),
  ADD COLUMN base_amount numeric,
  ADD COLUMN quote_amount numeric,
  ADD COLUMN price_usd numeric,
  ADD COLUMN price_kind text CHECK (price_kind IN ('EXECUTION_PRICE', 'POOL_REFERENCE_PRICE', 'EXTERNAL_REFERENCE_PRICE')),
  ADD COLUMN dex text,
  ADD COLUMN pool_address text,
  ADD COLUMN confidence text CHECK (confidence IN ('HIGH', 'MEDIUM', 'LOW')),
  ADD COLUMN enrichment_source jsonb,
  ADD COLUMN market_state_age_ms numeric,
  ADD COLUMN enrichment_reasons text[] NOT NULL DEFAULT '{}',
  ADD COLUMN slot bigint,
  ADD COLUMN observed_at timestamptz,
  ADD COLUMN collector_received_at timestamptz,
  ADD COLUMN normalized_at timestamptz,
  ADD COLUMN enrichment_started_at timestamptz,
  ADD COLUMN enrichment_completed_at timestamptz,
  ADD COLUMN pipeline_started_at timestamptz,
  ADD COLUMN pipeline_completed_at timestamptz,
  ADD COLUMN persisted_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN normalization_latency_ms numeric,
  ADD COLUMN enrichment_latency_ms numeric,
  ADD COLUMN persistence_latency_ms numeric,
  ADD COLUMN total_latency_ms numeric;

-- Correlation + idempotency: satu signature -> paling banyak satu baris
-- lifecycle. Nullable (event yang gagal normalize sebelum sempat punya
-- signature valid tidak pernah dipersist -- lihat worker/lifecycle.ts) tapi
-- kalau ada, harus unik supaya replay/duplicate tidak pernah menggandakan baris.
CREATE UNIQUE INDEX idx_a1_opportunities_signature ON a1_opportunities (signature) WHERE signature IS NOT NULL;

-- trade_usd/pool_liquidity_usd/trade_to_liquidity_ratio di 0020 di-declare NOT
-- NULL, tapi status baru (NORMALIZE_FAILED/INCOMPLETE) secara sah tidak akan
-- pernah punya angka-angka itu (data belum tentu ada -- fail-closed, bukan 0).
-- Dilonggarkan jadi nullable secara additive; existing rows (passed dari 0020,
-- semua sudah NOT NULL) tidak terpengaruh.
ALTER TABLE a1_opportunities ALTER COLUMN trade_usd DROP NOT NULL;
ALTER TABLE a1_opportunities ALTER COLUMN pool_liquidity_usd DROP NOT NULL;
ALTER TABLE a1_opportunities ALTER COLUMN trade_to_liquidity_ratio DROP NOT NULL;
ALTER TABLE a1_opportunities ALTER COLUMN decision_snapshot DROP NOT NULL;

CREATE INDEX idx_a1_opportunities_status ON a1_opportunities (status);

-- Idempotency utk paper positions: satu opportunity (== satu signature) tidak
-- boleh pernah membuka lebih dari satu posisi paper.
ALTER TABLE a1_positions ADD CONSTRAINT uq_a1_positions_opportunity UNIQUE (opportunity_id);
