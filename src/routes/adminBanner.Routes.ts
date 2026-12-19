import { Router } from "express";
import authenticateMiddleware from "../middleware/authenticate.middleware";
import { authorize } from "../middleware/authorize";
import { UserType } from "../utils/Role-Access";
import { bannerController } from "../controllers/banner.controller";
import { bannerAnalyticsController } from "../controllers/bannerAnalytics.controller";
import { bannerImageMulter } from "../services/bannerUpload.service";

const router = Router();

const BANNER_ADMIN_ROLES = [
  UserType.SUPER_ADMIN,
  UserType.ADMIN,
  UserType.BRANCH_MANAGER,
];

/**
 * @swagger
 * tags:
 *   - name: Admin Banners
 *     description: Protected banner management, image upload, preview, analytics, settings, and audit logs
 * components:
 *   schemas:
 *     BannerInput:
 *       type: object
 *       required:
 *         - title
 *       properties:
 *         title:
 *           type: string
 *           maxLength: 200
 *           example: Mega Weekend Sale
 *         description:
 *           type: string
 *           nullable: true
 *           example: Up to 40% off across electronics and fashion
 *         desktop_image_url:
 *           type: string
 *           nullable: true
 *           example: /uploads/images/banners/desktop-banner.webp
 *         mobile_image_url:
 *           type: string
 *           nullable: true
 *           example: /uploads/images/banners/mobile-banner.webp
 *         tablet_image_url:
 *           type: string
 *           nullable: true
 *           example: /uploads/images/banners/tablet-banner.webp
 *         banner_type:
 *           type: string
 *           enum: [promotional, category, product, campaign, seasonal, custom]
 *           default: promotional
 *         redirect_type:
 *           type: string
 *           enum: [category, subcategory, product, internal_page, external_url]
 *           default: internal_page
 *         redirect_target_id:
 *           type: integer
 *           nullable: true
 *           example: 12
 *         redirect_url:
 *           type: string
 *           nullable: true
 *           example: /offers/weekend
 *         primary_category_id:
 *           type: integer
 *           nullable: true
 *           example: 3
 *         subcategory_id:
 *           type: integer
 *           nullable: true
 *           example: 9
 *         display_platform:
 *           type: string
 *           enum: [web, mobile, both]
 *           default: both
 *         display_order:
 *           type: integer
 *           default: 0
 *           example: 1
 *         start_date:
 *           type: string
 *           format: date-time
 *           nullable: true
 *         end_date:
 *           type: string
 *           format: date-time
 *           nullable: true
 *         status:
 *           type: string
 *           enum: [active, inactive, scheduled, expired]
 *           default: inactive
 *         campaign_name:
 *           type: string
 *           nullable: true
 *           example: Winter Launch 2026
 *         internal_ref:
 *           type: string
 *           nullable: true
 *           example: BNR-2026-01
 */

// All admin banner endpoints require valid JWT + RBAC role authorization
router.use("/admin/banners", authenticateMiddleware);

// Static sub-routes MUST be declared before /:id routes

/**
 * @swagger
 * /admin/banners/analytics:
 *   get:
 *     summary: Get Banner Dashboard Analytics
 *     description: Returns aggregated impressions, clicks, CTR, and top-performing banners for the selected date range.
 *     tags: [Admin Banners]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: start_date
 *         schema:
 *           type: string
 *           format: date-time
 *         description: Optional start date filter (ISO 8601)
 *       - in: query
 *         name: end_date
 *         schema:
 *           type: string
 *           format: date-time
 *         description: Optional end date filter (ISO 8601)
 *     responses:
 *       200:
 *         description: Dashboard analytics retrieved successfully
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       500:
 *         description: Failed to load banner analytics
 */
router.get(
  "/admin/banners/analytics",
  authorize({ roles: [...BANNER_ADMIN_ROLES, UserType.BRANCH] }),
  bannerAnalyticsController.getDashboardAnalytics.bind(bannerAnalyticsController)
);

/**
 * @swagger
 * /admin/banners/settings:
 *   get:
 *     summary: Get Banner Module Settings
 *     description: Retrieves global storefront banner carousel/display settings.
 *     tags: [Admin Banners]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Banner settings retrieved successfully
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       500:
 *         description: Failed to fetch banner settings
 */
router.get(
  "/admin/banners/settings",
  authorize({ roles: BANNER_ADMIN_ROLES }),
  bannerController.getSettings.bind(bannerController)
);

/**
 * @swagger
 * /admin/banners/settings:
 *   put:
 *     summary: Update Banner Module Settings
 *     description: Updates global banner carousel/display settings. Restricted to Super Admin and Admin.
 *     tags: [Admin Banners]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             additionalProperties: true
 *     responses:
 *       200:
 *         description: Banner settings updated successfully
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden — Super Admin or Admin required
 *       500:
 *         description: Failed to update banner settings
 */
router.put(
  "/admin/banners/settings",
  authorize({ roles: [UserType.SUPER_ADMIN, UserType.ADMIN] }),
  bannerController.updateSettings.bind(bannerController)
);

/**
 * @swagger
 * /admin/banners/audit-logs:
 *   get:
 *     summary: Get Banner Audit Logs
 *     description: Returns recent audit trail events for banner changes. Restricted to Super Admin and Admin.
 *     tags: [Admin Banners]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 200
 *           default: 50
 *         description: Maximum number of audit log entries to return
 *       - in: query
 *         name: banner_id
 *         schema:
 *           type: integer
 *         description: Optional filter by banner ID
 *     responses:
 *       200:
 *         description: Audit logs retrieved successfully
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden — Super Admin or Admin required
 *       500:
 *         description: Failed to fetch banner audit logs
 */
router.get(
  "/admin/banners/audit-logs",
  authorize({ roles: [UserType.SUPER_ADMIN, UserType.ADMIN] }),
  bannerController.getAuditLogs.bind(bannerController)
);

/**
 * @swagger
 * /admin/banners/upload:
 *   post:
 *     summary: Upload Banner Image
 *     description: Uploads and optimizes a banner image for desktop, mobile, or tablet display.
 *     tags: [Admin Banners]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: variant
 *         schema:
 *           type: string
 *           enum: [desktop, mobile, tablet]
 *           default: desktop
 *         description: Target responsive image variant
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required:
 *               - image
 *             properties:
 *               image:
 *                 type: string
 *                 format: binary
 *                 description: Banner image file
 *               variant:
 *                 type: string
 *                 enum: [desktop, mobile, tablet]
 *                 default: desktop
 *     responses:
 *       201:
 *         description: Banner image uploaded and optimized
 *       400:
 *         description: No image file provided or invalid file
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       500:
 *         description: Failed to upload banner image
 */
router.post(
  "/admin/banners/upload",
  authorize({ roles: BANNER_ADMIN_ROLES }),
  bannerImageMulter.single("image"),
  bannerController.uploadImage.bind(bannerController)
);

// CRUD routes

/**
 * @swagger
 * /admin/banners:
 *   post:
 *     summary: Create Banner
 *     description: Creates a new banner with scheduling, category targeting, and redirect configuration.
 *     tags: [Admin Banners]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/BannerInput'
 *     responses:
 *       201:
 *         description: Banner created successfully
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       500:
 *         description: Failed to create banner
 */
router.post(
  "/admin/banners",
  authorize({ roles: BANNER_ADMIN_ROLES }),
  bannerController.create.bind(bannerController)
);

/**
 * @swagger
 * /admin/banners:
 *   get:
 *     summary: List Banners (Admin)
 *     description: Returns paginated banners with filtering, search, and sorting options.
 *     tags: [Admin Banners]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: search
 *         schema:
 *           type: string
 *         description: Search by title, campaign name, or reference
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: [active, inactive, scheduled, expired]
 *       - in: query
 *         name: platform
 *         schema:
 *           type: string
 *           enum: [web, mobile, both]
 *       - in: query
 *         name: banner_type
 *         schema:
 *           type: string
 *           enum: [promotional, category, product, campaign, seasonal, custom]
 *       - in: query
 *         name: category_id
 *         schema:
 *           type: integer
 *       - in: query
 *         name: start_date
 *         schema:
 *           type: string
 *           format: date-time
 *       - in: query
 *         name: end_date
 *         schema:
 *           type: string
 *           format: date-time
 *       - in: query
 *         name: sortBy
 *         schema:
 *           type: string
 *       - in: query
 *         name: sortOrder
 *         schema:
 *           type: string
 *           enum: [ASC, DESC]
 *           default: ASC
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           default: 1
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 20
 *     responses:
 *       200:
 *         description: Banners retrieved successfully
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       500:
 *         description: Failed to load banners
 */
router.get(
  "/admin/banners",
  authorize({ roles: [...BANNER_ADMIN_ROLES, UserType.BRANCH] }),
  bannerController.listAdmin.bind(bannerController)
);

/**
 * @swagger
 * /admin/banners/{id}/analytics:
 *   get:
 *     summary: Get Single Banner Analytics
 *     description: Returns impressions, clicks, and CTR metrics for a specific banner.
 *     tags: [Admin Banners]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *           example: 1
 *       - in: query
 *         name: start_date
 *         schema:
 *           type: string
 *           format: date-time
 *       - in: query
 *         name: end_date
 *         schema:
 *           type: string
 *           format: date-time
 *     responses:
 *       200:
 *         description: Banner analytics retrieved successfully
 *       400:
 *         description: Invalid banner ID
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Banner not found
 *       500:
 *         description: Failed to load banner analytics
 */
router.get(
  "/admin/banners/:id/analytics",
  authorize({ roles: [...BANNER_ADMIN_ROLES, UserType.BRANCH] }),
  bannerAnalyticsController.getBannerAnalytics.bind(bannerAnalyticsController)
);

/**
 * @swagger
 * /admin/banners/{id}/preview:
 *   post:
 *     summary: Preview Banner
 *     description: Generates a web or mobile preview payload for the specified banner.
 *     tags: [Admin Banners]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *           example: 1
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               platform:
 *                 type: string
 *                 enum: [web, mobile]
 *                 default: web
 *     responses:
 *       200:
 *         description: Preview payload generated successfully
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Banner not found
 *       500:
 *         description: Failed to generate banner preview
 */
router.post(
  "/admin/banners/:id/preview",
  authorize({ roles: BANNER_ADMIN_ROLES }),
  bannerController.preview.bind(bannerController)
);

/**
 * @swagger
 * /admin/banners/{id}/status:
 *   patch:
 *     summary: Update Banner Status
 *     description: Updates a banner's status (`active`, `inactive`, `scheduled`, or `expired`).
 *     tags: [Admin Banners]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *           example: 1
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - status
 *             properties:
 *               status:
 *                 type: string
 *                 enum: [active, inactive, scheduled, expired]
 *                 example: active
 *     responses:
 *       200:
 *         description: Banner status updated successfully
 *       400:
 *         description: Invalid banner status
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Banner not found
 *       500:
 *         description: Failed to update banner status
 */
router.patch(
  "/admin/banners/:id/status",
  authorize({ roles: BANNER_ADMIN_ROLES }),
  bannerController.updateStatus.bind(bannerController)
);

/**
 * @swagger
 * /admin/banners/{id}/activate:
 *   patch:
 *     summary: Activate Banner
 *     description: Sets the specified banner status to `active`.
 *     tags: [Admin Banners]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *           example: 1
 *     responses:
 *       200:
 *         description: Banner activated successfully
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Banner not found
 *       500:
 *         description: Failed to activate banner
 */
router.patch(
  "/admin/banners/:id/activate",
  authorize({ roles: BANNER_ADMIN_ROLES }),
  bannerController.activate.bind(bannerController)
);

/**
 * @swagger
 * /admin/banners/{id}/deactivate:
 *   patch:
 *     summary: Deactivate Banner
 *     description: Sets the specified banner status to `inactive` and marks it manually deactivated.
 *     tags: [Admin Banners]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *           example: 1
 *     responses:
 *       200:
 *         description: Banner deactivated successfully
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Banner not found
 *       500:
 *         description: Failed to deactivate banner
 */
router.patch(
  "/admin/banners/:id/deactivate",
  authorize({ roles: BANNER_ADMIN_ROLES }),
  bannerController.deactivate.bind(bannerController)
);

/**
 * @swagger
 * /admin/banners/{id}:
 *   get:
 *     summary: Get Banner by ID (Admin)
 *     description: Retrieves full details and metadata for a single banner.
 *     tags: [Admin Banners]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *           example: 1
 *     responses:
 *       200:
 *         description: Banner details retrieved successfully
 *       400:
 *         description: Invalid banner ID
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Banner not found
 *       500:
 *         description: Failed to load banner
 */
router.get(
  "/admin/banners/:id",
  authorize({ roles: [...BANNER_ADMIN_ROLES, UserType.BRANCH] }),
  bannerController.getById.bind(bannerController)
);

/**
 * @swagger
 * /admin/banners/{id}:
 *   put:
 *     summary: Update Banner
 *     description: Updates fields, scheduling, category mapping, or redirect settings for an existing banner.
 *     tags: [Admin Banners]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *           example: 1
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/BannerInput'
 *     responses:
 *       200:
 *         description: Banner updated successfully
 *       400:
 *         description: Invalid banner ID or validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Banner not found
 *       500:
 *         description: Failed to update banner
 */
router.put(
  "/admin/banners/:id",
  authorize({ roles: BANNER_ADMIN_ROLES }),
  bannerController.update.bind(bannerController)
);

/**
 * @swagger
 * /admin/banners/{id}:
 *   delete:
 *     summary: Delete Banner
 *     description: Deletes a banner permanently. Restricted to Super Admin and Admin.
 *     tags: [Admin Banners]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *           example: 1
 *     responses:
 *       200:
 *         description: Banner deleted successfully
 *       400:
 *         description: Invalid banner ID
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden — Super Admin or Admin required
 *       404:
 *         description: Banner not found
 *       500:
 *         description: Failed to delete banner
 */
router.delete(
  "/admin/banners/:id",
  authorize({ roles: [UserType.SUPER_ADMIN, UserType.ADMIN] }),
  bannerController.remove.bind(bannerController)
);

export default router;
