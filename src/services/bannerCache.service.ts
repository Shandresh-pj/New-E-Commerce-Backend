import { invalidateApiCache } from "../middleware/redisCache";
import { io } from "../socket/socket";

let cacheVersion = 0;

export class BannerCacheService {
  /**
   * Returns a monotonic cache version token included in public banner responses
   * so web and mobile clients can detect configuration changes immediately.
   */
  static getVersion(): number {
    if (cacheVersion === 0) {
      cacheVersion = Date.now();
    }
    return cacheVersion;
  }

  /**
   * Invalidates Redis + in-memory caches for banner endpoints and broadcasts
   * a real-time socket event (optional optimization; API remains source of truth).
   */
  static invalidate(reason: string = "updated", bannerId?: number): void {
    cacheVersion = Date.now();

    try {
      invalidateApiCache("banners");
      invalidateApiCache("admin/banners");
    } catch (err: any) {
      console.warn("[BannerCache] Cache invalidation warning:", err?.message || err);
    }

    try {
      if (io) {
        io.emit("banners:updated", {
          version: cacheVersion,
          reason,
          bannerId: bannerId ?? null,
          timestamp: new Date().toISOString(),
        });
      }
    } catch {
      // Socket.IO may not be initialized in unit tests or CLI scripts
    }
  }
}
