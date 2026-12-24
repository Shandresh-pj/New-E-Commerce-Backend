import "reflect-metadata";
import express, { Request, Response, NextFunction } from "express";
import cors from "cors";
import baseOpenApiSpec from "../swagger/swagger.json";
import dataSource, {
  configureWorkerDatabase,
  resolveWorkerDatabaseSource,
  type WorkerDatabaseEnv,
} from "./config/database";
import { mountAllRoutes } from "./routes";
import errorHandler from "./middleware/errorHandler";
import authenticateMiddleware from "./middleware/authenticate.middleware";
import { setMediaBucket, getMediaObject, isPrivateR2Key, normalizeR2Key } from "./config/r2";
import { sniffSafeBinaryMime, extForSafeMime, generateSafeFilename } from "./utils/fileValidation";
import { verifySignedMediaRequest } from "./utils/mediaSign";

let env: any = {};

interface SwaggerEnv {
  SWAGGER_USERNAME?: string;
  SWAGGER_PASSWORD?: string;
}

const app = express();
app.disable("x-powered-by");

// Lightweight Workers-compatible security headers (no Node-specific dependencies)
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  next();
});

const DEFAULT_ALLOWED_ORIGINS = [
  "http://localhost:4200",
  "http://localhost:3000",
  "https://svkdthworld.shop",
  "https://www.svkdthworld.shop",
];

function isOriginAllowed(origin: string | undefined): boolean {
  if (!origin) return true;
  const workerEnv = env as typeof env & { CORS_ORIGIN?: string; FRONTEND_URL?: string };
  const configured = `${workerEnv.CORS_ORIGIN || ""},${workerEnv.FRONTEND_URL || ""}`
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== "*");
  const allowlist = new Set([...DEFAULT_ALLOWED_ORIGINS, ...configured]);
  if (allowlist.has(origin)) return true;
  try {
    const hostname = new URL(origin).hostname;
    return hostname === "svkdthworld.shop" || hostname.endsWith(".svkdthworld.shop");
  } catch {
    return false;
  }
}

app.use(
  cors({
    origin: (origin, callback) => {
      if (isOriginAllowed(origin)) return callback(null, true);
      return callback(null, false);
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "x-swagger-token"],
  })
);
// Preserve raw body for Razorpay webhook HMAC verification before JSON parsing
app.use(
  express.json({
    limit: "2mb",
    verify: (req: any, _res, buf) => {
      const reqPath = (req.originalUrl || req.path || "").toLowerCase();
      if (reqPath.includes("/webhook") || reqPath.includes("/razorpay/webhook")) {
        req.rawBody = buf.toString("utf8");
      }
    },
  })
);

const baseSpec = baseOpenApiSpec as {
  openapi?: string;
  info?: Record<string, unknown>;
  servers?: Array<Record<string, unknown>>;
  paths?: Record<string, unknown>;
  [key: string]: unknown;
};

const openApiSpec = {
  ...baseSpec,
  servers: [
    {
      // url: "/",
      description: "Live Server",
    },
    ...(baseSpec.servers || []),
  ],
  paths: {
    "/": {
      get: {
        tags: ["Cloudflare Worker"],
        summary: "API root status",
        responses: {
          "200": {
            description: "API is running",
          },
        },
      },
    },
    "/api/health": {
      get: {
        tags: ["Cloudflare Worker"],
        summary: "Health check",
        responses: {
          "200": {
            description: "Express API running on Cloudflare Workers",
          },
        },
      },
    },
    "/api/storage/status": {
      get: {
        tags: ["Cloudflare Worker"],
        summary: "Check Cloudflare R2 storage binding status",
        responses: {
          "200": {
            description: "R2 storage status",
          },
        },
      },
    },
    "/api/media/upload": {
      put: {
        tags: ["Cloudflare Worker"],
        summary: "Upload binary file to Cloudflare R2",
        requestBody: {
          required: true,
          content: {
            "application/octet-stream": {
              schema: {
                type: "string",
                format: "binary",
              },
            },
          },
        },
        responses: {
          "201": {
            description: "File uploaded successfully",
          },
          "400": {
            description: "Invalid file",
          },
          "500": {
            description: "File upload failed",
          },
        },
      },
    },
    ...(baseSpec.paths || {}),
  },
};

function safeEqual(a: string, b: string): boolean {
  const maxLen = Math.max(a.length, b.length);
  let mismatch = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    mismatch |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return mismatch === 0;
}

function swaggerBasicAuth(req: Request, res: Response, next: NextFunction) {
  const swaggerEnv = env as typeof env & SwaggerEnv;
  const expectedUser = swaggerEnv.SWAGGER_USERNAME;
  const expectedPass = swaggerEnv.SWAGGER_PASSWORD;

  if (!expectedUser || !expectedPass) {
    return res.status(503).json({
      success: false,
      message:
        "Swagger credentials not configured. Set SWAGGER_USERNAME and SWAGGER_PASSWORD secrets in Cloudflare.",
    });
  }

  const authHeader = req.get("Authorization") || "";
  if (!authHeader.startsWith("Basic ")) {
    res.setHeader("WWW-Authenticate", 'Basic realm="SVK DTH World API Docs"');
    return res.status(401).send("Authentication required");
  }

  let decoded = "";
  try {
    decoded = Buffer.from(authHeader.slice(6), "base64").toString("utf8");
  } catch {
    res.setHeader("WWW-Authenticate", 'Basic realm="SVK DTH World API Docs"');
    return res.status(401).send("Invalid credentials");
  }

  const sep = decoded.indexOf(":");
  if (sep === -1) {
    res.setHeader("WWW-Authenticate", 'Basic realm="SVK DTH World API Docs"');
    return res.status(401).send("Invalid credentials");
  }

  const user = decoded.slice(0, sep);
  const pass = decoded.slice(sep + 1);

  if (!safeEqual(user, expectedUser) || !safeEqual(pass, expectedPass)) {
    res.setHeader("WWW-Authenticate", 'Basic realm="SVK DTH World API Docs"');
    return res.status(401).send("Invalid credentials");
  }

  return next();
}

const swaggerHtml = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>SVK DTH WORLD — API Docs</title>
    <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
  </head>
  <body>
    <div id="swagger-ui"></div>
    <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
    <script>
      window.onload = function () {
        SwaggerUIBundle({
          url: "/api/v1/pjsv/openapi.json",
          dom_id: "#swagger-ui",
          deepLinking: true,
        });
      };
    </script>
  </body>
</html>`;

app.get("/", (req, res) => {
  res.json({
    success: true,
    message: "SVK E-Commerce API running on Cloudflare Workers",
    docs: "/api/v1/pjsv",
    health: "/api/health",
  });
});

app.get("/api/v1/pjsv/openapi.json", swaggerBasicAuth, (req, res) => {
  res.json(openApiSpec);
});

app.get(["/api/v1/pjsv", "/api/v1/pjsv/"], swaggerBasicAuth, (req, res) => {
  res.type("html").send(swaggerHtml);
});

app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    message: "Express API running on Cloudflare Workers",
  });
});

app.get("/api/storage/status", async (_req, res) => {
  if (!env?.MEDIA_BUCKET || typeof env.MEDIA_BUCKET.head !== "function") {
    return res.status(503).json({
      success: false,
      storage: "R2 binding MEDIA_BUCKET is not configured",
    });
  }

  try {
    // R2 head() returns null when the object does not exist (does not throw for 404).
    await env.MEDIA_BUCKET.head("health-check");

    return res.json({
      success: true,
      storage: "Cloudflare R2 connected",
    });
  } catch (error: any) {
    console.error("R2 health check error:", error?.message || error);
    return res.status(503).json({
      success: false,
      storage: "Cloudflare R2 unavailable",
    });
  }
});

app.put(
  "/api/media/upload",
  authenticateMiddleware,
  express.raw({
    type: "application/octet-stream",
    limit: "25mb",
  }),
  async (req, res) => {
    if (!env?.MEDIA_BUCKET || typeof env.MEDIA_BUCKET.put !== "function") {
      return res.status(503).json({
        success: false,
        message: "Storage service unavailable",
      });
    }

    try {
      const file = req.body as Buffer;

      if (!Buffer.isBuffer(file) || file.length === 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid file",
        });
      }

      const detectedMime = sniffSafeBinaryMime(file);
      if (!detectedMime) {
        return res.status(400).json({
          success: false,
          message: "Unsupported or invalid file content.",
        });
      }

      const ext = extForSafeMime(detectedMime);
      const key = `uploads/${generateSafeFilename("media", ext)}`;

      await env.MEDIA_BUCKET.put(key, file, {
        httpMetadata: {
          contentType: detectedMime,
          cacheControl: "public, max-age=604800",
        },
      });

      return res.status(201).json({
        success: true,
        message: "File uploaded successfully",
        data: {
          key,
          size: file.length,
        },
      });
    } catch (error: any) {
      console.error("R2 upload error:", error?.message || error);

      return res.status(500).json({
        success: false,
        message: "File upload failed",
      });
    }
  }
);

// Public media serving from Cloudflare R2.
// Private prefixes (chats/, documents/, invoices/) are ALWAYS blocked here and
// must be fetched via their authenticated, permission-checked API routes.
app.use("/uploads", async (req: Request, res: Response) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return res.status(405).json({ success: false, message: "Method not allowed" });
  }

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(req.path || "");
  } catch {
    return res.status(400).json({ success: false, message: "Invalid file path encoding" });
  }

  const rawKey = decodedPath.replace(/^\/+/, "");
  if (!rawKey || rawKey.includes("\0") || rawKey.includes("\\") || rawKey.split("/").some((s) => s === "..")) {
    return res.status(403).json({ success: false, message: "Forbidden" });
  }

  const isPrivate = isPrivateR2Key(rawKey);
  if (isPrivate && !verifySignedMediaRequest(rawKey, req.query.exp, req.query.sig)) {
    return res.status(403).json({
      success: false,
      message: "Private file. A valid short-lived signed URL is required.",
    });
  }

  const key = normalizeR2Key(rawKey);
  // Try exact key first (e.g. `images/foo.png`), then legacy `images/<file>`,
  // then `uploads/<file>` (for keys written by PUT /api/media/upload).
  let obj = key ? await getMediaObject(key) : null;
  if (!obj && !rawKey.includes("/")) {
    const legacyImageKey = normalizeR2Key(`images/${rawKey}`);
    if (legacyImageKey) obj = await getMediaObject(legacyImageKey);
  }
  if (!obj && !isPrivate) {
    const uploadsPrefixedKey = normalizeR2Key(`uploads/${rawKey}`);
    if (uploadsPrefixedKey) obj = await getMediaObject(uploadsPrefixedKey);
  }

  if (!obj) {
    return res.status(404).json({ success: false, message: "File not found" });
  }

  const buf = Buffer.from(await obj.arrayBuffer());
  res.setHeader("Content-Type", obj.httpMetadata?.contentType || "application/octet-stream");
  res.setHeader(
    "Cache-Control",
    isPrivate ? "private, no-store" : (obj.httpMetadata?.cacheControl || "public, max-age=604800")
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (obj.httpEtag || obj.etag) res.setHeader("ETag", obj.httpEtag || obj.etag || "");
  res.setHeader("Content-Length", String(buf.length));
  if (req.method === "HEAD") return res.status(200).end();
  return res.status(200).send(buf);
});

let dbInitPromise: Promise<void> | null = null;

async function ensureDatabase(): Promise<void> {
  if (dataSource.isInitialized) return;

  const dbSource = resolveWorkerDatabaseSource(env as WorkerDatabaseEnv);
  if (!dbSource) {
    throw new Error(
      "Database is not configured. Bind HYPERDRIVE in wrangler.jsonc or set the PRODUCTION_DB_URL secret in Cloudflare."
    );
  }

  if (!dbInitPromise) {
    configureWorkerDatabase(dbSource.url, { isHyperdrive: dbSource.isHyperdrive });
    dbInitPromise = dataSource
      .initialize()
      .then(() => undefined)
      .catch((err) => {
        dbInitPromise = null;
        throw err;
      });
  }

  await dbInitPromise;
}

const SKIP_DB_PREFIXES = [
  "/api/health",
  "/api/storage/status",
  "/api/media/upload",
  "/api/media/presign",
  "/api/v1/pjsv",
];

app.use("/api", async (req: Request, res: Response, next: NextFunction) => {
  const fullPath = req.originalUrl.split("?")[0];
  if (SKIP_DB_PREFIXES.some((prefix) => fullPath === prefix || fullPath.startsWith(prefix + "/"))) {
    return next();
  }
  try {
    await ensureDatabase();
    return next();
  } catch (err: any) {
    console.error("[DB] Initialization failed:", err?.message || err);
    return res.status(503).json({
      success: false,
      message: "Database connection unavailable",
    });
  }
});

mountAllRoutes(app);

app.use((req: Request, res: Response) => {
  res.status(404).json({
    success: false,
    statusCode: 404,
    message: `Route ${req.method} ${req.path} not found`,
    timestamp: new Date().toISOString(),
  });
});

app.use(errorHandler);

let initialized = false;
export function setupWorker(cfEnv: any): void {
  env = cfEnv || {};
  setMediaBucket(env.MEDIA_BUCKET);
  if (!initialized) {
    initialized = true;
    app.listen(3000);
  }
}

export { app };
export default { setupWorker, app };
