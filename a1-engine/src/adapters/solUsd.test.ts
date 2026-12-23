import { describe, expect, it } from "vitest";
import { SolUsdCache, evaluateSolUsdFreshness, type SolUsdProvider, type SolUsdReference } from "./solUsd.js";

const NOW = 1_800_000_000_000;

function ref(overrides: Partial<SolUsdReference> = {}): SolUsdReference {
  return { priceUsd: 150, observedAtMs: NOW - 1_000, source: "sol_usd_snapshots", ...overrides };
}

describe("evaluateSolUsdFreshness — structured states (TASK step 13/23)", () => {
  it("OK for a fresh, valid reference", () => {
    const state = evaluateSolUsdFreshness(ref(), NOW, 25_000);
    expect(state.status).toBe("OK");
  });

  it("MISSING_SOL_USD_REFERENCE when there is no reference at all", () => {
    expect(evaluateSolUsdFreshness(null, NOW, 25_000)).toEqual({ status: "MISSING_SOL_USD_REFERENCE" });
  });

  it("STALE_SOL_USD_REFERENCE when older than max age", () => {
    const state = evaluateSolUsdFreshness(ref({ observedAtMs: NOW - 30_000 }), NOW, 25_000);
    expect(state.status).toBe("STALE_SOL_USD_REFERENCE");
    if (state.status === "STALE_SOL_USD_REFERENCE") expect(state.ageMs).toBe(30_000);
  });

  it("STALE_SOL_USD_REFERENCE when observedAtMs is in the future (clock skew) -- never treated as fresh", () => {
    const state = evaluateSolUsdFreshness(ref({ observedAtMs: NOW + 5_000 }), NOW, 25_000);
    expect(state.status).toBe("STALE_SOL_USD_REFERENCE");
  });

  it.each([0, -1, NaN, Infinity, -Infinity])("INVALID_SOL_USD_REFERENCE for priceUsd=%p", (bad) => {
    const state = evaluateSolUsdFreshness(ref({ priceUsd: bad }), NOW, 25_000);
    expect(state.status).toBe("INVALID_SOL_USD_REFERENCE");
  });

  it("ageMs reflects the row's real observed_at, never the cache-read time (no conflation)", () => {
    const reference = ref({ observedAtMs: NOW - 12_345 });
    const state = evaluateSolUsdFreshness(reference, NOW, 25_000);
    expect(state.status).toBe("OK");
    expect(state.status === "OK" && state.reference.observedAtMs).toBe(NOW - 12_345);
  });
});

describe("SolUsdCache — coalesces repeated reads into one provider call (TASK step 11/18)", () => {
  function countingProvider(value: SolUsdReference | null): { provider: SolUsdProvider; calls: () => number } {
    let calls = 0;
    return {
      provider: {
        async getLatest() {
          calls += 1;
          return value;
        },
      },
      calls: () => calls,
    };
  }

  it("100 SOL-quoted swap enrichments in the same tick reuse ONE cached reference, not 100 provider calls", async () => {
    const { provider, calls } = countingProvider(ref());
    const cache = new SolUsdCache(provider, 3_000);
    for (let i = 0; i < 100; i += 1) {
      await cache.get(NOW + i); // well within the 3s TTL window
    }
    expect(calls()).toBe(1);
  });

  it("cache expiry triggers exactly one more fetch after TTL elapses", async () => {
    const { provider, calls } = countingProvider(ref());
    const cache = new SolUsdCache(provider, 1_000);
    await cache.get(NOW);
    await cache.get(NOW + 500);
    await cache.get(NOW + 2_000); // past TTL
    expect(calls()).toBe(2);
  });

  it("a null (no row yet) result is itself cached -- does not retry the DB on every call within the TTL", async () => {
    const { provider, calls } = countingProvider(null);
    const cache = new SolUsdCache(provider, 3_000);
    const a = await cache.get(NOW);
    const b = await cache.get(NOW + 100);
    expect(a).toBeNull();
    expect(b).toBeNull();
    expect(calls()).toBe(1);
  });
});
