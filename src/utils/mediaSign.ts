import crypto from "crypto";
import { buildPublicMediaUrl } from "../config/storage";
import { isPrivateR2Key } from "../config/r2";

const DEFAULT_SIGNED_URL_TTL_SECONDS = 15 * 60; // 15 minutes

function getMediaSigningSecret(): string {
  const secret = process.env.MEDIA_LINK_SECRET || process.env.EMAIL_LINK_SECRET || process.env.JWT_SECRET;
  if (!secret || secret.trim().length === 0) {
    throw new Error("[Security] MEDIA_LINK_SECRET, EMAIL_LINK_SECRET, or JWT_SECRET must be set to sign private media URLs.");
  }
  return secret;
}

/**
 * Strips signing parameters (`exp`, `sig`) so only the unsigned relative path
 * is persisted in the database (e.g. `/uploads/chats/chat-123.png`).
 */
export function stripMediaSignature(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== "string") return rawUrl;
  const trimmed = rawUrl.trim();
  const qIdx = trimmed.indexOf("?");
  if (qIdx === -1) return trimmed;
  const base = trimmed.slice(0, qIdx);
  const params = new URLSearchParams(trimmed.slice(qIdx + 1));
  if (!params.has("sig") && !params.has("exp")) return trimmed;
  params.delete("sig");
  params.delete("exp");
  const rest = params.toString();
  return rest ? `${base}?${rest}` : base;
}

function normalizeRelativeUploadPath(rawUrl: string): string | null {
  const unsigned = stripMediaSignature(rawUrl);
  if (!unsigned) return null;

  let pathname = unsigned;
  if (/^https?:\/\//i.test(unsigned)) {
    try {
      pathname = new URL(unsigned).pathname;
    } catch {
      return null;
    }
  }
  const clean = pathname.startsWith("/") ? pathname : `/${pathname}`;
  if (!clean.startsWith("/uploads/")) return null;
  return clean;
}

function computeSignature(relativeKey: string, exp: number): string {
  return crypto
    .createHmac("sha256", getMediaSigningSecret())
    .update(`${relativeKey}|${exp}`)
    .digest("hex");
}

/**
 * Signs a private `/uploads/{chats,documents,invoices}/...` URL with a short-lived
 * HMAC-SHA256 query signature (`?exp=<unix>&sig=<hex>`) so `<img src>`, `<audio>`,
 * `<video>`, and `<a href>` work in Angular without Authorization header changes.
 *
 * When `forceSign` is true (e.g. legacy employee docs under `/uploads/images/`),
 * any `/uploads/...` path is signed. External URLs pass through unchanged.
 */
export function signPrivateMediaUrl(
  rawUrl: string | null | undefined,
  options?: { ttlSeconds?: number; forceSign?: boolean }
): string {
  if (!rawUrl || typeof rawUrl !== "string") return rawUrl as any;
  const unsigned = stripMediaSignature(rawUrl);
  const relPath = normalizeRelativeUploadPath(unsigned);
  if (!relPath) return unsigned;

  const relKey = relPath.replace(/^\/uploads\//, "");
  if (!options?.forceSign && !isPrivateR2Key(relKey)) {
    return unsigned;
  }

  const ttl = options?.ttlSeconds ?? DEFAULT_SIGNED_URL_TTL_SECONDS;
  const exp = Math.floor(Date.now() / 1000) + ttl;
  const sig = computeSignature(relKey, exp);

  // Preserve original CDN/host prefix if already present, else apply buildPublicMediaUrl
  const baseWithHost = /^https?:\/\//i.test(unsigned)
    ? unsigned
    : buildPublicMediaUrl(relPath);
  const sep = baseWithHost.includes("?") ? "&" : "?";
  return `${baseWithHost}${sep}exp=${exp}&sig=${sig}`;
}

/**
 * Verifies `?exp=<unix>&sig=<hex>` against the relative key (e.g. `chats/chat-123.png`).
 * Uses timing-safe comparison. Returns false if secret is unset or link is expired/invalid.
 */
export function verifySignedMediaRequest(
  relativeKey: string,
  expParam: unknown,
  sigParam: unknown
): boolean {
  try {
    const cleanKey = (relativeKey || "").replace(/^\/+/, "");
    if (!cleanKey || cleanKey.includes("..") || cleanKey.includes("\\") || cleanKey.includes("\0")) {
      return false;
    }
    const exp = Number(expParam);
    const sig = typeof sigParam === "string" ? sigParam.trim() : "";
    if (!Number.isInteger(exp) || exp <= 0 || !sig) return false;

    const now = Math.floor(Date.now() / 1000);
    if (exp < now) return false;

    const expected = computeSignature(cleanKey, exp);
    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(sig, "utf8");
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
