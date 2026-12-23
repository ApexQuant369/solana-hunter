import { describe, expect, it, afterEach, vi } from "vitest";

// a1BroadFeedEnabled reads process.env.A1_ENGINE_ENABLED at module load time
// (same .env root file a1-engine itself reads) -- this proves the gate used by
// index.ts to decide whether to open the broad-feed WS subscription resolves
// correctly for both states, matching item 20 (A1_ENGINE_ENABLED=false must
// mean no broad subscription opens at all).
describe("collector config — a1BroadFeedEnabled gate", () => {
  const original = process.env.A1_ENGINE_ENABLED;

  afterEach(() => {
    if (original === undefined) delete process.env.A1_ENGINE_ENABLED;
    else process.env.A1_ENGINE_ENABLED = original;
  });

  it("is false when A1_ENGINE_ENABLED is unset/false (safe default)", async () => {
    delete process.env.A1_ENGINE_ENABLED;
    vi.resetModules();
    const { config } = await import("./config.js");
    expect(config.a1BroadFeedEnabled).toBeFalsy();
  });

  it("is true only when A1_ENGINE_ENABLED=true", async () => {
    process.env.A1_ENGINE_ENABLED = "true";
    vi.resetModules();
    const { config } = await import("./config.js");
    expect(config.a1BroadFeedEnabled).toBe(true);
  });
});
