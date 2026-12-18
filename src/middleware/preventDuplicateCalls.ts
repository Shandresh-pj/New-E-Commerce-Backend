import { Request, Response, NextFunction } from "express";
import crypto from "crypto";

interface CacheEntry {
  timestamp: number;
}

const requestCache = new Map<string, CacheEntry>();

const DUPLICATE_WINDOW = 2000; // 2 seconds

const DEDUP_EXEMPT_PREFIXES = [
  "/api/cart",
  "/api/wishlist",
  "/api/address",
  "/cart",
  "/wishlist",
  "/address",
];

function isDedupExempt(url: string): boolean {
  const pathOnly = (url || "").split("?")[0].toLowerCase();
  return DEDUP_EXEMPT_PREFIXES.some(
    (prefix) => pathOnly === prefix || pathOnly.startsWith(`${prefix}/`)
  );
}

/**
 * Prevents duplicate mutating requests within a short time window.
 *
 * Key fix: Previously the cache key was built from the full serialized
 * request including headers and body. For large requests (file uploads,
 * big JSON payloads), this created 20-50KB keys, causing a memory leak
 * on long-running Render instances.
 *
 * Interactive cart/wishlist/address mutations are exempt so rapid qty +/- taps
 * or heart toggles are never spuriously blocked with HTTP 429.
 */
export const preventDuplicateCalls = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  try {
    // Reads are idempotent — deduplicating them breaks page reloads and
    // parallel component loads in the SPA with spurious 429s.
    if (
      req.method === "GET" ||
      req.method === "HEAD" ||
      req.method === "OPTIONS" ||
      isDedupExempt(req.originalUrl || req.url || "")
    ) {
      return next();
    }

    const authHeader = typeof req.headers.authorization === "string"
      ? req.headers.authorization
      : "";
    const authScope = authHeader
      ? crypto.createHash("sha1").update(authHeader).digest("hex").slice(0, 12)
      : "anon";

    const headers = { ...req.headers };
    delete headers.cookie;
    delete headers.authorization;

    // Hash the key to cap memory usage regardless of body size.
    // Scope by hashed auth token so distinct authenticated users on the same
    // NAT/IP are never blocked by each other's requests.
    let bodyFingerprint: any = req.headers["content-length"] ?? 0;
    if (req.body && typeof req.body === "object") {
      try {
        bodyFingerprint = JSON.stringify(req.body);
      } catch (e) {
        bodyFingerprint = String(req.body);
      }
    } else if (req.body !== undefined && req.body !== null) {
      bodyFingerprint = String(req.body);
    }

    const rawKey = JSON.stringify({
      url: req.originalUrl,
      ip: req.ip,
      authScope,
      method: req.method,
      bodyFingerprint,
      params: req.params,
    });

    const key = crypto.createHash("sha1").update(rawKey).digest("hex");

    const now = Date.now();
    const existing = requestCache.get(key);

    if (
      existing &&
      now - existing.timestamp < DUPLICATE_WINDOW
    ) {
      res.status(429).json({
        success: false,
        message:
          "Duplicate request detected. Please wait a few seconds and try again.",
      });

      return;
    }

    requestCache.set(key, {
      timestamp: now,
    });

    const cleanupTimer = setTimeout(() => {
      requestCache.delete(key);
    }, DUPLICATE_WINDOW);
    if (typeof cleanupTimer.unref === "function") {
      cleanupTimer.unref();
    }

    res.on("finish", () => {
      if (res.statusCode >= 400) {
        requestCache.delete(key);
      }
    });

    next();
  } catch (error) {
    next(error);
  }
};