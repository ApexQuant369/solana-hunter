import { describe, expect, it } from "vitest";
import { NATIVE_SOL_MINT } from "@solanahunter/shared";
import { classifySwapSide } from "./classify.js";
import { USDC_MINT, USDT_MINT } from "./quoteAssets.js";
import { normalizeSwapEvent } from "./normalize.js";
import { SwapDedupeCache } from "./dedupe.js";
import { LiveFeedProcessor } from "./liveFeed.js";
import { fromCollectorWalletTrade } from "./collectorMapping.js";
import { toA1IncomingTrade } from "./engineInput.js";
import type { RawSwapEvent } from "./types.js";

const TOKEN_MINT = "9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E";
const TOKEN_MINT_B = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const SIG_A = "5j7s6NiJS3JAkvgkoc18WVAsiSaci2pxB2A6ueCJP4tprA2TFg9wSyTLeYouxPBJEMzJinENTkpA52YStRW5Dia7";
const SIG_B =
  "4vQ8xR2tY6bN9cJ5mK3sW7hD1pF2gA5eC8uT4rZ6yX3nM9kS2vB7hJ4wE6tP5rD3fG8aC2zY7uH4nJ5kS9mQ3vB6xR";

function makeRaw(overrides: Partial<RawSwapEvent> = {}): RawSwapEvent {
  return {
    signature: SIG_A,
    slot: 123456,
    blockTime: "2026-09-15T00:00:00.000Z",
    inputMint: NATIVE_SOL_MINT,
    outputMint: TOKEN_MINT,
    inputAmount: 1.5,
    outputAmount: 1000,
    ...overrides,
  };
}

describe("classifySwapSide", () => {
  it("SOL->TOKEN => BUY", () => {
    const r = classifySwapSide(NATIVE_SOL_MINT, 1, TOKEN_MINT, 100);
    expect(r).toEqual({ side: "BUY", tokenMint: TOKEN_MINT, quoteMint: NATIVE_SOL_MINT, baseAmount: 100, quoteAmount: 1 });
  });

  it("wSOL->TOKEN => BUY (wSOL is the same NATIVE_SOL_MINT constant)", () => {
    const r = classifySwapSide(NATIVE_SOL_MINT, 2, TOKEN_MINT, 200);
    expect(r?.side).toBe("BUY");
  });

  it("USDC->TOKEN => BUY", () => {
    const r = classifySwapSide(USDC_MINT, 50, TOKEN_MINT, 100);
    expect(r?.side).toBe("BUY");
  });

  it("USDT->TOKEN => BUY", () => {
    const r = classifySwapSide(USDT_MINT, 50, TOKEN_MINT, 100);
    expect(r?.side).toBe("BUY");
  });

  it("TOKEN->SOL => SELL", () => {
    const r = classifySwapSide(TOKEN_MINT, 100, NATIVE_SOL_MINT, 1);
    expect(r).toEqual({ side: "SELL", tokenMint: TOKEN_MINT, quoteMint: NATIVE_SOL_MINT, baseAmount: 100, quoteAmount: 1 });
  });

  it("TOKEN->wSOL => SELL", () => {
    const r = classifySwapSide(TOKEN_MINT, 100, NATIVE_SOL_MINT, 1);
    expect(r?.side).toBe("SELL");
  });

  it("TOKEN->USDC => SELL", () => {
    const r = classifySwapSide(TOKEN_MINT, 100, USDC_MINT, 50);
    expect(r?.side).toBe("SELL");
  });

  it("TOKEN->USDT => SELL", () => {
    const r = classifySwapSide(TOKEN_MINT, 100, USDT_MINT, 50);
    expect(r?.side).toBe("SELL");
  });

  it("TOKEN_A->TOKEN_B ambiguous => null", () => {
    const r = classifySwapSide(TOKEN_MINT, 100, TOKEN_MINT_B, 50);
    expect(r).toBeNull();
  });

  it("quote->quote (USDC->USDT) ambiguous => null", () => {
    const r = classifySwapSide(USDC_MINT, 100, USDT_MINT, 100);
    expect(r).toBeNull();
  });
});

describe("normalizeSwapEvent", () => {
  it("normalizes a valid SOL->TOKEN swap", () => {
    const { event, reason } = normalizeSwapEvent(makeRaw(), { source: "test" });
    expect(reason).toBeUndefined();
    expect(event).toMatchObject({
      signature: SIG_A,
      slot: 123456,
      tokenMint: TOKEN_MINT,
      quoteMint: NATIVE_SOL_MINT,
      side: "BUY",
      baseAmount: 1000,
      quoteAmount: 1.5,
      source: "test",
    });
    expect(event?.tradeUsd).toBeUndefined();
    expect(event?.price).toBeUndefined();
    expect(event?.poolLiquidityUsd).toBeUndefined();
  });

  it("malformed event (null) => ignored", () => {
    const { event, reason } = normalizeSwapEvent(null, { source: "test" });
    expect(event).toBeNull();
    expect(reason).toBe("MALFORMED");
  });

  it("non-swap transaction (same input/output mint) => ignored", () => {
    const { event, reason } = normalizeSwapEvent(makeRaw({ outputMint: NATIVE_SOL_MINT }), { source: "test" });
    expect(event).toBeNull();
    expect(reason).toBe("NOT_A_SWAP");
  });

  it("missing signature => ignored", () => {
    const { event, reason } = normalizeSwapEvent(makeRaw({ signature: undefined }), { source: "test" });
    expect(event).toBeNull();
    expect(reason).toBe("MISSING_SIGNATURE");
  });

  it("invalid amount (negative/zero) => ignored", () => {
    const { event, reason } = normalizeSwapEvent(makeRaw({ inputAmount: -5 }), { source: "test" });
    expect(event).toBeNull();
    expect(reason).toBe("INVALID_AMOUNT");
  });

  it("NaN/Infinity amount => ignored", () => {
    const nanResult = normalizeSwapEvent(makeRaw({ inputAmount: NaN }), { source: "test" });
    expect(nanResult.event).toBeNull();
    expect(nanResult.reason).toBe("NON_FINITE_AMOUNT");

    const infResult = normalizeSwapEvent(makeRaw({ outputAmount: Infinity }), { source: "test" });
    expect(infResult.event).toBeNull();
    expect(infResult.reason).toBe("NON_FINITE_AMOUNT");
  });

  it("ambiguous token-token swap => ignored safely", () => {
    const { event, reason } = normalizeSwapEvent(
      makeRaw({ inputMint: TOKEN_MINT, outputMint: TOKEN_MINT_B, inputAmount: 100, outputAmount: 50 }),
      { source: "test" },
    );
    expect(event).toBeNull();
    expect(reason).toBe("AMBIGUOUS_QUOTE");
  });

  it("invalid mint format => ignored", () => {
    const { event, reason } = normalizeSwapEvent(makeRaw({ outputMint: "not-a-valid-mint" }), { source: "test" });
    expect(event).toBeNull();
    expect(reason).toBe("INVALID_MINT");
  });
});

describe("SwapDedupeCache", () => {
  it("duplicate signature is processed once", () => {
    const cache = new SwapDedupeCache({ ttlMs: 10_000, maxEntries: 100 });
    expect(cache.seen(SIG_A, 0)).toBe(false);
    expect(cache.seen(SIG_A, 100)).toBe(true);
  });

  it("duplicate after TTL expiry is eligible again", () => {
    const cache = new SwapDedupeCache({ ttlMs: 1_000, maxEntries: 100 });
    expect(cache.seen(SIG_A, 0)).toBe(false);
    expect(cache.seen(SIG_A, 500)).toBe(true);
    expect(cache.seen(SIG_A, 1_500)).toBe(false); // TTL sudah lewat
  });

  it("dedupe cache stays bounded at max size", () => {
    const cache = new SwapDedupeCache({ ttlMs: 1_000_000, maxEntries: 5 });
    for (let i = 0; i < 50; i += 1) {
      cache.seen(`sig-${i}`, 0);
    }
    expect(cache.size()).toBeLessThanOrEqual(5);
  });
});

describe("LiveFeedProcessor (normalize + dedupe + counters)", () => {
  it("processes a real-shaped collector event once, drops the duplicate, and counts correctly", () => {
    const processor = new LiveFeedProcessor(new SwapDedupeCache({ ttlMs: 10_000, maxEntries: 1000 }));

    const raw = makeRaw();
    const first = processor.process(raw, { source: "collector-wallet", nowMs: 0 });
    expect(first.event).not.toBeNull();

    const duplicate = processor.process(raw, { source: "collector-wallet", nowMs: 100 });
    expect(duplicate.event).toBeNull();
    expect(duplicate.reason).toBe("DUPLICATE");

    const malformed = processor.process({ signature: undefined } as RawSwapEvent, { source: "collector-wallet", nowMs: 200 });
    expect(malformed.event).toBeNull();

    const counters = processor.getCounters();
    expect(counters.received).toBe(3);
    expect(counters.normalized).toBe(1);
    expect(counters.ignored).toBe(2);
    expect(counters.duplicatesDropped).toBe(1);
  });
});

describe("fromCollectorWalletTrade (real collector shape mapping)", () => {
  it("maps a buy WalletTradeDetails-shaped object to RawSwapEvent correctly", () => {
    const raw = fromCollectorWalletTrade(
      { side: "buy", tokenMint: TOKEN_MINT, amountSol: 2, amountToken: 500, blockTime: "2026-09-15T00:00:00.000Z" },
      SIG_B,
    );
    const { event } = normalizeSwapEvent(raw, { source: "collector-wallet" });
    expect(event?.side).toBe("BUY");
    expect(event?.tokenMint).toBe(TOKEN_MINT);
    expect(event?.quoteMint).toBe(NATIVE_SOL_MINT);
    expect(event?.baseAmount).toBe(500);
    expect(event?.quoteAmount).toBe(2);
    // slot tidak disediakan LogsNotification hari ini -- lihat collectorMapping.ts
    expect(event?.slot).toBe(-1);
  });

  it("maps a sell WalletTradeDetails-shaped object to RawSwapEvent correctly", () => {
    const raw = fromCollectorWalletTrade(
      { side: "sell", tokenMint: TOKEN_MINT, amountSol: 1, amountToken: 300, blockTime: null },
      SIG_B,
    );
    const { event } = normalizeSwapEvent(raw, { source: "collector-wallet" });
    expect(event?.side).toBe("SELL");
    expect(event?.quoteMint).toBe(NATIVE_SOL_MINT);
  });
});

describe("toA1IncomingTrade (A1 engine integration contract)", () => {
  it("maps a normalized event with full enrichment to a valid A1-compatible IncomingTrade", () => {
    const { event } = normalizeSwapEvent(
      makeRaw({ tradeUsd: 2500, priceUsd: 0.001, liquidityUsd: 20000 }),
      { source: "test" },
    );
    expect(event).not.toBeNull();
    const result = toA1IncomingTrade(event!);
    expect(result.ok).toBe(true);
    expect(result.missing).toEqual([]);
    expect(result.trade).toEqual({
      mintAddress: TOKEN_MINT,
      side: "buy",
      tradeUsd: 2500,
      timestampMs: event!.observedAt,
    });
  });

  it("reports missing enrichment data explicitly instead of fabricating it", () => {
    const { event } = normalizeSwapEvent(makeRaw(), { source: "test" }); // no tradeUsd/priceUsd/liquidityUsd
    expect(event).not.toBeNull();
    const result = toA1IncomingTrade(event!);
    expect(result.ok).toBe(false);
    expect(result.trade).toBeUndefined();
    expect(result.missing).toEqual(
      expect.arrayContaining(["MISSING_TRADE_USD", "MISSING_PRICE", "MISSING_LIQUIDITY"]),
    );
  });
});
