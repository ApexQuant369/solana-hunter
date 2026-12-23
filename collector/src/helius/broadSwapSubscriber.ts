// Stage 4 a1-engine "broad feed": subscribe log program DEX secara luas
// (pump.fun + Raydium AMM v4, lihat dexRegistry.ts) untuk mendeteksi swap dari
// SIAPA SAJA -- bukan cuma wallet di smart_wallets. Sengaja terpisah total dari
// walletSubscriber.ts/wallet_events/smart_wallets: modul ini TIDAK PERNAH
// mengimpor atau meng-query smart_wallets di jalur mana pun (lihat test
// broadSwapSubscriber.test.ts, negative assertion eksplisit).
//
// Dua tahap sesuai instruksi: (1) FILTER MURAH sinkron atas log yang sudah
// datang lewat notifikasi WS (dexRegistry.looksLikeCandidateSwap, tidak ada
// network call), (2) PARSING DETAIL lewat RPC (getBroadSwapTxDetails) HANYA
// untuk event yang lolos filter murah + dedupe + tidak melebihi kapasitas
// antrian. Ini menjaga hot path tetap murah untuk mayoritas log yang bukan
// swap (di-reject di tahap 1, tanpa RPC sama sekali).
//
// PAPER-ONLY / read-only: modul ini hanya membaca log & transaksi via RPC, lalu
// menulis satu baris ke raw_swap_events. Tidak pernah membangun/menandatangani/
// mengirim transaksi apa pun.

import type { HeliusWsClient, LogsNotification } from "./wsClient.js";
import { DEX_REGISTRY, findDexEntry, looksLikeCandidateSwap, type DexRegistryEntry } from "./dexRegistry.js";
import { getBroadSwapTxDetails, getPumpSwapTxDetails, type BroadSwapTxDetails } from "./rpc.js";
import { insertRawSwapEvent } from "../db.js";
import { recordEvent } from "../metrics.js";

// Backpressure: antrian in-memory dibatasi ukurannya (bukan cuma concurrency
// seperti tokenSubscriber.ts) karena broad feed berpotensi jauh lebih ramai
// daripada create-event pool baru (setiap swap di dua DEX ini, bukan cuma
// setiap token baru). Kebijakan drop: FIFO -- kalau antrian penuh, event BARU
// yang di-drop (bukan yang lama), supaya event yang sudah lama menunggu tetap
// diproses secara adil dan tidak starvation.
const QUEUE_MAX_SIZE = 500;
const PROCESS_CONCURRENCY = 3;
// Dedupe in-process berumur pendek: satu tx bisa memicu >1 notifikasi log
// (mis. beberapa log line cocok marker yang sama) dalam jendela waktu singkat
// sebelum RPC selesai/insert DB terjadi. Backstop final tetap constraint UNIQUE
// (tx_signature) di raw_swap_events (ON CONFLICT DO NOTHING) -- lihat db.ts.
const INFLIGHT_DEDUPE_TTL_MS = 60_000;
const INFLIGHT_DEDUPE_MAX_ENTRIES = 5_000;

export interface BroadFeedCounters {
  eventsReceived: number;
  candidateEvents: number;
  parsedSwaps: number;
  ignoredEvents: number;
  parseFailures: number;
  duplicates: number;
  queueDepth: number;
  queueDropped: number;
  eventsSentToA1: number;
}

interface QueueItem {
  signature: string;
  entry: DexRegistryEntry;
  collectorReceivedAtMs: number;
}

export class BroadSwapFeed {
  private readonly counters: BroadFeedCounters = {
    eventsReceived: 0,
    candidateEvents: 0,
    parsedSwaps: 0,
    ignoredEvents: 0,
    parseFailures: 0,
    duplicates: 0,
    queueDepth: 0,
    queueDropped: 0,
    eventsSentToA1: 0,
  };

  private readonly queue: QueueItem[] = [];
  private activeWorkers = 0;
  // signature -> expiresAtMs
  private readonly inflightDedupe = new Map<string, number>();

  getCounters(): BroadFeedCounters {
    return { ...this.counters, queueDepth: this.queue.length };
  }

  /** Callback per notifikasi WS. Sinkron dan tidak pernah throw ke pemanggil
   * (HeliusWsClient men-dispatch banyak subscriber lewat loop yang sama --
   * exception sinkron di sini bisa menghentikan subscriber lain yang berbagi
   * server subscription id yang sama, lihat wsClient.ts handleMessage). Semua
   * kerja async dibungkus try/catch di dalam. */
  handleNotification(entry: DexRegistryEntry, value: LogsNotification): void {
    try {
      this.counters.eventsReceived += 1;
      recordEvent();

      if (!looksLikeCandidateSwap(entry, value.logs, value.err)) {
        this.counters.ignoredEvents += 1;
        return;
      }
      this.counters.candidateEvents += 1;

      const nowMs = Date.now();
      this.evictExpiredDedupe(nowMs);
      const expiresAt = this.inflightDedupe.get(value.signature);
      if (expiresAt !== undefined && expiresAt > nowMs) {
        this.counters.duplicates += 1;
        return;
      }
      this.inflightDedupe.set(value.signature, nowMs + INFLIGHT_DEDUPE_TTL_MS);
      this.enforceDedupeCap();

      this.enqueue({ signature: value.signature, entry, collectorReceivedAtMs: nowMs });
    } catch (err) {
      console.error("[broad-swap-feed] gagal handle notifikasi (tidak melempar ke caller):", err);
    }
  }

  private enqueue(item: QueueItem): void {
    if (this.queue.length >= QUEUE_MAX_SIZE) {
      // Drop event BARU (bukan yang lama di kepala antrian) -- kebijakan
      // eksplisit, dihitung, tidak diam-diam.
      this.counters.queueDropped += 1;
      console.warn(`[broad-swap-feed] antrian penuh (${QUEUE_MAX_SIZE}), drop signature=${item.signature}`);
      return;
    }
    this.queue.push(item);
    this.drain();
  }

  private drain(): void {
    while (this.activeWorkers < PROCESS_CONCURRENCY && this.queue.length > 0) {
      const item = this.queue.shift();
      if (!item) return;
      this.activeWorkers += 1;
      void this.process(item).finally(() => {
        this.activeWorkers -= 1;
        this.drain();
      });
    }
  }

  private async process(item: QueueItem): Promise<void> {
    try {
      let details: BroadSwapTxDetails | null;
      if (item.entry.name === "pumpswap") {
        // Dedicated signer-restricted parser (see rpc.ts getPumpSwapTxDetails)
        // -- the generic heuristic below is known-insufficient for PumpSwap
        // (Stage 5A research: 7+ token-balance accounts per swap, no signer
        // restriction). Ambiguous/multi-signer cases are counted and logged,
        // never guessed.
        const result = await getPumpSwapTxDetails(item.signature);
        if (result.status === "rejected") {
          this.counters.parseFailures += 1;
          if (result.reason !== "NOT_A_SWAP") {
            console.warn(`[broad-swap-feed] pumpswap tx ${item.signature} ditolak: ${result.reason}`);
          }
          return;
        }
        details = result.details;
      } else {
        details = await getBroadSwapTxDetails(item.signature);
      }
      if (!details) {
        this.counters.parseFailures += 1;
        return;
      }

      const inserted = await insertRawSwapEvent({
        tx_signature: item.signature,
        dex: item.entry.name,
        program_id: item.entry.programId,
        trader_address: details.traderAddress,
        input_mint: details.inputMint,
        output_mint: details.outputMint,
        input_amount: details.inputAmount,
        output_amount: details.outputAmount,
        slot: details.slot,
        block_time: details.blockTime,
        collector_received_at: new Date(item.collectorReceivedAtMs).toISOString(),
        quote_amount_isolated: details.quoteAmountIsolated,
      });

      this.counters.parsedSwaps += 1;
      if (inserted) {
        this.counters.eventsSentToA1 += 1;
        console.log(
          `[broad-swap-feed] swap ${item.entry.name} ${details.traderAddress} ` +
            `${details.inputMint}->${details.outputMint} (tx=${item.signature})`,
        );
      } else {
        this.counters.duplicates += 1;
      }
    } catch (err) {
      this.counters.parseFailures += 1;
      console.error(`[broad-swap-feed] gagal proses tx ${item.signature}:`, err);
    }
  }

  private evictExpiredDedupe(nowMs: number): void {
    for (const [sig, expiresAt] of this.inflightDedupe) {
      if (expiresAt <= nowMs) this.inflightDedupe.delete(sig);
    }
  }

  private enforceDedupeCap(): void {
    while (this.inflightDedupe.size > INFLIGHT_DEDUPE_MAX_ENTRIES) {
      const oldest = this.inflightDedupe.keys().next().value;
      if (oldest === undefined) break;
      this.inflightDedupe.delete(oldest);
    }
  }
}

/**
 * Daftarkan broad feed di koneksi WS yang SAMA yang sudah dipakai
 * tokenSubscriber/walletSubscriber/migrationSubscriber (HeliusWsClient sudah
 * mendukung banyak subscription independen di satu koneksi -- lihat audit di
 * wsClient.ts: tiap subscribeLogs() jadi Subscription terpisah dengan callback
 * sendiri, resubscribe otomatis lewat mekanisme reconnect/backoff yang sama
 * setelah disconnect). TIDAK membuka koneksi WS kedua.
 */
export function registerBroadSwapSubscriber(ws: HeliusWsClient, feed: BroadSwapFeed = new BroadSwapFeed()): BroadSwapFeed {
  for (const entry of DEX_REGISTRY) {
    if (!entry.enabled) continue;
    ws.subscribeLogs(entry.programId, (value) => {
      const resolved = findDexEntry(entry.programId) ?? entry;
      feed.handleNotification(resolved, value);
    });
  }
  return feed;
}
