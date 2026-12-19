import PDFDocument from "pdfkit";
import fs from "fs";
import path from "path";
import { generateQRBuffer } from "./qr";
import { getPublicInvoicePdfUrl } from "./sendEmailOtp";

// ─────────────────────────────────────────────────────────────────────────────
// TYPES
// ─────────────────────────────────────────────────────────────────────────────
export interface InvoiceOptions {
  theme?: string;
  title?: string;
  gst?: string;
  notes?: string;
  branch?: string;
  taxRate?: number;
  currency?: string;
}

interface ThemeColors {
  primary: string;
  secondary: string;
  accent: string;
  headerBg: string;
  rowAlt: string;
  textDark: string;
  textMid: string;
  textLight: string;
  pillPaid: { bg: string; fg: string };
  pillPending: { bg: string; fg: string };
  pillFailed: { bg: string; fg: string };
}

// ─────────────────────────────────────────────────────────────────────────────
// THEME REGISTRY — each theme (besides the "aurora" fallback) now drives its
// own distinct PDF layout below, not just a colour swap of a shared one.
// ─────────────────────────────────────────────────────────────────────────────
const THEMES: Record<string, ThemeColors> = {
  aurora: {
    primary: "#0B0E17",
    secondary: "#1B2336",
    accent: "#D4AF37",
    headerBg: "#FAF8F3",
    rowAlt: "#F7F4EC",
    textDark: "#0F172A",
    textMid: "#8A6314",
    textLight: "#64748B",
    pillPaid: { bg: "#D1FAE5", fg: "#065F46" },
    pillPending: { bg: "#FEF3C7", fg: "#92400E" },
    pillFailed: { bg: "#FEE2E2", fg: "#991B1B" },
  },
  corporate: {
    primary: "#1e3a8a",
    secondary: "#2563eb",
    accent: "#0ea5e9",
    headerBg: "#eff6ff",
    rowAlt: "#f0f9ff",
    textDark: "#0f172a",
    textMid: "#1d4ed8",
    textLight: "#64748b",
    pillPaid: { bg: "#d1fae5", fg: "#065f46" },
    pillPending: { bg: "#fef3c7", fg: "#92400e" },
    pillFailed: { bg: "#fee2e2", fg: "#991b1b" },
  },
  obsidian: {
    primary: "#1c1917",
    secondary: "#b45309",
    accent: "#d97706",
    headerBg: "#fffbeb",
    rowAlt: "#fefce8",
    textDark: "#111827",
    textMid: "#92400e",
    textLight: "#6b7280",
    pillPaid: { bg: "#d1fae5", fg: "#065f46" },
    pillPending: { bg: "#fef3c7", fg: "#92400e" },
    pillFailed: { bg: "#fee2e2", fg: "#991b1b" },
  },
  green: {
    primary: "#064e3b",
    secondary: "#059669",
    accent: "#34d399",
    headerBg: "#ecfdf5",
    rowAlt: "#f0fdf4",
    textDark: "#022c22",
    textMid: "#065f46",
    textLight: "#6b7280",
    pillPaid: { bg: "#d1fae5", fg: "#065f46" },
    pillPending: { bg: "#fef3c7", fg: "#92400e" },
    pillFailed: { bg: "#fee2e2", fg: "#991b1b" },
  },
  classic: {
    primary: "#1e293b",
    secondary: "#334155",
    accent: "#64748b",
    headerBg: "#f1f5f9",
    rowAlt: "#f8fafc",
    textDark: "#0f172a",
    textMid: "#334155",
    textLight: "#6b7280",
    pillPaid: { bg: "#d1fae5", fg: "#065f46" },
    pillPending: { bg: "#fef3c7", fg: "#92400e" },
    pillFailed: { bg: "#fee2e2", fg: "#991b1b" },
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// PREMIUM PALETTE — the "premium" theme gets a fully redesigned letterhead
// layout (see drawing code below), not just a colour swap of the standard one.
// ─────────────────────────────────────────────────────────────────────────────
const PREMIUM = {
  ivory: "#fffdf6",
  cream: "#f8f2df",
  ink: "#14110f",
  gold: "#b8902c",
  goldLight: "#d9b65a",
  hair: "#e7ddc0",
  textDark: "#221d12",
  textMid: "#5c4d24",
  textLight: "#8a7f68",
};

// ─────────────────────────────────────────────────────────────────────────────
// PAGE METRICS
// ─────────────────────────────────────────────────────────────────────────────
const PW = 595.28;   // A4 width pts
const PH = 841.89;   // A4 height pts
const ML = 42;       // margin left
const MR = 42;       // margin right
const MT = 40;       // margin top
const COL_W = PW - ML - MR;   // usable column width

function safePdfCurrency(raw?: string): string {
  if (!raw || raw.includes("₹") || /&#8377;/i.test(raw)) return "Rs.";
  // Keep only printable ASCII so standard Helvetica never renders fallback superscripts
  const ascii = raw.replace(/[^\x20-\x7E]/g, "").trim();
  return ascii || "Rs.";
}

function formatMoney(val: number): string {
  return Number(val || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function getSvkLogoBuffer(): Buffer | null {
  try {
    const p = path.join(__dirname, "../../email-templates/assets/icons/svk-mart-logo.png");
    if (fs.existsSync(p)) return fs.readFileSync(p);
  } catch {
    // ignore missing logo asset
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// HELPER: draw a filled rounded rectangle
// ─────────────────────────────────────────────────────────────────────────────
function roundedRect(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fillColor: string,
  strokeColor?: string,
  fillOpacity = 1
) {
  doc.save();
  doc.roundedRect(x, y, w, h, r);
  if (fillColor && fillColor !== "transparent") {
    doc.fillOpacity(fillOpacity);
    if (strokeColor) {
      doc.fillAndStroke(fillColor, strokeColor);
    } else {
      doc.fill(fillColor);
    }
  } else if (strokeColor) {
    doc.strokeColor(strokeColor).stroke();
  }
  doc.restore();
}

// ─────────────────────────────────────────────────────────────────────────────
// HELPER: border-only rounded rectangle (no fill)
// ─────────────────────────────────────────────────────────────────────────────
function strokeRect(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  color: string,
  lineWidth = 0.75
) {
  doc.save();
  doc.lineWidth(lineWidth).strokeColor(color);
  doc.roundedRect(x, y, w, h, r).stroke();
  doc.restore();
}

// ─────────────────────────────────────────────────────────────────────────────
// HELPER: horizontal rule
// ─────────────────────────────────────────────────────────────────────────────
function hRule(doc: PDFKit.PDFDocument, y: number, color: string, dashed = false, x1 = ML, x2 = PW - MR) {
  doc.save();
  if (dashed) doc.dash(3, { space: 3 });
  doc.strokeColor(color).lineWidth(0.5).moveTo(x1, y).lineTo(x2, y).stroke();
  doc.restore();
}

// ─────────────────────────────────────────────────────────────────────────────
// HELPER: vertical rule
// ─────────────────────────────────────────────────────────────────────────────
function vRule(doc: PDFKit.PDFDocument, x: number, y1: number, y2: number, color: string, lineWidth = 0.6) {
  doc.save();
  doc.strokeColor(color).lineWidth(lineWidth).moveTo(x, y1).lineTo(x, y2).stroke();
  doc.restore();
}

// ─────────────────────────────────────────────────────────────────────────────
// HELPER: status pill
// ─────────────────────────────────────────────────────────────────────────────
function drawStatusPill(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  text: string,
  bgColor: string,
  textColor: string,
  width = 72
) {
  const pw = width, ph = 16, pr = 8;
  roundedRect(doc, x, y, pw, ph, pr, bgColor);
  doc
    .fillColor(textColor)
    .font("Helvetica-Bold")
    .fontSize(7.5)
    .text(text, x, y + 4, { width: pw, align: "center" });
}

// ─────────────────────────────────────────────────────────────────────────────
// MAIN EXPORT
// ─────────────────────────────────────────────────────────────────────────────
export const generateInvoicePDF = async (
  order: any,
  company: any = {},
  options: InvoiceOptions = {}
): Promise<string> => {

  company = company || {};
  order = order || {};
  options = options || {};

  // ── RESOLVE OPTIONS ──────────────────────────────────────────────────────
  const themeId   = options.theme     || "aurora";
  const t         = THEMES[themeId] || THEMES.aurora;
  const title     = (options.title    || "TAX INVOICE").toUpperCase();
  const gst       = options.gst       || company.gst_number || company.gstin || "N/A";
  const notes     = options.notes     || "Thank you for choosing SVK MART!";
  const branch    = options.branch    || "Main Branch";
  const currency  = safePdfCurrency(options.currency);

  // ── DERIVED DATA ──────────────────────────────────────────────────────────
  const rawInvoiceNo = (order.invoice_no || `INV-${order.id || Date.now()}`).trim();
  const invoiceNo    = rawInvoiceNo || "INV-001";
  const safeFileName = invoiceNo.replace(/[/\\?%*:|"<>]/g, '-');

  const createdAt   = order.created_at
    ? new Date(order.created_at).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })
    : new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  const dueDate     = new Date(order.created_at || Date.now());
  dueDate.setDate(dueDate.getDate() + 30);
  const dueDateStr  = dueDate.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });

  const companyName  = company.name      || "SVK MART";
  const companyEmail = company.email     || "support@svkdthworld.shop";
  const companyPhone = company.mobilenumber || company.phone || "N/A";
  const companyAddr  = company.address   || "Registered Office";
  const companyId    = company.company_id || company.id || "01";

  const customerEmail = order.user?.email || order.customer_email || "N/A";
  const rawCustName   = order.user?.name || order.customer_name || "";
  const customerName  = rawCustName.trim() || (customerEmail !== "N/A" ? customerEmail.split("@")[0] : "Valued Customer");
  const customerPhone = order.user?.mobilenumber || order.user?.phone || order.customer_phone || "N/A";

  const statusStr    = (order.payment_status || "PENDING").toUpperCase();
  const payMethod    = (order.payment_method   || "UPI").toUpperCase();
  const txnId        = order.transaction_id    || "N/A";

  const items: any[] = Array.isArray(order.items) ? order.items : [];
  const itemsSum     = items.reduce((acc, it) => acc + (Number(it.price) || 0) * (Number(it.quantity) || 1), 0);
  const subtotal     = Number(order.subtotal)  || itemsSum;
  const discount     = Number(order.discount)  || 0;
  const taxBase      = Math.max(0, subtotal - discount);
  const rawOrderTot  = Number(order.total)     || 0;

  let taxRate = 0;
  let taxAmount = 0;
  if (options.taxRate !== undefined) {
    taxRate = Math.max(0, Number(options.taxRate) || 0);
    taxAmount = taxBase * (taxRate / 100);
  } else if (rawOrderTot > taxBase + 0.01 && taxBase > 0) {
    taxAmount = rawOrderTot - taxBase;
    taxRate = Math.round((taxAmount / taxBase) * 10000) / 100;
  }
  const grandTotal = rawOrderTot > 0 && Math.abs(rawOrderTot - (taxBase + taxAmount)) < 1
    ? rawOrderTot
    : Math.max(0, taxBase + taxAmount);

  // ── STATUS PILL COLORS ───────────────────────────────────────────────────
  let pillColors = t.pillPending;
  if (["PAID", "COMPLETED", "SUCCESS"].includes(statusStr)) pillColors = t.pillPaid;
  if (["FAILED", "DECLINED", "REJECTED"].includes(statusStr))  pillColors = t.pillFailed;

  // ── QR CODE (PNG Buffer — encodes signed public verification/PDF URL) ────
  let qrBuf: Buffer;
  try {
    const qrPayload =
      order.id !== undefined && order.id !== null && String(order.id).trim() !== ""
        ? getPublicInvoicePdfUrl(order.id, invoiceNo)
        : JSON.stringify({
            inv: invoiceNo,
            co: companyName,
            tot: grandTotal.toFixed(2),
            st: statusStr,
          });
    qrBuf = await generateQRBuffer(qrPayload);
  } catch (qrErr) {
    console.warn("[generateInvoicePDF] QR generation fallback:", qrErr);
    qrBuf = await generateQRBuffer(`INVOICE:${invoiceNo}|AMOUNT:${grandTotal.toFixed(2)}`);
  }

  // ── FILE PATH ─────────────────────────────────────────────────────────────
  const invoiceDir = path.join(__dirname, "../../uploads/invoices");
  if (!fs.existsSync(invoiceDir)) fs.mkdirSync(invoiceDir, { recursive: true });
  const filePath = path.join(invoiceDir, `${safeFileName}.pdf`);

  // ── CREATE DOCUMENT ───────────────────────────────────────────────────────
  const doc = new PDFDocument({
    margin: 0,
    size: "A4",
    info: {
      Title:    `Invoice ${invoiceNo}`,
      Author:   companyName,
      Subject:  "Tax Invoice",
      Keywords: "invoice, svk mart, commerce",
    },
  });

  const ws = fs.createWriteStream(filePath);
  doc.pipe(ws);

  switch (themeId) {

    // ════════════════════════════════════════════════════════════════════
    // PREMIUM ELITE — letterhead style: no colour-filled bands, thin gold
    // rules/borders, serif typography.
    // ════════════════════════════════════════════════════════════════════
    case "premium": {
      const ink    = PREMIUM.ink;
      const gold   = PREMIUM.gold;
      const goldL  = PREMIUM.goldLight;
      const cream  = PREMIUM.cream;
      const hair   = PREMIUM.hair;
      const tDark  = PREMIUM.textDark;
      const tMid   = PREMIUM.textMid;
      const tLight = PREMIUM.textLight;

      const paintPageBase = () => {
        doc.rect(0, 0, PW, PH).fill(PREMIUM.ivory);
        doc.rect(0, 0, PW, 3).fill(gold);
        doc.rect(0, 4, PW, 1).fill(goldL);
      };
      paintPageBase();

      let Y = MT + 6;

      // ── LETTERHEAD ──
      doc.fillColor(ink).font("Times-Bold").fontSize(23).text(companyName, ML, Y, { characterSpacing: 0.3 });
      doc.fillColor(tLight).font("Times-Roman").fontSize(8.5)
        .text(`GSTIN ${gst}  ·  ${companyEmail}  ·  ${companyPhone}`, ML, Y + 27);

      const boxW = 168, boxH = 58;
      const boxX = PW - MR - boxW, boxY = Y - 4;
      strokeRect(doc, boxX, boxY, boxW, boxH, 3, gold, 0.9);
      doc.fillColor(gold).font("Helvetica-Bold").fontSize(7.5)
        .text(title, boxX, boxY + 8, { width: boxW, align: "center", characterSpacing: 2 });
      doc.fillColor(ink).font("Times-Bold").fontSize(14)
        .text(invoiceNo, boxX, boxY + 20, { width: boxW, align: "center" });
      doc.fillColor(tLight).font("Helvetica").fontSize(7.5)
        .text(`Issued ${createdAt}   ·   Due ${dueDateStr}`, boxX, boxY + 40, { width: boxW, align: "center" });

      Y += 58;
      hRule(doc, Y, hair);
      Y += 6;
      hRule(doc, Y, gold);
      Y += 18;

      // ── PARTIES (2-col, divided by vertical hairline) ──
      const halfW  = (COL_W - 30) / 2;
      const leftX  = ML;
      const rightX = ML + halfW + 30;

      doc.fillColor(gold).font("Helvetica-Bold").fontSize(7.5).text("BILLED FROM", leftX, Y, { characterSpacing: 1.4 });
      doc.fillColor(gold).font("Helvetica-Bold").fontSize(7.5).text("BILLED TO", rightX, Y, { characterSpacing: 1.4 });
      Y += 14;

      doc.fillColor(tDark).font("Times-Bold").fontSize(11).text(companyName, leftX, Y, { width: halfW });
      doc.fillColor(tDark).font("Times-Bold").fontSize(11).text(customerName, rightX, Y, { width: halfW });
      Y += 15;

      doc.fillColor(tMid).font("Times-Roman").fontSize(8.5)
        .text(`${companyAddr}`, leftX, Y, { width: halfW, lineGap: 1.5 })
        .text(`Branch: ${branch}  ·  BR-${companyId}`, leftX, Y + 22, { width: halfW });
      doc.fillColor(tMid).font("Times-Roman").fontSize(8.5)
        .text(customerEmail, rightX, Y, { width: halfW })
        .text(customerPhone, rightX, Y + 12, { width: halfW });

      vRule(doc, ML + halfW + 15, Y - 20, Y + 40, hair);

      Y += 50;

      // ── META STRIP (3 bordered cells, no fill) ──
      const cellW = (COL_W - 16) / 3;
      const cellY = Y;
      const cellH = 34;
      const cells: [string, string, string][] = [
        ["PAYMENT METHOD", payMethod, tDark],
        ["TRANSACTION ID", txnId, tDark],
        ["STATUS", statusStr, pillColors.fg],
      ];
      cells.forEach(([label, value, color], idx) => {
        const cx = ML + idx * (cellW + 8);
        strokeRect(doc, cx, cellY, cellW, cellH, 3, hair, 0.7);
        doc.fillColor(tLight).font("Helvetica-Bold").fontSize(6.5).text(label, cx + 8, cellY + 7, { characterSpacing: 0.8 });
        doc.fillColor(color).font("Helvetica-Bold").fontSize(9).text(value, cx + 8, cellY + 18, { width: cellW - 16, height: 11, ellipsis: true });
      });

      Y += cellH + 20;

      // ── ITEMS TABLE (double gold/hairline rule instead of a filled header) ──
      const TBL_NUM = 24, TBL_DESC = 205, TBL_QTY = 40, TBL_UNIT = 78, TBL_TAX = 58, TBL_AMT = 82, SEP = 6;
      const TBL_W = TBL_NUM + SEP + TBL_DESC + SEP + TBL_QTY + SEP + TBL_UNIT + SEP + TBL_TAX + SEP + TBL_AMT;

      const premiumTableHeader = (yy: number) => {
        doc.save().strokeColor(gold).lineWidth(1.1).moveTo(ML, yy).lineTo(ML + TBL_W, yy).stroke().restore();
        let tx = ML;
        doc.fillColor(ink).font("Helvetica-Bold").fontSize(7.5);
        doc.text("#", tx, yy + 6, { width: TBL_NUM, align: "center" }); tx += TBL_NUM + SEP;
        doc.text("ITEM / DESCRIPTION", tx, yy + 6, { width: TBL_DESC }); tx += TBL_DESC + SEP;
        doc.text("QTY", tx, yy + 6, { width: TBL_QTY, align: "center" }); tx += TBL_QTY + SEP;
        doc.text(`UNIT (${currency})`, tx, yy + 6, { width: TBL_UNIT, align: "right" }); tx += TBL_UNIT + SEP;
        doc.text(`TAX (${taxRate}%)`, tx, yy + 6, { width: TBL_TAX, align: "right" }); tx += TBL_TAX + SEP;
        doc.text(`AMOUNT (${currency})`, tx, yy + 6, { width: TBL_AMT, align: "right" });
        doc.save().strokeColor(hair).lineWidth(0.6).moveTo(ML, yy + 22).lineTo(ML + TBL_W, yy + 22).stroke().restore();
      };

      premiumTableHeader(Y);
      Y += 26;

      items.forEach((item: any, idx: number) => {
        const rowH = 24;

        if (Y + rowH + 150 > PH - 30) {
          doc.addPage();
          paintPageBase();
          Y = 36;
          premiumTableHeader(Y);
          Y += 26;
        }

        if (idx % 2 !== 0) doc.rect(ML, Y, TBL_W, rowH).fill(cream);

        const pName   = item.product?.name || `Product #${item.product_id}`;
        const qty     = Number(item.quantity) || 1;
        const price   = Number(item.price)    || 0;
        const itemTax = price * qty * (taxRate / 100);
        const amt     = price * qty;

        let rx = ML;
        doc.fillColor(tLight).font("Helvetica").fontSize(8).text(String(idx + 1), rx, Y + 7, { width: TBL_NUM, align: "center" }); rx += TBL_NUM + SEP;
        doc.fillColor(tDark).font("Times-Bold").fontSize(9).text(pName, rx, Y + 6, { width: TBL_DESC, height: 11, ellipsis: true }); rx += TBL_DESC + SEP;
        doc.fillColor(tMid).font("Helvetica").fontSize(8).text(String(qty), rx, Y + 7, { width: TBL_QTY, align: "center" }); rx += TBL_QTY + SEP;
        doc.fillColor(tDark).font("Helvetica").fontSize(8).text(price.toFixed(2), rx, Y + 7, { width: TBL_UNIT, align: "right" }); rx += TBL_UNIT + SEP;
        doc.fillColor(tLight).text(itemTax.toFixed(2), rx, Y + 7, { width: TBL_TAX, align: "right" }); rx += TBL_TAX + SEP;
        doc.fillColor(ink).font("Times-Bold").fontSize(9).text(amt.toFixed(2), rx, Y + 7, { width: TBL_AMT, align: "right" });

        hRule(doc, Y + rowH, hair);
        Y += rowH;
      });

      Y += 18;

      // ── NOTES (quote-styled) + TOTALS (bordered, no fill) + QR ──
      if (Y + 160 > PH - 30) {
        doc.addPage();
        paintPageBase();
        Y = 36;
      }

      const QR_SIZE  = 92;
      const TOTALS_W = 170;
      const NOTES_W  = 220;
      const QR_X     = PW - MR - QR_SIZE;
      const TOTALS_X = QR_X - TOTALS_W - 20;

      doc.fillColor(goldL).font("Times-BoldItalic").fontSize(30).text('"', ML - 4, Y - 10);
      doc.fillColor(tMid).font("Times-Italic").fontSize(8.5).text(notes, ML + 14, Y + 6, { width: NOTES_W, lineGap: 2.5 });
      const sigY = Y + 74;
      hRule(doc, sigY, hair, false, ML, ML + 150);
      doc.fillColor(tLight).font("Helvetica").fontSize(7).text("AUTHORISED SIGNATORY", ML, sigY + 5, { characterSpacing: 1 });
      doc.fillColor(tDark).font("Times-Bold").fontSize(8.5).text(companyName, ML, sigY + 15);

      let ty = Y;
      const pRow = (label: string, value: string, ry: number) => {
        doc.fillColor(tLight).font("Helvetica").fontSize(8.5).text(label, TOTALS_X, ry, { width: TOTALS_W * 0.55 });
        doc.fillColor(tDark).font("Helvetica").fontSize(8.5).text(value, TOTALS_X + TOTALS_W * 0.4, ry, { width: TOTALS_W * 0.6, align: "right" });
      };
      pRow("Subtotal",           `${currency} ${subtotal.toFixed(2)}`,  ty); ty += 16;
      pRow("Discount",           `- ${currency} ${discount.toFixed(2)}`, ty); ty += 16;
      pRow(`Tax @ ${taxRate}%`,  `${currency} ${taxAmount.toFixed(2)}`, ty); ty += 16;

      hRule(doc, ty + 2, gold, false, TOTALS_X, TOTALS_X + TOTALS_W);
      ty += 10;

      strokeRect(doc, TOTALS_X, ty, TOTALS_W, 32, 3, gold, 1.1);
      doc.fillColor(ink).font("Times-Bold").fontSize(9).text("GRAND TOTAL", TOTALS_X + 10, ty + 10, { width: TOTALS_W * 0.5 });
      doc.fillColor(ink).font("Times-Bold").fontSize(11).text(`${currency} ${grandTotal.toFixed(2)}`, TOTALS_X + TOTALS_W * 0.4, ty + 9, { width: TOTALS_W * 0.6 - 10, align: "right" });

      strokeRect(doc, QR_X - 3, Y - 3, QR_SIZE + 6, QR_SIZE + 6, 4, gold, 1);
      doc.image(qrBuf, QR_X, Y, { width: QR_SIZE, height: QR_SIZE });
      doc.fillColor(tLight).font("Helvetica").fontSize(6.5).text("Scan to verify", QR_X, Y + QR_SIZE + 8, { width: QR_SIZE, align: "center" });

      Y += 140;

      // ── FOOTER (double gold/hairline rule, centred small caps) ──
      if (Y + 40 > PH - 30) {
        doc.addPage();
        paintPageBase();
      }
      const footY = PH - 34;
      hRule(doc, footY, gold, false, ML, PW - MR);
      hRule(doc, footY + 3, hair, false, ML, PW - MR);
      doc.fillColor(tMid).font("Helvetica-Bold").fontSize(7.5)
        .text(`${companyName}   ·   GSTIN ${gst}`, 0, footY + 10, { width: PW, align: "center", characterSpacing: 0.5 });
      doc.fillColor(tLight).font("Helvetica").fontSize(6.5)
        .text(`Invoice ${invoiceNo}   ·   Generated by SVK MART`, 0, footY + 22, { width: PW, align: "center" });

      break;
    }

    // ════════════════════════════════════════════════════════════════════
    // CORPORATE NAVY — bank-statement ledger: two-tier banner, boxed party
    // cells, vertical column dividers in the table, a boxed statement total.
    // ════════════════════════════════════════════════════════════════════
    case "corporate": {
      // ── TWO-TIER BAND ──
      doc.rect(0, 0, PW, 62).fill(t.primary);
      doc.rect(0, 62, PW, 30).fill(t.secondary);

      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(15).text(companyName, ML, 22);
      const ribbonW = 110, ribbonH = 22;
      strokeRect(doc, PW - MR - ribbonW, 20, ribbonW, ribbonH, 3, t.accent, 1.2);
      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(9)
        .text(title, PW - MR - ribbonW, 27, { width: ribbonW, align: "center", characterSpacing: 1.5 });

      const subCellW = COL_W / 4;
      const subCells: [string, string][] = [
        ["INVOICE NO.", invoiceNo],
        ["ISSUE DATE", createdAt],
        ["BRANCH", branch],
        ["GSTIN", gst],
      ];
      subCells.forEach(([label, value], idx) => {
        const cx = ML + idx * subCellW;
        doc.fillColor("#DBEAFE").font("Helvetica-Bold").fontSize(6.5).text(label, cx, 68, { characterSpacing: 0.8 });
        doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(9).text(value, cx, 78, { width: subCellW - 8, height: 11, ellipsis: true });
        if (idx > 0) vRule(doc, cx - 4, 66, 88, "#60A5FA");
      });

      let Y = 108;

      // ── PARTIES (3 bordered boxes with a coloured tab) ──
      const colGap = 12;
      const colW3 = (COL_W - colGap * 2) / 3;
      const partyData: [string, string, string[]][] = [
        ["BILL FROM", companyName, [companyAddr, companyEmail]],
        ["BILL TO", customerName, [customerEmail, customerPhone]],
        ["PAYMENT", payMethod, [`TXN: ${txnId}`]],
      ];
      partyData.forEach(([tab, name, lines], idx) => {
        const cx = ML + idx * (colW3 + colGap);
        const boxH = 62;
        strokeRect(doc, cx, Y, colW3, boxH, 4, t.primary + "55", 0.8);
        doc.rect(cx, Y, colW3, 16).fill(t.primary);
        doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(7).text(tab, cx + 8, Y + 5, { characterSpacing: 1 });
        doc.fillColor(t.textDark).font("Helvetica-Bold").fontSize(9).text(name, cx + 8, Y + 21, { width: colW3 - 16 });
        doc.fillColor(t.textLight).font("Helvetica").fontSize(7.5).text(lines.join("  ·  "), cx + 8, Y + 33, { width: colW3 - 16, lineGap: 1.5 });
        if (idx === 2) drawStatusPill(doc, cx + 8, Y + boxH - 20, statusStr, pillColors.bg, pillColors.fg, 60);
      });

      Y += 62 + 18;

      // ── ITEMS TABLE (vertical column dividers, boxed) ──
      const TBL_NUM = 26, TBL_DESC = 190, TBL_QTY = 40, TBL_UNIT = 80, TBL_TAX = 60, TBL_AMT = 80, SEP = 0;
      const cols = [TBL_NUM, TBL_DESC, TBL_QTY, TBL_UNIT, TBL_TAX, TBL_AMT];
      const TBL_W = cols.reduce((a, b) => a + b, 0);
      const colX: number[] = [];
      { let acc = ML; for (const w of cols) { colX.push(acc); acc += w; } }

      const drawCorpHeader = (yy: number) => {
        doc.rect(ML, yy, TBL_W, 20).fill(t.primary);
        doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(7.5);
        doc.text("#", colX[0] + 4, yy + 6, { width: TBL_NUM - 4, align: "center" });
        doc.text("DESCRIPTION", colX[1] + 4, yy + 6, { width: TBL_DESC - 4 });
        doc.text("QTY", colX[2] + 4, yy + 6, { width: TBL_QTY - 4, align: "center" });
        doc.text(`UNIT (${currency})`, colX[3] + 4, yy + 6, { width: TBL_UNIT - 4, align: "right" });
        doc.text(`TAX (${taxRate}%)`, colX[4] + 4, yy + 6, { width: TBL_TAX - 4, align: "right" });
        doc.text(`AMOUNT (${currency})`, colX[5] + 4, yy + 6, { width: TBL_AMT - 4, align: "right" });
      };
      drawCorpHeader(Y);
      Y += 20;
      const tableTop = Y - 20;

      items.forEach((item: any, idx: number) => {
        const rowH = 22;
        if (Y + rowH + 130 > PH - 28) {
          doc.addPage();
          Y = 36;
          drawCorpHeader(Y);
          Y += 20;
        }
        const rowBg = idx % 2 === 0 ? "#ffffff" : t.rowAlt;
        doc.rect(ML, Y, TBL_W, rowH).fill(rowBg);

        const pName   = item.product?.name || `Product #${item.product_id}`;
        const qty     = Number(item.quantity) || 1;
        const price   = Number(item.price)    || 0;
        const itemTax = price * qty * (taxRate / 100);
        const amt     = price * qty;

        doc.fillColor(t.textLight).font("Helvetica").fontSize(8).text(String(idx + 1), colX[0] + 4, Y + 7, { width: TBL_NUM - 4, align: "center" });
        doc.fillColor(t.textDark).font("Helvetica-Bold").fontSize(8).text(pName, colX[1] + 4, Y + 7, { width: TBL_DESC - 8, height: 10, ellipsis: true });
        doc.fillColor(t.textDark).font("Helvetica").text(String(qty), colX[2] + 4, Y + 7, { width: TBL_QTY - 4, align: "center" });
        doc.text(price.toFixed(2), colX[3] + 4, Y + 7, { width: TBL_UNIT - 8, align: "right" });
        doc.fillColor(t.textLight).text(itemTax.toFixed(2), colX[4] + 4, Y + 7, { width: TBL_TAX - 8, align: "right" });
        doc.fillColor(t.textDark).font("Helvetica-Bold").text(amt.toFixed(2), colX[5] + 4, Y + 7, { width: TBL_AMT - 8, align: "right" });

        hRule(doc, Y + rowH, "#e5e7eb", false, ML, ML + TBL_W);
        Y += rowH;
      });

      // Table border + vertical dividers
      strokeRect(doc, ML, tableTop, TBL_W, Y - tableTop, 0, t.primary + "55", 1);
      for (let i = 1; i < colX.length; i++) vRule(doc, colX[i], tableTop, Y, "#E2E8F0");

      Y += 16;

      // ── NOTES + BOXED STATEMENT TOTALS + QR ──
      if (Y + 150 > PH - 28) { doc.addPage(); Y = 36; }

      const TOTALS_X = ML + 210, TOTALS_W = 170;
      const QR_SIZE = 86, QR_X = TOTALS_X + TOTALS_W + 18;

      strokeRect(doc, ML, Y, 195, 100, 4, t.primary + "33", 0.8);
      doc.fillColor(t.primary).font("Helvetica-Bold").fontSize(7.5).text("TERMS & NOTES", ML + 10, Y + 10, { characterSpacing: 0.8 });
      doc.fillColor(t.textLight).font("Helvetica").fontSize(7.5).text(notes, ML + 10, Y + 22, { width: 175, lineGap: 2 });
      hRule(doc, Y + 78, "#d1d5db", false, ML + 10, ML + 150);
      doc.fillColor(t.textLight).font("Helvetica").fontSize(7).text("Authorised Signatory", ML + 10, Y + 82, { width: 140 });

      strokeRect(doc, TOTALS_X, Y, TOTALS_W, 96, 4, t.primary + "55", 1);
      const trow = (label: string, value: string, ry: number) => {
        doc.fillColor(t.textLight).font("Helvetica").fontSize(8).text(label, TOTALS_X + 10, ry, { width: TOTALS_W / 2 - 10 });
        doc.fillColor(t.textDark).font("Helvetica").fontSize(8).text(value, TOTALS_X + TOTALS_W / 2, ry, { width: TOTALS_W / 2 - 10, align: "right" });
        hRule(doc, ry + 14, "#e5e7eb", false, TOTALS_X + 6, TOTALS_X + TOTALS_W - 6);
      };
      trow("Subtotal", `${currency} ${subtotal.toFixed(2)}`, Y + 10);
      trow("Discount", `- ${currency} ${discount.toFixed(2)}`, Y + 26);
      trow(`Tax @ ${taxRate}%`, `${currency} ${taxAmount.toFixed(2)}`, Y + 42);
      doc.rect(TOTALS_X, Y + 68, TOTALS_W, 28).fill(t.primary);
      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(10).text("GRAND TOTAL", TOTALS_X + 10, Y + 76, { width: TOTALS_W / 2 });
      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(10).text(`${currency} ${grandTotal.toFixed(2)}`, TOTALS_X + TOTALS_W / 2, Y + 76, { width: TOTALS_W / 2 - 10, align: "right" });

      strokeRect(doc, QR_X - 2, Y - 2, QR_SIZE + 4, QR_SIZE + 4, 0, t.primary);
      doc.image(qrBuf, QR_X, Y, { width: QR_SIZE, height: QR_SIZE });
      doc.fillColor(t.textLight).font("Helvetica").fontSize(6.5).text("Scan to verify", QR_X, Y + QR_SIZE + 6, { width: QR_SIZE, align: "center" });

      Y += 116;

      // ── 3-COLUMN FOOTER BAND ──
      if (Y + 40 > PH - 4) { doc.addPage(); Y = 36; }
      const footY = PH - 40;
      doc.rect(0, footY, PW, 40).fill(t.primary);
      const footCellW = COL_W / 3;
      const footData: [string, string][] = [
        ["COMPANY", companyName],
        ["CONTACT", companyEmail],
        ["GSTIN", gst],
      ];
      footData.forEach(([label, value], idx) => {
        const cx = ML + idx * footCellW;
        doc.fillColor("#93C5FD").font("Helvetica-Bold").fontSize(6.5).text(label, cx, footY + 10, { characterSpacing: 0.8 });
        doc.fillColor("#ffffff").font("Helvetica").fontSize(8).text(value, cx, footY + 20, { width: footCellW - 10 });
      });

      break;
    }

    // ════════════════════════════════════════════════════════════════════
    // LUXURY OBSIDIAN — centred boutique-receipt: single column, dotted
    // item leaders instead of a table, copper rules around the total.
    // ════════════════════════════════════════════════════════════════════
    case "obsidian": {
      const paintPage = () => doc.rect(0, 0, PW, PH).fill(t.primary);
      paintPage();

      const cx = PW / 2;
      let Y = 60;

      strokeRect(doc, cx - 27, Y, 54, 54, 27, t.accent, 1.2);
      doc.fillColor(t.accent).font("Helvetica-Bold").fontSize(22).text(companyName.charAt(0), cx - 27, Y + 14, { width: 54, align: "center" });
      Y += 68;

      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(16).text(companyName, 0, Y, { width: PW, align: "center", characterSpacing: 1 });
      Y += 20;
      doc.fillColor("#A8A29E").font("Helvetica").fontSize(8).text(`${gst}  ·  ${companyEmail}`, 0, Y, { width: PW, align: "center" });
      Y += 20;

      hRule(doc, Y, t.accent, false, cx - 45, cx + 45); Y += 16;
      doc.fillColor(t.accent).font("Helvetica-Bold").fontSize(9).text(title, 0, Y, { width: PW, align: "center", characterSpacing: 3 }); Y += 14;
      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(19).text(invoiceNo, 0, Y, { width: PW, align: "center" }); Y += 22;
      doc.fillColor("#A8A29E").font("Helvetica").fontSize(8).text(createdAt, 0, Y, { width: PW, align: "center" });
      Y += 22;

      doc.fillColor("#D6D3D1").font("Helvetica").fontSize(9)
        .text(`Prepared for ${customerName}`, 0, Y, { width: PW, align: "center" });
      Y += 12;
      doc.fillColor("#A8A29E").font("Helvetica").fontSize(8)
        .text(customerEmail, 0, Y, { width: PW, align: "center" });
      Y += 22;

      const listX = cx - 170, listW = 340;
      hRule(doc, Y, "#3F3A36", false, ML, PW - MR); Y += 14;

      items.forEach((item: any, idx: number) => {
        if (Y + 20 + 160 > PH - 30) { doc.addPage(); paintPage(); Y = 40; }
        const pName = item.product?.name || `Product #${item.product_id}`;
        const qty   = Number(item.quantity) || 1;
        const price = Number(item.price)    || 0;
        const amt   = price * qty;

        doc.fillColor("#E7E5E4").font("Helvetica").fontSize(9).text(`${pName}  × ${qty}`, listX, Y, { width: listW - 70 });
        doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(9).text(`${currency} ${amt.toFixed(2)}`, listX + listW - 70, Y, { width: 70, align: "right" });
        hRule(doc, Y + 12, "#292524", true, listX, listX + listW);
        Y += 20;
      });

      hRule(doc, Y, "#3F3A36", false, ML, PW - MR); Y += 14;

      const trow = (label: string, value: string) => {
        doc.fillColor("#A8A29E").font("Helvetica").fontSize(8.5).text(label, listX, Y, { width: listW / 2 });
        doc.fillColor("#F5F5F4").font("Helvetica-Bold").fontSize(8.5).text(value, listX + listW / 2, Y, { width: listW / 2, align: "right" });
        Y += 14;
      };
      trow("Subtotal", `${currency} ${subtotal.toFixed(2)}`);
      trow("Discount", `- ${currency} ${discount.toFixed(2)}`);
      trow(`Tax @ ${taxRate}%`, `${currency} ${taxAmount.toFixed(2)}`);

      Y += 4;
      hRule(doc, Y, t.accent, false, cx - 90, cx + 90); Y += 12;
      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(11).text("TOTAL DUE", listX, Y, { width: listW / 2, characterSpacing: 1 });
      doc.fillColor(t.accent).font("Helvetica-Bold").fontSize(15).text(`${currency} ${grandTotal.toFixed(2)}`, listX + listW / 2, Y - 2, { width: listW / 2, align: "right" });
      Y += 22;
      hRule(doc, Y, t.accent, false, cx - 90, cx + 90); Y += 18;

      drawStatusPill(doc, cx - 36, Y, statusStr, pillColors.bg, pillColors.fg, 72);
      doc.fillColor("#A8A29E").font("Helvetica").fontSize(7.5)
        .text(`${payMethod}  ·  TXN ${txnId}`, 0, Y + 22, { width: PW, align: "center" });
      Y += 46;

      const qrSize = 74;
      strokeRect(doc, cx - qrSize / 2 - 2, Y - 2, qrSize + 4, qrSize + 4, qrSize / 2 + 2, t.accent, 1);
      doc.image(qrBuf, cx - qrSize / 2, Y, { width: qrSize, height: qrSize });
      Y += qrSize + 14;

      doc.fillColor("#A8A29E").font("Helvetica-Oblique").fontSize(7.5)
        .text(notes, cx - 170, Y, { width: 340, align: "center", lineGap: 2 });
      Y += 30;

      doc.fillColor("#78716C").font("Helvetica").fontSize(6.5)
        .text(`Invoice ${invoiceNo}  ·  ${companyName}`, 0, PH - 30, { width: PW, align: "center", characterSpacing: 0.5 });

      break;
    }

    // ════════════════════════════════════════════════════════════════════
    // ECO EMERALD — soft rounded cards: chip meta row, party cards, each
    // line item its own card row, a rounded pill Grand Total.
    // ════════════════════════════════════════════════════════════════════
    case "green": {
      doc.rect(0, 0, PW, PH).fill(t.headerBg);

      let Y = 0;
      roundedRect(doc, 0, 0, PW, 92, 0, t.primary);
      doc.save().roundedRect(0, 92 - 20, PW, 20, 0).fill(t.headerBg).restore();
      // re-draw a clean rounded bottom edge for the hero band
      doc.save();
      doc.rect(0, 0, PW, 80).fill(t.primary);
      doc.restore();

      roundedRect(doc, ML, 22, 40, 40, 20, t.accent);
      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(16).text("♣", ML, 33, { width: 40, align: "center" });
      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(14).text(companyName, ML + 52, 28);
      doc.fillColor("#A7F3D0").font("Helvetica").fontSize(8).text(`${gst}  ·  ${companyEmail}`, ML + 52, 44);

      const pillW = 110;
      roundedRect(doc, PW - MR - pillW, 32, pillW, 24, 12, t.accent);
      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(9).text(title, PW - MR - pillW, 40, { width: pillW, align: "center", characterSpacing: 1 });

      Y = 100;

      // ── CHIP ROW ──
      const chipGap = 8;
      const chipW = (COL_W - chipGap * 3) / 4;
      const chipData: [string, string][] = [
        ["Invoice No.", invoiceNo],
        ["Branch", branch],
        ["Payment", payMethod],
        ["Status", statusStr],
      ];
      chipData.forEach(([label, value], idx) => {
        const cx = ML + idx * (chipW + chipGap);
        roundedRect(doc, cx, Y, chipW, 34, 10, "#ffffff");
        doc.fillColor(t.textLight).font("Helvetica-Bold").fontSize(6.5).text(label.toUpperCase(), cx + 8, Y + 6, { characterSpacing: 0.6 });
        if (idx === 3) {
          drawStatusPill(doc, cx + 8, Y + 15, value, pillColors.bg, pillColors.fg, chipW - 16);
        } else {
          doc.fillColor(t.textDark).font("Helvetica-Bold").fontSize(8.5).text(value, cx + 8, Y + 17, { width: chipW - 16, height: 10, ellipsis: true });
        }
      });
      Y += 48;

      // ── PARTY CARDS ──
      const cardGap = 12;
      const cardW = (COL_W - cardGap) / 2;
      roundedRect(doc, ML, Y, cardW, 54, 12, "#ffffff");
      doc.fillColor(t.primary).font("Helvetica-Bold").fontSize(7.5).text("FROM", ML + 12, Y + 10, { characterSpacing: 1 });
      doc.fillColor(t.textDark).font("Helvetica-Bold").fontSize(9.5).text(companyName, ML + 12, Y + 22, { width: cardW - 24 });
      doc.fillColor(t.textLight).font("Helvetica").fontSize(7.5).text(companyAddr, ML + 12, Y + 35, { width: cardW - 24 });

      const cardX2 = ML + cardW + cardGap;
      roundedRect(doc, cardX2, Y, cardW, 54, 12, "#ffffff");
      doc.fillColor(t.primary).font("Helvetica-Bold").fontSize(7.5).text("TO", cardX2 + 12, Y + 10, { characterSpacing: 1 });
      doc.fillColor(t.textDark).font("Helvetica-Bold").fontSize(9.5).text(customerName, cardX2 + 12, Y + 22, { width: cardW - 24 });
      doc.fillColor(t.textLight).font("Helvetica").fontSize(7.5).text(customerEmail, cardX2 + 12, Y + 35, { width: cardW - 24 });

      Y += 54 + 16;

      // ── ITEM CARDS ──
      items.forEach((item: any, idx: number) => {
        const rowH = 32;
        if (Y + rowH + 170 > PH - 24) { doc.addPage(); doc.rect(0, 0, PW, PH).fill(t.headerBg); Y = 36; }

        roundedRect(doc, ML, Y, COL_W, rowH, 10, "#ffffff");
        roundedRect(doc, ML + 10, Y + 6, 20, 20, 10, t.accent);
        doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(8).text(String(idx + 1), ML + 10, Y + 12, { width: 20, align: "center" });

        const pName   = item.product?.name || `Product #${item.product_id}`;
        const qty     = Number(item.quantity) || 1;
        const price   = Number(item.price)    || 0;
        const itemTax = price * qty * (taxRate / 100);
        const amt     = price * qty;

        doc.fillColor(t.textDark).font("Helvetica-Bold").fontSize(9).text(pName, ML + 40, Y + 6, { width: COL_W - 160, height: 11, ellipsis: true });
        doc.fillColor(t.textLight).font("Helvetica").fontSize(7.5)
          .text(`Qty ${qty} × ${currency}${price.toFixed(2)}  ·  Tax ${itemTax.toFixed(2)}`, ML + 40, Y + 18, { width: COL_W - 160 });
        doc.fillColor(t.textDark).font("Helvetica-Bold").fontSize(9.5).text(`${currency} ${amt.toFixed(2)}`, ML + COL_W - 100, Y + 12, { width: 90, align: "right" });

        Y += rowH + 8;
      });

      Y += 8;

      // ── NOTES CARD + QR ──
      if (Y + 150 > PH - 24) { doc.addPage(); doc.rect(0, 0, PW, PH).fill(t.headerBg); Y = 36; }

      const notesW = COL_W - 100;
      roundedRect(doc, ML, Y, notesW, 60, 12, "#ffffff");
      doc.fillColor(t.textLight).font("Helvetica").fontSize(8).text(notes, ML + 14, Y + 14, { width: notesW - 28, lineGap: 2 });

      const qrSize = 60, qrX = ML + notesW + 16;
      roundedRect(doc, qrX, Y, 84, 60, 12, "#ffffff");
      doc.image(qrBuf, qrX + 12, Y + 4, { width: qrSize, height: qrSize - 12 });
      doc.fillColor(t.textLight).font("Helvetica").fontSize(6.5).text("Scan to verify", qrX, Y + 50, { width: 84, align: "center" });

      Y += 76;

      // ── TOTALS CARD (rounded pill grand total) ──
      roundedRect(doc, ML, Y, COL_W, 96, 14, "#ffffff");
      const trow = (label: string, value: string, ry: number) => {
        doc.fillColor(t.textLight).font("Helvetica").fontSize(8.5).text(label, ML + 16, ry, { width: COL_W / 2 - 16 });
        doc.fillColor(t.textDark).font("Helvetica-Bold").fontSize(8.5).text(value, ML + COL_W / 2, ry, { width: COL_W / 2 - 16, align: "right" });
      };
      trow("Subtotal", `${currency} ${subtotal.toFixed(2)}`, Y + 12);
      trow("Discount", `- ${currency} ${discount.toFixed(2)}`, Y + 28);
      trow(`Tax @ ${taxRate}%`, `${currency} ${taxAmount.toFixed(2)}`, Y + 44);

      roundedRect(doc, ML + 12, Y + 62, COL_W - 24, 26, 13, t.primary);
      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(10).text("GRAND TOTAL", ML + 26, Y + 69, { width: COL_W / 2 });
      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(10).text(`${currency} ${grandTotal.toFixed(2)}`, ML + COL_W / 2, Y + 69, { width: COL_W / 2 - 26, align: "right" });

      Y += 112;

      if (Y + 24 > PH - 8) { doc.addPage(); doc.rect(0, 0, PW, PH).fill(t.headerBg); Y = 36; }
      doc.fillColor(t.textLight).font("Helvetica").fontSize(8)
        .text(`${companyName}  ·  Invoice ${invoiceNo}  ·  Printed responsibly`, 0, Y, { width: PW, align: "center" });

      break;
    }

    // ════════════════════════════════════════════════════════════════════
    // SLATE CLASSIC — ultra-minimal ledger: no fills, no rounded corners,
    // only hairline rules and dense typography.
    // ════════════════════════════════════════════════════════════════════
    case "classic": {
      doc.rect(0, 0, PW, PH).fill(t.headerBg);

      let Y = MT;
      doc.fillColor(t.textDark).font("Helvetica-Bold").fontSize(16).text(companyName, ML, Y);
      doc.fillColor(t.textLight).font("Helvetica").fontSize(8).text(`GSTIN ${gst}  ·  ${companyEmail}`, ML, Y + 20);

      const docBoxW = 180;
      doc.fillColor(t.textLight).font("Helvetica-Bold").fontSize(8).text(title, PW - MR - docBoxW, Y, { width: docBoxW, align: "right", characterSpacing: 1.5 });
      doc.fillColor(t.textDark).font("Helvetica-Bold").fontSize(13).text(invoiceNo, PW - MR - docBoxW, Y + 12, { width: docBoxW, align: "right" });
      doc.fillColor(t.textLight).font("Helvetica").fontSize(8).text(createdAt, PW - MR - docBoxW, Y + 27, { width: docBoxW, align: "right" });

      Y += 44;
      hRule(doc, Y, t.textDark, false, ML, PW - MR);
      Y += 16;

      const halfW = (COL_W - 30) / 2;
      doc.fillColor(t.textLight).font("Helvetica-Bold").fontSize(7).text("BILLED FROM", ML, Y, { characterSpacing: 1 });
      doc.fillColor(t.textLight).font("Helvetica-Bold").fontSize(7).text("BILLED TO", ML + halfW + 30, Y, { characterSpacing: 1, width: halfW, align: "right" });
      Y += 12;
      doc.fillColor(t.textDark).font("Helvetica-Bold").fontSize(9.5).text(companyName, ML, Y, { width: halfW });
      doc.fillColor(t.textDark).font("Helvetica-Bold").fontSize(9.5).text(customerName, ML + halfW + 30, Y, { width: halfW, align: "right" });
      Y += 13;
      doc.fillColor(t.textLight).font("Helvetica").fontSize(8).text(companyAddr, ML, Y, { width: halfW });
      doc.fillColor(t.textLight).font("Helvetica").fontSize(8).text(customerEmail, ML + halfW + 30, Y, { width: halfW, align: "right" });
      Y += 26;

      hRule(doc, Y, "#e5e7eb", false, ML, PW - MR);
      Y += 10;
      doc.fillColor(t.textLight).font("Helvetica").fontSize(8)
        .text(`Payment: ${payMethod}      TXN: ${txnId}      Status: ${statusStr}`, ML, Y);
      Y += 18;
      hRule(doc, Y, "#e5e7eb", false, ML, PW - MR);
      Y += 12;

      // ── BARE TABLE (hairlines only) ──
      const TBL_NUM = 24, TBL_DESC = 210, TBL_QTY = 40, TBL_UNIT = 78, TBL_TAX = 58, TBL_AMT = 78, SEP = 6;
      const TBL_W = TBL_NUM + SEP + TBL_DESC + SEP + TBL_QTY + SEP + TBL_UNIT + SEP + TBL_TAX + SEP + TBL_AMT;

      const drawMiniHeader = (yy: number) => {
        let tx = ML;
        doc.fillColor(t.textLight).font("Helvetica-Bold").fontSize(7.5);
        doc.text("#", tx, yy, { width: TBL_NUM, align: "center" }); tx += TBL_NUM + SEP;
        doc.text("ITEM", tx, yy, { width: TBL_DESC }); tx += TBL_DESC + SEP;
        doc.text("QTY", tx, yy, { width: TBL_QTY, align: "center" }); tx += TBL_QTY + SEP;
        doc.text(`UNIT (${currency})`, tx, yy, { width: TBL_UNIT, align: "right" }); tx += TBL_UNIT + SEP;
        doc.text(`TAX (${taxRate}%)`, tx, yy, { width: TBL_TAX, align: "right" }); tx += TBL_TAX + SEP;
        doc.text(`AMOUNT (${currency})`, tx, yy, { width: TBL_AMT, align: "right" });
        hRule(doc, yy + 12, t.textDark, false, ML, ML + TBL_W);
      };
      drawMiniHeader(Y);
      Y += 20;

      items.forEach((item: any, idx: number) => {
        const rowH = 20;
        if (Y + rowH + 130 > PH - 20) { doc.addPage(); doc.rect(0, 0, PW, PH).fill(t.headerBg); Y = 36; drawMiniHeader(Y); Y += 20; }

        const pName   = item.product?.name || `Product #${item.product_id}`;
        const qty     = Number(item.quantity) || 1;
        const price   = Number(item.price)    || 0;
        const itemTax = price * qty * (taxRate / 100);
        const amt     = price * qty;

        let rx = ML;
        doc.fillColor(t.textLight).font("Helvetica").fontSize(8).text(String(idx + 1), rx, Y, { width: TBL_NUM, align: "center" }); rx += TBL_NUM + SEP;
        doc.fillColor(t.textDark).font("Helvetica-Bold").fontSize(8.5).text(pName, rx, Y, { width: TBL_DESC, height: 10, ellipsis: true }); rx += TBL_DESC + SEP;
        doc.fillColor(t.textDark).font("Helvetica").fontSize(8).text(String(qty), rx, Y, { width: TBL_QTY, align: "center" }); rx += TBL_QTY + SEP;
        doc.text(price.toFixed(2), rx, Y, { width: TBL_UNIT, align: "right" }); rx += TBL_UNIT + SEP;
        doc.fillColor(t.textLight).text(itemTax.toFixed(2), rx, Y, { width: TBL_TAX, align: "right" }); rx += TBL_TAX + SEP;
        doc.fillColor(t.textDark).font("Helvetica-Bold").text(amt.toFixed(2), rx, Y, { width: TBL_AMT, align: "right" });

        hRule(doc, Y + 14, "#e5e7eb", false, ML, ML + TBL_W);
        Y += rowH;
      });

      Y += 14;

      if (Y + 120 > PH - 20) { doc.addPage(); doc.rect(0, 0, PW, PH).fill(t.headerBg); Y = 36; }

      const notesW = 250, totalsX = PW - MR - 170, totalsW = 170;
      doc.fillColor(t.textLight).font("Helvetica-Bold").fontSize(7.5).text("NOTES", ML, Y, { characterSpacing: 1 });
      doc.fillColor(t.textMid).font("Helvetica").fontSize(8).text(notes, ML, Y + 12, { width: notesW, lineGap: 2 });
      hRule(doc, Y + 60, "#d1d5db", false, ML, ML + 130);
      doc.fillColor(t.textLight).font("Helvetica").fontSize(7).text("Authorised Signatory", ML, Y + 64);

      const trow = (label: string, value: string, ry: number) => {
        doc.fillColor(t.textLight).font("Helvetica").fontSize(8.5).text(label, totalsX, ry, { width: totalsW / 2 });
        doc.fillColor(t.textDark).font("Helvetica").fontSize(8.5).text(value, totalsX + totalsW / 2, ry, { width: totalsW / 2, align: "right" });
      };
      trow("Subtotal", `${currency} ${subtotal.toFixed(2)}`, Y);
      trow("Discount", `- ${currency} ${discount.toFixed(2)}`, Y + 14);
      trow(`Tax @ ${taxRate}%`, `${currency} ${taxAmount.toFixed(2)}`, Y + 28);
      hRule(doc, Y + 46, t.textDark, false, totalsX, totalsX + totalsW);
      doc.fillColor(t.textDark).font("Helvetica-Bold").fontSize(11).text("GRAND TOTAL", totalsX, Y + 52, { width: totalsW / 2 });
      doc.fillColor(t.textDark).font("Helvetica-Bold").fontSize(11).text(`${currency} ${grandTotal.toFixed(2)}`, totalsX + totalsW / 2, Y + 52, { width: totalsW / 2, align: "right" });

      Y += 100;

      if (Y + 30 > PH - 8) { doc.addPage(); doc.rect(0, 0, PW, PH).fill(t.headerBg); Y = 36; }
      hRule(doc, Y, "#d1d5db", false, ML, PW - MR);
      doc.fillColor(t.textLight).font("Helvetica").fontSize(7.5)
        .text(`${companyName}  ·  GSTIN ${gst}  ·  Invoice ${invoiceNo}`, 0, Y + 8, { width: PW, align: "center" });

      break;
    }

    // ════════════════════════════════════════════════════════════════════
    // DEFAULT / AURORA — SVK MART Luxury Obsidian & Champagne Gold Layout
    // ════════════════════════════════════════════════════════════════════
    default: {
      const obsidian  = t.primary;
      const gold      = t.accent;
      const surface   = t.headerBg;
      const borderCol = "#E5DEC9";
      const pageBg    = "#F5F2EB";
      const logoBuf   = getSvkLogoBuffer();

      // Warm alabaster page backdrop
      doc.rect(0, 0, PW, PH).fill(pageBg);

      // ── SECTION 1: OBSIDIAN & GOLD HERO HEADER ──
      doc.rect(0, 0, PW, 128).fill(obsidian);
      doc.rect(0, 0, PW, 4).fill(gold);
      doc.rect(0, 125, PW, 3).fill(gold);

      let brandTextX = ML;
      if (logoBuf) {
        doc.image(logoBuf, ML, 36, { width: 42, height: 42 });
        brandTextX = ML + 54;
      }

      doc.fillColor("#D4AF37").font("Helvetica-Bold").fontSize(8.5)
        .text("SVK MART  ·  OFFICIAL TAX INVOICE", brandTextX, 38, { characterSpacing: 1.8 });
      doc.fillColor("#FCF9F2").font("Helvetica-Bold").fontSize(26)
        .text(title, brandTextX, 52, { characterSpacing: 1.4 });
      doc.fillColor("#B8B2A6").font("Helvetica").fontSize(8)
        .text("Verified Electronic Receipt  ·  Instant Audit Copy", brandTextX, 86);

      // Invoice Number Card (solid hex + gold border — never invalid rgba)
      const invBoxW = 196;
      const invBoxH = 68;
      const invBoxX = PW - MR - invBoxW;
      const invBoxY = 30;
      roundedRect(doc, invBoxX, invBoxY, invBoxW, invBoxH, 8, "#161D30", gold, 1);

      doc.fillColor("#D4AF37").font("Helvetica-Bold").fontSize(7)
        .text("INVOICE NUMBER", invBoxX + 12, invBoxY + 10, { width: invBoxW - 24, characterSpacing: 1.2 });

      const invFontSize = invoiceNo.length > 20 ? 10 : invoiceNo.length > 14 ? 11.5 : 13;
      doc.fillColor("#FFFFFF").font("Helvetica-Bold").fontSize(invFontSize)
        .text(invoiceNo, invBoxX + 12, invBoxY + 24, { width: invBoxW - 24, lineBreak: false, ellipsis: true });

      doc.fillColor("#CBD5E1").font("Helvetica").fontSize(7.5)
        .text(`Issued: ${createdAt}   ·   Due: ${dueDateStr}`, invBoxX + 12, invBoxY + 46, { width: invBoxW - 24, lineBreak: false });

      // ── MAIN WHITE CONTENT CARD ──
      const cardX = ML - 8;
      const cardW = COL_W + 16;
      let Y = 144;
      roundedRect(doc, cardX, Y, cardW, PH - Y - 56, 12, "#FFFFFF", borderCol);
      Y += 20;

      // ── SECTION 2: 2×2 BALANCED PARTY & PAYMENT GRID (ZERO OVERLAP) ──
      const colGap = 14;
      const halfW  = (COL_W - colGap) / 2;
      const leftX  = ML;
      const rightX = ML + halfW + colGap;

      const drawInfoCard = (
        x: number,
        y: number,
        w: number,
        heading: string,
        headingColor: string,
        titleText: string,
        lines: string[],
        badge?: { text: string; bg: string; fg: string }
      ): number => {
        let contentH = 26;
        doc.font("Helvetica-Bold").fontSize(9.5);
        contentH += doc.heightOfString(titleText, { width: w - 24 }) + 4;
        doc.font("Helvetica").fontSize(7.8);
        for (const ln of lines) {
          contentH += doc.heightOfString(ln, { width: w - 24, lineGap: 1.5 }) + 2;
        }
        if (badge) contentH += 22;
        const boxH = Math.max(76, contentH + 8);

        roundedRect(doc, x, y, w, boxH, 8, surface, borderCol);
        doc.fillColor(headingColor).font("Helvetica-Bold").fontSize(7)
          .text(heading, x + 12, y + 10, { width: w - 24, characterSpacing: 1.1 });

        let cy = y + 23;
        doc.fillColor(t.textDark).font("Helvetica-Bold").fontSize(9.5)
          .text(titleText, x + 12, cy, { width: w - 24 });
        cy += doc.heightOfString(titleText, { width: w - 24 }) + 4;

        doc.fillColor("#475569").font("Helvetica").fontSize(7.8);
        for (const ln of lines) {
          doc.text(ln, x + 12, cy, { width: w - 24, lineGap: 1.5 });
          cy += doc.heightOfString(ln, { width: w - 24, lineGap: 1.5 }) + 2;
        }
        if (badge) {
          drawStatusPill(doc, x + 12, cy + 4, badge.text, badge.bg, badge.fg, 76);
        }
        return boxH;
      };

      const row1H = Math.max(
        drawInfoCard(leftX, Y, halfW, "ISSUED BY", t.textMid, companyName, [
          `GSTIN: ${gst}`,
          `Phone: ${companyPhone}`,
          companyAddr,
          companyEmail,
        ]),
        drawInfoCard(rightX, Y, halfW, "BILL TO", t.textMid, customerName, [
          `Email: ${customerEmail}`,
          `Phone: ${customerPhone}`,
        ])
      );
      Y += row1H + 10;

      const row2H = Math.max(
        drawInfoCard(leftX, Y, halfW, "FULFILLMENT BRANCH", t.textMid, branch, [
          `Branch ID: BR-${companyId}`,
          `Dispatch Desk: ${companyEmail}`,
        ]),
        drawInfoCard(
          rightX,
          Y,
          halfW,
          "PAYMENT DETAILS",
          t.textMid,
          payMethod,
          [`Reference: ${txnId}`],
          { text: statusStr, bg: pillColors.bg, fg: pillColors.fg }
        )
      );
      Y += row2H + 18;

      // ── SECTION 3: EXACT-FIT ITEMS TABLE (WIDTH === COL_W) ──
      const TBL_NUM  = 28;
      const TBL_QTY  = 44;
      const TBL_UNIT = 78;
      const TBL_TAX  = 64;
      const TBL_AMT  = 84;
      const TBL_DESC = COL_W - (TBL_NUM + TBL_QTY + TBL_UNIT + TBL_TAX + TBL_AMT); // exact fit!

      const xNum  = ML;
      const xDesc = xNum + TBL_NUM;
      const xQty  = xDesc + TBL_DESC;
      const xUnit = xQty + TBL_QTY;
      const xTax  = xUnit + TBL_UNIT;
      const xAmt  = xTax + TBL_TAX;

      const drawTableHeader = (yy: number) => {
        roundedRect(doc, ML, yy, COL_W, 24, 5, obsidian);
        doc.fillColor("#F5E1A4").font("Helvetica-Bold").fontSize(7.2);
        doc.text("#", xNum, yy + 8, { width: TBL_NUM, align: "center" });
        doc.text("ITEM / DESCRIPTION", xDesc + 4, yy + 8, { width: TBL_DESC - 8, align: "left" });
        doc.text("QTY", xQty, yy + 8, { width: TBL_QTY, align: "center" });
        doc.text(`UNIT (${currency})`, xUnit, yy + 8, { width: TBL_UNIT - 6, align: "right" });
        doc.text(`TAX (${taxRate}%)`, xTax, yy + 8, { width: TBL_TAX - 6, align: "right" });
        doc.text(`AMOUNT (${currency})`, xAmt, yy + 8, { width: TBL_AMT - 10, align: "right" });
      };

      drawTableHeader(Y);
      Y += 24;

      const safeItems = items.length > 0 ? items : [{ product: { name: `Order #${invoiceNo}` }, quantity: 1, price: subtotal }];
      safeItems.forEach((item: any, idx: number) => {
        const pName   = item.product?.name || item.name || `Product #${item.product_id || idx + 1}`;
        const qty     = Number(item.quantity) || 1;
        const price   = Number(item.price)    || 0;
        const amt     = price * qty;
        const itemTax = taxRate > 0 ? amt * (taxRate / 100) : 0;

        doc.font("Helvetica-Bold").fontSize(8.5);
        const nameH = doc.heightOfString(pName, { width: TBL_DESC - 8 });
        const rowH = Math.max(26, nameH + 14);

        if (Y + rowH + 180 > PH - 56) {
          doc.addPage();
          doc.rect(0, 0, PW, PH).fill(pageBg);
          roundedRect(doc, cardX, 24, cardW, PH - 80, 12, "#FFFFFF", borderCol);
          Y = 40;
          drawTableHeader(Y);
          Y += 24;
        }

        if (idx % 2 !== 0) {
          doc.rect(ML, Y, COL_W, rowH).fill(t.rowAlt);
        }

        doc.fillColor("#64748B").font("Helvetica").fontSize(8)
          .text(String(idx + 1), xNum, Y + 9, { width: TBL_NUM, align: "center" });
        doc.fillColor(t.textDark).font("Helvetica-Bold").fontSize(8.5)
          .text(pName, xDesc + 4, Y + 8, { width: TBL_DESC - 8 });
        doc.fillColor(t.textDark).font("Helvetica").fontSize(8.2)
          .text(String(qty), xQty, Y + 9, { width: TBL_QTY, align: "center" });
        doc.fillColor(t.textDark).font("Helvetica").fontSize(8.2)
          .text(formatMoney(price), xUnit, Y + 9, { width: TBL_UNIT - 6, align: "right" });
        doc.fillColor("#64748B").font("Helvetica").fontSize(8.2)
          .text(formatMoney(itemTax), xTax, Y + 9, { width: TBL_TAX - 6, align: "right" });
        doc.fillColor(t.textDark).font("Helvetica-Bold").fontSize(8.5)
          .text(formatMoney(amt), xAmt, Y + 9, { width: TBL_AMT - 10, align: "right" });

        hRule(doc, Y + rowH, "#EAE5D8", false, ML, ML + COL_W);
        Y += rowH;
      });

      Y += 22;

      // ── SECTION 4: QR VERIFICATION + SUMMARY TOTALS (SIDE-BY-SIDE) ──
      if (Y + 150 > PH - 56) {
        doc.addPage();
        doc.rect(0, 0, PW, PH).fill(pageBg);
        roundedRect(doc, cardX, 24, cardW, PH - 80, 12, "#FFFFFF", borderCol);
        Y = 42;
      }

      const qrCardW  = 114;
      const qrSize   = 90;
      const qrCardX  = ML;
      const totalsW  = 236;
      const totalsX  = PW - MR - totalsW;

      // Left: Crisp white-bordered QR verification card (NO fill over image!)
      roundedRect(doc, qrCardX, Y, qrCardW, 118, 8, "#FFFFFF", borderCol);
      doc.image(qrBuf, qrCardX + (qrCardW - qrSize) / 2, Y + 10, { width: qrSize, height: qrSize });
      doc.fillColor("#64748B").font("Helvetica-Bold").fontSize(6.8)
        .text("SCAN TO VERIFY", qrCardX, Y + 103, { width: qrCardW, align: "center", characterSpacing: 0.6 });

      // Right: Totals Summary Card (strictly scoped rule inside card)
      roundedRect(doc, totalsX, Y, totalsW, 118, 8, surface, borderCol);
      const tPad = 14;
      const tRow = (label: string, value: string, ry: number) => {
        doc.fillColor("#64748B").font("Helvetica").fontSize(8.5)
          .text(label, totalsX + tPad, ry, { width: (totalsW - tPad * 2) * 0.52 });
        doc.fillColor(t.textDark).font("Helvetica-Bold").fontSize(8.5)
          .text(value, totalsX + tPad + (totalsW - tPad * 2) * 0.48, ry, {
            width: (totalsW - tPad * 2) * 0.52,
            align: "right",
          });
      };

      tRow("Subtotal", `${currency} ${formatMoney(subtotal)}`, Y + 14);
      tRow("Discount", `- ${currency} ${formatMoney(discount)}`, Y + 32);
      tRow(`Tax / GST (${taxRate}%)`, `${currency} ${formatMoney(taxAmount)}`, Y + 50);

      // Scoped gold divider strictly inside totals card!
      hRule(doc, Y + 68, gold, false, totalsX + tPad, totalsX + totalsW - tPad);

      // Obsidian & Gold Grand Total Bar
      roundedRect(doc, totalsX + 8, Y + 74, totalsW - 16, 30, 6, obsidian, gold);
      doc.fillColor("#F5E1A4").font("Helvetica-Bold").fontSize(8.5)
        .text("GRAND TOTAL", totalsX + 18, Y + 84, { width: 90, characterSpacing: 0.6 });
      doc.fillColor("#FFFFFF").font("Helvetica-Bold").fontSize(10.5)
        .text(`${currency} ${formatMoney(grandTotal)}`, totalsX + 98, Y + 83, {
          width: totalsW - 116,
          align: "right",
        });

      Y += 140;

      // ── SECTION 5: NOTES & AUTHORISED SIGNATORY (anchored near bottom for balanced page fill) ──
      if (Y + 86 > PH - 56) {
        doc.addPage();
        doc.rect(0, 0, PW, PH).fill(pageBg);
        roundedRect(doc, cardX, 24, cardW, PH - 80, 12, "#FFFFFF", borderCol);
        Y = 42;
      } else {
        Y = Math.max(Y, PH - 146);
      }

      hRule(doc, Y, "#E5DEC9", true, ML, PW - MR);
      Y += 14;

      doc.fillColor(t.textMid).font("Helvetica-Bold").fontSize(7.5)
        .text("CUSTOMER NOTE & TERMS", ML, Y, { characterSpacing: 0.8 });
      doc.fillColor("#64748B").font("Helvetica").fontSize(8)
        .text(notes, ML, Y + 13, { width: 280, lineGap: 2 });

      const sigW = 150;
      const sigX = PW - MR - sigW;
      hRule(doc, Y + 40, "#CBD5E1", false, sigX, sigX + sigW);
      doc.fillColor("#64748B").font("Helvetica").fontSize(6.8)
        .text("AUTHORISED SIGNATORY", sigX, Y + 45, { width: sigW, align: "center", characterSpacing: 0.7 });
      doc.fillColor(t.textDark).font("Helvetica-Bold").fontSize(8.5)
        .text(companyName, sigX, Y + 56, { width: sigW, align: "center" });

      // ── SECTION 6: OBSIDIAN & GOLD FOOTER ──
      const footerH = 40;
      const footerY = PH - footerH;
      doc.rect(0, footerY, PW, footerH).fill(obsidian);
      doc.rect(0, footerY, PW, 2.5).fill(gold);
      doc.fillColor("#E5E0D5").font("Helvetica-Bold").fontSize(7.3)
        .text(`${companyName}  ·  ${companyEmail}  ·  ${companyPhone}  ·  GSTIN: ${gst}`, 0, footerY + 11, {
          width: PW,
          align: "center",
        });
      doc.fillColor("#D4AF37").font("Helvetica").fontSize(6.7)
        .text(`Invoice ${invoiceNo}  ·  Official Document  ·  Powered by SVK MART`, 0, footerY + 24, {
          width: PW,
          align: "center",
        });

      break;
    }
  }

  // ══════════════════════════════════════════════════════════════════════════
  // FINALISE
  // ══════════════════════════════════════════════════════════════════════════
  doc.end();

  return new Promise<string>((resolve, reject) => {
    ws.on("finish", () => resolve(filePath));
    ws.on("error",  (err) => reject(err));
  });
};
