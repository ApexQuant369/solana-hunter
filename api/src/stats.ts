// Fungsi murni buat kalkulasi statistik trading -- tanpa I/O, testable dengan
// fixture. Semua input adalah posisi closed, mode=paper (filter dilakukan di
// db.ts sebelum masuk sini).

export interface ClosedTrade {
  pnl_sol: number;
  pnl_pct: number;
  opened_at: string | Date;
  closed_at: string | Date;
}

export function computeWinRate(trades: ClosedTrade[]): number {
  if (trades.length === 0) return 0;
  const wins = trades.filter((t) => t.pnl_sol > 0).length;
  return (wins / trades.length) * 100;
}

export function computeExpectancy(trades: ClosedTrade[]): { sol: number | null; pct: number | null } {
  if (trades.length === 0) return { sol: null, pct: null };
  const sol = trades.reduce((sum, t) => sum + t.pnl_sol, 0) / trades.length;
  const pct = trades.reduce((sum, t) => sum + t.pnl_pct, 0) / trades.length;
  return { sol, pct };
}

// grossProfit / grossLoss. null kalau belum ada trade rugi (rasio tak terhingga,
// tidak representable di JSON) ATAU belum ada trade sama sekali.
export function computeProfitFactor(trades: ClosedTrade[]): number | null {
  if (trades.length === 0) return null;
  const grossProfit = trades.filter((t) => t.pnl_sol > 0).reduce((sum, t) => sum + t.pnl_sol, 0);
  const grossLoss = Math.abs(trades.filter((t) => t.pnl_sol < 0).reduce((sum, t) => sum + t.pnl_sol, 0));
  if (grossLoss === 0) return null;
  return grossProfit / grossLoss;
}

export function computeAvgHoldTimeHours(trades: ClosedTrade[]): number | null {
  if (trades.length === 0) return null;
  const totalMs = trades.reduce((sum, t) => {
    const opened = new Date(t.opened_at).getTime();
    const closed = new Date(t.closed_at).getTime();
    return sum + (closed - opened);
  }, 0);
  return totalMs / trades.length / (60 * 60 * 1000);
}

// Max drawdown dari equity curve (saldo berjalan virtual_ledger, urut waktu) --
// penurunan terbesar dari peak-to-trough, dalam persen dari peak saat itu.
export function computeMaxDrawdownPct(equityCurve: number[]): number {
  if (equityCurve.length === 0) return 0;
  let peak = equityCurve[0];
  let maxDrawdown = 0;
  for (const value of equityCurve) {
    if (value > peak) peak = value;
    if (peak > 0) {
      const drawdown = ((peak - value) / peak) * 100;
      if (drawdown > maxDrawdown) maxDrawdown = drawdown;
    }
  }
  return maxDrawdown;
}

export interface OverviewStats {
  trade_count: number;
  win_rate_pct: number;
  expectancy_sol: number | null;
  expectancy_pct: number | null;
  profit_factor: number | null;
  max_drawdown_pct: number;
  avg_hold_time_hours: number | null;
}

export function buildOverviewStats(trades: ClosedTrade[], equityCurve: number[]): OverviewStats {
  const expectancy = computeExpectancy(trades);
  return {
    trade_count: trades.length,
    win_rate_pct: computeWinRate(trades),
    expectancy_sol: expectancy.sol,
    expectancy_pct: expectancy.pct,
    profit_factor: computeProfitFactor(trades),
    max_drawdown_pct: computeMaxDrawdownPct(equityCurve),
    avg_hold_time_hours: computeAvgHoldTimeHours(trades),
  };
}

export interface SignalBucketTrade extends ClosedTrade {
  smart_wallet_count: number | null;
  score_at_entry: number | null;
}

// Tanpa max_drawdown_pct -- drawdown adalah konsep equity curve keseluruhan,
// gak natural dipecah per bucket sinyal (lihat /stats/overview buat itu).
export interface SignalBucketStats {
  signal: string;
  trade_count: number;
  win_rate_pct: number;
  expectancy_sol: number | null;
  expectancy_pct: number | null;
  profit_factor: number | null;
  avg_hold_time_hours: number | null;
}

// Bucket "kombinasi sinyal" dari trigger_signal -- lihat README buat penjelasan
// kenapa bucket ini yang dipilih (contoh dari build-plan, bukan daftar tertutup).
const HIGH_SCORE_THRESHOLD = 85;

function bucketFor(trade: SignalBucketTrade): string {
  const wallets = trade.smart_wallet_count ?? 0;
  if (wallets >= 2) return "smart_wallet_2plus";
  if (wallets === 1) return "smart_wallet_1";
  const score = trade.score_at_entry ?? 0;
  if (score >= HIGH_SCORE_THRESHOLD) return "score_high_no_wallet";
  return "baseline";
}

export function buildSignalBreakdown(trades: SignalBucketTrade[]): SignalBucketStats[] {
  const groups = new Map<string, SignalBucketTrade[]>();
  for (const trade of trades) {
    const key = bucketFor(trade);
    const group = groups.get(key) ?? [];
    group.push(trade);
    groups.set(key, group);
  }

  return [...groups.entries()]
    .map(([signal, groupTrades]) => {
      const expectancy = computeExpectancy(groupTrades);
      return {
        signal,
        trade_count: groupTrades.length,
        win_rate_pct: computeWinRate(groupTrades),
        expectancy_sol: expectancy.sol,
        expectancy_pct: expectancy.pct,
        profit_factor: computeProfitFactor(groupTrades),
        avg_hold_time_hours: computeAvgHoldTimeHours(groupTrades),
      };
    })
    .sort((a, b) => b.trade_count - a.trade_count);
}
