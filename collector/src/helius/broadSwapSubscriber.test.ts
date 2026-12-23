import { describe, expect, it, vi, beforeEach } from "vitest";
import type { LogsNotification } from "./wsClient.js";

const getBroadSwapTxDetailsMock = vi.fn();
const getPumpSwapTxDetailsMock = vi.fn();
vi.mock("./rpc.js", () => ({
  getBroadSwapTxDetails: (...args: unknown[]) => getBroadSwapTxDetailsMock(...args),
  getPumpSwapTxDetails: (...args: unknown[]) => getPumpSwapTxDetailsMock(...args),
}));

const insertRawSwapEventMock = vi.fn().mockResolvedValue(true);
const getActiveSmartWalletsMock = vi.fn();
vi.mock("../db.js", () => ({
  insertRawSwapEvent: (...args: unknown[]) => insertRawSwapEventMock(...args),
  // Diekspos di sini HANYA supaya test di bawah bisa membuktikan fungsi ini
  // TIDAK PERNAH dipanggil oleh jalur broad feed (negative assertion).
  getActiveSmartWallets: (...args: unknown[]) => getActiveSmartWalletsMock(...args),
}));

vi.mock("../metrics.js", () => ({ recordEvent: vi.fn() }));

const { BroadSwapFeed } = await import("./broadSwapSubscriber.js");
const { DEX_REGISTRY } = await import("./dexRegistry.js");

const PUMPFUN = DEX_REGISTRY[0];

function logsNotif(signature: string, logs: string[], err: unknown = null): LogsNotification {
  return { signature, err, logs };
}

// Alamat wallet arbitrer, TIDAK muncul di daftar/fixture smart_wallets mana
// pun di repo ini -- persis skenario yang diminta kriteria akseptasi
// "arbitrary wallet" di TASK.
const ARBITRARY_WALLET_NOT_IN_SMART_WALLETS = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";

const PUMPSWAP = DEX_REGISTRY.find((e) => e.name === "pumpswap")!;

beforeEach(() => {
  getBroadSwapTxDetailsMock.mockReset();
  getPumpSwapTxDetailsMock.mockReset();
  insertRawSwapEventMock.mockClear();
  getActiveSmartWalletsMock.mockClear();
});

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("BroadSwapFeed — arbitrary wallet, no smart_wallets dependency", () => {
  it("detects and forwards a swap from a wallet NOT in smart_wallets, without ever touching smart_wallets", async () => {
    getBroadSwapTxDetailsMock.mockResolvedValue({
      traderAddress: ARBITRARY_WALLET_NOT_IN_SMART_WALLETS,
      inputMint: "So11111111111111111111111111111111111111112",
      outputMint: "TokenMintExampleAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      inputAmount: 1.5,
      outputAmount: 123456,
      slot: 123,
      blockTime: new Date().toISOString(),
    });

    const feed = new BroadSwapFeed();
    feed.handleNotification(PUMPFUN, logsNotif("sig-arbitrary-1", ["Program log: Instruction: Buy"]));
    await flush();

    expect(getBroadSwapTxDetailsMock).toHaveBeenCalledWith("sig-arbitrary-1");
    expect(insertRawSwapEventMock).toHaveBeenCalledWith(
      expect.objectContaining({ trader_address: ARBITRARY_WALLET_NOT_IN_SMART_WALLETS, tx_signature: "sig-arbitrary-1" }),
    );
    const counters = feed.getCounters();
    expect(counters.eventsSentToA1).toBe(1);
    expect(counters.parsedSwaps).toBe(1);

    // Negative assertion, explicit: this code path never queries smart_wallets.
    expect(getActiveSmartWalletsMock).not.toHaveBeenCalled();
  });

  it("ignores an unsupported/unrecognized program safely (no crash, counted as ignored)", async () => {
    const feed = new BroadSwapFeed();
    const unknownEntry = { name: "unknown_dex", programId: "UnknownProgram11111111111111111111111111111", enabled: true, swapMarkers: ["never matches this text"] };
    feed.handleNotification(unknownEntry, logsNotif("sig-unknown-1", ["Program log: something else entirely"]));
    await flush();
    expect(feed.getCounters().ignoredEvents).toBe(1);
    expect(getBroadSwapTxDetailsMock).not.toHaveBeenCalled();
  });

  it("rejects malformed parse results cleanly (parser returns null)", async () => {
    getBroadSwapTxDetailsMock.mockResolvedValue(null);
    const feed = new BroadSwapFeed();
    feed.handleNotification(PUMPFUN, logsNotif("sig-malformed-1", ["Program log: Instruction: Sell"]));
    await flush();
    expect(feed.getCounters().parseFailures).toBe(1);
    expect(insertRawSwapEventMock).not.toHaveBeenCalled();
  });

  it("processes duplicate provider notifications for the same tx only once (in-process dedupe)", async () => {
    getBroadSwapTxDetailsMock.mockResolvedValue({
      traderAddress: ARBITRARY_WALLET_NOT_IN_SMART_WALLETS,
      inputMint: "So11111111111111111111111111111111111111112",
      outputMint: "TokenMintExampleAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      inputAmount: 1,
      outputAmount: 100,
      slot: 1,
      blockTime: null,
    });
    const feed = new BroadSwapFeed();
    const notif = logsNotif("sig-dup-1", ["Program log: Instruction: Buy"]);
    feed.handleNotification(PUMPFUN, notif);
    feed.handleNotification(PUMPFUN, notif);
    feed.handleNotification(PUMPFUN, notif);
    await flush();

    expect(getBroadSwapTxDetailsMock).toHaveBeenCalledTimes(1);
    expect(feed.getCounters().duplicates).toBe(2);
  });

  it("keeps the queue bounded and drops new events deterministically under overload", async () => {
    // Make the parser hang so nothing drains, forcing the queue to fill.
    getBroadSwapTxDetailsMock.mockImplementation(() => new Promise(() => {}));
    const feed = new BroadSwapFeed();
    for (let i = 0; i < 520; i += 1) {
      feed.handleNotification(PUMPFUN, logsNotif(`sig-overload-${i}`, ["Program log: Instruction: Buy"]));
    }
    const counters = feed.getCounters();
    expect(counters.queueDropped).toBeGreaterThan(0);
    expect(counters.queueDepth).toBeLessThanOrEqual(500);
  });
});

describe("registerBroadSwapSubscriber — reuses the existing WS connection, isolated subscriptions", () => {
  it("subscribes once per enabled DEX registry entry on the SAME ws client (no second connection, no duplicate subscriptions)", async () => {
    const { registerBroadSwapSubscriber } = await import("./broadSwapSubscriber.js");
    const subscribeLogsMock = vi.fn();
    const fakeWs = { subscribeLogs: subscribeLogsMock } as unknown as import("./wsClient.js").HeliusWsClient;

    registerBroadSwapSubscriber(fakeWs);

    const enabledCount = DEX_REGISTRY.filter((e) => e.enabled).length;
    expect(subscribeLogsMock).toHaveBeenCalledTimes(enabledCount);
    // Each call subscribes to a distinct program id -- structurally isolated
    // from walletSubscriber.ts (which subscribes per-wallet address) and from
    // tokenSubscriber.ts/migrationSubscriber.ts (registered independently,
    // each getting its own Subscription entry + callback in wsClient.ts).
    const mentionsArgs = subscribeLogsMock.mock.calls.map((call) => call[0]);
    expect(new Set(mentionsArgs).size).toBe(mentionsArgs.length);
  });

  it("a synchronous error inside one broad-feed callback is caught internally and never thrown to the ws dispatch loop (so it cannot break sibling subscriptions sharing the same program id)", () => {
    const feed = new BroadSwapFeed();
    // Force an internal throw by handing a malformed value where .logs.some
    // would normally be called -- handleNotification wraps everything in
    // try/catch, so this must not throw synchronously to the caller.
    expect(() => feed.handleNotification(PUMPFUN, { signature: "sig-x", err: null, logs: null as unknown as string[] })).not.toThrow();
  });
});

describe("BroadSwapFeed — PumpSwap dispatch uses the dedicated signer-restricted parser", () => {
  it("routes pumpswap entries to getPumpSwapTxDetails (not the generic getBroadSwapTxDetails) and inserts with quote_amount_isolated=true on success", async () => {
    getPumpSwapTxDetailsMock.mockResolvedValue({
      status: "ok",
      details: {
        traderAddress: ARBITRARY_WALLET_NOT_IN_SMART_WALLETS,
        inputMint: "So11111111111111111111111111111111111111112",
        outputMint: "TokenMintExampleAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        inputAmount: 2.5,
        outputAmount: 9999,
        slot: 55,
        blockTime: new Date().toISOString(),
        pool: undefined,
        quoteAmountIsolated: true,
      },
    });

    const feed = new BroadSwapFeed();
    feed.handleNotification(PUMPSWAP, logsNotif("sig-pumpswap-ok", ["Program log: Instruction: Buy"]));
    await flush();

    expect(getPumpSwapTxDetailsMock).toHaveBeenCalledWith("sig-pumpswap-ok");
    expect(getBroadSwapTxDetailsMock).not.toHaveBeenCalled();
    expect(insertRawSwapEventMock).toHaveBeenCalledTimes(1);
    expect(insertRawSwapEventMock.mock.calls[0][0]).toMatchObject({
      dex: "pumpswap",
      trader_address: ARBITRARY_WALLET_NOT_IN_SMART_WALLETS,
      quote_amount_isolated: true,
    });
    // No smart_wallets lookup anywhere on the PumpSwap path either (TASK step 20).
    expect(getActiveSmartWalletsMock).not.toHaveBeenCalled();
  });

  it("counts a rejected (ambiguous/multi-hop) PumpSwap parse as a parse failure and never inserts a row", async () => {
    getPumpSwapTxDetailsMock.mockResolvedValue({ status: "rejected", reason: "UNSUPPORTED_MULTI_HOP" });

    const feed = new BroadSwapFeed();
    feed.handleNotification(PUMPSWAP, logsNotif("sig-pumpswap-multi", ["Program log: Instruction: Buy", "Program log: Instruction: Sell"]));
    await flush();

    expect(insertRawSwapEventMock).not.toHaveBeenCalled();
    expect(feed.getCounters().parseFailures).toBe(1);
  });

  it("does not insert when PumpSwap parse rejects as NOT_A_SWAP", async () => {
    getPumpSwapTxDetailsMock.mockResolvedValue({ status: "rejected", reason: "NOT_A_SWAP" });

    const feed = new BroadSwapFeed();
    feed.handleNotification(PUMPSWAP, logsNotif("sig-pumpswap-notswap", ["Program log: Instruction: Buy"]));
    await flush();

    expect(insertRawSwapEventMock).not.toHaveBeenCalled();
  });
});
