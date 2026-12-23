import { NATIVE_SOL_MINT } from "@solanahunter/shared";
import { config } from "./config.js";
import { selectPessimisticOutAmount } from "./rules/fill.js";

export interface JupiterQuote {
  expectedOutAmount: bigint;
  outAmount: bigint;
  priceImpactPct: number;
  contextSlot: number | null;
}

interface JupiterQuoteResponse {
  outAmount: string;
  otherAmountThreshold?: string;
  priceImpactPct: string;
  contextSlot?: number;
}

const MIN_QUOTE_INTERVAL_MS = 1_200;
const MAX_QUOTE_ATTEMPTS = 5;
let quoteQueue: Promise<void> = Promise.resolve();
let nextQuoteAt = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function enqueueQuote<T>(operation: () => Promise<T>): Promise<T> {
  const run = quoteQueue.then(async () => {
    const waitMs = Math.max(0, nextQuoteAt - Date.now());
    if (waitMs > 0) await sleep(waitMs);
    try {
      return await operation();
    } finally {
      nextQuoteAt = Date.now() + MIN_QUOTE_INTERVAL_MS;
    }
  });
  quoteQueue = run.then(() => undefined, () => undefined);
  return run;
}

// Quote asli Jupiter -- sudah termasuk price impact dari liquidity aktual saat itu
// (bukan harga snapshot). amountRaw = integer mentah (lamports utk SOL, smallest unit
// mint utk token lain) -- caller yang tentukan arah (SOL->token pas beli, token->SOL
// pas jual).
export async function getJupiterQuote(input: {
  inputMint: string;
  outputMint: string;
  amountRaw: bigint;
  slippageBps: number;
}): Promise<JupiterQuote> {
  return enqueueQuote(async () => {
    const url = new URL(`${config.jupiterApiUrl}/quote`);
    url.searchParams.set("inputMint", input.inputMint);
    url.searchParams.set("outputMint", input.outputMint);
    url.searchParams.set("amount", input.amountRaw.toString());
    url.searchParams.set("slippageBps", input.slippageBps.toString());

    for (let attempt = 0; attempt < MAX_QUOTE_ATTEMPTS; attempt += 1) {
      const res = await fetch(url);
      if (res.ok) {
        const data = (await res.json()) as JupiterQuoteResponse;
        const expectedOutAmount = BigInt(data.outAmount);
        return {
          expectedOutAmount,
          // Simulasikan hasil terburuk yang masih diizinkan quote, bukan output ideal.
          outAmount: selectPessimisticOutAmount(
            expectedOutAmount,
            data.otherAmountThreshold ? BigInt(data.otherAmountThreshold) : undefined,
          ),
          priceImpactPct: Number(data.priceImpactPct),
          contextSlot: data.contextSlot ?? null,
        };
      }

      const body = await res.text();
      if (res.status !== 429 || attempt === MAX_QUOTE_ATTEMPTS - 1) {
        throw new Error(`Jupiter quote gagal (${res.status}): ${body}`);
      }

      const retryAfterSeconds = Number(res.headers.get("retry-after") ?? 0);
      const backoffMs = Math.max(retryAfterSeconds * 1000, 1000 * 2 ** attempt);
      await sleep(backoffMs);
    }

    throw new Error("Jupiter quote gagal setelah retry");
  });
}

export function solToTokenQuote(mintAddress: string, amountLamports: bigint, slippageBps: number) {
  return getJupiterQuote({
    inputMint: NATIVE_SOL_MINT,
    outputMint: mintAddress,
    amountRaw: amountLamports,
    slippageBps,
  });
}

export function tokenToSolQuote(mintAddress: string, amountRawToken: bigint, slippageBps: number) {
  return getJupiterQuote({
    inputMint: mintAddress,
    outputMint: NATIVE_SOL_MINT,
    amountRaw: amountRawToken,
    slippageBps,
  });
}
