import { LAMPORTS_PER_SOL } from "@solanahunter/shared";
import type { Position } from "@solanahunter/shared";
import { getEntryFeeSol, hasPartialExit } from "./db.js";
import { tokenToSolQuote } from "./jupiter.js";
import { getPumpSellAmount } from "./pump.js";

export interface UnrealizedInfo {
  current_value_sol: number | null;
  unrealized_pnl_sol: number | null;
  unrealized_pnl_pct: number | null;
}

// SOL per raw token unit -> jumlah token raw (kebalikan dari computePricePerRawUnit
// di simulator/src/rules/fill.ts). Duplikasi kecil disengaja, lihat catatan di jupiter.ts.
function deriveTokensReceived(netSwapSol: number, entryPrice: number): bigint {
  if (entryPrice <= 0) return 0n;
  return BigInt(Math.round(netSwapSol / entryPrice));
}

function tokenPortion(totalTokensRaw: bigint, pct: number): bigint {
  const pctInt = BigInt(Math.round(pct * 100));
  return (totalTokensRaw * pctInt) / 10_000n;
}

function computeFees(params: Record<string, number>, grossSizeSol: number): number {
  return params.base_fee_sol + params.priority_fee_sol + grossSizeSol * (params.platform_fee_pct / 100);
}

// Estimasi PnL unrealized posisi terbuka: quote jual real-time (token->SOL) buat
// sisa token, dibandingkan proporsi cost basis (size_sol). Sama seperti logic
// managePosition di simulator, versi read-only (gak nge-eksekusi apa-apa).
export async function computeUnrealized(position: Position, params: Record<string, number>): Promise<UnrealizedInfo> {
  try {
    const entryFeeSol = await getEntryFeeSol(position.id);
    const netSwapSolAtEntry = position.size_sol - entryFeeSol;
    const tokensReceived = position.entry_token_amount_raw
      ? BigInt(position.entry_token_amount_raw)
      : deriveTokensReceived(netSwapSolAtEntry, position.entry_price);
    if (tokensReceived <= 0n) {
      return { current_value_sol: null, unrealized_pnl_sol: null, unrealized_pnl_pct: null };
    }

    const partialExited = await hasPartialExit(position.id);
    const remainingPct = partialExited ? 100 - params.take_profit_sell_pct : 100;
    const remainingTokens = tokenPortion(tokensReceived, remainingPct);
    if (remainingTokens <= 0n) {
      return { current_value_sol: null, unrealized_pnl_sol: null, unrealized_pnl_pct: null };
    }

    let grossOutputLamports: bigint;
    if (position.trigger_signal?.strategy === "pumpfun_early_buyer") {
      try {
        const quoteDelta = position.trigger_signal?.virtual_quote_reserve_delta;
        const tokenDelta = position.trigger_signal?.virtual_token_reserve_delta;
        const impact = typeof quoteDelta === "string" && typeof tokenDelta === "string"
          ? { quoteReserveDelta: BigInt(quoteDelta), tokenReserveDelta: BigInt(tokenDelta) }
          : undefined;
        grossOutputLamports = await getPumpSellAmount(position.token_mint, remainingTokens, impact);
      } catch {
        const quote = await tokenToSolQuote(position.token_mint, remainingTokens, params.jupiter_slippage_bps);
        grossOutputLamports = quote.outAmount;
      }
    } else {
      const quote = await tokenToSolQuote(position.token_mint, remainingTokens, params.jupiter_slippage_bps);
      grossOutputLamports = quote.outAmount;
    }
    const grossCurrentValueSol = Number(grossOutputLamports) / LAMPORTS_PER_SOL;
    const currentValueSol = Math.max(0, grossCurrentValueSol - computeFees(params, grossCurrentValueSol));
    const costBasisSol = position.size_sol * (remainingPct / 100);

    return {
      current_value_sol: currentValueSol,
      unrealized_pnl_sol: currentValueSol - costBasisSol,
      unrealized_pnl_pct: costBasisSol > 0 ? ((currentValueSol - costBasisSol) / costBasisSol) * 100 : null,
    };
  } catch {
    // Quote gagal (token sepi/RPC error) -- jangan gagalkan seluruh response
    // /positions cuma karena 1 posisi gak bisa di-quote, tampilkan null di baris itu.
    return { current_value_sol: null, unrealized_pnl_sol: null, unrealized_pnl_pct: null };
  }
}
