import { Connection, PublicKey, type ConfirmedSignatureInfo } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solanahunter/shared";
import { config } from "./config.js";

export const connection = new Connection(config.heliusRpcUrl, "confirmed");
const fallbackConnection = new Connection(config.fallbackRpcUrl, "confirmed");

function isRateLimited(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("429") || message.toLowerCase().includes("max usage");
}

async function withHistoryFallback<T>(operation: (rpc: Connection) => Promise<T>): Promise<T> {
  try { return await operation(connection); }
  catch (error) {
    if (!isRateLimited(error)) throw error;
    console.warn("[engine-rpc] Helius limit tercapai, discovery memakai public RPC");
    return operation(fallbackConnection);
  }
}

// Proxy umur wallet: 1x getSignaturesForAddress (limit 1000). Kalau hasil < 1000,
// riwayat lengkap kebaca — cek blockTime sig tertua. Kalau hasil = 1000 (riwayat
// lebih panjang dari itu), dianggap wallet lama tanpa paginate lebih jauh — murah
// tapi bisa salah untuk bot yang spam >1000 tx dalam sehari (didokumentasikan di README).
export async function isWalletFresh(walletAddress: string, maxAgeHours: number): Promise<boolean> {
  const sigs = await withHistoryFallback((rpc) => rpc.getSignaturesForAddress(new PublicKey(walletAddress), { limit: 1000 }));
  if (sigs.length === 0) return true;
  if (sigs.length === 1000) return false;
  const oldest = sigs[sigs.length - 1];
  if (!oldest.blockTime) return false;
  const ageMs = Date.now() - oldest.blockTime * 1000;
  return ageMs <= maxAgeHours * 60 * 60 * 1000;
}

const SIGNATURE_PAGE_LIMIT = 1000;
const MAX_SIGNATURE_PAGES = 5;
// "2 block pertama" ~ slot kreasi + 1 slot berikutnya (tiap slot ideal = 1 block).
const BUNDLING_SLOT_WINDOW = 1;

export interface EarlyBuyersResult {
  // false = riwayat mint address ini terlalu panjang buat ditelusuri sampai tx
  // kreasi dalam batas MAX_SIGNATURE_PAGES — status bundling tidak bisa dipastikan.
  determinable: boolean;
  uniqueBuyerWallets: string[];
}

// Telusuri mundur signature milik mint address sampai ketemu tx kreasi (paling tua),
// lalu ambil semua tx lain dalam window slot kreasi+1 ("2 block pertama") dan
// ekstrak wallet unik yang balance token-nya bertambah di tx tsb (= buyer).
export async function getEarlyBuyers(mintAddress: string): Promise<EarlyBuyersResult> {
  const mintPubkey = new PublicKey(mintAddress);
  let before: string | undefined;
  let allSigs: ConfirmedSignatureInfo[] = [];
  let reachedGenesis = false;

  for (let page = 0; page < MAX_SIGNATURE_PAGES; page++) {
    const batch = await withHistoryFallback((rpc) => rpc.getSignaturesForAddress(mintPubkey, {
      limit: SIGNATURE_PAGE_LIMIT,
      before,
    }));
    allSigs = allSigs.concat(batch);
    if (batch.length < SIGNATURE_PAGE_LIMIT) {
      reachedGenesis = true;
      break;
    }
    before = batch[batch.length - 1]?.signature;
  }

  if (!reachedGenesis || allSigs.length === 0) {
    return { determinable: false, uniqueBuyerWallets: [] };
  }

  const creationSig = allSigs[allSigs.length - 1];
  const creationSlot = creationSig.slot;

  const earlySigs = allSigs.filter(
    (s) =>
      s.slot <= creationSlot + BUNDLING_SLOT_WINDOW &&
      s.signature !== creationSig.signature &&
      !s.err,
  );

  const buyers = new Set<string>();
  for (const sig of earlySigs) {
    const buyer = await getBuyerWallet(sig.signature, mintAddress);
    if (buyer) buyers.add(buyer);
  }

  return { determinable: true, uniqueBuyerWallets: [...buyers] };
}

async function getBuyerWallet(signature: string, mintAddress: string): Promise<string | null> {
  const tx = await withHistoryFallback((rpc) => rpc.getParsedTransaction(signature, { maxSupportedTransactionVersion: 0 }));
  if (!tx?.meta) return null;

  const preByOwner = new Map(
    (tx.meta.preTokenBalances ?? [])
      .filter((b) => b.mint === mintAddress && b.owner)
      .map((b) => [b.owner as string, Number(b.uiTokenAmount.uiAmount ?? 0)]),
  );
  const postForMint = (tx.meta.postTokenBalances ?? []).filter((b) => b.mint === mintAddress && b.owner);

  const buyer = postForMint.find((b) => {
    const pre = preByOwner.get(b.owner as string) ?? 0;
    const post = Number(b.uiTokenAmount.uiAmount ?? 0);
    return post > pre;
  });
  return buyer?.owner ?? null;
}

/** Lightweight discovery path: sample recent successful transactions instead of
 * walking thousands of signatures back to token creation. Repeat appearances
 * across tokens provide the actual promotion evidence. */
export async function getRecentBuyerWallets(mintAddress: string, limit: number): Promise<string[]> {
  const signatures = await withHistoryFallback((rpc) => rpc.getSignaturesForAddress(
    new PublicKey(mintAddress), { limit },
  ));
  const buyers = new Set<string>();
  for (const signature of signatures) {
    if (signature.err) continue;
    try {
      const buyer = await getBuyerWallet(signature.signature, mintAddress);
      if (buyer) buyers.add(buyer);
    } catch (error) {
      if (!isRateLimited(error)) throw error;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return [...buyers];
}

// Sample top N holder (by balance) buat estimasi holder_age_distribution — bukan
// SEMUA holder, supaya jumlah RPC call (1x per wallet di isWalletFresh) tetap terbatas.
// Cek TOKEN_PROGRAM_ID (legacy) DAN TOKEN_2022_PROGRAM_ID -- banyak token pump.fun
// sekarang di-mint lewat Token-2022, scan yang cuma nyentuh legacy bakal diam-diam
// nemu 0 holder (bukan error). getParsedProgramAccounts dipakai (bukan getProgramAccounts
// + baca byte manual) karena ukuran token account Token-2022 bervariasi (ada extension).
export async function getTopHolderWallets(mintAddress: string, sampleSize: number): Promise<string[]> {
  const mintFilter = { memcmp: { offset: 0, bytes: mintAddress } };
  const [legacy, token2022] = await Promise.all([
    // dataSize:165 wajib buat program legacy -- tanpa itu Helius nolak scan-nya
    // ("too many accounts"). Token-2022 belum sebesar itu tapi ukuran akunnya juga
    // nggak tetap (tergantung extension per mint) jadi sengaja gak difilter dataSize.
    connection.getParsedProgramAccounts(new PublicKey(TOKEN_PROGRAM_ID), {
      filters: [{ dataSize: 165 }, mintFilter],
    }),
    connection.getParsedProgramAccounts(new PublicKey(TOKEN_2022_PROGRAM_ID), {
      filters: [mintFilter],
    }),
  ]);

  const holders = [...legacy, ...token2022]
    .map((acc) => {
      const parsed = acc.account.data as {
        parsed?: { info?: { owner?: string; tokenAmount?: { amount?: string } } };
      };
      return {
        owner: parsed.parsed?.info?.owner,
        amount: Number(parsed.parsed?.info?.tokenAmount?.amount ?? 0),
      };
    })
    .filter((h): h is { owner: string; amount: number } => !!h.owner && h.amount > 0)
    .sort((a, b) => b.amount - a.amount);

  return holders.slice(0, sampleSize).map((h) => h.owner);
}
