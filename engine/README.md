# /engine

Hard filter + scoring engine. Deterministik murni — **tanpa AI, tanpa eksekusi**.

- `src/rules/hardFilter.ts` — 7 rule hard filter (fungsi murni, tanpa I/O, unit-testable)
- `src/rules/scoring.ts` — 5 komponen scoring 0-100 (fungsi murni)
- `src/worker/evaluate.ts` — orkestrasi 1 token: jalankan rule 1-7 berurutan (short-circuit,
  fetch data lanjutan cuma kalau rule sebelumnya lolos), lalu scoring kalau semua lolos
- `src/worker/index.ts` — poll tiap 15 detik: cari token dengan snapshot lebih baru dari
  evaluasi terakhirnya, evaluasi dengan concurrency terbatas
- `src/db.ts`, `src/rpc.ts` — I/O (Postgres, RPC Solana on-demand)

Scope: **Fase 3** dari [../docs/build-plan.md](../docs/build-plan.md). Parameter (threshold,
bobot) ada di tabel `parameters` (default di [../db/seed/0002_phase3_parameters.sql](../db/seed/0002_phase3_parameters.sql)),
bukan hardcode — bisa diubah lewat PATCH /parameters/:key di fase 5.

```
npm run dev -w engine
npm run test -w engine
```

**Keputusan desain & keterbatasan yang diketahui** (didokumentasikan, bukan disembunyikan):

- **Bundling check (rule 7) & wallet age** butuh data yang tidak dikumpulkan collector di
  fase 2 (semua pembeli token baru, umur wallet). Diselesaikan dengan RPC on-demand saat
  evaluasi (bukan ubah schema/collector) — lihat `src/rpc.ts`:
  - `getEarlyBuyers`: telusuri mundur signature mint address (maks 5 halaman x 1000) sampai
    ketemu tx kreasi (paling tua), ambil buyer unik dalam window slot kreasi+1 ("2 block
    pertama"). Kalau riwayat mint terlalu panjang buat ditelusuri dalam batas itu (token
    yang sangat aktif), status bundling dianggap **tidak bisa dipastikan** dan token
    di-reject dengan reason `bundling_undeterminable` — pesimis, selaras prinsip fill
    simulator di CLAUDE.md (lebih baik salah reject daripada salah loloskan token bundled).
  - `isWalletFresh`: proxy umur wallet pakai 1x `getSignaturesForAddress` (limit 1000).
    Riwayat < 1000 -> cek blockTime sig tertua. Riwayat = 1000 (kepenuhan) -> dianggap
    wallet lama tanpa paginate lebih jauh. Murah (1 RPC call/wallet) tapi bisa salah untuk
    bot yang spam >1000 tx dalam sehari.
  - `holder_age_distribution` cuma sample **top N holder** (default 20, parameter
    `holder_age_sample_size`), bukan semua holder — supaya jumlah RPC call per evaluasi
    (1x `isWalletFresh` per holder) tetap terkendali.
  - `getTopHolderWallets` scan token account di **kedua** program (`TOKEN_PROGRAM_ID` legacy
    DAN Token-2022, `TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`) — sample token pump.fun
    yang dicek ternyata semuanya di-mint lewat Token-2022, bukan legacy, jadi scan yang cuma
    nyentuh satu program bakal diam-diam nemu 0 holder. Sama seperti di collector, sama
    persis root cause & fix-nya (lihat catatan di collector/README.md).
- **Formula scoring** (bobot per komponen dari build-plan, tapi kurva/threshold konkret di
  dalamnya tidak dispesifikasikan) — pilihan implementasi ada di `src/rules/scoring.ts`,
  parameter tambahannya di `parameters` (prefix nama sesuai komponennya, mis.
  `smart_wallet_inflow_saturation`, `volume_liquidity_ratio_ideal_min/max`,
  `holder_growth_gradual_max_ratio`/`holder_growth_spike_threshold`). Semua bisa dituning
  tanpa ubah kode.
- Diverifikasi manual terhadap data mainnet nyata (token dari fase 2): hard filter rule
  1-6 + rule 7 (jalur determinable maupun undeterminable) + scoring lengkap semuanya
  tereksekusi tanpa error. `lp_status` masih `unknown` untuk semua token real saat ini
  (keterbatasan fase 2) sehingga belum ada token asli yang lolos hard filter secara
  organik — diverifikasi dengan override manual `lp_status` sementara pada 2 token nyata,
  dikembalikan lagi setelah terbukti (lihat commit message untuk detail).
