import { Router, Request, Response } from "express";
import authenticateMiddleware from "../middleware/authenticate.middleware";
import {
  createPresignedUpload,
  finalizePresignedUpload,
  abortPresignedUpload,
  type PresignScope,
} from "../services/presignUpload.service";

const router = Router();

/**
 * POST /api/media/presign
 * Issues a short-lived (5m) presigned direct-to-R2 PUT URL targeting `tmp-uploads/`.
 * Enforces login, scope permission, MIME + extension allowlist, and size limit.
 */
router.post("/media/presign", authenticateMiddleware, async (req: Request, res: Response) => {
  try {
    const { scope, filename, contentType, size } = req.body || {};
    if (!scope || !filename || !contentType || size === undefined) {
      return res.status(400).json({
        success: false,
        message: "scope, filename, contentType, and size are required.",
      });
    }

    const data = await createPresignedUpload({
      scope: String(scope) as PresignScope,
      filename: String(filename),
      contentType: String(contentType),
      size: Number(size),
      user: (req as any).user,
    });

    return res.status(201).json({
      success: true,
      message: "Presigned upload URL created.",
      data,
    });
  } catch (err: any) {
    const status = err?.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: err?.message || "Failed to create presigned upload URL.",
    });
  }
});

/**
 * POST /api/media/presign/complete
 * Verifies uploaded object size and magic bytes (reading only header bytes —
 * never buffers the full video in Worker RAM), promotes valid files from
 * `tmp-uploads/` to their final prefix (public or private), and deletes invalid ones.
 */
router.post("/media/presign/complete", authenticateMiddleware, async (req: Request, res: Response) => {
  try {
    const { uploadToken } = req.body || {};
    if (!uploadToken || typeof uploadToken !== "string") {
      return res.status(400).json({
        success: false,
        message: "uploadToken is required.",
      });
    }

    const data = await finalizePresignedUpload({
      uploadToken,
      user: (req as any).user,
    });

    return res.status(200).json({
      success: true,
      message: "Upload verified and finalized.",
      data,
    });
  } catch (err: any) {
    const status = err?.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: err?.message || "Failed to finalize upload.",
    });
  }
});

/**
 * POST /api/media/presign/abort
 * Deletes an abandoned/cancelled temporary upload immediately.
 */
router.post("/media/presign/abort", authenticateMiddleware, async (req: Request, res: Response) => {
  try {
    const { uploadToken } = req.body || {};
    if (!uploadToken || typeof uploadToken !== "string") {
      return res.status(400).json({
        success: false,
        message: "uploadToken is required.",
      });
    }

    const data = await abortPresignedUpload({
      uploadToken,
      user: (req as any).user,
    });

    return res.status(200).json({
      success: true,
      message: "Temporary upload aborted and deleted.",
      data,
    });
  } catch (err: any) {
    const status = err?.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: err?.message || "Failed to abort upload.",
    });
  }
});

export default router;
