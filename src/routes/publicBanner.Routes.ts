import { Router } from "express";
import { bannerController } from "../controllers/banner.controller";
import { bannerAnalyticsController } from "../controllers/bannerAnalytics.controller";

const router = Router();

/**
 * @swagger
 * tags:
 *   - name: Public Banners
 *     description: Public storefront banner endpoints for web and mobile clients
 */

/**
 * @swagger
 * /banners:
 *   get:
 *     summary: List Active Public Banners
 *     description: Returns currently active, non-expired banners filtered by platform and optional category. Never exposes admin metadata.
 *     tags: [Public Banners]
 *     security: []
 *     parameters:
 *       - in: query
 *         name: platform
 *         schema:
 *           type: string
 *           enum: [web, mobile]
 *           default: web
 *         description: Target client platform
 *       - in: query
 *         name: category_id
 *         schema:
 *           type: integer
 *           example: 5
 *         description: Optional category ID to filter banners
 *     responses:
 *       200:
 *         description: Active public banners returned successfully
 *         headers:
 *           X-Banner-Version:
 *             schema:
 *               type: string
 *             description: Current banner cache version
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 version:
 *                   type: integer
 *                   example: 3
 *                 platform:
 *                   type: string
 *                   example: web
 *                 count:
 *                   type: integer
 *                   example: 4
 *                 data:
 *                   type: array
 *                   items:
 *                     type: object
 *       500:
 *         description: Failed to load banners
 */
// Public storefront endpoints (web & mobile) — never expose admin metadata
router.get("/banners", bannerController.listPublic.bind(bannerController));

/**
 * @swagger
 * /banners/{id}:
 *   get:
 *     summary: Get Public Banner by ID
 *     description: Fetch a single active public banner by its ID without exposing admin metadata.
 *     tags: [Public Banners]
 *     security: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *           example: 1
 *         description: Banner ID
 *     responses:
 *       200:
 *         description: Public banner details retrieved successfully
 *       400:
 *         description: Invalid banner ID
 *       404:
 *         description: Banner not found or inactive
 *       500:
 *         description: Failed to load banner
 */
router.get("/banners/:id", bannerController.getPublicById.bind(bannerController));

/**
 * @swagger
 * /banners/{id}/impression:
 *   post:
 *     summary: Record Banner Impression
 *     description: Privacy-conscious impression tracking for storefront banners (deduplicated by session).
 *     tags: [Public Banners]
 *     security: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *           example: 1
 *         description: Banner ID
 *       - in: header
 *         name: x-session-id
 *         required: false
 *         schema:
 *           type: string
 *         description: Optional anonymous session identifier for deduplication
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
 *                 example: web
 *               session_id:
 *                 type: string
 *                 example: sess_abc123
 *     responses:
 *       201:
 *         description: Impression recorded successfully
 *       200:
 *         description: Duplicate impression skipped
 *       400:
 *         description: Invalid banner ID
 *       404:
 *         description: Banner not found
 *       500:
 *         description: Failed to record banner impression
 */
// Public privacy-conscious analytics tracking
router.post(
  "/banners/:id/impression",
  bannerAnalyticsController.recordImpression.bind(bannerAnalyticsController)
);

/**
 * @swagger
 * /banners/{id}/click:
 *   post:
 *     summary: Record Banner Click
 *     description: Privacy-conscious click tracking for storefront banners (deduplicated by session).
 *     tags: [Public Banners]
 *     security: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *           example: 1
 *         description: Banner ID
 *       - in: header
 *         name: x-session-id
 *         required: false
 *         schema:
 *           type: string
 *         description: Optional anonymous session identifier for deduplication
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
 *                 example: web
 *               session_id:
 *                 type: string
 *                 example: sess_abc123
 *     responses:
 *       201:
 *         description: Click recorded successfully
 *       200:
 *         description: Duplicate click skipped
 *       400:
 *         description: Invalid banner ID
 *       404:
 *         description: Banner not found
 *       500:
 *         description: Failed to record banner click
 */
router.post(
  "/banners/:id/click",
  bannerAnalyticsController.recordClick.bind(bannerAnalyticsController)
);

export default router;
