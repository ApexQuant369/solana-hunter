// Stage 4 local-only, deterministic benchmark (TASK step 17). Feeds a synthetic
// burst of fixture events through: cheap broad-filter (inlined here, identical
// substring-match logic to collector/src/helius/dexRegistry.ts
// looksLikeCandidateSwap -- duplicated only because collector and a1-engine are
// separate TS project roots with disjoint rootDir, not because the logic
// differs) -> stubbed parser (no real RPC, canned result) -> Stage 1's REAL
// normalize + dedupe (normalizeSwapEvent/SwapDedupeCache, imported as-is, not
// reimplemented). No real network, no real Postgres. Run manually:
// `npx tsx src/adapters/benchmark.local.ts` from a1-engine/. Not part of
// `npm test` (manual perf probe, not a correctness test). Numbers below are
// NOT a claim about real Solana/Helius production throughput.

import { normalizeSwapEvent } from "./normalize.js";
import { SwapDedupeCache } from "./dedupe.js";
import { enrichSwapEvent } from "./enrich.js";
import { SolUsdCache, type SolUsdProvider } from "./solUsd.js";

// Stage 5B extension: half the fixtures are now PumpSwap-shaped (isolated SOL
// quoteAmount, exercising the new tier-2 SOL/USD tradeUsd path in enrich.ts)
// instead of the generic (non-isolated) shape used for the rest. No real RPC
// parsing is benchmarked here (that's collector-side, network-bound, and
// already covered by rpc.test.ts's synthetic fixtures) -- this measures the
// a1-engine hot-path cost (normalize -> dedupe -> enrich) which is what
// actually runs once per event regardless of which DEX produced it.
let externalHttpCallsFromHotPath = 0;
const stubSolUsdProvider: SolUsdProvider = {
  async getLatest() {
    externalHttpCallsFromHotPath += 1; // this stub stands in for the DB read; a real DexScreener call happens only in the separate ~10s collector poll, never here
    return { priceUsd: 150, observedAtMs: Date.now(), source: "sol_usd_snapshots" };
  },
};

const SWAP_MARKERS = ["Instruction: Buy", "Instruction: Sell"];
function looksLikeCandidateSwap(logs: string[]): boolean {
  return logs.some((line) => SWAP_MARKERS.some((marker) => line.includes(marker)));
}

const NATIVE_SOL_MINT = "So11111111111111111111111111111111111111112";
const TOKEN_MINT = "9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E";
const N = 50_000;
const DUPLICATE_EVERY = 10;

// Base58 signature-shaped string, fixed prefix + a suffix encoded in a
// BASE58-SAFE alphabet (normalizeSwapEvent's SIGNATURE_PATTERN excludes
// 0/O/I/l), padded so every generated value stays within the real 64-90 char
// signature length bound (see adapters/normalize.ts).
const BASE58_SAFE_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function toBase58Safe(n: number): string {
  let out = "";
  let v = n + 1; // avoid an empty string for n=0
  while (v > 0) {
    out = BASE58_SAFE_ALPHABET[v % BASE58_SAFE_ALPHABET.length] + out;
    v = Math.floor(v / BASE58_SAFE_ALPHABET.length);
  }
  return out;
}
function fixtureSignature(i: number): string {
  const suffix = toBase58Safe(i).padStart(8, "2");
  return `5j7s6NiJS3JAkvgkoc18WVAsiSaci2pxB2A6ueCJP4tprA2TFg9wSyTLeYouxPBJEMzJinENTkpA${suffix}`;
}

async function main(): Promise<void> {
  const dedupe = new SwapDedupeCache({ ttlMs: 60_000, maxEntries: 20_000 });
  const solUsd = new SolUsdCache(stubSolUsdProvider, 3_000); // same TTL as config.ts solUsdCacheTtlMs default

  let candidateEvents = 0;
  let ignoredEvents = 0;
  let parsedSwaps = 0;
  let normalized = 0;
  let enriched = 0;
  let duplicates = 0;

  const t0 = Date.now();

  for (let i = 0; i < N; i++) {
    const isCandidateLog = i % 4 !== 0; // 75% look like swaps, 25% clearly aren't
    const logs = isCandidateLog ? ["Program log: Instruction: Buy"] : ["Program log: Instruction: Create"];

    if (!looksLikeCandidateSwap(logs)) {
      ignoredEvents += 1;
      continue;
    }
    candidateEvents += 1;

    const useDuplicateSignature = i % DUPLICATE_EVERY === 0 && i > 0;
    const signature = useDuplicateSignature ? fixtureSignature(i - 1) : fixtureSignature(i);
    parsedSwaps += 1;

    const isPumpSwapShaped = i % 2 === 0;
    const raw = {
      signature,
      slot: i,
      blockTime: new Date().toISOString(),
      inputMint: NATIVE_SOL_MINT,
      outputMint: TOKEN_MINT,
      inputAmount: 1.23,
      outputAmount: 45678,
      quoteAmountIsolated: isPumpSwapShaped,
    };

    const result = normalizeSwapEvent(raw, { source: "benchmark" });
    if (!result.event) continue;

    if (dedupe.seen(result.event.signature)) {
      duplicates += 1;
      continue;
    }
    normalized += 1;

    const solUsdRef = await solUsd.get(Date.now());
    const e = enrichSwapEvent(result.event, null, {
      maxMarketStateAgeMs: 5_000,
      solUsd: solUsdRef,
      maxSolUsdAgeMs: 25_000,
    });
    if (e.tradeUsd !== undefined) enriched += 1;
  }

  const elapsedMs = Date.now() - t0;

  console.log(
    JSON.stringify(
      {
        eventCount: N,
        candidateEvents,
        ignoredEvents,
        parsedSwaps,
        normalized,
        enriched,
        duplicates,
        dropped: 0,
        externalHttpCallsFromHotPath, // SolUsdCache-coalesced reads, should be << eventCount
        elapsedMs,
        eventsPerSec: elapsedMs > 0 ? Math.round((N / elapsedMs) * 1000) : null,
        disclaimer:
          "Local pipeline-only measurement over synthetic fixtures (broad-filter -> stubbed parser -> normalize -> dedupe). Does NOT represent real Solana/Helius production throughput.",
      },
      null,
      2,
    ),
  );
}

void main();

