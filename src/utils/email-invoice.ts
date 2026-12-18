import { TemplateRenderer } from "./templateRenderer";
import { EmailProvider } from "../services/email.Provider";
import { getPublicInvoicePdfUrl } from "./sendEmailOtp";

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

const formatInrNumber = (val: string | number): string => {
  const num = typeof val === 'number' ? val : parseFloat(String(val).replace(/[^0-9.-]/g, '')) || 0;
  return num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

export const sendInvoiceEmail = async (
  email: string,
  filePath: string,
  invoiceNo: string,
  customerName: string = 'Valued Customer',
  totalAmount: string | number = '0.00',
  invoiceUrl?: string,
  details?: InvoiceEmailDetails
) => {
  const formattedTotal = formatInrNumber(totalAmount);
  const now = new Date();
  const due = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  const defaultDate = now.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  const defaultDue = due.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

  const resolvedInvoiceUrl = invoiceUrl || getPublicInvoicePdfUrl(details?.orderId ?? invoiceNo, invoiceNo);
  const html = TemplateRenderer.renderTemplate('invoice-receipt', {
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
      tax_amount: details?.taxAmount !== undefined ? formatInrNumber(details.taxAmount) : '0.00',
      total_amount: formattedTotal,
      invoice_url: resolvedInvoiceUrl
  });

  // Fire and forget sending with retry logic
  EmailProvider.sendWithRetry({
    to: email,
    subject: `Invoice #${invoiceNo} — SVK MART`,
    html: html,
    attachments: [
      {
        filename: `${invoiceNo}.pdf`,
        path: filePath,
      },
    ],
  }).catch(err => console.error("[Facade] Background invoice email error:", err.message));
};