import {
  BannerDisplayPlatform,
  BannerRedirectType,
  BannerStatus,
  BannerType,
} from "../entities/banner.entity";

const VALID_BANNER_TYPES = new Set<string>(Object.values(BannerType));
const VALID_REDIRECT_TYPES = new Set<string>(Object.values(BannerRedirectType));
const VALID_PLATFORMS = new Set<string>(Object.values(BannerDisplayPlatform));
const VALID_STATUSES = new Set<string>(Object.values(BannerStatus));

const DANGEROUS_PROTOCOLS = /^(javascript|data|vbscript|file|ftp|blob):/i;

/**
 * Allowed internal application route prefixes (relative paths starting with "/").
 */
export const ALLOWED_INTERNAL_ROUTE_PREFIXES = [
  "/",
  "/home",
  "/products",
  "/product",
  "/categories",
  "/category",
  "/offers",
  "/deals",
  "/coupons",
  "/promotions",
  "/cart",
  "/orders",
  "/search",
  "/wishlist",
  "/notifications",
  "/wallet",
  "/account",
  "/profile",
];

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export function isValidExternalUrl(url: string): boolean {
  if (!url || typeof url !== "string") return false;
  const trimmed = url.trim();
  if (DANGEROUS_PROTOCOLS.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function isValidInternalPath(pathStr: string): boolean {
  if (!pathStr || typeof pathStr !== "string") return false;
  const trimmed = pathStr.trim();
  if (DANGEROUS_PROTOCOLS.test(trimmed)) return false;
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return false;
  if (trimmed.includes("..")) return false;
  const lower = trimmed.split("?")[0].toLowerCase();
  return ALLOWED_INTERNAL_ROUTE_PREFIXES.some(
    (prefix) => lower === prefix || (prefix !== "/" && lower.startsWith(`${prefix}/`))
  );
}

export function isValidImageUrl(url: string | null | undefined): boolean {
  if (!url) return true;
  const trimmed = String(url).trim();
  if (DANGEROUS_PROTOCOLS.test(trimmed)) return false;
  if (trimmed.startsWith("/uploads/") || trimmed.startsWith("uploads/")) return true;
  return isValidExternalUrl(trimmed);
}

export function parseUtcDate(value: any): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function validateBannerPayload(
  payload: any,
  isUpdate: boolean = false
): ValidationResult {
  const errors: string[] = [];

  if (!isUpdate || payload.title !== undefined) {
    const title = String(payload.title ?? "").trim();
    if (!title) {
      errors.push("Banner title is required.");
    } else if (title.length > 200) {
      errors.push("Banner title must be 200 characters or fewer.");
    }
  }

  if (payload.banner_type !== undefined && !VALID_BANNER_TYPES.has(payload.banner_type)) {
    errors.push(`Invalid banner_type. Allowed: ${Array.from(VALID_BANNER_TYPES).join(", ")}`);
  }

  if (payload.display_platform !== undefined && !VALID_PLATFORMS.has(payload.display_platform)) {
    errors.push(`Invalid display_platform. Allowed: ${Array.from(VALID_PLATFORMS).join(", ")}`);
  }

  if (payload.status !== undefined && !VALID_STATUSES.has(payload.status)) {
    errors.push(`Invalid status. Allowed: ${Array.from(VALID_STATUSES).join(", ")}`);
  }

  if (payload.display_order !== undefined) {
    const order = Number(payload.display_order);
    if (!Number.isInteger(order) || order < 0 || order > 100000) {
      errors.push("display_order must be an integer between 0 and 100000.");
    }
  }

  if (payload.desktop_image_url !== undefined && !isValidImageUrl(payload.desktop_image_url)) {
    errors.push("Invalid desktop_image_url.");
  }
  if (payload.mobile_image_url !== undefined && !isValidImageUrl(payload.mobile_image_url)) {
    errors.push("Invalid mobile_image_url.");
  }
  if (payload.tablet_image_url !== undefined && !isValidImageUrl(payload.tablet_image_url)) {
    errors.push("Invalid tablet_image_url.");
  }

  if (payload.redirect_type !== undefined) {
    if (!VALID_REDIRECT_TYPES.has(payload.redirect_type)) {
      errors.push(`Invalid redirect_type. Allowed: ${Array.from(VALID_REDIRECT_TYPES).join(", ")}`);
    } else {
      const rType = payload.redirect_type as BannerRedirectType;
      if (rType === BannerRedirectType.EXTERNAL_URL) {
        if (!isValidExternalUrl(payload.redirect_url)) {
          errors.push("External redirect requires a valid http:// or https:// URL.");
        }
      } else if (rType === BannerRedirectType.INTERNAL_PAGE) {
        if (payload.redirect_url && !isValidInternalPath(payload.redirect_url)) {
          errors.push("Internal redirect path must start with '/' and match an allowed app route.");
        }
      } else if (
        rType === BannerRedirectType.CATEGORY ||
        rType === BannerRedirectType.SUBCATEGORY ||
        rType === BannerRedirectType.PRODUCT
      ) {
        const targetId = Number(payload.redirect_target_id);
        if (!Number.isInteger(targetId) || targetId <= 0) {
          errors.push(`redirect_target_id must be a positive integer for redirect_type '${rType}'.`);
        }
      }
    }
  }

  if (payload.start_date !== undefined && payload.start_date !== null && payload.start_date !== "") {
    if (!parseUtcDate(payload.start_date)) {
      errors.push("start_date must be a valid ISO date/time.");
    }
  }
  if (payload.end_date !== undefined && payload.end_date !== null && payload.end_date !== "") {
    if (!parseUtcDate(payload.end_date)) {
      errors.push("end_date must be a valid ISO date/time.");
    }
  }

  const start = parseUtcDate(payload.start_date);
  const end = parseUtcDate(payload.end_date);
  if (start && end && end.getTime() <= start.getTime()) {
    errors.push("end_date must be later than start_date.");
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Resolves effective runtime visibility status based on UTC schedule and manual deactivation.
 */
export function resolveEffectiveStatus(
  requestedStatus: BannerStatus | undefined,
  startDate: Date | null,
  endDate: Date | null,
  manuallyDeactivated: boolean,
  now: Date = new Date()
): BannerStatus {
  if (manuallyDeactivated || requestedStatus === BannerStatus.INACTIVE) {
    return BannerStatus.INACTIVE;
  }
  if (endDate && now.getTime() > endDate.getTime()) {
    return BannerStatus.EXPIRED;
  }
  if (startDate && now.getTime() < startDate.getTime()) {
    return BannerStatus.SCHEDULED;
  }
  return BannerStatus.ACTIVE;
}
