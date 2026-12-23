import dataSource from "../config/database";
import { Order } from "../entities/order";
import { Register } from "../entities/register";
import { User } from "../entities/user";
import { TemplateRenderer } from "./templateRenderer";
import { EmailProvider } from "../services/email.Provider";
import { generateInvoicePDF } from "./invoice";
import { EmailService, getFrontendUrl, getPublicInvoicePdfUrl } from "./sendEmailOtp";

export interface InvoiceEmailDetails {
  orderId?: number | string;
  invoiceDate?: string;
  dueDate?: string;
  itemName?: string;
  itemQty?: string | number;
  itemAmount?: string | number;
  subtotal?: string | number;
  taxRate?: string | number;
  taxAmount?: string | number;
}

const CONFIRMED_PAYMENT_STATUSES = new Set(["SUCCESS", "PAID", "COMPLETED"]);

const formatInrNumber = (val: string | number): string => {
  const num = typeof val === "number" ? val : parseFloat(String(val).replace(/[^0-9.-]/g, "")) || 0;
  return num.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

export const isPaymentConfirmed = (status?: string | null): boolean => {
  return CONFIRMED_PAYMENT_STATUSES.has(String(status || "").trim().toUpperCase());
};

export const sendInvoiceEmail = async (
  email: string,
  filePath: string,
  invoiceNo: string,
  customerName: string = "Valued Customer",
  totalAmount: string | number = "0.00",
  invoiceUrl?: string,
  details?: InvoiceEmailDetails
) => {
  const formattedTotal = formatInrNumber(totalAmount);
  const now = new Date();
  const due = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  const defaultDate = now.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  const defaultDue = due.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });

  const resolvedInvoiceUrl = invoiceUrl || getPublicInvoicePdfUrl(details?.orderId ?? invoiceNo, invoiceNo);
  const html = TemplateRenderer.renderTemplate("invoice-receipt", {
    invoice_id: invoiceNo,
    invoice_date: details?.invoiceDate || defaultDate,
    due_date: details?.dueDate || defaultDue,
    customer_name: customerName,
    customer_email: email,
    item_1_name: details?.itemName || `Order #${invoiceNo}`,
    item_1_qty: String(details?.itemQty ?? 1),
    item_1_amount: details?.itemAmount !== undefined ? formatInrNumber(details.itemAmount) : formattedTotal,
    subtotal: details?.subtotal !== undefined ? formatInrNumber(details.subtotal) : formattedTotal,
    tax_rate: String(details?.taxRate ?? 0),
    tax_amount: details?.taxAmount !== undefined ? formatInrNumber(details.taxAmount) : "0.00",
    total_amount: formattedTotal,
    invoice_url: resolvedInvoiceUrl,
  });

  // Fire and forget sending with retry logic
  EmailProvider.sendWithRetry({
    to: email,
    subject: `Invoice #${invoiceNo} — SVK MART`,
    html,
    attachments: [
      {
        filename: `${invoiceNo}.pdf`,
        path: filePath,
      },
    ],
  }).catch((err) => console.error("[Facade] Background invoice email error:", err.message));
};

/**
 * Generates the SVK MART Tax Invoice PDF and dispatches both the Invoice
 * Receipt email (with PDF attachment + signed download URL) and Order
 * Confirmation email ONLY when the order & payment are confirmed.
 */
export const dispatchConfirmedOrderInvoice = async (
  orderId: number,
  fallback?: { email?: string; name?: string; phone?: string; company?: any }
): Promise<{ sent: boolean; reason?: string; filePath?: string }> => {
  const orderRepo = dataSource.getRepository(Order);
  const fullOrder = await orderRepo.findOne({
    where: { id: orderId },
    relations: {
      user: true,
      items: {
        product: true,
      },
    },
  });

  if (!fullOrder) {
    return { sent: false, reason: "Order not found" };
  }

  if (!isPaymentConfirmed(fullOrder.payment_status)) {
    return { sent: false, reason: `Payment status is ${fullOrder.payment_status || "PENDING"} — invoice deferred until confirmed` };
  }

  let company: any = fallback?.company || null;
  if (!company && fullOrder.company_id) {
    try {
      company = await dataSource.getRepository(Register).findOne({ where: { id: fullOrder.company_id } });
    } catch {
      company = null;
    }
  }

  let customerEmail = fullOrder.user?.email || fallback?.email || "";
  let customerName = fullOrder.user?.name || fallback?.name || "";
  let customerPhone =
    (fullOrder.user as any)?.mobilenumber ||
    (fullOrder.user as any)?.phone ||
    fallback?.phone ||
    "N/A";

  if ((!customerEmail || !customerName) && fullOrder.user_id) {
    try {
      const customerObj = await dataSource.getRepository(User).findOne({
        where: { id: fullOrder.user_id },
        select: { email: true, name: true, mobilenumber: true },
      });
      if (customerObj) {
        customerEmail = customerEmail || customerObj.email || "";
        customerName = customerName || customerObj.name || "";
        customerPhone = customerPhone !== "N/A" ? customerPhone : customerObj.mobilenumber || "N/A";
      }
    } catch {
      // keep resolved fallbacks
    }
  }

  const resolvedCustomerName =
    customerName.trim() || (customerEmail ? customerEmail.split("@")[0] : "Valued Customer");
  const safeInvoiceNo = (fullOrder.invoice_no || `INV-${fullOrder.id}`).trim();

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

  if (!customerEmail) {
    return { sent: false, reason: "No customer email available", filePath };
  }

  const invoiceDownloadUrl = getPublicInvoicePdfUrl(fullOrder.id, safeInvoiceNo);
  const orderItems = Array.isArray(fullOrder.items) ? fullOrder.items : [];
  const firstItem = orderItems[0];
  const firstItemName = firstItem?.product?.name
    ? orderItems.length > 1
      ? `${firstItem.product.name} (+${orderItems.length - 1} more)`
      : firstItem.product.name
    : `Order #${safeInvoiceNo}`;
  const totalQty = orderItems.reduce((sum, it) => sum + Number(it.quantity || 0), 0) || 1;
  const createdDate = fullOrder.created_at ? new Date(fullOrder.created_at) : new Date();
  const dueDate = new Date(createdDate.getTime() + 30 * 24 * 60 * 60 * 1000);
  const deliveryEst = new Date(createdDate.getTime() + 5 * 24 * 60 * 60 * 1000);
  const fmtDate = (d: Date) =>
    d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  const rawTotalNum = Number(fullOrder.total || 0);
  const rawSubtotalNum = Number(fullOrder.subtotal || rawTotalNum);
  const formattedOrderTotal = formatInrNumber(rawTotalNum);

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
      itemAmount: rawSubtotalNum,
      subtotal: rawSubtotalNum,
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

  return { sent: true, filePath };
};
