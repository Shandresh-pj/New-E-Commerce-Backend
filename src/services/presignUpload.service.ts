import crypto from "crypto";
import path from "path";
import { getMediaBucket, isR2Available } from "../config/r2";
import { buildPublicMediaUrl } from "../config/storage";
import { FILE_TYPES, ALL_FILES, isExtensionAllowedForMime } from "../utils/upload";
import {
  generateSafeFilename,
  sanitizeOriginalName,
  verifyMagicBytes,
} from "../utils/fileValidation";
import { signPrivateMediaUrl } from "../utils/mediaSign";
import { UserType } from "../utils/Role-Access";

export type PresignScope =
  | "product_video"
  | "video"
  | "product_image"
  | "banner"
  | "chat"
  | "document";

interface ScopeRule {
  finalPrefix: string;
  maxBytes: number;
  allowedMimes: string[];
  isPrivate: boolean;
  allowedRoles?: UserType[];
}

const MB = 1024 * 1024;
const DEFAULT_PRESIGN_EXPIRY_SECONDS = 300; // 5 minutes
const DEFAULT_TOKEN_EXPIRY_SECONDS = 15 * 60; // 15 minutes
export const TEMP_UPLOAD_PREFIX = "tmp-uploads/";

const SCOPE_RULES: Record<PresignScope, ScopeRule> = {
  product_video: {
    finalPrefix: "videos",
    maxBytes: 50 * MB,
    allowedMimes: FILE_TYPES.VIDEOS,
    isPrivate: false,
    allowedRoles: [
      UserType.SUPER_ADMIN,
      UserType.ADMIN,
      UserType.BRANCH_MANAGER,
      UserType.SHOPKEEPER,
      UserType.BRANCH,
      UserType.EMPLOYEE,
      UserType.DELIVERY_BOY,
    ],
  },
  video: {
    finalPrefix: "videos",
    maxBytes: 50 * MB,
    allowedMimes: FILE_TYPES.VIDEOS,
    isPrivate: false,
  },
  product_image: {
    finalPrefix: "images",
    maxBytes: 10 * MB,
    allowedMimes: FILE_TYPES.IMAGES,
    isPrivate: false,
    allowedRoles: [
      UserType.SUPER_ADMIN,
      UserType.ADMIN,
      UserType.BRANCH_MANAGER,
      UserType.SHOPKEEPER,
      UserType.BRANCH,
      UserType.EMPLOYEE,
      UserType.DELIVERY_BOY,
    ],
  },
  banner: {
    finalPrefix: "images/banners",
    maxBytes: (Number(process.env.BANNER_MAX_UPLOAD_MB) || 5) * MB,
    allowedMimes: [
      "image/jpeg",
      "image/jpg",
      "image/pjpeg",
      "image/png",
      "image/x-png",
      "image/webp",
      "image/avif",
    ],
    isPrivate: false,
    allowedRoles: [UserType.SUPER_ADMIN, UserType.ADMIN],
  },
  chat: {
    finalPrefix: "chats",
    maxBytes: 50 * MB,
    allowedMimes: ALL_FILES,
    isPrivate: true,
  },
  document: {
    finalPrefix: "documents",
    maxBytes: 20 * MB,
    allowedMimes: [...FILE_TYPES.DOCUMENTS, ...FILE_TYPES.IMAGES],
    isPrivate: true,
  },
};

export interface PresignTokenPayload {
  tempKey: string;
  finalKey: string;
  scope: PresignScope;
  contentType: string;
  declaredSize: number;
  maxBytes: number;
  uploaderId: number;
  isPrivate: boolean;
  originalName: string;
  exp: number;
}

function getSigningSecret(): string {
  const secret = process.env.MEDIA_LINK_SECRET || process.env.EMAIL_LINK_SECRET || process.env.JWT_SECRET;
  if (!secret || secret.trim().length === 0) {
    throw Object.assign(
      new Error("MEDIA_LINK_SECRET, EMAIL_LINK_SECRET, or JWT_SECRET must be configured."),
      { statusCode: 500 }
    );
  }
  return secret;
}

export function getR2S3Config(): {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
} | null {
  const accountId = (process.env.R2_ACCOUNT_ID || "").trim();
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || "").trim();
  const bucketName = (process.env.R2_BUCKET_NAME || "").trim();
  if (!accountId || !accessKeyId || !secretAccessKey || !bucketName) {
    return null;
  }
  return { accountId, accessKeyId, secretAccessKey, bucketName };
}

// ---------------------------------------------------------------------------
// Pure-JS AWS Signature V4 presigner for Cloudflare R2 S3 API
// Avoids @aws-sdk/client-s3 bundle bloat and the workerd
// `emitWarningIfUnsupportedVersion$1 is not a function` runtime bug.
// ---------------------------------------------------------------------------
function rfc3986Encode(str: string): string {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function sha256Hex(data: string): string {
  return crypto.createHash("sha256").update(data, "utf8").digest("hex");
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

export function generateR2PresignedPutUrl(params: {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
  key: string;
  contentType: string;
  contentLength: number;
  expiresIn: number;
  now?: Date;
}): string {
  const region = "auto";
  const service = "s3";
  const host = `${params.accountId}.r2.cloudflarestorage.com`;
  const { amzDate, dateStamp } = formatAmzDate(params.now || new Date());
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const credential = `${params.accessKeyId}/${credentialScope}`;

  const canonicalUri = `/${rfc3986Encode(params.bucketName)}/${params.key
    .split("/")
    .map(rfc3986Encode)
    .join("/")}`;

  const queryParams: Array<[string, string]> = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", credential],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(params.expiresIn)],
    ["X-Amz-SignedHeaders", "content-type;host"],
  ];
  queryParams.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  const canonicalQuery = queryParams
    .map(([k, v]) => `${rfc3986Encode(k)}=${rfc3986Encode(v)}`)
    .join("&");

  const canonicalHeaders = `content-type:${params.contentType}\nhost:${host}\n`;
  const signedHeaders = "content-type;host";
  const payloadHash = "UNSIGNED-PAYLOAD";

  const canonicalRequest = [
    "PUT",
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${params.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = crypto.createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");

  return `https://${host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

function signUploadToken(payload: PresignTokenPayload): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", getSigningSecret())
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifyUploadToken(token: string): PresignTokenPayload | null {
  try {
    if (!token || typeof token !== "string") return null;
    const dot = token.indexOf(".");
    if (dot === -1) return null;
    const encoded = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    if (!encoded || !sig) return null;

    const expected = crypto
      .createHmac("sha256", getSigningSecret())
      .update(encoded)
      .digest("base64url");

    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(sig, "utf8");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as PresignTokenPayload;
    if (!parsed.tempKey?.startsWith(TEMP_UPLOAD_PREFIX) || parsed.tempKey.includes("..")) return null;
    if (!parsed.finalKey || parsed.finalKey.includes("..")) return null;
    if (typeof parsed.exp !== "number" || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function isUserAllowedForScope(user: any, scope: PresignScope): boolean {
  const rule = SCOPE_RULES[scope];
  if (!rule) return false;
  if (!rule.allowedRoles || rule.allowedRoles.length === 0) return true;
  if (user?.isSuperAdmin === true) return true;
  const userType = String(user?.userType || user?.user_type || "").trim().toLowerCase();
  return rule.allowedRoles.map((r) => String(r).toLowerCase()).includes(userType);
}

export function resolveFinalSubfolder(scope: PresignScope, contentType: string): string {
  const rule = SCOPE_RULES[scope];
  if (scope === "chat") return "chats";
  if (scope === "document") return "documents";
  if (scope === "banner") return "images/banners";
  if (FILE_TYPES.VIDEOS.includes(contentType)) return "videos";
  if (FILE_TYPES.IMAGES.includes(contentType)) return "images";
  if (FILE_TYPES.AUDIOS.includes(contentType)) return "audios";
  return rule.finalPrefix;
}

export async function createPresignedUpload(params: {
  scope: PresignScope;
  filename: string;
  contentType: string;
  size: number;
  user: any;
}) {
  const { scope, filename, contentType, size, user } = params;
  const rule = SCOPE_RULES[scope];
  if (!rule) {
    throw Object.assign(new Error(`Invalid upload scope '${scope}'.`), { statusCode: 400 });
  }

  if (!isUserAllowedForScope(user, scope)) {
    throw Object.assign(new Error("Forbidden: insufficient permission for this upload scope."), {
      statusCode: 403,
    });
  }

  const mime = (contentType || "").toLowerCase().trim();
  if (!rule.allowedMimes.includes(mime)) {
    throw Object.assign(
      new Error(`File type '${mime}' is not allowed for scope '${scope}'.`),
      { statusCode: 400 }
    );
  }

  if (!isExtensionAllowedForMime(filename || "", mime)) {
    const ext = path.extname(filename || "").toLowerCase() || "(none)";
    throw Object.assign(
      new Error(`File extension '${ext}' does not match declared MIME type '${mime}'.`),
      { statusCode: 400 }
    );
  }

  const numericSize = Number(size);
  if (!Number.isFinite(numericSize) || numericSize <= 0 || !Number.isInteger(numericSize)) {
    throw Object.assign(new Error("File size must be a positive integer (bytes)."), { statusCode: 400 });
  }
  if (numericSize > rule.maxBytes) {
    throw Object.assign(
      new Error(`File too large (${numericSize} bytes). Max allowed for '${scope}' is ${rule.maxBytes} bytes.`),
      { statusCode: 413 }
    );
  }

  const cfg = getR2S3Config();
  if (!cfg) {
    throw Object.assign(
      new Error(
        "Direct R2 presigned uploads are not configured. Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, and R2_BUCKET_NAME."
      ),
      { statusCode: 503 }
    );
  }

  const uploaderId = Number(user?.userId ?? user?.id ?? user?.user_id ?? 0);
  if (!uploaderId) {
    throw Object.assign(new Error("Unauthorized"), { statusCode: 401 });
  }

  const ext = path.extname(filename || "").toLowerCase();
  const safePrefix = scope === "chat" ? "chat" : scope === "banner" ? "banner" : "";
  const storedFilename = generateSafeFilename(safePrefix, ext);
  const tempKey = `${TEMP_UPLOAD_PREFIX}${scope}/${storedFilename}`;
  const finalPrefix = resolveFinalSubfolder(scope, mime);
  const finalKey = `${finalPrefix}/${storedFilename}`;

  const uploadUrl = generateR2PresignedPutUrl({
    ...cfg,
    key: tempKey,
    contentType: mime,
    contentLength: numericSize,
    expiresIn: DEFAULT_PRESIGN_EXPIRY_SECONDS,
  });

  const uploadToken = signUploadToken({
    tempKey,
    finalKey,
    scope,
    contentType: mime,
    declaredSize: numericSize,
    maxBytes: rule.maxBytes,
    uploaderId,
    isPrivate: rule.isPrivate,
    originalName: sanitizeOriginalName(filename),
    exp: Math.floor(Date.now() / 1000) + DEFAULT_TOKEN_EXPIRY_SECONDS,
  });

  return {
    uploadUrl,
    method: "PUT",
    headers: {
      "Content-Type": mime,
    },
    uploadToken,
    expiresIn: DEFAULT_PRESIGN_EXPIRY_SECONDS,
    maxBytes: rule.maxBytes,
    tempKey,
  };
}

async function deleteTempObject(tempKey: string): Promise<void> {
  try {
    const bucket = getMediaBucket();
    if (bucket) {
      await bucket.delete(tempKey);
    }
  } catch (err: any) {
    console.warn("[PresignUpload] Failed to delete temp object:", tempKey, err?.message || err);
  }
}

export async function finalizePresignedUpload(params: {
  uploadToken: string;
  user: any;
}) {
  const payload = verifyUploadToken(params.uploadToken);
  if (!payload) {
    throw Object.assign(new Error("Invalid or expired uploadToken."), { statusCode: 400 });
  }

  const callerId = Number(params.user?.userId ?? params.user?.id ?? params.user?.user_id ?? 0);
  if (!callerId || callerId !== payload.uploaderId) {
    throw Object.assign(new Error("Forbidden: uploadToken belongs to a different user."), {
      statusCode: 403,
    });
  }

  const bucket = getMediaBucket();
  if (!bucket) {
    throw Object.assign(
      new Error("R2 binding MEDIA_BUCKET is not available for upload verification."),
      { statusCode: 503 }
    );
  }

  // 1. Verify existence and exact size WITHOUT buffering the full file
  const head = await bucket.head(payload.tempKey);
  if (!head) {
    throw Object.assign(new Error("Uploaded file not found in temporary storage."), { statusCode: 404 });
  }
  const actualSize = head.size;

  if (actualSize <= 0 || actualSize > payload.maxBytes || actualSize !== payload.declaredSize) {
    await deleteTempObject(payload.tempKey);
    throw Object.assign(
      new Error(`Invalid uploaded file size (${actualSize} bytes; expected ${payload.declaredSize} bytes, max ${payload.maxBytes}). Temporary file deleted.`),
      { statusCode: 400 }
    );
  }

  // 2. Read ONLY the header bytes needed for magic-byte verification (never full 50MB!)
  const sampleLen =
    payload.contentType === "text/plain" || payload.contentType === "text/csv" ? 4096 : 64;
  const partial = await bucket.get(payload.tempKey, {
    range: { offset: 0, length: Math.min(sampleLen, actualSize) },
  });
  if (!partial) {
    throw Object.assign(new Error("Failed to read uploaded file header."), { statusCode: 404 });
  }
  const headerBuf = Buffer.from(await partial.arrayBuffer());

  if (!verifyMagicBytes(headerBuf, payload.contentType)) {
    await deleteTempObject(payload.tempKey);
    throw Object.assign(
      new Error(`File content does not match declared type '${payload.contentType}'. Temporary file deleted.`),
      { statusCode: 400 }
    );
  }

  // 3. Stream-promote object from tmp-uploads/ to final key (no full-file JS Buffer!)
  const obj = await bucket.get(payload.tempKey);
  if (!obj || !obj.body) {
    throw Object.assign(new Error("Temporary file missing."), { statusCode: 404 });
  }

  const cacheControl = payload.isPrivate ? "private, no-store" : "public, max-age=604800";
  await bucket.put(payload.finalKey, obj.body, {
    httpMetadata: { contentType: payload.contentType, cacheControl },
    customMetadata: {
      originalName: payload.originalName,
      uploaderId: String(payload.uploaderId),
    },
  });
  await bucket.delete(payload.tempKey);

  const filename = path.basename(payload.finalKey);
  const dbPath = `/uploads/${payload.finalKey}`;
  const publicOrSignedUrl = payload.isPrivate
    ? signPrivateMediaUrl(dbPath)
    : buildPublicMediaUrl(dbPath);

  return {
    filename,
    key: payload.finalKey,
    db_path: dbPath,
    url: publicOrSignedUrl,
    size: actualSize,
    contentType: payload.contentType,
    isPrivate: payload.isPrivate,
    originalName: payload.originalName,
  };
}

export async function abortPresignedUpload(params: {
  uploadToken: string;
  user: any;
}): Promise<{ deleted: boolean }> {
  const payload = verifyUploadToken(params.uploadToken);
  if (!payload) {
    throw Object.assign(new Error("Invalid or expired uploadToken."), { statusCode: 400 });
  }
  const callerId = Number(params.user?.userId ?? params.user?.id ?? params.user?.user_id ?? 0);
  if (!callerId || callerId !== payload.uploaderId) {
    throw Object.assign(new Error("Forbidden"), { statusCode: 403 });
  }
  await deleteTempObject(payload.tempKey);
  return { deleted: true };
}

/**
 * Deletes abandoned objects under `tmp-uploads/` older than `maxAgeMs`.
 * Ready to be called by a future Cloudflare Cron Trigger (scheduled handler).
 */
export async function cleanupAbandonedTempUploads(
  maxAgeMs = 60 * 60 * 1000
): Promise<{ deletedCount: number }> {
  if (!isR2Available()) return { deletedCount: 0 };
  const bucket = getMediaBucket();
  if (!bucket || typeof bucket.list !== "function") return { deletedCount: 0 };

  const cutoff = Date.now() - maxAgeMs;
  let cursor: string | undefined;
  let deletedCount = 0;

  do {
    const res = await bucket.list({ prefix: TEMP_UPLOAD_PREFIX, limit: 500, cursor });
    const expired = res.objects
      .filter((o) => o.uploaded && o.uploaded.getTime() < cutoff)
      .map((o) => o.key);

    if (expired.length > 0) {
      await bucket.delete(expired);
      deletedCount += expired.length;
    }

    cursor = res.truncated ? res.cursor : undefined;
  } while (cursor);

  return { deletedCount };
}
