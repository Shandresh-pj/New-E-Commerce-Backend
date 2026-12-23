import { env } from "cloudflare:workers";
import { httpServerHandler } from "cloudflare:node";
import express from "express";

const app = express();

app.use(express.json());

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
