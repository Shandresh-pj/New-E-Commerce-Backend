import "reflect-metadata";
import dns from "dns";
import { DataSource, DataSourceOptions } from "typeorm";
import dotenv from "dotenv";
import { ALL_ENTITIES } from "../global";

dotenv.config();

// ---------------------------------------------------------------------------
// DNS FALLBACK FOR RESTRICTED LOCAL ROUTERS / HOTSPOTS
// ---------------------------------------------------------------------------
// Some local Wi-Fi/ISP DNS servers refuse *.neon.tech / *.aivencloud.com
// lookups (ENOTFOUND / RCODE_REFUSED) even though port 5432 is reachable.
// Try OS DNS first; if refused/not found, resolve via public DNS (8.8.8.8/1.1.1.1).
let dnsFallbackInstalled = false;

function installDbDnsFallback(targetHost: string): void {
  if (
    dnsFallbackInstalled ||
    !targetHost ||
    typeof dns?.Resolver !== "function" ||
    typeof dns?.lookup !== "function"
  ) {
    return;
  }
  dnsFallbackInstalled = true;
  const fallbackResolver = new dns.Resolver();
  fallbackResolver.setServers(["8.8.8.8", "1.1.1.1"]);
  const originalDnsLookup = dns.lookup.bind(dns);
  const normalizedTarget = targetHost.toLowerCase();

  (dns as any).lookup = (hostname: string, options: any, callback?: any) => {
    const cb = typeof options === "function" ? options : callback;
    const opts = typeof options === "function" ? {} : options;
    const wantsAll = typeof opts === "object" && opts !== null && opts.all === true;

    return originalDnsLookup(hostname, opts, (err: NodeJS.ErrnoException | null, address: any, family: number) => {
      const shouldFallback =
        err &&
        String(hostname || "").toLowerCase() === normalizedTarget &&
        (err.code === "ENOTFOUND" || err.code === "EAI_AGAIN" || err.code === "EREFUSED");

      if (!shouldFallback) {
        return cb(err, address, family);
      }

      fallbackResolver.resolve4(hostname, (rErr, addresses) => {
        if (rErr || !addresses || addresses.length === 0) {
          return cb(err, address, family);
        }
        if (wantsAll) {
          return cb(null, addresses.map((a) => ({ address: a, family: 4 })));
        }
        return cb(null, addresses[0], 4);
      });
    });
  };
}

// =============================================================================
// SECURITY-HARDENED DATABASE CONFIGURATION
// =============================================================================
//
//  Variable          | Points To          | Who Sets It
//  ------------------|--------------------|-----------------------------------
//  DATABASE_URL      | LOCAL  MySQL       | .env  (mysql://root@127.0.0.1/...)
//  PRODUCTION_DB_URL | LIVE   Aiven PG   | .env + Render Dashboard
//
//  Live DB triggers:
//    NODE_ENV === "production"   (Render always sets this)
//    USE_LIVE_DB === "true"      (force live DB locally for testing)
//
//  Render Dashboard must set:
//    PRODUCTION_DB_URL = postgres://avnadmin:<pw>@...aivencloud.com:27218/svk_business?sslmode=require
//    NODE_ENV          = production
//    DB_SYNC           = false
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
    // Remove trailing ? if no params remain
    return parsed.toString();
  } catch {
    // Fallback: regex strip if URL() can't parse it
    return url
      .replace(/[?&]sslmode=[^&]*/g, "")
      .replace(/[?&]uselibpqcompat=[^&]*/g, "")
      .replace(/\?$/, "");
  }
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
    console.error(`[DB] SECURITY: Invalid ${varName} format - ${err.message}`);
    if (isWorkerRuntime) throw new Error(`Invalid ${varName} format - ${err.message}`);
    process.exit(1);
  }
}

// ---------------------------------------------------------------------------
// SECURITY UTIL: Validate port is within safe range
// ---------------------------------------------------------------------------
function safePort(raw: string | undefined, defaultPort: number): number {
  const port = Number(raw ?? defaultPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`[DB] SECURITY: Invalid port value "${raw}". Must be 1-65535.`);
    process.exit(1);
  }
  return port;
}

// ---------------------------------------------------------------------------
// SECURITY UTIL: Validate database name — only alphanumeric + underscore
// ---------------------------------------------------------------------------
function safeDbName(name: string | undefined, fallback: string): string {
  const db = (name ?? fallback).trim();
  if (!/^[a-zA-Z0-9_]+$/.test(db)) {
    console.error(`[DB] SECURITY: Database name "${db}" contains invalid characters. Only a-z, 0-9, _ allowed.`);
    process.exit(1);
  }
  return db;
}

// ---------------------------------------------------------------------------
// SECURITY UTIL: Validate hostname — prevent SSRF / injection
// ---------------------------------------------------------------------------
function safeHostname(host: string | undefined, fallback: string): string {
  const h = (host ?? fallback).trim();
  if (!/^[a-zA-Z0-9.\-]+$/.test(h)) {
    console.error(`[DB] SECURITY: Hostname "${h}" contains invalid characters.`);
    process.exit(1);
  }
  return h;
}

const isWorkerRuntime = typeof (globalThis as any).WebSocketPair === "function";

function buildLivePostgresConfig(rawLiveUrl: string, sync: boolean, isServerless = false): DataSourceOptions {
  validateDbUrl(rawLiveUrl, "PRODUCTION_DB_URL");
  const liveUrl = stripSslParams(rawLiveUrl);

  let liveHostname = "";
  try {
    const parsed = new URL(liveUrl);
    liveHostname = parsed.hostname;
    console.log(`[DB] Live database: ${parsed.hostname}:${parsed.port || 5432}${parsed.pathname}`);
  } catch { /* ignore */ }

  if (liveHostname) {
    installDbDnsFallback(liveHostname);
  }

  return {
    type: "postgres",
    url: liveUrl,
    synchronize: sync,
    logging: false,
    entities: [...ALL_ENTITIES] as any[],
    ssl: { rejectUnauthorized: false, ...(liveHostname ? { servername: liveHostname } : {}) },
    poolSize: isServerless ? 2 : 10,
    extra: isServerless
      ? {
          max: 2,
          min: 0,
          connectionTimeoutMillis: 15_000,
          idleTimeoutMillis: 10_000,
          statement_timeout: 30_000,
          lock_timeout: 10_000,
          application_name: "svk-api-worker",
        }
      : {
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
// PATH 0: CLOUDFLARE WORKERS (lazy config at request time via env secrets)
// =============================================================================
if (isWorkerRuntime) {
  const initialLiveUrl = process.env.PRODUCTION_DB_URL;
  dbConfig = initialLiveUrl
    ? buildLivePostgresConfig(initialLiveUrl, false, true)
    : {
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

export function configureWorkerDatabase(rawLiveUrl: string): void {
  if (!rawLiveUrl || dataSource.isInitialized) return;
  dataSource.setOptions(buildLivePostgresConfig(rawLiveUrl, false, true));
}

export default dataSource;
