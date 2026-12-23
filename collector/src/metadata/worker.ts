import { getTokensMissingMetadata, updateTokenMetadata } from "../db.js";
import { fetchTokenMetadata } from "./heliusAsset.js";

const INTERVAL_MS = 30_000;
const BATCH_SIZE = 25;

export async function refreshTokenMetadata(mint: string): Promise<boolean> {
  try {
    const metadata = await fetchTokenMetadata(mint);
    await updateTokenMetadata(mint, metadata.symbol, metadata.name, metadata.imageUri, metadata.metadataUri);
    return Boolean(metadata.symbol || metadata.name || metadata.imageUri);
  } catch (error) {
    // Network/provider failures are not valid metadata results. Leave the row
    // pending so the next cycle retries instead of hiding it for six hours.
    console.warn(`[metadata] ${mint} gagal:`, error instanceof Error ? error.message : error);
    return false;
  }
}

export async function runMetadataCycle(): Promise<void> {
  const mints = await getTokensMissingMetadata(BATCH_SIZE);
  for (const mint of mints) {
    await refreshTokenMetadata(mint);
  }
}

export function startTokenMetadataWorker(): void {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try { await runMetadataCycle(); }
    catch (error) { console.error("[metadata] cycle gagal:", error); }
    finally { running = false; }
  };
  void run();
  setInterval(() => void run(), INTERVAL_MS);
}
