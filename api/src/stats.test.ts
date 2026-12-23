import { describe, expect, it } from "vitest";
import {
  buildOverviewStats,
  buildSignalBreakdown,
  computeAvgHoldTimeHours,
  computeExpectancy,
  computeMaxDrawdownPct,
  computeProfitFactor,
  computeWinRate,
  type ClosedTrade,
  type SignalBucketTrade,
} from "./stats.js";

function trade(pnlSol: number, pnlPct: number, holdHours = 1): ClosedTrade {
  const opened = new Date("2026-07-18T00:00:00.000Z");
  const closed = new Date(opened.getTime() + holdHours * 60 * 60 * 1000);
  return { pnl_sol: pnlSol, pnl_pct: pnlPct, opened_at: opened, closed_at: closed };
}

describe("computeWinRate", () => {
  it("0 trade -> 0", () => {
    expect(computeWinRate([])).toBe(0);
  });

  it("2 dari 4 trade untung -> 50%", () => {
    const trades = [trade(1, 10), trade(-1, -10), trade(2, 20), trade(-0.5, -5)];
    expect(computeWinRate(trades)).toBe(50);
  });
});

describe("computeExpectancy", () => {
  it("0 trade -> null", () => {
    expect(computeExpectancy([])).toEqual({ sol: null, pct: null });
  });

  it("rata-rata pnl_sol & pnl_pct", () => {
    const trades = [trade(1, 100), trade(-0.5, -50)];
    const result = computeExpectancy(trades);
    expect(result.sol).toBeCloseTo(0.25);
    expect(result.pct).toBeCloseTo(25);
  });
});

describe("computeProfitFactor", () => {
  it("0 trade -> null", () => {
    expect(computeProfitFactor([])).toBeNull();
  });

  it("belum ada trade rugi -> null (bukan Infinity)", () => {
    expect(computeProfitFactor([trade(1, 10), trade(2, 20)])).toBeNull();
  });

  it("grossProfit / grossLoss", () => {
    const trades = [trade(2, 20), trade(-1, -10)];
    expect(computeProfitFactor(trades)).toBeCloseTo(2);
  });
});

describe("computeAvgHoldTimeHours", () => {
  it("0 trade -> null", () => {
    expect(computeAvgHoldTimeHours([])).toBeNull();
  });

  it("rata-rata durasi open->close dalam jam", () => {
    const trades = [trade(1, 10, 2), trade(1, 10, 4)];
    expect(computeAvgHoldTimeHours(trades)).toBeCloseTo(3);
  });
});

describe("computeMaxDrawdownPct", () => {
  it("equity curve kosong -> 0", () => {
    expect(computeMaxDrawdownPct([])).toBe(0);
  });

  it("penurunan terbesar dari peak-to-trough", () => {
    // peak 10 -> turun ke 7 (30% dd) -> naik ke 12 -> turun ke 9 (25% dd) -> max 30%
    expect(computeMaxDrawdownPct([10, 8, 7, 9, 12, 9])).toBeCloseTo(30);
  });

  it("selalu naik -> drawdown 0", () => {
    expect(computeMaxDrawdownPct([10, 11, 12, 13])).toBe(0);
  });
});

describe("buildOverviewStats", () => {
  it("gabungan semua metrik", () => {
    const trades = [trade(1, 100), trade(-0.5, -50)];
    const stats = buildOverviewStats(trades, [10, 9.5, 10.5]);
    expect(stats.trade_count).toBe(2);
    expect(stats.win_rate_pct).toBe(50);
    expect(stats.profit_factor).toBeCloseTo(2);
    expect(stats.max_drawdown_pct).toBeCloseTo(5);
  });
});

describe("buildSignalBreakdown", () => {
  function signalTrade(pnlSol: number, wallets: number, score: number): SignalBucketTrade {
    return { ...trade(pnlSol, pnlSol * 10), smart_wallet_count: wallets, score_at_entry: score };
  }

  it("mengelompokkan per bucket smart_wallet_count/score", () => {
    const trades = [
      signalTrade(1, 3, 90), // smart_wallet_2plus
      signalTrade(-1, 2, 70), // smart_wallet_2plus
      signalTrade(0.5, 1, 60), // smart_wallet_1
      signalTrade(0.2, 0, 90), // score_high_no_wallet
      signalTrade(-0.1, 0, 40), // baseline
    ];
    const breakdown = buildSignalBreakdown(trades);
    const byName = Object.fromEntries(breakdown.map((b) => [b.signal, b]));

    expect(byName.smart_wallet_2plus.trade_count).toBe(2);
    expect(byName.smart_wallet_1.trade_count).toBe(1);
    expect(byName.score_high_no_wallet.trade_count).toBe(1);
    expect(byName.baseline.trade_count).toBe(1);
  });
});
