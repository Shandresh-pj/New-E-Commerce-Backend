import type { Express, Router } from "express";

import addressRoutes from "./address.Routes";
import adminRoutes from "./admin.Routes";
import adminBannerRoutes from "./adminBanner.Routes";
import aiRoutes from "./ai.Routes";
import alertsRoutes from "./alerts.Routes";
import approvalsRoutes from "./approvals.Routes";
import attendanceRoutes from "./attendance.Routes";
import auditRoutes from "./audit.Routes";
import authRoutes from "./auth.Routes";
import billingRoutes from "./billing.Routes";
import biometricRoutes from "./biometric.Routes";
import branchRoutes from "./branch.Routes";
import branchStockRoutes from "./branchStock.Routes";
import breakPolicyRoutes from "./breakPolicy.Routes";
import calendarRoutes from "./calendar.Routes";
import cartRoutes from "./cart.Routes";
import categoryRoutes from "./category.Routes";
import chatRoutes from "./chat.Routes";
import companyRoutes from "./company.Routes";
import contactRoutes from "./contact.Routes";
import couponsRoutes from "./coupons.Routes";
import customerRoutes from "./customer.Routes";
import deviceRoutes from "./device.Routes";
import employeeRoutes from "./employee.Routes";
import employeeDocumentRoutes from "./employeeDocument.Routes";
import healthcareRoutes from "./healthcare.Routes";
import invoiceRoutes from "./invoice.Routes";
import languageRoutes from "./language.Routes";
import leaveRoutes from "./leave.routes";
import mediaUploadRoutes from "./mediaUpload.Routes";
import menuRoutes from "./menu.Routes";
import mobilityRoutes from "./mobility.Routes";
import orderRoutes from "./order.Routes";
import otpRoutes from "./otp.Routes";
import passwordRoutes from "./password.Routes";
import paymentRoutes from "./payment.Routes";
import paymentCheckoutRoutes from "./paymentCheckout.Routes";
import payrollRoutes from "./payroll.Routes";
import posBillingRoutes from "./posBilling.Routes";
import productAttributeRoutes from "./productAttribute.Routes";
import productsRoutes from "./products.Routes";
import profileRoutes from "./profile.Routes";
import profitLossRoutes from "./profitLoss.Routes";
import publicBannerRoutes from "./publicBanner.Routes";
import publicEmailRoutes from "./publicEmail.Routes";
import roleRoutes from "./role.Routes";
import roleAccessRoutes from "./roleAccess.Routes";
import shiftRoutes from "./shift.Routes";
import statusMasterRoutes from "./statusMaster.Routes";
import stockRoutes from "./stock.Routes";
import subscriptionRoutes from "./subscription.Routes";
import subscriptionCouponRoutes from "./subscriptionCoupon.Routes";
import subscriptionInvoiceRoutes from "./subscriptionInvoice.Routes";
import trackingRoutes from "./tracking.Routes";
import unitOptionRoutes from "./unitOption.Routes";
import webhookRoutes from "./webhook.Routes";
import wishlistRoutes from "./wishlist.Routes";
import workforceRoutes from "./workforce.Routes";

const ALL_ROUTES: Array<Router | undefined> = [
  addressRoutes,
  adminRoutes,
  adminBannerRoutes,
  aiRoutes,
  alertsRoutes,
  approvalsRoutes,
  attendanceRoutes,
  auditRoutes,
  authRoutes,
  billingRoutes,
  biometricRoutes,
  branchRoutes,
  branchStockRoutes,
  breakPolicyRoutes,
  calendarRoutes,
  cartRoutes,
  categoryRoutes,
  chatRoutes,
  companyRoutes,
  contactRoutes,
  couponsRoutes,
  customerRoutes,
  deviceRoutes,
  employeeRoutes,
  employeeDocumentRoutes,
  healthcareRoutes,
  invoiceRoutes,
  languageRoutes,
  leaveRoutes,
  mediaUploadRoutes,
  menuRoutes,
  mobilityRoutes,
  orderRoutes,
  otpRoutes,
  passwordRoutes,
  paymentRoutes,
  paymentCheckoutRoutes,
  payrollRoutes,
  posBillingRoutes,
  productAttributeRoutes,
  productsRoutes,
  profileRoutes,
  profitLossRoutes,
  publicBannerRoutes,
  publicEmailRoutes,
  roleRoutes,
  roleAccessRoutes,
  shiftRoutes,
  statusMasterRoutes,
  stockRoutes,
  subscriptionRoutes,
  subscriptionCouponRoutes,
  subscriptionInvoiceRoutes,
  trackingRoutes,
  unitOptionRoutes,
  webhookRoutes,
  wishlistRoutes,
  workforceRoutes,
];

export function mountAllRoutes(app: Express): void {
  for (const route of ALL_ROUTES) {
    if (route) {
      app.use("/api", route);
    }
  }
}
