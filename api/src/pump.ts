import {
  OnlinePumpSdk,
  PUMP_SDK,
  bondingCurvePda,
  getSellSolAmountFromTokenAmount,
  type BondingCurve,
  type FeeConfig,
  type Global,
} from "@pump-fun/pump-sdk";
import { Connection, PublicKey } from "@solana/web3.js";
import BN from "bn.js";

const connection = new Connection("https://solana-rpc.publicnode.com", {
  commitment: "confirmed",
  disableRetryOnRateLimit: true,
});
const sdk = new OnlinePumpSdk(connection);
let cachedConfig: { global: Global; feeConfig: FeeConfig | null; expiresAt: number } | null = null;
let queue: Promise<void> = Promise.resolve();
let nextAt = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const wait = Math.max(0, nextAt - Date.now());
    if (wait > 0) await sleep(wait);
    try { return await operation(); }
    finally { nextAt = Date.now() + 500; }
  });
  queue = run.then(() => undefined, () => undefined);
  return run;
}

async function protocolConfig(): Promise<{ global: Global; feeConfig: FeeConfig | null }> {
  if (cachedConfig && cachedConfig.expiresAt > Date.now()) return cachedConfig;
  const global = await sdk.fetchGlobal();
  let feeConfig: FeeConfig | null = null;
  try { feeConfig = await sdk.fetchFeeConfig(); } catch { /* SDK supports null fee config */ }
  cachedConfig = { global, feeConfig, expiresAt: Date.now() + 60_000 };
  return cachedConfig;
}

export async function getPumpSellAmount(
  mintAddress: string,
  tokenAmountRaw: bigint,
  virtualImpact?: { quoteReserveDelta: bigint; tokenReserveDelta: bigint },
): Promise<bigint> {
  return enqueue(async () => {
    const { global, feeConfig } = await protocolConfig();
    const account = await connection.getAccountInfo(bondingCurvePda(new PublicKey(mintAddress)), "confirmed");
    if (!account) throw new Error("Pump bonding curve tidak tersedia");
    const curve: BondingCurve = PUMP_SDK.decodeBondingCurve(account);
    if (curve.complete) throw new Error("Pump bonding curve complete");
    const adjustedCurve = virtualImpact
      ? {
          ...curve,
          virtualQuoteReserves: curve.virtualQuoteReserves.add(new BN(virtualImpact.quoteReserveDelta.toString())),
          virtualTokenReserves: curve.virtualTokenReserves.sub(new BN(virtualImpact.tokenReserveDelta.toString())),
        }
      : curve;
    const output = getSellSolAmountFromTokenAmount({
      global,
      feeConfig,
      mintSupply: curve.tokenTotalSupply,
      bondingCurve: adjustedCurve,
      amount: new BN(tokenAmountRaw.toString()),
    });
    return BigInt(output.toString());
  });
}
