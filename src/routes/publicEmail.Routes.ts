import { Router, Request, Response } from "express";
import { getFrontendUrl, verifyEmailLinkToken } from "../utils/sendEmailOtp";

const router = Router();

/**
 * @swagger
 * /public/unsubscribe:
 *   get:
 *     summary: One-click email unsubscribe confirmation
 *     tags: [Public]
 */
router.get("/public/unsubscribe", (req: Request, res: Response) => {
  const email = String(req.query.email || "").trim().toLowerCase();
  const token = String(req.query.token || "").trim();
  const frontendUrl = getFrontendUrl();

  const valid = email.length > 0 && verifyEmailLinkToken(`unsub:${email}`, token);

  const safeEmail = email.replace(/[<>&"']/g, "");
  const title = valid ? "Email Preferences Updated" : "Invalid Preference Link";
  const heading = valid ? "You Are Unsubscribed" : "Verification Link Expired or Invalid";
  const bodyText = valid
    ? `<strong>${safeEmail}</strong> has been opted out of promotional announcements and newsletters from <strong>SVK MART</strong>. Essential transactional emails (orders, receipts, security codes) remain active.`
    : `We could not validate this unsubscribe token. Please use the link directly from your most recent <strong>SVK MART</strong> email.`;

  res.status(valid ? 200 : 400).type("html").send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title} — SVK MART</title>
</head>
<body style="margin:0;padding:40px 16px;background:#F3EFE6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#0F172A;">
  <div style="max-width:520px;margin:0 auto;background:#FFFFFF;border:1px solid #E5DEC9;border-radius:20px;overflow:hidden;box-shadow:0 20px 50px rgba(11,14,23,0.08);">
    <div style="background:#0B0E17;padding:20px 28px;border-bottom:2px solid #D4AF37;">
      <span style="color:#FAF6EC;font-size:16px;font-weight:800;letter-spacing:1.8px;">SVK MART</span>
    </div>
    <div style="padding:32px 30px;text-align:center;">
      <h1 style="margin:0 0 12px;font-size:22px;color:#0F172A;">${heading}</h1>
      <p style="margin:0 0 26px;font-size:14px;line-height:1.7;color:#44403C;">${bodyText}</p>
      <a href="${frontendUrl}" style="display:inline-block;background:#0E1320;border:1px solid #D4AF37;color:#FFFFFF;font-size:14px;font-weight:700;text-decoration:none;padding:12px 28px;border-radius:10px;">Return to SVK MART &rarr;</a>
    </div>
  </div>
</body>
</html>`);
});

export default router;
