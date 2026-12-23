// Entry point /simulator. worker/ = consumer + I/O (baca candidate, kelola posisi,
// tulis virtual_ledger & positions). rules/ = fungsi murni fill/PnL & kondisi exit.

import { MANAGE_POSITION_POLL_INTERVAL_MS, OPEN_POSITION_POLL_INTERVAL_MS } from "../config.js";
import { getParameters, hasAnyLedgerEntry, insertLedgerEntry, refreshAllDailyPnl } from "../db.js";
import { runOpenPositionsTick } from "./openPositions.js";
import { runManagePositionsTick } from "./managePositions.js";

async function ensureInitialDeposit(): Promise<void> {
  if (await hasAnyLedgerEntry()) return;
  const params = await getParameters();
  await insertLedgerEntry({ type: "deposit", amount_sol: params.initial_balance_sol, position_id: null });
  console.log(`[simulator] deposit awal ${params.initial_balance_sol} SOL virtual`);
}

let openTickRunning = false;
let manageTickRunning = false;

async function openTick(): Promise<void> {
  if (openTickRunning) return;
  openTickRunning = true;
  try {
    await runOpenPositionsTick();
  } catch (err) {
    console.error("[simulator] open tick gagal:", err);
  } finally {
    openTickRunning = false;
  }
}

async function manageTick(): Promise<void> {
  if (manageTickRunning) return;
  manageTickRunning = true;
  try {
    await runManagePositionsTick();
  } catch (err) {
    console.error("[simulator] manage tick gagal:", err);
  } finally {
    manageTickRunning = false;
  }
}

console.log("[simulator] worker starting (fill simulator PESIMIS + virtual ledger)");
await ensureInitialDeposit();
await refreshAllDailyPnl();

void openTick();
void manageTick();
setInterval(() => void openTick(), OPEN_POSITION_POLL_INTERVAL_MS);
setInterval(() => void manageTick(), MANAGE_POSITION_POLL_INTERVAL_MS);
