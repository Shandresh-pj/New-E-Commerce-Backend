import fs from "fs";
import path from "path";
import crypto from "crypto";
import type { OutputInfo } from "sharp";
import multer, { FileFilterCallback } from "multer";
import { Request } from "express";
import { getUploadSubdir, buildPublicMediaUrl } from "../config/storage";

let cachedSharp: any | null | undefined;
function getSharp(): any | null {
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

const BANNER_UPLOAD_DIR = path.resolve(getUploadSubdir("images", "banners"));

function ensureDir(): void {
  if (!fs.existsSync(BANNER_UPLOAD_DIR)) {
    fs.mkdirSync(BANNER_UPLOAD_DIR, { recursive: true });
  }
}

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
   * Optimizes an uploaded image buffer into WebP via sharp and stores it on disk
   * (or returns the CDN-prefixed URL when BANNER_CDN_BASE_URL is configured).
   * Never stores binary data in PostgreSQL.
   */
  static async processAndSave(
    file: Express.Multer.File,
    variant: "desktop" | "mobile" | "tablet" = "desktop"
  ): Promise<OptimizedBannerAsset> {
    ensureDir();

    const target = VARIANT_DIMENSIONS[variant] || VARIANT_DIMENSIONS.desktop;
    const uniqueId = `${Date.now()}-${crypto.randomBytes(12).toString("hex")}`;
    const filename = `banner-${variant}-${uniqueId}.webp`;
    const outputPath = path.resolve(path.join(BANNER_UPLOAD_DIR, filename));

    // Path traversal defense
    if (!outputPath.startsWith(BANNER_UPLOAD_DIR + path.sep)) {
      throw Object.assign(new Error("Invalid upload destination path."), { statusCode: 400 });
    }

    const sharp = getSharp();
    if (!sharp) {
      const fallbackExt = path.extname(file.originalname || "").toLowerCase() || ".bin";
      const fallbackFilename = `banner-${variant}-${uniqueId}${fallbackExt}`;
      const fallbackPath = path.resolve(path.join(BANNER_UPLOAD_DIR, fallbackFilename));
      if (!fallbackPath.startsWith(BANNER_UPLOAD_DIR + path.sep)) {
        throw Object.assign(new Error("Invalid upload destination path."), { statusCode: 400 });
      }
      await fs.promises.writeFile(fallbackPath, file.buffer);
      const relUrl = `/uploads/images/banners/${fallbackFilename}`;
      return {
        variant,
        url: buildPublicMediaUrl(relUrl),
        filename: fallbackFilename,
        width: target.width,
        height: target.height,
        sizeBytes: file.buffer.length,
        format: fallbackExt.replace(/^\./, ""),
        originalName: path.basename(file.originalname || fallbackFilename),
      };
    }

    let optimized: OutputInfo;
    try {
      optimized = await sharp(file.buffer)
        .rotate()
        .resize({
          width: target.width,
          height: target.height,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: 82 })
        .toFile(outputPath);
    } catch (err: any) {
      try {
        if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
      } catch {
        // ignore cleanup errors
      }
      throw Object.assign(
        new Error(`Invalid or corrupted image file: ${err?.message || "unable to decode image."}`),
        { statusCode: 400 }
      );
    }

    const relativeUrl = `/uploads/images/banners/${filename}`;
    const finalUrl = buildPublicMediaUrl(relativeUrl);

    return {
      variant,
      url: finalUrl,
      filename,
      width: optimized.width,
      height: optimized.height,
      sizeBytes: optimized.size,
      format: optimized.format,
      originalName: path.basename(file.originalname || filename),
    };
  }
}
