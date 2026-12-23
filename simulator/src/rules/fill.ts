// Fungsi murni buat perhitungan fill (sizing, fee, harga, pnl) -- tanpa I/O,
// tanpa RPC/Jupiter call, cuma aritmatika. Semua nilai SOL pakai number (presisi
// float64 lebih dari cukup buat simulasi paper trading); jumlah token pakai bigint
// (raw smallest-unit, bisa sangat besar buat token supply tinggi/desimal kecil).

export function computeEntrySize(input: { balanceSol: number; maxRiskPct: number }): number {
  return input.balanceSol * (input.maxRiskPct / 100);
}

export function computeFees(input: {
  baseFeeSol: number;
  priorityFeeSol: number;
  platformFeePct: number;
  grossSizeSol: number;
}): number {
  const platformFee = input.grossSizeSol * (input.platformFeePct / 100);
  return input.baseFeeSol + input.priorityFeeSol + platformFee;
}

// Harga = SOL per token RAW UNIT (bukan per unit "manusia" -- desimal token gak
// pernah di-lookup di simulator ini, semua konsisten pakai raw unit dari quote
// Jupiter langsung). Nilai internal buat bookkeeping, bukan buat dibandingkan
// dengan price_usd di token_snapshots (beda unit & beda basis SOL vs USD).
export function computePricePerRawUnit(solAmount: number, tokenAmountRaw: bigint): number {
  if (tokenAmountRaw === 0n) return 0;
  return solAmount / Number(tokenAmountRaw);
}

// Balikin jumlah token raw yang diterima saat entry, diturunkan dari entry_price
// yang tersimpan (bukan disimpan terpisah) -- entry_price = netSwapSol/tokensReceived,
// jadi tokensReceived = netSwapSol/entry_price.
export function deriveTokensReceived(netSwapSol: number, entryPrice: number): bigint {
  if (entryPrice <= 0) return 0n;
  return BigInt(Math.round(netSwapSol / entryPrice));
}

// Porsi dari total token raw (dibulatkan ke bawah, aman dari over-spending saldo token).
export function tokenPortion(totalTokensRaw: bigint, pct: number): bigint {
  const pctInt = BigInt(Math.round(pct * 100)); // presisi 2 desimal persen
  return (totalTokensRaw * pctInt) / 10_000n;
}

export function computePnl(input: { totalLedgerFlowSol: number; sizeSol: number }): {
  pnlSol: number;
  pnlPct: number;
} {
  return {
    pnlSol: input.totalLedgerFlowSol,
    pnlPct: input.sizeSol > 0 ? (input.totalLedgerFlowSol / input.sizeSol) * 100 : 0,
  };
}

export function selectPessimisticOutAmount(expected: bigint, minimumAfterSlippage?: bigint): bigint {
  if (minimumAfterSlippage === undefined) return expected;
  return minimumAfterSlippage < expected ? minimumAfterSlippage : expected;
}

export function computeVirtualBuyImpact(input: {
  virtualTokenReserves: bigint;
  virtualQuoteReserves: bigint;
  tokensReceived: bigint;
}): { quoteReserveDelta: bigint; tokenReserveDelta: bigint } {
  const postTokenReserves = input.virtualTokenReserves - input.tokensReceived;
  if (postTokenReserves <= 0n) throw new Error("virtual token reserves habis");
  const invariant = input.virtualTokenReserves * input.virtualQuoteReserves;
  const postQuoteReserves = (invariant + postTokenReserves - 1n) / postTokenReserves;
  return {
    quoteReserveDelta: postQuoteReserves - input.virtualQuoteReserves,
    tokenReserveDelta: input.tokensReceived,
  };
}

export function computeRoundTripLossPct(input: { spentSol: number; sellReturnSol: number }): number {
  if (input.spentSol <= 0) return 100;
  return ((input.spentSol - input.sellReturnSol) / input.spentSol) * 100;
}
