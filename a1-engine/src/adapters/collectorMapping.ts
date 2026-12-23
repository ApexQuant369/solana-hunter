// Mapping dari bentuk event NYATA yang sudah diproduksi collector hari ini ke
// RawSwapEvent generik yang dipahami normalize.ts. Ini BUKAN import dari
// collector/ (a1-engine tidak boleh bergantung langsung ke implementasi Helius,
// lihat catatan arsitektur di types.ts) -- ini cuma definisi tipe lokal yang
// SENGAJA dibuat cocok-persis dengan bentuk data collector, supaya kalau
// bentuknya berubah di collector, ketidakcocokan kelihatan di sini juga.
//
// Sumber kebenaran bentuk data ini (diaudit langsung dari source, bukan
// tebakan):
// - collector/src/helius/rpc.ts `WalletTradeDetails` -- hasil deteksi swap satu
//   wallet dari pre/post token & SOL balance: { side: "buy"|"sell", tokenMint,
//   amountSol, amountToken, blockTime }. Ini SATU-SATUNYA deteksi swap yang ada
//   di collector saat ini (Subscriber B / walletSubscriber.ts), dan HANYA
//   menangani pasangan SOL<->token (amountSol vs amountToken) -- tidak pernah
//   USDC/USDT sebagai quote.
// - Signature transaksi datang terpisah dari `LogsNotification.signature`
//   (collector/src/helius/wsClient.ts), bukan bagian dari WalletTradeDetails.
// - pool/dex/slot/priceUsd/liquidityUsd/tradeUsd TIDAK ada di collector sama
//   sekali untuk jalur ini -- lihat FINAL REPORT bagian H.

import { NATIVE_SOL_MINT } from "@solanahunter/shared";
import type { RawSwapEvent } from "./types.js";

// Stage 4 broad feed -- sumber kebenaran bentuk data:
// collector/src/db.ts `RawSwapEventInput` / tabel `raw_swap_events`, diisi
// collector/src/helius/broadSwapSubscriber.ts dari SIAPA SAJA (bukan cuma
// smart_wallets). Baris ini sudah punya input/output mint+amount langsung
// (hasil getBroadSwapTxDetails), jadi pemetaan ke RawSwapEvent adalah 1:1,
// tanpa inferensi buy/sell tambahan (beda dari fromCollectorWalletTrade yang
// harus menyimpulkan arah dari side "buy"/"sell").
export interface CollectorBroadSwapRowLike {
  tx_signature: string;
  input_mint: string;
  output_mint: string;
  input_amount: number;
  output_amount: number;
  slot: number | null;
  block_time: string | Date | null;
  dex: string;
  /** Stage 5B (db/migrations/0024) -- see RawSwapEvent.quoteAmountIsolated. */
  quote_amount_isolated?: boolean;
}

export function fromCollectorBroadSwapRow(row: CollectorBroadSwapRowLike): RawSwapEvent {
  const blockTime =
    row.block_time instanceof Date ? row.block_time.toISOString() : row.block_time ?? undefined;
  return {
    signature: row.tx_signature,
    slot: row.slot ?? undefined,
    blockTime,
    dex: row.dex,
    inputMint: row.input_mint,
    outputMint: row.output_mint,
    inputAmount: row.input_amount,
    outputAmount: row.output_amount,
    quoteAmountIsolated: row.quote_amount_isolated === true,
  };
}

export interface CollectorWalletTradeLike {
  side: "buy" | "sell";
  tokenMint: string;
  amountSol: number;
  amountToken: number;
  blockTime: string | null;
}

/** `signature` dan `slot` datang dari LogsNotification (subscription level),
 * bukan dari WalletTradeDetails itu sendiri -- lihat walletSubscriber.ts:
 * `handleWalletTx(walletAddress, value: LogsNotification)` yang memanggil
 * `getWalletTradeDetails(value.signature, walletAddress)`. `slot` tidak
 * disertakan sama sekali oleh LogsNotification hari ini (lihat wsClient.ts). */
export function fromCollectorWalletTrade(
  trade: CollectorWalletTradeLike,
  signature: string,
  slot?: number,
): RawSwapEvent {
  const isBuy = trade.side === "buy";
  return {
    signature,
    slot,
    blockTime: trade.blockTime ?? undefined,
    inputMint: isBuy ? NATIVE_SOL_MINT : trade.tokenMint,
    outputMint: isBuy ? trade.tokenMint : NATIVE_SOL_MINT,
    inputAmount: isBuy ? trade.amountSol : trade.amountToken,
    outputAmount: isBuy ? trade.amountToken : trade.amountSol,
    // pool/dex/priceUsd/liquidityUsd/tradeUsd: tidak tersedia dari collector
    // untuk jalur wallet-trade ini -- sengaja dibiarkan tidak diisi (undefined),
    // bukan diisi 0/angka tebakan.
  };
}
