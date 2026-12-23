"use client";

import { useEffect, useState } from "react";
import { api, type OpenPosition } from "@/lib/api";
import { formatAge, formatSol, pnlColorClass } from "@/lib/format";

const REFRESH_MS = 10_000;

function shortMint(mint: string): string {
  return `${mint.slice(0, 4)}...${mint.slice(-4)}`;
}

function holdReason(reason: OpenPosition["hold_reason"]): string {
  if (reason === "menunggu_buyer_dan_profit") return "Menunggu buyer + profit";
  if (reason === "menunggu_target_profit") return "Menunggu target profit";
  if (reason === "menunggu_eksekusi_tp") return "Menunggu eksekusi TP";
  if (reason === "route_jual_tidak_tersedia") return "Route jual tidak tersedia";
  if (reason === "strategi_warisan") return "Posisi strategi lama";
  return "Posisi masih terbuka";
}

export default function PositionsPage() {
  const [positions, setPositions] = useState<OpenPosition[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    let requestRunning = false;

    async function load(): Promise<void> {
      if (requestRunning) return;
      requestRunning = true;
      try {
        const page = await api.positions("open", { limit: 250 });
        if (!cancelled) {
          setPositions(page.data);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      } finally {
        requestRunning = false;
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    const interval = setInterval(() => void load(), REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold text-zinc-100">Posisi Terbuka</h1>
        <p className="text-sm text-zinc-500">
          {positions.length} posisi tertahan · valuasi live dari Pump bonding curve/Jupiter, refresh tiap {REFRESH_MS / 1000} detik.
        </p>
      </div>

      {error && <div className="rounded-md border border-red-900 bg-red-950/50 px-3 py-2 text-sm text-red-300">{error}</div>}

      <div className="overflow-x-auto rounded-lg border border-zinc-800">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-zinc-800 bg-zinc-900/60 text-left text-xs uppercase tracking-wide text-zinc-500">
              <th className="px-3 py-2">Token</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Umur</th>
              <th className="px-3 py-2">Size</th>
              <th className="px-3 py-2">Nilai Sekarang</th>
              <th className="px-3 py-2">PnL Unrealized</th>
              <th className="px-3 py-2">Keterangan</th>
            </tr>
          </thead>
          <tbody>
            {!loading && positions.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3 py-8 text-center text-zinc-500">
                  Tidak ada posisi terbuka.
                </td>
              </tr>
            )}
            {loading && (
              <tr>
                <td colSpan={7} className="px-3 py-8 text-center text-zinc-500">
                  Memuat seluruh posisi tertahan dan valuasi live...
                </td>
              </tr>
            )}
            {positions.map((p) => (
              <tr key={p.id} className="border-b border-zinc-900">
                <td className="px-3 py-2 font-mono text-zinc-200">{shortMint(p.token_mint)}</td>
                <td className="px-3 py-2">
                  <span className="rounded bg-amber-950 px-2 py-1 text-xs font-semibold text-amber-400">TERTAHAN</span>
                </td>
                <td className="px-3 py-2 text-zinc-400">{formatAge(p.opened_at)}</td>
                <td className="px-3 py-2 text-zinc-300">{formatSol(p.size_sol).replace("+", "")}</td>
                <td className="px-3 py-2 text-zinc-300">
                  {p.current_value_sol !== null && p.current_value_sol !== undefined
                    ? `${p.current_value_sol.toFixed(4)} SOL`
                    : "-"}
                </td>
                <td className={`px-3 py-2 font-semibold ${pnlColorClass(p.unrealized_pnl_sol)}`}>
                  {formatSol(p.unrealized_pnl_sol)}{" "}
                  <span className="text-xs font-normal">
                    ({p.unrealized_pnl_pct !== null && p.unrealized_pnl_pct !== undefined ? `${p.unrealized_pnl_pct.toFixed(1)}%` : "-"})
                  </span>
                </td>
                <td className="px-3 py-2 text-xs text-zinc-400">{holdReason(p.hold_reason)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
