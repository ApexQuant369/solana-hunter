// Kondisi exit posisi -- fungsi murni, semua threshold dari parameter (bukan
// hardcode), testable dengan fixture tanpa perlu DB/RPC.

export function checkTakeProfit(input: {
  currentValueSol: number;
  costBasisSol: number;
  triggerPct: number;
  alreadyPartialExited: boolean;
}): boolean {
  if (input.alreadyPartialExited || input.costBasisSol <= 0) return false;
  const changePct = ((input.currentValueSol - input.costBasisSol) / input.costBasisSol) * 100;
  return changePct >= input.triggerPct;
}

export function checkStopLoss(input: { currentValueSol: number; costBasisSol: number; stopLossPct: number }): boolean {
  if (input.costBasisSol <= 0) return false;
  const changePct = ((input.currentValueSol - input.costBasisSol) / input.costBasisSol) * 100;
  return changePct <= -input.stopLossPct;
}

// Proxy rug: liquidity turun signifikan dari saat entry. null di salah satu sisi
// (data belum ada) -> tidak trigger, bukan dianggap turun.
export function checkLiquidityDrop(input: {
  currentLiquidityUsd: number | null;
  entryLiquidityUsd: number | null;
  dropPct: number;
}): boolean {
  if (input.currentLiquidityUsd === null || !input.entryLiquidityUsd || input.entryLiquidityUsd <= 0) {
    return false;
  }
  const dropPct = ((input.entryLiquidityUsd - input.currentLiquidityUsd) / input.entryLiquidityUsd) * 100;
  return dropPct >= input.dropPct;
}

export function checkTimeStop(input: { openedAt: Date; now: Date; hoursLimit: number }): boolean {
  const ageHours = (input.now.getTime() - input.openedAt.getTime()) / (60 * 60 * 1000);
  return ageHours >= input.hoursLimit;
}

export function checkDrawdownBreach(input: { equity: number; peakEquity: number; drawdownPausePct: number }): boolean {
  if (input.peakEquity <= 0) return false;
  const drawdownPct = ((input.peakEquity - input.equity) / input.peakEquity) * 100;
  return drawdownPct >= input.drawdownPausePct;
}
