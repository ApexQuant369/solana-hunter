# /dashboard

Next.js (App Router, Next 16), dark theme permanen, akses lokal/VPS via SSH tunnel --
**tidak dideploy publik**. Semua fetch data langsung dari service `/api` (fase 5).

- `/` — Live feed kandidat real-time via WebSocket
- `/positions` — posisi terbuka, PnL unrealized live, kill switch (juga selalu terlihat di nav)
- `/journal`, `/journal/[id]` — riwayat trade closed (filter per close_reason) + detail lengkap
- `/stats` — stat-card grid + radar chart performa + equity curve + breakdown per sinyal
- `/settings` — semua parameter (editable) + riwayat parameter_log

```
cp .env.local.example .env.local   # isi NEXT_PUBLIC_API_TOKEN sama dengan API_AUTH_TOKEN di .env root
npm run dev -w dashboard
npm run build -w dashboard
```

**Keputusan desain & keterbatasan yang diketahui** (didokumentasikan, bukan disembunyikan):

- **Fetch langsung dari browser ke `/api`** (token `NEXT_PUBLIC_API_TOKEN` ke-bundle di client JS),
  bukan di-proxy lewat Next.js server. Ini private tool di belakang SSH tunnel (bukan dideploy
  publik) -- token bocor ke bundle client tetap aman selama tunnel-nya sendiri terjaga. Proxy
  server-side (biar token gak pernah nyampe browser) akan lebih "benar" tapi WebSocket-nya jadi
  butuh custom server buat di-proxy juga -- kompleksitas yang gak sepadan buat tool single-user
  ("jangan over-engineer" di build-plan).
- **Next.js 16 pakai `moduleResolution: "bundler"`**, beda dari service backend (collector/engine/
  simulator/api) yang pakai `NodeNext` + import `.js` walau sumbernya `.ts`. Sempat ke-bawa
  kebiasaan itu ke sini dan bikin SEMUA import internal gagal di-resolve ("Module not found") --
  sudah diperbaiki (import internal di dashboard TANPA ekstensi `.js`).
- **3 endpoint API baru ditambahkan ke service `/api` (fase 5) buat memenuhi requirement fase 6**
  yang gak ada di endpoint asli fase 5:
  1. `GET /positions?status=open` sekarang menyertakan `current_value_sol`/`unrealized_pnl_sol`/
     `unrealized_pnl_pct` (quote Jupiter real-time) -- dibutuhkan buat "PnL unrealized live" di
     `/positions`.
  2. `GET /stats/overview` sekarang menyertakan `equity_curve` (array `{ts, balance}` dari
     `virtual_ledger`) -- dibutuhkan buat "equity curve virtual balance" di `/stats`.
  3. `GET /candidates/live` sekarang menyertakan `liquidity_usd` & `smart_wallet_count` per
     kandidat -- dibutuhkan buat kolom "liquidity"/"jumlah smart wallet masuk" di live feed.

  Lihat `api/src/unrealized.ts`, `api/src/jupiter.ts` (duplikasi kecil dari `simulator/src/jupiter.ts`,
  disengaja -- sama pola dengan collector/engine yang masing-masing punya rpc.ts sendiri).
- **Radar chart performa** (`Win Rate`, `Stability`, `Profit Factor`, `Recovery`, `Consistency`) --
  build-plan & memory referensi cuma nyebut NAMA dimensinya, bukan formula. Pilihan implementasi
  ada di `src/lib/radar.ts`:
  - Stability = `100 - max_drawdown_pct`
  - Profit Factor score = `clamp(profit_factor/3, 0, 1) * 100`
  - Recovery = seberapa jauh equity sudah pulih dari trough (setelah peak tertinggi) relatif ke
    peak itu, dari `equity_curve`
  - Consistency = dibalik dari coefficient-of-variation `pnl_pct` antar trade closed
- **`/stats/by-signal` bucket** ("smart_wallet_2plus", "smart_wallet_1", "score_high_no_wallet"
  [skor>=85 tanpa smart wallet], "baseline") didefinisikan di `api/src/stats.ts` (fase 5) --
  build-plan cuma kasih contoh, bukan daftar tertutup.
- **`entry_price`/`exit_price` di journal ditampilkan apa adanya** (SOL per raw token unit, bukan
  USD) -- lihat catatan di `simulator/README.md` fase 4.
- Diverifikasi: `next build` sukses (TypeScript + lint bersih), semua 6 route (termasuk
  `/journal/[id]`) dicek serve HTTP 200 tanpa crash server-side, dan data endpoint API yang
  dikonsumsi tiap halaman diverifikasi manual lewat curl (termasuk 2 posisi tes -- 1 open 1
  closed -- buat mastiin `/positions` unrealized PnL & `/journal/[id]` detail beneran render data
  asli, bukan cuma empty state). **Belum diverifikasi visual di browser sungguhan** -- tidak ada
  Playwright/Puppeteer/chromium-cli terinstall di environment build ini, jadi interaksi UI (klik
  kill switch, WebSocket live-update di layar, layout responsif) belum dicek dengan mata. Build +
  data layer lolos semua; rendering pixel-level & interaksi klik sebaiknya dicek manual sekali di
  browser oleh user sebelum dianggap 100% selesai.