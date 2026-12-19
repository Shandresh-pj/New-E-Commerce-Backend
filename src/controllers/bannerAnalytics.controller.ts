import { Request, Response } from "express";
import { bannerAnalyticsService } from "../services/bannerAnalytics.service";
import { BannerEventType } from "../entities/banner.entity";

function handleError(res: Response, err: any, fallbackMessage: string) {
  const status = Number(err?.statusCode) || 500;
  return res.status(status).json({
    success: false,
    message: status >= 500 ? fallbackMessage : err?.message || fallbackMessage,
  });
}

export class BannerAnalyticsController {
  // POST /api/banners/:id/impression
  async recordImpression(req: Request, res: Response) {
    try {
      const bannerId = Number(req.params.id);
      if (!Number.isInteger(bannerId) || bannerId <= 0) {
        return res.status(400).json({ success: false, message: "Invalid banner ID." });
      }
      const platform = req.body?.platform === "mobile" ? "mobile" : "web";
      const sessionId = req.body?.session_id || (req.headers["x-session-id"] as string) || null;
      const result = await bannerAnalyticsService.recordEvent(
        bannerId,
        BannerEventType.IMPRESSION,
        platform,
        sessionId
      );
      return res.status(result.recorded ? 201 : 200).json({ success: true, data: result });
    } catch (err: any) {
      return handleError(res, err, "Failed to record banner impression.");
    }
  }

  // POST /api/banners/:id/click
  async recordClick(req: Request, res: Response) {
    try {
      const bannerId = Number(req.params.id);
      if (!Number.isInteger(bannerId) || bannerId <= 0) {
        return res.status(400).json({ success: false, message: "Invalid banner ID." });
      }
      const platform = req.body?.platform === "mobile" ? "mobile" : "web";
      const sessionId = req.body?.session_id || (req.headers["x-session-id"] as string) || null;
      const result = await bannerAnalyticsService.recordEvent(
        bannerId,
        BannerEventType.CLICK,
        platform,
        sessionId
      );
      return res.status(result.recorded ? 201 : 200).json({ success: true, data: result });
    } catch (err: any) {
      return handleError(res, err, "Failed to record banner click.");
    }
  }

  // GET /api/admin/banners/analytics
  async getDashboardAnalytics(req: Request, res: Response) {
    try {
      const startDate = req.query.start_date as string | undefined;
      const endDate = req.query.end_date as string | undefined;
      const summary = await bannerAnalyticsService.getDashboardSummary(startDate, endDate);
      return res.json({ success: true, data: summary });
    } catch (err: any) {
      return handleError(res, err, "Failed to load banner analytics.");
    }
  }

  // GET /api/admin/banners/:id/analytics
  async getBannerAnalytics(req: Request, res: Response) {
    try {
      const bannerId = Number(req.params.id);
      if (!Number.isInteger(bannerId) || bannerId <= 0) {
        return res.status(400).json({ success: false, message: "Invalid banner ID." });
      }
      const startDate = req.query.start_date as string | undefined;
      const endDate = req.query.end_date as string | undefined;
      const stats = await bannerAnalyticsService.getBannerAnalytics(bannerId, startDate, endDate);
      return res.json({ success: true, data: stats });
    } catch (err: any) {
      return handleError(res, err, "Failed to load banner analytics.");
    }
  }
}

export const bannerAnalyticsController = new BannerAnalyticsController();
