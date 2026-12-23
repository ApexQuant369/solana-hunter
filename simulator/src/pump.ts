import {
  OnlinePumpSdk,
  PUMP_SDK,
  bondingCurvePda,
  getBuyTokenAmountFromSolAmount,
  getSellSolAmountFromTokenAmount,
  type BondingCurve,
  type FeeConfig,
  type Global,
} from "@pump-fun/pump-sdk";
import { NATIVE_MINT } from "@solana/spl-token";
import { Connection, PublicKey } from "@solana/web3.js";
import BN from "bn.js";
import { config } from "./config.js";

export interface PumpCurveQuote {
  amountOut: bigint;
  virtualQuoteReserves: bigint;
  virtualTokenReserves: bigint;
  complete: boolean;
}

const primary = new Connection(config.heliusRpcUrl, { commitment: "confirmed", disableRetryOnRateLimit: true });
const fallback = new Connection(config.fallbackRpcUrl, { commitment: "confirmed", disableRetryOnRateLimit: true });
const publicNode = new Connection("https://solana-rpc.publicnode.com", {
  commitment: "confirmed",
  disableRetryOnRateLimit: true,
});
const primarySdk = new OnlinePumpSdk(primary);
const fallbackSdk = new OnlinePumpSdk(fallback);
const publicNodeSdk = new OnlinePumpSdk(publicNode);
const rpcEndpoints = [
  { connection: primary, sdk: primarySdk },
  { connection: publicNode, sdk: publicNodeSdk },
  { connection: fallback, sdk: fallbackSdk },
];
let cachedConfig: { global: Global; feeConfig: FeeConfig | null; expiresAt: number } | null = null;
let rpcQueue: Promise<void> = Promise.resolve();
let nextRpcAt = 0;
const MIN_RPC_INTERVAL_MS = 750;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function enqueueRpc<T>(operation: () => Promise<T>): Promise<T> {
  const run = rpcQueue.then(async () => {
    const waitMs = Math.max(0, nextRpcAt - Date.now());
    if (waitMs > 0) await sleep(waitMs);
    try { return await operation(); }
    finally { nextRpcAt = Date.now() + MIN_RPC_INTERVAL_MS; }
  });
  rpcQueue = run.then(() => undefined, () => undefined);
  return run;
}

function rateLimited(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("429") || message.toLowerCase().includes("too many requests");
}

async function withFallback<T>(operation: (connection: Connection, sdk: OnlinePumpSdk) => Promise<T>): Promise<T> {
  return enqueueRpc(async () => {
    let lastError: unknown;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const endpoint = rpcEndpoints[attempt % rpcEndpoints.length];
        return await operation(endpoint.connection, endpoint.sdk);
      } catch (error) {
        lastError = error;
        if (!rateLimited(error)) throw error;
        await sleep(500 * 2 ** attempt);
      }
    }
    throw lastError;
  });
}

async function protocolConfig(): Promise<{ global: Global; feeConfig: FeeConfig | null }> {
  if (cachedConfig && cachedConfig.expiresAt > Date.now()) return cachedConfig;
  const value = await withFallback(async (_connection, sdk) => {
    const global = await sdk.fetchGlobal();
    let feeConfig: FeeConfig | null = null;
    try { feeConfig = await sdk.fetchFeeConfig(); } catch { /* legacy config fallback handled by SDK math */ }
    return { global, feeConfig };
  });
  cachedConfig = { ...value, expiresAt: Date.now() + 60_000 };
  return value;
}

async function curveState(mintAddress: string): Promise<BondingCurve> {
  const mint = new PublicKey(mintAddress);
  return withFallback(async (connection) => {
    const account = await connection.getAccountInfo(bondingCurvePda(mint), "confirmed");
    if (!account) throw new Error(`Pump bonding curve belum tersedia untuk ${mintAddress}`);
    return PUMP_SDK.decodeBondingCurve(account);
  });
}

function result(curve: BondingCurve, amountOut: BN): PumpCurveQuote {
  return {
    amountOut: BigInt(amountOut.toString()),
    virtualQuoteReserves: BigInt(curve.virtualQuoteReserves.toString()),
    virtualTokenReserves: BigInt(curve.virtualTokenReserves.toString()),
    complete: curve.complete,
  };
}

export async function getPumpBuyQuote(mintAddress: string, inputLamports: bigint): Promise<PumpCurveQuote> {
  const { global, feeConfig } = await protocolConfig();
  const curve = await curveState(mintAddress);
  if (curve.complete) throw new Error(`Pump bonding curve sudah complete untuk ${mintAddress}`);
  const amountOut = getBuyTokenAmountFromSolAmount({
    global,
    feeConfig,
    mintSupply: curve.tokenTotalSupply,
    bondingCurve: curve,
    amount: new BN(inputLamports.toString()),
    quoteMint: NATIVE_MINT,
  });
  return result(curve, amountOut);
}

export async function getPumpSellQuote(
  mintAddress: string,
  tokenAmountRaw: bigint,
  virtualImpact?: { quoteReserveDelta: bigint; tokenReserveDelta: bigint },
): Promise<PumpCurveQuote> {
  const { global, feeConfig } = await protocolConfig();
  const curve = await curveState(mintAddress);
  if (curve.complete) throw new Error(`Pump bonding curve sudah complete untuk ${mintAddress}`);
  const adjustedCurve = virtualImpact
    ? {
        ...curve,
        virtualQuoteReserves: curve.virtualQuoteReserves.add(new BN(virtualImpact.quoteReserveDelta.toString())),
        virtualTokenReserves: curve.virtualTokenReserves.sub(new BN(virtualImpact.tokenReserveDelta.toString())),
      }
    : curve;
  if (adjustedCurve.virtualTokenReserves.lten(0)) throw new Error("Virtual token reserve tidak valid");
  const amountOut = getSellSolAmountFromTokenAmount({
    global,
    feeConfig,
    mintSupply: curve.tokenTotalSupply,
    bondingCurve: adjustedCurve,
    amount: new BN(tokenAmountRaw.toString()),
  });
  return result(curve, amountOut);
}
