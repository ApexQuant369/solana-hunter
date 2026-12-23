CREATE TABLE daily_pnl (
  trade_date date PRIMARY KEY,
  realized_pnl_sol numeric NOT NULL DEFAULT 0,
  gross_pnl_sol numeric NOT NULL DEFAULT 0,
  total_fee_sol numeric NOT NULL DEFAULT 0,
  trade_count integer NOT NULL DEFAULT 0,
  win_count integer NOT NULL DEFAULT 0,
  loss_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Backfill dari posisi closed yang sudah ada. Hari perdagangan mengikuti Bangkok,
-- bukan UTC, agar rekap harian sesuai penggunaan lokal.
INSERT INTO daily_pnl (
  trade_date, realized_pnl_sol, gross_pnl_sol, total_fee_sol,
  trade_count, win_count, loss_count, updated_at
)
SELECT
  (p.closed_at AT TIME ZONE 'Asia/Bangkok')::date AS trade_date,
  SUM(p.pnl_sol) AS realized_pnl_sol,
  SUM(p.pnl_sol + COALESCE(f.total_fee_sol, 0)) AS gross_pnl_sol,
  SUM(COALESCE(f.total_fee_sol, 0)) AS total_fee_sol,
  COUNT(*)::integer AS trade_count,
  COUNT(*) FILTER (WHERE p.pnl_sol > 0)::integer AS win_count,
  COUNT(*) FILTER (WHERE p.pnl_sol < 0)::integer AS loss_count,
  now()
FROM positions p
LEFT JOIN LATERAL (
  SELECT ABS(COALESCE(SUM(vl.amount_sol) FILTER (WHERE vl.type = 'fee'), 0)) AS total_fee_sol
  FROM virtual_ledger vl WHERE vl.position_id = p.id
) f ON true
WHERE p.closed_at IS NOT NULL AND p.pnl_sol IS NOT NULL
GROUP BY (p.closed_at AT TIME ZONE 'Asia/Bangkok')::date
ON CONFLICT (trade_date) DO UPDATE SET
  realized_pnl_sol = EXCLUDED.realized_pnl_sol,
  gross_pnl_sol = EXCLUDED.gross_pnl_sol,
  total_fee_sol = EXCLUDED.total_fee_sol,
  trade_count = EXCLUDED.trade_count,
  win_count = EXCLUDED.win_count,
  loss_count = EXCLUDED.loss_count,
  updated_at = EXCLUDED.updated_at;
