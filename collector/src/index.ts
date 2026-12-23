import { config } from "./config.js";
import { startHealthServer } from "./health/server.js";
import { HeliusWsClient } from "./helius/wsClient.js";
import { registerTokenSubscriber } from "./helius/tokenSubscriber.js";
import { registerWalletSubscriber } from "./helius/walletSubscriber.js";
import { registerMigrationSubscriber } from "./helius/migrationSubscriber.js";
import { registerBroadSwapSubscriber } from "./helius/broadSwapSubscriber.js";
import { startSnapshotWorker } from "./snapshot/worker.js";
import { startMomentumWorker } from "./snapshot/momentumWorker.js";
import { startDexDiscoveryWorker } from "./snapshot/dexDiscoveryWorker.js";
import { startGmgnSmartMoneyWorker } from "./gmgn/smartMoneyWorker.js";
import { startTokenMetadataWorker } from "./metadata/worker.js";

console.log(`[collector] starting (health port :${config.healthPort})`);

startHealthServer();

const ws = new HeliusWsClient();
registerTokenSubscriber(ws);
registerWalletSubscriber(ws);
registerMigrationSubscriber(ws);
// Broad feed a1-engine: gated di belakang A1_ENGINE_ENABLED (flag yang sama
// dipakai a1-engine, dari .env root yang sama) -- kalau false, tidak ada
// subscription tambahan dibuka sama sekali, konsisten dengan requirement
// "A1_ENGINE_ENABLED=false berarti A1 (termasuk broad feed) tidak melakukan
// apa pun".
if (config.a1BroadFeedEnabled) {
  console.log("[collector] A1_ENGINE_ENABLED=true -- broad swap feed diaktifkan (pump.fun + Raydium AMM v4)");
  registerBroadSwapSubscriber(ws);
} else {
  console.log("[collector] A1_ENGINE_ENABLED=false -- broad swap feed tidak dibuka");
}
ws.connect();

startSnapshotWorker();
startMomentumWorker();
startDexDiscoveryWorker();
startGmgnSmartMoneyWorker();
startTokenMetadataWorker();

process.on("SIGINT", () => {
  console.log("[collector] shutting down...");
  ws.close();
  process.exit(0);
});
