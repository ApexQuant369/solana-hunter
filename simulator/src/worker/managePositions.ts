import { LAMPORTS_PER_SOL } from "@solanahunter/shared";
import type { Position } from "@solanahunter/shared";
import { FILL_DELAY_MAX_MS, FILL_DELAY_MIN_MS } from "../config.js";
import {
  closePosition,
  getCurrentBalance,
  getEntryFeeSol,
  getLatestSnapshot,
  getOpenPositions,
  getParameters,
  hasPartialExit,
  insertLedgerEntry,
  refreshDailyPnlForPosition,
  isTradingEnabled,
  setTradingEnabled,
  sumLedgerFlow,
} from "../db.js";
import { tokenToSolQuote } from "../jupiter.js";
import { getPumpSellQuote } from "../pump.js";
import { computeFees, computePnl, computePricePerRawUnit, deriveTokensReceived, tokenPortion } from "../rules/fill.js";
import { checkDrawdownBreach, checkLiquidityDrop, checkStopLoss, checkTakeProfit, checkTimeStop } from "../rules/exitConditions.js";

function randomDelayMs(): number {
  return FILL_DELAY_MIN_MS + Math.random() * (FILL_DELAY_MAX_MS - FILL_DELAY_MIN_MS);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Peak equity in-memory -- reset kalau simulator di-restart (bukan dari histori
// penuh, karena tidak ada tabel snapshot equity di schema). Dianggap acceptable
// buat sistem private single-process; didokumentasikan di README.
let peakEquitySol: number | null = null;

export async function runManagePositionsTick(): Promise<void> {
  const params = await getParameters();
  const positions = await getOpenPositions();

  let unrealizedValueSol = 0;
  for (const position of positions) {
    try {
      unrealizedValueSol += await managePosition(position, params);
    } catch (err) {
      console.error(`[simulator] gagal cek posisi #${position.id}:`, err);
    }
  }

  await checkCircuitBreaker(unrealizedValueSol, params);
}

async function managePosition(position: Position, params: Record<string, number>): Promise<number> {
  const entryFeeSol = await getEntryFeeSol(position.id);
  const netSwapSolAtEntry = position.size_sol - entryFeeSol;
  const tokensReceived = position.entry_token_amount_raw
    ? BigInt(position.entry_token_amount_raw)
    : deriveTokensReceived(netSwapSolAtEntry, position.entry_price);
  if (tokensReceived <= 0n) return 0;

  const partialExited = await hasPartialExit(position.id);
  const remainingPct = partialExited ? 100 - params.take_profit_sell_pct : 100;
  const remainingTokens = tokenPortion(tokensReceived, remainingPct);
  if (remainingTokens <= 0n) return 0;

  const isPumpEarly = position.trigger_signal?.strategy === "pumpfun_early_buyer";
  let grossCurrentValueSol: number;
  let followingBuyerDetected = !isPumpEarly;
  if (isPumpEarly) {
    try {
      const pumpQuote = await getPumpSellQuote(position.token_mint, remainingTokens, extractVirtualImpact(position));
      grossCurrentValueSol = Number(pumpQuote.amountOut) / LAMPORTS_PER_SOL;
      const entryReserves = BigInt(String(position.trigger_signal?.entry_curve_quote_reserves ?? "0"));
      followingBuyerDetected = pumpQuote.virtualQuoteReserves > entryReserves;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("sudah complete")) throw error;
      const quote = await tokenToSolQuote(position.token_mint, remainingTokens, params.jupiter_slippage_bps);
      grossCurrentValueSol = Number(quote.outAmount) / LAMPORTS_PER_SOL;
      followingBuyerDetected = true;
    }
  } else {
    const quote = await tokenToSolQuote(position.token_mint, remainingTokens, params.jupiter_slippage_bps);
    grossCurrentValueSol = Number(quote.outAmount) / LAMPORTS_PER_SOL;
  }
  const estimatedExitFee = computeFees({
    baseFeeSol: params.base_fee_sol,
    priorityFeeSol: params.priority_fee_sol,
    platformFeePct: params.platform_fee_pct,
    grossSizeSol: grossCurrentValueSol,
  });
  const currentValueSol = Math.max(0, grossCurrentValueSol - estimatedExitFee);
  const costBasisSol = position.size_sol * (remainingPct / 100);

  const snapshot = await getLatestSnapshot(position.token_mint);
  const entryLiquidityUsd = extractEntryLiquidity(position.trigger_signal);

  const tpOnly = params.hyperbot_tp_only === 1;
  const isMomentum = position.trigger_signal?.strategy === "momentum_rider";
  const timeStop = isMomentum
    ? Date.now() - new Date(position.opened_at).getTime() >= params.momentum_timeout_seconds * 1000
    : tpOnly
    ? false
    : checkTimeStop({ openedAt: new Date(position.opened_at), now: new Date(), hoursLimit: params.time_stop_hours });
  const stopLoss = isMomentum
    ? checkStopLoss({ currentValueSol, costBasisSol, stopLossPct: params.momentum_stop_loss_pct })
    : tpOnly
    ? false
    : checkStopLoss({ currentValueSol, costBasisSol, stopLossPct: params.stop_loss_pct });
  const liquidityDrop = isMomentum || tpOnly
    ? false
    : checkLiquidityDrop({
        currentLiquidityUsd: snapshot?.liquidity_usd ?? null,
        entryLiquidityUsd,
        dropPct: params.liquidity_drop_stop_pct,
      });

  if (timeStop || stopLoss || liquidityDrop) {
    const reason = liquidityDrop
      ? "liquidity_drop"
      : stopLoss
        ? isMomentum ? "momentum_stop_loss" : "stop_loss"
        : isMomentum ? "momentum_timeout" : "time_stop";
    await executeFullClose(position, remainingTokens, params, reason);
    return 0;
  }

  const takeProfit = followingBuyerDetected && checkTakeProfit({
    currentValueSol,
    costBasisSol,
    triggerPct: isMomentum ? params.momentum_take_profit_pct : params.take_profit_trigger_pct,
    alreadyPartialExited: partialExited,
  });

  if (takeProfit) {
    if (params.take_profit_sell_pct >= 100) {
      await executeFullClose(position, remainingTokens, params, "take_profit");
      return 0;
    }
    await executePartialTakeProfit(position, tokensReceived, params);
    return currentValueSol * (1 - params.take_profit_sell_pct / 100);
  }

  return currentValueSol;
}

function extractEntryLiquidity(triggerSignal: Record<string, unknown> | null): number | null {
  const value = triggerSignal?.entry_liquidity_usd;
  return typeof value === "number" ? value : null;
}

async function executeFullClose(
  position: Position,
  remainingTokens: bigint,
  params: Record<string, number>,
  reason: string,
): Promise<void> {
  await sleep(randomDelayMs());
  const proceedsSol = await quoteSellProceeds(position, remainingTokens, params);
  const fee = computeFees({
    baseFeeSol: params.base_fee_sol,
    priorityFeeSol: params.priority_fee_sol,
    platformFeePct: params.platform_fee_pct,
    grossSizeSol: proceedsSol,
  });
  const netProceeds = proceedsSol - fee;

  await insertLedgerEntry({ type: "sell", amount_sol: proceedsSol, position_id: position.id });
  await insertLedgerEntry({ type: "fee", amount_sol: -fee, position_id: position.id });

  const totalFlow = await sumLedgerFlow(position.id);
  const { pnlSol, pnlPct } = computePnl({ totalLedgerFlowSol: totalFlow, sizeSol: position.size_sol });

  await closePosition({
    id: position.id,
    exit_price: computePricePerRawUnit(netProceeds, remainingTokens),
    pnl_sol: pnlSol,
    pnl_pct: pnlPct,
    close_reason: reason,
  });
  await refreshDailyPnlForPosition(position.id);

  console.log(
    `[simulator] TUTUP posisi #${position.id} ${position.token_mint} reason=${reason} ` +
      `pnl=${pnlSol.toFixed(4)} SOL (${pnlPct.toFixed(1)}%)`,
  );
}

async function executePartialTakeProfit(
  position: Position,
  tokensReceived: bigint,
  params: Record<string, number>,
): Promise<void> {
  await sleep(randomDelayMs());
  const sellTokens = tokenPortion(tokensReceived, params.take_profit_sell_pct);
  const proceedsSol = await quoteSellProceeds(position, sellTokens, params);
  const fee = computeFees({
    baseFeeSol: params.base_fee_sol,
    priorityFeeSol: params.priority_fee_sol,
    platformFeePct: params.platform_fee_pct,
    grossSizeSol: proceedsSol,
  });
  const netProceeds = proceedsSol - fee;

  await insertLedgerEntry({ type: "sell", amount_sol: proceedsSol, position_id: position.id });
  await insertLedgerEntry({ type: "fee", amount_sol: -fee, position_id: position.id });

  console.log(
    `[simulator] TAKE PROFIT PARSIAL posisi #${position.id} ${position.token_mint} ` +
      `jual ${params.take_profit_sell_pct}% proceeds=${netProceeds.toFixed(4)} SOL`,
  );
}

async function quoteSellProceeds(
  position: Position,
  tokens: bigint,
  params: Record<string, number>,
): Promise<number> {
  if (position.trigger_signal?.strategy === "pumpfun_early_buyer") {
    try {
      const quote = await getPumpSellQuote(position.token_mint, tokens, extractVirtualImpact(position));
      return Number(quote.amountOut) / LAMPORTS_PER_SOL;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("sudah complete")) throw error;
    }
  }
  const quote = await tokenToSolQuote(position.token_mint, tokens, params.jupiter_slippage_bps);
  return Number(quote.outAmount) / LAMPORTS_PER_SOL;
}

function extractVirtualImpact(position: Position): { quoteReserveDelta: bigint; tokenReserveDelta: bigint } | undefined {
  const quoteDelta = position.trigger_signal?.virtual_quote_reserve_delta;
  const tokenDelta = position.trigger_signal?.virtual_token_reserve_delta;
  if (typeof quoteDelta !== "string" || typeof tokenDelta !== "string") return undefined;
  return { quoteReserveDelta: BigInt(quoteDelta), tokenReserveDelta: BigInt(tokenDelta) };
}

// Equity = saldo kas realized + mark-to-market posisi terbuka (dihitung dari quote
// jual real-time yang SUDAH diambil di managePosition, bukan mark-to-market
// terpisah -- gratis, gak nambah RPC call).
async function checkCircuitBreaker(unrealizedValueSol: number, params: Record<string, number>): Promise<void> {
  const cashBalance = await getCurrentBalance();
  const equity = cashBalance + unrealizedValueSol;

  if (peakEquitySol === null || equity > peakEquitySol) {
    peakEquitySol = equity;
    return;
  }

  const breached = checkDrawdownBreach({
    equity,
    peakEquity: peakEquitySol,
    drawdownPausePct: params.drawdown_pause_pct,
  });

  if (breached && (await isTradingEnabled())) {
    await setTradingEnabled(false);
    console.error(
      `[simulator] CIRCUIT BREAKER aktif: equity ${equity.toFixed(4)} SOL turun dari peak ` +
        `${peakEquitySol.toFixed(4)} SOL >= ${params.drawdown_pause_pct}% -> trading_enabled=false`,
    );
  }
}
