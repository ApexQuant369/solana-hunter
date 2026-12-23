"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";

const REFRESH_MS = 10_000;

// Saldo SOL virtual, selalu terlihat di semua halaman (di sebelah kill switch) --
// endpoint /balance sengaja ringan (1 query) karena komponen ini di-fetch di
// setiap render Nav, bukan cuma di /positions atau /stats.
export default function VirtualBalance() {
  const [balance, setBalance] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function load(): Promise<void> {
      try {
        const { balance_sol } = await api.balance();
        if (!cancelled) setBalance(balance_sol);
      } catch {
        // diam-diam gagal -- gak perlu ganggu nav dgn error banner buat 1 angka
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
    <div className="flex items-center gap-2 leading-tight" title="Saldo SOL virtual (paper trading)">
      <svg aria-hidden="true" viewBox="0 0 397 311" className="h-5 w-5 shrink-0">
        <defs>
          <linearGradient id="solana-balance-gradient" x1="360" y1="20" x2="45" y2="290" gradientUnits="userSpaceOnUse">
            <stop stopColor="#00FFA3" />
            <stop offset="1" stopColor="#DC1FFF" />
          </linearGradient>
        </defs>
        <path fill="url(#solana-balance-gradient)" d="M64 237c3-3 7-5 12-5h294c8 0 12 10 6 16l-43 43c-3 3-7 5-12 5H27c-8 0-12-10-6-16l43-43Z" />
        <path fill="url(#solana-balance-gradient)" d="M64 15c3-3 7-5 12-5h294c8 0 12 10 6 16l-43 43c-3 3-7 5-12 5H27c-8 0-12-10-6-16L64 15Z" />
        <path fill="url(#solana-balance-gradient)" d="M333 126c-3-3-7-5-12-5H27c-8 0-12 10-6 16l43 43c3 3 7 5 12 5h294c8 0 12-10 6-16l-43-43Z" />
      </svg>
      <span className="font-mono text-sm font-semibold text-zinc-100">
        {balance === null ? "..." : `${balance.toFixed(4)} SOL`}
      </span>
    </div>
  );
}
