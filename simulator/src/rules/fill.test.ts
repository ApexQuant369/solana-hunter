import { describe, expect, it } from "vitest";
import { computeEntrySize, computeFees, computePnl, computePricePerRawUnit, computeRoundTripLossPct, computeVirtualBuyImpact, deriveTokensReceived, selectPessimisticOutAmount, tokenPortion } from "./fill.js";

describe("computeEntrySize", () => {
  it("mengalikan balance dengan max_risk_pct", () => {
    expect(computeEntrySize({ balanceSol: 10, maxRiskPct: 1 })).toBeCloseTo(0.1);
  });
});

describe("computeFees", () => {
  it("menjumlah base + priority + platform fee", () => {
    const fee = computeFees({ baseFeeSol: 0.000005, priorityFeeSol: 0.0005, platformFeePct: 1, grossSizeSol: 1 });
    expect(fee).toBeCloseTo(0.000005 + 0.0005 + 0.01);
  });

  it("platform fee 0 kalau platformFeePct 0", () => {
    const fee = computeFees({ baseFeeSol: 0.000005, priorityFeeSol: 0.0005, platformFeePct: 0, grossSizeSol: 1 });
    expect(fee).toBeCloseTo(0.000005 + 0.0005);
  });
});

describe("computePricePerRawUnit & deriveTokensReceived", () => {
  it("deriveTokensReceived membalikkan computePricePerRawUnit", () => {
    const netSwapSol = 0.5;
    const tokensReceived = 1_000_000n;
    const price = computePricePerRawUnit(netSwapSol, tokensReceived);
    expect(deriveTokensReceived(netSwapSol, price)).toBe(tokensReceived);
  });

  it("0 token raw -> harga 0 (bukan divide-by-zero error)", () => {
    expect(computePricePerRawUnit(1, 0n)).toBe(0);
  });
});

describe("tokenPortion", () => {
  it("50% dari total", () => {
    expect(tokenPortion(1_000_000n, 50)).toBe(500_000n);
  });

  it("100% -> seluruh total", () => {
    expect(tokenPortion(1_000_000n, 100)).toBe(1_000_000n);
  });
});

describe("computePnl", () => {
  it("untung: pnl_sol positif, pnl_pct dari size_sol", () => {
    const result = computePnl({ totalLedgerFlowSol: 0.5, sizeSol: 1 });
    expect(result.pnlSol).toBe(0.5);
    expect(result.pnlPct).toBeCloseTo(50);
  });

  it("rugi: pnl_sol & pnl_pct negatif", () => {
    const result = computePnl({ totalLedgerFlowSol: -0.4, sizeSol: 1 });
    expect(result.pnlSol).toBe(-0.4);
    expect(result.pnlPct).toBeCloseTo(-40);
  });
});

describe("selectPessimisticOutAmount", () => {
  it("memakai minimum output setelah slippage", () => {
    expect(selectPessimisticOutAmount(1_000n, 950n)).toBe(950n);
  });

  it("fallback ke expected output jika threshold tidak tersedia", () => {
    expect(selectPessimisticOutAmount(1_000n)).toBe(1_000n);
  });
});

describe("computeVirtualBuyImpact", () => {
  it("menambahkan dampak paper BUY ke reserve sebelum simulasi SELL", () => {
    const impact = computeVirtualBuyImpact({
      virtualTokenReserves: 1_000_000n,
      virtualQuoteReserves: 30_000n,
      tokensReceived: 10_000n,
    });
    expect(impact.tokenReserveDelta).toBe(10_000n);
    expect(impact.quoteReserveDelta).toBeGreaterThan(0n);
  });
});

describe("computeRoundTripLossPct", () => {
  it("menghitung kerugian quote beli-jual dalam persen", () => {
    expect(computeRoundTripLossPct({ spentSol: 1, sellReturnSol: 0.95 })).toBeCloseTo(5);
  });

  it("spent nol ditolak sebagai kerugian penuh", () => {
    expect(computeRoundTripLossPct({ spentSol: 0, sellReturnSol: 0 })).toBe(100);
  });
});
