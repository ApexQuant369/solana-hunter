import {
  getDeployerPastTokens,
  getLatestSnapshot,
  getSmartWalletBuys,
  getSnapshotHistory,
  getTokenByMint,
  insertFilterResult,
} from "../db.js";
import { getEarlyBuyers, getTopHolderWallets, isWalletFresh } from "../rpc.js";
import {
  checkAuthoritiesRevoked,
  checkBundling,
  checkLiquidity,
  checkLpStatus,
  checkMinAge,
  checkSerialDeployer,
  checkTop10Holder,
  type RuleResult,
} from "../rules/hardFilter.js";
import {
  scoreHolderAgeDistribution,
  scoreHolderGrowth,
  scoreSmartWalletInflow,
  scoreSocial,
  scoreVolumeLiquidityRatio,
  totalScore,
  type ScoreBreakdown,
} from "../rules/scoring.js";

// Satu token, satu evaluasi: jalankan hard filter rule 1-7 berurutan (short-circuit
// di rule pertama yang gagal, sesuai urutan termurah->termahal di build-plan), lalu
// scoring kalau semuanya lolos. Tulis 1 baris filter_results di akhir.
export async function evaluateToken(mintAddress: string, params: Record<string, number>): Promise<void> {
  const token = await getTokenByMint(mintAddress);
  const snapshot = await getLatestSnapshot(mintAddress);
  if (!token || !snapshot) return;

  const now = new Date();

  const rule1 = checkMinAge({
    firstSeenAt: new Date(token.first_seen_at),
    now,
    minAgeMinutes: params.min_token_age_minutes,
  });
  if (!rule1.passed) return writeReject(mintAddress, rule1.reason);

  const rule2 = checkAuthoritiesRevoked({
    mintAuthorityRevoked: token.mint_authority_revoked,
    freezeAuthorityRevoked: token.freeze_authority_revoked,
  });
  if (!rule2.passed) return writeReject(mintAddress, rule2.reason);

  const rule3 = checkLpStatus({ lpStatus: token.lp_status });
  if (!rule3.passed) return writeReject(mintAddress, rule3.reason);

  const rule4 = checkLiquidity({
    liquidityUsd: snapshot.liquidity_usd,
    minLiquidityUsd: params.min_liquidity_usd,
  });
  if (!rule4.passed) return writeReject(mintAddress, rule4.reason);

  const rule5 = checkTop10Holder({
    top10HolderPct: snapshot.top10_holder_pct,
    maxTop10HolderPct: params.max_top10_holder_pct,
  });
  if (!rule5.passed) return writeReject(mintAddress, rule5.reason);

  const rule6 = await evaluateSerialDeployer(token, params);
  if (!rule6.passed) return writeReject(mintAddress, rule6.reason);

  const rule7 = await evaluateBundling(mintAddress, params);
  if (!rule7.passed) return writeReject(mintAddress, rule7.reason);

  const breakdown = await computeScore(mintAddress, snapshot, params, now);
  await insertFilterResult({
    token_mint: mintAddress,
    passed_hard_filter: true,
    reject_reason: null,
    score: totalScore(breakdown),
    score_breakdown: breakdown,
  });
}

async function evaluateSerialDeployer(
  token: NonNullable<Awaited<ReturnType<typeof getTokenByMint>>>,
  params: Record<string, number>,
): Promise<RuleResult> {
  if (!token.deployer_address || !token.created_at) return { passed: true };

  const pastTokens = await getDeployerPastTokens(token.deployer_address, token.created_at, token.mint_address);
  const deadPastTokenCount = pastTokens.filter(
    (t) => (t.latest_liquidity_usd ?? 0) < params.serial_deployer_dead_liquidity_usd,
  ).length;

  return checkSerialDeployer({
    pastTokenCount: pastTokens.length,
    deadPastTokenCount,
    minDeadTokens: params.serial_deployer_min_dead_tokens,
  });
}

async function evaluateBundling(mintAddress: string, params: Record<string, number>): Promise<RuleResult> {
  const early = await getEarlyBuyers(mintAddress);

  let freshBuyerCount = 0;
  for (const wallet of early.uniqueBuyerWallets) {
    if (await isWalletFresh(wallet, params.bundling_fresh_wallet_max_age_hours)) {
      freshBuyerCount++;
    }
  }

  return checkBundling({
    determinable: early.determinable,
    freshBuyerCount,
    maxFreshWallets: params.bundling_max_fresh_wallets,
  });
}

async function computeScore(
  mintAddress: string,
  snapshot: NonNullable<Awaited<ReturnType<typeof getLatestSnapshot>>>,
  params: Record<string, number>,
  now: Date,
): Promise<ScoreBreakdown> {
  const windowStart = new Date(now.getTime() - params.smart_wallet_window_minutes * 60_000).toISOString();
  const buys = await getSmartWalletBuys(mintAddress, windowStart);
  const buysByWallet = new Map<string, number>();
  for (const buy of buys) {
    buysByWallet.set(buy.wallet_address, (buysByWallet.get(buy.wallet_address) ?? 0) + buy.amount_sol);
  }

  const history = await getSnapshotHistory(mintAddress, 10);
  const holderCounts = history.map((s) => s.holder_count).filter((h): h is number => h !== null);

  const holderWallets = await getTopHolderWallets(mintAddress, params.holder_age_sample_size);
  const isOlderThanThreshold: boolean[] = [];
  for (const wallet of holderWallets) {
    const fresh = await isWalletFresh(wallet, params.holder_age_min_days * 24);
    isOlderThanThreshold.push(!fresh);
  }

  return {
    smart_wallet_inflow: scoreSmartWalletInflow({
      buysByWallet,
      dustBuyFactor: params.smart_wallet_dust_buy_factor,
      saturation: params.smart_wallet_inflow_saturation,
      weight: params.weight_smart_wallet_inflow,
    }),
    holder_growth: scoreHolderGrowth({
      holderCounts,
      gradualMaxRatio: params.holder_growth_gradual_max_ratio,
      spikeThreshold: params.holder_growth_spike_threshold,
      weight: params.weight_holder_growth,
    }),
    volume_liquidity_ratio: scoreVolumeLiquidityRatio({
      volume1h: snapshot.volume_1h,
      liquidityUsd: snapshot.liquidity_usd,
      idealMin: params.volume_liquidity_ratio_ideal_min,
      idealMax: params.volume_liquidity_ratio_ideal_max,
      weight: params.weight_volume_liquidity_ratio,
    }),
    social: scoreSocial(),
    holder_age_distribution: scoreHolderAgeDistribution({
      isOlderThanThreshold,
      weight: params.weight_holder_age_distribution,
    }),
  };
}

async function writeReject(mintAddress: string, reason?: string): Promise<void> {
  await insertFilterResult({
    token_mint: mintAddress,
    passed_hard_filter: false,
    reject_reason: reason ?? "unknown",
    score: null,
    score_breakdown: null,
  });
}
