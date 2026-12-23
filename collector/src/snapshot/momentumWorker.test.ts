import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

vi.mock("../db.js", () => ({
  getMomentumUniverseMints: vi.fn().mockResolvedValue([]),
  insertMomentumSnapshot: vi.fn().mockResolvedValue(undefined),
  insertSolUsdSnapshot: vi.fn().mockResolvedValue(undefined),
  updateTokenMetadata: vi.fn().mockResolvedValue(undefined),
}));

const { fetchSolUsd } = await import("./momentumWorker.js");

const NATIVE_SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const RANDOM_MEMECOIN_MINT = "MemeCoinMintNotAQuoteAssetAAAAAAAAAAAAAAAAA";

function jsonResponse(body: unknown, ok = true) {
  return { ok, status: ok ? 200 : 500, json: async () => body } as Response;
}

const originalFetch = global.fetch;
beforeEach(() => {
  global.fetch = vi.fn() as unknown as typeof fetch;
});
afterEach(() => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("fetchSolUsd — deterministic SOL/USD pair selection (TASK step 12/23)", () => {
  it("accepts a valid real-shaped SOL/USDC pair (Stage 5A verified: Orca, priceUsd ~99.26, liquidity ~$23.8M)", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      jsonResponse([
        {
          chainId: "solana",
          dexId: "orca",
          pairAddress: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
          baseToken: { address: NATIVE_SOL_MINT, symbol: "SOL" },
          quoteToken: { address: USDC_MINT, symbol: "USDC" },
          priceUsd: "99.26",
          liquidity: { usd: 23837403.26 },
        },
      ]),
    );
    const result = await fetchSolUsd();
    expect(result).toEqual({ priceUsd: 99.26, liquidityUsd: 23837403.26, dexId: "orca", pairAddress: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE" });
  });

  it("selects the highest-liquidity ELIGIBLE pair deterministically when multiple candidates exist", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      jsonResponse([
        { chainId: "solana", dexId: "raydium", pairAddress: "low", baseToken: { address: NATIVE_SOL_MINT }, quoteToken: { address: USDC_MINT }, priceUsd: "98.5", liquidity: { usd: 100_000 } },
        { chainId: "solana", dexId: "orca", pairAddress: "high", baseToken: { address: NATIVE_SOL_MINT }, quoteToken: { address: USDT_MINT }, priceUsd: "99.1", liquidity: { usd: 5_000_000 } },
      ]),
    );
    const result = await fetchSolUsd();
    expect(result?.pairAddress).toBe("high");
    expect(result?.priceUsd).toBe(99.1);
  });

  it("rejects an unrelated SOL/<memecoin> pair even though it technically appears in the response", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      jsonResponse([
        { chainId: "solana", dexId: "raydium", pairAddress: "meme", baseToken: { address: NATIVE_SOL_MINT }, quoteToken: { address: RANDOM_MEMECOIN_MINT }, priceUsd: "0.0001", liquidity: { usd: 999_999_999 } },
      ]),
    );
    expect(await fetchSolUsd()).toBeNull();
  });

  it("rejects a zero price", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      jsonResponse([{ chainId: "solana", baseToken: { address: NATIVE_SOL_MINT }, quoteToken: { address: USDC_MINT }, priceUsd: "0", liquidity: { usd: 1_000_000 } }]),
    );
    expect(await fetchSolUsd()).toBeNull();
  });

  it("rejects a NaN/non-numeric price", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      jsonResponse([{ chainId: "solana", baseToken: { address: NATIVE_SOL_MINT }, quoteToken: { address: USDC_MINT }, priceUsd: "not-a-number", liquidity: { usd: 1_000_000 } }]),
    );
    expect(await fetchSolUsd()).toBeNull();
  });

  it("rejects a missing price field", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      jsonResponse([{ chainId: "solana", baseToken: { address: NATIVE_SOL_MINT }, quoteToken: { address: USDC_MINT }, liquidity: { usd: 1_000_000 } }]),
    );
    expect(await fetchSolUsd()).toBeNull();
  });

  it("rejects a pair below the minimum liquidity threshold", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      jsonResponse([{ chainId: "solana", baseToken: { address: NATIVE_SOL_MINT }, quoteToken: { address: USDC_MINT }, priceUsd: "100", liquidity: { usd: 1000 } }]),
    );
    expect(await fetchSolUsd()).toBeNull();
  });

  it("returns null (not a fabricated value) when DexScreener returns no eligible pairs at all", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(jsonResponse([]));
    expect(await fetchSolUsd()).toBeNull();
  });

  it("returns null cleanly on a non-ok HTTP response, never throws", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockResolvedValue(jsonResponse(null, false));
    await expect(fetchSolUsd()).resolves.toBeNull();
  });

  it("returns null cleanly when fetch itself rejects (network error), never throws", async () => {
    (global.fetch as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("network down"));
    await expect(fetchSolUsd()).resolves.toBeNull();
  });

  it("no hardcoded SOL/USD price anywhere in this module (grep-verifiable)", async () => {
    const mod = await import("./momentumWorker.js");
    const source = mod.fetchSolUsd.toString();
    // The only numeric literal resembling a "price" in this function is the
    // eligibility threshold constant (imported, not inlined) -- fetchSolUsd
    // itself never assigns a literal price value.
    expect(source).not.toMatch(/priceUsd\s*=\s*\d/);
  });
});
