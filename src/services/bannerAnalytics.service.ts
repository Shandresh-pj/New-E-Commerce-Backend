import dataSource from "../config/database";
import {
  Banner,
  BannerAnalyticsEvent,
  BannerEventType,
  BannerStatus,
} from "../entities/banner.entity";
import { parseUtcDate } from "../validators/banner.validator";

const IMPRESSION_DEDUP_MS = 5 * 60 * 1000; // 5 minutes per session/banner
const CLICK_DEDUP_MS = 5 * 1000; // 5 seconds per session/banner

export class BannerAnalyticsService {
  private get eventRepo() {
    return dataSource.getRepository(BannerAnalyticsEvent);
  }
  private get bannerRepo() {
    return dataSource.getRepository(Banner);
  }

  private calcCtr(clicks: number, impressions: number): number {
    if (!impressions || impressions <= 0) return 0;
    return Number(((clicks / impressions) * 100).toFixed(2));
  }

  /**
   * Records an impression or click event with privacy-safe session deduplication.
   */
  async recordEvent(
    bannerId: number,
    eventType: BannerEventType,
    platform: "web" | "mobile" = "web",
    sessionId?: string | null
  ): Promise<{ recorded: boolean; deduplicated?: boolean }> {
    const banner = await this.bannerRepo.findOne({ where: { id: bannerId } });
    if (!banner) {
      throw Object.assign(new Error("Banner not found."), { statusCode: 404 });
    }

    const safePlatform = platform === "mobile" ? "mobile" : "web";
    const safeSession = sessionId ? String(sessionId).slice(0, 128) : null;

    if (safeSession) {
      const windowMs =
        eventType === BannerEventType.CLICK ? CLICK_DEDUP_MS : IMPRESSION_DEDUP_MS;
      const since = new Date(Date.now() - windowMs);
      const duplicate = await this.eventRepo
        .createQueryBuilder("e")
        .where("e.banner_id = :bannerId", { bannerId })
        .andWhere("e.event_type = :eventType", { eventType })
        .andWhere("e.session_id = :safeSession", { safeSession })
        .andWhere("e.created_at >= :since", { since })
        .getOne();

      if (duplicate) {
        return { recorded: false, deduplicated: true };
      }
    }

    const ev = this.eventRepo.create({
      banner_id: banner.id,
      event_type: eventType,
      platform: safePlatform,
      session_id: safeSession,
      category_id: banner.primary_category_id,
      campaign_name: banner.campaign_name,
    });
    await this.eventRepo.save(ev);

    return { recorded: true };
  }

  /**
   * Dashboard KPIs + overall analytics summary.
   */
  async getDashboardSummary(startDate?: string, endDate?: string) {
    const statusCountsRaw = await this.bannerRepo
      .createQueryBuilder("b")
      .select("b.status", "status")
      .addSelect("COUNT(*)", "cnt")
      .groupBy("b.status")
      .getRawMany();

    const counts: Record<string, number> = {
      active: 0,
      inactive: 0,
      scheduled: 0,
      expired: 0,
    };
    let totalBanners = 0;
    for (const row of statusCountsRaw) {
      const c = Number(row.cnt || 0);
      totalBanners += c;
      if (row.status in counts) counts[row.status] = c;
    }

    const evQb = this.eventRepo.createQueryBuilder("e");
    const parsedStart = parseUtcDate(startDate);
    const parsedEnd = parseUtcDate(endDate);
    if (parsedStart) evQb.andWhere("e.created_at >= :start", { start: parsedStart });
    if (parsedEnd) evQb.andWhere("e.created_at <= :end", { end: parsedEnd });

    const totalsRaw = await evQb
      .clone()
      .select("e.event_type", "event_type")
      .addSelect("COUNT(*)", "cnt")
      .groupBy("e.event_type")
      .getRawMany();

    let totalImpressions = 0;
    let totalClicks = 0;
    for (const row of totalsRaw) {
      if (row.event_type === BannerEventType.IMPRESSION) totalImpressions = Number(row.cnt || 0);
      if (row.event_type === BannerEventType.CLICK) totalClicks = Number(row.cnt || 0);
    }

    // Platform breakdown
    const platformRaw = await evQb
      .clone()
      .select("e.platform", "platform")
      .addSelect("e.event_type", "event_type")
      .addSelect("COUNT(*)", "cnt")
      .groupBy("e.platform")
      .addGroupBy("e.event_type")
      .getRawMany();

    const platformStats: Record<string, { impressions: number; clicks: number; ctr: number }> = {
      web: { impressions: 0, clicks: 0, ctr: 0 },
      mobile: { impressions: 0, clicks: 0, ctr: 0 },
    };
    for (const row of platformRaw) {
      const p = row.platform === "mobile" ? "mobile" : "web";
      if (row.event_type === BannerEventType.IMPRESSION) {
        platformStats[p].impressions = Number(row.cnt || 0);
      } else if (row.event_type === BannerEventType.CLICK) {
        platformStats[p].clicks = Number(row.cnt || 0);
      }
    }
    platformStats.web.ctr = this.calcCtr(platformStats.web.clicks, platformStats.web.impressions);
    platformStats.mobile.ctr = this.calcCtr(
      platformStats.mobile.clicks,
      platformStats.mobile.impressions
    );

    // Per-banner performance
    const perBannerRaw = await evQb
      .clone()
      .leftJoin("banners", "b", "b.id = e.banner_id")
      .select("e.banner_id", "banner_id")
      .addSelect("MAX(b.title)", "title")
      .addSelect("MAX(b.status)", "status")
      .addSelect("MAX(b.campaign_name)", "campaign_name")
      .addSelect(
        `SUM(CASE WHEN e.event_type = '${BannerEventType.IMPRESSION}' THEN 1 ELSE 0 END)`,
        "impressions"
      )
      .addSelect(
        `SUM(CASE WHEN e.event_type = '${BannerEventType.CLICK}' THEN 1 ELSE 0 END)`,
        "clicks"
      )
      .groupBy("e.banner_id")
      .getRawMany();

    const bannerMetrics = perBannerRaw
      .map((r) => {
        const impressions = Number(r.impressions || 0);
        const clicks = Number(r.clicks || 0);
        return {
          banner_id: Number(r.banner_id),
          title: r.title || `Banner #${r.banner_id}`,
          status: r.status || BannerStatus.INACTIVE,
          campaign_name: r.campaign_name || null,
          impressions,
          clicks,
          ctr: this.calcCtr(clicks, impressions),
        };
      })
      .sort((a, b) => b.ctr - a.ctr || b.clicks - a.clicks);

    // Campaign breakdown
    const campaignRaw = await evQb
      .clone()
      .select("COALESCE(e.campaign_name, 'Uncategorized')", "campaign_name")
      .addSelect(
        `SUM(CASE WHEN e.event_type = '${BannerEventType.IMPRESSION}' THEN 1 ELSE 0 END)`,
        "impressions"
      )
      .addSelect(
        `SUM(CASE WHEN e.event_type = '${BannerEventType.CLICK}' THEN 1 ELSE 0 END)`,
        "clicks"
      )
      .groupBy("COALESCE(e.campaign_name, 'Uncategorized')")
      .getRawMany();

    const campaignBreakdown = campaignRaw.map((r) => {
      const impressions = Number(r.impressions || 0);
      const clicks = Number(r.clicks || 0);
      return {
        campaign_name: r.campaign_name,
        impressions,
        clicks,
        ctr: this.calcCtr(clicks, impressions),
      };
    });

    // Category breakdown
    const categoryRaw = await evQb
      .clone()
      .leftJoin("categories", "c", "c.id = e.category_id")
      .select("e.category_id", "category_id")
      .addSelect("COALESCE(MAX(c.name), 'General')", "category_name")
      .addSelect(
        `SUM(CASE WHEN e.event_type = '${BannerEventType.IMPRESSION}' THEN 1 ELSE 0 END)`,
        "impressions"
      )
      .addSelect(
        `SUM(CASE WHEN e.event_type = '${BannerEventType.CLICK}' THEN 1 ELSE 0 END)`,
        "clicks"
      )
      .groupBy("e.category_id")
      .getRawMany();

    const categoryBreakdown = categoryRaw.map((r) => {
      const impressions = Number(r.impressions || 0);
      const clicks = Number(r.clicks || 0);
      return {
        category_id: r.category_id ? Number(r.category_id) : null,
        category_name: r.category_name,
        impressions,
        clicks,
        ctr: this.calcCtr(clicks, impressions),
      };
    });

    return {
      overview: {
        total_banners: totalBanners,
        active_banners: counts.active,
        inactive_banners: counts.inactive,
        scheduled_banners: counts.scheduled,
        expired_banners: counts.expired,
        total_impressions: totalImpressions,
        total_clicks: totalClicks,
        overall_ctr: this.calcCtr(totalClicks, totalImpressions),
      },
      platform_performance: platformStats,
      top_performing: bannerMetrics.slice(0, 5),
      lowest_performing: [...bannerMetrics].sort((a, b) => a.ctr - b.ctr || a.clicks - b.clicks).slice(0, 5),
      banners: bannerMetrics,
      campaigns: campaignBreakdown,
      categories: categoryBreakdown,
    };
  }

  async getBannerAnalytics(bannerId: number, startDate?: string, endDate?: string) {
    const banner = await this.bannerRepo.findOne({ where: { id: bannerId } });
    if (!banner) {
      throw Object.assign(new Error("Banner not found."), { statusCode: 404 });
    }

    const qb = this.eventRepo
      .createQueryBuilder("e")
      .where("e.banner_id = :bannerId", { bannerId });

    const parsedStart = parseUtcDate(startDate);
    const parsedEnd = parseUtcDate(endDate);
    if (parsedStart) qb.andWhere("e.created_at >= :start", { start: parsedStart });
    if (parsedEnd) qb.andWhere("e.created_at <= :end", { end: parsedEnd });

    const events = await qb.getMany();
    let impressions = 0;
    let clicks = 0;
    const uniqueSessions = new Set<string>();
    const byPlatform: Record<string, { impressions: number; clicks: number; ctr: number }> = {
      web: { impressions: 0, clicks: 0, ctr: 0 },
      mobile: { impressions: 0, clicks: 0, ctr: 0 },
    };

    for (const ev of events) {
      const p = ev.platform === "mobile" ? "mobile" : "web";
      if (ev.session_id) uniqueSessions.add(ev.session_id);
      if (ev.event_type === BannerEventType.IMPRESSION) {
        impressions++;
        byPlatform[p].impressions++;
      } else if (ev.event_type === BannerEventType.CLICK) {
        clicks++;
        byPlatform[p].clicks++;
      }
    }

    byPlatform.web.ctr = this.calcCtr(byPlatform.web.clicks, byPlatform.web.impressions);
    byPlatform.mobile.ctr = this.calcCtr(byPlatform.mobile.clicks, byPlatform.mobile.impressions);

    return {
      banner_id: banner.id,
      title: banner.title,
      status: banner.status,
      campaign_name: banner.campaign_name,
      impressions,
      clicks,
      unique_sessions: uniqueSessions.size,
      ctr: this.calcCtr(clicks, impressions),
      platform_performance: byPlatform,
    };
  }
}

export const bannerAnalyticsService = new BannerAnalyticsService();
