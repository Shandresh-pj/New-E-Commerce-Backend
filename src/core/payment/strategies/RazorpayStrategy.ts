import * as crypto from "crypto";
import { IPaymentStrategy, PaymentInitializationResult, PaymentVerificationPayload } from "../IPaymentStrategy";

export class RazorpayStrategy implements IPaymentStrategy {

  async createOrder(amount: number, currency: string, receipt: string, credentials: any): Promise<PaymentInitializationResult> {
    const keyId = credentials?.key_id || process.env.RAZORPAY_KEY_ID;
    const keySecret = credentials?.key_secret || process.env.RAZORPAY_KEY_SECRET;

    if (!keyId || !keySecret) {
      throw new Error("Razorpay credentials are not configured");
    }

    const orderOptions = {
      amount: Math.round(amount * 100), // amount in the smallest currency unit
      currency: currency || "INR",
      receipt,
    };

    const Razorpay = require("razorpay");
    const instance = new Razorpay({
      key_id: keyId,
      key_secret: keySecret,
    });

    const razorpayOrder = await instance.orders.create(orderOptions);

    return {
      order_id: razorpayOrder.id,
      amount: razorpayOrder.amount,
      currency: razorpayOrder.currency,
      key_id: keyId,
      metadata: razorpayOrder,
    };
  }

  async verifyPayment(payload: PaymentVerificationPayload, credentials: any): Promise<boolean> {
    const { payment_id, order_id, signature } = payload;

    if (!payment_id || !order_id || !signature) {
      return false;
    }

    const keySecret = credentials?.key_secret || process.env.RAZORPAY_KEY_SECRET;
    if (!keySecret) {
      return false;
    }

    try {
      const expected = crypto
        .createHmac("sha256", keySecret)
        .update(`${order_id}|${payment_id}`)
        .digest("hex");

      const expectedBuf = Buffer.from(expected, "utf8");
      const suppliedBuf = Buffer.from(String(signature), "utf8");
      if (expectedBuf.length !== suppliedBuf.length) {
        return false;
      }

      return crypto.timingSafeEqual(expectedBuf, suppliedBuf);
    } catch {
      return false;
    }
  }

  async processRefund(paymentId: string, amount: number, credentials: any): Promise<any> {
    const keyId = credentials?.key_id || process.env.RAZORPAY_KEY_ID;
    const keySecret = credentials?.key_secret || process.env.RAZORPAY_KEY_SECRET;
    if (!keyId || !keySecret) {
      throw new Error("Razorpay credentials missing");
    }

    const Razorpay = require("razorpay");
    const instance = new Razorpay({
      key_id: keyId,
      key_secret: keySecret,
    });

    const refundOptions = {
      amount: Math.round(amount * 100),
    };

    return await instance.payments.refund(paymentId, refundOptions);
  }
}
