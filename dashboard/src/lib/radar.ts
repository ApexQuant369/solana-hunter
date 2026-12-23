import type { EquityPoint, OverviewStats } from "./api";

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

// "recovery" -- seberapa jauh equity sudah pulih dari trough setelah peak
// tertinggi, relatif ke peak itu. Gak ada di /stats/overview (build-plan cuma
// nyebut nama dimensi radar, bukan formula), diturunkan dari equity_curve.
function computeRecovery(curve: EquityPoint[]): number {
  if (curve.length === 0) return 50; // netral, belum ada data
  const balances = curve.map((p) => p.balance);
  const peak = Math.max(...balances);
  const current = balances[balances.length - 1];
  if (current >= peak) return 100;

  const peakIndex = balances.indexOf(peak);
  const trough = Math.min(...balances.slice(peakIndex));
  if (peak === trough) return 100;

  return clamp(((current - trough) / (peak - trough)) * 100, 0, 100);
}

// "consistency" -- variasi hasil antar trade (coefficient of variation dari
// pnl_pct, dibalik jadi skor 0-100 lebih tinggi = lebih konsisten). < 2 trade
// belum bisa dinilai -> netral.
function computeConsistency(pnlPctList: number[]): number {
  if (pnlPctList.length < 2) return 50;
  const mean = pnlPctList.reduce((a, b) => a + b, 0) / pnlPctList.length;
  const meanAbs = pnlPctList.reduce((a, b) => a + Math.abs(b), 0) / pnlPctList.length;
  if (meanAbs === 0) return 50;
  const variance = pnlPctList.reduce((sum, v) => sum + (v - mean) ** 2, 0) / pnlPctList.length;
  const cv = Math.sqrt(variance) / meanAbs;
  return clamp(100 - cv * 50, 0, 100);
}

export interface RadarDimension {
  dimension: string;
  value: number;
}

export function buildRadarDimensions(overview: OverviewStats, closedTradePnlPct: number[]): RadarDimension[] {
  return [
    { dimension: "Win Rate", value: clamp(overview.win_rate_pct, 0, 100) },
    { dimension: "Stability", value: clamp(100 - overview.max_drawdown_pct, 0, 100) },
    { dimension: "Profit Factor", value: overview.profit_factor !== null ? clamp((overview.profit_factor / 3) * 100, 0, 100) : 0 },
    { dimension: "Recovery", value: computeRecovery(overview.equity_curve) },
    { dimension: "Consistency", value: computeConsistency(closedTradePnlPct) },
  ];
}
