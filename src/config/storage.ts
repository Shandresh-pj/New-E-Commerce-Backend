import fs from "fs";
import path from "path";

/**
 * Centralized upload storage configuration.
 *
 * On cloud hosts with ephemeral container disks (e.g., Render without a mounted disk),
 * files written inside `process.cwd()/uploads` are wiped on every restart/redeploy/crash.
 *
 * Set `UPLOADS_DIR` in your environment to a persistent mount path (e.g., `/var/data/uploads`)
 * so uploaded images, videos, audios, banners, chat attachments, and invoices survive restarts.
 */
const DEFAULT_UPLOADS_ROOT = path.resolve(path.join(process.cwd(), "uploads"));

export const UPLOADS_ROOT: string = process.env.UPLOADS_DIR
  ? path.resolve(process.env.UPLOADS_DIR)
  : DEFAULT_UPLOADS_ROOT;

export const IS_CUSTOM_UPLOADS_DIR: boolean = Boolean(
  process.env.UPLOADS_DIR && process.env.UPLOADS_DIR.trim().length > 0
);

export const UPLOAD_SUBDIRS = [
  "images",
  path.join("images", "banners"),
  "videos",
  "audios",
  "documents",
  "chats",
  "invoices",
] as const;

export function getUploadSubdir(...segments: string[]): string {
  const dir = path.resolve(path.join(UPLOADS_ROOT, ...segments));
  if (dir !== UPLOADS_ROOT && !dir.startsWith(UPLOADS_ROOT + path.sep)) {
    throw Object.assign(new Error("Invalid upload directory path."), { statusCode: 400 });
  }
  try {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  } catch {
    // Serverless runtimes (e.g. Cloudflare Workers) have no writable local disk.
  }
  return dir;
}

/**
 * Ensures root and all media subdirectories exist and are writable.
 * Logs a clear warning in production when running on default ephemeral path.
 */
export function ensureUploadDirectories(): { root: string; writable: boolean; persistentConfigured: boolean } {
  if (!fs.existsSync(UPLOADS_ROOT)) {
    fs.mkdirSync(UPLOADS_ROOT, { recursive: true });
  }

  for (const sub of UPLOAD_SUBDIRS) {
    const full = path.join(UPLOADS_ROOT, sub);
    if (!fs.existsSync(full)) {
      fs.mkdirSync(full, { recursive: true });
    }
  }

  let writable = true;
  try {
    fs.accessSync(UPLOADS_ROOT, fs.constants.W_OK);
  } catch {
    writable = false;
    console.error(`[Storage] ERROR: Upload directory is not writable: ${UPLOADS_ROOT}`);
  }

  if (process.env.NODE_ENV === "production" && !IS_CUSTOM_UPLOADS_DIR) {
    console.warn(
      "[Storage] WARNING: UPLOADS_DIR is not set in production. " +
      "Uploads are stored on local ephemeral disk and WILL BE LOST on restart/redeploy/crash. " +
      "Attach a persistent disk and set UPLOADS_DIR (e.g. /var/data/uploads) or use cloud object storage (R2/S3/Cloudinary)."
    );
  }

  return { root: UPLOADS_ROOT, writable, persistentConfigured: IS_CUSTOM_UPLOADS_DIR };
}

/**
 * Resolves a requested relative path safely inside UPLOADS_ROOT.
 * Returns null if path traversal is attempted.
 */
export function resolveSafeUploadPath(relativePath: string): string | null {
  const resolved = path.resolve(path.join(UPLOADS_ROOT, relativePath));
  if (resolved === UPLOADS_ROOT || resolved.startsWith(UPLOADS_ROOT + path.sep)) {
    return resolved;
  }
  return null;
}

/**
 * Returns a public URL for a stored relative upload path (e.g. `/uploads/images/a.webp`).
 * Prepends `MEDIA_PUBLIC_BASE_URL` or `BANNER_CDN_BASE_URL` when configured.
 */
export function buildPublicMediaUrl(relativeUrl: string): string {
  const cleanRel = relativeUrl.startsWith("/") ? relativeUrl : `/${relativeUrl}`;
  const cdnBase = (
    process.env.MEDIA_PUBLIC_BASE_URL ||
    process.env.BANNER_CDN_BASE_URL ||
    ""
  ).replace(/\/+$/, "");
  return cdnBase ? `${cdnBase}${cleanRel}` : cleanRel;
}

export function getStorageHealthStatus(): { mode: string; writable: boolean } {
  let writable = true;
  try {
    if (!fs.existsSync(UPLOADS_ROOT)) {
      fs.mkdirSync(UPLOADS_ROOT, { recursive: true });
    }
    fs.accessSync(UPLOADS_ROOT, fs.constants.W_OK);
  } catch {
    writable = false;
  }
  return {
    mode: IS_CUSTOM_UPLOADS_DIR ? "persistent_configured" : "local_default",
    writable,
  };
}
