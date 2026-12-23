import { PUMPFUN_PROGRAM_ID, RAYDIUM_AMM_V4_PROGRAM_ID, type TokenSource } from "@solanahunter/shared";
import type { HeliusWsClient, LogsNotification } from "./wsClient.js";
import { getMintAuthorities, getNewTokenTxDetails } from "./rpc.js";
import { updateTokenAuthorities, upsertToken } from "../db.js";
import { recordEvent } from "../metrics.js";

const PUMPFUN_CREATE_MARKER = "Instruction: Create";
const RAYDIUM_INIT_MARKER = "initialize2";
const TOKEN_PROCESS_CONCURRENCY = 2;

const pendingTokens: Array<{ signature: string; source: TokenSource }> = [];
let activeTokenProcesses = 0;

function enqueueToken(signature: string, source: TokenSource): void {
  pendingTokens.push({ signature, source });
  drainTokenQueue();
}

function drainTokenQueue(): void {
  while (activeTokenProcesses < TOKEN_PROCESS_CONCURRENCY && pendingTokens.length > 0) {
    const next = pendingTokens.shift();
    if (!next) return;

    activeTokenProcesses += 1;
    void handleNewToken(next.signature, next.source).finally(() => {
      activeTokenProcesses -= 1;
      drainTokenQueue();
    });
  }
}

/**
 * Subscriber A — token/pool baru: Pump.fun launch (source=pumpfun) dan pool baru
 * di Raydium (source=raydium, termasuk migrasi kalau mint belum pernah tercatat).
 * Upsert ke tokens lalu tarik mint/freeze authority + deployer via RPC.
 */
export function registerTokenSubscriber(ws: HeliusWsClient): void {
  ws.subscribeLogs(PUMPFUN_PROGRAM_ID, (value) => {
    if (isCreateEvent(value, PUMPFUN_CREATE_MARKER)) {
      enqueueToken(value.signature, "pumpfun");
    }
  });

  ws.subscribeLogs(RAYDIUM_AMM_V4_PROGRAM_ID, (value) => {
    if (isCreateEvent(value, RAYDIUM_INIT_MARKER)) {
      enqueueToken(value.signature, "raydium");
    }
  });
}

function isCreateEvent(value: LogsNotification, marker: string): boolean {
  if (value.err) return false;
  return value.logs.some((line) => line.includes(marker));
}

async function handleNewToken(signature: string, source: TokenSource): Promise<void> {
  recordEvent();
  try {
    const details = await getNewTokenTxDetails(signature);
    if (!details.mintAddress) {
      console.warn(`[token-subscriber] tidak nemu mint di tx ${signature}, skip`);
      return;
    }

    const inserted = await upsertToken({
      mint_address: details.mintAddress,
      created_at: details.blockTime,
      deployer_address: details.deployerAddress,
      source,
    });

    if (!inserted) return; // sudah tercatat sebelumnya (mis. pumpfun -> migrasi raydium)

    console.log(`[token-subscriber] token baru: ${details.mintAddress} (source=${source})`);

    const authorities = await getMintAuthorities(details.mintAddress);
    await updateTokenAuthorities(
      details.mintAddress,
      details.deployerAddress,
      authorities.mintAuthorityRevoked,
      authorities.freezeAuthorityRevoked,
    );
  } catch (err) {
    console.error(`[token-subscriber] gagal proses tx ${signature}:`, err);
  }
}
