import type { HeliusWsClient, LogsNotification } from "./wsClient.js";
import { getWalletFundingTransfers, getWalletTradeDetails } from "./rpc.js";
import { getActiveSmartWallets, getWhaleTrackingParameters, insertFundingEdge, insertWalletEvent } from "../db.js";
import { recordEvent } from "../metrics.js";
import { WALLET_REFRESH_INTERVAL_MS } from "../config.js";

/**
 * Subscriber B — transaksi dari smart_wallets (is_active=true). Subscribe per-address
 * (WS Helius cuma dukung satu `mentions` per subscription). Refresh berkala untuk
 * nangkep wallet baru yang ditambahkan ke tabel; wallet yang di-nonaktifkan di tengah
 * jalan tetap kesubscribe sampai proses restart (unsubscribe bukan scope fase 2).
 */
export function registerWalletSubscriber(ws: HeliusWsClient): void {
  const subscribed = new Set<string>();

  async function refresh(): Promise<void> {
    const wallets = await getActiveSmartWallets();
    for (const wallet of wallets) {
      if (subscribed.has(wallet.address)) continue;
      subscribed.add(wallet.address);
      ws.subscribeLogs(wallet.address, (value) => {
        void handleWalletTx(wallet.address, value);
      });
      console.log(`[wallet-subscriber] subscribe ${wallet.address}`);
    }
  }

  void refresh();
  setInterval(() => void refresh(), WALLET_REFRESH_INTERVAL_MS);
}

async function handleWalletTx(walletAddress: string, value: LogsNotification): Promise<void> {
  if (value.err) return;
  recordEvent();
  try {
    const [trade, transfers, tracking] = await Promise.all([
      getWalletTradeDetails(value.signature, walletAddress),
      getWalletFundingTransfers(value.signature, walletAddress),
      getWhaleTrackingParameters(),
    ]);

    for (const transfer of transfers) {
      const inserted = await insertFundingEdge({
        source_address: walletAddress,
        target_address: transfer.targetAddress,
        amount_sol: transfer.amountSol,
        tx_signature: value.signature,
        block_time: transfer.blockTime ?? new Date().toISOString(),
        min_amount_sol: tracking.minFundingSol,
        max_hops: tracking.maxHops,
      });
      if (inserted) console.log(`[funding-hunter] ${walletAddress} -> ${transfer.targetAddress} (${transfer.amountSol.toFixed(3)} SOL)`);
    }

    if (!trade) return;

    const inserted = await insertWalletEvent({
      wallet_address: walletAddress,
      token_mint: trade.tokenMint,
      side: trade.side,
      amount_sol: trade.amountSol,
      amount_token: trade.amountToken,
      tx_signature: value.signature,
      block_time: trade.blockTime ?? new Date().toISOString(),
    });

    if (inserted) {
      console.log(
        `[wallet-subscriber] ${walletAddress} ${trade.side} ${trade.tokenMint} ` +
          `(${trade.amountSol.toFixed(4)} SOL)`,
      );
    }
  } catch (err) {
    console.error(`[wallet-subscriber] gagal proses tx ${value.signature}:`, err);
  }
}
