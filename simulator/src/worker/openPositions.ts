import { LAMPORTS_PER_SOL } from "@solanahunter/shared";
import { FILL_DELAY_MAX_MS, FILL_DELAY_MIN_MS } from "../config.js";
import {
  countOpenPositionsByStrategy,
  countTodayLosses,
  getCurrentBalance,
  getLatestSnapshot,
  getMomentumCandidates,
  getWhaleCandidates,
  getParameters,
  insertLedgerEntry,
  isTradingEnabled,
  openPosition,
  markWhaleSignalOpened,
  type Candidate,
} from "../db.js";
import { solToTokenQuote, tokenToSolQuote } from "../jupiter.js";
import { getPumpBuyQuote, getPumpSellQuote } from "../pump.js";
import { computeFees, computePricePerRawUnit, computeRoundTripLossPct, computeVirtualBuyImpact } from "../rules/fill.js";

// Token yang belum punya route boleh dicoba lagi karena pool/Jupiter route sering
// muncul beberapa detik setelah discovery, tetapi beri cooldown agar API tidak dihantam.
const lastAttemptAt = new Map<string, number>();
const RETRY_COOLDOWN_MS = 15_000;

function randomDelayMs(): number {
  return FILL_DELAY_MIN_MS + Math.random() * (FILL_DELAY_MAX_MS - FILL_DELAY_MIN_MS);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runOpenPositionsTick(): Promise<void> {
  if (!(await isTradingEnabled())) return;

  const params = await getParameters();
  const whaleMode = params.whale_strategy_enabled === 1;
  if (!whaleMode && params.momentum_strategy_enabled !== 1) return;

  // Posisi warisan dari profil size lama tidak boleh memenuhi seluruh kapasitas
  // profil aktif. Mereka tetap dikelola sampai bisa dijual, tetapi slot entry baru
  // dihitung hanya untuk posisi dengan size minimal sebesar konfigurasi sekarang.
  const strategy = whaleMode ? "whale_follower" : "momentum_rider";
  const maxPositions = whaleMode ? params.max_concurrent_positions : params.momentum_max_positions;
  if ((await countOpenPositionsByStrategy(strategy)) >= maxPositions) return;
  if ((await countTodayLosses()) >= params.daily_stop_loss_count) return;

  const candidates = whaleMode ? await getWhaleCandidates(params.whale_signal_max_age_seconds) : await getMomentumCandidates({
    minimumBuys: params.momentum_min_buys_5m,
    minimumBuySellRatio: params.momentum_min_buy_sell_ratio,
    minimumLiquidityUsd: params.momentum_min_liquidity_usd,
    minimumVolume5m: params.momentum_min_volume_5m,
    minimumPriceChangePct: params.momentum_min_price_change_5m_pct,
    maximumPriceChangePct: params.momentum_max_price_change_5m_pct,
    cooldownSeconds: params.momentum_reentry_cooldown_seconds,
  });

  for (const candidate of candidates) {
    if ((await countOpenPositionsByStrategy(strategy)) >= maxPositions) break;
    const previousAttempt = lastAttemptAt.get(candidate.token_mint) ?? 0;
    if (Date.now() - previousAttempt < RETRY_COOLDOWN_MS) continue;
    lastAttemptAt.set(candidate.token_mint, Date.now());
    try {
      await tryOpenPosition(candidate, params);
    } catch (err) {
      console.error(`[simulator] gagal buka posisi ${candidate.token_mint}:`, err);
    }
  }
}

async function tryOpenPosition(candidate: Candidate, params: Record<string, number>): Promise<void> {
  const balance = await getCurrentBalance();
  const grossSize = Math.min(balance, candidate.entry_strategy === "whale_follower" ? params.whale_paper_entry_sol : params.hyperbot_entry_sol);
  if (grossSize <= 0) return;
  const fees = computeFees({
    baseFeeSol: params.base_fee_sol,
    priorityFeeSol: params.priority_fee_sol,
    platformFeePct: params.platform_fee_pct,
    grossSizeSol: grossSize,
  });
  const netSwapSol = grossSize - fees;
  if (netSwapSol <= 0) return;

  // Delay eksekusi simulasi 2-5 detik SEBELUM ambil quote -- quote yang dipakai
  // buat entry_price adalah harga di T+delay, bukan di saat sinyal (lihat build-plan).
  await sleep(randomDelayMs());

  const snapshot = await getLatestSnapshot(candidate.token_mint);
  if (candidate.source === "pumpfun" && candidate.entry_strategy !== "momentum_rider") {
    try {
      await openPumpCurvePosition(candidate, params, grossSize, fees, netSwapSol, snapshot?.liquidity_usd ?? null);
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Fokus strategi ini adalah early curve. Token yang sudah graduate tidak
      // dibuka lagi melalui Jupiter karena itu bukan lagi entry awal.
      if (message.includes("sudah complete")) return;
      throw error;
    }
  }

  const quote = await solToTokenQuote(
    candidate.token_mint,
    BigInt(Math.round(netSwapSol * LAMPORTS_PER_SOL)),
    params.jupiter_slippage_bps,
  );
  if (quote.outAmount <= 0n) return;

  // Honeypot/sellability gate: jumlah token persis dari quote BUY harus punya
  // route SELL kembali ke SOL sekarang juga.
  const sellQuote = await tokenToSolQuote(
    candidate.token_mint,
    quote.outAmount,
    params.jupiter_slippage_bps,
  );
  if (sellQuote.outAmount <= 0n) return;

  const exitGrossSol = Number(sellQuote.outAmount) / LAMPORTS_PER_SOL;
  const exitFees = computeFees({
    baseFeeSol: params.base_fee_sol,
    priorityFeeSol: params.priority_fee_sol,
    platformFeePct: params.platform_fee_pct,
    grossSizeSol: exitGrossSol,
  });
  const roundTripNetSol = Math.max(0, exitGrossSol - exitFees);
  const roundTripLossPct = computeRoundTripLossPct({ spentSol: grossSize, sellReturnSol: roundTripNetSol });
  const maxImpactPct = Math.max(quote.priceImpactPct, sellQuote.priceImpactPct) * 100;
  const maxRoundTripLossPct = candidate.entry_strategy === "whale_follower"
    ? params.whale_max_roundtrip_loss_pct
    : candidate.entry_strategy === "momentum_rider" ? params.momentum_max_roundtrip_loss_pct : params.hyperbot_max_roundtrip_loss_pct;
  if (roundTripLossPct > maxRoundTripLossPct) return;
  if (maxImpactPct > params.hyperbot_max_price_impact_pct) return;

  const entryPrice = computePricePerRawUnit(netSwapSol, quote.outAmount);

  // priceImpactPct dari Jupiter adalah pecahan (0.0123 = 1.23%) -- disimpan sebagai
  // persen (1.23) di kolom simulated_slippage_pct biar konsisten dgn nama kolomnya.
  const slippagePct = quote.priceImpactPct * 100;

  const positionId = await openPosition({
    token_mint: candidate.token_mint,
    entry_price: entryPrice,
    entry_token_amount_raw: quote.outAmount.toString(),
    size_sol: grossSize,
    simulated_slippage_pct: slippagePct,
    trigger_signal: {
      strategy: candidate.entry_strategy ?? "hyperbot_roundtrip",
      venue: candidate.dex_id ?? "jupiter",
      buys_5m: candidate.buys_5m,
      sells_5m: candidate.sells_5m,
      volume_5m: candidate.volume_5m,
      price_change_5m: candidate.price_change_5m,
      buy_route_ok: true,
      sell_route_ok: true,
      roundtrip_loss_pct: roundTripLossPct,
      buy_expected_out_raw: quote.expectedOutAmount.toString(),
      buy_minimum_out_raw: quote.outAmount.toString(),
      buy_context_slot: quote.contextSlot,
      sell_expected_out_lamports: sellQuote.expectedOutAmount.toString(),
      sell_minimum_out_lamports: sellQuote.outAmount.toString(),
      sell_context_slot: sellQuote.contextSlot,
      slippage_bps: params.jupiter_slippage_bps,
      entry_liquidity_usd: snapshot?.liquidity_usd ?? candidate.liquidity_usd,
      whale_signal_id: candidate.whale_signal_id,
      whale_entity_id: candidate.whale_entity_id,
      whale_wallet_address: candidate.whale_wallet_address,
    },
    score_at_entry: 0,
  });

  await insertLedgerEntry({ type: "buy", amount_sol: -netSwapSol, position_id: positionId });
  await insertLedgerEntry({ type: "fee", amount_sol: -fees, position_id: positionId });

  console.log(
    `[simulator] BUKA posisi #${positionId} ${candidate.token_mint} size=${grossSize.toFixed(4)} SOL ` +
      `roundtrip=${roundTripLossPct.toFixed(2)}% impact=${maxImpactPct.toFixed(2)}%`,
  );
}

async function openPumpCurvePosition(
  candidate: Candidate,
  params: Record<string, number>,
  grossSize: number,
  fees: number,
  netSwapSol: number,
  entryLiquidityUsd: number | null,
): Promise<void> {
  const buyQuote = await getPumpBuyQuote(
    candidate.token_mint,
    BigInt(Math.round(netSwapSol * LAMPORTS_PER_SOL)),
  );
  if (buyQuote.amountOut <= 0n) return;

  // Sellability dibuktikan langsung dengan state dan fee resmi bonding curve.
  const virtualImpact = computeVirtualBuyImpact({
    virtualTokenReserves: buyQuote.virtualTokenReserves,
    virtualQuoteReserves: buyQuote.virtualQuoteReserves,
    tokensReceived: buyQuote.amountOut,
  });
  const sellQuote = await getPumpSellQuote(candidate.token_mint, buyQuote.amountOut, virtualImpact);
  if (sellQuote.amountOut <= 0n) return;
  const exitGrossSol = Number(sellQuote.amountOut) / LAMPORTS_PER_SOL;
  const exitNetworkFee = computeFees({
    baseFeeSol: params.base_fee_sol,
    priorityFeeSol: params.priority_fee_sol,
    platformFeePct: params.platform_fee_pct,
    grossSizeSol: exitGrossSol,
  });
  const roundTripNetSol = Math.max(0, exitGrossSol - exitNetworkFee);
  const roundTripLossPct = computeRoundTripLossPct({ spentSol: grossSize, sellReturnSol: roundTripNetSol });
  if (roundTripLossPct > params.hyperbot_max_roundtrip_loss_pct) return;

  const positionId = await openPosition({
    token_mint: candidate.token_mint,
    entry_price: computePricePerRawUnit(netSwapSol, buyQuote.amountOut),
    entry_token_amount_raw: buyQuote.amountOut.toString(),
    size_sol: grossSize,
    simulated_slippage_pct: null,
    trigger_signal: {
      strategy: "pumpfun_early_buyer",
      venue: "pump_bonding_curve",
      buy_route_ok: true,
      sell_route_ok: true,
      roundtrip_loss_pct: roundTripLossPct,
      entry_curve_quote_reserves: buyQuote.virtualQuoteReserves.toString(),
      entry_curve_token_reserves: buyQuote.virtualTokenReserves.toString(),
      virtual_quote_reserve_delta: virtualImpact.quoteReserveDelta.toString(),
      virtual_token_reserve_delta: buyQuote.amountOut.toString(),
      entry_liquidity_usd: entryLiquidityUsd,
    },
    score_at_entry: candidate.whale_signal_score ?? 0,
  });

  if (candidate.whale_signal_id) await markWhaleSignalOpened(candidate.whale_signal_id, positionId);
  await insertLedgerEntry({ type: "buy", amount_sol: -netSwapSol, position_id: positionId });
  await insertLedgerEntry({ type: "fee", amount_sol: -fees, position_id: positionId });
  console.log(
    `[simulator] BUKA EARLY posisi #${positionId} ${candidate.token_mint} size=${grossSize.toFixed(4)} SOL ` +
      `roundtrip=${roundTripLossPct.toFixed(2)}% venue=pump-curve`,
  );
}
