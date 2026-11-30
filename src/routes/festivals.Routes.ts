import { Router } from "express";
import { FestivalController } from "../controllers/festival.controller";
import authenticateMiddleware from "../middleware/authenticate.middleware";
import { roleGuard } from "../middleware/roleGuard";
import { UserType } from "../utils/Role-Access";

const router = Router();

/**
 * @swagger
 * tags:
 *   name: TN & KL Cultural Festivals
 *   description: Tamil Nadu & Kerala Cultural Festival Calendar Engine (Pure DB Dynamic)
 */

/**
 * @swagger
 * /festivals/today:
 *   get:
 *     summary: Get Today's Active TN/KL Festival in IST
 *     description: Automatically detects today's applicable Tamil Nadu / Kerala festival in Asia/Kolkata timezone with theme, animation, Tamil greetings, and regional holiday status.
 *     tags: [TN & KL Cultural Festivals]
 *     parameters:
 *       - in: query
 *         name: state
 *         schema:
 *           type: string
 *           default: ALL
 *         description: State code filter (ALL, TN, KL)
 *       - in: query
 *         name: date
 *         schema:
 *           type: string
 *           format: date
 *         description: Optional override date (YYYY-MM-DD) for preview / simulation
 *     responses:
 *       200:
 *         description: Today's festival details retrieved successfully
 */
router.get("/festivals/today", FestivalController.getToday);

/**
 * @swagger
 * /festivals/calendar:
 *   get:
 *     summary: Get Annual TN & KL Festival Calendar
 *     description: Retrieve all active Tamil Nadu and Kerala cultural festivals and holidays for a given calendar year.
 *     tags: [TN & KL Cultural Festivals]
 *     parameters:
 *       - in: query
 *         name: year
 *         schema:
 *           type: integer
 *           default: 2026
 *       - in: query
 *         name: state
 *         schema:
 *           type: string
 *           default: ALL
 *       - in: query
 *         name: category
 *         schema:
 *           type: string
 *       - in: query
 *         name: holidayOnly
 *         schema:
 *           type: boolean
 *     responses:
 *       200:
 *         description: Festival calendar retrieved
 */
router.get("/festivals/calendar", FestivalController.getCalendar);

/**
 * @swagger
 * /festivals/upcoming:
 *   get:
 *     summary: Get Upcoming TN & KL Festivals
 *     description: Retrieve upcoming festivals in IST order.
 *     tags: [TN & KL Cultural Festivals]
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 6
 *       - in: query
 *         name: state
 *         schema:
 *           type: string
 *           default: ALL
 *     responses:
 *       200:
 *         description: Upcoming festivals list
 */
router.get("/festivals/upcoming", FestivalController.getUpcoming);

/**
 * @swagger
 * /festivals/states:
 *   get:
 *     summary: Get TN & KL Cultural States Registry
 *     description: Returns Tamil Nadu & Kerala cultural regions for regional filtering.
 *     tags: [TN & KL Cultural Festivals]
 *     responses:
 *       200:
 *         description: States list retrieved
 */
router.get("/festivals/states", FestivalController.getStates);

/**
 * @swagger
 * /festivals/{id}:
 *   get:
 *     summary: Get Festival by ID
 *     description: Retrieve full details and occurrences for a specific festival from database.
 *     tags: [TN & KL Cultural Festivals]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Festival found
 *       404:
 *         description: Festival not found
 */
router.get("/festivals/:id", FestivalController.getFestivalById);

/**
 * @swagger
 * /admin/festivals:
 *   post:
 *     summary: Dynamically Upsert a Festival & Occurrences (Admin)
 *     tags: [TN & KL Cultural Festivals]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Festival saved dynamically to database
 *       401:
 *         description: Unauthorized
 */
router.post("/admin/festivals", authenticateMiddleware, roleGuard([UserType.SUPER_ADMIN]), FestivalController.upsertFestival);

/**
 * @swagger
 * /admin/festivals/seed:
 *   post:
 *     summary: Dynamically Sync Festival Catalog from Request Body (Admin)
 *     tags: [TN & KL Cultural Festivals]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Catalog synced dynamically into database
 *       401:
 *         description: Unauthorized
 */
router.post("/admin/festivals/seed", authenticateMiddleware, roleGuard([UserType.SUPER_ADMIN]), FestivalController.syncDynamicCatalog);

/**
 * @swagger
 * /admin/festivals/clear-cache:
 *   post:
 *     summary: Clear Festival Cache (Admin)
 *     tags: [TN & KL Cultural Festivals]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Cache cleared
 */
router.post("/admin/festivals/clear-cache", authenticateMiddleware, roleGuard([UserType.SUPER_ADMIN]), FestivalController.clearCache);

export default router;
