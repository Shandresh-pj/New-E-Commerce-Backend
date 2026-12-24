import crypto from "crypto";
import path from "path";

/**
 * Pure-JS file content validation (magic bytes), safe filename generation,
 * and lightweight image dimension parsing (no native `sharp` required).
 */

const SAFE_STORED_FILENAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,180}$/;

export function isSafeStoredFilename(filename: string): boolean {
  if (!filename || typeof filename !== "string") return false;
  if (filename.includes("..") || filename.includes("/") || filename.includes("\\") || filename.includes("\0")) {
    return false;
  }
  return SAFE_STORED_FILENAME_RE.test(filename);
}

export function generateSafeFilename(prefix: string, extension: string): string {
  const safeExt = (extension || "").toLowerCase().replace(/[^a-z0-9.]/g, "");
  const normalizedExt = safeExt && safeExt.startsWith(".") ? safeExt : "";
  const safePrefix = prefix ? `${prefix.replace(/[^a-zA-Z0-9_-]/g, "")}-` : "";
  return `${safePrefix}${Date.now()}-${crypto.randomBytes(16).toString("hex")}${normalizedExt}`;
}

export function sanitizeOriginalName(originalname: string | undefined): string {
  const base = path.basename(originalname || "file");
  return base.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
}

function startsWithBytes(buf: Buffer, sig: number[], offset = 0): boolean {
  if (buf.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i++) {
    if (buf[offset + i] !== sig[i]) return false;
  }
  return true;
}

function asciiAt(buf: Buffer, offset: number, length: number): string {
  if (buf.length < offset + length) return "";
  return buf.subarray(offset, offset + length).toString("ascii");
}

function isIsoBmff(buf: Buffer): boolean {
  return buf.length >= 12 && asciiAt(buf, 4, 4) === "ftyp";
}

function getIsoBmffBrands(buf: Buffer): string[] {
  if (!isIsoBmff(buf)) return [];
  const boxSize = Math.min(buf.readUInt32BE(0) || 32, buf.length, 64);
  const brands: string[] = [asciiAt(buf, 8, 4)];
  for (let off = 16; off + 4 <= boxSize; off += 4) {
    brands.push(asciiAt(buf, off, 4));
  }
  return brands;
}

function isSafeTextContent(buf: Buffer): boolean {
  // Reject binary / NUL bytes
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0x00) return false;
  }
  // Reject common executable/script disguises
  if (startsWithBytes(buf, [0x4d, 0x5a])) return false; // MZ (Windows PE)
  if (startsWithBytes(buf, [0x7f, 0x45, 0x4c, 0x46])) return false; // ELF
  if (startsWithBytes(buf, [0x25, 0x50, 0x44, 0x46])) return false; // PDF disguised as txt
  const head = buf.subarray(0, 512).toString("utf8").trimStart().toLowerCase();
  if (
    head.startsWith("<?php") ||
    head.startsWith("<script") ||
    head.startsWith("<!doctype html") ||
    head.startsWith("<html")
  ) {
    return false;
  }
  return true;
}

/**
 * Verifies that `buf` matches the expected binary signature for `mimetype`.
 * Prevents spoofed uploads (e.g. HTML/PHP/EXE renamed to .jpg or .pdf).
 */
export function verifyMagicBytes(buf: Buffer, mimetype: string): boolean {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return false;
  const mime = (mimetype || "").toLowerCase().trim();

  switch (mime) {
    // ── Images ─────────────────────────────────────────────────────────────
    case "image/jpeg":
    case "image/jpg":
    case "image/pjpeg":
      return startsWithBytes(buf, [0xff, 0xd8, 0xff]);

    case "image/png":
    case "image/x-png":
      return startsWithBytes(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    case "image/gif": {
      const hdr = asciiAt(buf, 0, 6);
      return hdr === "GIF87a" || hdr === "GIF89a";
    }

    case "image/webp":
      return asciiAt(buf, 0, 4) === "RIFF" && asciiAt(buf, 8, 4) === "WEBP";

    case "image/bmp":
      return startsWithBytes(buf, [0x42, 0x4d]);

    case "image/tiff":
      return (
        startsWithBytes(buf, [0x49, 0x49, 0x2a, 0x00]) ||
        startsWithBytes(buf, [0x4d, 0x4d, 0x00, 0x2a])
      );

    case "image/avif": {
      const brands = getIsoBmffBrands(buf);
      return brands.some((b) => ["avif", "avis", "mif1", "msf1"].includes(b));
    }

    // ── Videos ─────────────────────────────────────────────────────────────
    case "video/mp4":
    case "video/x-m4v":
    case "video/quicktime":
    case "video/3gpp": {
      if (!isIsoBmff(buf)) return false;
      const brands = getIsoBmffBrands(buf);
      return brands.some((b) => /^(isom|iso2|mp41|mp42|avc1|M4V |M4VP|qt  |3gp|3g2|dash)/.test(b));
    }

    case "video/webm":
    case "video/x-matroska":
    case "audio/webm":
      return startsWithBytes(buf, [0x1a, 0x45, 0xdf, 0xa3]);

    case "video/x-msvideo":
      return asciiAt(buf, 0, 4) === "RIFF" && asciiAt(buf, 8, 4) === "AVI ";

    case "video/mpeg":
      return (
        startsWithBytes(buf, [0x00, 0x00, 0x01, 0xba]) ||
        startsWithBytes(buf, [0x00, 0x00, 0x01, 0xb3])
      );

    // ── Audio ──────────────────────────────────────────────────────────────
    case "audio/mpeg":
    case "audio/mp3":
      return (
        asciiAt(buf, 0, 3) === "ID3" ||
        (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)
      );

    case "audio/wav":
    case "audio/x-wav":
      return asciiAt(buf, 0, 4) === "RIFF" && asciiAt(buf, 8, 4) === "WAVE";

    case "audio/ogg":
    case "audio/opus":
      return asciiAt(buf, 0, 4) === "OggS";

    case "audio/flac":
      return asciiAt(buf, 0, 4) === "fLaC";

    case "audio/aac":
      return (
        asciiAt(buf, 0, 3) === "ID3" ||
        (buf.length >= 2 && buf[0] === 0xff && (buf[1] === 0xf1 || buf[1] === 0xf9))
      );

    case "audio/mp4":
    case "audio/x-m4a": {
      if (!isIsoBmff(buf)) return false;
      const brands = getIsoBmffBrands(buf);
      return brands.some((b) => /^(M4A |M4B |isom|iso2|mp41|mp42|dash)/.test(b));
    }

    // ── Documents ──────────────────────────────────────────────────────────
    case "application/pdf":
      return asciiAt(buf, 0, 5) === "%PDF-";

    case "application/msword":
    case "application/vnd.ms-excel":
    case "application/vnd.ms-powerpoint":
      return startsWithBytes(buf, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    case "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
    case "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    case "application/zip":
      return (
        startsWithBytes(buf, [0x50, 0x4b, 0x03, 0x04]) ||
        startsWithBytes(buf, [0x50, 0x4b, 0x05, 0x06]) ||
        startsWithBytes(buf, [0x50, 0x4b, 0x07, 0x08])
      );

    case "text/plain":
    case "text/csv":
      return isSafeTextContent(buf);

    // ── Archives ───────────────────────────────────────────────────────────
    case "application/x-rar-compressed":
      return startsWithBytes(buf, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07]);

    case "application/x-7z-compressed":
      return startsWithBytes(buf, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]);

    case "application/gzip":
      return startsWithBytes(buf, [0x1f, 0x8b]);

    default:
      return false;
  }
}

/**
 * Best-effort image content sniffing for generic binary uploads (/api/media/upload).
 * Rejects executables/HTML/PHP scripts and detects safe image/PDF formats.
 */
export function sniffSafeBinaryMime(buf: Buffer): string | null {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return null;
  if (startsWithBytes(buf, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWithBytes(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (asciiAt(buf, 0, 4) === "RIFF" && asciiAt(buf, 8, 4) === "WEBP") return "image/webp";
  const gifHdr = asciiAt(buf, 0, 6);
  if (gifHdr === "GIF87a" || gifHdr === "GIF89a") return "image/gif";
  if (asciiAt(buf, 0, 5) === "%PDF-") return "application/pdf";
  if (isIsoBmff(buf)) {
    const brands = getIsoBmffBrands(buf);
    if (brands.some((b) => ["avif", "avis", "mif1", "msf1"].includes(b))) return "image/avif";
    if (brands.some((b) => /^(isom|iso2|mp41|mp42|avc1|qt  )/.test(b))) return "video/mp4";
  }
  if (startsWithBytes(buf, [0x1a, 0x45, 0xdf, 0xa3])) return "video/webm";
  return null;
}

/**
 * Lightweight image dimension parser for PNG, GIF, JPEG, and WebP buffers
 * so we don't need native `sharp` just to read width/height.
 */
export function readImageDimensions(buf: Buffer, mimetype: string): { width: number; height: number } | null {
  try {
    const mime = (mimetype || "").toLowerCase();

    // PNG: IHDR chunk starts at byte 8 (4 len + 4 "IHDR" + 4 width + 4 height)
    if ((mime === "image/png" || mime === "image/x-png") && buf.length >= 24) {
      if (asciiAt(buf, 12, 4) === "IHDR") {
        return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
      }
    }

    // GIF: little-endian width/height at offset 6..9
    if (mime === "image/gif" && buf.length >= 10) {
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    }

    // JPEG: scan SOF markers (0xFFC0..0xFFC3, 0xFFC5..0xFFC7, 0xFFC9..0xFFCB, 0xFFCD..0xFFCF)
    if ((mime === "image/jpeg" || mime === "image/jpg" || mime === "image/pjpeg") && buf.length >= 4) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) {
          i++;
          continue;
        }
        const marker = buf[i + 1];
        if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          i += 2;
          continue;
        }
        const segLen = buf.readUInt16BE(i + 2);
        if (
          marker >= 0xc0 &&
          marker <= 0xcf &&
          marker !== 0xc4 &&
          marker !== 0xc8 &&
          marker !== 0xcc
        ) {
          return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
        }
        if (segLen < 2) break;
        i += 2 + segLen;
      }
    }

    // WebP: VP8X / VP8 / VP8L
    if (mime === "image/webp" && buf.length >= 30 && asciiAt(buf, 0, 4) === "RIFF" && asciiAt(buf, 8, 4) === "WEBP") {
      const chunk = asciiAt(buf, 12, 4);
      if (chunk === "VP8X" && buf.length >= 30) {
        const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
        const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
        return { width: w, height: h };
      }
      if (chunk === "VP8 " && buf.length >= 30) {
        return {
          width: buf.readUInt16LE(26) & 0x3fff,
          height: buf.readUInt16LE(28) & 0x3fff,
        };
      }
      if (chunk === "VP8L" && buf.length >= 25) {
        const bits = buf.readUInt32LE(21);
        return {
          width: (bits & 0x3fff) + 1,
          height: ((bits >> 14) & 0x3fff) + 1,
        };
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function extForSafeMime(mime: string): string {
  switch (mime) {
    case "image/jpeg": return ".jpg";
    case "image/png": return ".png";
    case "image/webp": return ".webp";
    case "image/gif": return ".gif";
    case "image/avif": return ".avif";
    case "application/pdf": return ".pdf";
    case "video/mp4": return ".mp4";
    case "video/webm": return ".webm";
    default: return "";
  }
}
