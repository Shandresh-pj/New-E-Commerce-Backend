import { Request, Response } from "express";
import { FestivalService } from "../services/festival.service";
import dataSource from "../config/database";
import { Festival } from "../entities/festival.entity";

export class FestivalController {
  /**
   * GET /api/festivals/today
   * Query params:
   *  - state: State code ('ALL', 'TN', 'KL')
   *  - date: Optional override date (YYYY-MM-DD) for preview/demo mode
   */
  public static async getToday(req: Request, res: Response): Promise<void> {
    try {
      const state = (req.query.state as string) || "ALL";
      const date = req.query.date as string | undefined;

      const result = await FestivalService.getTodayFestival(state, date);
      res.status(200).json({
        success: true,
        data: result
      });
    } catch (err: any) {
      console.error("[FestivalController.getToday] Error:", err);
      res.status(500).json({
        success: false,
        message: "இன்றைய திருவிழா தகவலைப் பெற முடியவில்லை.",
        error: process.env.NODE_ENV === "development" ? err.message : undefined
      });
    }
  }

  /**
   * GET /api/festivals/calendar
   * Query params:
   *  - year: Calendar year (e.g., 2025, 2026, 2027, 2028)
   *  - state: State code ('ALL', 'TN', 'KL')
   *  - category: Festival category filter
   *  - holidayOnly: 'true' to filter only official public holidays
   */
  public static async getCalendar(req: Request, res: Response): Promise<void> {
    try {
      const year = parseInt(req.query.year as string, 10) || new Date().getFullYear();
      const state = (req.query.state as string) || "ALL";
      const category = req.query.category as string | undefined;
      const isHolidayOnly = req.query.holidayOnly === "true";

      const calendar = await FestivalService.getCalendar(year, state, category, isHolidayOnly);
      res.status(200).json({
        success: true,
        data: {
          year,
          state,
          total_festivals: calendar.length,
          festivals: calendar
        }
      });
    } catch (err: any) {
      console.error("[FestivalController.getCalendar] Error:", err);
      res.status(500).json({
        success: false,
        message: "திருவிழா நாட்காட்டியைப் பெற முடியவில்லை.",
        error: process.env.NODE_ENV === "development" ? err.message : undefined
      });
    }
  }

  /**
   * GET /api/festivals/upcoming
   * Query params:
   *  - limit: Number of festivals to retrieve (default 6)
   *  - state: State code ('ALL', 'TN', 'KL')
   */
  public static async getUpcoming(req: Request, res: Response): Promise<void> {
    try {
      const limit = parseInt(req.query.limit as string, 10) || 6;
      const state = (req.query.state as string) || "ALL";
      const fromDate = req.query.fromDate as string | undefined;

      const upcoming = await FestivalService.getUpcomingFestivals(limit, state, fromDate);
      res.status(200).json({
        success: true,
        data: {
          total: upcoming.length,
          festivals: upcoming
        }
      });
    } catch (err: any) {
      console.error("[FestivalController.getUpcoming] Error:", err);
      res.status(500).json({
        success: false,
        message: "வரவிருக்கும் திருவிழாக்களைப் பெற முடியவில்லை."
      });
    }
  }

  /**
   * GET /api/festivals/states
   */
  public static getStates(_req: Request, res: Response): void {
    res.status(200).json({
      success: true,
      data: FestivalService.getStatesRegistry()
    });
  }

  /**
   * GET /api/festivals/:id
   */
  public static async getFestivalById(req: Request, res: Response): Promise<void> {
    try {
      const rawId = req.params["id"];
      const id = parseInt(String(rawId), 10);
      if (isNaN(id)) {
        res.status(400).json({ success: false, message: "தவறான திருவிழா அடையாள எண்." });
        return;
      }

      const festRepo = dataSource.getRepository(Festival);
      const festival = await festRepo.findOne({
        where: { id },
        relations: { theme: true, occurrences: true }
      });

      if (!festival) {
        res.status(404).json({ success: false, message: "திருவிழா தகவல் கிடைக்கவில்லை." });
        return;
      }

      res.status(200).json({ success: true, data: festival });
    } catch {
      res.status(500).json({ success: false, message: "திருவிழா விவரங்களைப் பெற முடியவில்லை." });
    }
  }

  /**
   * POST /api/admin/festivals
   * Dynamically creates or updates a festival + theme + occurrences directly in DB.
   */
  public static async upsertFestival(req: Request, res: Response): Promise<void> {
    try {
      const payload = req.body;
      if (!payload || !payload.slug || !payload.name || !payload.greeting_title) {
        res.status(400).json({
          success: false,
          message: "திருவிழா சேமிக்க slug, name மற்றும் greeting_title கட்டாயம் தேவை."
        });
        return;
      }

      const result = await FestivalService.upsertFestival(payload);
      res.status(200).json({
        success: true,
        message: "திருவிழா தரவுகள் தரவுத்தளத்தில் வெற்றிகரமாக சேமிக்கப்பட்டன.",
        data: result
      });
    } catch (err: any) {
      console.error("[FestivalController.upsertFestival] Error:", err);
      res.status(500).json({
        success: false,
        message: "திருவிழா தரவுகளை சேமிப்பதில் பிழை ஏற்பட்டது.",
        error: process.env.NODE_ENV === "development" ? err.message : undefined
      });
    }
  }

  /**
   * POST /api/admin/festivals/seed
   * Accepts a dynamic `festivals` array from request body to sync into DB (no static files).
   */
  public static async syncDynamicCatalog(req: Request, res: Response): Promise<void> {
    try {
      const festivalsPayload = req.body?.festivals;
      if (!Array.isArray(festivalsPayload) || festivalsPayload.length === 0) {
        res.status(400).json({
          success: false,
          message: "நிலையான கோப்புகள் நீக்கப்பட்டுவிட்டன. req.body.festivals வழியாக இயங்கும் திருவிழா தரவுகளை அனுப்பவும்."
        });
        return;
      }

      const stats = await FestivalService.upsertFestivalCatalog(festivalsPayload);
      res.status(200).json({
        success: true,
        message: "திருவிழா தரவுகள் தரவுத்தளத்தில் புதுப்பிக்கப்பட்டன.",
        data: stats
      });
    } catch (err: any) {
      console.error("[FestivalController.syncDynamicCatalog] Error:", err);
      res.status(500).json({
        success: false,
        message: "திருவிழா தொகுப்பைப் புதுப்பிப்பதில் தோல்வி.",
        error: process.env.NODE_ENV === "development" ? err.message : undefined
      });
    }
  }

  /**
   * POST /api/admin/festivals/clear-cache
   */
  public static async clearCache(_req: Request, res: Response): Promise<void> {
    try {
      await FestivalService.clearCache();
      res.status(200).json({
        success: true,
        message: "திருவிழா நினைவகத் தேக்கம் (Cache) வெற்றிகரமாக அழிக்கப்பட்டது."
      });
    } catch {
      res.status(500).json({ success: false, message: "நினைவகத் தேக்கத்தை அழிக்க முடியவில்லை." });
    }
  }
}
