"use client";

import { useEffect, useState } from "react";
import EquityCurveChart from "@/components/EquityCurveChart";
import PerformanceRadar from "@/components/PerformanceRadar";
import StatCard from "@/components/StatCard";
import { api, type DailyPnl, type OpenPosition, type OverviewStats, type SignalBucketStats } from "@/lib/api";
import { formatNumber, formatPct, formatSol, pnlColorClass } from "@/lib/format";
import { buildRadarDimensions } from "@/lib/radar";

export default function StatsPage() {
  const [overview, setOverview] = useState<OverviewStats | null>(null);
  const [bySignal, setBySignal] = useState<SignalBucketStats[]>([]);
  const [closedPositions, setClosedPositions] = useState<OpenPosition[]>([]);
  const [dailyPnl, setDailyPnl] = useState<DailyPnl[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api.statsOverview(), api.statsBySignal(), api.positions("closed", { limit: 200 }), api.statsDaily()])
      .then(([o, s, p, daily]) => {
        setOverview(o);
        setBySignal(s);
        setClosedPositions(p.data);
        setDailyPnl(daily);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  if (error) {
    return <div className="rounded-md border border-red-900 bg-red-950/50 px-3 py-2 text-sm text-red-300">{error}</div>;
  }

  if (!overview) {
    return <div className="text-sm text-zinc-500">Memuat...</div>;
  }

  const netProfitSol = overview.expectancy_sol !== null ? overview.expectancy_sol * overview.trade_count : null;

  const wins = closedPositions.filter((p) => (p.pnl_sol ?? 0) > 0).map((p) => p.pnl_sol as number);
  const losses = closedPositions.filter((p) => (p.pnl_sol ?? 0) < 0).map((p) => Math.abs(p.pnl_sol as number));
  const avgWin = wins.length > 0 ? wins.reduce((a, b) => a + b, 0) / wins.length : null;
  const avgLoss = losses.length > 0 ? losses.reduce((a, b) => a + b, 0) / losses.length : null;
  const riskReward = avgWin !== null && avgLoss !== null && avgLoss > 0 ? avgWin / avgLoss : null;

  const closedTradePnlPct = closedPositions.filter((p) => p.pnl_pct !== null).map((p) => p.pnl_pct as number);
  const radarData = buildRadarDimensions(overview, closedTradePnlPct);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-lg font-semibold text-zinc-100">Stats</h1>
        <p className="text-sm text-zinc-500">Dihitung hanya dari posisi closed, mode=paper.</p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatCard label="Net Profit" value={formatSol(netProfitSol)} valueClassName={pnlColorClass(netProfitSol)} />
        <StatCard label="Profit Factor" value={overview.profit_factor !== null ? formatNumber(overview.profit_factor) : "-"} />
        <StatCard label="Win Rate" value={`${overview.win_rate_pct.toFixed(1)}%`} />
        <StatCard label="Risk : Reward" value={riskReward !== null ? `1 : ${riskReward.toFixed(2)}` : "-"} />
        <StatCard
          label="Max Drawdown"
          value={`${overview.max_drawdown_pct.toFixed(1)}%`}
          valueClassName={overview.max_drawdown_pct > 0 ? "text-red-400" : "text-zinc-50"}
        />
        <StatCard
          label="Expectancy"
          value={formatSol(overview.expectancy_sol)}
          sub={overview.expectancy_pct !== null ? formatPct(overview.expectancy_pct) : undefined}
          valueClassName={pnlColorClass(overview.expectancy_sol)}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-4">
          <h2 className="mb-2 text-sm font-semibold text-zinc-300">Performa (radar)</h2>
          <PerformanceRadar data={radarData} />
        </section>
        <section className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-4">
          <h2 className="mb-2 text-sm font-semibold text-zinc-300">Equity Curve (virtual balance)</h2>
          <EquityCurveChart data={overview.equity_curve} />
        </section>
      </div>

      <section>
        <h2 className="mb-2 text-sm font-semibold text-zinc-300">PnL Harian (tersimpan)</h2>
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-zinc-800 bg-zinc-900/60 text-left text-xs uppercase tracking-wide text-zinc-500">
              <th className="px-3 py-2">Tanggal</th><th className="px-3 py-2">Trade</th><th className="px-3 py-2">Bruto</th><th className="px-3 py-2">Fee</th><th className="px-3 py-2">PnL Bersih</th><th className="px-3 py-2">W/L</th>
            </tr></thead>
            <tbody>{dailyPnl.length === 0 ? <tr><td colSpan={6} className="px-3 py-8 text-center text-zinc-500">Belum ada posisi closed.</td></tr> : dailyPnl.map((day) => <tr key={day.trade_date} className="border-b border-zinc-900">
              <td className="px-3 py-2 text-zinc-200">{day.trade_date}</td><td className="px-3 py-2 text-zinc-300">{day.trade_count}</td><td className={`px-3 py-2 ${pnlColorClass(day.gross_pnl_sol)}`}>{formatSol(day.gross_pnl_sol, 6)}</td><td className="px-3 py-2 text-amber-400">{formatSol(-day.total_fee_sol, 6)}</td><td className={`px-3 py-2 font-semibold ${pnlColorClass(day.realized_pnl_sol)}`}>{formatSol(day.realized_pnl_sol, 6)}</td><td className="px-3 py-2 text-zinc-300">{day.win_count}/{day.loss_count}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </section>

      <section>
        <h2 className="mb-2 text-sm font-semibold text-zinc-300">Breakdown per Sinyal</h2>
        <div className="overflow-x-auto rounded-lg border border-zinc-800">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-zinc-800 bg-zinc-900/60 text-left text-xs uppercase tracking-wide text-zinc-500">
                <th className="px-3 py-2">Sinyal</th>
                <th className="px-3 py-2">Trade</th>
                <th className="px-3 py-2">Win Rate</th>
                <th className="px-3 py-2">Expectancy</th>
                <th className="px-3 py-2">Profit Factor</th>
                <th className="px-3 py-2">Avg Hold</th>
              </tr>
            </thead>
            <tbody>
              {bySignal.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-3 py-8 text-center text-zinc-500">
                    Belum ada data.
                  </td>
                </tr>
              )}
              {bySignal.map((s) => (
                <tr key={s.signal} className="border-b border-zinc-900">
                  <td className="px-3 py-2 text-zinc-200">{s.signal}</td>
                  <td className="px-3 py-2 text-zinc-300">{s.trade_count}</td>
                  <td className="px-3 py-2 text-zinc-300">{s.win_rate_pct.toFixed(1)}%</td>
                  <td className={`px-3 py-2 font-medium ${pnlColorClass(s.expectancy_sol)}`}>{formatSol(s.expectancy_sol)}</td>
                  <td className="px-3 py-2 text-zinc-300">{s.profit_factor !== null ? formatNumber(s.profit_factor) : "-"}</td>
                  <td className="px-3 py-2 text-zinc-300">
                    {s.avg_hold_time_hours !== null ? `${s.avg_hold_time_hours.toFixed(1)}j` : "-"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
