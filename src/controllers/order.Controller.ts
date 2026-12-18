import {
  Request,
  Response,
  NextFunction,
} from "express";

import {
  Controller,
  Post,
  Get,
  Delete,
  Swagger,
  Middleware,
} from "../decorators";

import dataSource from "../config/database";

import {
  Order,
  OrderItem,
} from "../entities/order";

import {
  Coupon,
  CouponProduct,
} from "../entities/coupons";

import { Product } from "../entities/products";

import { StockLog } from "../entities/stock";

import validate from "../middleware/validate";
import { CreateOrderDto, PaymentMethod, PaymentStatus } from "../dto/order.dto";
import { Register } from "../entities/register";
import { TenantService } from "../middleware/tenantFilter.middleware";
import { ProductStatus } from "../dto/products.dto";

import { generateQR } from "../utils/qr";
import { sendInvoiceEmail } from "../utils/email-invoice";
import {
  EmailService,
  getFrontendUrl,
  getPublicInvoicePdfUrl,
  verifyEmailLinkToken,
} from "../utils/sendEmailOtp";
import { io } from "../socket/socket";
import { generateInvoicePDF} from "../utils/invoice";
// import { sendInvoiceEmail } from "../services/email.Service";
import fs from "fs";
import { getAvailableSuggestions, safelyGenerateAndLockInvoice } from "../utils/invoiceNumber";

@Controller("/orders")
export class OrderController {

  // ==========================================
  // DISCOUNT ENGINE
  // ==========================================
  private calculateDiscount(
    coupon: Coupon,
    items: any[],
    allowedIds: number[]
  ): number {

    let discount = 0;

    const eligibleItems = items.filter(item =>
      allowedIds.includes(item.product_id)
    );

    const eligibleSubtotal =
      eligibleItems.reduce(
        (sum, item) =>
          sum +
          Number(item.price) * Number(item.quantity),
        0
      );

    if (coupon.type === "percent") {
      discount =
        (eligibleSubtotal * Number(coupon.value)) / 100;
    }

    else if (coupon.type === "flat") {
      discount = Number(coupon.value);
    }

    else if (coupon.type === "bogo") {
      const x = Number(coupon.buy_x ?? 1);
      const y = Number(coupon.get_y ?? 1);

      for (const item of eligibleItems) {
        const sets = Math.floor(Number(item.quantity) / (x + y));
        discount += sets * y * Number(item.price);
      }
    }
    
    else if (coupon.type === "free_shipping") {
      // Free shipping discount logic, normally handled in shipping calculation
      discount = 0; 
    }

    return discount;
  }

  // ==========================================
  // GET SUGGESTIONS (REAL-TIME)
  // ==========================================
  @Get("/suggestions/:companyId")
  public async getSuggestions(req: Request, res: Response) {
    try {
      const companyId = Number(req.params.companyId);
      const suggestions = await getAvailableSuggestions(dataSource.manager, companyId);
      
      return res.json({ success: true, data: suggestions });
    } catch (error) {
      return res.status(500).json({ success: false, message: "Failed to load suggestions" });
    }
  }

  // ==========================================
  // CREATE ORDER (SAFE STOCK SYSTEM)
  // ==========================================
// ==========================================
  // CREATE ORDER (SAFE STOCK & SAFE INVOICE)
  // ==========================================
  @Post("/create")
  public async create(req: any, res: Response, next: NextFunction) {
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const {
        company_id,
        items,
        coupon_code,
        payment,
        requested_invoice_no,
        receiver_name,
        receiver_phone,
        receiver_type,
        delivery_address,
        pincode,
      } = req.body;

      console.log("Create Order Body:", JSON.stringify(req.body, null, 2));

      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ success: false, message: "Order items cannot be empty." });
      }

      const user_id = req.user?.userId || req.user?.id;

      const orderRepo = queryRunner.manager.getRepository(Order);
      const itemRepo = queryRunner.manager.getRepository(OrderItem);
      const productRepo = queryRunner.manager.getRepository(Product);
      const couponRepo = queryRunner.manager.getRepository(Coupon);
      const cpRepo = queryRunner.manager.getRepository(CouponProduct);
      const logRepo = queryRunner.manager.getRepository(StockLog);
      const userRepo = queryRunner.manager.getRepository(Register);

      // ================= GET & VALIDATE COMPANY =================
      const targetCompanyId = Number(company_id || req.user?.companyId || 1);
      let company = await userRepo.findOne({
        where: { id: targetCompanyId },
      });

      if (!company) {
        const allUsers = await userRepo.find({ take: 1, select: { id: true, name: true, email: true } });
        company = allUsers[0] || null;
      }

      if (!company) {
        company = { id: targetCompanyId, name: "Default Store", email: "store@example.com" } as any;
      }

      // ================= FOREIGN KEY VALIDATION & FALLBACK =================
      let finalUserId = user_id;
      if (user_id) {
        const userExists = await userRepo.findOne({
          where: { id: user_id },
          select: { id: true },
        });
        if (!userExists) {
          finalUserId = undefined;
        }
      }

      if (!finalUserId) {
        let fallbackUser = await userRepo.findOne({
          where: { company_id: targetCompanyId },
          select: { id: true },
        });
        if (!fallbackUser) {
          const firstUsers = await userRepo.find({ take: 1, select: { id: true } });
          fallbackUser = firstUsers[0] || null;
        }

        if (fallbackUser) {
          finalUserId = fallbackUser.id;
        } else {
          return res.status(400).json({
            success: false,
            message: "No registered user found to assign order to.",
          });
        }
      }

      // ================= INVOICE GENERATION WITHIN TRANSACTION =================
      const safeInvoiceNo = await safelyGenerateAndLockInvoice(
        queryRunner.manager,
        targetCompanyId,
        requested_invoice_no
      );

      // ================= SUBTOTAL =================
      const subtotal = items.reduce(
        (sum: number, item: any) =>
          sum + Number(item.price || 0) * Number(item.quantity || 1),
        0
      );

      let discount = 0;
      let appliedCoupon: Coupon | null = null;

      if (coupon_code) {
        const coupon = await couponRepo.findOne({
          where: { code: coupon_code },
        });

        if (!coupon) {
          return res.status(400).json({ success: false, message: "Invalid coupon code" });
        }
        if (!coupon.is_active) {
          return res.status(400).json({ success: false, message: "Coupon is no longer active" });
        }
        if (coupon.start_date && new Date() < coupon.start_date) {
          return res.status(400).json({ success: false, message: "Coupon is not yet active" });
        }
        if (coupon.expiry_date && new Date() > coupon.expiry_date) {
          return res.status(400).json({ success: false, message: "Coupon has expired" });
        }
        if (coupon.usage_limit && coupon.usage_count >= coupon.usage_limit) {
          return res.status(400).json({ success: false, message: "Coupon usage limit reached" });
        }
        if (coupon.per_user_limit && coupon.per_user_limit > 0) {
          const userUsage = await orderRepo.count({
            where: { user_id: finalUserId, coupon_id: coupon.id }
          });
          if (userUsage >= coupon.per_user_limit) {
            return res.status(400).json({ success: false, message: "You have reached your usage limit for this coupon" });
          }
        }

        const mappings = await cpRepo.find({
          where: { coupon_id: coupon.id },
        });

        const allowedIds = mappings.map(m => m.product_id);
        discount = this.calculateDiscount(coupon, items, allowedIds);
        appliedCoupon = coupon;
      }

      const total = Math.max(0, subtotal - discount);

      // Normalize and validate payment method & status to protect against database enum crashes
      let finalPaymentMethod: PaymentMethod = PaymentMethod.CASH;
      if (payment?.method) {
        const normalizedMethod = String(payment.method)
          .toUpperCase()
          .replace(/[\s-]+/g, "_");
        if (Object.values(PaymentMethod).includes(normalizedMethod as PaymentMethod)) {
          finalPaymentMethod = normalizedMethod as PaymentMethod;
        }
      }

      let finalPaymentStatus: PaymentStatus = PaymentStatus.PENDING;
      if (payment?.status) {
        const normalizedStatus = String(payment.status)
          .toUpperCase()
          .replace(/[\s-]+/g, "_");
        if (Object.values(PaymentStatus).includes(normalizedStatus as PaymentStatus)) {
          finalPaymentStatus = normalizedStatus as PaymentStatus;
        }
      }

      // ================= CREATE ORDER =================
      const order = orderRepo.create({
        user_id: finalUserId,
        registration_id: finalUserId,
        company_id: targetCompanyId,
        status: "PENDING",
        invoice_no: safeInvoiceNo,
        subtotal,
        discount,
        total,
        payment_method: finalPaymentMethod,
        payment_status: finalPaymentStatus,
        transaction_id: payment?.transaction_id || null,
        payment_gateway: payment?.gateway || null,
        coupon_id: appliedCoupon ? appliedCoupon.id : null,
        coupon_code: appliedCoupon ? appliedCoupon.code : null,
        receiver_name: receiver_name || null,
        receiver_phone: receiver_phone || null,
        receiver_type: receiver_type || "myself",
        delivery_address: delivery_address || null,
        pincode: pincode || null,
      });

      await orderRepo.save(order);

      if (appliedCoupon) {
        appliedCoupon.usage_count = (appliedCoupon.usage_count || 0) + 1;
        await couponRepo.save(appliedCoupon);
      }

      const stockUpdate: any[] = [];

      // ================= ITEMS + STOCK =================
      for (const item of items) {
        const product = await productRepo
          .createQueryBuilder("product")
          .setLock("pessimistic_write")
          .where("product.id = :id", { id: item.product_id })
          .getOne();

        if (!product) {
          await queryRunner.rollbackTransaction();
          return res.status(400).json({ success: false, message: `Product #${item.product_id} not found` });
        }

        const currentStock = product.stock ?? product.stock_in_hand ?? 0;

        if (currentStock < item.quantity) {
          await queryRunner.rollbackTransaction();
          return res.status(400).json({ success: false, message: `Insufficient stock for '${product.name}'. Available: ${currentStock}` });
        }

        const oldStock = currentStock;

        await itemRepo.save({
          order_id: order.id,
          product_id: product.id,
          price: item.price,
          quantity: item.quantity,
        });

        product.stock = currentStock - item.quantity;
        product.stock_in_hand = Math.max(0, (product.stock_in_hand ?? currentStock) - item.quantity);
        await productRepo.save(product);

        await logRepo.save({
          product_id: product.id,
          old_stock: oldStock,
          added_stock: -item.quantity,
          new_stock: product.stock,
          action: "ORDER_DEDUCT",
          created_by: finalUserId,
        });

        stockUpdate.push({
          product_id: product.id,
          product_name: product.name,
          old_stock: oldStock,
          new_stock: product.stock,
        });
      }

      // ================= QR LINK =================
      try {
        const qr = await generateQR(
          `${process.env.BASE_URL || 'http://localhost:3000'}/orders/verify/${order.id}`
        );
        order.qr_code = qr;
        await orderRepo.save(order);
      } catch (qrErr) {
        console.error("QR Code generation skipped:", qrErr);
      }

      await queryRunner.commitTransaction();

      // ================= LOAD FULL ORDER & POST-COMMIT SIDE EFFECTS =================
      let fullOrder: Order | null = null;
      try {
        fullOrder = await dataSource.getRepository(Order).findOne({
          where: { id: order.id },
          relations: {
            user: true,
            items: {
              product: true,
            },
          },
        });
      } catch (err) {
        fullOrder = order;
      }

      // PDF & Email side effects wrapped safely post-commit
      try {
        if (fullOrder) {
          // Retrieve customer details exclusively BEFORE generating PDF so PDF and email match 1:1
          let customerEmail = fullOrder.user?.email || req.body.customer_email || req.body.email;
          let customerName = fullOrder.user?.name || req.body.customer_name || "";
          let customerPhone = (fullOrder.user as any)?.mobilenumber || (fullOrder.user as any)?.phone || req.body.customer_phone || req.body.phone || "N/A";

          if ((!customerEmail || !customerName) && fullOrder.user_id) {
            const customerObj = await userRepo.findOne({
              where: { id: fullOrder.user_id },
              select: { email: true, name: true, mobilenumber: true }
            });
            if (customerObj) {
              customerEmail = customerEmail || customerObj.email;
              customerName = customerName || customerObj.name || "";
              customerPhone = customerPhone !== "N/A" ? customerPhone : (customerObj.mobilenumber || "N/A");
            }
          }

          const resolvedCustomerName = customerName.trim() || (customerEmail ? customerEmail.split("@")[0] : "Valued Customer");
          const orderForPdf: any = {
            ...fullOrder,
            user: {
              ...(fullOrder.user || {}),
              name: resolvedCustomerName,
              email: customerEmail || fullOrder.user?.email || "N/A",
              mobilenumber: customerPhone,
            },
          };

          const filePath = await generateInvoicePDF(orderForPdf, company, { currency: "Rs.", taxRate: 0 });

          if (customerEmail) {
            const invoiceDownloadUrl = getPublicInvoicePdfUrl(fullOrder.id, safeInvoiceNo);
            const orderItems = Array.isArray(fullOrder.items) ? fullOrder.items : [];
            const firstItem = orderItems[0];
            const firstItemName = firstItem?.product?.name
              ? (orderItems.length > 1 ? `${firstItem.product.name} (+${orderItems.length - 1} more)` : firstItem.product.name)
              : `Order #${safeInvoiceNo}`;
            const totalQty = orderItems.reduce((sum, it) => sum + Number(it.quantity || 0), 0) || 1;
            const createdDate = fullOrder.created_at ? new Date(fullOrder.created_at) : new Date();
            const dueDate = new Date(createdDate.getTime() + 30 * 24 * 60 * 60 * 1000);
            const deliveryEst = new Date(createdDate.getTime() + 5 * 24 * 60 * 60 * 1000);
            const fmtDate = (d: Date) => d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
            const rawTotalNum = Number(fullOrder.total || total || 0);
            const formattedOrderTotal = rawTotalNum.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

            await sendInvoiceEmail(
              customerEmail,
              filePath,
              safeInvoiceNo,
              resolvedCustomerName,
              rawTotalNum,
              invoiceDownloadUrl,
              {
                orderId: fullOrder.id,
                invoiceDate: fmtDate(createdDate),
                dueDate: fmtDate(dueDate),
                itemName: firstItemName,
                itemQty: totalQty,
                itemAmount: fullOrder.subtotal || rawTotalNum,
                subtotal: fullOrder.subtotal || rawTotalNum,
                taxRate: 0,
                taxAmount: 0,
              }
            );

            EmailService.sendOrderConfirmation(
              customerEmail,
              resolvedCustomerName,
              String(safeInvoiceNo || fullOrder.id),
              totalQty,
              formattedOrderTotal,
              fmtDate(deliveryEst),
              `${getFrontendUrl()}/orders/${encodeURIComponent(String(fullOrder.id))}`
            ).catch((mailErr) => {
              console.error("[Order Email] Order confirmation failed non-critically:", mailErr?.message || mailErr);
            });
          } else {
            console.log(`[Order Email] No customer email provided for order #${order.id}. Invoice email skipped.`);
          }
        }
      } catch (postCommitErr) {
        console.error("Post-commit invoice PDF/Email generation failed non-critically:", postCommitErr);
      }

      return res.status(201).json({
        success: true,
        message: "Order created successfully",
        data: {
          order: fullOrder || order,
          breakdown: { subtotal, discount, total },
          stock_update: stockUpdate,
        },
      });

    } catch (error: any) {
      if (queryRunner.isTransactionActive) {
        await queryRunner.rollbackTransaction();
      }
      return res.status(400).json({
        success: false,
        message: error?.message || "Order creation failed due to a server validation error.",
      });
    } finally {
      await queryRunner.release();
    }
  }
  // ==========================================
  // GET ALL ORDERS (WITH PAGINATION)
  // ==========================================
  @Get("/")
  public async getAll(req: any, res: Response) {
    try {
      const repo = dataSource.getRepository(Order);
      const where = TenantService.scopeWhere(req.user);

      const page = Number(req.query.page || 1);
      const limit = Number(req.query.limit || 50);
      const skip = (page - 1) * limit;

      const [orders, total] = await repo.findAndCount({
        where,
        relations: {
          user: true,
          items: {
            product: true,
          },
        },
        order: { id: "DESC" },
        skip,
        take: limit,
      });

      return res.json({
        success: true,
        data: orders,
        order: true,
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      });
    } catch (err: any) {
      console.error("[getAll Orders Error]:", err);
      return res.status(500).json({ success: false, message: err.message || "Failed to fetch orders" });
    }
  }

  // ==========================================
  // GET BY ID
  // ==========================================
  @Get("/:id")
  public async getById(req: any, res: Response) {
    try {
      const repo = dataSource.getRepository(Order);
      const where = TenantService.scopeWhere(req.user, { id: Number(req.params.id) });

      const order = await repo.findOne({
        where,
        relations: {
          user: true,
          items: {
            product: true,
          },
        },
      });

      if (!order) {
        return res.status(404).json({
          success: false,
          message: "Order not found",
        });
      }

      return res.json({
        success: true,
        data: order,
      });
    } catch (err: any) {
      console.error("[getOrderById Error]:", err);
      return res.status(500).json({ success: false, message: err.message || "Failed to fetch order" });
    }
  }

  // ==========================================
  // DELETE ORDER (RESTORE STOCK)
  // ==========================================
  @Delete("/:id")
  public async delete(req: any, res: Response) {
    try {
      const repo = dataSource.getRepository(Order);
      const productRepo = dataSource.getRepository(Product);

      const where = TenantService.scopeWhere(req.user, { id: Number(req.params.id) });

      const order = await repo.findOne({
        where,
        relations: {items: true},
      });

      if (!order) {
        return res.status(404).json({
          success: false,
          message: "Order not found",
        });
      }

      // RESTORE STOCK
      for (const item of order.items) {
        const product = await productRepo.findOne({
          where: { id: item.product_id },
        });

        if (product) {
          product.stock += item.quantity;
          await productRepo.save(product);
        }
      }

      await repo.delete(order.id);

      return res.json({
        success: true,
        message: "Order deleted and stock restored",
      });
    } catch (err: any) {
      console.error("[deleteOrder Error]:", err);
      return res.status(500).json({ success: false, message: err.message || "Failed to delete order" });
    }
  }

  @Get("/verify/:id")
  @Swagger("Verify Invoice QR", "Scan QR → get order details")
  async verify(req: Request, res: Response) {
    try {
      const repo = dataSource.getRepository(Order);

      const order = await repo.findOne({
        where: { id: Number(req.params.id) },
        relations: {
          user: true,
          items: {
            product: true,
          },
        },
      });

      if (!order) {
        return res.status(404).json({
          success: false,
          message: "Invalid invoice",
        });
      }

      return res.json({
        success: true,
        data: order,
      });
    } catch (err: any) {
      console.error("[verifyOrder Error]:", err);
      return res.status(500).json({ success: false, message: err.message || "Failed to verify invoice" });
    }
  }

// ==========================================
  // ==========================================
  // SECURE PDF GENERATION (USED FOR BOTH PRINT & DOWNLOAD)
  // ==========================================
  @Get("/invoice-pdf/:id")
  public async getInvoicePdf(req: Request, res: Response) {
    try {
      const orderId = Number(req.params.id);
      if (!orderId || isNaN(orderId)) {
        return res.status(400).json({ success: false, message: "Invalid or missing order ID" });
      }

      const order = await dataSource.getRepository(Order).findOne({
        where: { id: orderId },
        relations: {
          user: true,
          items: { product: true }
        }
      });

      if (!order) {
        return res.status(404).json({ success: false, message: `Order #${orderId} not found` });
      }

      let company: any = null;
      if (order.company_id) {
        try {
          company = await dataSource.getRepository(Register).findOne({ where: { id: order.company_id } });
        } catch (cErr) {
          console.warn("[getInvoicePdf] Company lookup skipped:", cErr);
        }
      }

      // Generate the PDF file (returns path)
      const filePath = await generateInvoicePDF(order, company, req.query);

      if (!fs.existsSync(filePath)) {
        return res.status(500).json({ success: false, message: "Generated PDF file could not be accessed." });
      }

      const stat = fs.statSync(filePath);
      const safeInvoiceName = (order.invoice_no || `INV-${order.id}`).replace(/[/\\?%*:|"<>]/g, '-');

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Length', stat.size);
      res.setHeader('Content-Disposition', `attachment; filename="${safeInvoiceName}.pdf"`);

      const readStream = fs.createReadStream(filePath);
      readStream.pipe(res);

    } catch (error: any) {
      console.error("[getInvoicePdf Error]:", error);
      return res.status(500).json({ success: false, message: error?.message || "Failed to generate PDF" });
    }
  }

  // ==========================================
  // PUBLIC SIGNED PDF INVOICE DOWNLOAD (EMAIL LINK)
  // ==========================================
  public async getPublicInvoicePdf(req: Request, res: Response) {
    try {
      const orderId = Number(req.params.id);
      const token = String(req.query.token || "").trim();
      const queryInvoiceNo = req.query.invoiceNo ? String(req.query.invoiceNo).trim() : "";

      if (!orderId || isNaN(orderId) || !token) {
        return res.status(400).json({ success: false, message: "Invalid or missing invoice download token" });
      }

      const order = await dataSource.getRepository(Order).findOne({
        where: { id: orderId },
        relations: {
          user: true,
          items: { product: true },
        },
      });

      if (!order) {
        return res.status(404).json({ success: false, message: `Order #${orderId} not found` });
      }

      const safeInvoiceName = (order.invoice_no || `INV-${order.id}`).replace(/[/\\?%*:|"<>]/g, "-");
      const validToken =
        verifyEmailLinkToken(`invoice:${order.id}:${safeInvoiceName}`, token) ||
        (order.invoice_no ? verifyEmailLinkToken(`invoice:${order.id}:${order.invoice_no}`, token) : false) ||
        (queryInvoiceNo ? verifyEmailLinkToken(`invoice:${order.id}:${queryInvoiceNo}`, token) : false);

      if (!validToken) {
        return res.status(403).json({ success: false, message: "Invalid or expired invoice download link" });
      }

      let company: any = null;
      if (order.company_id) {
        try {
          company = await dataSource.getRepository(Register).findOne({ where: { id: order.company_id } });
        } catch (cErr) {
          console.warn("[getPublicInvoicePdf] Company lookup skipped:", cErr);
        }
      }

      const filePath = await generateInvoicePDF(order, company, {});
      if (!fs.existsSync(filePath)) {
        return res.status(500).json({ success: false, message: "Generated PDF file could not be accessed." });
      }

      const stat = fs.statSync(filePath);
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Length", stat.size);
      res.setHeader("Content-Disposition", `attachment; filename="${safeInvoiceName}.pdf"`);

      fs.createReadStream(filePath).pipe(res);
    } catch (error: any) {
      console.error("[getPublicInvoicePdf Error]:", error);
      return res.status(500).json({ success: false, message: error?.message || "Failed to stream PDF" });
    }
  }

  // ==========================================
  // UPDATE ORDER STATUS (WITH REAL-TIME BROADCAST)
  // ==========================================
  public async updateStatus(req: any, res: Response) {
    try {
      const orderId = Number(req.params.id);
      const { status, order_status, orderStatus, payment_status, notes } = req.body;
      const targetStatus = (status || order_status || orderStatus || "").toUpperCase();

      const orderRepo = dataSource.getRepository(Order);
      const where = TenantService.scopeWhere(req.user, { id: orderId });

      const order = await orderRepo.findOne({
        where,
        relations: {
          items: { product: true },
          user: true,
        },
      });

      if (!order) {
        return res.status(404).json({ success: false, message: "Order not found" });
      }

      if (targetStatus) {
        order.status = targetStatus;
      }
      if (payment_status) {
        order.payment_status = payment_status as any;
      }

      const updated = await orderRepo.save(order);

      // Realtime notification to company
      try {
        if (order.company_id && io) {
          io.to(`company_${order.company_id}`).emit("ORDER_STATUS_UPDATED", {
            orderId: order.id,
            status: order.status,
            order: updated,
          });
        }
      } catch (wsErr) {
        console.warn("[updateStatus] WebSocket emit skipped:", wsErr);
      }

      // Send customer shipping update email when status transitions to fulfillment milestones
      const shippingMilestones = ["PROCESSING", "SHIPPED", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED"];
      if (targetStatus && shippingMilestones.includes(targetStatus) && order.user?.email) {
        const deliveryEst = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toLocaleDateString("en-IN", {
          day: "2-digit",
          month: "short",
          year: "numeric",
        });
        const trackingNumber = String(req.body.tracking_number || `TRK-${order.id}`);
        const carrierName = String(req.body.carrier_name || "SVK Express Logistics");
        EmailService.sendShippingUpdate(
          order.user.email,
          order.user.name || "Valued Customer",
          String(order.invoice_no || order.id),
          targetStatus.replace(/_/g, " "),
          trackingNumber,
          carrierName,
          deliveryEst,
          `${getFrontendUrl()}/orders/${encodeURIComponent(String(order.id))}`
        ).catch((mailErr) => {
          console.warn("[updateStatus] Shipping email failed non-critically:", mailErr?.message || mailErr);
        });
      }

      return res.json({
        success: true,
        message: `Order status updated to ${order.status}`,
        data: updated,
      });
    } catch (err: any) {
      console.error("[updateOrderStatus Error]:", err);
      return res.status(500).json({ success: false, message: err.message || "Failed to update order status" });
    }
  }
}


