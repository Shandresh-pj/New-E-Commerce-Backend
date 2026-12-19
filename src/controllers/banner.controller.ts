import { Request, Response } from "express";
import { bannerService, AuditActor } from "../services/banner.service";
import { BannerUploadService } from "../services/bannerUpload.service";
import { BannerStatus } from "../entities/banner.entity";

function getActor(req: any): AuditActor {
  return {
    userId: req.user?.id ?? req.user?.userId ?? null,
    email: req.user?.email ?? null,
    ip: req.ip || req.socket?.remoteAddress || null,
  };
}

function handleError(res: Response, err: any, fallbackMessage: string) {
  const status = Number(err?.statusCode) || 500;
  return res.status(status).json({
    success: false,
    message: status >= 500 ? fallbackMessage : err?.message || fallbackMessage,
    ...(err?.errors ? { errors: err.errors } : {}),
  });
}

export class BannerController {
  // POST /api/admin/banners
  async create(req: Request, res: Response) {
    try {
      const banner = await bannerService.create(req.body, getActor(req));
      return res.status(201).json({
        success: true,
        message: "Banner created successfully.",
        data: banner,
      });
    } catch (err: any) {
      return handleError(res, err, "Failed to create banner.");
    }
  }

  // GET /api/admin/banners
  async listAdmin(req: Request, res: Response) {
    try {
      const result = await bannerService.listAdmin({
        search: req.query.search as string,
        status: req.query.status as string,
        platform: req.query.platform as string,
        banner_type: req.query.banner_type as string,
        category_id: req.query.category_id ? Number(req.query.category_id) : undefined,
        start_date: req.query.start_date as string,
        end_date: req.query.end_date as string,
        sortBy: req.query.sortBy as string,
        sortOrder: (req.query.sortOrder as string)?.toUpperCase() === "DESC" ? "DESC" : "ASC",
        page: req.query.page ? Number(req.query.page) : 1,
        limit: req.query.limit ? Number(req.query.limit) : 20,
      });

      return res.json({
        success: true,
        data: result.items,
        pagination: result.pagination,
      });
    } catch (err: any) {
      return handleError(res, err, "Failed to load banners.");
    }
  }

  // GET /api/admin/banners/:id
  async getById(req: Request, res: Response) {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ success: false, message: "Invalid banner ID." });
      }
      const banner = await bannerService.getById(id);
      return res.json({ success: true, data: banner });
    } catch (err: any) {
      return handleError(res, err, "Failed to load banner.");
    }
  }

  // PUT /api/admin/banners/:id
  async update(req: Request, res: Response) {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ success: false, message: "Invalid banner ID." });
      }
      const banner = await bannerService.update(id, req.body, getActor(req));
      return res.json({
        success: true,
        message: "Banner updated successfully.",
        data: banner,
      });
    } catch (err: any) {
      return handleError(res, err, "Failed to update banner.");
    }
  }

  // DELETE /api/admin/banners/:id
  async remove(req: Request, res: Response) {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ success: false, message: "Invalid banner ID." });
      }
      await bannerService.delete(id, getActor(req));
      return res.json({ success: true, message: "Banner deleted successfully." });
    } catch (err: any) {
      return handleError(res, err, "Failed to delete banner.");
    }
  }

  // PATCH /api/admin/banners/:id/status
  async updateStatus(req: Request, res: Response) {
    try {
      const id = Number(req.params.id);
      const status = req.body?.status as BannerStatus;
      if (!Object.values(BannerStatus).includes(status)) {
        return res.status(400).json({ success: false, message: "Invalid banner status." });
      }
      const banner = await bannerService.setStatus(id, status, getActor(req));
      return res.json({
        success: true,
        message: `Banner status updated to '${banner.status}'.`,
        data: banner,
      });
    } catch (err: any) {
      return handleError(res, err, "Failed to update banner status.");
    }
  }

  // PATCH /api/admin/banners/:id/activate
  async activate(req: Request, res: Response) {
    try {
      const id = Number(req.params.id);
      const banner = await bannerService.setStatus(id, BannerStatus.ACTIVE, getActor(req));
      return res.json({
        success: true,
        message: "Banner activated successfully.",
        data: banner,
      });
    } catch (err: any) {
      return handleError(res, err, "Failed to activate banner.");
    }
  }

  // PATCH /api/admin/banners/:id/deactivate
  async deactivate(req: Request, res: Response) {
    try {
      const id = Number(req.params.id);
      const banner = await bannerService.setStatus(id, BannerStatus.INACTIVE, getActor(req));
      return res.json({
        success: true,
        message: "Banner deactivated successfully.",
        data: banner,
      });
    } catch (err: any) {
      return handleError(res, err, "Failed to deactivate banner.");
    }
  }

  // POST /api/admin/banners/upload
  async uploadImage(req: Request, res: Response) {
    try {
      const variantRaw = String(req.body?.variant || req.query?.variant || "desktop").toLowerCase();
      const variant: "desktop" | "mobile" | "tablet" =
        variantRaw === "mobile" || variantRaw === "tablet" ? variantRaw : "desktop";

      if (req.file) {
        const asset = await BannerUploadService.processAndSave(req.file, variant);
        return res.status(201).json({
          success: true,
          message: "Banner image uploaded and optimized.",
          data: asset,
        });
      }

      const files = req.files as Record<string, Express.Multer.File[]> | undefined;
      if (files && typeof files === "object") {
        const uploaded: Record<string, any> = {};
        for (const field of ["desktop", "mobile", "tablet"] as const) {
          const list = files[field];
          if (Array.isArray(list) && list[0]) {
            uploaded[field] = await BannerUploadService.processAndSave(list[0], field);
          }
        }
        if (Object.keys(uploaded).length > 0) {
          return res.status(201).json({
            success: true,
            message: "Banner images uploaded and optimized.",
            data: uploaded,
          });
        }
      }

      return res.status(400).json({ success: false, message: "No image file provided." });
    } catch (err: any) {
      return handleError(res, err, "Failed to upload banner image.");
    }
  }

  // POST /api/admin/banners/:id/preview
  async preview(req: Request, res: Response) {
    try {
      const id = Number(req.params.id);
      const banner = await bannerService.getById(id);
      const platform = req.body?.platform === "mobile" ? "mobile" : "web";
      return res.json({
        success: true,
        data: {
          ...banner,
          preview_platform: platform,
          preview_image_url:
            platform === "mobile"
              ? banner.mobile_image_url || banner.desktop_image_url
              : banner.desktop_image_url || banner.mobile_image_url,
        },
      });
    } catch (err: any) {
      return handleError(res, err, "Failed to generate banner preview.");
    }
  }

  // GET /api/admin/banners/settings
  async getSettings(_req: Request, res: Response) {
    try {
      const settings = await bannerService.getSettings();
      return res.json({ success: true, data: settings });
    } catch (err: any) {
      return handleError(res, err, "Failed to fetch banner settings.");
    }
  }

  // PUT /api/admin/banners/settings
  async updateSettings(req: Request, res: Response) {
    try {
      const settings = await bannerService.updateSettings(req.body, getActor(req));
      return res.json({
        success: true,
        message: "Banner settings updated successfully.",
        data: settings,
      });
    } catch (err: any) {
      return handleError(res, err, "Failed to update banner settings.");
    }
  }

  // GET /api/admin/banners/audit-logs
  async getAuditLogs(req: Request, res: Response) {
    try {
      const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
      const bannerId = req.query.banner_id ? Number(req.query.banner_id) : undefined;
      const logs = await bannerService.getAuditLogs(limit, bannerId);
      return res.json({ success: true, data: logs });
    } catch (err: any) {
      return handleError(res, err, "Failed to fetch banner audit logs.");
    }
  }

  // GET /api/banners?platform=web|mobile
  async listPublic(req: Request, res: Response) {
    try {
      const platform = req.query.platform === "mobile" ? "mobile" : "web";
      const categoryId = req.query.category_id ? Number(req.query.category_id) : undefined;
      const result = await bannerService.listPublic(platform, categoryId);

      res.setHeader("Cache-Control", "public, max-age=30, stale-while-revalidate=60");
      res.setHeader("X-Banner-Version", String(result.version));

      return res.json({
        success: true,
        version: result.version,
        platform: result.platform,
        count: result.count,
        data: result.items,
      });
    } catch (err: any) {
      return handleError(res, err, "Failed to load banners.");
    }
  }

  // GET /api/banners/:id
  async getPublicById(req: Request, res: Response) {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ success: false, message: "Invalid banner ID." });
      }
      const banner = await bannerService.getPublicById(id);
      return res.json({ success: true, data: banner });
    } catch (err: any) {
      return handleError(res, err, "Failed to load banner.");
    }
  }
}

export const bannerController = new BannerController();
