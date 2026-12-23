# SolanaHunter — Build Playbook untuk Claude Code

> Cara pakai: (1) Simpan file ini di repo sebagai `docs/build-plan.md`. (2) Buat `CLAUDE.md` dari template di bawah. (3) Jalankan prompt per fase, SATU FASE PER SESI. (4) Review plan sebelum approve. (5) Commit tiap fase selesai.

---

## LANGKAH 1 — Buat CLAUDE.md dulu

Copy ini ke file `CLAUDE.md` di root project:

```markdown
# SolanaHunter

Sistem trading memecoin Solana PRIBADI (bukan produk, single user, tidak ada auth publik).
Fase saat ini: PAPER TRADING di atas data mainnet. Tidak ada transaksi on-chain yang dikirim. Tidak ada private key di codebase.

## Prinsip yang tidak boleh dilanggar
- Rule engine deterministik untuk semua keputusan filter/skor/eksekusi. AI (Claude API) hanya untuk analisis kandidat borderline dan evaluasi post-trade — TIDAK di jalur eksekusi.
- Fill simulator harus PESIMIS: delay 2-5 detik, price impact dari liquidity aktual, fee Solana + priority fee. Lebih baik simulasi bilang rugi padahal untung, daripada sebaliknya.
- Setiap perubahan parameter trading dicatat di tabel `parameter_log` dengan timestamp.
- Jangan pernah menyebut sistem rule-based sebagai "AI".
- Sistem ini tidak menyimpan private key dan tidak menandatangani transaksi apapun di fase ini.

## Stack
- Backend: Node.js + TypeScript, PostgreSQL
- Data: Helius WebSocket (pool baru + tx smart wallet), Jupiter quote API (simulasi price impact)
- Frontend: Next.js, akses lokal/VPS via SSH tunnel — tidak dideploy publik
- Monorepo: /collector /engine /simulator /api /dashboard /db

## Konvensi
- Migration SQL di /db/migrations, dinomori urut
- Semua service punya npm script sendiri, bisa jalan terpisah
- Commit per fase selesai, format: "phase-N: deskripsi"
- Setelah tiap fase, update bagian "Status" di file ini
```

---

## LANGKAH 2 — Prompt per fase

### FASE 0 — Scaffold & struktur

```
Baca CLAUDE.md dan docs/build-plan.md dulu sampai selesai. Jangan tulis kode dulu.

Setelah itu buat rencana scaffold monorepo sesuai struktur di CLAUDE.md:
- Root: package.json workspaces, tsconfig base, .env.example, .gitignore
- Folder kosong dengan README singkat per service: collector, engine, simulator, api, dashboard, db
- docker-compose.yml untuk PostgreSQL lokal
- .env.example berisi: DATABASE_URL, HELIUS_API_KEY, ANTHROPIC_API_KEY (placeholder)

Tunjukkan rencananya dulu, tunggu approval gue, baru eksekusi.
Setelah selesai: commit "phase-0: scaffold monorepo".
```

### FASE 1 — Database schema

```
Baca CLAUDE.md. Fase ini HANYA schema + migrations, belum ada service logic.

Buat migrations PostgreSQL di /db/migrations untuk tabel-tabel ini:

1. tokens — mint address (PK), symbol, name, created_at (on-chain), deployer_address,
   mint_authority_revoked bool, freeze_authority_revoked bool, lp_status enum(locked/burned/unlocked/unknown),
   first_seen_at, source enum(pumpfun/raydium)
2. token_snapshots — token_mint FK, ts, price_usd, liquidity_usd, market_cap, holder_count,
   top10_holder_pct, volume_1h. Index (token_mint, ts). Ini time series, satu row per interval.
3. smart_wallets — address PK, label, wallet_group enum(early_accumulator/momentum/insider),
   first_seen, last_evaluated, rolling_pnl_30d, win_rate_30d, is_active bool
4. wallet_events — id, wallet_address FK, token_mint, side enum(buy/sell), amount_sol,
   amount_token, tx_signature unique, block_time. Index (token_mint, block_time) dan (wallet_address, block_time).
5. filter_results — token_mint, ts, passed_hard_filter bool, reject_reason nullable,
   score int nullable, score_breakdown jsonb
6. virtual_ledger — id, ts, type enum(deposit/buy/sell/fee), amount_sol, balance_after,
   position_id nullable
7. positions — id, token_mint, mode enum(paper/live) DEFAULT paper, opened_at, closed_at nullable,
   entry_price, exit_price nullable, size_sol, simulated_slippage_pct, trigger_signal jsonb,
   score_at_entry, pnl_sol nullable, pnl_pct nullable, close_reason nullable
8. parameter_log — id, ts, param_name, old_value, new_value, changed_via enum(ui/migration/manual)
9. ai_evaluations — id, position_id FK, ts, verdict, reasoning text, proposed_changes jsonb nullable,
   approved bool nullable

Tambah seed script: parameter default (score_threshold=70, min_smart_wallets=2, max_risk_pct=1.0,
max_concurrent_positions=3, daily_stop_loss_count=3, drawdown_pause_pct=15) masuk ke tabel parameters
(key, value, updated_at) — dan setiap update ke tabel ini harus tercatat di parameter_log (pakai trigger).

Tunjukkan draft SQL-nya dulu sebelum tulis file. Setelah approved dan migration jalan sukses
di docker postgres lokal: commit "phase-1: database schema".
```

### FASE 2 — Collector

```
Baca CLAUDE.md. Fase ini: service /collector. Belum ada filter, tugasnya cuma data masuk dengan benar.

Buat:
1. Koneksi WebSocket Helius dengan reconnect + exponential backoff. Log setiap disconnect.
2. Subscriber A: token/pool baru (Pump.fun launch + migrasi ke Raydium) → upsert ke tabel tokens,
   lalu langsung tarik data dasar via RPC: mint authority, freeze authority, deployer.
3. Subscriber B: transaksi dari semua address di smart_wallets (is_active=true) → parse buy/sell
   → insert wallet_events. Harus idempotent (tx_signature unique, skip duplikat).
4. Snapshot worker: setiap token yang berumur < 24 jam dan lolos pengecekan dasar,
   ambil snapshot (harga, liquidity, holder count, top10 pct) tiap 60 detik → token_snapshots.
   Batasi request rate, pakai antrian, jangan hammer RPC.
5. Health endpoint sederhana (HTTP /health) yang lapor: ws connected, events/menit, lag.

JANGAN buat logika filter atau skor di fase ini.
Cara verifikasi selesai: jalankan 10 menit, tunjukkan query SQL yang membuktikan tokens,
wallet_events, dan token_snapshots terisi data nyata.
Commit "phase-2: collector".
```

### FASE 3 — Hard filter + scoring engine

```
Baca CLAUDE.md. Fase ini: service /engine. Deterministik murni, tanpa AI, tanpa eksekusi.

Hard filter (urutan cek dari yang termurah, short-circuit saat gagal, simpan reject_reason):
1. Umur token >= min_token_age_minutes (default 30)
2. mint_authority_revoked = true DAN freeze_authority_revoked = true
3. lp_status IN (locked, burned)
4. Liquidity >= min_liquidity_usd (default 30000)
5. top10_holder_pct <= 30
6. Deployer check: kalau deployer punya >= 3 token sebelumnya yang semuanya mati
   (liquidity sekarang < $1k), reject dengan reason "serial_deployer"
7. Bundling check: >= 15 wallet fresh (umur < 24 jam) beli dalam 2 block pertama → reject

Scoring 0-100 untuk yang lolos hard filter (bobot dari tabel parameters, bisa diubah):
- smart_wallet_inflow (bobot 40): jumlah smart wallet unik yang buy dalam window 30 menit,
  dikali faktor size relatif (amount_sol dibanding median buy wallet itu — dust buy < 0.3x median
  tidak dihitung)
- holder_growth (20): pertumbuhan holder gradual vs lonjakan (deteksi spike anomali → penalti)
- volume_liquidity_ratio (15): wajar di rentang tertentu, terlalu tinggi = indikasi wash → penalti
- social (15): placeholder dulu, return 0, akan diisi via AI layer nanti
- holder_age_distribution (10): persentase holder dengan wallet umur > 7 hari

Engine jalan sebagai worker: consume token yang punya snapshot baru → evaluasi → tulis filter_results.
Token dengan score >= score_threshold masuk tabel/status "candidate".

Buat juga unit test untuk hard filter (tiap rule minimal 1 case pass + 1 case fail, pakai fixture data).
Commit "phase-3: filter and scoring engine".
```

### FASE 4 — Fill simulator + virtual ledger (paper trading)

```
Baca CLAUDE.md, khususnya prinsip fill simulator PESIMIS. Fase ini: /simulator.

1. Saat ada candidate baru (score >= threshold DAN jumlah smart wallet >= min_smart_wallets),
   simulator membuka posisi paper:
   - Harga entry = harga dari Jupiter quote API untuk size yang dimaksud
     (bukan harga snapshot — quote sudah termasuk price impact), PLUS delay simulasi:
     ambil harga quote pada T+3 detik dari sinyal (acak 2-5 detik)
   - Size = max_risk_pct dari virtual balance
   - Kurangi fee: base fee + priority fee estimate + platform fee kalau relevan
   - Tolak entry kalau: sudah ada posisi di token yang sama, posisi terbuka >= max_concurrent_positions,
     atau daily loss count sudah tercapai
2. Position manager: cek harga tiap 10 detik untuk posisi terbuka.
   - Take profit parsial: jual 50% di +100% (harga exit juga via quote + delay + impact)
   - Stop: -40% dari entry ATAU liquidity turun > 50% dari saat entry (proxy rug) → tutup semua
   - Time stop: posisi > 24 jam → tutup
   - Semua nilai di atas dari tabel parameters, bukan hardcode
3. Setiap open/close → tulis virtual_ledger + update positions dengan pnl, slippage tersimulasi,
   close_reason.
4. Kill switch: satu flag di parameters (trading_enabled). false = tidak buka posisi baru,
   posisi lama tetap dikelola.
5. Circuit breaker: kalau equity virtual turun >= drawdown_pause_pct dari peak,
   set trading_enabled=false otomatis + catat di parameter_log.

Verifikasi: jalankan bersama collector+engine, tunjukkan minimal 1 siklus posisi
open → close lengkap di database (boleh dengan threshold sementara diturunkan untuk testing,
lalu kembalikan dan catat di parameter_log).
Commit "phase-4: paper trading simulator".
```

### FASE 5 — Statistik + API

```
Baca CLAUDE.md. Fase ini: service /api (Express atau Fastify), read-heavy.

Endpoint:
- GET /stats/overview — win rate, expectancy per trade (SOL & %), profit factor,
  max drawdown, jumlah trade, rata-rata hold time. Semua dihitung HANYA dari posisi closed, mode=paper.
- GET /stats/by-signal — breakdown performa per kombinasi sinyal
  (contoh: "2+ smart wallet" vs "score tinggi tanpa wallet") dari kolom trigger_signal
- GET /positions?status=open|closed — dengan pagination
- GET /journal/:positionId — detail lengkap 1 trade: skor, sinyal, snapshot saat entry, hasil
- GET /candidates/live — token yang lolos filter 1 jam terakhir + skor
- GET /parameters + PATCH /parameters/:key — setiap PATCH otomatis tercatat ke parameter_log
  (sudah dijamin trigger dari fase 1, verifikasi)
- POST /killswitch — set trading_enabled
- WebSocket /ws — push event: candidate baru, posisi open, posisi close

Auth: satu API token statis dari env var (ini sistem pribadi di belakang SSH tunnel,
tidak perlu lebih). Commit "phase-5: stats and api".
```

### FASE 6 — Dashboard

```
Baca CLAUDE.md dan baca dulu response API dari fase 5 (jalankan servernya, lihat bentuk datanya).

Next.js, dark theme, 5 halaman sesuai docs/build-plan.md:
1. / — Live feed: kandidat real-time via WebSocket, kolom: token, umur, skor,
  jumlah smart wallet masuk, liquidity. Baris baru masuk dengan highlight sebentar.
2. /positions — posisi terbuka (PnL unrealized live) + tombol KILL SWITCH global
  yang selalu terlihat, dengan konfirmasi.
3. /journal — riwayat trade closed, filter per close_reason, klik → detail lengkap.
4. /stats — kartu angka utama (win rate, expectancy, profit factor, max drawdown) +
  equity curve virtual balance + breakdown per jenis sinyal.
5. /settings — semua parameter, editable, dan tabel riwayat parameter_log di bawahnya.

Referensi visual /stats: lihat memory "dashboard-stats-design" — dark theme stat-card grid
(net profit, profit factor, win rate, risk:reward, max drawdown, expectancy) + radar chart
performa (win rate, stability, profit factor, recovery, consistency). Jangan tiru branding
sumber referensinya, cuma layoutnya.

Jangan over-engineer styling. Fungsional dan padat data lebih penting dari cantik.
Commit "phase-6: dashboard".
```

---

## Aturan main selama build

1. **Satu fase per sesi Claude Code.** Konteks bersih tiap fase, hasil lebih konsisten.
2. **Selalu "tunjukkan plan dulu" di fase 0-1.** Fase 2+ boleh lebih longgar karena fondasinya sudah terkunci.
3. **Jangan lanjut fase berikutnya sebelum kriteria verifikasi fase sekarang terbukti** (query SQL / siklus posisi lengkap / endpoint jalan).
4. Setelah tiap fase, minta Claude Code **update bagian Status di CLAUDE.md** — jadi sesi berikutnya langsung tahu posisi project.
5. Kalau Claude Code mulai improvisasi di luar spec (nambah fitur, ganti stack), stop dan tunjuk balik ke docs/build-plan.md.

## Setelah fase 6

Sistem jalan minimal 4-6 minggu + 50-100 trade paper. Kriteria lulus (jangan digeser):
- Expectancy positif setelah fee + slippage simulasi
- Profit factor > 1.3
- Max drawdown masih dalam toleransi psikologis lu

Baru setelah itu kita bahas AI evaluation layer (tabel ai_evaluations sudah siap dari fase 1)
dan sesudahnya lagi, live mode dengan size mikro.
