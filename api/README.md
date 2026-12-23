# /api

REST + WebSocket API read-heavy: statistik, posisi, journal, kandidat live, parameters, kill switch.
Auth: satu API token statis dari env var (`API_AUTH_TOKEN`) -- header `Authorization: Bearer <token>`
buat REST, query param `?token=` buat WebSocket (browser gak bisa set header custom saat upgrade WS).

- `src/stats.ts` — fungsi murni: win rate, expectancy, profit factor, max drawdown (dari equity
  curve `virtual_ledger`), avg hold time, breakdown per bucket sinyal
- `src/db.ts` — semua query Postgres (read-heavy: positions, virtual_ledger, filter_results,
  tokens, token_snapshots, parameters, parameter_log)
- `src/routes/` — satu file per grup endpoint
- `src/ws.ts` — WebSocket, push event lewat polling DB (lihat di bawah)

Scope: **Fase 5** dari [../docs/build-plan.md](../docs/build-plan.md).

```
npm run dev -w api
npm run test -w api
```

**Keputusan desain & keterbatasan yang diketahui** (didokumentasikan, bukan disembunyikan):

- **WebSocket `/ws` push lewat polling DB tiap 3 detik** (`WS_POLL_INTERVAL_MS`), bukan Postgres
  `LISTEN`/`NOTIFY`. Collector/engine/simulator (fase 2-4, sudah commit & terverifikasi) gak perlu
  diubah buat nambah `pg_notify`. Trade-off: event nyampe ke client dengan lag sampai ~3 detik,
  bukan instan -- cukup buat dashboard private single-user.
- **`GET /parameters/log`** gak eksplisit disebut di daftar endpoint build-plan fase 5, tapi
  ditambahkan karena fase 6 (`/settings`) butuh "tabel riwayat parameter_log" yang gak bisa
  ditampilkan tanpa endpoint ini -- bukan scope creep, cuma expose data yang trigger fase 1 sudah
  catat.
- **`/stats/by-signal` bucket** ("smart_wallet_2plus", "smart_wallet_1", "score_high_no_wallet"
  [skor >= 85 tanpa smart wallet], "baseline") -- build-plan cuma kasih contoh ("2+ smart wallet"
  vs "score tinggi tanpa wallet"), bukan daftar tertutup, jadi ini pilihan implementasi. Perlu
  dicatat: dengan `min_smart_wallets` default (2), bucket "score_high_no_wallet"/"baseline" gak
  akan pernah keisi trade nyata kecuali parameter itu diturunkan lewat `PATCH /parameters` --
  endpoint fase 5 ini sendiri yang jadi alat buat eksperimen itu nanti.
- **PATCH lewat API selalu tercatat `changed_via='ui'`** di `parameter_log` (session var
  `solanahunter.changed_via` di-set per-transaksi) -- beda dari perubahan manual lewat SQL
  langsung yang jatuh ke default `'manual'`.
- Diverifikasi live: semua endpoint dites lewat curl (termasuk 401 tanpa token, 400/404 utk input
  invalid), PATCH /parameters & POST /killswitch dicek `changed_via='ui'` di `parameter_log`,
  WebSocket dites end-to-end (insert baris `filter_results` nyata -> client nerima event
  `candidate` dalam <2 detik).
