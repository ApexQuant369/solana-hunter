# /simulator

Fill simulator **PESIMIS** + virtual ledger (paper trading). Kill switch & circuit breaker.

- `src/rules/fill.ts` — fungsi murni: sizing, fee, harga per raw unit, PnL
- `src/rules/exitConditions.ts` — fungsi murni: TP/SL/liquidity-drop/time-stop/drawdown (semua threshold dari `parameters`)
- `src/worker/openPositions.ts` — poll 20 detik: mode hyperbot mengambil token baru yang punya liquidity,
  lalu wajib membuktikan route Jupiter BUY dan SELL balik sebelum membuka posisi. Gate entry membatasi
  kerugian round-trip dan price impact; satu mint hanya diperdagangkan sekali.
- `src/worker/managePositions.ts` — poll 10 detik: cek tiap posisi terbuka (quote jual real-time buat sisa
  token), trigger TP parsial / stop loss / liquidity drop / time-stop, plus circuit breaker (drawdown dari
  peak equity)
- `src/jupiter.ts` — quote SOL<->token (I/O, HTTP ke Jupiter)

Scope: **Fase 4** dari [../docs/build-plan.md](../docs/build-plan.md).

## Strategi aktif: momentum rider

- Discovery lintas DEX berasal dari batch DexScreener dan mencatat DEX, transaksi buy/sell 5 menit,
  volume, perubahan harga, serta liquidity setiap sekitar 15 detik.
- Entry 0,01 SOL hanya ketika momentum, liquidity, BUY/SELL ratio, quote BUY dan quote SELL Jupiter lolos.
- Maksimum 3 posisi momentum, cooldown re-entry mint 30 detik, keluar pada profit bersih pertama
  (target 0,5%), emergency stop 8%, dan hard timeout 8 detik. Worker exit memeriksa tiap 1 detik.
- Kandidat dengan biaya round-trip awal di atas 4% dilewati karena hampir mustahil memberi profit
  bersih dalam horizon scalp delapan detik.
- Posisi strategi lama tetap terlihat sebagai `TERTAHAN`, tetapi tidak ikut menyumbat antrean eksekusi
  strategi aktif.

```
npm run dev -w simulator
npm run test -w simulator
```

**Keputusan desain & keterbatasan yang diketahui** (didokumentasikan, bukan disembunyikan):

- **Mode hyperbot tetap paper trading.** Entry tidak lagi bergantung pada score/smart-wallet/hard-filter.
  Safety gate utama adalah quote BUY lalu quote SELL untuk seluruh hasil BUY, ditambah batas liquidity,
  round-trip loss, dan price impact dari parameter `hyperbot_*`. Quote yang lolos membuktikan sellability
  pada saat pemeriksaan, tetapi tidak menjamin route/liquidity tetap ada beberapa detik kemudian.
- Profil tebar-jala: entry tetap 0,01 SOL, maksimum loss round-trip 8%, maksimum impact 5%,
  TP penuh +3%, tanpa SL/liquidity-stop/time-stop, maksimum 50 posisi bersamaan. Token diambil langsung
  dari discovery collector tanpa menunggu snapshot, lalu dicoba ulang tiap 15 detik sampai route muncul.
  Batas posisi profil aktif hanya menghitung posisi dengan size minimal sebesar `hyperbot_entry_sol`;
  posisi warisan dari konfigurasi size lama tetap dikelola tetapi tidak memblokir entry baru.
- Fill memakai quote Jupiter mainnet pada saat eksekusi simulasi. Jumlah yang dibukukan adalah
  `otherAmountThreshold` (minimum output setelah toleransi slippage), bukan `outAmount` ideal. Jumlah
  token hasil entry disimpan sebagai raw integer agar penjualan tidak berubah akibat pembulatan float.
  TP dan unrealized PnL dihitung setelah estimasi base, priority, dan platform fee.
- Ini simulasi konservatif berbasis quote, bukan transaksi yang ditandatangani. Ia tidak dapat menjamin
  inclusion slot, perubahan route sesudah quote, MEV/sandwich, kegagalan account creation, atau priority
  fee aktual. Kepastian 1:1 dengan live hanya dapat diukur lewat transaksi on-chain; simulator sengaja
  tidak memegang private key dan tidak mengirim transaksi.
- Token Pump.fun yang belum graduate memakai state bonding curve mainnet dan kalkulasi SDK resmi Pump.
  Paper BUY menyimpan dampak virtual terhadap kedua reserve, sehingga quote SELL berikutnya memasukkan
  price impact milik entry bot sendiri. Exit TP baru boleh terjadi setelah reserve quote on-chain naik
  dari state entry (indikasi arus buyer sesudah entry) dan PnL sesudah seluruh fee mencapai target.

- **`entry_price`/`exit_price` dalam SOL per raw token unit**, bukan USD -- konsisten dengan
  `pnl_sol`/`pnl_pct` yang memang dalam SOL (satu-satunya unit yang disebut di build-plan fase 4),
  dan menghindari perlu quote SOL->USDC tambahan tiap fill. Nilainya jadi tidak bisa dibandingkan
  langsung dengan `token_snapshots.price_usd` (beda unit & basis).
- **Partial take-profit tidak pakai kolom status baru di `positions`** -- "sudah partial-exit atau belum"
  diturunkan dari `virtual_ledger` (baris `sell` yang muncul selagi posisi masih terbuka cuma bisa
  terjadi lewat TP parsial), dan jumlah token tersisa memakai `entry_token_amount_raw` hasil quote entry +
  `take_profit_sell_pct` **saat itu** di `parameters`. Posisi lama sebelum migrasi tetap memakai fallback
  `entry_price` + `size_sol` + fee entry. Konsekuensi: kalau
  `take_profit_sell_pct` diubah SETELAH sebuah posisi sudah partial-TP tapi SEBELUM ditutup penuh,
  perhitungan sisa token pakai nilai parameter yang baru, bukan yang berlaku saat TP terjadi --
  celah kecil, cuma relevan kalau parameter diubah live sementara ada posisi terbuka.
- **`pnl_sol` final = jumlah semua baris `virtual_ledger` milik posisi itu** (buy + fee + sell +
  fee, termasuk leg TP parsial kalau ada) -- bukan kolom terpisah, `virtual_ledger` adalah satu-satunya
  sumber kebenaran finansial.
- **Circuit breaker pakai mark-to-market equity** (saldo kas + nilai jual real-time posisi terbuka,
  dihitung sebagai efek samping dari cek TP/SL tiap 10 detik -- tidak nambah RPC/API call terpisah),
  tapi **peak equity disimpan in-memory**, bukan di tabel (schema fase 1 tidak punya tabel histori
  equity) -- reset ke titik saat itu kalau simulator di-restart, bukan dihitung ulang dari histori
  penuh.
- **`JUPITER_API_URL` di `.env` sempat basi** -- `quote-api.jup.ag/v6` (versi lama) sudah tidak
  resolve DNS-nya, Jupiter pindah ke `lite-api.jup.ag/swap/v1` (free tier) / `api.jup.ag/swap/v1`
  (butuh API key). Sudah diperbaiki di `.env` & `.env.example`.
- Diverifikasi live: 3 siklus posisi open->close lengkap terhadap quote Jupiter mainnet nyata
  (`time_stop_hours` & `score_threshold` diturunkan sementara utk testing sesuai izin build-plan,
  dikembalikan setelah terbukti -- tercatat otomatis di `parameter_log`). `pnl_sol` diverifikasi
  cocok persis dengan jumlah manual baris `virtual_ledger` terkait.
