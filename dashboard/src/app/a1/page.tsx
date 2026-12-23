"use client";

import { useEffect, useState } from "react";
import { api, type A1Opportunity, type A1Overview, type A1Position, type A1Session } from "@/lib/api";

const n = (value: number | null | undefined, digits = 2) => value == null ? "—" : Number(value).toFixed(digits);
const money = (value: number | null) => value == null ? "—" : `$${Number(value).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

export default function A1Page() {
  const [overview, setOverview] = useState<A1Overview | null>(null);
  const [opportunities, setOpportunities] = useState<A1Opportunity[]>([]);
  const [positions, setPositions] = useState<A1Position[]>([]);
  const [sessions, setSessions] = useState<A1Session[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const load = () => Promise.all([api.a1Overview(), api.a1Opportunities(), api.a1Positions(), api.a1Sessions()])
      .then(([o, events, pos, runs]) => { setOverview(o); setOpportunities(events); setPositions(pos); setSessions(runs); setError(null); })
      .catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)));
    void load(); const timer = setInterval(() => void load(), 3_000); return () => clearInterval(timer);
  }, []);
  return <div className="space-y-6">
    <div className="flex flex-wrap items-end justify-between gap-3"><div><h1 className="text-xl font-semibold">A1 Shadow Monitor</h1><p className="mt-1 text-sm text-zinc-500">Order-flow detector · paper-only · refresh 3s</p></div><span className={`rounded-full px-3 py-1 text-xs font-semibold ${overview?.latest_session?.status === "RUNNING" ? "bg-emerald-400/10 text-emerald-300" : "bg-zinc-800 text-zinc-400"}`}>{overview ? `${overview.mode.toUpperCase()} · ${overview.latest_session?.status ?? "NO SESSION"}` : "LOADING"}</span></div>
    {error && <div className="rounded-lg border border-red-900 bg-red-950/40 p-3 text-sm text-red-300">{error}</div>}
    <section className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">{[
      ["Events", overview?.opportunities_total], ["Accepted", overview?.accepted_total], ["Rejected", overview?.rejected_total],
      ["Incomplete", overview?.incomplete_total], ["Open", overview?.open_positions], ["Closed", overview?.closed_positions],
    ].map(([label, value]) => <div key={String(label)} className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4"><p className="text-xs text-zinc-500">{label}</p><p className="mt-2 font-mono text-2xl font-semibold">{value ?? "—"}</p></div>)}</section>
    <section className="rounded-xl border border-zinc-800 bg-zinc-900/30 p-4"><h2 className="mb-3 font-semibold">Current session counters</h2><div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">{Object.entries(overview?.counters ?? {}).map(([key, value]) => <div key={key} className="rounded-lg bg-zinc-950 p-3"><p className="break-words text-xs text-zinc-500">{key.replaceAll("_", " ")}</p><p className="mt-1 font-mono text-lg">{value}</p></div>)}{!overview?.counters && <p className="col-span-full text-sm text-zinc-500">Belum ada counter session.</p>}</div></section>
    <section><h2 className="mb-3 font-semibold">Latest opportunities</h2><div className="overflow-x-auto rounded-xl border border-zinc-800"><table className="w-full min-w-[980px] text-sm"><thead className="bg-zinc-900 text-left text-xs text-zinc-500"><tr><th className="px-3 py-2">Time / token</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Trade</th><th className="px-3 py-2">Liquidity</th><th className="px-3 py-2">Pressure</th><th className="px-3 py-2">Impact</th><th className="px-3 py-2">Score</th><th className="px-3 py-2">Net edge</th><th className="px-3 py-2">Reason</th></tr></thead><tbody>{opportunities.map((row) => <tr key={row.id} className="border-t border-zinc-800"><td className="px-3 py-2"><p>{new Date(row.detected_at).toLocaleTimeString("id-ID")}</p><p className="max-w-52 break-all font-mono text-xs text-zinc-600">{row.mint_address}</p></td><td className="px-3 py-2"><span className={`rounded px-2 py-1 text-xs ${row.status === "ACCEPTED" ? "bg-emerald-400/10 text-emerald-300" : row.status === "REJECTED" ? "bg-red-400/10 text-red-300" : "bg-zinc-800 text-zinc-400"}`}>{row.status}</span></td><td className="px-3 py-2 font-mono">{money(row.trade_usd)}</td><td className="px-3 py-2 font-mono">{money(row.pool_liquidity_usd)}</td><td className="px-3 py-2 font-mono">{n(row.buy_pressure)}</td><td className="px-3 py-2 font-mono">{n(row.estimated_impact_pct)}%</td><td className="px-3 py-2 font-mono">{n(row.a1_score, 1)}</td><td className="px-3 py-2 font-mono">{n(row.expected_net_edge_pct)}%</td><td className="max-w-56 px-3 py-2 text-xs text-zinc-500">{row.rejection_reasons?.join(", ") || "—"}</td></tr>)}{opportunities.length === 0 && <tr><td colSpan={9} className="px-3 py-10 text-center text-zinc-500">Menunggu event broad-feed baru.</td></tr>}</tbody></table></div></section>
    <div className="grid gap-5 lg:grid-cols-2"><section><h2 className="mb-3 font-semibold">Paper positions</h2><div className="space-y-2">{positions.map((row) => <div key={row.id} className="rounded-lg border border-zinc-800 p-3"><div className="flex justify-between gap-3"><span className="font-mono text-xs text-zinc-400">{row.mint_address}</span><span className={row.status === "open" ? "text-amber-300" : Number(row.net_pnl_pct) >= 0 ? "text-emerald-300" : "text-red-300"}>{row.status.toUpperCase()} · {n(row.net_pnl_pct)}%</span></div><p className="mt-1 text-xs text-zinc-600">Score {n(row.a1_score, 1)} · {row.exit_reason ?? "monitoring"}</p></div>)}{positions.length === 0 && <p className="text-sm text-zinc-500">Belum ada paper position.</p>}</div></section><section><h2 className="mb-3 font-semibold">Shadow sessions</h2><div className="space-y-2">{sessions.map((row) => <div key={row.shadow_session_id} className="rounded-lg border border-zinc-800 p-3"><div className="flex justify-between"><span className="font-mono text-xs text-zinc-500">{row.shadow_session_id}</span><span className="text-xs text-zinc-300">{row.status}</span></div><p className="mt-2 text-xs text-zinc-500">Events {row.provider_events_received ?? 0} · normalized {row.normalized_swaps ?? 0} · accepted {row.a1_accepted ?? 0} · entries {row.paper_entries ?? 0} · exits {row.paper_exits ?? 0}</p></div>)}</div></section></div>
  </div>;
}
