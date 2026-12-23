"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { api, type JournalDetail } from "@/lib/api";
import { formatDateTime, formatPct, formatSol, formatUsd, pnlColorClass } from "@/lib/format";

export default function JournalDetailPage() {
  const params = useParams<{ id: string }>();
  const [detail, setDetail] = useState<JournalDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const id = Number(params.id);
    if (!Number.isInteger(id)) {
      setError("ID posisi tidak valid");
      return;
    }
    api
      .journal(id)
      .then(setDetail)
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, [params.id]);

  if (error) {
    return <div className="rounded-md border border-red-900 bg-red-950/50 px-3 py-2 text-sm text-red-300">{error}</div>;
  }

  if (!detail) {
    return <div className="text-sm text-zinc-500">Memuat...</div>;
  }

  const { position, token, entry_snapshot, current_snapshot } = detail;
  const triggerSignal = (position.trigger_signal ?? {}) as Record<string, unknown>;

  return (
    <div className="space-y-6">
      <div>
        <Link href="/journal" className="text-sm text-zinc-500 hover:text-zinc-300">
          &larr; kembali ke journal
        </Link>
        <h1 className="mt-1 font-mono text-lg font-semibold text-zinc-100">
          {token?.symbol ?? position.token_mint}
        </h1>
        <p className="text-xs text-zinc-500">{position.token_mint}</p>
      </div>

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Field label="Status" value={position.closed_at ? "Closed" : "Open"} />
        <Field label="Close reason" value={position.close_reason ?? "-"} />
        <Field
          label="PnL bersih"
          value={`${formatSol(position.pnl_sol)} (${formatPct(position.pnl_pct)})`}
          valueClassName={pnlColorClass(position.pnl_sol)}
        />
        <Field label="Size" value={formatSol(position.size_sol).replace("+", "")} />
        <Field
          label="PnL bruto"
          value={formatSol(position.gross_pnl_sol, 6)}
          valueClassName={pnlColorClass(position.gross_pnl_sol)}
        />
        <Field label="Fee entry" value={formatSol(-position.entry_fee_sol, 6)} valueClassName="text-amber-400" />
        <Field label="Fee exit" value={formatSol(-position.exit_fee_sol, 6)} valueClassName="text-amber-400" />
        <Field label="Total fee" value={formatSol(-position.total_fee_sol, 6)} valueClassName="text-amber-400" />
        <Field label="Entry price" value={String(position.entry_price)} sub="SOL per raw token unit" />
        <Field label="Exit price" value={position.exit_price !== null ? String(position.exit_price) : "-"} />
        <Field label="Slippage entry" value={position.simulated_slippage_pct !== null ? formatPct(position.simulated_slippage_pct) : "-"} />
        <Field label="Dibuka" value={formatDateTime(position.opened_at)} />
        <Field label="Ditutup" value={position.closed_at ? formatDateTime(position.closed_at) : "-"} />
      </div>

      <section>
        <h2 className="mb-2 text-sm font-semibold text-zinc-300">Sinyal saat entry</h2>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          <Field label="Jumlah smart wallet" value={String(triggerSignal.smart_wallet_count ?? "-")} />
          <Field label="Skor" value={String(triggerSignal.score ?? "-")} />
          <Field label="Liquidity saat entry" value={formatUsd(triggerSignal.entry_liquidity_usd as number | null)} />
        </div>
      </section>

      <section>
        <h2 className="mb-2 text-sm font-semibold text-zinc-300">Snapshot saat entry</h2>
        <SnapshotTable snapshot={entry_snapshot} />
      </section>

      <section>
        <h2 className="mb-2 text-sm font-semibold text-zinc-300">Snapshot terkini</h2>
        <SnapshotTable snapshot={current_snapshot} />
      </section>
    </div>
  );
}

function Field({ label, value, valueClassName, sub }: { label: string; value: string; valueClassName?: string; sub?: string }) {
  return (
    <div>
      <div className="text-xs uppercase tracking-wide text-zinc-500">{label}</div>
      <div className={`mt-0.5 text-sm font-medium ${valueClassName ?? "text-zinc-200"}`}>{value}</div>
      {sub && <div className="text-xs text-zinc-600">{sub}</div>}
    </div>
  );
}

function SnapshotTable({ snapshot }: { snapshot: Record<string, unknown> | null }) {
  if (!snapshot) return <p className="text-sm text-zinc-500">Tidak ada data snapshot.</p>;
  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
      <Field label="Price (USD)" value={snapshot.price_usd !== null ? `$${snapshot.price_usd}` : "-"} />
      <Field label="Liquidity" value={formatUsd(snapshot.liquidity_usd as number | null)} />
      <Field label="Holder count" value={String(snapshot.holder_count ?? "-")} />
      <Field label="Top10 holder %" value={snapshot.top10_holder_pct !== null ? `${snapshot.top10_holder_pct}%` : "-"} />
    </div>
  );
}
