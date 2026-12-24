import fs from "fs";
import path from "path";
import multer, { FileFilterCallback } from "multer";
import { Request } from "express";
import { UPLOADS_ROOT, buildPublicMediaUrl } from "../config/storage";
import { isR2Available, putMediaObject } from "../config/r2";
import {
  verifyMagicBytes,
  generateSafeFilename,
  sanitizeOriginalName,
  readImageDimensions,
} from "../utils/fileValidation";

const isWorkerRuntime =
  (typeof navigator === "object" &&
    navigator !== null &&
    navigator.userAgent === "Cloudflare-Workers") ||
  typeof (globalThis as any).WebSocketPair === "function";

let cachedSharp: any | null | undefined;
function getSharp(): any | null {
  if (isWorkerRuntime) return null;
  if (cachedSharp !== undefined) return cachedSharp;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require("sharp");
    const fn = typeof mod === "function" ? mod : mod?.default;
    cachedSharp = typeof fn === "function" ? fn : null;
  } catch {
    cachedSharp = null;
  }
  return cachedSharp;
}

const ALLOWED_BANNER_MIMES: Record<string, string[]> = {
  "image/jpeg": [".jpg", ".jpeg"],
  "image/jpg": [".jpg", ".jpeg"],
  "image/pjpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "image/x-png": [".png"],
  "image/webp": [".webp"],
  "image/avif": [".avif"],
};

const DEFAULT_MAX_FILE_SIZE_MB = 5;

export const bannerImageMulter = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: (Number(process.env.BANNER_MAX_UPLOAD_MB) || DEFAULT_MAX_FILE_SIZE_MB) * 1024 * 1024,
    files: 3,
  },
  fileFilter: (_req: Request, file: Express.Multer.File, cb: FileFilterCallback) => {
    const allowedExts = ALLOWED_BANNER_MIMES[file.mimetype];
    if (!allowedExts) {
      const err = new Error(
        `Unsupported image format '${file.mimetype}'. Allowed: JPEG, PNG, WebP, AVIF.`
      );
      (err as any).statusCode = 400;
      cb(err);
      return;
    }

    const ext = path.extname(file.originalname || "").toLowerCase();
    if (!allowedExts.includes(ext)) {
      const err = new Error(
        `File extension '${ext}' does not match MIME type '${file.mimetype}'.`
      );
      (err as any).statusCode = 400;
      cb(err);
      return;
    }

    cb(null, true);
  },
});

export interface OptimizedBannerAsset {
  variant: "desktop" | "mobile" | "tablet";
  url: string;
  filename: string;
  width: number;
  height: number;
  sizeBytes: number;
  format: string;
  originalName: string;
}

const VARIANT_DIMENSIONS: Record<"desktop" | "mobile" | "tablet", { width: number; height: number }> = {
  desktop: { width: 1920, height: 800 },
  tablet: { width: 1200, height: 600 },
  mobile: { width: 900, height: 600 },
};

export class BannerUploadService {
  /**
   * Validates image content via magic bytes and saves directly to Cloudflare R2
   * (or local disk only when R2 is unavailable in Node.js dev).
   * No native `sharp` dependency is used on Workers.
   */
  static async processAndSave(
    file: Express.Multer.File,
    variant: "desktop" | "mobile" | "tablet" = "desktop"
  ): Promise<OptimizedBannerAsset> {
    if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
      throw Object.assign(new Error("Uploaded image buffer is empty."), { statusCode: 400 });
    }

    if (!verifyMagicBytes(file.buffer, file.mimetype)) {
      throw Object.assign(
        new Error(`File content does not match declared image type '${file.mimetype}'.`),
        { statusCode: 400 }
      );
    }

    const target = VARIANT_DIMENSIONS[variant] || VARIANT_DIMENSIONS.desktop;
    const ext = path.extname(file.originalname || "").toLowerCase() || ".bin";
    const filename = generateSafeFilename(`banner-${variant}`, ext);
    const r2Key = `images/banners/${filename}`;
    const dims = readImageDimensions(file.buffer, file.mimetype);
    const safeOriginal = sanitizeOriginalName(file.originalname || filename);

    if (isWorkerRuntime || isR2Available()) {
      await putMediaObject(r2Key, file.buffer, file.mimetype, {
        customMetadata: { originalName: safeOriginal, variant },
      });
      const relativeUrl = `/uploads/images/banners/${filename}`;
      return {
        variant,
        url: buildPublicMediaUrl(relativeUrl),
        filename,
        width: dims?.width ?? target.width,
        height: dims?.height ?? target.height,
        sizeBytes: file.buffer.length,
        format: ext.replace(/^\./, ""),
        originalName: safeOriginal,
      };
    }

    // Node.js path: restore original sharp resize + WebP optimization to disk
    const bannerDir = path.resolve(path.join(UPLOADS_ROOT, "images", "banners"));
    if (!fs.existsSync(bannerDir)) {
      fs.mkdirSync(bannerDir, { recursive: true });
    }

    const sharp = getSharp();
    if (sharp) {
      const webpName = generateSafeFilename(`banner-${variant}`, ".webp");
      const webpPath = path.resolve(path.join(bannerDir, webpName));
      if (!webpPath.startsWith(bannerDir + path.sep)) {
        throw Object.assign(new Error("Invalid upload destination path."), { statusCode: 400 });
      }
      try {
        const optimized = await sharp(file.buffer)
          .rotate()
          .resize({
            width: target.width,
            height: target.height,
            fit: "inside",
            withoutEnlargement: true,
          })
          .webp({ quality: 82 })
          .toFile(webpPath);
        return {
          variant,
          url: buildPublicMediaUrl(`/uploads/images/banners/${webpName}`),
          filename: webpName,
          width: optimized.width || target.width,
          height: optimized.height || target.height,
          sizeBytes: optimized.size || file.buffer.length,
          format: optimized.format || "webp",
          originalName: safeOriginal,
        };
      } catch (err: any) {
        try {
          if (fs.existsSync(webpPath)) fs.unlinkSync(webpPath);
        } catch {
          // ignore
        }
        throw Object.assign(
          new Error(`Invalid or corrupted image file: ${err?.message || "unable to decode image."}`),
          { statusCode: 400 }
        );
      }
    }

    const outputPath = path.resolve(path.join(bannerDir, filename));
    if (!outputPath.startsWith(bannerDir + path.sep)) {
      throw Object.assign(new Error("Invalid upload destination path."), { statusCode: 400 });
    }
    await fs.promises.writeFile(outputPath, file.buffer);

    return {
      variant,
      url: buildPublicMediaUrl(`/uploads/images/banners/${filename}`),
      filename,
      width: dims?.width ?? target.width,
      height: dims?.height ?? target.height,
      sizeBytes: file.buffer.length,
      format: ext.replace(/^\./, ""),
      originalName: safeOriginal,
    };
  }
}
