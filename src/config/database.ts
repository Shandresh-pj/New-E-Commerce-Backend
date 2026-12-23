import "reflect-metadata";
import { DataSource, DataSourceOptions } from "typeorm";
import dotenv from "dotenv";
import { ALL_ENTITIES } from "../global";

// Detect Cloudflare Workers runtime (matches pg/lib/stream.js detection + WebSocketPair)
const isWorkerRuntime =
  (typeof navigator === "object" &&
    navigator !== null &&
    navigator.userAgent === "Cloudflare-Workers") ||
  typeof (globalThis as any).WebSocketPair === "function";

// Only load .env files in traditional Node.js runtimes — Workers have no filesystem .env
if (!isWorkerRuntime) {
  dotenv.config();
}

// =============================================================================
// SECURITY-HARDENED DATABASE CONFIGURATION
// =============================================================================
//
//  Runtime             | Source                               | Driver
//  --------------------|--------------------------------------|---------------
//  Cloudflare Workers  | env.HYPERDRIVE.connectionString      | TypeORM + pg
//                      | (preferred) or env.PRODUCTION_DB_URL | (pg-cloudflare)
//  Node.js Production  | PRODUCTION_DB_URL                    | TypeORM + pg
//  Node.js Local Dev   | DATABASE_URL (or DB_* vars)          | mysql2 / pg
//
//  IMPORTANT (Cloudflare Workers):
//    - NO node:dns usage (dns.Resolver / setServers is NOT implemented in workerd).
//    - NO database connection or config validation at module import time.
//    - Database options are applied lazily on the first DB-backed request.
// =============================================================================

// ---------------------------------------------------------------------------
// SECURITY UTIL: Mask password in a DB URL before logging
// ---------------------------------------------------------------------------
function maskDbUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.password) parsed.password = "****";
    return parsed.toString();
  } catch {
    return "[REDACTED - invalid URL format]";
  }
}

// ---------------------------------------------------------------------------
// SSL FIX: Strip SSL query params from URL before passing to TypeORM/pg.
//
// ROOT CAUSE OF "self-signed certificate in certificate chain" ERROR:
//   pg v8+ and pg-connection-string v2.7+ map `sslmode=require` and
//   `sslmode=prefer` to `verify-full` semantics — which validates the
//   server certificate against trusted CAs. Aiven uses a self-signed CA,
//   so this ALWAYS fails with "self-signed certificate in certificate chain".
//
// FIX: Remove sslmode / uselibpqcompat from the URL string entirely.
//   TypeORM's own `ssl: { rejectUnauthorized: false }` config takes over,
//   which keeps TLS encryption ON but skips CA certificate verification.
//   All data is still encrypted end-to-end — only CA validation is skipped.
// ---------------------------------------------------------------------------
function stripSslParams(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.searchParams.delete("sslmode");
    parsed.searchParams.delete("uselibpqcompat");
    parsed.searchParams.delete("channel_binding");
    // Remove trailing ? if no params remain
    return parsed.toString();
  } catch {
    // Fallback: regex strip if URL() can't parse it
    return url
      .replace(/[?&](?:sslmode|uselibpqcompat|channel_binding)=[^&]*/g, "")
      .replace(/\?$/, "");
  }
}

function failConfig(message: string): never {
  console.error(message);
  if (isWorkerRuntime) {
    throw new Error(message);
  }
  process.exit(1);
}

// ---------------------------------------------------------------------------
// SECURITY UTIL: Validate a database URL has required parts
// ---------------------------------------------------------------------------
function validateDbUrl(url: string, varName: string): void {
  try {
    const parsed = new URL(url);
    if (!parsed.hostname) throw new Error("Missing hostname");
    if (!parsed.pathname || parsed.pathname === "/") throw new Error("Missing database name");
    const validSchemes = ["mysql:", "mysql2:", "postgres:", "postgresql:"];
    if (!validSchemes.includes(parsed.protocol)) {
      throw new Error(`Unsupported scheme: ${parsed.protocol}`);
    }
  } catch (err: any) {
    failConfig(`[DB] SECURITY: Invalid ${varName} format - ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// SECURITY UTIL: Validate port is within safe range
// ---------------------------------------------------------------------------
function safePort(raw: string | undefined, defaultPort: number): number {
  const port = Number(raw ?? defaultPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    failConfig(`[DB] SECURITY: Invalid port value "${raw}". Must be 1-65535.`);
  }
  return port;
}

// ---------------------------------------------------------------------------
// SECURITY UTIL: Validate database name — only alphanumeric + underscore
// ---------------------------------------------------------------------------
function safeDbName(name: string | undefined, fallback: string): string {
  const db = (name ?? fallback).trim();
  if (!/^[a-zA-Z0-9_]+$/.test(db)) {
    failConfig(`[DB] SECURITY: Database name "${db}" contains invalid characters. Only a-z, 0-9, _ allowed.`);
  }
  return db;
}

// ---------------------------------------------------------------------------
// SECURITY UTIL: Validate hostname — prevent SSRF / injection
// ---------------------------------------------------------------------------
function safeHostname(host: string | undefined, fallback: string): string {
  const h = (host ?? fallback).trim();
  if (!/^[a-zA-Z0-9.\-]+$/.test(h)) {
    failConfig(`[DB] SECURITY: Hostname "${h}" contains invalid characters.`);
  }
  return h;
}

function buildLivePostgresConfig(
  rawLiveUrl: string,
  sync: boolean,
  isServerless = false,
  isHyperdrive = false
): DataSourceOptions {
  const sourceLabel = isHyperdrive ? "HYPERDRIVE" : "PRODUCTION_DB_URL";
  validateDbUrl(rawLiveUrl, sourceLabel);
  const liveUrl = stripSslParams(rawLiveUrl);

  let liveHostname = "";
  try {
    const parsed = new URL(liveUrl);
    liveHostname = parsed.hostname;
    if (isHyperdrive) {
      console.log(`[DB] Live database configured via Cloudflare Hyperdrive (${parsed.pathname})`);
    } else {
      console.log(`[DB] Live database: ${parsed.hostname}:${parsed.port || 5432}${parsed.pathname}`);
    }
  } catch { /* ignore */ }

  if (isServerless && isHyperdrive) {
    // Cloudflare Hyperdrive terminates TLS between the edge and Neon.
    // The Worker -> Hyperdrive hop is internal and unencrypted, so ssl MUST be false.
    return {
      type: "postgres",
      url: liveUrl,
      synchronize: false,
      logging: false,
      entities: [...ALL_ENTITIES] as any[],
      ssl: false,
      poolSize: 1,
      extra: {
        ssl: false,
        max: 1,
        min: 0,
        connectionTimeoutMillis: 15_000,
        idleTimeoutMillis: 5_000,
        application_name: "svk-api-worker",
      },
    };
  }

  if (isServerless) {
    // Direct Neon PostgreSQL connection via pg-cloudflare (cloudflare:sockets).
    // Pass valid Cloudflare TlsOptions (expectedServerHostname); Neon uses publicly trusted CAs.
    return {
      type: "postgres",
      url: liveUrl,
      synchronize: false,
      logging: false,
      entities: [...ALL_ENTITIES] as any[],
      ssl: liveHostname ? { expectedServerHostname: liveHostname } as any : true,
      poolSize: 2,
      extra: {
        max: 2,
        min: 0,
        connectionTimeoutMillis: 15_000,
        idleTimeoutMillis: 5_000,
        application_name: "svk-api-worker",
      },
    };
  }

  return {
    type: "postgres",
    url: liveUrl,
    synchronize: sync,
    logging: false,
    entities: [...ALL_ENTITIES] as any[],
    ssl: { rejectUnauthorized: false, ...(liveHostname ? { servername: liveHostname } : {}) },
    poolSize: 10,
    extra: {
      max: 10,
      min: 2,
      connectionTimeoutMillis: 30_000,
      idleTimeoutMillis: 60_000,
      statement_timeout: 60_000,
      lock_timeout: 10_000,
      application_name: "svk-api-prod",
    },
  };
}

// =============================================================================
// ENVIRONMENT FLAGS
// =============================================================================
const isProduction = process.env.NODE_ENV === "production";
const useLiveDb    = isProduction ||
                     String(process.env.USE_LIVE_DB ?? "false").toLowerCase().trim() === "true";

// Production safety: NEVER allow DB_SYNC=true in production
const syncEnvValue = String(process.env.DB_SYNC ?? "true").toLowerCase().trim();
if (isProduction && syncEnvValue === "true" && !isWorkerRuntime) {
  console.error(
    "[DB] SECURITY BLOCK: DB_SYNC=true is FORBIDDEN in production!\n" +
    "  TypeORM synchronize() can DROP columns and destroy data.\n" +
    "  Set DB_SYNC=false in Render Dashboard immediately."
  );
  process.exit(1);
}
const shouldSync = isWorkerRuntime ? false : syncEnvValue === "true";

let dbConfig: DataSourceOptions;

// =============================================================================
// PATH 0: CLOUDFLARE WORKERS (strictly lazy — NO env reads, DNS, or I/O at import)
// =============================================================================
if (isWorkerRuntime) {
  dbConfig = {
    type: "postgres",
    url: "postgres://unconfigured:unconfigured@127.0.0.1:5432/unconfigured",
    synchronize: false,
    logging: false,
    entities: [...ALL_ENTITIES] as any[],
  };

// =============================================================================
// PATH 1: LIVE / PRODUCTION  ->  Aiven / Neon PostgreSQL (PRODUCTION_DB_URL)
// =============================================================================
} else if (useLiveDb) {
  const rawLiveUrl = process.env.PRODUCTION_DB_URL;

  if (!rawLiveUrl) {
    console.error(
      "\n[DB] ERROR: PRODUCTION_DB_URL is not set!\n" +
      "  -> Render Dashboard: add PRODUCTION_DB_URL = <Aiven connection string>\n" +
      "  -> Local testing:    set USE_LIVE_DB=false to use local MySQL instead\n"
    );
    process.exit(1);
  }

  dbConfig = buildLivePostgresConfig(rawLiveUrl, shouldSync, false);

// =============================================================================
// PATH 2: LOCAL DEVELOPMENT  ->  Local MySQL / Postgres (DATABASE_URL)
// =============================================================================
} else {
  const localUrl = process.env.DATABASE_URL;
  const dbType   = (process.env.DB_TYPE || "mysql") as "mysql" | "postgres";

  if (localUrl) {
    validateDbUrl(localUrl, "DATABASE_URL");
    const isLocalPostgres = localUrl.startsWith("postgres");

    console.log(`[DB] Local database: ${maskDbUrl(localUrl)}`);

    if (isLocalPostgres) {
      dbConfig = {
        type:        "postgres",
        url:          stripSslParams(localUrl),
        synchronize:  shouldSync,
        logging:     ["error", "warn", "schema"],
        entities:    [...ALL_ENTITIES] as any[],
        poolSize:     5,
        extra: {
          max:                       5,
          connectionTimeoutMillis: 10_000,
          idleTimeoutMillis:       30_000,
          statement_timeout:       30_000,
          application_name:        "svk-api-dev",
        },
      };
    } else {
      // TypeORM MySQL driver does not support URL directly — parse manually
      const parsed = new URL(localUrl);
      dbConfig = {
        type:        "mysql",
        host:         safeHostname(parsed.hostname, "127.0.0.1"),
        port:         safePort(parsed.port, 3306),
        username:     parsed.username  || process.env.DB_USERNAME || "root",
        password:     parsed.password  || process.env.DB_PASSWORD || "",
        database:     safeDbName(parsed.pathname.replace(/^\//, ""), process.env.DB_DATABASE || "svk_business"),
        synchronize:  shouldSync,
        logging:     ["error", "warn", "schema"],
        entities:    [...ALL_ENTITIES] as any[],
        extra: {
          connectionLimit:    10,
          charset:            "utf8mb4_unicode_ci",
          multipleStatements: false,            // block multi-statement SQL injection
          connectTimeout:     10_000,
        },
      };
    }

  } else if (dbType === "postgres") {
    const host = safeHostname(process.env.DB_HOST, "127.0.0.1");
    const db   = safeDbName(process.env.DB_DATABASE, "svk_business");
    console.log(`[DB] Local database: ${host}:${process.env.DB_PORT || 5432}/${db} (postgres vars)`);

    dbConfig = {
      type:        "postgres",
      host,
      port:         safePort(process.env.DB_PORT, 5432),
      username:     process.env.DB_USERNAME,
      password:     process.env.DB_PASSWORD,
      database:     db,
      synchronize:  shouldSync,
      logging:     ["error", "warn", "schema"],
      entities:    [...ALL_ENTITIES] as any[],
      poolSize:     5,
      extra: {
        max:                       5,
        connectionTimeoutMillis: 10_000,
        idleTimeoutMillis:       30_000,
        statement_timeout:       30_000,
        application_name:        "svk-api-dev",
      },
    };

  } else {
    const host = safeHostname(process.env.DB_HOST, "127.0.0.1");
    const db   = safeDbName(process.env.DB_DATABASE, "svk_business");
    console.log(`[DB] Local database: ${host}:${process.env.DB_PORT || 3306}/${db} (mysql vars)`);

    dbConfig = {
      type:        "mysql",
      host,
      port:         safePort(process.env.DB_PORT, 3306),
      username:     process.env.DB_USERNAME || "root",
      password:     process.env.DB_PASSWORD || "",
      database:     db,
      synchronize:  shouldSync,
      logging:     ["error", "warn", "schema"],
      entities:    [...ALL_ENTITIES] as any[],
      extra: {
        connectionLimit:    10,
        charset:            "utf8mb4_unicode_ci",
        multipleStatements: false,
        connectTimeout:     10_000,
      },
    };
  }
}

const dataSource = new DataSource(dbConfig);

export interface WorkerDatabaseEnv {
  HYPERDRIVE?: { connectionString?: string };
  PRODUCTION_DB_URL?: string;
}

export interface WorkerDatabaseSource {
  url: string;
  isHyperdrive: boolean;
}

let workerDbConfigured = false;
let workerDbMode: "hyperdrive" | "direct" | null = null;

/**
 * Resolves the PostgreSQL connection source for Cloudflare Workers.
 * Prefers Cloudflare Hyperdrive binding (recommended for Neon pooling/caching),
 * and falls back to the PRODUCTION_DB_URL secret when Hyperdrive is not yet bound.
 */
export function resolveWorkerDatabaseSource(cfEnv?: WorkerDatabaseEnv): WorkerDatabaseSource | null {
  const hyperdriveUrl = cfEnv?.HYPERDRIVE?.connectionString?.trim();
  if (hyperdriveUrl) {
    return { url: hyperdriveUrl, isHyperdrive: true };
  }

  const secretUrl = (cfEnv?.PRODUCTION_DB_URL || process.env.PRODUCTION_DB_URL || "").trim();
  if (secretUrl) {
    return { url: secretUrl, isHyperdrive: false };
  }

  return null;
}

export function isWorkerDatabaseConfigured(): boolean {
  return workerDbConfigured;
}

export function configureWorkerDatabase(
  rawLiveUrl: string,
  options?: { isHyperdrive?: boolean }
): boolean {
  if (!rawLiveUrl || dataSource.isInitialized) return false;
  const isHyperdrive = Boolean(options?.isHyperdrive);
  const nextMode = isHyperdrive ? "hyperdrive" : "direct";
  dataSource.setOptions(buildLivePostgresConfig(rawLiveUrl, false, true, isHyperdrive));
  workerDbConfigured = true;
  workerDbMode = nextMode;
  return true;
}

export function getWorkerDatabaseMode(): "hyperdrive" | "direct" | null {
  return workerDbMode;
}

export default dataSource;
