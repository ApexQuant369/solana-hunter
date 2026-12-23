"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { api, type OpenPosition } from "@/lib/api";
import { formatDateTime, formatPct, formatSol, pnlColorClass } from "@/lib/format";

function shortMint(mint: string): string {
  return `${mint.slice(0, 4)}...${mint.slice(-4)}`;
}

export default function JournalPage() {
  const [positions, setPositions] = useState<OpenPosition[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [reasonFilter, setReasonFilter] = useState<string>("all");

  useEffect(() => {
    api
      .positions("closed", { limit: 100 })
      .then((page) => setPositions(page.data))
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  const reasons = useMemo(
    () => ["all", ...new Set(positions.map((p) => p.close_reason).filter((r): r is string => !!r))],
    [positions],
  );

  const filtered = reasonFilter === "all" ? positions : positions.filter((p) => p.close_reason === reasonFilter);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-zinc-100">Journal</h1>
          <p className="text-sm text-zinc-500">Riwayat trade closed. Klik baris buat detail lengkap.</p>
        </div>
        <select
          value={reasonFilter}
          onChange={(e) => setReasonFilter(e.target.value)}
          className="rounded-md border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-sm text-zinc-200"
        >
          {reasons.map((r) => (
            <option key={r} value={r}>
              {r === "all" ? "Semua close_reason" : r}
            </option>
          ))}
        </select>
      </div>

      {error && <div className="rounded-md border border-red-900 bg-red-950/50 px-3 py-2 text-sm text-red-300">{error}</div>}

      <div className="overflow-x-auto rounded-lg border border-zinc-800">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-zinc-800 bg-zinc-900/60 text-left text-xs uppercase tracking-wide text-zinc-500">
              <th className="px-3 py-2">Token</th>
              <th className="px-3 py-2">Ditutup</th>
              <th className="px-3 py-2">Alasan</th>
              <th className="px-3 py-2">Size</th>
              <th className="px-3 py-2">PnL Bruto</th>
              <th className="px-3 py-2">Fee Entry</th>
              <th className="px-3 py-2">Fee Exit</th>
              <th className="px-3 py-2">Total Fee</th>
              <th className="px-3 py-2">PnL Bersih</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr>
                <td colSpan={9} className="px-3 py-8 text-center text-zinc-500">
                  Belum ada trade closed.
                </td>
              </tr>
            )}
            {filtered.map((p) => (
              <tr key={p.id} className="border-b border-zinc-900">
                <td className="px-3 py-2">
                  <Link href={`/journal/${p.id}`} className="font-mono text-zinc-200 hover:text-cyan-400 hover:underline">
                    {shortMint(p.token_mint)}
                  </Link>
                </td>
                <td className="px-3 py-2 text-zinc-400">{p.closed_at ? formatDateTime(p.closed_at) : "-"}</td>
                <td className="px-3 py-2">
                  <span className="rounded bg-zinc-800 px-2 py-0.5 text-xs text-zinc-300">{p.close_reason ?? "-"}</span>
                </td>
                <td className="px-3 py-2 text-zinc-300">{formatSol(p.size_sol, 4)}</td>
                <td className={`px-3 py-2 font-semibold ${pnlColorClass(p.gross_pnl_sol)}`}>
                  {formatSol(p.gross_pnl_sol, 6)}
                </td>
                <td className="px-3 py-2 text-amber-400">{formatSol(-p.entry_fee_sol, 6)}</td>
                <td className="px-3 py-2 text-amber-400">{formatSol(-p.exit_fee_sol, 6)}</td>
                <td className="px-3 py-2 text-amber-400">{formatSol(-p.total_fee_sol, 6)}</td>
                <td className={`px-3 py-2 font-semibold ${pnlColorClass(p.pnl_sol)}`}>
                  {formatSol(p.pnl_sol)} <span className="text-xs font-normal">({formatPct(p.pnl_pct)})</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
