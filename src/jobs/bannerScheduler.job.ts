import cron from "node-cron";
import dataSource from "../config/database";
import { bannerService } from "../services/banner.service";

let schedulerStarted = false;

/**
 * Automated banner scheduler — runs every minute to transition:
 * - SCHEDULED → ACTIVE when start_date <= UTC now (unless manually_deactivated)
 * - ACTIVE/SCHEDULED → EXPIRED when end_date < UTC now
 */
export function startBannerScheduler(): void {
  if (schedulerStarted) return;
  schedulerStarted = true;

  // Immediate check at boot (non-blocking)
  setTimeout(() => {
    if (dataSource.isInitialized) {
      bannerService.syncScheduledBanners().catch((err) => {
        console.warn("[BannerScheduler] Initial sync error:", err?.message || err);
      });
    }
  }, 5000);

  cron.schedule("* * * * *", async () => {
    if (!dataSource.isInitialized) return;
    try {
      await bannerService.syncScheduledBanners();
    } catch (err: any) {
      console.error("[BannerScheduler] Tick error:", err?.message || err);
    }
  });

  console.log("[BannerScheduler] Automated UTC banner scheduler started (every 1m).");
}
