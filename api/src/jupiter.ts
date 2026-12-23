import { NATIVE_SOL_MINT } from "@solanahunter/shared";
import { config } from "./config.js";

export interface JupiterQuote {
  outAmount: bigint;
}

interface JupiterQuoteResponse {
  outAmount: string;
  otherAmountThreshold?: string;
}

// Sama seperti simulator/src/jupiter.ts (duplikasi kecil disengaja -- masing-masing
// service punya salinan sendiri, konsisten sama pola collector/engine yang juga
// punya rpc.ts sendiri-sendiri, bukan lib bersama). Cuma dipakai buat estimasi nilai
// jual real-time posisi terbuka di GET /positions?status=open.
export async function tokenToSolQuote(mintAddress: string, amountRawToken: bigint, slippageBps: number): Promise<JupiterQuote> {
  const url = new URL(`${config.jupiterApiUrl}/quote`);
  url.searchParams.set("inputMint", mintAddress);
  url.searchParams.set("outputMint", NATIVE_SOL_MINT);
  url.searchParams.set("amount", amountRawToken.toString());
  url.searchParams.set("slippageBps", slippageBps.toString());

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Jupiter quote gagal (${res.status}): ${await res.text()}`);
  }

  const data = (await res.json()) as JupiterQuoteResponse;
  return { outAmount: BigInt(data.otherAmountThreshold ?? data.outAmount) };
}
