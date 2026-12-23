// Entry point /engine. worker/ = consumer queue + I/O (baca snapshot baru, tulis
// filter_results). rules/ = fungsi murni hard filter & scoring, tanpa I/O.

import { EVALUATE_CONCURRENCY, EVALUATE_POLL_INTERVAL_MS } from "../config.js";
import { getParameters, getTokensNeedingEvaluation } from "../db.js";
import { evaluateToken } from "./evaluate.js";
import { processWhaleSignals } from "../intelligence/processSignals.js";
import { runWalletDiscovery } from "../intelligence/discoveryAgent.js";

async function processWithConcurrency(mints: string[], params: Record<string, number>, concurrency: number): Promise<void> {
  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < mints.length) {
      const mint = mints[cursor++];
      try {
        await evaluateToken(mint, params);
      } catch (err) {
        console.error(`[engine] gagal evaluasi ${mint}:`, err);
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
}

async function tick(): Promise<void> {
  try {
    const params = await getParameters();
    await processWhaleSignals();
    await runWalletDiscovery(params);
    if (params.legacy_token_scoring_enabled !== 1) return;
    const mints = await getTokensNeedingEvaluation();
    if (mints.length === 0) return;
    console.log(`[engine] mengevaluasi ${mints.length} token...`);
    await processWithConcurrency(mints, params, EVALUATE_CONCURRENCY);
  } catch (err) {
    console.error("[engine] tick gagal:", err);
  }
}

console.log("[engine] worker starting (hard filter + scoring, deterministik)");
void tick();
setInterval(() => void tick(), EVALUATE_POLL_INTERVAL_MS);
