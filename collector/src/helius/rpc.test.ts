import { describe, expect, it, vi } from "vitest";

// Mock @solana/web3.js's Connection so getBroadSwapTxDetails can be tested
// deterministically against a synthetic parsed-transaction fixture -- no real
// RPC call, no live mainnet dependency (Stage 4 correctness must be provable
// with synthetic fixtures per TASK step 20).
const getParsedTransactionMock = vi.fn();

vi.mock("@solana/web3.js", () => {
  class FakePublicKey {
    constructor(private readonly value: string) {}
    toBase58() {
      return this.value;
    }
  }
  class FakeConnection {
    getParsedTransaction(...args: unknown[]) {
      return getParsedTransactionMock(...args);
    }
    getParsedAccountInfo() {
      return Promise.resolve({ value: null });
    }
    getTokenSupply() {
      return Promise.resolve({ value: { amount: "0" } });
    }
    getParsedProgramAccounts() {
      return Promise.resolve([]);
    }
  }
  return { Connection: FakeConnection, PublicKey: FakePublicKey };
});

const NATIVE_SOL_MINT = "So11111111111111111111111111111111111111112";
const TOKEN_MINT = "TokenMintExampleAAAAAAAAAAAAAAAAAAAAAAAAAAA";

// Wallet NOT present in any smart_wallets fixture -- the arbitrary-wallet case.
const ARBITRARY_WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const OTHER_ACCOUNT = "5q5V4ny8N9tya4LrpuFXfvxDrxG4W2gUcQfSPfW3dV5W";

function buildAccountKeys(pubkeys: string[]) {
  return pubkeys.map((p) => ({ pubkey: { toBase58: () => p } }));
}

const { getBroadSwapTxDetails, getPumpSwapTxDetails } = await import("./rpc.js");

const WSOL_MINT = NATIVE_SOL_MINT;
const OTHER_SIGNER = "9zNQRsGSNqm9v3ZzQ9LDYNL8bfDHXnRfP3GwYqLDQEqz";
const VAULT_ACCOUNT = "VauLtAccountNotASignerAAAAAAAAAAAAAAAAAAAAA";
const FEE_ACCOUNT = "FeeAccountNotASignerAAAAAAAAAAAAAAAAAAAAAAA";

function signerKey(pubkey: string, signer: boolean) {
  return { pubkey: { toBase58: () => pubkey }, signer };
}

describe("getPumpSwapTxDetails — signer-restricted parser (Stage 5B)", () => {
  it("(A) one trader signer + one isolated WSOL leg parses successfully, tagged quoteAmountIsolated=true", async () => {
    getParsedTransactionMock.mockResolvedValue({
      slot: 100,
      blockTime: 1700000100,
      transaction: {
        message: { accountKeys: [signerKey(ARBITRARY_WALLET, true), signerKey(VAULT_ACCOUNT, false)] },
      },
      meta: {
        logMessages: ["Program log: Instruction: Buy"],
        preBalances: [2_000_000_000, 0],
        postBalances: [1_800_000_000, 0],
        preTokenBalances: [{ owner: ARBITRARY_WALLET, mint: WSOL_MINT, uiTokenAmount: { uiAmount: 2 } }],
        postTokenBalances: [
          { owner: ARBITRARY_WALLET, mint: WSOL_MINT, uiTokenAmount: { uiAmount: 0.5 } },
          { owner: ARBITRARY_WALLET, mint: TOKEN_MINT, uiTokenAmount: { uiAmount: 500 } },
        ],
      },
    });

    const result = await getPumpSwapTxDetails("sig-pumpswap-a");
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.details.traderAddress).toBe(ARBITRARY_WALLET);
      expect(result.details.inputMint).toBe(NATIVE_SOL_MINT);
      expect(result.details.outputMint).toBe(TOKEN_MINT);
      expect(result.details.inputAmount).toBeCloseTo(1.5); // WSOL delta, not raw lamports
      expect(result.details.outputAmount).toBe(500);
      expect(result.details.quoteAmountIsolated).toBe(true);
    }
  });

  it("(B) vault/fee accounts show balance changes but are NOT signers -- ignored, real signer-trader still found", async () => {
    getParsedTransactionMock.mockResolvedValue({
      slot: 101,
      blockTime: 1700000101,
      transaction: {
        message: {
          accountKeys: [
            signerKey(ARBITRARY_WALLET, true),
            signerKey(VAULT_ACCOUNT, false),
            signerKey(FEE_ACCOUNT, false),
          ],
        },
      },
      meta: {
        logMessages: ["Program log: Instruction: Sell"],
        preBalances: [500_000_000, 0, 0],
        postBalances: [500_000_000, 0, 0],
        preTokenBalances: [
          { owner: ARBITRARY_WALLET, mint: TOKEN_MINT, uiTokenAmount: { uiAmount: 1000 } },
          { owner: VAULT_ACCOUNT, mint: WSOL_MINT, uiTokenAmount: { uiAmount: 50 } },
          { owner: FEE_ACCOUNT, mint: TOKEN_MINT, uiTokenAmount: { uiAmount: 5 } },
        ],
        postTokenBalances: [
          { owner: ARBITRARY_WALLET, mint: TOKEN_MINT, uiTokenAmount: { uiAmount: 0 } },
          { owner: ARBITRARY_WALLET, mint: WSOL_MINT, uiTokenAmount: { uiAmount: 1 } },
          // Vault/fee accounts DO show real balance changes -- but they are not
          // signers, so must never be mistaken for the trader.
          { owner: VAULT_ACCOUNT, mint: WSOL_MINT, uiTokenAmount: { uiAmount: 51 } },
          { owner: FEE_ACCOUNT, mint: TOKEN_MINT, uiTokenAmount: { uiAmount: 7 } },
        ],
      },
    });

    const result = await getPumpSwapTxDetails("sig-pumpswap-b");
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.details.traderAddress).toBe(ARBITRARY_WALLET);
      expect(result.details.inputMint).toBe(TOKEN_MINT);
      expect(result.details.outputMint).toBe(NATIVE_SOL_MINT);
    }
  });

  it("(C) two independent trader signers in one tx -- rejected as UNSUPPORTED_MULTI_HOP, no event guessed", async () => {
    getParsedTransactionMock.mockResolvedValue({
      slot: 102,
      blockTime: 1700000102,
      transaction: {
        message: { accountKeys: [signerKey(ARBITRARY_WALLET, true), signerKey(OTHER_SIGNER, true)] },
      },
      meta: {
        logMessages: ["Program log: Instruction: Sell", "Program log: Instruction: Buy"],
        preBalances: [500_000_000, 500_000_000],
        postBalances: [500_000_000, 500_000_000],
        preTokenBalances: [
          { owner: ARBITRARY_WALLET, mint: TOKEN_MINT, uiTokenAmount: { uiAmount: 1000 } },
          { owner: OTHER_SIGNER, mint: WSOL_MINT, uiTokenAmount: { uiAmount: 2 } },
        ],
        postTokenBalances: [
          { owner: ARBITRARY_WALLET, mint: TOKEN_MINT, uiTokenAmount: { uiAmount: 0 } },
          { owner: ARBITRARY_WALLET, mint: WSOL_MINT, uiTokenAmount: { uiAmount: 1 } },
          { owner: OTHER_SIGNER, mint: WSOL_MINT, uiTokenAmount: { uiAmount: 1 } },
          { owner: OTHER_SIGNER, mint: TOKEN_MINT, uiTokenAmount: { uiAmount: 300 } },
        ],
      },
    });

    const result = await getPumpSwapTxDetails("sig-pumpswap-c");
    expect(result).toEqual({ status: "rejected", reason: "UNSUPPORTED_MULTI_HOP" });
  });

  it("(D) documents the same multi-swap-leg case is rejected as unsupported (not silently picking 'first')", async () => {
    // Structurally identical evidence to the real verified tx described in
    // Stage 5A (two distinct signers, two distinct swap legs, one signature) --
    // covered by test (C) above; this test just pins the reason string.
    getParsedTransactionMock.mockResolvedValue({
      slot: 103,
      blockTime: 1700000103,
      transaction: { message: { accountKeys: [signerKey(ARBITRARY_WALLET, true), signerKey(OTHER_SIGNER, true)] } },
      meta: {
        logMessages: ["Program log: Instruction: Sell", "Program log: Instruction: Buy"],
        preBalances: [0, 0],
        postBalances: [0, 0],
        preTokenBalances: [
          { owner: ARBITRARY_WALLET, mint: TOKEN_MINT, uiTokenAmount: { uiAmount: 1000 } },
          { owner: OTHER_SIGNER, mint: WSOL_MINT, uiTokenAmount: { uiAmount: 2 } },
        ],
        postTokenBalances: [
          { owner: ARBITRARY_WALLET, mint: TOKEN_MINT, uiTokenAmount: { uiAmount: 0 } },
          { owner: ARBITRARY_WALLET, mint: WSOL_MINT, uiTokenAmount: { uiAmount: 1 } },
          { owner: OTHER_SIGNER, mint: WSOL_MINT, uiTokenAmount: { uiAmount: 1 } },
          { owner: OTHER_SIGNER, mint: TOKEN_MINT, uiTokenAmount: { uiAmount: 300 } },
        ],
      },
    });
    const result = await getPumpSwapTxDetails("sig-pumpswap-d");
    expect(result.status).toBe("rejected");
    if (result.status === "rejected") expect(result.reason).toBe("UNSUPPORTED_MULTI_HOP");
  });

  it("(E) a PumpSwap program interaction with no Buy/Sell log marker is ignored cleanly as NOT_A_SWAP", async () => {
    getParsedTransactionMock.mockResolvedValue({
      slot: 104,
      blockTime: 1700000104,
      transaction: { message: { accountKeys: [signerKey(ARBITRARY_WALLET, true)] } },
      meta: {
        logMessages: ["Program log: Instruction: Withdraw"],
        preBalances: [0],
        postBalances: [0],
        preTokenBalances: [],
        postTokenBalances: [],
      },
    });
    const result = await getPumpSwapTxDetails("sig-pumpswap-e");
    expect(result).toEqual({ status: "rejected", reason: "NOT_A_SWAP" });
  });

  it("(F) a malformed/truncated transaction (no meta) is rejected cleanly, never throws", async () => {
    getParsedTransactionMock.mockResolvedValue({ slot: 105, transaction: { message: { accountKeys: [] } } });
    await expect(getPumpSwapTxDetails("sig-pumpswap-f")).resolves.toEqual({ status: "rejected", reason: "MALFORMED" });
  });

  it("(G) real mainnet shape: a failed multi-DEX aggregator route that touched PumpSwap's Sell path is rejected as TX_FAILED, not guessed as ambiguous/malformed", async () => {
    // Sanitized structural shape from a real mainnet signature (hotfix
    // verification, 2026-09-16): getSignaturesForAddress against the
    // PumpSwap program ID also returns txs where PumpSwap is only one hop of
    // a larger aggregator route (here: Meteora DLMM -> PumpSwap Sell ->
    // reward program) that ultimately failed on-chain
    // (meta.err = {InstructionError: [2, {Custom: 666}]}). Because the tx
    // reverted, preTokenBalances/postTokenBalances are identical for every
    // account even though the log line "Instruction: Sell" is present from
    // the attempted (reverted) inner call. Before this hotfix there was no
    // meta.err check, so this real shape fell through to the balance-delta
    // logic, found zero real deltas, and was rejected for the wrong reason.
    getParsedTransactionMock.mockResolvedValue({
      slot: 107,
      blockTime: 1700000107,
      transaction: {
        message: { accountKeys: [signerKey(ARBITRARY_WALLET, true), signerKey(VAULT_ACCOUNT, false)] },
      },
      meta: {
        err: { InstructionError: [2, { Custom: 666 }] },
        logMessages: ["Program log: Instruction: Sell"],
        preBalances: [20_147_935_089, 1_447_680],
        postBalances: [20_147_930_089, 1_447_680],
        preTokenBalances: [
          { owner: ARBITRARY_WALLET, mint: TOKEN_MINT, uiTokenAmount: { uiAmount: 494.688521 } },
          { owner: ARBITRARY_WALLET, mint: WSOL_MINT, uiTokenAmount: { uiAmount: 43.266902842 } },
        ],
        postTokenBalances: [
          // Identical to pre -- the transaction reverted, no real transfer happened.
          { owner: ARBITRARY_WALLET, mint: TOKEN_MINT, uiTokenAmount: { uiAmount: 494.688521 } },
          { owner: ARBITRARY_WALLET, mint: WSOL_MINT, uiTokenAmount: { uiAmount: 43.266902842 } },
        ],
      },
    });

    const result = await getPumpSwapTxDetails("sig-pumpswap-g-real-failed-route");
    expect(result).toEqual({ status: "rejected", reason: "TX_FAILED" });
  });

  it("no signer shows an isolatable WSOL leg -- rejected as AMBIGUOUS_SWAP, never falls back to raw lamport delta", async () => {
    getParsedTransactionMock.mockResolvedValue({
      slot: 106,
      blockTime: 1700000106,
      transaction: { message: { accountKeys: [signerKey(ARBITRARY_WALLET, true)] } },
      meta: {
        logMessages: ["Program log: Instruction: Buy"],
        preBalances: [2_000_000_000],
        postBalances: [1_800_000_000], // real lamport delta exists, but no WSOL token-account evidence
        preTokenBalances: [],
        postTokenBalances: [{ owner: ARBITRARY_WALLET, mint: TOKEN_MINT, uiTokenAmount: { uiAmount: 500 } }],
      },
    });
    const result = await getPumpSwapTxDetails("sig-pumpswap-noisolate");
    expect(result).toEqual({ status: "rejected", reason: "AMBIGUOUS_SWAP" });
  });

  it("wallet independence: no smart_wallets-style address is referenced anywhere in this parser's logic (structural — takes an arbitrary signature/wallet with no allowlist parameter)", async () => {
    // getPumpSwapTxDetails's signature takes only a tx signature -- there is no
    // wallet-address parameter for it to filter by, structurally distinct from
    // getWalletTradeDetails(signature, walletAddress). ARBITRARY_WALLET here is
    // deliberately not present in any smart_wallets fixture in this repo.
    getParsedTransactionMock.mockResolvedValue({
      slot: 107,
      blockTime: 1700000107,
      transaction: { message: { accountKeys: [signerKey(ARBITRARY_WALLET, true)] } },
      meta: {
        logMessages: ["Program log: Instruction: Buy"],
        preBalances: [0],
        postBalances: [0],
        preTokenBalances: [{ owner: ARBITRARY_WALLET, mint: WSOL_MINT, uiTokenAmount: { uiAmount: 2 } }],
        postTokenBalances: [
          { owner: ARBITRARY_WALLET, mint: WSOL_MINT, uiTokenAmount: { uiAmount: 1 } },
          { owner: ARBITRARY_WALLET, mint: TOKEN_MINT, uiTokenAmount: { uiAmount: 42 } },
        ],
      },
    });
    const result = await getPumpSwapTxDetails("sig-pumpswap-wallet-independent");
    expect(result.status).toBe("ok");
  });
});

describe("getBroadSwapTxDetails — arbitrary wallet, no smart_wallets lookup", () => {
  it("detects a BUY (SOL -> token) from a wallet not on any tracked list, converting to UI units", async () => {
    getParsedTransactionMock.mockResolvedValue({
      slot: 42,
      blockTime: 1700000000,
      transaction: { message: { accountKeys: buildAccountKeys([ARBITRARY_WALLET, OTHER_ACCOUNT]) } },
      meta: {
        preBalances: [2_000_000_000, 0],
        postBalances: [500_000_000, 0], // wallet spent 1.5 SOL
        preTokenBalances: [],
        postTokenBalances: [
          { owner: ARBITRARY_WALLET, mint: TOKEN_MINT, uiTokenAmount: { uiAmount: 123456 } },
        ],
      },
    });

    const result = await getBroadSwapTxDetails("sig-buy-1");
    expect(result).not.toBeNull();
    expect(result?.traderAddress).toBe(ARBITRARY_WALLET);
    expect(result?.inputMint).toBe(NATIVE_SOL_MINT);
    expect(result?.outputMint).toBe(TOKEN_MINT);
    expect(result?.inputAmount).toBeCloseTo(1.5); // UI units, not lamports
    expect(result?.outputAmount).toBe(123456);
    expect(result?.slot).toBe(42);
  });

  it("detects a SELL (token -> SOL)", async () => {
    getParsedTransactionMock.mockResolvedValue({
      slot: 43,
      blockTime: 1700000001,
      transaction: { message: { accountKeys: buildAccountKeys([ARBITRARY_WALLET]) } },
      meta: {
        preBalances: [500_000_000],
        postBalances: [1_500_000_000], // wallet received 1 SOL
        preTokenBalances: [{ owner: ARBITRARY_WALLET, mint: TOKEN_MINT, uiTokenAmount: { uiAmount: 1000 } }],
        postTokenBalances: [{ owner: ARBITRARY_WALLET, mint: TOKEN_MINT, uiTokenAmount: { uiAmount: 0 } }],
      },
    });

    const result = await getBroadSwapTxDetails("sig-sell-1");
    expect(result?.inputMint).toBe(TOKEN_MINT);
    expect(result?.outputMint).toBe(NATIVE_SOL_MINT);
    expect(result?.inputAmount).toBe(1000);
    expect(result?.outputAmount).toBeCloseTo(1);
  });

  it("rejects a token-to-token style ambiguous pattern (two mints changed) cleanly", async () => {
    getParsedTransactionMock.mockResolvedValue({
      slot: 44,
      blockTime: 1700000002,
      transaction: { message: { accountKeys: buildAccountKeys([ARBITRARY_WALLET]) } },
      meta: {
        preBalances: [500_000_000],
        postBalances: [500_000_000],
        preTokenBalances: [{ owner: ARBITRARY_WALLET, mint: TOKEN_MINT, uiTokenAmount: { uiAmount: 1000 } }],
        postTokenBalances: [
          { owner: ARBITRARY_WALLET, mint: TOKEN_MINT, uiTokenAmount: { uiAmount: 0 } },
          { owner: ARBITRARY_WALLET, mint: "AnotherMintBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB", uiTokenAmount: { uiAmount: 5 } },
        ],
      },
    });

    const result = await getBroadSwapTxDetails("sig-ambiguous-1");
    expect(result).toBeNull();
  });

  it("returns null for a malformed/missing transaction (RPC returned nothing)", async () => {
    // getParsedTransactionWithRetry retries (with real backoff delays) while
    // the RPC keeps returning null before giving up -- genuine behavior being
    // exercised here, so this one test needs a longer-than-default timeout.
    getParsedTransactionMock.mockResolvedValue(null);
    const result = await getBroadSwapTxDetails("sig-missing-1");
    expect(result).toBeNull();
  }, 10_000);
});
