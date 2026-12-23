import { Connection, PublicKey } from "@solana/web3.js";
import { NATIVE_SOL_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solanahunter/shared";
import { config } from "../config.js";

export const connection = new Connection(config.heliusRpcUrl, {
  commitment: "confirmed",
  disableRetryOnRateLimit: true,
});
const fallbackConnection = new Connection(config.fallbackRpcUrl, {
  commitment: "confirmed",
  disableRetryOnRateLimit: true,
});

function isRateLimitError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("429") || message.toLowerCase().includes("too many requests");
}

async function withRpcFallback<T>(operation: (rpc: Connection) => Promise<T>): Promise<T> {
  try {
    return await operation(connection);
  } catch (error) {
    if (!isRateLimitError(error)) throw error;
    console.warn("[rpc] Helius rate-limited, memakai Solana public RPC");
    return operation(fallbackConnection);
  }
}

export interface MintAuthorities {
  mintAuthorityRevoked: boolean;
  freezeAuthorityRevoked: boolean;
}

export async function getMintAuthorities(mintAddress: string): Promise<MintAuthorities> {
  const info = await withRpcFallback((rpc) => rpc.getParsedAccountInfo(new PublicKey(mintAddress)));
  const parsed = (info.value?.data as { parsed?: { info?: Record<string, unknown> } } | undefined)
    ?.parsed?.info;
  return {
    mintAuthorityRevoked: !parsed?.mintAuthority,
    freezeAuthorityRevoked: !parsed?.freezeAuthority,
  };
}

export interface NewTokenTxDetails {
  mintAddress: string | null;
  deployerAddress: string | null;
  blockTime: string | null;
}

const TX_FETCH_ATTEMPTS = 5;
const TX_FETCH_BASE_DELAY_MS = 500;

// Notifikasi WebSocket confirmed bisa tiba sedikit lebih cepat daripada transaksi
// tersedia di node RPC lain (terutama saat WS fallback publik dan RPC tetap Helius).
// Tanpa retry, event valid diam-diam menghasilkan tx=null lalu token terlewat.
async function getParsedTransactionWithRetry(signature: string) {
  let lastError: unknown;

  for (let attempt = 1; attempt <= TX_FETCH_ATTEMPTS; attempt += 1) {
    try {
      const tx = await withRpcFallback((rpc) =>
        rpc.getParsedTransaction(signature, { maxSupportedTransactionVersion: 0 }),
      );
      if (tx) return tx;
    } catch (error) {
      lastError = error;
    }

    if (attempt < TX_FETCH_ATTEMPTS) {
      await new Promise((resolve) => setTimeout(resolve, TX_FETCH_BASE_DELAY_MS * attempt));
    }
  }

  if (lastError) throw lastError;
  return null;
}

// Satu getParsedTransaction dipakai buat ambil mint address (dari postTokenBalances)
// dan deployer (fee payer = signer pertama, proxy karena parsing full pump.fun IDL
// account layout di luar scope fase 2).
export async function getNewTokenTxDetails(signature: string): Promise<NewTokenTxDetails> {
  const tx = await getParsedTransactionWithRetry(signature);
  // Mint token baru = mint yang belum punya token balance sebelum tx ini (akun
  // bonding-curve-nya baru dibuat di tx yang sama). Index [0] tidak reliabel karena
  // urutan postTokenBalances tidak dijamin taruh mint baru duluan (bisa ke-mix sama
  // WSOL/USDC yang ikut kebawa di tx yang sama).
  const preMints = new Set((tx?.meta?.preTokenBalances ?? []).map((b) => b.mint));
  const newBalance = tx?.meta?.postTokenBalances?.find((b) => !preMints.has(b.mint));
  const mintAddress = newBalance?.mint ?? tx?.meta?.postTokenBalances?.[0]?.mint ?? null;
  const feePayer = tx?.transaction.message.accountKeys[0]?.pubkey;
  return {
    mintAddress,
    deployerAddress: feePayer ? feePayer.toBase58() : null,
    blockTime: tx?.blockTime ? new Date(tx.blockTime * 1000).toISOString() : null,
  };
}

// Tx MigrateV2 punya banyak entry postTokenBalances (vault pool, wallet pemicu
// migrasi, dst), tapi cuma SATU mint yang bukan SOL/WSOL -- itu mint yang lagi
// dimigrasi. Sama pola "cari mint yang beda" kayak getNewTokenTxDetails di atas.
export async function getMigratedMint(signature: string): Promise<string | null> {
  const tx = await getParsedTransactionWithRetry(signature);
  const balance = tx?.meta?.postTokenBalances?.find((b) => b.mint !== NATIVE_SOL_MINT);
  return balance?.mint ?? null;
}

export interface WalletTradeDetails {
  side: "buy" | "sell";
  tokenMint: string;
  amountSol: number;
  amountToken: number;
  blockTime: string | null;
}

export interface WalletFundingTransfer {
  targetAddress: string;
  amountSol: number;
  blockTime: string | null;
}

const LAMPORTS_PER_SOL = 1_000_000_000;

/**
 * Tentukan buy/sell dari satu transaksi milik walletAddress dengan bandingkan
 * pre/post SOL balance dan pre/post token balance milik wallet itu sendiri.
 * Return null kalau bukan pola swap sederhana (mis. lebih dari satu mint berubah)
 * — di-skip, bukan tebak-tebakan.
 */
export async function getWalletTradeDetails(
  signature: string,
  walletAddress: string,
): Promise<WalletTradeDetails | null> {
  const tx = await getParsedTransactionWithRetry(signature);
  if (!tx?.meta) return null;

  const accountKeys = tx.transaction.message.accountKeys.map((k) => k.pubkey.toBase58());
  const walletIndex = accountKeys.indexOf(walletAddress);
  if (walletIndex === -1) return null;

  const solChangeLamports =
    tx.meta.postBalances[walletIndex] - tx.meta.preBalances[walletIndex];

  const preTokenByMint = new Map(
    tx.meta.preTokenBalances
      ?.filter((b) => b.owner === walletAddress)
      .map((b) => [b.mint, Number(b.uiTokenAmount.uiAmount ?? 0)]) ?? [],
  );
  const postTokenBalances =
    tx.meta.postTokenBalances?.filter((b) => b.owner === walletAddress) ?? [];

  const changedMints = postTokenBalances
    .map((b) => ({
      mint: b.mint,
      delta: Number(b.uiTokenAmount.uiAmount ?? 0) - (preTokenByMint.get(b.mint) ?? 0),
    }))
    .filter((c) => Math.abs(c.delta) > 0);

  if (changedMints.length !== 1) return null;

  const { mint, delta } = changedMints[0];
  const side: "buy" | "sell" = delta > 0 ? "buy" : "sell";

  return {
    side,
    tokenMint: mint,
    amountSol: Math.abs(solChangeLamports) / LAMPORTS_PER_SOL,
    amountToken: Math.abs(delta),
    blockTime: tx.blockTime ? new Date(tx.blockTime * 1000).toISOString() : null,
  };
}

/** Extract direct native-SOL transfers sent by a tracked wallet. These edges are
 * evidence for clustering, not proof of common ownership. */
export async function getWalletFundingTransfers(
  signature: string,
  sourceAddress: string,
): Promise<WalletFundingTransfer[]> {
  const tx = await getParsedTransactionWithRetry(signature);
  if (!tx?.meta) return [];

  const instructions = [
    ...tx.transaction.message.instructions,
    ...(tx.meta.innerInstructions ?? []).flatMap((group) => group.instructions),
  ];
  const seen = new Set<string>();
  const transfers: WalletFundingTransfer[] = [];

  for (const instruction of instructions) {
    if (!("parsed" in instruction)) continue;
    const parsed = instruction.parsed as { type?: string; info?: Record<string, unknown> };
    if (parsed.type !== "transfer") continue;
    const info = parsed.info ?? {};
    if (info.source !== sourceAddress || typeof info.destination !== "string") continue;
    const lamports = Number(info.lamports ?? 0);
    if (!Number.isFinite(lamports) || lamports <= 0) continue;
    const key = `${info.destination}:${lamports}`;
    if (seen.has(key)) continue;
    seen.add(key);
    transfers.push({
      targetAddress: info.destination,
      amountSol: lamports / LAMPORTS_PER_SOL,
      blockTime: tx.blockTime ? new Date(tx.blockTime * 1000).toISOString() : null,
    });
  }
  return transfers;
}

export interface BroadSwapTxDetails {
  traderAddress: string;
  inputMint: string;
  outputMint: string;
  inputAmount: number;
  outputAmount: number;
  slot: number | null;
  blockTime: string | null;
  pool?: string | null;
  /** true only when the SOL/WSOL-side amount was isolated defensibly (e.g.
   * from a WSOL token-account balance delta) rather than derived from a raw
   * native-SOL lamport delta, which can include tx fee/priority
   * fee/rent/other-instruction effects (see FINAL REPORT bagian F). Consumers
   * (a1-engine enrich.ts) use this to decide whether quoteAmount is trustworthy
   * enough to multiply against a fresh SOL/USD reference. Defaults to false
   * for the generic (pre-existing) heuristic below, which never claims this. */
  quoteAmountIsolated: boolean;
}

/**
 * Generalisasi dari getWalletTradeDetails: TIDAK menerima/mencari walletAddress
 * tertentu -- scan SEMUA account key di transaksi untuk menemukan SATU akun yang
 * polanya cocok "pedagang swap" (persis satu mint token berubah saldonya, dan
 * saldo SOL akun itu juga berubah berlawanan arah). Dipakai broadSwapSubscriber
 * untuk mendeteksi swap dari wallet MANA PUN -- sengaja TIDAK melakukan query
 * apa pun ke smart_wallets (lihat broadSwapSubscriber.ts & test terkait).
 *
 * Kalau lebih dari satu akun cocok pola itu (mis. tx agregator multi-hop yang
 * menyentuh >1 wallet trader sekaligus) atau tidak ada satu pun yang cocok,
 * fungsi ini return null -- konsisten dengan precedent getWalletTradeDetails
 * ("skip, bukan tebak-tebakan") ketika pola tidak sederhana.
 */
export async function getBroadSwapTxDetails(signature: string): Promise<BroadSwapTxDetails | null> {
  const tx = await getParsedTransactionWithRetry(signature);
  if (!tx?.meta) return null;

  const accountKeys = tx.transaction.message.accountKeys.map((k) => k.pubkey.toBase58());

  const preTokenByOwnerMint = new Map<string, Map<string, number>>();
  for (const b of tx.meta.preTokenBalances ?? []) {
    if (!b.owner) continue;
    const byMint = preTokenByOwnerMint.get(b.owner) ?? new Map<string, number>();
    byMint.set(b.mint, Number(b.uiTokenAmount.uiAmount ?? 0));
    preTokenByOwnerMint.set(b.owner, byMint);
  }

  const postByOwner = new Map<string, { mint: string; uiAmount: number }[]>();
  for (const b of tx.meta.postTokenBalances ?? []) {
    if (!b.owner) continue;
    const list = postByOwner.get(b.owner) ?? [];
    list.push({ mint: b.mint, uiAmount: Number(b.uiTokenAmount.uiAmount ?? 0) });
    postByOwner.set(b.owner, list);
  }

  const candidates: BroadSwapTxDetails[] = [];

  for (const [owner, postBalances] of postByOwner) {
    const walletIndex = accountKeys.indexOf(owner);
    if (walletIndex === -1) continue; // owner bukan signer/account langsung di tx ini

    const preByMint = preTokenByOwnerMint.get(owner) ?? new Map<string, number>();
    const changedMints = postBalances
      .map((b) => ({ mint: b.mint, delta: b.uiAmount - (preByMint.get(b.mint) ?? 0) }))
      .filter((c) => Math.abs(c.delta) > 0);

    if (changedMints.length !== 1) continue;

    const solChangeLamports = tx.meta.postBalances[walletIndex] - tx.meta.preBalances[walletIndex];
    if (solChangeLamports === 0) continue; // bukan trade SOL<->token yang sederhana

    const { mint, delta } = changedMints[0];
    const isBuy = delta > 0; // token bertambah -> SOL dibayarkan (harus berkurang)
    if (isBuy && solChangeLamports >= 0) continue;
    if (!isBuy && solChangeLamports <= 0) continue;

    candidates.push({
      traderAddress: owner,
      inputMint: isBuy ? NATIVE_SOL_MINT : mint,
      outputMint: isBuy ? mint : NATIVE_SOL_MINT,
      inputAmount: isBuy ? Math.abs(solChangeLamports) / LAMPORTS_PER_SOL : Math.abs(delta),
      outputAmount: isBuy ? Math.abs(delta) : Math.abs(solChangeLamports) / LAMPORTS_PER_SOL,
      slot: tx.slot ?? null,
      blockTime: tx.blockTime ? new Date(tx.blockTime * 1000).toISOString() : null,
      // Generic heuristic (pump.fun bonding curve / Raydium AMM v4, Stage 4):
      // SOL side comes from the raw native lamport delta, which includes tx
      // fee/priority fee/rent -- NOT isolated. Known, pre-existing limitation,
      // unchanged by Stage 5B (see FINAL REPORT bagian F).
      quoteAmountIsolated: false,
    });
  }

  if (candidates.length !== 1) return null;
  return candidates[0];
}

// --------------------------------------------------------------------------
// Stage 5B: PumpSwap dedicated parser.
//
// WHY a separate function instead of reusing getBroadSwapTxDetails: PumpSwap
// transactions routinely touch 7+ token-balance-changing accounts per swap
// (pool base/quote vaults, protocol fee, creator fee, referral fee, plus the
// trader) -- the generic heuristic above ("exactly one owner with exactly one
// changed mint + opposing SOL delta") is known-insufficient here (Stage 5A
// research) because several of those non-trader accounts can *also* look like
// a one-changed-mint pattern (e.g. a vault holding only the token side).
// getBroadSwapTxDetails also has no concept of restricting candidates to
// transaction signers, which is the actual fix needed (fee/vault accounts are
// never signers; the real trader always is).
//
// Real evidence used (Stage 5A, see PUMPSWAP_PROGRAM_ID comment in
// packages/shared/src/constants.ts): a real finalized mainnet PumpSwap tx
// contained TWO independent signers, each doing their own swap, in one
// transaction. So this parser must prove a UNIQUE one-trader-to-one-swap
// mapping before emitting anything -- ambiguous/multi-signer cases are
// rejected, never guessed (see PumpSwapRejectReason below).
export type PumpSwapRejectReason =
  | "MALFORMED"
  | "NOT_A_SWAP"
  | "AMBIGUOUS_SWAP"
  | "UNSUPPORTED_MULTI_HOP"
  | "TX_FAILED";

export type PumpSwapParseResult =
  | { status: "ok"; details: BroadSwapTxDetails }
  | { status: "rejected"; reason: PumpSwapRejectReason };

interface ParsedAccountKeyLike {
  pubkey: { toBase58(): string };
  signer?: boolean;
}

function isPumpSwapLogPresent(logMessages: string[] | null | undefined): boolean {
  if (!logMessages) return false;
  return logMessages.some((line) => line.includes("Instruction: Buy") || line.includes("Instruction: Sell"));
}

/**
 * Isolate the SOL-side amount of one signer's swap leg defensibly. Per TASK
 * step 6: a signer's raw native lamport delta (preBalance - postBalance)
 * conflates swap notional with tx fee/priority fee/rent/other-instruction
 * effects in the SAME transaction, so it is never used here. Instead this
 * looks for a WSOL (wrapped-SOL) TOKEN account owned by the signer and uses
 * ITS balance delta, which reflects only the swap's SOL leg. If the signer has
 * no WSOL token-balance entries at all, the SOL amount cannot be isolated
 * defensibly from available metadata -- returns undefined (caller must treat
 * this candidate as not-isolatable, never fall back to the raw lamport delta
 * for PumpSwap).
 */
function isolateSignerWsolDelta(
  owner: string,
  preTokenBalances: { owner?: string | null; mint: string; uiTokenAmount: { uiAmount: number | null } }[],
  postTokenBalances: { owner?: string | null; mint: string; uiTokenAmount: { uiAmount: number | null } }[],
): number | undefined {
  const preWsol = preTokenBalances
    .filter((b) => b.owner === owner && b.mint === NATIVE_SOL_MINT)
    .reduce((sum, b) => sum + (b.uiTokenAmount.uiAmount ?? 0), 0);
  const postWsolEntries = postTokenBalances.filter((b) => b.owner === owner && b.mint === NATIVE_SOL_MINT);
  if (postWsolEntries.length === 0 && preTokenBalances.every((b) => b.owner !== owner || b.mint !== NATIVE_SOL_MINT)) {
    // No WSOL token-account activity for this owner at all -- not isolatable.
    return undefined;
  }
  const postWsol = postWsolEntries.reduce((sum, b) => sum + (b.uiTokenAmount.uiAmount ?? 0), 0);
  const delta = postWsol - preWsol;
  return delta === 0 ? undefined : delta;
}

export async function getPumpSwapTxDetails(signature: string): Promise<PumpSwapParseResult> {
  let tx;
  try {
    tx = await getParsedTransactionWithRetry(signature);
  } catch {
    return { status: "rejected", reason: "MALFORMED" };
  }
  if (!tx?.meta) return { status: "rejected", reason: "MALFORMED" };

  // Real mainnet evidence (hotfix verification): getSignaturesForAddress
  // against the PumpSwap program ID also returns transactions where PumpSwap
  // was only one hop of a multi-DEX aggregator route (e.g. Meteora DLMM ->
  // PumpSwap Sell -> reward program) that ultimately FAILED on-chain
  // (tx.meta.err set). A failed transaction is reverted: preTokenBalances
  // and postTokenBalances are therefore identical for every account even
  // though the log still contains "Instruction: Sell"/"Buy" from the
  // attempted (but reverted) inner call. Without this check such a tx falls
  // through to the balance-delta logic below, finds zero real deltas, and
  // gets rejected for the wrong reason (or, worse, could coincidentally look
  // ambiguous). Reject explicitly and precisely here instead.
  if (tx.meta.err) {
    return { status: "rejected", reason: "TX_FAILED" };
  }

  // Step 3 already gates on the cheap log-marker filter before this is called,
  // but re-check here defensively -- this function must never throw and must
  // never claim a swap where there is genuinely no Buy/Sell instruction log
  // (e.g. some other PumpSwap instruction type, TASK step 22E).
  if (!isPumpSwapLogPresent(tx.meta.logMessages)) {
    return { status: "rejected", reason: "NOT_A_SWAP" };
  }

  const accountKeys = tx.transaction.message.accountKeys as unknown as ParsedAccountKeyLike[];
  const signerAddresses = accountKeys
    .filter((k) => k.signer === true)
    .map((k) => k.pubkey.toBase58());
  if (signerAddresses.length === 0) return { status: "rejected", reason: "MALFORMED" };

  const preTokenBalances = tx.meta.preTokenBalances ?? [];
  const postTokenBalances = tx.meta.postTokenBalances ?? [];

  const preByOwnerMint = new Map<string, Map<string, number>>();
  for (const b of preTokenBalances) {
    if (!b.owner) continue;
    const byMint = preByOwnerMint.get(b.owner) ?? new Map<string, number>();
    byMint.set(b.mint, Number(b.uiTokenAmount.uiAmount ?? 0));
    preByOwnerMint.set(b.owner, byMint);
  }
  const postByOwner = new Map<string, { mint: string; uiAmount: number }[]>();
  for (const b of postTokenBalances) {
    if (!b.owner) continue;
    const list = postByOwner.get(b.owner) ?? [];
    list.push({ mint: b.mint, uiAmount: Number(b.uiTokenAmount.uiAmount ?? 0) });
    postByOwner.set(b.owner, list);
  }

  const candidates: BroadSwapTxDetails[] = [];

  for (const signer of signerAddresses) {
    // Restrict entirely to signer accounts (TASK step 5): pool vaults,
    // protocol/creator/referral fee accounts never sign, so they are never
    // considered here even if their token balances also changed.
    const postBalances = postByOwner.get(signer) ?? [];
    const preByMint = preByOwnerMint.get(signer) ?? new Map<string, number>();

    const changedNonWsolMints = postBalances
      .filter((b) => b.mint !== NATIVE_SOL_MINT)
      .map((b) => ({ mint: b.mint, delta: b.uiAmount - (preByMint.get(b.mint) ?? 0) }))
      .filter((c) => Math.abs(c.delta) > 0);

    if (changedNonWsolMints.length !== 1) continue; // not an isolated one-mint swap for this signer

    const wsolDelta = isolateSignerWsolDelta(signer, preTokenBalances, postTokenBalances);
    if (wsolDelta === undefined) continue; // cannot defensibly isolate SOL side -- do not guess from lamports

    const { mint, delta } = changedNonWsolMints[0];
    const isBuy = delta > 0; // token increased -> WSOL should have decreased
    if (isBuy && wsolDelta >= 0) continue;
    if (!isBuy && wsolDelta <= 0) continue;

    candidates.push({
      traderAddress: signer,
      inputMint: isBuy ? NATIVE_SOL_MINT : mint,
      outputMint: isBuy ? mint : NATIVE_SOL_MINT,
      inputAmount: isBuy ? Math.abs(wsolDelta) : Math.abs(delta),
      outputAmount: isBuy ? Math.abs(delta) : Math.abs(wsolDelta),
      slot: tx.slot ?? null,
      blockTime: tx.blockTime ? new Date(tx.blockTime * 1000).toISOString() : null,
      // PumpSwap's public account-list position for the pool is not
      // confirmed against verified IDL/docs in this stage (TASK step 9) --
      // left undefined rather than inferred from mint/heuristic.
      pool: undefined,
      quoteAmountIsolated: true,
    });
  }

  if (candidates.length === 0) return { status: "rejected", reason: "AMBIGUOUS_SWAP" };
  // TASK step 7: a real PumpSwap transaction can bundle multiple independent
  // signers' swaps (Stage 5A evidence). raw_swap_events has UNIQUE(tx_signature)
  // (see db/migrations/0022) so today's persistence contract can only carry
  // ONE event per signature -- fail closed rather than arbitrarily picking one.
  if (candidates.length > 1) return { status: "rejected", reason: "UNSUPPORTED_MULTI_HOP" };

  return { status: "ok", details: candidates[0] };
}

export interface HolderStats {
  holderCount: number;
  top10HolderPct: number;
}

// Scan token account milik mint ini. Banyak token pump.fun sekarang di-mint lewat
// Token-2022 (bukan cuma legacy SPL Token), jadi kedua program dicek -- scan yang cuma
// nyentuh TOKEN_PROGRAM_ID legacy bakal diam-diam nemu 0 akun buat token Token-2022
// (bukan error, jadi gampang kelewat). getParsedProgramAccounts dipakai (bukan
// getProgramAccounts + baca byte manual) karena ukuran token account Token-2022
// bervariasi (ada extension), beda dari legacy yang selalu 165 byte.
async function getTokenAccountBalances(rpc: Connection, mintAddress: string): Promise<number[]> {
  const mintFilter = { memcmp: { offset: 0, bytes: mintAddress } };
  const [legacy, token2022] = await Promise.all([
    // dataSize:165 wajib buat program legacy -- tanpa itu Helius nolak scan-nya
    // ("too many accounts") karena saking banyaknya total akun di program ini
    // network-wide. Token-2022 belum sebesar itu jadi belum butuh dataSize filter,
    // tapi ukuran akunnya juga nggak tetap (tergantung extension per mint) jadi
    // sengaja gak difilter dataSize -- lihat README buat detail.
    rpc.getParsedProgramAccounts(new PublicKey(TOKEN_PROGRAM_ID), {
      filters: [{ dataSize: 165 }, mintFilter],
    }),
    rpc.getParsedProgramAccounts(new PublicKey(TOKEN_2022_PROGRAM_ID), {
      filters: [mintFilter],
    }),
  ]);

  return [...legacy, ...token2022]
    .map((acc) => {
      const parsed = acc.account.data as { parsed?: { info?: { tokenAmount?: { amount?: string } } } };
      return Number(parsed.parsed?.info?.tokenAmount?.amount ?? 0);
    })
    .filter((amount) => amount > 0);
}

async function getHolderStatsFrom(rpc: Connection, mintAddress: string): Promise<HolderStats> {
  const mint = new PublicKey(mintAddress);
  const supplyInfo = await rpc.getTokenSupply(mint);
  const totalSupply = Number(supplyInfo.value.amount);
  if (totalSupply === 0) return { holderCount: 0, top10HolderPct: 0 };

  const balances = (await getTokenAccountBalances(rpc, mintAddress)).sort((a, b) => b - a);
  const top10Sum = balances.slice(0, 10).reduce((sum, v) => sum + v, 0);

  return {
    holderCount: balances.length,
    top10HolderPct: (top10Sum / totalSupply) * 100,
  };
}

export async function getHolderStats(mintAddress: string): Promise<HolderStats> {
  return withRpcFallback((rpc) => getHolderStatsFrom(rpc, mintAddress));
}
