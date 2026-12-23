import { describe, expect, it } from "vitest";
import { DEX_REGISTRY, findDexEntry, looksLikeCandidateSwap } from "./dexRegistry.js";

describe("dexRegistry", () => {
  it("recognizes a known, verified program id (pumpfun)", () => {
    const entry = findDexEntry(DEX_REGISTRY[0].programId);
    expect(entry?.name).toBe("pumpfun");
  });

  it("safely ignores an unrecognized program id without crashing", () => {
    const entry = findDexEntry("SomeRandomUnknownProgramId1111111111111111");
    expect(entry).toBeUndefined();
  });

  it("cheap-filters a pump.fun swap candidate from log markers", () => {
    const entry = findDexEntry(DEX_REGISTRY[0].programId)!;
    const candidate = looksLikeCandidateSwap(entry, ["Program log: Instruction: Buy"], null);
    expect(candidate).toBe(true);
  });

  it("rejects non-swap pump.fun logs (e.g. pool creation) as non-candidate", () => {
    const entry = findDexEntry(DEX_REGISTRY[0].programId)!;
    const candidate = looksLikeCandidateSwap(entry, ["Program log: Instruction: Create"], null);
    expect(candidate).toBe(false);
  });

  it("rejects any log set when the transaction itself errored", () => {
    const entry = findDexEntry(DEX_REGISTRY[0].programId)!;
    const candidate = looksLikeCandidateSwap(entry, ["Program log: Instruction: Buy"], { InstructionError: [] });
    expect(candidate).toBe(false);
  });

  it("cheap-filters a Raydium ray_log candidate", () => {
    const raydium = findDexEntry(DEX_REGISTRY[1].programId)!;
    expect(looksLikeCandidateSwap(raydium, ["Program log: ray_log: abcd"], null)).toBe(true);
    expect(looksLikeCandidateSwap(raydium, ["Program log: unrelated"], null)).toBe(false);
  });

  it("recognizes the verified PumpSwap program id", () => {
    const pumpswap = DEX_REGISTRY.find((e) => e.name === "pumpswap")!;
    expect(pumpswap.programId).toBe("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
    const entry = findDexEntry(pumpswap.programId);
    expect(entry?.name).toBe("pumpswap");
  });

  it("cheap-filters PumpSwap Buy/Sell candidates the same way as pump.fun bonding curve", () => {
    const pumpswap = findDexEntry("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA")!;
    expect(looksLikeCandidateSwap(pumpswap, ["Program log: Instruction: Buy"], null)).toBe(true);
    expect(looksLikeCandidateSwap(pumpswap, ["Program log: Instruction: Sell"], null)).toBe(true);
    expect(looksLikeCandidateSwap(pumpswap, ["Program log: Instruction: Withdraw"], null)).toBe(false);
  });
});
