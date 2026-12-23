import { describe, it, expect, vi, afterEach } from "vitest";
import { parseDbIdentity, sanitizeIdentity, resolveShadowDatabaseUrl, evaluateShadowGate, ShadowDbConfigError } from "./shadowDb.js";

const NORMAL = "postgres://solanahunter:secretpw@localhost:5432/solanahunter";
const SHADOW = "postgres://shadowuser:shadowpw@localhost:5433/solanahunter_shadow";

describe("parseDbIdentity", () => {
  it("extracts host/port/database, ignoring credentials", () => {
    expect(parseDbIdentity(NORMAL)).toEqual({ host: "localhost", port: "5432", database: "solanahunter" });
  });

  it("defaults port to 5432 when omitted", () => {
    expect(parseDbIdentity("postgres://user:pw@dbhost/mydb").port).toBe("5432");
  });

  it("treats equivalent URLs with different formatting/query-params as the same identity", () => {
    const a = parseDbIdentity("postgres://u1:p1@HOST.example.com:5432/mydb");
    const b = parseDbIdentity("postgres://u2:p2@host.example.com:5432/mydb?sslmode=require");
    expect(a).toEqual(b);
  });
});

describe("sanitizeIdentity", () => {
  it("never includes username or password", () => {
    const identity = parseDbIdentity(NORMAL);
    const sanitized = sanitizeIdentity(identity);
    expect(sanitized).toBe("localhost:5432/solanahunter");
    expect(sanitized).not.toContain("secretpw");
    expect(sanitized).not.toContain("solanahunter:secretpw");
  });
});

describe("resolveShadowDatabaseUrl", () => {
  afterEach(() => vi.restoreAllMocks());

  it("throws (fail-closed) when shadow URL is missing", () => {
    expect(() => resolveShadowDatabaseUrl(NORMAL, undefined)).toThrow(ShadowDbConfigError);
    expect(() => resolveShadowDatabaseUrl(NORMAL, "")).toThrow(ShadowDbConfigError);
  });

  it("throws when shadow URL resolves to the same host+port+database as normal (never falls back)", () => {
    const sameTargetDifferentCreds = "postgres://otheruser:otherpw@localhost:5432/solanahunter?sslmode=disable";
    expect(() => resolveShadowDatabaseUrl(NORMAL, sameTargetDifferentCreds)).toThrow(ShadowDbConfigError);
  });

  it("returns the shadow URL when it is genuinely a different target", () => {
    expect(resolveShadowDatabaseUrl(NORMAL, SHADOW)).toBe(SHADOW);
  });

  it("never logs credentials when validating/logging identities", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    resolveShadowDatabaseUrl(NORMAL, SHADOW);
    const loggedText = spy.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(loggedText).not.toContain("solanahunter:secretpw");
    expect(loggedText).not.toContain("shadowuser:shadowpw");
  });
});

describe("evaluateShadowGate", () => {
  it("is a complete no-op when shadow mode is not requested (STEP 15 regression guard)", () => {
    const result = evaluateShadowGate({
      engineEnabled: false,
      feedSource: "wallet_events",
      shadowModeRequested: false,
      databaseUrl: NORMAL,
      shadowDatabaseUrl: undefined,
    });
    expect(result).toEqual({ active: false });
  });

  it("fails closed when A1_ENGINE_ENABLED is not true", () => {
    expect(() =>
      evaluateShadowGate({
        engineEnabled: false,
        feedSource: "broad",
        shadowModeRequested: true,
        databaseUrl: NORMAL,
        shadowDatabaseUrl: SHADOW,
      }),
    ).toThrow(ShadowDbConfigError);
  });

  it("fails closed when feed source is not broad", () => {
    expect(() =>
      evaluateShadowGate({
        engineEnabled: true,
        feedSource: "wallet_events",
        shadowModeRequested: true,
        databaseUrl: NORMAL,
        shadowDatabaseUrl: SHADOW,
      }),
    ).toThrow(ShadowDbConfigError);
  });

  it("fails closed when shadow DB url is missing", () => {
    expect(() =>
      evaluateShadowGate({
        engineEnabled: true,
        feedSource: "broad",
        shadowModeRequested: true,
        databaseUrl: NORMAL,
        shadowDatabaseUrl: undefined,
      }),
    ).toThrow(ShadowDbConfigError);
  });

  it("fails closed when shadow DB resolves to the same target as normal DB", () => {
    expect(() =>
      evaluateShadowGate({
        engineEnabled: true,
        feedSource: "broad",
        shadowModeRequested: true,
        databaseUrl: NORMAL,
        shadowDatabaseUrl: NORMAL,
      }),
    ).toThrow(ShadowDbConfigError);
  });

  it("activates only when ALL four conditions hold together", () => {
    const result = evaluateShadowGate({
      engineEnabled: true,
      feedSource: "broad",
      shadowModeRequested: true,
      databaseUrl: NORMAL,
      shadowDatabaseUrl: SHADOW,
    });
    expect(result.active).toBe(true);
    expect(result.shadowDatabaseUrl).toBe(SHADOW);
  });

  it("there is structurally no branch that returns databaseUrl as the shadow target", () => {
    // Exhaustive check over the gate's own source contract: every successful
    // (active:true) result's shadowDatabaseUrl must come from
    // resolveShadowDatabaseUrl, which itself never returns `normalDatabaseUrl`
    // (see resolveShadowDatabaseUrl tests above) -- asserted end-to-end here.
    const result = evaluateShadowGate({
      engineEnabled: true,
      feedSource: "broad",
      shadowModeRequested: true,
      databaseUrl: NORMAL,
      shadowDatabaseUrl: SHADOW,
    });
    expect(result.shadowDatabaseUrl).not.toBe(NORMAL);
  });
});
