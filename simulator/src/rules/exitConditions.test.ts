import { describe, expect, it } from "vitest";
import { checkDrawdownBreach, checkLiquidityDrop, checkStopLoss, checkTakeProfit, checkTimeStop } from "./exitConditions.js";

describe("checkTakeProfit", () => {
  it("trigger kalau value >= +100% dari cost basis", () => {
    expect(
      checkTakeProfit({ currentValueSol: 2, costBasisSol: 1, triggerPct: 100, alreadyPartialExited: false }),
    ).toBe(true);
  });

  it("belum trigger kalau di bawah threshold", () => {
    expect(
      checkTakeProfit({ currentValueSol: 1.5, costBasisSol: 1, triggerPct: 100, alreadyPartialExited: false }),
    ).toBe(false);
  });

  it("tidak trigger lagi kalau sudah pernah partial exit", () => {
    expect(
      checkTakeProfit({ currentValueSol: 3, costBasisSol: 1, triggerPct: 100, alreadyPartialExited: true }),
    ).toBe(false);
  });
});

describe("checkStopLoss", () => {
  it("trigger kalau value turun >= 40% dari cost basis", () => {
    expect(checkStopLoss({ currentValueSol: 0.6, costBasisSol: 1, stopLossPct: 40 })).toBe(true);
  });

  it("belum trigger kalau penurunan di bawah threshold", () => {
    expect(checkStopLoss({ currentValueSol: 0.7, costBasisSol: 1, stopLossPct: 40 })).toBe(false);
  });
});

describe("checkLiquidityDrop", () => {
  it("trigger kalau liquidity turun >= ambang", () => {
    expect(checkLiquidityDrop({ currentLiquidityUsd: 4000, entryLiquidityUsd: 10_000, dropPct: 50 })).toBe(true);
  });

  it("belum trigger kalau penurunan di bawah ambang", () => {
    expect(checkLiquidityDrop({ currentLiquidityUsd: 6000, entryLiquidityUsd: 10_000, dropPct: 50 })).toBe(false);
  });

  it("data belum ada (null) -> tidak trigger, bukan dianggap turun", () => {
    expect(checkLiquidityDrop({ currentLiquidityUsd: null, entryLiquidityUsd: 10_000, dropPct: 50 })).toBe(false);
  });
});

describe("checkTimeStop", () => {
  it("trigger kalau umur posisi >= batas jam", () => {
    const openedAt = new Date("2026-07-18T00:00:00.000Z");
    const now = new Date("2026-07-19T01:00:00.000Z"); // 25 jam
    expect(checkTimeStop({ openedAt, now, hoursLimit: 24 })).toBe(true);
  });

  it("belum trigger kalau masih di bawah batas jam", () => {
    const openedAt = new Date("2026-07-18T00:00:00.000Z");
    const now = new Date("2026-07-18T12:00:00.000Z"); // 12 jam
    expect(checkTimeStop({ openedAt, now, hoursLimit: 24 })).toBe(false);
  });
});

describe("checkDrawdownBreach", () => {
  it("trigger kalau drawdown dari peak >= ambang", () => {
    expect(checkDrawdownBreach({ equity: 8.4, peakEquity: 10, drawdownPausePct: 15 })).toBe(true);
  });

  it("belum trigger kalau drawdown di bawah ambang", () => {
    expect(checkDrawdownBreach({ equity: 9, peakEquity: 10, drawdownPausePct: 15 })).toBe(false);
  });

  it("peakEquity 0 -> tidak trigger (hindari divide-by-zero)", () => {
    expect(checkDrawdownBreach({ equity: 0, peakEquity: 0, drawdownPausePct: 15 })).toBe(false);
  });
});
