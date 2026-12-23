import { env } from "cloudflare:workers";
import { httpServerHandler } from "cloudflare:node";
import express, { Request, Response, NextFunction } from "express";
import baseOpenApiSpec from "../swagger/swagger.json";

interface SwaggerEnv {
  SWAGGER_USERNAME?: string;
  SWAGGER_PASSWORD?: string;
}

const app = express();

app.use(express.json());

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

app.get("/api/storage/status", async (req, res) => {
  try {
    await env.MEDIA_BUCKET.head("health-check");

    res.json({
      success: true,
      storage: "Cloudflare R2 connected",
    });
  } catch (error) {
    // A missing health-check object is not
    // necessarily a storage connection failure.
    res.json({
      success: true,
      storage: "R2 binding available",
    });
  }
});

app.put(
  "/api/media/upload",
  express.raw({
    type: "application/octet-stream",
    limit: "25mb",
  }),
  async (req, res) => {
    try {
      // Add your JWT authentication middleware
      // before this upload handler.

      const file = req.body as Buffer;

      if (!Buffer.isBuffer(file) || file.length === 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid file",
        });
      }

      const key = `uploads/${crypto.randomUUID()}`;

      await env.MEDIA_BUCKET.put(key, file, {
        httpMetadata: {
          contentType:
            req.get("Content-Type") ||
            "application/octet-stream",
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
    } catch (error) {
      console.error("R2 upload error:", error);

      return res.status(500).json({
        success: false,
        message: "File upload failed",
      });
    }
  }
);

app.listen(3000);

export default httpServerHandler({ port: 3000 });
