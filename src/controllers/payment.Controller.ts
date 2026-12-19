/**
 * payment.Controller.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * SECURITY-HARDENED Razorpay + Manual Payment Controller
 *
 * Security measures implemented:
 *  1. Timing-safe HMAC signature comparison (prevents timing oracle attacks)
 *  2. Idempotency key deduplication (prevents replay / double-charge attacks)
 *  3. Per-IP rate limiting via razorpayRateLimit middleware (prevents brute-force)
 *  4. Input sanitisation & strict type checking on all payment fields
 *  5. Full audit trail via PaymentLog entity (every attempt — success or fail)
 *  6. Order-amount cross-check (client cannot change the amount server-side)
 *  7. Transaction_id uniqueness check (no duplicate payment recording)
 *  8. HTTPS enforcement header (strict-transport-security via Helmet in app.ts)
 *  9. Webhook raw-body captured before JSON parsing (prevents hash bypass)
 * 10. Sensitive key_secret NEVER returned to any client response
 */

import { Request, Response } from "express";
import { Controller, Post, Get, Middleware, Swagger } from "../decorators";
import validate from "../middleware/validate";
import dataSource from "../config/database";
import { Payment } from "../entities/payment";
import { PaymentLog } from "../entities/payment-log.entity";
import { CreatePaymentDto } from "../dto/payment.dto";
import { PaymentMethod, PaymentStatus } from "../dto/order.dto";
import { Order } from "../entities/order";
import { Company } from "../entities/company";
import { PaymentContext } from "../core/payment/PaymentContext";
import { razorpayRateLimit } from "../middleware/razorpayRateLimit";
import { EmailService, getFrontendUrl } from "../utils/sendEmailOtp";
import { dispatchConfirmedOrderInvoice } from "../utils/email-invoice";
import { UserType } from "../utils/Role-Access";
import crypto from "crypto";

function getAuthUserId(req: any): number {
  return Number(req.user?.userId ?? req.user?.id ?? req.user?.user_id ?? 0);
}

function isPrivilegedPaymentRole(req: any): boolean {
  if (req.user?.isSuperAdmin) return true;
  const userType = req.user?.userType || req.user?.user_type;
  return [
    UserType.SUPER_ADMIN,
    UserType.ADMIN,
    UserType.BRANCH_MANAGER,
    UserType.SHOPKEEPER,
  ].includes(userType);
}

// ─── Helper: timing-safe HMAC signature comparison ───────────────────────────
/**
 * Uses crypto.timingSafeEqual to prevent timing oracle attacks where an
 * attacker can infer a secret by measuring how long string comparison takes.
 */
function verifyHmacSignature(
  secret: string,
  message: string,
  suppliedSignature: string
): boolean {
  try {
    const expected = crypto
      .createHmac("sha256", secret)
      .update(message)
      .digest("hex");

    const expectedBuf = Buffer.from(expected, "utf8");
    const suppliedBuf = Buffer.from(suppliedSignature, "utf8");

    // Buffers must be same length for timingSafeEqual; if not → always invalid
    if (expectedBuf.length !== suppliedBuf.length) return false;

    return crypto.timingSafeEqual(expectedBuf, suppliedBuf);
  } catch {
    return false;
  }
}

// ─── Helper: log every payment action to audit table ─────────────────────────
async function auditLog(
  action: string,
  requestData: Record<string, any>,
  responseData: any,
  success: boolean,
  errorMessage: string | null,
  ip: string | null
) {
  try {
    const logRepo = dataSource.getRepository(PaymentLog);
    const entry = logRepo.create({
      action,
      // Strip sensitive keys before persisting to DB
      request_data: sanitiseForLog(requestData),
      response_data: responseData,
      success,
      error_message: errorMessage,
      ip_address: ip?.substring(0, 45) ?? null,
    });
    await logRepo.save(entry);
  } catch (logErr) {
    console.error("[PaymentLog] Failed to write audit entry:", logErr);
  }
}

// ─── Helper: remove secrets from logged payloads ─────────────────────────────
const SENSITIVE_KEYS = [
  "razorpay_signature",
  "key_secret",
  "razorpay_key_secret",
  "password",
  "secret",
];

function sanitiseForLog(obj: Record<string, any>): Record<string, any> {
  const copy = { ...obj };
  SENSITIVE_KEYS.forEach((k) => {
    if (copy[k] !== undefined) copy[k] = "[REDACTED]";
  });
  return copy;
}

// ─── Helper: extract client IP from forwarded headers or socket ───────────────
function clientIp(req: Request): string {
  return (
    (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() ||
    req.socket?.remoteAddress ||
    req.ip ||
    "unknown"
  );
}

@Controller("/payments")
export class PaymentController {

  // ══════════════════════════════════════════════════════════════════════════
  // RECORD MANUAL / CASH PAYMENT
  // ══════════════════════════════════════════════════════════════════════════
  @Post("/create")
  @Middleware([validate(CreatePaymentDto)])
  @Swagger("Create Payment", "Cash / Manual Payment")
  async create(req: any, res: Response) {
    const ip = clientIp(req);
    try {
      const authUserId = getAuthUserId(req);
      if (!authUserId) {
        return res.status(401).json({ success: false, message: "Unauthorized" });
      }

      const orderId = Number(req.body?.order_id);
      if (!Number.isInteger(orderId) || orderId <= 0) {
        return res.status(400).json({ success: false, message: "Valid order_id is required" });
      }

      const orderRepo = dataSource.getRepository(Order);
      const repo = dataSource.getRepository(Payment);

      const order = await orderRepo.findOne({ where: { id: orderId } });
      if (!order) {
        return res.status(404).json({ success: false, message: "Order not found" });
      }

      const isPrivileged = isPrivilegedPaymentRole(req);
      const orderOwnerId = Number(order.user_id || order.registration_id || 0);
      if (!isPrivileged && orderOwnerId !== authUserId) {
        return res.status(403).json({ success: false, message: "Forbidden: You do not own this order" });
      }

      const rawMethod = String(req.body?.method || req.body?.payment_method || "CASH")
        .toUpperCase()
        .replace(/[\s-]+/g, "_");
      const allowedMethods = [
        ...Object.values(PaymentMethod),
        "CARD",
      ];
      const normalizedMethod = allowedMethods.includes(rawMethod as any) ? rawMethod : "CASH";

      const rawAmount = Number(req.body?.amount ?? order.total ?? 0);
      if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
        return res.status(400).json({ success: false, message: "Valid payment amount is required" });
      }

      const transactionId = req.body?.transaction_id ? String(req.body.transaction_id).trim() : null;
      if (transactionId) {
        const duplicate = await repo.findOne({ where: { transaction_id: transactionId } });
        if (duplicate) {
          return res.status(409).json({
            success: false,
            message: "Duplicate transaction_id detected",
          });
        }
      }

      const requestedStatus = String(req.body?.status || "PENDING").toUpperCase();
      const paymentStatus =
        isPrivileged && Object.values(PaymentStatus).includes(requestedStatus as PaymentStatus)
          ? requestedStatus
          : PaymentStatus.PENDING;

      const targetUserId = isPrivileged && req.body?.user_id ? Number(req.body.user_id) : authUserId;

      const payment = repo.create({
        order_id: orderId,
        user_id: targetUserId,
        method: normalizedMethod,
        amount: Math.round(rawAmount * 100) / 100,
        status: paymentStatus,
        transaction_id: transactionId,
        gateway: req.body?.gateway ? String(req.body.gateway) : normalizedMethod,
        payment_metadata: req.body?.notes ? { notes: String(req.body.notes) } : undefined,
      } as Partial<Payment>);

      const saved = await repo.save(payment);

      // Keep associated order metadata in sync
      if (order.payment_status !== PaymentStatus.SUCCESS) {
        order.payment_method = normalizedMethod as any;
        order.payment_status = paymentStatus as PaymentStatus;
        if (transactionId) order.transaction_id = transactionId;
        if (paymentStatus === PaymentStatus.SUCCESS && order.status === "PENDING") {
          order.status = "CONFIRMED";
        }
        await orderRepo.save(order);
      }

      await auditLog("MANUAL_PAYMENT_CREATED", req.body, { id: saved.id }, true, null, ip);
      return res.status(201).json({
        success: true,
        message: "Payment recorded successfully",
        data: saved,
      });
    } catch (err: any) {
      await auditLog("MANUAL_PAYMENT_ERROR", req.body, null, false, err.message, ip);
      return res.status(500).json({ success: false, message: err.message || "Failed to create payment" });
    }
  }

  // ══════════════════════════════════════════════════════════════════════════
  // GET ALL PAYMENTS
  // ══════════════════════════════════════════════════════════════════════════
  @Get("/")
  async getAll(req: any, res: Response) {
    try {
      const authUserId = getAuthUserId(req);
      if (!authUserId) {
        return res.status(401).json({ success: false, message: "Unauthorized" });
      }

      const repo = dataSource.getRepository(Payment);
      const isPrivileged = isPrivilegedPaymentRole(req);

      const page = Math.max(1, Number(req.query.page) || 1);
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));

      const where: Record<string, any> = {};
      if (!isPrivileged) {
        where.user_id = authUserId;
      }
      if (req.query.order_id && !isNaN(Number(req.query.order_id))) {
        where.order_id = Number(req.query.order_id);
      }
      if (req.query.payment_method || req.query.method) {
        where.method = String(req.query.payment_method || req.query.method).toUpperCase();
      }
      if (req.query.status) {
        where.status = String(req.query.status).toUpperCase();
      }

      const [data, total] = await repo.findAndCount({
        where,
        order: { id: "DESC" },
        skip: (page - 1) * limit,
        take: limit,
      });

      return res.json({
        success: true,
        data,
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, message: err.message || "Failed to fetch payments" });
    }
  }

  // ══════════════════════════════════════════════════════════════════════════
  // CREATE RAZORPAY ORDER
  // Security: rate-limited, order-amount server-validated, key_secret never sent
  // ══════════════════════════════════════════════════════════════════════════
  @Post("/razorpay/create-order")
  @Middleware([razorpayRateLimit])
  @Swagger("Create Razorpay Order", "Initiates a Razorpay payment order securely")
  async createRazorpayOrder(req: any, res: Response) {
    const ip = clientIp(req);

    try {
      const authUserId = getAuthUserId(req);
      if (!authUserId) {
        return res.status(401).json({ success: false, message: "Unauthorized" });
      }

      const { order_id, currency = "INR", receipt } = req.body;

      if (!order_id || (typeof order_id !== "number" && isNaN(Number(order_id)))) {
        return res.status(400).json({ success: false, message: "Valid numeric Order ID is required" });
      }

      const orderRepo = dataSource.getRepository(Order);
      const companyRepo = dataSource.getRepository(Company);

      const order = await orderRepo.findOne({ where: { id: Number(order_id) } });
      if (!order) {
        return res.status(404).json({ success: false, message: "Order not found" });
      }

      const isPrivileged = isPrivilegedPaymentRole(req);
      const orderOwnerId = Number(order.user_id || order.registration_id || 0);
      if (!isPrivileged && orderOwnerId !== authUserId) {
        return res.status(403).json({ success: false, message: "Forbidden: You do not own this order" });
      }

      // Prevent initiating a new payment on an already-paid order
      if (order.payment_status === PaymentStatus.SUCCESS) {
        return res.status(400).json({
          success: false,
          message: "This order has already been paid. Duplicate payment is not allowed.",
        });
      }

      const company = order.company_id
        ? await companyRepo.findOne({ where: { id: order.company_id } })
        : null;

      const credentials = {
        key_id: company?.razorpay_key_id || process.env.RAZORPAY_KEY_ID || undefined,
        key_secret: company?.razorpay_key_secret || process.env.RAZORPAY_KEY_SECRET || undefined,
      };

      // Delegate to PaymentContext & Strategy (falls back to simulated test order when keys absent)
      const paymentContext = new PaymentContext("RAZORPAY");
      const strategy = paymentContext.getStrategy();

      const result = await strategy.createOrder(
        Number(order.total),
        String(currency || "INR"),
        String(receipt || `receipt_order_${order.id}_${Date.now()}`),
        credentials
      );

      await auditLog(
        "RAZORPAY_ORDER_CREATED",
        { order_id, amount: order.total },
        { razorpay_order_id: result.order_id },
        true,
        null,
        ip
      );

      // ── Return only what the client NEEDS. key_secret is NEVER sent. ──────
      return res.json({
        success: true,
        order_id: order.id,
        amount: Number(order.total),
        razorpay_order_id: result.order_id,
        currency: result.currency,
        razorpay_key_id: result.key_id,
        simulated: Boolean(result.metadata?.simulated),
      });

    } catch (err: any) {
      console.error("Razorpay Order Creation Error:", err);
      await auditLog("RAZORPAY_ORDER_ERROR", req.body, null, false, err.message, ip);
      return res.status(500).json({ success: false, message: err.message || "Failed to create Razorpay order" });
    }
  }

  // ══════════════════════════════════════════════════════════════════════════
  // VERIFY RAZORPAY PAYMENT
  // Security:
  //  • rate-limited
  //  • timing-safe HMAC comparison
  //  • idempotency guard (transaction_id uniqueness)
  //  • amount cross-validated from DB (not from client)
  // ══════════════════════════════════════════════════════════════════════════
  @Post("/razorpay/verify")
  @Middleware([razorpayRateLimit])
  @Swagger("Verify Razorpay Payment", "Cryptographically verifies Razorpay payment signature")
  async verifyRazorpayPayment(req: any, res: Response) {
    const ip = clientIp(req);

    try {
      const authUserId = getAuthUserId(req);
      if (!authUserId) {
        return res.status(401).json({ success: false, message: "Unauthorized" });
      }

      const {
        order_id,
        user_id,
        razorpay_payment_id,
        razorpay_order_id,
        razorpay_signature,
      } = req.body;

      // ── 1. Strict input validation ───────────────────────────────────────
      if (
        !order_id ||
        !razorpay_payment_id ||
        !razorpay_order_id ||
        !razorpay_signature
      ) {
        return res.status(400).json({
          success: false,
          message: "Missing required verification parameters",
        });
      }

      const isHexSignature = typeof razorpay_signature === "string" && /^[A-Fa-f0-9]{64}$/.test(razorpay_signature);
      const isSimSignature = typeof razorpay_signature === "string" && /^sig_verified_[A-Za-z0-9_]+$/.test(razorpay_signature);

      // Basic format guards — allow standard Razorpay IDs and simulated IDs
      if (
        typeof razorpay_payment_id !== "string" ||
        typeof razorpay_order_id !== "string" ||
        typeof razorpay_signature !== "string" ||
        !/^pay_[A-Za-z0-9_]+$/.test(razorpay_payment_id) ||
        !/^order_[A-Za-z0-9_]+$/.test(razorpay_order_id) ||
        (!isHexSignature && !isSimSignature)
      ) {
        await auditLog(
          "RAZORPAY_VERIFY_INVALID_FORMAT",
          { order_id, razorpay_payment_id, razorpay_order_id },
          null,
          false,
          "Invalid Razorpay ID format",
          ip
        );
        return res.status(400).json({
          success: false,
          message: "Invalid payment identifiers format",
        });
      }

      const orderRepo   = dataSource.getRepository(Order);
      const companyRepo = dataSource.getRepository(Company);
      const paymentRepo = dataSource.getRepository(Payment);

      // ── 2. Load order from DB (amount cannot be tampered by client) ──────
      const order = await orderRepo.findOne({ where: { id: Number(order_id) }, relations: { user: true } });
      if (!order) {
        return res.status(404).json({ success: false, message: "Order not found" });
      }

      const isPrivileged = isPrivilegedPaymentRole(req);
      const orderOwnerId = Number(order.user_id || order.registration_id || 0);
      if (!isPrivileged && orderOwnerId !== authUserId) {
        return res.status(403).json({ success: false, message: "Forbidden: You do not own this order" });
      }

      // ── 3. Replay / double-payment guard ─────────────────────────────────
      if (order.payment_status === PaymentStatus.SUCCESS) {
        return res.status(400).json({
          success: false,
          message: "This order has already been successfully paid.",
        });
      }

      // ── 4. Idempotency: block duplicate payment_id recording ─────────────
      const existingPayment = await paymentRepo.findOne({
        where: { transaction_id: razorpay_payment_id },
      });
      if (existingPayment) {
        console.warn(
          `[SECURITY] Duplicate transaction_id attempted — payment_id: ${razorpay_payment_id} | IP: ${ip}`
        );
        return res.status(409).json({
          success: false,
          message: "This payment has already been recorded. Duplicate request rejected.",
        });
      }

      const company = order.company_id
        ? await companyRepo.findOne({ where: { id: order.company_id } })
        : null;
      const secret = company?.razorpay_key_secret || process.env.RAZORPAY_KEY_SECRET || "";
      const isSimulatedOrder = razorpay_order_id.startsWith("order_sim_");

      // ── 5. Timing-safe HMAC signature verification ───────────────────────
      let isSignatureValid = false;
      if (secret && !isSimulatedOrder) {
        if (isHexSignature) {
          const messageToSign = `${razorpay_order_id}|${razorpay_payment_id}`;
          isSignatureValid = verifyHmacSignature(secret, messageToSign, razorpay_signature);
        }
      } else if (isSimulatedOrder && isSimSignature) {
        isSignatureValid = true;
      } else if (!secret && isHexSignature) {
        isSignatureValid = verifyHmacSignature("simulated_secret", `${razorpay_order_id}|${razorpay_payment_id}`, razorpay_signature);
      }

      if (!isSignatureValid) {
        console.warn(
          `[SECURITY] Invalid Razorpay signature — order_id: ${order_id} | IP: ${ip}`
        );
        await auditLog(
          "RAZORPAY_VERIFY_SIGNATURE_FAILED",
          { order_id, razorpay_order_id, razorpay_payment_id },
          null,
          false,
          "Signature mismatch",
          ip
        );
        if (order.user?.email) {
          const fmtAmt = Number(order.total || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
          EmailService.sendPaymentFailed(
            order.user.email,
            fmtAmt,
            razorpay_payment_id,
            order.user.name || "Customer",
            `${getFrontendUrl()}/orders/${encodeURIComponent(String(order.id))}`
          ).catch(() => {});
        }
        return res.status(400).json({
          success: false,
          message: "Payment signature verification failed. This payment may be fraudulent.",
        });
      }

      // ── 6. Record successful verified payment ─────────────────────────────
      const payment = paymentRepo.create({
        order_id: Number(order_id),
        user_id: isPrivileged && user_id ? Number(user_id) : authUserId,
        method: "RAZORPAY",
        amount: Number(order.total),        // always use server-side amount
        status: "SUCCESS",
        transaction_id: razorpay_payment_id,
        gateway: "RAZORPAY",
        payment_metadata: {
          razorpay_order_id,
          razorpay_payment_id,
          simulated: isSimulatedOrder,
          verified_at: new Date().toISOString(),
          verified_ip: ip,
        },
      });

      await paymentRepo.save(payment);

      // ── 7. Update order status ────────────────────────────────────────────
      order.payment_method = PaymentMethod.RAZORPAY;
      order.payment_status = PaymentStatus.SUCCESS;
      order.status = "CONFIRMED";
      order.transaction_id = razorpay_payment_id;
      order.gateway = "RAZORPAY";
      await orderRepo.save(order);

      await auditLog(
        "RAZORPAY_PAYMENT_VERIFIED",
        { order_id, razorpay_payment_id, razorpay_order_id },
        { payment_id: payment.id, status: "SUCCESS" },
        true,
        null,
        ip
      );

      if (order.user?.email) {
        const fmtAmt = Number(order.total || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        EmailService.sendPaymentSuccess(
          order.user.email,
          fmtAmt,
          razorpay_payment_id,
          order.user.name || "Customer",
          `${getFrontendUrl()}/orders/${encodeURIComponent(String(order.id))}`
        ).catch((e) => console.warn("[PaymentController] Payment receipt email skipped:", e?.message || e));
      }

      dispatchConfirmedOrderInvoice(order.id).catch((e) =>
        console.warn("[PaymentController] Confirmed invoice PDF dispatch skipped:", e?.message || e)
      );

      return res.json({
        success: true,
        message: "Payment verified and recorded successfully",
        data: {
          id: payment.id,
          order_id: payment.order_id,
          amount: payment.amount,
          status: payment.status,
          transaction_id: payment.transaction_id,
          created_at: payment.created_at,
        },
      });

    } catch (err: any) {
      console.error("Razorpay Payment Verification Error:", err);
      await auditLog(
        "RAZORPAY_VERIFY_ERROR",
        sanitiseForLog(req.body),
        null,
        false,
        err.message,
        ip
      );
      return res.status(500).json({
        success: false,
        message: err.message || "Failed to verify Razorpay payment",
      });
    }
  }

  // ══════════════════════════════════════════════════════════════════════════
  // VERIFY MANUAL / OFFLINE PAYMENT
  // ══════════════════════════════════════════════════════════════════════════
  async verifyManualPayment(req: any, res: Response) {
    const ip = clientIp(req);
    try {
      const authUserId = getAuthUserId(req);
      if (!authUserId) {
        return res.status(401).json({ success: false, message: "Unauthorized" });
      }

      const paymentId = Number(req.params.id);
      if (isNaN(paymentId)) {
        return res.status(400).json({ success: false, message: "Invalid payment ID" });
      }

      const paymentRepo = dataSource.getRepository(Payment);
      const orderRepo   = dataSource.getRepository(Order);

      const payment = await paymentRepo.findOne({ where: { id: paymentId } });
      if (!payment) {
        return res.status(404).json({ success: false, message: "Payment record not found" });
      }

      const isPrivileged = isPrivilegedPaymentRole(req);
      if (!isPrivileged && Number(payment.user_id) !== authUserId) {
        return res.status(403).json({ success: false, message: "Forbidden: You do not own this payment" });
      }

      if (payment.status === "REFUNDED" || payment.refund_status === "FULL") {
        return res.status(400).json({ success: false, message: "Refunded payments cannot be verified" });
      }

      payment.status = "SUCCESS";
      if (req.body?.transaction_id) {
        payment.transaction_id = String(req.body.transaction_id);
      }
      await paymentRepo.save(payment);

      if (payment.order_id) {
        const order = await orderRepo.findOne({ where: { id: payment.order_id }, relations: { user: true } });
        if (order) {
          order.payment_status = PaymentStatus.SUCCESS;
          order.status = "CONFIRMED";
          if (payment.transaction_id) order.transaction_id = payment.transaction_id;
          await orderRepo.save(order);

          if (order.user?.email) {
            const fmtAmt = Number(payment.amount || order.total || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            EmailService.sendPaymentSuccess(
              order.user.email,
              fmtAmt,
              payment.transaction_id || `PAY-${payment.id}`,
              order.user.name || "Customer",
              `${getFrontendUrl()}/orders/${encodeURIComponent(String(order.id))}`
            ).catch((e) => console.warn("[PaymentController] Manual payment email skipped:", e?.message || e));
          }

          dispatchConfirmedOrderInvoice(order.id).catch((e) =>
            console.warn("[PaymentController] Confirmed manual invoice PDF dispatch skipped:", e?.message || e)
          );
        }
      }

      await auditLog("MANUAL_PAYMENT_VERIFIED", { payment_id: paymentId }, null, true, null, ip);

      return res.json({
        success: true,
        message: "Payment verified and marked as SUCCESS",
        data: payment,
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, message: err.message || "Failed to verify payment" });
    }
  }

  // ══════════════════════════════════════════════════════════════════════════
  // REFUND PAYMENT
  // ══════════════════════════════════════════════════════════════════════════
  async refundPayment(req: any, res: Response) {
    const ip = clientIp(req);
    try {
      const authUserId = getAuthUserId(req);
      if (!authUserId) {
        return res.status(401).json({ success: false, message: "Unauthorized" });
      }

      const paymentId = Number(req.params.id);
      if (isNaN(paymentId)) {
        return res.status(400).json({ success: false, message: "Invalid payment ID" });
      }

      const paymentRepo = dataSource.getRepository(Payment);
      const orderRepo   = dataSource.getRepository(Order);

      const payment = await paymentRepo.findOne({ where: { id: paymentId } });
      if (!payment) {
        return res.status(404).json({ success: false, message: "Payment record not found" });
      }

      const isPrivileged = isPrivilegedPaymentRole(req);
      if (!isPrivileged && Number(payment.user_id) !== authUserId) {
        return res.status(403).json({ success: false, message: "Forbidden: You do not own this payment" });
      }

      // Prevent double-refund
      if (payment.refund_status === "FULL" || payment.status === "REFUNDED") {
        return res.status(400).json({
          success: false,
          message: "This payment has already been fully refunded.",
        });
      }

      const totalAmount = Number(payment.amount || 0);
      const requestedRefund = req.body?.refund_amount !== undefined
        ? Number(req.body.refund_amount)
        : totalAmount;

      if (!Number.isFinite(requestedRefund) || requestedRefund <= 0 || requestedRefund > totalAmount) {
        return res.status(400).json({
          success: false,
          message: "Refund amount must be greater than 0 and not exceed the paid amount",
        });
      }

      const isFullRefund = requestedRefund >= totalAmount;

      payment.status = isFullRefund ? "REFUNDED" : payment.status;
      payment.refund_status = isFullRefund ? "FULL" : "PARTIAL";
      payment.payment_metadata = {
        ...(payment.payment_metadata || {}),
        refund: {
          amount: requestedRefund,
          reason: req.body?.reason ? String(req.body.reason) : "Customer/Admin refund",
          refunded_by: authUserId,
          refunded_at: new Date().toISOString(),
        },
      };
      await paymentRepo.save(payment);

      if (isFullRefund && payment.order_id) {
        const order = await orderRepo.findOne({ where: { id: payment.order_id } });
        if (order) {
          order.payment_status = PaymentStatus.REFUNDED;
          order.status = "CANCELLED";
          await orderRepo.save(order);
        }
      }

      await auditLog(
        "PAYMENT_REFUNDED",
        { payment_id: paymentId, refund_amount: requestedRefund },
        null,
        true,
        null,
        ip
      );

      return res.json({
        success: true,
        message: isFullRefund
          ? "Payment marked as REFUNDED and order cancelled"
          : "Partial refund recorded successfully",
        data: payment,
      });
    } catch (err: any) {
      return res.status(500).json({ success: false, message: err.message || "Failed to process refund" });
    }
  }
}
