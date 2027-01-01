import { Request, Response, NextFunction } from "express";
import { redisClient } from "../config/redis";

// SECURITY: In-memory LRU fallback cache.
// Max 1000 entries, TTL enforced per-entry to prevent stale data leaks.
const memoryCache = new Map<string, { value: string; expiresAt: number }>();

function setMemoryCache(key: string, value: string, ttlSeconds: number) {
  if (memoryCache.size > 1000) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey) memoryCache.delete(oldestKey);
  }
  memoryCache.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
}

function getMemoryCache(key: string): string | null {
  const item = memoryCache.get(key);
  if (!item) return null;
  if (Date.now() > item.expiresAt) {
    memoryCache.delete(key);
    return null;
  }
  return item.value;
}

export function invalidateApiCache(pattern?: string) {
  if (!pattern) {
    memoryCache.clear();
    if (redisClient?.isReady) {
      redisClient
        .keys("cache:*")
        .then((keys: string[]) => {
          if (keys.length > 0) return redisClient.del(keys);
        })
        .catch(() => {});
    }
    return;
  }
  for (const k of memoryCache.keys()) {
    if (k.includes(pattern)) {
      memoryCache.delete(k);
    }
  }
  if (redisClient?.isReady) {
    redisClient
      .keys(`cache:*${pattern}*`)
      .then((keys: string[]) => {
        if (keys.length > 0) return redisClient.del(keys);
      })
      .catch(() => {});
  }
}

const UNCACHEABLE_ROUTE_PREFIXES = [
  "/api/wishlist",
  "/api/cart",
  "/api/address",
  "/api/profile",
  "/api/payments",
  "/api/orders",
  "/api/password",
  "/api/auth",
  "/api/otp",
  "/api/checkout",
  "/api/dth",
  "/wishlist",
  "/cart",
  "/address",
  "/profile",
  "/payments",
  "/orders",
  "/password",
  "/auth",
  "/otp",
  "/checkout",
  "/dth",
];

function isPrivateOrVolatileRoute(url: string): boolean {
  const pathOnly = (url || "").split("?")[0].toLowerCase();
  return UNCACHEABLE_ROUTE_PREFIXES.some(
    (prefix) => pathOnly === prefix || pathOnly.startsWith(`${prefix}/`)
  );
}

/**
 * High-speed caching middleware for Express API responses.
 * Uses Redis when available and ultra-fast in-memory LRU cache as fallback.
 *
 * SECURITY NOTES:
 * - Cache keys are scoped to userId from JWT (server-set), NOT client-provided params.
 *   This prevents cache poisoning where user A sees user B's cached data.
 * - Private/user-specific routes (cart, wishlist, address, profile, payments, orders, auth)
 *   bypass response caching and send Cache-Control: no-store so stale or cross-token data
 *   cannot be served after mutations.
 */
export const redisCache = (ttl: number = 30) => {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const rawUrl = req.originalUrl || req.url || "";

    // Invalidate cache on mutations (except high-frequency banner analytics events)
    if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
      const lowerPath = rawUrl.split("?")[0].toLowerCase();
      if (
        lowerPath.includes("/banners/") &&
        (lowerPath.endsWith("/impression") || lowerPath.endsWith("/click"))
      ) {
        return next();
      }
      const cleanPath = rawUrl.replace(/^\/api\//, "").split("?")[0].split("/")[0];
      invalidateApiCache(cleanPath);
      return next();
    }

    if (req.method !== "GET") {
      return next();
    }

    if (isPrivateOrVolatileRoute(rawUrl)) {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
      res.setHeader("X-Cache", "BYPASS");
      return next();
    }

    // SECURITY: Cache key scoped to userId + companyId from JWT (server-authoritative).
    // Using last-16 chars of auth token as a tiebreaker for unauthenticated paths.
    const user = (req as any).user;
    const userId    = user?.id        || user?.user_id   || "";
    const companyId = user?.companyId || user?.company_id || "";
    const authHeader = req.headers.authorization
      ? req.headers.authorization.substring(req.headers.authorization.length - 16)
      : "";

    // Build a tenant-scoped cache key that isolates per-company data.
    const userScope = userId
      ? `user:${userId}:company:${companyId}`
      : authHeader
        ? `token:${authHeader}`
        : "public";

    const key = `cache:${userScope}:${req.originalUrl || req.url}`;

    // 1. Fast Memory Cache Check (<1ms)
    const memData = getMemoryCache(key);
    if (memData) {
      res.setHeader("X-Cache", "HIT-MEMORY");
      res.setHeader("Content-Type", "application/json");
      res.send(memData);
      return;
    }

    // 2. Redis Cache Check
    try {
      if (redisClient.isReady) {
        const cachedData = await redisClient.get(key);
        if (cachedData) {
          setMemoryCache(key, cachedData, ttl);
          res.setHeader("X-Cache", "HIT-REDIS");
          res.setHeader("Content-Type", "application/json");
          res.send(cachedData);
          return;
        }
      }
    } catch (err) {
      console.error("Redis Read Error:", err);
    }

    // 3. Hijack res.json to store in memory & Redis on successful response
    const originalJson = res.json.bind(res);

    res.json = (body: any) => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        const stringified = JSON.stringify(body);
        setMemoryCache(key, stringified, ttl);

        if (redisClient.isReady) {
          redisClient.setEx(key, ttl, stringified).catch((err: any) => {
            console.error("Redis Cache Save Error:", err);
          });
        }
      }

      res.setHeader("X-Cache", "MISS");
      return originalJson(body);
    };

    next();
  };
};
