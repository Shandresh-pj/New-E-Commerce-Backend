/**
 * Centralized Cloudflare R2 (MEDIA_BUCKET) helper.
 *
 * Set once during Worker initialization via setMediaBucket(cfEnv?.MEDIA_BUCKET).
 * Safe to import at module load time (no I/O, no timers, no random values).
 */

export interface R2PutOptionsLike {
  httpMetadata?: {
    contentType?: string;
    cacheControl?: string;
    contentDisposition?: string;
  };
  customMetadata?: Record<string, string>;
}

export interface R2GetOptionsLike {
  range?: { offset?: number; length?: number; suffix?: number };
}

export interface R2ObjectLike {
  key: string;
  size: number;
  etag?: string;
  httpEtag?: string;
  body?: ReadableStream | null;
  httpMetadata?: {
    contentType?: string;
    cacheControl?: string;
    contentDisposition?: string;
  };
  customMetadata?: Record<string, string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface R2ListResultLike {
  objects: Array<{ key: string; size: number; uploaded: Date }>;
  truncated: boolean;
  cursor?: string;
}

export interface R2BucketLike {
  put(key: string, value: ArrayBuffer | ArrayBufferView | string | ReadableStream | Blob, options?: R2PutOptionsLike): Promise<unknown>;
  get(key: string, options?: R2GetOptionsLike): Promise<R2ObjectLike | null>;
  head(key: string): Promise<{ key: string; size: number; httpMetadata?: { contentType?: string } } | null>;
  delete(keys: string | string[]): Promise<void>;
  list?(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<R2ListResultLike>;
}

let mediaBucket: R2BucketLike | null = null;

export const ALLOWED_R2_PREFIXES = [
  "images/",
  "videos/",
  "audios/",
  "documents/",
  "chats/",
  "invoices/",
  "uploads/",
  "tmp-uploads/",
] as const;

export const PRIVATE_R2_PREFIXES = [
  "chats/",
  "documents/",
  "invoices/",
  "tmp-uploads/",
] as const;

export function setMediaBucket(bucket: unknown): void {
  if (bucket && typeof (bucket as R2BucketLike).put === "function" && typeof (bucket as R2BucketLike).get === "function") {
    mediaBucket = bucket as R2BucketLike;
  } else {
    mediaBucket = null;
  }
}

export function getMediaBucket(): R2BucketLike | null {
  return mediaBucket;
}

export function isR2Available(): boolean {
  return mediaBucket !== null;
}

export function normalizeR2Key(rawKey: string): string | null {
  if (!rawKey || typeof rawKey !== "string") return null;
  if (rawKey.includes("\0") || rawKey.includes("\\")) return null;

  const cleaned = rawKey.replace(/^\/+/, "");
  if (!cleaned) return null;

  const segments = cleaned.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") return null;
  }

  if (!ALLOWED_R2_PREFIXES.some((prefix) => cleaned.startsWith(prefix))) {
    return null;
  }

  return cleaned;
}

export function isPrivateR2Key(key: string): boolean {
  return PRIVATE_R2_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export async function putMediaObject(
  key: string,
  data: Buffer | Uint8Array,
  contentType: string,
  options?: { cacheControl?: string; contentDisposition?: string; customMetadata?: Record<string, string> }
): Promise<string> {
  if (!mediaBucket) {
    throw new Error("Cloudflare R2 binding MEDIA_BUCKET is not available.");
  }

  const normalizedKey = normalizeR2Key(key);
  if (!normalizedKey) {
    throw Object.assign(new Error("Invalid media storage key."), { statusCode: 400 });
  }

  const isPrivate = isPrivateR2Key(normalizedKey);
  await mediaBucket.put(normalizedKey, data, {
    httpMetadata: {
      contentType: contentType || "application/octet-stream",
      cacheControl: options?.cacheControl ?? (isPrivate ? "private, no-store" : "public, max-age=604800"),
      ...(options?.contentDisposition ? { contentDisposition: options.contentDisposition } : {}),
    },
    ...(options?.customMetadata ? { customMetadata: options.customMetadata } : {}),
  });

  return normalizedKey;
}

export async function getMediaObject(key: string): Promise<R2ObjectLike | null> {
  if (!mediaBucket) return null;
  const normalizedKey = normalizeR2Key(key);
  if (!normalizedKey) return null;
  return mediaBucket.get(normalizedKey);
}

export async function headMediaObject(key: string): Promise<{ key: string; size: number; httpMetadata?: { contentType?: string } } | null> {
  if (!mediaBucket) return null;
  const normalizedKey = normalizeR2Key(key);
  if (!normalizedKey) return null;
  return mediaBucket.head(normalizedKey);
}

export async function deleteMediaObject(key: string): Promise<void> {
  if (!mediaBucket) return;
  const normalizedKey = normalizeR2Key(key);
  if (!normalizedKey) return;
  await mediaBucket.delete(normalizedKey);
}
