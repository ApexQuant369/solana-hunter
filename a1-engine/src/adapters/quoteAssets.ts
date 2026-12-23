// Registry aset "quote" yang dipakai untuk menentukan sisi BUY/SELL sebuah swap
// dari perspektif token yang sedang dianalisis. NATIVE_SOL_MINT (wSOL) sudah ada
// di @solanahunter/shared (dipakai fase 4 buat quote Jupiter) -- dipakai ulang di
// sini, bukan diduplikasi. USDC/USDT belum punya konstanta di packages/shared
// (collector saat ini cuma pernah mendeteksi swap SOL<->token, lihat
// collector/src/helius/rpc.ts getWalletTradeDetails), jadi ditambahkan di sini
// sebagai persiapan integrasi DEX/quote-asset lain di stage berikutnya.

import { NATIVE_SOL_MINT } from "@solanahunter/shared";

// Mint address mainnet resmi (bukan tebakan/placeholder) -- USDC dan USDT SPL
// token mainnet-beta yang umum dipakai sebagai quote asset di Jupiter/Raydium.
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

export const QUOTE_MINTS: ReadonlySet<string> = new Set([NATIVE_SOL_MINT, USDC_MINT, USDT_MINT]);

export function isQuoteMint(mint: string): boolean {
  return QUOTE_MINTS.has(mint);
}
