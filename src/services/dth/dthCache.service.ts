import { redisClient } from "../../config/redis";

interface MemoryCacheEntry<T> {
  value: T;
  expiresAt: number;
}

const memoryCache = new Map<string, MemoryCacheEntry<any>>();
const MAX_MEMORY_ENTRIES = 500;

function cleanupExpired() {
  const now = Date.now();
  for (const [k, v] of memoryCache.entries()) {
    if (v.expiresAt <= now) memoryCache.delete(k);
  }
  while (memoryCache.size > MAX_MEMORY_ENTRIES) {
    const firstKey = memoryCache.keys().next().value;
    if (firstKey === undefined) break;
    memoryCache.delete(firstKey);
  }
}

export async function getDthCache<T>(key: string): Promise<T | null> {
  try {
    if (redisClient?.isReady) {
      const raw = await redisClient.get(key);
      if (raw) return JSON.parse(raw) as T;
    }
  } catch {
    // Fall back safely to in-memory cache
  }

  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    memoryCache.delete(key);
    return null;
  }
  return entry.value as T;
}

export async function setDthCache<T>(key: string, value: T, ttlSec: number): Promise<void> {
  const safeTtl = Math.max(10, Math.round(ttlSec));
  try {
    if (redisClient?.isReady) {
      await redisClient.set(key, JSON.stringify(value), { EX: safeTtl });
      return;
    }
  } catch {
    // Fall back safely to in-memory cache
  }

  cleanupExpired();
  memoryCache.set(key, { value, expiresAt: Date.now() + safeTtl * 1000 });
}

export async function deleteDthCache(key: string): Promise<void> {
  memoryCache.delete(key);
  try {
    if (redisClient?.isReady) {
      await redisClient.del(key);
    }
  } catch {
    // ignore
  }
}
