import { PUMPFUN_PROGRAM_ID } from "@solanahunter/shared";
import type { HeliusWsClient, LogsNotification } from "./wsClient.js";
import { getMigratedMint } from "./rpc.js";
import { setLpStatusLocked } from "../db.js";
import { recordEvent } from "../metrics.js";

const MIGRATE_MARKER = "Instruction: MigrateV2";
// Retry idempoten pump.fun sendiri kalau bonding curve udah pernah dimigrasi
// sebelumnya -- bukan migrasi baru, harus di-skip biar gak proses mint yang sama
// berkali-kali.
const ALREADY_MIGRATED_MARKER = "already migrated";

/**
 * Subscriber migrasi -- pump.fun sekarang migrasi bonding curve yang selesai ke
 * PumpSwap (program pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA), BUKAN Raydium
 * seperti asumsi awal fase 2 (diverifikasi langsung di mainnet, lihat
 * collector/README.md). PumpSwap gak pakai LP token yang bisa ditarik manusia --
 * reserve token & SOL pool disimpan di vault yang dimiliki PDA program itu sendiri,
 * jadi begitu migrasi sukses, lp_status token itu langsung bisa dianggap 'locked'
 * secara struktural (bukan hasil cek LP-holder spesifik, karena memang gak ada
 * LP mint yang di-mint sama sekali).
 */
export function registerMigrationSubscriber(ws: HeliusWsClient): void {
  ws.subscribeLogs(PUMPFUN_PROGRAM_ID, (value) => {
    if (isMigrationEvent(value)) {
      void handleMigration(value.signature);
    }
  });
}

function isMigrationEvent(value: LogsNotification): boolean {
  if (value.err) return false;
  const hasMigrate = value.logs.some((line) => line.includes(MIGRATE_MARKER));
  const alreadyMigrated = value.logs.some((line) => line.includes(ALREADY_MIGRATED_MARKER));
  return hasMigrate && !alreadyMigrated;
}

async function handleMigration(signature: string): Promise<void> {
  recordEvent();
  try {
    const mintAddress = await getMigratedMint(signature);
    if (!mintAddress) {
      console.warn(`[migration-subscriber] tidak nemu mint migrasi di tx ${signature}, skip`);
      return;
    }

    const updated = await setLpStatusLocked(mintAddress);
    if (updated) {
      console.log(`[migration-subscriber] ${mintAddress} migrasi ke PumpSwap -> lp_status=locked`);
    }
  } catch (err) {
    console.error(`[migration-subscriber] gagal proses tx ${signature}:`, err);
  }
}
