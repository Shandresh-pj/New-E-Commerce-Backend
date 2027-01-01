import { Router, Request, Response, NextFunction } from "express";
import rateLimit from "express-rate-limit";
import { dthController } from "../controllers";
import authenticateMiddleware from "../middleware/authenticate.middleware";
import { authorize } from "../middleware/authorize";
import validate from "../middleware/validate";
import { UserType } from "../utils/Role-Access";
import {
  DthAdminChannelDto,
  DthAdminCreateConnectionDto,
  DthAdminCreateDealerDto,
  DthAdminCreateTicketDto,
  DthAdminPackDto,
  DthAdminTicketStatusDto,
  DthAdminUpdateCommissionDto,
  DthAdminUpdateConnectionDto,
  DthAdminUpdateDealerDto,
  DthAdminUpdateTicketDto,
  DthAdminUpdateTransactionStatusDto,
  DthAdminWalletAdjustDto,
  DthCreateConnectionDto,
  DthCreateTicketDto,
  DthCustomerRechargeDto,
  DthDealerRechargeDto,
  DthDealerSaveCustomerDto,
  DthDealerWalletTopupOrderDto,
  DthDealerWalletTopupVerifyDto,
  DthRegisterDto,
  DthSignalRefreshDto,
  DthUniversalLookupDto,
  DthUpdatePackDto,
} from "../dto/dth.dto";

const router = Router();

const DTH_ALL_ROLES = [
  UserType.DTH_DEALER,
  UserType.DTH_CUSTOMER,
  UserType.ADMIN,
  UserType.SUPER_ADMIN,
];

const DTH_DEALER_ROLES = [
  UserType.DTH_DEALER,
  UserType.ADMIN,
  UserType.SUPER_ADMIN,
];

const DTH_ADMIN_ROLES = [
  UserType.SUPER_ADMIN,
  UserType.ADMIN,
];

const dthAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req: Request, res: Response) => {
    res.status(429).json({
      success: false,
      message: "Too many DTH registration attempts. Please try again in 15 minutes.",
    });
  },
});

const dthRefreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req: Request, res: Response) => {
    res.status(429).json({
      success: false,
      message: "Too many signal refresh requests. Please wait before retrying.",
    });
  },
});

const noStore = (_req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
  next();
};

/**
 * @swagger
 * tags:
 *   name: DTH Hub
 *   description: Additive DTH Hub endpoints for Dth-Delar and Dth-Customer accounts
 */

// ── Public DTH Registration (leaves legacy POST /api/auth/register untouched) ──
/**
 * @swagger
 * /dth/auth/register:
 *   post:
 *     tags: [DTH Hub]
 *     summary: Register a Dth-Delar or Dth-Customer account
 *     description: Requires explicit userType selection (no default). Reuses existing users, roles, user_roles, bcrypt, and email services.
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, email, password, userType]
 *             properties:
 *               name:
 *                 type: string
 *                 maxLength: 120
 *                 example: "Ravi Kumar"
 *               email:
 *                 type: string
 *                 format: email
 *                 example: "ravi@example.com"
 *               password:
 *                 type: string
 *                 minLength: 6
 *                 maxLength: 100
 *                 example: "Secret@123"
 *               mobilenumber:
 *                 type: string
 *                 example: "9876543210"
 *               userType:
 *                 type: string
 *                 enum: [Dth-Delar, Dth-Customer]
 *                 example: "Dth-Customer"
 *               shopName:
 *                 type: string
 *                 maxLength: 180
 *                 description: "Required when userType is Dth-Delar"
 *                 example: "SVK Digital Cable"
 *               address:
 *                 type: string
 *                 maxLength: 300
 *                 example: "Chennai, Tamil Nadu"
 *     responses:
 *       201:
 *         description: Registered successfully
 *       400:
 *         description: Missing or invalid userType or shopName
 *       409:
 *         description: Email already exists
 *       429:
 *         description: Too many DTH registration attempts
 */
router.post(
  "/dth/auth/register",
  dthAuthLimiter,
  noStore,
  validate(DthRegisterDto),
  dthController.register.bind(dthController)
);

// ── Public Catalog ───────────────────────────────────────────────────────────
/**
 * @swagger
 * /dth/packs:
 *   get:
 *     tags: [DTH Hub]
 *     summary: List active DTH combo packs
 *     security: []
 *     responses:
 *       200:
 *         description: List of active combo packs
 */
router.get("/dth/packs", dthController.listPacks.bind(dthController));

/**
 * @swagger
 * /dth/channels:
 *   get:
 *     tags: [DTH Hub]
 *     summary: List active a-la-carte DTH channels
 *     security: []
 *     responses:
 *       200:
 *         description: List of active channels
 */
router.get("/dth/channels", dthController.listChannels.bind(dthController));

// ── Connections (Customer & Dealer own TVs) ──────────────────────────────────
/**
 * @swagger
 * /dth/connections:
 *   get:
 *     tags: [DTH Hub]
 *     summary: List authenticated user's linked DTH connections
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: User DTH connections
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 */
router.get(
  "/dth/connections",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ALL_ROLES }),
  dthController.listConnections.bind(dthController)
);

/**
 * @swagger
 * /dth/connections:
 *   post:
 *     tags: [DTH Hub]
 *     summary: Link a new DTH connection
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [nickname, operatorId, subscriberId]
 *             properties:
 *               nickname:
 *                 type: string
 *                 maxLength: 120
 *                 example: "Living Room TV"
 *               operatorId:
 *                 type: string
 *                 enum: [tataplay, airtel, dishtv, d2h, sundirect]
 *                 example: "tataplay"
 *               subscriberId:
 *                 type: string
 *                 pattern: "^[0-9]{9,11}$"
 *                 example: "1234567890"
 *     responses:
 *       201:
 *         description: Connection linked
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 */
router.post(
  "/dth/connections",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ALL_ROLES }),
  validate(DthCreateConnectionDto),
  dthController.addConnection.bind(dthController)
);

/**
 * @swagger
 * /dth/connections/{id}:
 *   delete:
 *     tags: [DTH Hub]
 *     summary: Remove a linked DTH connection owned by the user
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: DTH connection ID
 *     responses:
 *       200:
 *         description: Connection removed
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Connection not found
 */
router.delete(
  "/dth/connections/:id",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ALL_ROLES }),
  dthController.removeConnection.bind(dthController)
);

/**
 * @swagger
 * /dth/connections/{id}/default:
 *   put:
 *     tags: [DTH Hub]
 *     summary: Set a linked DTH connection as default
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: DTH connection ID
 *     responses:
 *       200:
 *         description: Default connection updated
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Connection not found
 */
router.put(
  "/dth/connections/:id/default",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ALL_ROLES }),
  dthController.setDefaultConnection.bind(dthController)
);

/**
 * @swagger
 * /dth/connections/{id}/autopay:
 *   put:
 *     tags: [DTH Hub]
 *     summary: Toggle Auto-Pay for a linked DTH connection
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: DTH connection ID
 *     responses:
 *       200:
 *         description: Auto-Pay updated
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Connection not found
 */
router.put(
  "/dth/connections/:id/autopay",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ALL_ROLES }),
  dthController.toggleAutoPay.bind(dthController)
);

/**
 * @swagger
 * /dth/connections/{id}/pack:
 *   put:
 *     tags: [DTH Hub]
 *     summary: Update active combo pack and add-on channels
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: DTH connection ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [packId, addonChannelIds]
 *             properties:
 *               packId:
 *                 type: string
 *                 example: "PACK-FAMILY-HD"
 *               addonChannelIds:
 *                 type: array
 *                 uniqueItems: true
 *                 items:
 *                   type: string
 *                 example: ["CH-STAR-SPORTS-HD"]
 *               paymentMethod:
 *                 type: string
 *                 enum: [UPI, Card, NetBanking, Wallet]
 *                 example: "UPI"
 *     responses:
 *       200:
 *         description: Pack updated with server-computed NCF and GST
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Connection or pack not found
 */
router.put(
  "/dth/connections/:id/pack",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ALL_ROLES }),
  validate(DthUpdatePackDto),
  dthController.updateConnectionPack.bind(dthController)
);

// ── Signal Refresh & Customer Recharge ───────────────────────────────────────
/**
 * @swagger
 * /dth/signal/refresh:
 *   post:
 *     tags: [DTH Hub]
 *     summary: Send a heavy signal refresh (E16/E100 recovery)
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               connectionId:
 *                 type: integer
 *                 example: 1
 *               subscriberId:
 *                 type: string
 *                 pattern: "^[0-9]{9,11}$"
 *                 example: "1234567890"
 *               operatorId:
 *                 type: string
 *                 enum: [tataplay, airtel, dishtv, d2h, sundirect]
 *                 example: "tataplay"
 *     responses:
 *       200:
 *         description: Signal refresh dispatched
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Connection not found
 */
router.post(
  "/dth/signal/refresh",
  dthRefreshLimiter,
  noStore,
  authenticateMiddleware,
  authorize({ roles: [UserType.DTH_DEALER] }),
  validate(DthSignalRefreshDto),
  dthController.refreshSignal.bind(dthController)
);

router.get(
  "/dth/signal/refresh/history",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_DEALER_ROLES }),
  dthController.listSignalRefreshHistory.bind(dthController)
);

router.get(
  "/dth/signal/refresh/:refreshId/status",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_DEALER_ROLES }),
  dthController.getSignalRefreshStatus.bind(dthController)
);

router.get(
  "/dth/signal/providers/health",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_DEALER_ROLES }),
  dthController.getSignalProvidersHealth.bind(dthController)
);

/**
 * @swagger
 * /dth/recharge:
 *   post:
 *     tags: [DTH Hub]
 *     summary: Recharge an owned DTH connection
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: header
 *         name: Idempotency-Key
 *         required: false
 *         schema:
 *           type: string
 *           maxLength: 120
 *         description: Optional idempotency key to prevent duplicate recharges
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [connectionId, amount, paymentMethod]
 *             properties:
 *               connectionId:
 *                 type: integer
 *                 example: 1
 *               amount:
 *                 type: number
 *                 minimum: 100
 *                 maximum: 50000
 *                 example: 399
 *               promoCode:
 *                 type: string
 *                 maxLength: 40
 *                 example: "DTH50"
 *               paymentMethod:
 *                 type: string
 *                 enum: [UPI, Card, NetBanking, Wallet]
 *                 example: "UPI"
 *               title:
 *                 type: string
 *                 maxLength: 160
 *                 example: "Monthly Recharge"
 *               razorpay_order_id:
 *                 type: string
 *               razorpay_payment_id:
 *                 type: string
 *               razorpay_signature:
 *                 type: string
 *     responses:
 *       200:
 *         description: Recharge processed
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Connection not found
 */
router.post(
  "/dth/recharge",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ALL_ROLES }),
  validate(DthCustomerRechargeDto),
  dthController.customerRecharge.bind(dthController)
);

// ── Dealer-Only Endpoints ────────────────────────────────────────────────────
/**
 * @swagger
 * /dth/lookup/{subscriberId}:
 *   get:
 *     tags: [DTH Hub]
 *     summary: Dealer all-operator subscriber lookup
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: subscriberId
 *         required: true
 *         schema:
 *           type: string
 *         description: Subscriber / VC / Smart Card number
 *       - in: query
 *         name: operatorId
 *         required: false
 *         schema:
 *           type: string
 *           enum: [tataplay, airtel, dishtv, d2h, sundirect]
 *         description: Optional DTH operator override
 *     responses:
 *       200:
 *         description: Subscriber details
 *       400:
 *         description: Invalid subscriber ID or operator
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Dth-Delar, Admin, or Super_Admin role
 *       404:
 *         description: Subscriber not found
 */
router.get(
  "/dth/lookup/:subscriberId",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_DEALER_ROLES }),
  dthController.lookupSubscriber.bind(dthController)
);

/**
 * @swagger
 * /dth/dealer/profile:
 *   get:
 *     tags: [DTH Hub]
 *     summary: Get authenticated dealer profile and wallet stats
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Dealer profile retrieved
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Dth-Delar, Admin, or Super_Admin role
 */
router.get(
  "/dth/dealer/profile",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_DEALER_ROLES }),
  dthController.getDealerProfile.bind(dthController)
);

/**
 * @swagger
 * /dth/dealer/customers:
 *   get:
 *     tags: [DTH Hub]
 *     summary: List dealer's looked-up and saved customers
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: List of dealer customers
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Dth-Delar, Admin, or Super_Admin role
 */
router.get(
  "/dth/dealer/customers",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_DEALER_ROLES }),
  dthController.listDealerCustomers.bind(dthController)
);

/**
 * @swagger
 * /dth/dealer/customers/save:
 *   post:
 *     tags: [DTH Hub]
 *     summary: Toggle saving a customer in dealer's customer list
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [subscriberId, operatorId]
 *             properties:
 *               subscriberId:
 *                 type: string
 *                 pattern: "^[0-9]{9,11}$"
 *                 example: "1234567890"
 *               operatorId:
 *                 type: string
 *                 enum: [tataplay, airtel, dishtv, d2h, sundirect]
 *                 example: "tataplay"
 *     responses:
 *       200:
 *         description: Customer saved state toggled
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Dth-Delar, Admin, or Super_Admin role
 */
router.post(
  "/dth/dealer/customers/save",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_DEALER_ROLES }),
  validate(DthDealerSaveCustomerDto),
  dthController.toggleSaveDealerCustomer.bind(dthController)
);

/**
 * @swagger
 * /dth/dealer/wallet/create-order:
 *   post:
 *     tags: [DTH Hub]
 *     summary: Create a Razorpay order for dealer wallet top-up
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [amount]
 *             properties:
 *               amount:
 *                 type: number
 *                 minimum: 100
 *                 maximum: 100000
 *                 example: 5000
 *     responses:
 *       200:
 *         description: Wallet top-up order created
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Dth-Delar, Admin, or Super_Admin role
 */
router.post(
  "/dth/dealer/wallet/create-order",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_DEALER_ROLES }),
  validate(DthDealerWalletTopupOrderDto),
  dthController.createDealerWalletTopupOrder.bind(dthController)
);

/**
 * @swagger
 * /dth/dealer/wallet/topup:
 *   post:
 *     tags: [DTH Hub]
 *     summary: Verify payment and top up dealer wallet balance
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: header
 *         name: Idempotency-Key
 *         required: false
 *         schema:
 *           type: string
 *           maxLength: 120
 *         description: Optional idempotency key to prevent duplicate top-ups
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [amount]
 *             properties:
 *               amount:
 *                 type: number
 *                 minimum: 100
 *                 maximum: 100000
 *                 example: 5000
 *               razorpay_order_id:
 *                 type: string
 *               razorpay_payment_id:
 *                 type: string
 *               razorpay_signature:
 *                 type: string
 *     responses:
 *       200:
 *         description: Wallet updated
 *       400:
 *         description: Validation error or invalid payment signature
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Dth-Delar, Admin, or Super_Admin role
 */
router.post(
  "/dth/dealer/wallet/topup",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_DEALER_ROLES }),
  validate(DthDealerWalletTopupVerifyDto),
  dthController.topUpDealerWallet.bind(dthController)
);

/**
 * @swagger
 * /dth/dealer/wallet/transactions:
 *   get:
 *     tags: [DTH Hub]
 *     summary: List dealer wallet transaction history
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Dealer wallet transactions retrieved
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Dth-Delar, Admin, or Super_Admin role
 */
router.get(
  "/dth/dealer/wallet/transactions",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_DEALER_ROLES }),
  dthController.listDealerWalletTransactions.bind(dthController)
);

/**
 * @swagger
 * /dth/dealer/recharge:
 *   post:
 *     tags: [DTH Hub]
 *     summary: Atomic dealer recharge with server-side commission and idempotency protection
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: header
 *         name: Idempotency-Key
 *         required: false
 *         schema:
 *           type: string
 *           maxLength: 120
 *         description: Optional idempotency key to prevent duplicate recharges
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [subscriberId, operatorId, amount, paymentMethod, useDealerWallet]
 *             properties:
 *               subscriberId:
 *                 type: string
 *                 pattern: "^[0-9]{9,11}$"
 *                 example: "1234567890"
 *               operatorId:
 *                 type: string
 *                 enum: [tataplay, airtel, dishtv, d2h, sundirect]
 *                 example: "tataplay"
 *               amount:
 *                 type: number
 *                 minimum: 100
 *                 maximum: 50000
 *                 example: 500
 *               paymentMethod:
 *                 type: string
 *                 enum: [UPI, Card, NetBanking, Wallet]
 *                 example: "Wallet"
 *               useDealerWallet:
 *                 type: boolean
 *                 example: true
 *     responses:
 *       200:
 *         description: Dealer recharge completed
 *       400:
 *         description: Validation error or insufficient wallet balance
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Dth-Delar, Admin, or Super_Admin role
 */
router.post(
  "/dth/dealer/recharge",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_DEALER_ROLES }),
  validate(DthDealerRechargeDto),
  dthController.dealerRecharge.bind(dthController)
);

// ── Transactions & Support Tickets ───────────────────────────────────────────
/**
 * @swagger
 * /dth/transactions:
 *   get:
 *     tags: [DTH Hub]
 *     summary: List authenticated user's DTH transactions
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: List of DTH transactions
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 */
router.get(
  "/dth/transactions",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ALL_ROLES }),
  dthController.listTransactions.bind(dthController)
);

/**
 * @swagger
 * /dth/tickets:
 *   get:
 *     tags: [DTH Hub]
 *     summary: List authenticated user's DTH support tickets
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: List of DTH support tickets
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 */
router.get(
  "/dth/tickets",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ALL_ROLES }),
  dthController.listTickets.bind(dthController)
);

/**
 * @swagger
 * /dth/tickets:
 *   post:
 *     tags: [DTH Hub]
 *     summary: Raise a DTH support ticket
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [connectionId, category, description]
 *             properties:
 *               connectionId:
 *                 type: integer
 *                 example: 1
 *               category:
 *                 type: string
 *                 maxLength: 80
 *                 example: "No Signal"
 *               description:
 *                 type: string
 *                 minLength: 6
 *                 maxLength: 1500
 *                 example: "Showing E16-4 error after recharge."
 *     responses:
 *       201:
 *         description: Support ticket raised
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 */
router.post(
  "/dth/tickets",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ALL_ROLES }),
  validate(DthCreateTicketDto),
  dthController.createTicket.bind(dthController)
);

/**
 * @swagger
 * /dth/tickets/{id}/resolve:
 *   put:
 *     tags: [DTH Hub]
 *     summary: Resolve a DTH support ticket owned by the user
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Ticket ID or ticket code
 *     responses:
 *       200:
 *         description: Support ticket resolved
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Ticket not found
 */
router.put(
  "/dth/tickets/:id/resolve",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ALL_ROLES }),
  dthController.resolveTicket.bind(dthController)
);

// ── Admin Console Endpoints (Super_Admin / Admin only) ───────────────────────
/**
 * @swagger
 * /dth/admin/overview:
 *   get:
 *     tags: [DTH Hub]
 *     summary: Get DTH admin overview metrics
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Overview metrics retrieved
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 */
router.get(
  "/dth/admin/overview",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  dthController.adminOverview.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/provider-health:
 *   get:
 *     tags: [DTH Hub]
 *     summary: Safe DTH provider configuration and capability health check (Admin)
 *     description: Reports provider name, configuration status, availability, capabilities, and missing env variable names. Never exposes API secrets.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Provider health diagnostics
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 */
router.get(
  "/dth/admin/provider-health",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  dthController.adminProviderHealth.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/dealers:
 *   get:
 *     tags: [DTH Hub]
 *     summary: List all DTH dealers (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: search
 *         required: false
 *         schema:
 *           type: string
 *         description: Filter dealers by name, email, dealer ID, or shop name
 *     responses:
 *       200:
 *         description: List of DTH dealers
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 */
router.get(
  "/dth/admin/dealers",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  dthController.adminDealers.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/dealers/{id}/commission:
 *   patch:
 *     tags: [DTH Hub]
 *     summary: Update a dealer's commission rate (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: Dealer profile ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [commissionRate]
 *             properties:
 *               commissionRate:
 *                 type: number
 *                 minimum: 0
 *                 maximum: 0.25
 *                 description: "Decimal rate (e.g. 0.03 for 3%, max 0.25)"
 *                 example: 0.03
 *     responses:
 *       200:
 *         description: Commission rate updated
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 *       404:
 *         description: Dealer not found
 */
router.patch(
  "/dth/admin/dealers/:id/commission",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  validate(DthAdminUpdateCommissionDto),
  dthController.adminUpdateCommission.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/dealers/{id}/wallet-adjust:
 *   post:
 *     tags: [DTH Hub]
 *     summary: Credit or debit a dealer's wallet with an audited reason (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: Dealer profile ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [amount, reason]
 *             properties:
 *               amount:
 *                 type: number
 *                 minimum: -100000
 *                 maximum: 100000
 *                 description: "Positive to credit, negative to debit"
 *                 example: 1000
 *               reason:
 *                 type: string
 *                 maxLength: 200
 *                 example: "Manual settlement adjustment"
 *     responses:
 *       200:
 *         description: Dealer wallet adjusted
 *       400:
 *         description: Validation error or insufficient balance
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 *       404:
 *         description: Dealer not found
 */
router.post(
  "/dth/admin/dealers/:id/wallet-adjust",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  validate(DthAdminWalletAdjustDto),
  dthController.adminAdjustWallet.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/connections:
 *   get:
 *     tags: [DTH Hub]
 *     summary: List all DTH connections across users (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: search
 *         required: false
 *         schema:
 *           type: string
 *         description: Filter by subscriber ID, nickname, or user
 *       - in: query
 *         name: operatorId
 *         required: false
 *         schema:
 *           type: string
 *           enum: [tataplay, airtel, dishtv, d2h, sundirect]
 *         description: Filter by DTH operator
 *     responses:
 *       200:
 *         description: List of all DTH connections
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 */
router.get(
  "/dth/admin/connections",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  dthController.adminConnections.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/transactions:
 *   get:
 *     tags: [DTH Hub]
 *     summary: List all DTH transactions (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: search
 *         required: false
 *         schema:
 *           type: string
 *         description: Filter by reference, subscriber ID, or user
 *       - in: query
 *         name: type
 *         required: false
 *         schema:
 *           type: string
 *           enum: [recharge, pack_change, addon, refund]
 *         description: Filter by transaction type
 *       - in: query
 *         name: operatorId
 *         required: false
 *         schema:
 *           type: string
 *           enum: [tataplay, airtel, dishtv, d2h, sundirect]
 *         description: Filter by DTH operator
 *     responses:
 *       200:
 *         description: List of all DTH transactions
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 */
router.get(
  "/dth/admin/transactions",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  dthController.adminTransactions.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/tickets:
 *   get:
 *     tags: [DTH Hub]
 *     summary: List all DTH support tickets (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: status
 *         required: false
 *         schema:
 *           type: string
 *           enum: [Open, In Progress, Resolved]
 *         description: Filter tickets by status
 *     responses:
 *       200:
 *         description: List of all DTH support tickets
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 */
router.get(
  "/dth/admin/tickets",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  dthController.adminTickets.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/tickets/{id}/status:
 *   patch:
 *     tags: [DTH Hub]
 *     summary: Update a DTH support ticket status and ETA (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Ticket ID or ticket code
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status]
 *             properties:
 *               status:
 *                 type: string
 *                 enum: [Open, In Progress, Resolved]
 *                 example: "In Progress"
 *               etaText:
 *                 type: string
 *                 maxLength: 160
 *                 example: "Within 2 hours"
 *     responses:
 *       200:
 *         description: Ticket status updated
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 *       404:
 *         description: Ticket not found
 */
router.patch(
  "/dth/admin/tickets/:id/status",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  validate(DthAdminTicketStatusDto),
  dthController.adminUpdateTicketStatus.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/packs:
 *   get:
 *     tags: [DTH Hub]
 *     summary: List all DTH combo packs including inactive ones (Admin)
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: List of all DTH combo packs
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 */
router.get(
  "/dth/admin/packs",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  dthController.adminPacks.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/packs:
 *   post:
 *     tags: [DTH Hub]
 *     summary: Create a DTH combo pack (Admin)
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [code, name, description, monthlyPrice, channelCount, hdCount, language]
 *             properties:
 *               code:
 *                 type: string
 *                 maxLength: 80
 *                 example: "PACK-FAMILY-HD"
 *               name:
 *                 type: string
 *                 maxLength: 160
 *                 example: "Family HD Combo"
 *               description:
 *                 type: string
 *                 example: "Best entertainment and kids channels in HD"
 *               monthlyPrice:
 *                 type: number
 *                 minimum: 0
 *                 example: 299
 *               channelCount:
 *                 type: integer
 *                 minimum: 0
 *                 example: 120
 *               hdCount:
 *                 type: integer
 *                 minimum: 0
 *                 example: 35
 *               language:
 *                 type: string
 *                 maxLength: 80
 *                 example: "Tamil"
 *               tag:
 *                 type: string
 *                 nullable: true
 *                 maxLength: 60
 *                 example: "Popular"
 *               badgeColor:
 *                 type: string
 *                 maxLength: 24
 *                 example: "#2563EB"
 *               highlights:
 *                 type: array
 *                 items:
 *                   type: string
 *               includedChannelIds:
 *                 type: array
 *                 items:
 *                   type: string
 *               isActive:
 *                 type: boolean
 *                 example: true
 *     responses:
 *       201:
 *         description: Pack created
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 */
router.post(
  "/dth/admin/packs",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  validate(DthAdminPackDto),
  dthController.adminCreatePack.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/packs/{id}:
 *   put:
 *     tags: [DTH Hub]
 *     summary: Update a DTH combo pack (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: Pack ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [code, name, description, monthlyPrice, channelCount, hdCount, language]
 *             properties:
 *               code:
 *                 type: string
 *                 maxLength: 80
 *               name:
 *                 type: string
 *                 maxLength: 160
 *               description:
 *                 type: string
 *               monthlyPrice:
 *                 type: number
 *                 minimum: 0
 *               channelCount:
 *                 type: integer
 *                 minimum: 0
 *               hdCount:
 *                 type: integer
 *                 minimum: 0
 *               language:
 *                 type: string
 *                 maxLength: 80
 *               tag:
 *                 type: string
 *                 nullable: true
 *                 maxLength: 60
 *               badgeColor:
 *                 type: string
 *                 maxLength: 24
 *               highlights:
 *                 type: array
 *                 items:
 *                   type: string
 *               includedChannelIds:
 *                 type: array
 *                 items:
 *                   type: string
 *               isActive:
 *                 type: boolean
 *     responses:
 *       200:
 *         description: Pack updated
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 *       404:
 *         description: Pack not found
 */
router.put(
  "/dth/admin/packs/:id",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  validate(DthAdminPackDto),
  dthController.adminUpdatePack.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/packs/{id}/toggle:
 *   patch:
 *     tags: [DTH Hub]
 *     summary: Toggle active status of a DTH combo pack (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: Pack ID
 *     responses:
 *       200:
 *         description: Pack status updated
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 *       404:
 *         description: Pack not found
 */
router.patch(
  "/dth/admin/packs/:id/toggle",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  dthController.adminTogglePack.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/channels:
 *   get:
 *     tags: [DTH Hub]
 *     summary: List all DTH channels including inactive ones (Admin)
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: List of all DTH channels
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 */
router.get(
  "/dth/admin/channels",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  dthController.adminChannels.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/channels:
 *   post:
 *     tags: [DTH Hub]
 *     summary: Create an a-la-carte DTH channel (Admin)
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [code, name, channelNumber, category, language, isHD, price, shortCode]
 *             properties:
 *               code:
 *                 type: string
 *                 maxLength: 80
 *                 example: "CH-STAR-SPORTS-HD"
 *               name:
 *                 type: string
 *                 maxLength: 160
 *                 example: "Star Sports 1 HD"
 *               channelNumber:
 *                 type: integer
 *                 minimum: 1
 *                 example: 451
 *               category:
 *                 type: string
 *                 maxLength: 60
 *                 example: "Sports"
 *               language:
 *                 type: string
 *                 maxLength: 60
 *                 example: "Tamil"
 *               isHD:
 *                 type: boolean
 *                 example: true
 *               price:
 *                 type: number
 *                 minimum: 0
 *                 example: 19
 *               shortCode:
 *                 type: string
 *                 maxLength: 12
 *                 example: "SS1HD"
 *               color:
 *                 type: string
 *                 maxLength: 24
 *                 example: "#DC2626"
 *               isActive:
 *                 type: boolean
 *                 example: true
 *     responses:
 *       201:
 *         description: Channel created
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 */
router.post(
  "/dth/admin/channels",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  validate(DthAdminChannelDto),
  dthController.adminCreateChannel.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/channels/{id}:
 *   put:
 *     tags: [DTH Hub]
 *     summary: Update an a-la-carte DTH channel (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: Channel ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [code, name, channelNumber, category, language, isHD, price, shortCode]
 *             properties:
 *               code:
 *                 type: string
 *                 maxLength: 80
 *               name:
 *                 type: string
 *                 maxLength: 160
 *               channelNumber:
 *                 type: integer
 *                 minimum: 1
 *               category:
 *                 type: string
 *                 maxLength: 60
 *               language:
 *                 type: string
 *                 maxLength: 60
 *               isHD:
 *                 type: boolean
 *               price:
 *                 type: number
 *                 minimum: 0
 *               shortCode:
 *                 type: string
 *                 maxLength: 12
 *               color:
 *                 type: string
 *                 maxLength: 24
 *               isActive:
 *                 type: boolean
 *     responses:
 *       200:
 *         description: Channel updated
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 *       404:
 *         description: Channel not found
 */
router.put(
  "/dth/admin/channels/:id",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  validate(DthAdminChannelDto),
  dthController.adminUpdateChannel.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/channels/{id}/toggle:
 *   patch:
 *     tags: [DTH Hub]
 *     summary: Toggle active status of an a-la-carte DTH channel (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: Channel ID
 *     responses:
 *       200:
 *         description: Channel status updated
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 *       404:
 *         description: Channel not found
 */
router.patch(
  "/dth/admin/channels/:id/toggle",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  dthController.adminToggleChannel.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/users:
 *   get:
 *     tags: [DTH Hub]
 *     summary: List DTH Customer and Dealer users for admin forms (Admin)
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: List of DTH users
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 */
router.get(
  "/dth/admin/users",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  dthController.adminListUsers.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/dealers:
 *   post:
 *     tags: [DTH Hub]
 *     summary: Create a new DTH dealer account and profile (Admin)
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, email, password, shopName]
 *             properties:
 *               name:
 *                 type: string
 *                 maxLength: 120
 *               email:
 *                 type: string
 *                 format: email
 *               password:
 *                 type: string
 *                 minLength: 6
 *                 maxLength: 100
 *               mobilenumber:
 *                 type: string
 *               shopName:
 *                 type: string
 *                 maxLength: 180
 *               address:
 *                 type: string
 *                 maxLength: 300
 *               commissionRate:
 *                 type: number
 *                 minimum: 0
 *                 maximum: 0.25
 *                 example: 0.025
 *               initialWalletBalance:
 *                 type: number
 *                 minimum: 0
 *                 maximum: 100000
 *                 example: 0
 *     responses:
 *       201:
 *         description: Dealer created
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 *       409:
 *         description: Email already exists
 */
router.post(
  "/dth/admin/dealers",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  validate(DthAdminCreateDealerDto),
  dthController.adminCreateDealer.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/dealers/{id}:
 *   put:
 *     tags: [DTH Hub]
 *     summary: Update a DTH dealer profile and account status (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: Dealer profile ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               shopName:
 *                 type: string
 *                 maxLength: 180
 *               ownerName:
 *                 type: string
 *                 maxLength: 120
 *               mobilenumber:
 *                 type: string
 *               address:
 *                 type: string
 *                 maxLength: 300
 *               commissionRate:
 *                 type: number
 *                 minimum: 0
 *                 maximum: 0.25
 *               isActive:
 *                 type: boolean
 *     responses:
 *       200:
 *         description: Dealer updated
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 *       404:
 *         description: Dealer not found
 */
router.put(
  "/dth/admin/dealers/:id",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  validate(DthAdminUpdateDealerDto),
  dthController.adminUpdateDealer.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/dealers/{id}/wallet-transactions:
 *   get:
 *     tags: [DTH Hub]
 *     summary: Get wallet ledger history for a specific dealer (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: Dealer profile ID
 *     responses:
 *       200:
 *         description: Dealer wallet ledger entries
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 *       404:
 *         description: Dealer not found
 */
router.get(
  "/dth/admin/dealers/:id/wallet-transactions",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  dthController.adminDealerWalletTransactions.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/dealers/{id}:
 *   delete:
 *     tags: [DTH Hub]
 *     summary: Remove a DTH dealer profile and deactivate its user account (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: Dealer profile ID
 *     responses:
 *       200:
 *         description: Dealer removed and deactivated
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 *       404:
 *         description: Dealer not found
 */
router.delete(
  "/dth/admin/dealers/:id",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  dthController.adminDeleteDealer.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/connections:
 *   post:
 *     tags: [DTH Hub]
 *     summary: Create a DTH connection for a user (Admin)
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [userId, nickname, operatorId, subscriberId]
 *             properties:
 *               userId:
 *                 type: integer
 *               nickname:
 *                 type: string
 *                 maxLength: 120
 *               operatorId:
 *                 type: string
 *                 enum: [tataplay, airtel, dishtv, d2h, sundirect]
 *               subscriberId:
 *                 type: string
 *                 pattern: "^[0-9]{9,11}$"
 *               activePackId:
 *                 type: string
 *               balance:
 *                 type: number
 *                 minimum: 0
 *               monthlyBurn:
 *                 type: number
 *                 minimum: 0
 *               boxStatus:
 *                 type: string
 *                 enum: [Active, Low Balance, Suspended]
 *               signalQuality:
 *                 type: integer
 *                 minimum: 0
 *                 maximum: 100
 *               validUntil:
 *                 type: string
 *               autoPay:
 *                 type: boolean
 *     responses:
 *       201:
 *         description: Connection created
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 *       404:
 *         description: Owner user not found
 */
router.post(
  "/dth/admin/connections",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  validate(DthAdminCreateConnectionDto),
  dthController.adminCreateConnection.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/connections/{id}:
 *   put:
 *     tags: [DTH Hub]
 *     summary: Update a DTH connection (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: Connection ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               nickname:
 *                 type: string
 *               operatorId:
 *                 type: string
 *                 enum: [tataplay, airtel, dishtv, d2h, sundirect]
 *               subscriberId:
 *                 type: string
 *                 pattern: "^[0-9]{9,11}$"
 *               activePackId:
 *                 type: string
 *               balance:
 *                 type: number
 *                 minimum: 0
 *               monthlyBurn:
 *                 type: number
 *                 minimum: 0
 *               boxStatus:
 *                 type: string
 *                 enum: [Active, Low Balance, Suspended]
 *               signalQuality:
 *                 type: integer
 *                 minimum: 0
 *                 maximum: 100
 *               validUntil:
 *                 type: string
 *               autoPay:
 *                 type: boolean
 *               isDefault:
 *                 type: boolean
 *     responses:
 *       200:
 *         description: Connection updated
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 *       404:
 *         description: Connection not found
 */
router.put(
  "/dth/admin/connections/:id",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  validate(DthAdminUpdateConnectionDto),
  dthController.adminUpdateConnection.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/connections/{id}:
 *   delete:
 *     tags: [DTH Hub]
 *     summary: Delete a DTH connection (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: Connection ID
 *     responses:
 *       200:
 *         description: Connection deleted
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 *       404:
 *         description: Connection not found
 */
router.delete(
  "/dth/admin/connections/:id",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  dthController.adminDeleteConnection.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/connections/{id}/refresh-signal:
 *   post:
 *     tags: [DTH Hub]
 *     summary: Trigger signal refresh for a DTH connection (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: Connection ID
 *     responses:
 *       200:
 *         description: Signal refresh dispatched
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 *       404:
 *         description: Connection not found
 */
router.post(
  "/dth/admin/connections/:id/refresh-signal",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  dthController.adminRefreshConnectionSignal.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/transactions/{id}/status:
 *   patch:
 *     tags: [DTH Hub]
 *     summary: Update a DTH transaction status (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: Transaction ID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status]
 *             properties:
 *               status:
 *                 type: string
 *                 enum: [Success, Pending, Failed]
 *     responses:
 *       200:
 *         description: Transaction status updated
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 *       404:
 *         description: Transaction not found
 */
router.patch(
  "/dth/admin/transactions/:id/status",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  validate(DthAdminUpdateTransactionStatusDto),
  dthController.adminUpdateTransactionStatus.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/transactions/{id}:
 *   delete:
 *     tags: [DTH Hub]
 *     summary: Delete a DTH transaction record (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: Transaction ID
 *     responses:
 *       200:
 *         description: Transaction deleted
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 *       404:
 *         description: Transaction not found
 */
router.delete(
  "/dth/admin/transactions/:id",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  dthController.adminDeleteTransaction.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/payments:
 *   get:
 *     tags: [DTH Hub]
 *     summary: List DTH gateway payment records (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: status
 *         required: false
 *         schema:
 *           type: string
 *           enum: [created, verified, failed, refunded]
 *         description: Filter payments by gateway status
 *     responses:
 *       200:
 *         description: List of DTH payments
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 */
router.get(
  "/dth/admin/payments",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  dthController.adminPayments.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/tickets:
 *   post:
 *     tags: [DTH Hub]
 *     summary: Create a DTH support ticket on behalf of a user (Admin)
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [userId, category, description]
 *             properties:
 *               userId:
 *                 type: integer
 *               connectionId:
 *                 type: integer
 *               category:
 *                 type: string
 *                 maxLength: 80
 *               description:
 *                 type: string
 *                 minLength: 6
 *                 maxLength: 1500
 *               status:
 *                 type: string
 *                 enum: [Open, In Progress, Resolved]
 *               etaText:
 *                 type: string
 *                 maxLength: 160
 *     responses:
 *       201:
 *         description: Support ticket created
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 *       404:
 *         description: User or connection not found
 */
router.post(
  "/dth/admin/tickets",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  validate(DthAdminCreateTicketDto),
  dthController.adminCreateTicket.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/tickets/{id}:
 *   put:
 *     tags: [DTH Hub]
 *     summary: Edit a DTH support ticket (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Ticket ID or ticket code
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               category:
 *                 type: string
 *                 maxLength: 80
 *               description:
 *                 type: string
 *                 minLength: 6
 *                 maxLength: 1500
 *               status:
 *                 type: string
 *                 enum: [Open, In Progress, Resolved]
 *               etaText:
 *                 type: string
 *                 maxLength: 160
 *     responses:
 *       200:
 *         description: Support ticket updated
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 *       404:
 *         description: Ticket not found
 */
router.put(
  "/dth/admin/tickets/:id",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  validate(DthAdminUpdateTicketDto),
  dthController.adminUpdateTicket.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/tickets/{id}:
 *   delete:
 *     tags: [DTH Hub]
 *     summary: Delete a DTH support ticket (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: Ticket ID or ticket code
 *     responses:
 *       200:
 *         description: Support ticket deleted
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 *       404:
 *         description: Ticket not found
 */
router.delete(
  "/dth/admin/tickets/:id",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  dthController.adminDeleteTicket.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/packs/{id}:
 *   delete:
 *     tags: [DTH Hub]
 *     summary: Delete a DTH combo pack (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: Pack ID
 *     responses:
 *       200:
 *         description: Pack deleted
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 *       404:
 *         description: Pack not found
 */
router.delete(
  "/dth/admin/packs/:id",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  dthController.adminDeletePack.bind(dthController)
);

/**
 * @swagger
 * /dth/admin/channels/{id}:
 *   delete:
 *     tags: [DTH Hub]
 *     summary: Delete an a-la-carte DTH channel (Admin)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: Channel ID
 *     responses:
 *       200:
 *         description: Channel deleted
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden - Requires Admin or Super_Admin role
 *       404:
 *         description: Channel not found
 */
router.delete(
  "/dth/admin/channels/:id",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ADMIN_ROLES }),
  dthController.adminDeleteChannel.bind(dthController)
);

// ── Real-Time Universal Lookup, Packages, Channels, Last-5 Tx & Status ───────
/**
 * @swagger
 * /dth/operators:
 *   get:
 *     tags: [DTH Hub]
 *     summary: List supported DTH operators and active provider capabilities
 *     description: Does not expose any provider API credentials.
 *     security: []
 *     responses:
 *       200:
 *         description: Operators and provider capability flags
 */
router.get("/dth/operators", dthController.listOperators.bind(dthController));

/**
 * @swagger
 * /dth/lookup:
 *   post:
 *     tags: [DTH Hub]
 *     summary: Universal DTH subscriber lookup with operator detection and status metadata
 *     description: Returns normalized subscriber info, current package, available plans, channel support status, and last 5 application transactions. Never guesses operators when live provider detection fails.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [subscriberId]
 *             properties:
 *               subscriberId:
 *                 type: string
 *                 pattern: "^[0-9]{9,11}$"
 *                 example: "1048293741"
 *               operatorId:
 *                 type: string
 *                 enum: [auto, tataplay, airtel, dishtv, d2h, sundirect]
 *                 example: "auto"
 *               forceRefresh:
 *                 type: boolean
 *                 example: false
 *               includePlans:
 *                 type: boolean
 *                 example: true
 *     responses:
 *       200:
 *         description: Normalized lookup bundle with per-section source status
 *       400:
 *         description: Validation error
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 */
router.post(
  "/dth/lookup",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ALL_ROLES }),
  validate(DthUniversalLookupDto),
  dthController.universalLookup.bind(dthController)
);

/**
 * @swagger
 * /dth/subscriber/{subscriberId}:
 *   get:
 *     tags: [DTH Hub]
 *     summary: Get normalized subscriber profile details
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: subscriberId
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: operatorId
 *         required: false
 *         schema:
 *           type: string
 *           enum: [auto, tataplay, airtel, dishtv, d2h, sundirect]
 *       - in: query
 *         name: forceRefresh
 *         required: false
 *         schema:
 *           type: boolean
 *     responses:
 *       200:
 *         description: Subscriber profile and status metadata
 *       401:
 *         description: Unauthorized
 */
router.get(
  "/dth/subscriber/:subscriberId",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ALL_ROLES }),
  dthController.getSubscriberProfile.bind(dthController)
);

/**
 * @swagger
 * /dth/subscriber/{subscriberId}/packages:
 *   get:
 *     tags: [DTH Hub]
 *     summary: Get operator packages separated from current pack and subscriber eligibility
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: subscriberId
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: operatorId
 *         required: false
 *         schema:
 *           type: string
 *           enum: [auto, tataplay, airtel, dishtv, d2h, sundirect]
 *       - in: query
 *         name: search
 *         required: false
 *         schema:
 *           type: string
 *       - in: query
 *         name: language
 *         required: false
 *         schema:
 *           type: string
 *       - in: query
 *         name: category
 *         required: false
 *         schema:
 *           type: string
 *       - in: query
 *         name: sort
 *         required: false
 *         schema:
 *           type: string
 *           enum: [price_asc, price_desc, channels_desc]
 *       - in: query
 *         name: forceRefresh
 *         required: false
 *         schema:
 *           type: boolean
 *     responses:
 *       200:
 *         description: Packages bundle with source status
 *       401:
 *         description: Unauthorized
 */
router.get(
  "/dth/subscriber/:subscriberId/packages",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ALL_ROLES }),
  dthController.getSubscriberPackages.bind(dthController)
);

/**
 * @swagger
 * /dth/subscriber/{subscriberId}/channels:
 *   get:
 *     tags: [DTH Hub]
 *     summary: Get channels with explicit indicator of subscriber-specific availability
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: subscriberId
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: operatorId
 *         required: false
 *         schema:
 *           type: string
 *           enum: [tataplay, airtel, dishtv, d2h, sundirect]
 *       - in: query
 *         name: category
 *         required: false
 *         schema:
 *           type: string
 *       - in: query
 *         name: language
 *         required: false
 *         schema:
 *           type: string
 *       - in: query
 *         name: quality
 *         required: false
 *         schema:
 *           type: string
 *           enum: [all, hd, sd]
 *       - in: query
 *         name: search
 *         required: false
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Channels list and data source status
 *       401:
 *         description: Unauthorized
 */
router.get(
  "/dth/subscriber/:subscriberId/channels",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ALL_ROLES }),
  dthController.getSubscriberChannels.bind(dthController)
);

/**
 * @swagger
 * /dth/subscriber/{subscriberId}/transactions:
 *   get:
 *     tags: [DTH Hub]
 *     summary: Get last 5 authorized transactions for a subscriber (app vs provider separated)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: subscriberId
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: limit
 *         required: false
 *         schema:
 *           type: integer
 *           minimum: 1
 *           maximum: 25
 *           default: 5
 *     responses:
 *       200:
 *         description: Last N application transactions plus provider history capability status
 *       401:
 *         description: Unauthorized
 */
router.get(
  "/dth/subscriber/:subscriberId/transactions",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ALL_ROLES }),
  dthController.getSubscriberTransactions.bind(dthController)
);

/**
 * @swagger
 * /dth/transactions/{transactionId}:
 *   get:
 *     tags: [DTH Hub]
 *     summary: Get a single authorized DTH transaction detail by ID or reference
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: transactionId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Transaction detail
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Transaction not found
 */
router.get(
  "/dth/transactions/:transactionId",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ALL_ROLES }),
  dthController.getTransactionDetail.bind(dthController)
);

/**
 * @swagger
 * /dth/recharge/{transactionId}/status:
 *   get:
 *     tags: [DTH Hub]
 *     summary: Check recharge status (SUCCESS, PENDING, or FAILED)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: transactionId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Normalized recharge status and provider verification info
 *       401:
 *         description: Unauthorized
 *       403:
 *         description: Forbidden
 *       404:
 *         description: Transaction not found
 */
router.get(
  "/dth/recharge/:transactionId/status",
  noStore,
  authenticateMiddleware,
  authorize({ roles: DTH_ALL_ROLES }),
  dthController.getRechargeStatus.bind(dthController)
);

export default router;
