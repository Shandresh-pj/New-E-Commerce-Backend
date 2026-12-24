import multer, { FileFilterCallback } from "multer";
import path from "path";
import fs from "fs";
import { Request } from "express";
import { UPLOADS_ROOT } from "../config/storage";
import { isR2Available, putMediaObject, deleteMediaObject } from "../config/r2";
import {
  verifyMagicBytes,
  generateSafeFilename,
  sanitizeOriginalName,
} from "./fileValidation";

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

// =============================================================================
// SECURITY-HARDENED FILE UPLOAD
// =============================================================================
// - Node.js (!isWorkerRuntime): uses multer.diskStorage (streaming to disk) +
//   real `sharp` compression + magic-byte content validation.
// - Cloudflare Workers (isWorkerRuntime): uses multer.memoryStorage() +
//   magic-byte validation + direct Cloudflare R2 (MEDIA_BUCKET) persistence.
// - Zero fs.mkdirSync at module load time on Workers.
// =============================================================================

// ---------------------------------------------------------------------------
// MIME TYPE → ALLOWED EXTENSIONS MAPPING
// Used to cross-validate browser-supplied MIME against actual file extension.
// ---------------------------------------------------------------------------
const MIME_TO_EXTENSIONS: Record<string, string[]> = {
  // Images (SVG intentionally excluded — XSS risk)
  "image/jpeg":          [".jpg", ".jpeg"],
  "image/jpg":           [".jpg", ".jpeg"],
  "image/pjpeg":         [".jpg", ".jpeg"],
  "image/png":           [".png"],
  "image/x-png":         [".png"],
  "image/webp":          [".webp"],
  "image/gif":           [".gif"],
  "image/bmp":           [".bmp"],
  "image/tiff":          [".tiff", ".tif"],
  "image/avif":          [".avif"],

  // Videos
  "video/mp4":           [".mp4"],
  "video/mpeg":          [".mpeg", ".mpg"],
  "video/webm":          [".webm"],
  "video/quicktime":     [".mov"],
  "video/x-msvideo":     [".avi"],
  "video/x-matroska":    [".mkv"],
  "video/3gpp":          [".3gp"],
  "video/x-m4v":         [".m4v"],

  // Audio
  "audio/mpeg":          [".mp3"],
  "audio/mp3":           [".mp3"],
  "audio/wav":           [".wav"],
  "audio/x-wav":         [".wav"],
  "audio/ogg":           [".ogg", ".oga", ".opus"],
  "audio/opus":          [".opus"],
  "audio/aac":           [".aac"],
  "audio/flac":          [".flac"],
  "audio/mp4":           [".m4a", ".mp4"],
  "audio/x-m4a":         [".m4a"],
  "audio/webm":          [".webm"],

  // Documents
  "application/pdf":     [".pdf"],
  "application/msword":  [".doc"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
  "application/vnd.ms-excel":                                                [".xls"],
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":       [".xlsx"],
  "application/vnd.ms-powerpoint":                                           [".ppt"],
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": [".pptx"],
  "text/plain":          [".txt"],
  "text/csv":            [".csv"],

  // Archives (opt-in only via uploadArchive export)
  "application/zip":              [".zip"],
  "application/x-rar-compressed": [".rar"],
  "application/x-7z-compressed":  [".7z"],
  "application/gzip":             [".gz"],
};

// ---------------------------------------------------------------------------
// FILE TYPE GROUPS (MIME types only — extensions validated separately)
// ---------------------------------------------------------------------------
export const FILE_TYPES = {
  // SVG intentionally excluded — SVG can contain embedded <script> tags (stored XSS)
  IMAGES: [
    "image/jpeg", "image/jpg", "image/pjpeg", "image/png", "image/x-png",
    "image/webp", "image/gif", "image/bmp", "image/tiff", "image/avif",
  ],

  VIDEOS: [
    "video/mp4", "video/mpeg", "video/webm", "video/quicktime",
    "video/x-msvideo", "video/x-matroska", "video/3gpp", "video/x-m4v",
  ],

  AUDIOS: [
    "audio/mpeg", "audio/mp3", "audio/wav", "audio/x-wav",
    "audio/ogg", "audio/opus", "audio/aac", "audio/flac",
    "audio/mp4", "audio/x-m4a", "audio/webm",
  ],

  DOCUMENTS: [
    "application/pdf",
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.ms-excel",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.ms-powerpoint",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "text/plain",
    "text/csv",
  ],

  ARCHIVES: [
    "application/zip",
    "application/x-rar-compressed",
    "application/x-7z-compressed",
    "application/gzip",
  ],
};

// Default allowed types for generic uploader — no archives (opt-in only)
export const ALL_FILES = [
  ...FILE_TYPES.IMAGES,
  ...FILE_TYPES.VIDEOS,
  ...FILE_TYPES.AUDIOS,
  ...FILE_TYPES.DOCUMENTS,
];

// ---------------------------------------------------------------------------
// TYPES
// ---------------------------------------------------------------------------
interface UploadOptions {
  folder?: string;
  forceFolder?: string;
  maxSize?: number;
  maxFiles?: number;
  allowedMimeTypes?: string[];
  compressImages?: boolean;
}

// ---------------------------------------------------------------------------
// SECURITY: Sanitize filename — strip special chars, prevent path traversal
// ---------------------------------------------------------------------------
const sanitizeFilename = (filename: string): string => {
  const base = path.basename(filename);
  const ext  = path.extname(base).toLowerCase();
  const name = path
    .basename(base, path.extname(base))
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .slice(0, 64);

  return `${name}${ext}`;
};

// ---------------------------------------------------------------------------
// SECURITY: Validate that the file extension matches the declared MIME type.
// This blocks polyglot attacks (e.g., shell.php uploaded as image/jpeg).
// ---------------------------------------------------------------------------
export function isExtensionAllowedForMime(filename: string, mimetype: string): boolean {
  const ext = path.extname(filename).toLowerCase();
  const allowedExts = MIME_TO_EXTENSIONS[mimetype];
  if (!allowedExts) return false;          // MIME not in our map — reject
  return allowedExts.includes(ext);
}

// ---------------------------------------------------------------------------
// IMAGE COMPRESSOR (Sharp on Node.js only; skipped on Cloudflare Workers)
// ---------------------------------------------------------------------------
const COMPRESSIBLE_IMAGE_FORMATS = new Set([".jpg", ".jpeg", ".png", ".webp", ".avif"]);

export const compressImage = async (filePath: string): Promise<void> => {
  const sharp = getSharp();
  if (!sharp) {
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  if (!COMPRESSIBLE_IMAGE_FORMATS.has(ext)) {
    return;
  }

  const tempPath = `${filePath}.${generateSafeFilename("tmp", "")}.tmp`;
  try {
    const inputBuffer = await fs.promises.readFile(filePath);
    if (!inputBuffer || inputBuffer.length === 0) return;

    let pipeline = sharp(inputBuffer).rotate();
    if (ext === ".jpg" || ext === ".jpeg") {
      pipeline = pipeline.jpeg({ quality: 80, progressive: true });
    } else if (ext === ".png") {
      pipeline = pipeline.png({ compressionLevel: 8, adaptiveFiltering: true });
    } else if (ext === ".webp") {
      pipeline = pipeline.webp({ quality: 82 });
    } else if (ext === ".avif") {
      pipeline = pipeline.avif({ quality: 75 });
    }

    const outputBuffer = await pipeline.toBuffer();
    if (!outputBuffer || outputBuffer.length === 0) return;

    if (outputBuffer.length < inputBuffer.length) {
      await fs.promises.writeFile(tempPath, outputBuffer);
      await fs.promises.rename(tempPath, filePath);
    }
  } catch (error) {
    console.error(`[Upload] Image compression skipped for ${path.basename(filePath)}:`, error);
  } finally {
    try {
      if (fs.existsSync(tempPath)) await fs.promises.unlink(tempPath);
    } catch {
      // ignore cleanup errors
    }
  }
};

export const cleanupUploadedFiles = async (req: any): Promise<void> => {
  const targets: string[] = [];
  if (req?.file?.path) targets.push(req.file.path);
  if (req?.files) {
    if (Array.isArray(req.files)) {
      for (const f of req.files) {
        if (f?.path) targets.push(f.path);
      }
    } else {
      for (const fieldName of Object.keys(req.files)) {
        const list = req.files[fieldName];
        if (Array.isArray(list)) {
          for (const f of list) {
            if (f?.path) targets.push(f.path);
          }
        }
      }
    }
  }

  for (const p of targets) {
    try {
      if (isR2Available()) {
        await deleteMediaObject(p);
      } else if (fs.existsSync(p)) {
        await fs.promises.unlink(p);
      }
    } catch {
      // ignore cleanup errors
    }
  }
};

// ---------------------------------------------------------------------------
// MAIN FACTORY (Node.js: diskStorage + sharp | Workers: memoryStorage + R2)
// ---------------------------------------------------------------------------
export const createUploader = (options: UploadOptions = {}) => {
  const {
    folder            = "uploads",
    forceFolder,
    maxSize           = 10 * 1024 * 1024,  // 10MB default
    maxFiles          = 15,
    allowedMimeTypes  = ALL_FILES,
    compressImages    = true,
  } = options;

  const uploadPath =
    folder === "uploads"
      ? UPLOADS_ROOT
      : path.resolve(path.join(process.cwd(), folder));

  const resolveSubFolder = (mimetype: string): string => {
    if (forceFolder) return forceFolder;
    if (FILE_TYPES.IMAGES.includes(mimetype))    return "images";
    if (FILE_TYPES.VIDEOS.includes(mimetype))    return "videos";
    if (FILE_TYPES.AUDIOS.includes(mimetype))    return "audios";
    if (FILE_TYPES.DOCUMENTS.includes(mimetype)) return "documents";
    return "documents";
  };

  if (!isWorkerRuntime) {
    try {
      if (!fs.existsSync(uploadPath)) {
        fs.mkdirSync(uploadPath, { recursive: true });
      }
    } catch {
      // ignore
    }
  }

  const storage = isWorkerRuntime
    ? multer.memoryStorage()
    : multer.diskStorage({
        destination: (_req: Request, file: Express.Multer.File, cb) => {
          const subFolder = resolveSubFolder(file.mimetype);
          const dest = path.resolve(path.join(uploadPath, subFolder));
          if (dest !== uploadPath && !dest.startsWith(uploadPath + path.sep)) {
            const err = new Error("Invalid upload destination");
            (err as any).statusCode = 400;
            cb(err, "");
            return;
          }
          try {
            if (!fs.existsSync(dest)) {
              fs.mkdirSync(dest, { recursive: true });
            }
          } catch {
            // ignore
          }
          cb(null, dest);
        },
        filename: (_req: Request, file: Express.Multer.File, cb) => {
          const ext = path.extname(file.originalname || "").toLowerCase();
          cb(null, sanitizeFilename(generateSafeFilename("", ext)));
        },
      });

  const fileFilter = (_req: Request, file: Express.Multer.File, cb: FileFilterCallback) => {
    if (!allowedMimeTypes.includes(file.mimetype)) {
      const err = new Error(`File type not allowed: ${file.mimetype}`);
      (err as any).statusCode = 400;
      cb(err);
      return;
    }

    if (!isExtensionAllowedForMime(file.originalname, file.mimetype)) {
      const actualExt = path.extname(file.originalname || "").toLowerCase() || "(none)";
      const err = new Error(
        `File extension does not match its type. ` +
        `Expected extension for ${file.mimetype}, got: ${actualExt}`
      );
      (err as any).statusCode = 400;
      cb(err);
      return;
    }

    cb(null, true);
  };

  const upload = multer({
    storage,
    fileFilter,
    limits: {
      fileSize: maxSize,
      files: maxFiles,
    },
  });

  // --- Content validation (magic bytes) + R2 upload (Workers) / sharp compression (Node) ---
  const compressor = async (req: any, res: any, next: any) => {
    const uploadedSoFar: string[] = [];
    try {
      const allFiles: Express.Multer.File[] = [];
      if (req.file) allFiles.push(req.file);
      if (req.files) {
        if (Array.isArray(req.files)) {
          allFiles.push(...req.files);
        } else {
          for (const fieldName of Object.keys(req.files)) {
            const fileList = (req.files as any)[fieldName];
            if (Array.isArray(fileList)) allFiles.push(...fileList);
          }
        }
      }

      if (allFiles.length === 0) return next();

      if (isWorkerRuntime || isR2Available()) {
        // Workers / R2 path: validate magic bytes in memory BEFORE writing anything
        for (const file of allFiles) {
          if (!Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
            return res.status(400).json({ success: false, message: "Uploaded file is empty." });
          }
          if (!verifyMagicBytes(file.buffer, file.mimetype)) {
            return res.status(400).json({
              success: false,
              message: `File content does not match declared type '${file.mimetype}'.`,
            });
          }
        }

        for (const file of allFiles) {
          const subFolder = resolveSubFolder(file.mimetype);
          const ext = path.extname(file.originalname || "").toLowerCase();
          const safeName = sanitizeFilename(generateSafeFilename("", ext));
          const r2Key = `${subFolder}/${safeName}`;

          await putMediaObject(r2Key, file.buffer, file.mimetype, {
            customMetadata: {
              originalName: sanitizeOriginalName(file.originalname),
              uploaderId: String(req.user?.userId || req.user?.id || ""),
            },
          });
          file.filename = safeName;
          file.destination = subFolder;
          file.path = r2Key;
          uploadedSoFar.push(r2Key);
        }
      } else {
        // Node.js disk path: validate header bytes (max 4KB read — no 50MB RAM spike)
        for (const file of allFiles) {
          const fd = await fs.promises.open(file.path, "r");
          try {
            const headBuf = Buffer.alloc(4096);
            const { bytesRead } = await fd.read(headBuf, 0, 4096, 0);
            const sample = headBuf.subarray(0, bytesRead);
            if (bytesRead === 0 || !verifyMagicBytes(sample, file.mimetype)) {
              await cleanupUploadedFiles(req);
              return res.status(400).json({
                success: false,
                message: `File content does not match declared type '${file.mimetype}'.`,
              });
            }
          } finally {
            await fd.close();
          }
        }

        if (compressImages) {
          for (const file of allFiles) {
            if (FILE_TYPES.IMAGES.includes(file.mimetype)) {
              await compressImage(file.path);
            }
          }
        }
      }

      next();
    } catch (error) {
      for (const p of uploadedSoFar) {
        try {
          if (isR2Available()) await deleteMediaObject(p);
          else if (fs.existsSync(p)) await fs.promises.unlink(p);
        } catch {
          // ignore
        }
      }
      next(error);
    }
  };

  return { upload, compressor };
};

// ---------------------------------------------------------------------------
// READY-TO-USE EXPORTS
// ---------------------------------------------------------------------------

export const uploadImage = createUploader({
  allowedMimeTypes: FILE_TYPES.IMAGES,
  maxSize: 10 * 1024 * 1024,   // 10MB
});

export const uploadDocument = createUploader({
  allowedMimeTypes: FILE_TYPES.DOCUMENTS,
  forceFolder: "documents",
  maxSize: 20 * 1024 * 1024,   // 20MB for docs
  compressImages: false,
});

// Private employee documents (always stored under private `documents/` prefix, even for ID photos)
export const uploadEmployeeDocument = createUploader({
  allowedMimeTypes: [...FILE_TYPES.DOCUMENTS, ...FILE_TYPES.IMAGES],
  forceFolder: "documents",
  maxSize: 20 * 1024 * 1024,   // 20MB
  compressImages: false,
});

export const uploadVideo = createUploader({
  allowedMimeTypes: FILE_TYPES.VIDEOS,
  maxSize: 50 * 1024 * 1024,   // 50MB for video (explicit opt-in)
  compressImages: false,
});

export const uploadAny = createUploader({
  allowedMimeTypes: ALL_FILES,
  maxSize: 10 * 1024 * 1024,
});

// Product media uploader — supports images (compressed format-safely) and videos up to 50MB
export const uploadProductMedia = createUploader({
  allowedMimeTypes: [...FILE_TYPES.IMAGES, ...FILE_TYPES.VIDEOS],
  maxSize: 50 * 1024 * 1024,
  maxFiles: 12,
  compressImages: true,
});

// SECURITY NOTE: SVG upload for TRUSTED INTERNAL USE ONLY.
// SVG files can contain embedded <script> tags which execute in browsers
// when the SVG is opened directly (stored XSS). Only enable for admin routes
// where the output is never served directly to end users.
export const uploadSvg = createUploader({
  allowedMimeTypes: ["image/svg+xml"],
  maxSize: 1 * 1024 * 1024,
  compressImages: false,
});

// Archive uploads — explicit opt-in (not included in ALL_FILES)
export const uploadArchive = createUploader({
  allowedMimeTypes: FILE_TYPES.ARCHIVES,
  maxSize: 50 * 1024 * 1024,
  compressImages: false,
});
