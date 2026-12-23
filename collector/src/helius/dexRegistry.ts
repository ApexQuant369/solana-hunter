// Registry DEX/program-ID kecil, terpusat, provider-independent -- dipakai
// broadSwapSubscriber.ts sebagai satu-satunya sumber kebenaran "program apa
// yang kita anggap DEX yang didukung" dan "log marker apa yang murah untuk
// deteksi awal event swap dari program itu".
//
// Program ID di bawah BUKAN tebakan -- keduanya sudah dipakai & diverifikasi
// di tempat lain di repo ini:
// - PUMPFUN_PROGRAM_ID, RAYDIUM_AMM_V4_PROGRAM_ID: packages/shared/src/constants.ts,
//   sudah dipakai tokenSubscriber.ts (deteksi pool baru) dan migrationSubscriber.ts.
//
// Unknown/unrecognized program ID -> findDexEntry return undefined, caller
// wajib mengabaikannya dengan aman (lihat broadSwapSubscriber.ts), tidak pernah
// menebak DEX dari nama token atau pola lain.
import { PUMPFUN_PROGRAM_ID, PUMPSWAP_PROGRAM_ID, RAYDIUM_AMM_V4_PROGRAM_ID } from "@solanahunter/shared";

export interface DexRegistryEntry {
  name: string;
  programId: string;
  enabled: boolean;
  /**
   * Marker teks murah (substring log line) yang dipakai SEBAGAI FILTER AWAL
   * saja -- bukan bukti final bahwa event ini benar-benar swap valid. Parser
   * detail (rpc.ts getBroadSwapTxDetails) yang memutuskan itu, berdasarkan
   * delta saldo token/SOL riil dari transaksi penuh.
   *
   * pump.fun: instruksi anchor "Buy"/"Sell" sudah diverifikasi punya pola log
   * "Instruction: Create" di repo ini (tokenSubscriber.ts) -- pola yang sama
   * (anchor discriminator log "Instruction: <Name>") dipakai di sini untuk Buy/Sell.
   *
   * Raydium AMM v4: TIDAK ada anchor instruction-name log seperti pump.fun (program
   * lama, log-nya cuma "Program log: ray_log: <base64>" untuk SEMUA jenis operasi
   * AMM -- swap, deposit, withdraw semua memakai marker yang sama). Cheap-filter
   * Raydium karena itu sengaja LEBIH KASAR (hanya menyaring by keberadaan "ray_log"),
   * dan detail parser di rpc.ts yang menegakkan bahwa ini benar swap satu-mint
   * (bukan deposit/withdraw dua-mint) lewat delta saldo -- didokumentasikan sebagai
   * keterbatasan di FINAL REPORT, bukan disembunyikan.
   */
  swapMarkers: string[];
}

export const DEX_REGISTRY: DexRegistryEntry[] = [
  {
    name: "pumpfun",
    programId: PUMPFUN_PROGRAM_ID,
    enabled: true,
    swapMarkers: ["Instruction: Buy", "Instruction: Sell"],
  },
  {
    name: "raydium_amm_v4",
    programId: RAYDIUM_AMM_V4_PROGRAM_ID,
    enabled: true,
    swapMarkers: ["ray_log"],
  },
  {
    // PumpSwap: pump.fun's own AMM (distinct program from the bonding-curve
    // "pumpfun" entry above). Verified Anchor instruction-name log markers,
    // same pattern as pump.fun bonding curve (Stage 5A research, confirmed
    // against a real finalized mainnet tx -- see PUMPSWAP_PROGRAM_ID comment
    // in packages/shared/src/constants.ts). This entry only answers "worth a
    // detailed parse?" -- the dedicated PumpSwap parser in rpc.ts
    // (getPumpSwapTxDetails) does the real signer-restricted decoding,
    // including rejecting ambiguous/multi-signer transactions.
    name: "pumpswap",
    programId: PUMPSWAP_PROGRAM_ID,
    enabled: true,
    swapMarkers: ["Instruction: Buy", "Instruction: Sell"],
  },
];

export function findDexEntry(programId: string): DexRegistryEntry | undefined {
  return DEX_REGISTRY.find((entry) => entry.programId === programId && entry.enabled);
}

/** Cheap sync check -- tidak ada network/RPC call, cuma substring match atas
 * log lines yang sudah datang lewat notifikasi WS. Reject cepat kalau tx error
 * atau tidak ada marker yang cocok. */
export function looksLikeCandidateSwap(entry: DexRegistryEntry, logs: string[], err: unknown): boolean {
  if (err) return false;
  return logs.some((line) => entry.swapMarkers.some((marker) => line.includes(marker)));
}
