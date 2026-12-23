import crypto from "crypto";
import dotenv from "dotenv";
import fs from "fs";
import path from "path";
import { TemplateRenderer } from "./templateRenderer";
import { EmailProvider } from "../services/email.Provider";

const isWorkerRuntime =
  (typeof navigator === "object" &&
    navigator !== null &&
    navigator.userAgent === "Cloudflare-Workers") ||
  typeof (globalThis as any).WebSocketPair === "function";

if (!isWorkerRuntime) {
  dotenv.config();
}

const isBackendEndpointUrl = (url?: string): boolean => {
  if (!url) return false;
  return /\/api\/?$/i.test(url.trim()) || /:3000(\/|$)/.test(url.trim());
};

export function getFrontendUrl(): string {
  const configured =
    process.env.FRONTEND_URL ||
    (!isBackendEndpointUrl(process.env.APP_URL) ? process.env.APP_URL : undefined) ||
    "http://localhost:4200";
  return configured.trim().replace(/\/+$/, "");
}

export function getBackendUrl(): string {
  const configured =
    process.env.BACKEND_URL ||
    process.env.API_URL ||
    (isBackendEndpointUrl(process.env.APP_URL)
      ? process.env.APP_URL?.replace(/\/api\/?$/i, "")
      : undefined) ||
    `http://localhost:${process.env.PORT || "3000"}`;
  return configured.trim().replace(/\/+$/, "");
}

function getEmailLinkSecret(): string {
  const secret = process.env.EMAIL_LINK_SECRET || process.env.JWT_SECRET;
  if (!secret || secret.trim().length === 0) {
    throw new Error("EMAIL_LINK_SECRET or JWT_SECRET must be configured for signed email links.");
  }
  return secret;
}

export function signEmailLinkToken(purpose: string): string {
  return crypto
    .createHmac("sha256", getEmailLinkSecret())
    .update(purpose)
    .digest("hex");
}

export function verifyEmailLinkToken(purpose: string, token: string): boolean {
  if (!token || typeof token !== "string") return false;
  const expected = signEmailLinkToken(purpose);
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(token.trim(), "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function getPublicInvoicePdfUrl(orderId: number | string, invoiceNo: string): string {
  const token = signEmailLinkToken(`invoice:${orderId}:${invoiceNo}`);
  return `${getBackendUrl()}/api/orders/public/invoice-pdf/${encodeURIComponent(String(orderId))}?invoiceNo=${encodeURIComponent(invoiceNo)}&token=${encodeURIComponent(token)}`;
}

export function getUnsubscribeUrl(email: string): string {
  const cleanEmail = email.trim().toLowerCase();
  const token = signEmailLinkToken(`unsub:${cleanEmail}`);
  return `${getBackendUrl()}/api/public/unsubscribe?email=${encodeURIComponent(cleanEmail)}&token=${encodeURIComponent(token)}`;
}

export function generateTempPassword() {
  return crypto.randomBytes(10).toString("hex");
}

function getLogoImgTag(): string {
  try {
    const logoPath = path.join(__dirname, "..", "..", "email-templates", "assets", "icons", "svk-mart-logo.png");
    if (fs.existsSync(logoPath)) {
      const b64 = fs.readFileSync(logoPath).toString("base64");
      return `<img data-cid="svk-mart-logo" src="data:image/png;base64,${b64}" width="38" height="38" alt="SVK MART" style="display:block;border:0;outline:none;width:38px;height:38px;">`;
    }
  } catch {
    // Fallback below if asset unavailable
  }
  return `<span style="display:inline-block;width:36px;height:36px;border-radius:10px;background:#D4AF37;color:#0B0E17;font-weight:900;font-size:15px;line-height:36px;text-align:center;">S</span>`;
}

export class EmailService {
  static async verifyConnection() {
    await EmailProvider.verifyConnection();
  }

  // =======================================
  // Account Created / Workspace Credentials
  // =======================================

  static async sendTemporaryPassword(email: string, password: string, name: string) {
    const html = TemplateRenderer.renderTemplate("account-created", {
      user_name: name,
      password: password,
      dashboard_url: getFrontendUrl(),
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: "Welcome to SVK MART — Your Workspace is Ready",
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  // =======================================
  // OTP / Email Verification
  // =======================================

  static async sendOtp(email: string, otp: string) {
    const html = TemplateRenderer.renderTemplate("email-verification", {
      user_name: "User",
      otp_code: otp,
      verify_url: `${getFrontendUrl()}/authentication/verify?otp=${encodeURIComponent(otp)}`,
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: `${otp} is your SVK MART verification code`,
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  // =======================================
  // Company Admin Email (Credentials)
  // =======================================

  static async sendCompanyAdminCredentials(email: string, password: string, token: string) {
    const verifyUrl = `${getFrontendUrl()}/authentication/verify/${encodeURIComponent(token)}`;
    const html = TemplateRenderer.renderTemplate("account-created", {
      user_name: "Admin",
      password: password,
      dashboard_url: verifyUrl,
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: "SVK MART — Company Admin Account Created",
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  // =======================================
  // Registration Email Verification Link
  // =======================================

  static async sendRegistrationVerification(email: string, ownerName: string, verifyUrl: string) {
    const html = TemplateRenderer.renderTemplate("email-verification", {
      user_name: ownerName,
      otp_code: "VERIFY",
      verify_url: verifyUrl || `${getFrontendUrl()}/authentication/verify-email`,
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: "Verify your SVK MART account registration",
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  // =======================================
  // Trial Approval (Post Super-Admin Approval)
  // =======================================

  static async sendTrialApproval(email: string, ownerName: string, preferredPlan: string, setupUrl: string) {
    const html = TemplateRenderer.renderTemplate("trial-started", {
      user_name: ownerName,
      preferred_plan: preferredPlan,
      setup_url: setupUrl || `${getFrontendUrl()}/authentication/setup-password`,
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: "SVK MART Registration Approved — Account Setup",
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  // =======================================
  // Password Reset (Token Link)
  // =======================================

  static async sendPasswordReset(email: string, resetToken: string, name: string = "User") {
    const resetUrl = `${getFrontendUrl()}/authentication/reset-password/${encodeURIComponent(resetToken)}`;
    const html = TemplateRenderer.renderTemplate("password-reset", {
      user_name: name,
      reset_url: resetUrl,
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: "Password Reset Request — SVK MART",
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  // Alias for legacy usage
  static async sendPasswordResetLink(email: string, resetLink: string) {
    const html = TemplateRenderer.renderTemplate("password-reset", {
      user_name: "User",
      reset_url: resetLink || getFrontendUrl(),
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: "Password Reset Request — SVK MART",
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  // =======================================
  // Login Alert / Security
  // =======================================

  static async sendLoginAlert(
    email: string,
    name: string = "User",
    ipAddress: string = "Unknown",
    location: string = "Unknown"
  ) {
    const html = TemplateRenderer.renderTemplate("login-alert", {
      user_name: name,
      ip_address: ipAddress,
      location: location,
      time: new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }),
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: "Security Notice: New login detected on your SVK MART account",
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  // =======================================
  // Security Notification
  // =======================================

  static async sendSecurityAlert(
    email: string,
    name: string,
    alertType: string,
    ipAddress: string = "Unknown"
  ) {
    const html = TemplateRenderer.renderTemplate("security-notification", {
      user_name: name,
      alert_type: alertType,
      ip_address: ipAddress,
      time: new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }),
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: "Security Notice: Account activity alert — SVK MART",
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  // =======================================
  // Payment Success
  // =======================================

  static async sendPaymentSuccess(
    email: string,
    amount: string,
    transactionId: string,
    name: string = "Customer",
    receiptUrl?: string
  ) {
    const html = TemplateRenderer.renderTemplate("payment-success", {
      user_name: name,
      amount: amount,
      transaction_id: transactionId,
      receipt_url: receiptUrl || `${getFrontendUrl()}/dashboard/billing`,
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: `Payment Receipt: ₹${amount} — SVK MART`,
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  // =======================================
  // Payment Failed
  // =======================================

  static async sendPaymentFailed(
    email: string,
    amount: string,
    transactionId: string,
    name: string = "Customer",
    retryUrl?: string
  ) {
    const html = TemplateRenderer.renderTemplate("payment-failed", {
      user_name: name,
      amount: amount,
      transaction_id: transactionId,
      retry_url: retryUrl || `${getFrontendUrl()}/dashboard/billing`,
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: `Payment Status: Transaction failed for ₹${amount} — SVK MART`,
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  // =======================================
  // Subscription Activated
  // =======================================

  static async sendSubscriptionActivated(
    email: string,
    name: string,
    planName: string,
    billingCycle: string,
    startDate: string,
    renewalDate: string
  ) {
    const html = TemplateRenderer.renderTemplate("subscription-activated", {
      user_name: name,
      plan_name: planName,
      billing_cycle: billingCycle,
      start_date: startDate,
      renewal_date: renewalDate,
      dashboard_url: `${getFrontendUrl()}/dashboard`,
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: `Subscription Confirmed: ${planName} Plan — SVK MART`,
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  // =======================================
  // Subscription Renewal Reminder
  // =======================================

  static async sendSubscriptionRenewalReminder(
    email: string,
    name: string,
    planName: string,
    renewalDate: string,
    amount: string
  ) {
    const html = TemplateRenderer.renderTemplate("subscription-renewal", {
      user_name: name,
      plan_name: planName,
      renewal_date: renewalDate,
      amount: amount,
      manage_url: `${getFrontendUrl()}/dashboard/billing`,
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: `Subscription Notice: Upcoming renewal for ${planName} Plan — SVK MART`,
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  // =======================================
  // Trial Expiring
  // =======================================

  static async sendTrialExpiring(
    email: string,
    name: string,
    daysRemaining: number,
    expiryDate: string
  ) {
    const html = TemplateRenderer.renderTemplate("trial-expiring", {
      user_name: name,
      days_remaining: String(daysRemaining),
      expiry_date: expiryDate,
      upgrade_url: `${getFrontendUrl()}/dashboard/plans`,
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: `Subscription Notice: Your trial expires in ${daysRemaining} days — SVK MART`,
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  // =======================================
  // Contact Form Confirmation & Rejection
  // =======================================

  static async sendContactFormConfirmation(email: string, name: string) {
    const html = TemplateRenderer.renderTemplate("contact-form-confirmation", {
      user_name: name,
      message_url: getFrontendUrl(),
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: "We've received your message — SVK MART Support",
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  static async sendContactStatusUpdate(email: string, name: string, preferredPlan: string) {
    const supportUrl = getFrontendUrl();
    const logoHtml = getLogoImgTag();
    const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background-color:#F3EFE6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F3EFE6;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;background:#FFFFFF;border:1px solid #E5DEC9;border-radius:20px;overflow:hidden;">
          <tr>
            <td style="background:#0B0E17;padding:18px 28px;border-bottom:2px solid #D4AF37;">
              <table role="presentation" cellspacing="0" cellpadding="0">
                <tr>
                  <td>${logoHtml}</td>
                  <td style="padding-left:12px;">
                    <span style="color:#FAF6EC;font-size:17px;font-weight:800;letter-spacing:1.8px;display:block;">SVK MART</span>
                    <span style="color:#D4AF37;font-size:10px;font-weight:700;letter-spacing:2px;display:block;">REGISTRATION DESK</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:32px 36px;color:#44403C;font-size:15px;line-height:1.7;">
              <h2 style="margin:0 0 14px;color:#0F172A;font-size:22px;">Registration Status Update</h2>
              <p style="margin:0 0 14px;">Hello <strong>${name}</strong>,</p>
              <p style="margin:0 0 18px;">Thank you for your interest in <strong>SVK MART</strong>. Unfortunately, we are unable to approve your registration request for plan <strong>"${preferredPlan}"</strong> at this time.</p>
              <p style="margin:0 0 24px;">If you would like clarification or wish to apply under an alternate plan, please connect with our onboarding concierge.</p>
              <a href="${supportUrl}" target="_blank" style="display:inline-block;background:#0E1320;border:1px solid #D4AF37;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;padding:14px 32px;border-radius:10px;">Visit SVK MART &rarr;</a>
            </td>
          </tr>
          <tr>
            <td style="background:#FAF8F3;border-top:1px solid #EAE5D8;padding:18px 28px;text-align:center;color:#78716C;font-size:12px;">
              &copy; 2026 SVK MART. All rights reserved.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

    EmailProvider.sendWithRetry({
      to: email,
      subject: "Registration status update — SVK MART",
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  // =======================================
  // Order Confirmation
  // =======================================

  static async sendOrderConfirmation(
    email: string,
    name: string,
    orderId: string,
    itemCount: number,
    orderTotal: string,
    deliveryDate: string,
    orderUrl?: string
  ) {
    const html = TemplateRenderer.renderTemplate("order-confirmation", {
      user_name: name,
      order_id: orderId,
      item_count: String(itemCount),
      order_total: orderTotal,
      delivery_date: deliveryDate,
      order_url: orderUrl || `${getFrontendUrl()}/orders/${encodeURIComponent(orderId)}`,
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: `Order Confirmation #${orderId} — SVK MART`,
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  // =======================================
  // Support Ticket Created
  // =======================================

  static async sendSupportTicketCreated(
    email: string,
    name: string,
    ticketId: string,
    subject: string,
    priority: string = "Normal"
  ) {
    const html = TemplateRenderer.renderTemplate("support-ticket", {
      user_name: name,
      ticket_id: ticketId,
      ticket_subject: subject,
      priority: priority,
      ticket_url: `${getFrontendUrl()}/support/tickets/${encodeURIComponent(ticketId)}`,
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: `Support Ticket #${ticketId} Created — SVK MART`,
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  // =======================================
  // Welcome Email (Onboarding)
  // =======================================

  static async sendWelcomeEmail(email: string, name: string) {
    const html = TemplateRenderer.renderTemplate("welcome-email", {
      user_name: name,
      dashboard_url: `${getFrontendUrl()}/dashboard`,
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: `Welcome to SVK MART, ${name}!`,
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  // =======================================
  // Shipping Update
  // =======================================

  static async sendShippingUpdate(
    email: string,
    name: string,
    orderId: string,
    shippingStatus: string,
    trackingNumber: string,
    carrierName: string,
    deliveryDate: string,
    trackingUrl?: string
  ) {
    const html = TemplateRenderer.renderTemplate("shipping-update", {
      user_name: name,
      order_id: orderId,
      shipping_status: shippingStatus,
      tracking_number: trackingNumber,
      carrier_name: carrierName,
      delivery_date: deliveryDate,
      tracking_url: trackingUrl || `${getFrontendUrl()}/orders/${encodeURIComponent(orderId)}`,
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: `Shipping Update: Order #${orderId} — ${shippingStatus}`,
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  // =======================================
  // Referral Rewards
  // =======================================

  static async sendReferralReward(
    email: string,
    name: string,
    referredUser: string,
    rewardAmount: string,
    referralCode: string,
    totalRewards: string
  ) {
    const html = TemplateRenderer.renderTemplate("referral-rewards", {
      user_name: name,
      referred_user: referredUser,
      reward_amount: rewardAmount,
      referral_code: referralCode,
      total_rewards: totalRewards,
      referral_url: `${getFrontendUrl()}/dashboard/referrals`,
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: `Referral Reward Earned! ${referredUser} joined using your code — SVK MART`,
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  // =======================================
  // Coupon Promo (Marketing)
  // =======================================

  static async sendCouponPromo(
    email: string,
    name: string,
    couponCode: string,
    discountValue: string,
    expiryDate: string
  ) {
    const html = TemplateRenderer.renderTemplate("coupon-promo", {
      user_name: name,
      coupon_code: couponCode,
      discount_value: discountValue,
      expiry_date: expiryDate,
      shop_url: `${getFrontendUrl()}/dashboard/plans`,
      unsubscribe_url: getUnsubscribeUrl(email),
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: `Exclusive Offer: Use ${couponCode} and save ${discountValue} — SVK MART`,
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  // =======================================
  // Invoice Receipt
  // =======================================

  static async sendInvoiceReceipt(
    email: string,
    invoiceId: string,
    invoiceDate: string,
    dueDate: string,
    customerName: string,
    customerEmail: string,
    item1Name: string,
    item1Qty: string,
    item1Amount: string,
    subtotal: string,
    taxRate: string,
    taxAmount: string,
    totalAmount: string,
    invoiceUrl?: string
  ) {
    const html = TemplateRenderer.renderTemplate("invoice-receipt", {
      invoice_id: invoiceId,
      invoice_date: invoiceDate,
      due_date: dueDate,
      customer_name: customerName,
      customer_email: customerEmail,
      item_1_name: item1Name,
      item_1_qty: item1Qty,
      item_1_amount: item1Amount,
      subtotal: subtotal,
      tax_rate: taxRate,
      tax_amount: taxAmount,
      total_amount: totalAmount,
      invoice_url: invoiceUrl || getPublicInvoicePdfUrl(invoiceId, invoiceId),
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: `Invoice #${invoiceId} — SVK MART`,
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }

  // =======================================
  // Newsletter
  // =======================================

  static async sendNewsletter(
    email: string,
    name: string,
    newsletterTitle: string,
    newsletterSubtitle: string,
    featureTitle: string,
    featureDescription: string,
    update1: string,
    update2: string,
    update3: string,
    ctaText: string,
    ctaUrl?: string
  ) {
    const html = TemplateRenderer.renderTemplate("newsletter", {
      user_name: name,
      newsletter_title: newsletterTitle,
      newsletter_subtitle: newsletterSubtitle,
      feature_title: featureTitle,
      feature_description: featureDescription,
      update_1: update1,
      update_2: update2,
      update_3: update3,
      cta_text: ctaText,
      cta_url: ctaUrl || getFrontendUrl(),
      unsubscribe_url: getUnsubscribeUrl(email),
    });

    EmailProvider.sendWithRetry({
      to: email,
      subject: `${newsletterTitle} — SVK MART`,
      html,
    }).catch((err) => console.error("[Email] Background send error:", err.message));
  }
}