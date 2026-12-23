// Klasifikasi BUY/SELL murni dari perspektif token yang sedang dianalisis
// (bukan dari perspektif wallet). Sengaja dipisah dari normalize.ts supaya bisa
// dites sendiri-sendiri dan dipakai ulang di tempat lain kalau perlu.

import { isQuoteMint } from "./quoteAssets.js";
import type { SwapSide } from "./types.js";

export interface ClassifyResult {
  side: SwapSide;
  tokenMint: string;
  quoteMint: string;
  baseAmount: number;
  quoteAmount: number;
}

/**
 * inputMint/inputAmount = apa yang dijual, outputMint/outputAmount = apa yang
 * dibeli (konvensi swap "in -> out", sama seperti Jupiter quote).
 *
 * - quote -> token: BUY (baseAmount = token yang diterima, quoteAmount = quote
 *   yang dibayar)
 * - token -> quote: SELL (baseAmount = token yang dijual, quoteAmount = quote
 *   yang diterima)
 * - quote -> quote atau token -> token (dua-duanya bukan quote asset dikenal,
 *   atau dua-duanya quote asset dikenal): AMBIGUOUS, return null. Tidak pernah
 *   menebak mana sisi "token yang dianalisis".
 */
export function classifySwapSide(
  inputMint: string,
  inputAmount: number,
  outputMint: string,
  outputAmount: number,
): ClassifyResult | null {
  const inputIsQuote = isQuoteMint(inputMint);
  const outputIsQuote = isQuoteMint(outputMint);

  if (inputIsQuote === outputIsQuote) {
    // Baik keduanya quote asset (quote->quote, mis. USDC->USDT) maupun keduanya
    // bukan (token->token) -- tidak jelas mana "token yang dianalisis". Aman:
    // tolak, jangan tebak.
    return null;
  }

  if (inputIsQuote && !outputIsQuote) {
    return {
      side: "BUY",
      tokenMint: outputMint,
      quoteMint: inputMint,
      baseAmount: outputAmount,
      quoteAmount: inputAmount,
    };
  }

  return {
    side: "SELL",
    tokenMint: inputMint,
    quoteMint: outputMint,
    baseAmount: inputAmount,
    quoteAmount: outputAmount,
  };
}
