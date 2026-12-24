/**
 * razorpayRateLimit.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Dedicated, stricter rate-limiter for Razorpay payment endpoints.
 *
 * Why separate from the global limiter?
 *  • Payment surfaces are high-value attack targets (brute-force, replay).
 *  • We need per-IP throttling at 30 req / 15 min — far tighter than the
 *    global 2000 req / 15 min limit applied to all API routes.
 *  • Any violation here is security-sensitive and should be logged.
 */

import rateLimit from "express-rate-limit";
import { WorkerStore } from "../utils/workerStore";

const isWorkerRuntime =
  (typeof navigator === "object" &&
    navigator !== null &&
    navigator.userAgent === "Cloudflare-Workers") ||
  typeof (globalThis as any).WebSocketPair === "function";

function clientIpKey(req: any): string {
  const cfIp = req.headers?.["cf-connecting-ip"];
  if (typeof cfIp === "string" && cfIp.trim()) return cfIp.trim();
  const xff = req.headers?.["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) return xff.split(",")[0].trim();
  return req.ip || "unknown";
}

export const razorpayRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,           // 15-minute rolling window
  max: 30,                             // max 30 payment requests per IP per window
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: false,
  ...(isWorkerRuntime
    ? {
        store: new WorkerStore({ prefix: "razorpay:" }),
        keyGenerator: clientIpKey,
        validate: { keyGeneratorIpFallback: false },
      }
    : {}),
  handler: (req, res) => {
    console.warn(
      `[SECURITY] Razorpay rate-limit exceeded — IP: ${req.ip} | URL: ${req.originalUrl}`
    );
    res.status(429).json({
      success: false,
      message: "Too many payment requests from this IP. Please wait 15 minutes before retrying.",
    });
  },
});
