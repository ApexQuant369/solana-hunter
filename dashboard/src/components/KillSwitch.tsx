"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";

// Selalu terlihat di semua halaman (root layout) -- "global" di build-plan
// diartikan literal: harus bisa dipencet dari mana pun, bukan cuma di /positions.
export default function KillSwitch() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .parameters()
      .then((params) => {
        const trading = params.find((p) => p.key === "trading_enabled");
        setEnabled(typeof trading?.value === "boolean" ? trading.value : null);
      })
      .catch(() => setEnabled(null));
  }, []);

  async function toggle(): Promise<void> {
    if (enabled === null || busy) return;
    const next = !enabled;
    const verb = next ? "MENYALAKAN kembali" : "MEMATIKAN";
    if (!window.confirm(`${verb} trading? Posisi terbuka tetap dikelola, cuma posisi baru yang ${next ? "boleh" : "tidak boleh"} dibuka.`)) {
      return;
    }
    setBusy(true);
    try {
      await api.killswitch(next);
      setEnabled(next);
    } catch (err) {
      window.alert(`Gagal ubah kill switch: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  }

  const label = enabled === null ? "..." : enabled ? "TRADING ON" : "TRADING OFF";
  const colorClass =
    enabled === null
      ? "bg-zinc-800 text-zinc-400"
      : enabled
        ? "bg-emerald-600 text-white hover:bg-emerald-500"
        : "bg-red-600 text-white hover:bg-red-500";

  return (
    <button
      onClick={toggle}
      disabled={enabled === null || busy}
      className={`rounded-md px-3 py-1.5 text-sm font-semibold tracking-wide transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${colorClass}`}
      title="Kill switch global -- klik buat nyalakan/matikan trading paper"
    >
      {busy ? "..." : label}
    </button>
  );
}
