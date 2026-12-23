# /collector

Ingest data on-chain: koneksi WebSocket Helius (pool baru + tx smart wallet) + snapshot worker,
tulis ke PostgreSQL. Tidak ada logika filter/skor di sini (itu tugas `/engine`).

- `src/helius/wsClient.ts` — client WS manual (bukan `Connection.onLogs` bawaan web3.js) supaya
  reconnect + exponential backoff + logging disconnect eksplisit sesuai requirement fase 2
- `src/helius/tokenSubscriber.ts` — Subscriber A: pump.fun create + Raydium pool init → upsert `tokens`
- `src/helius/walletSubscriber.ts` — Subscriber B: tx smart wallet aktif → `wallet_events` (idempotent)
- `src/helius/migrationSubscriber.ts` — deteksi migrasi bonding curve pump.fun selesai
  (`Instruction: MigrateV2`) → `tokens.lp_status = 'locked'` (lihat catatan di bawah)
- `src/snapshot/worker.ts` — tiap 90 detik, token < 6 jam → DexScreener (price/liquidity/volume)
  + RPC (holder stats) → `token_snapshots`, concurrency dibatasi (lihat catatan rate limit di bawah)
- `src/health/server.ts` — `GET /health`: ws_connected, events_per_minute, lag_ms

Scope: **Fase 2** dari [../docs/build-plan.md](../docs/build-plan.md).

Butuh `HELIUS_API_KEY` dan `DATABASE_URL` terisi di `.env` (root).

```
npm run dev -w collector
curl http://localhost:4001/health
```

**Keterbatasan yang diketahui** (didokumentasikan, bukan disembunyikan):
- `deployer_address` = fee payer (signer pertama) transaksi create, bukan hasil decode penuh
  IDL pump.fun — proxy yang wajar tapi belum tentu akun "creator" sebenarnya di semua kasus.
- `lp_status` awalnya dibiarkan default `unknown` di fase 2 (bukan scope fase 2, spec cuma minta
  mint authority, freeze authority, deployer) — **diisi setelah fase 6**, lihat
  `migrationSubscriber.ts`. Ternyata pump.fun **tidak** migrasi ke Raydium (asumsi awal, salah) --
  diverifikasi langsung di mainnet: migrasi sekarang ke **PumpSwap**
  (`pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA`), program AMM native pump.fun sendiri. PumpSwap
  gak pakai LP token yang bisa ditarik manusia -- begitu bonding curve selesai (instruksi
  `MigrateV2` sukses di program pump.fun asli), reserve token & SOL pool-nya langsung disimpan di
  vault yang dimiliki PDA program PumpSwap, bukan di-mint jadi LP token terpisah. Karena itu
  `lp_status` diisi `'locked'` begitu migrasi terdeteksi (bukan hasil cek LP-holder spesifik --
  memang gak ada LP mint sama sekali buat dicek). **Catatan kejujuran**: kesimpulan ini dari
  observasi transaksi nyata + penalaran struktur akun, BUKAN verifikasi terhadap source
  code/IDL resmi PumpSwap (gak ketemu yang published). Token yang masih di bonding curve (belum
  migrasi) tetap `lp_status='unknown'` selamanya -- sesuai desain, karena memang belum ada
  liquidity DEX asli buat token itu.
- Wallet yang di-nonaktifkan (`is_active=false`) di `smart_wallets` tetap ke-subscribe sampai
  collector di-restart — unsubscribe belum diimplementasikan.
- **Rate limit DexScreener/Helius RPC di sesi panjang**: `SNAPSHOT_MAX_TOKEN_AGE_MS` awalnya 24 jam
  -- ternyata gak sustainable begitu jumlah token yang dilacak tumbuh besar (>1000 token dari sesi
  berjam-jam): tiap siklus snapshot nyoba re-cek SEMUA token itu ke DexScreener + Helius RPC
  sekaligus, dua-duanya kena rate limit (429/Cloudflare 1015), bikin `liquidity_usd` kebaca `null`
  buat token yang liquidity-nya sebenarnya sehat (bukan karena rendah beneran, tapi karena
  request-nya ditolak). Diperbaiki: window dipersempit ke 6 jam (token yang belum lolos rule dasar
  dalam 6 jam kemungkinan besar emang gak akan jadi kandidat bagus), concurrency 3→2, interval
  60s→90s, dan `fetchDexScreenerData` sekarang retry+backoff khusus 429 (sebelumnya 1x gagal
  langsung dianggap "gak ada liquidity") + pilih pair liquidity TERTINGGI (bukan index [0] --
  token migrasi bisa punya beberapa pair di DEX berbeda). Diverifikasi live: jumlah token yang
  dilacak turun dari 1450 → 519 setelah fix, 0 kegagalan permanen DexScreener sejak itu.
- `getHolderStats` scan token account di **kedua** program (`TOKEN_PROGRAM_ID` legacy DAN
  Token-2022) — banyak token pump.fun sekarang di-mint lewat Token-2022, bukan cuma legacy
  (ditemukan & diperbaiki setelah fase 3, lihat commit "fix: dukung Token-2022..."). Scan
  legacy pakai filter `dataSize:165` (wajib, tanpa itu Helius nolak scan-nya karena besarnya
  program itu network-wide); scan Token-2022 sengaja tanpa `dataSize` (ukurannya bervariasi
  tergantung extension per mint) — token dengan holder sangat banyak di Token-2022 secara
  teori bisa kena limit RPC yang sama seperti token besar di legacy (mis. USDC), belum ada
  kasus nyata yang ketemu sejauh ini.
