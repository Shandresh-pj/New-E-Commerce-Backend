/**
 * Holds Cloudflare Workers native Rate Limiting bindings (GA `ratelimits`).
 * Set once in setupWorker(cfEnv). Unused on Node.js (keeps MemoryStore).
 */
export interface CfRateLimiterBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

let razorpayLimiter: CfRateLimiterBinding | null = null;
let verifyEmailLimiter: CfRateLimiterBinding | null = null;

export function setRateLimitBindings(cfEnv: any): void {
  razorpayLimiter =
    cfEnv?.RAZORPAY_LIMITER && typeof cfEnv.RAZORPAY_LIMITER.limit === "function"
      ? (cfEnv.RAZORPAY_LIMITER as CfRateLimiterBinding)
      : null;
  verifyEmailLimiter =
    cfEnv?.VERIFY_EMAIL_LIMITER && typeof cfEnv.VERIFY_EMAIL_LIMITER.limit === "function"
      ? (cfEnv.VERIFY_EMAIL_LIMITER as CfRateLimiterBinding)
      : null;
}

export function getRazorpayLimiterBinding(): CfRateLimiterBinding | null {
  return razorpayLimiter;
}

export function getVerifyEmailLimiterBinding(): CfRateLimiterBinding | null {
  return verifyEmailLimiter;
}

export function extractClientIp(req: any): string {
  const cfIp = req.headers?.["cf-connecting-ip"];
  if (typeof cfIp === "string" && cfIp.trim()) return cfIp.trim();
  const xff = req.headers?.["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) return xff.split(",")[0].trim();
  return req.ip || "unknown";
}
