// Stage 6A: fail-closed shadow-database selection + identity safety check.
//
// Deliberate safety behaviors (NOT bugs to "fix" with a fallback):
//  - if A1_SHADOW_MODE=true and A1_SHADOW_DATABASE_URL is missing -> throw.
//  - if A1_SHADOW_DATABASE_URL resolves to the SAME target (host+port+dbname)
//    as DATABASE_URL -> throw. Never start shadow mode against the shared
//    normal dev database.
// There is intentionally NO code path anywhere in this file that returns or
// falls back to `databaseUrl` when shadow config is incomplete/invalid --
// callers only ever get a validated shadow connection string or an exception.

export interface DbIdentity {
  host: string;
  port: string;
  database: string;
}

/**
 * Parse only the identity-relevant parts of a Postgres connection string
 * (host, port, database name) using Node's `URL` class -- deliberately NOT
 * manual string splitting, which is fragile against query params/encoded
 * credentials/formatting differences. Credentials (username/password) are
 * read here only insofar as `URL` parses them out of the string; they are
 * never included in the returned `DbIdentity` and must never be logged.
 */
export function parseDbIdentity(connectionString: string): DbIdentity {
  const url = new URL(connectionString);
  const database = url.pathname.replace(/^\//, "");
  const port = url.port || "5432";
  return { host: url.hostname.toLowerCase(), port, database };
}

/** Sanitized, credential-free representation safe to log. */
export function sanitizeIdentity(identity: DbIdentity): string {
  return `${identity.host}:${identity.port}/${identity.database}`;
}

function sameIdentity(a: DbIdentity, b: DbIdentity): boolean {
  return a.host === b.host && a.port === b.port && a.database === b.database;
}

export class ShadowDbConfigError extends Error {}

/**
 * Resolve the connection string shadow mode must use, or throw. Called ONLY
 * when A1_SHADOW_MODE=true. Every branch either returns a validated
 * connection string or throws -- there is no branch that returns
 * `normalDatabaseUrl`.
 */
export function resolveShadowDatabaseUrl(
  normalDatabaseUrl: string,
  shadowDatabaseUrl: string | undefined,
): string {
  if (!shadowDatabaseUrl || shadowDatabaseUrl.trim() === "") {
    throw new ShadowDbConfigError(
      "[a1-shadow] A1_SHADOW_MODE=true tapi A1_SHADOW_DATABASE_URL tidak diset -- " +
        "menolak start (fail-closed). Shadow mode TIDAK PERNAH jatuh balik ke DATABASE_URL.",
    );
  }

  let normalIdentity: DbIdentity;
  let shadowIdentity: DbIdentity;
  try {
    normalIdentity = parseDbIdentity(normalDatabaseUrl);
  } catch (err) {
    throw new ShadowDbConfigError(`[a1-shadow] DATABASE_URL tidak valid untuk dibandingkan: ${(err as Error).message}`);
  }
  try {
    shadowIdentity = parseDbIdentity(shadowDatabaseUrl);
  } catch (err) {
    throw new ShadowDbConfigError(`[a1-shadow] A1_SHADOW_DATABASE_URL tidak valid: ${(err as Error).message}`);
  }

  if (sameIdentity(normalIdentity, shadowIdentity)) {
    throw new ShadowDbConfigError(
      `[a1-shadow] A1_SHADOW_DATABASE_URL menunjuk ke target IDENTIK dengan DATABASE_URL ` +
        `(${sanitizeIdentity(shadowIdentity)}) -- menolak start. Shadow mode wajib memakai ` +
        `database yang benar-benar terpisah dari database dev/paper trading normal.`,
    );
  }

  console.log(
    `[a1-shadow] target tervalidasi: normal=${sanitizeIdentity(normalIdentity)} shadow=${sanitizeIdentity(shadowIdentity)}`,
  );

  return shadowDatabaseUrl;
}

export interface ShadowGateResult {
  active: boolean;
  shadowDatabaseUrl?: string;
}

/**
 * STEP 15: full shadow startup gate. Shadow runtime requires
 * A1_ENGINE_ENABLED=true AND A1_FEED_SOURCE=broad AND A1_SHADOW_MODE=true AND
 * a validated A1_SHADOW_DATABASE_URL all together. If A1_SHADOW_MODE is not
 * requested at all, this returns {active:false} immediately and normal
 * (non-shadow) behavior is completely unaffected -- no identity parsing, no
 * new requirement, nothing changes for the default deployment.
 */
export function evaluateShadowGate(cfg: {
  engineEnabled: boolean;
  feedSource: "wallet_events" | "broad";
  shadowModeRequested: boolean;
  databaseUrl: string;
  shadowDatabaseUrl: string | undefined;
}): ShadowGateResult {
  if (!cfg.shadowModeRequested) {
    return { active: false };
  }

  if (!cfg.engineEnabled) {
    throw new ShadowDbConfigError(
      "[a1-shadow] A1_SHADOW_MODE=true tapi A1_ENGINE_ENABLED bukan true -- menolak start (fail-closed).",
    );
  }
  if (cfg.feedSource !== "broad") {
    throw new ShadowDbConfigError(
      "[a1-shadow] A1_SHADOW_MODE=true wajib A1_FEED_SOURCE=broad -- menolak start (fail-closed). " +
        "Wallet tracker/wallet_events tidak pernah jadi prasyarat shadow mode.",
    );
  }

  const shadowDatabaseUrl = resolveShadowDatabaseUrl(cfg.databaseUrl, cfg.shadowDatabaseUrl);
  return { active: true, shadowDatabaseUrl };
}
