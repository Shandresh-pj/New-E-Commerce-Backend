import bcrypt from "bcryptjs";
import crypto from "crypto";

import {
    Controller,
    Post,
    Middleware,
    Swagger
} from "../decorators";

import validate from "../middleware/validate";
import authenticateMiddleware from "../middleware/authenticate.middleware";
import dataSource from "../config/database";
import { User } from "../entities/user";
import { Register } from "../entities/register";
import { EmailService, getFrontendUrl } from "../utils/sendEmailOtp";
import { Request, Response } from "express";

import { ChangePasswordDto, ChangeMyPasswordDto } from "../dto";

const customerResetTokenStore = new Map<
  string,
  { registerId: number; email: string; expiresAt: number }
>();

function isAdminUser(req: any): boolean {
  if (req.user?.isSuperAdmin) return true;
  const userType = req.user?.userType || req.user?.user_type;
  return userType === "Admin" || userType === "Super_Admin";
}

async function findAccountByEmail(email: string): Promise<{
  account: any;
  repo: any;
  isRegister: boolean;
} | null> {
  const userRepo = dataSource.getRepository(User);
  const registerRepo = dataSource.getRepository(Register);
  const user = await userRepo.findOne({ where: { email } });
  if (user) return { account: user, repo: userRepo, isRegister: false };
  const customer = await registerRepo.findOne({ where: { email } });
  if (customer) return { account: customer, repo: registerRepo, isRegister: true };
  return null;
}

async function findAccountById(
  id: number,
  preferRegister: boolean = false
): Promise<{ account: any; repo: any; isRegister: boolean } | null> {
  const userRepo = dataSource.getRepository(User);
  const registerRepo = dataSource.getRepository(Register);
  if (preferRegister) {
    const customer = await registerRepo.findOne({ where: { id } });
    if (customer) return { account: customer, repo: registerRepo, isRegister: true };
    const user = await userRepo.findOne({ where: { id } });
    if (user) return { account: user, repo: userRepo, isRegister: false };
    return null;
  }
  const user = await userRepo.findOne({ where: { id } });
  if (user) return { account: user, repo: userRepo, isRegister: false };
  const customer = await registerRepo.findOne({ where: { id } });
  if (customer) return { account: customer, repo: registerRepo, isRegister: true };
  return null;
}

@Controller("/password")
export class PasswordController {

  @Post("/forgot-password")
  @Swagger("Forgot Password", "Generate a password reset token and send via email")
  public async forgotPassword(req: Request, res: Response) {
    try {
      const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";

      if (!email) {
        return res.status(400).json({ success: false, message: "Email is required" });
      }

      const found = await findAccountByEmail(email);

      if (!found) {
        // Prevent email enumeration, silently succeed
        return res.status(200).json({ success: true, message: "If that email exists, we've sent a reset link." });
      }

      const resetToken = crypto.randomUUID();
      const expiresAt = Date.now() + 60 * 60 * 1000;

      if (found.isRegister) {
        customerResetTokenStore.set(resetToken, {
          registerId: found.account.id,
          email: found.account.email,
          expiresAt,
        });
      } else {
        found.account.resetPasswordToken = resetToken;
        found.account.resetPasswordExpires = new Date(expiresAt);
        await found.repo.save(found.account);
      }

      const appUrl = getFrontendUrl();
      const resetLink = `${appUrl}/authentication/reset-password/${encodeURIComponent(resetToken)}`;

      try {
        await EmailService.sendPasswordResetLink(found.account.email, resetLink);
      } catch (mailErr: any) {
        console.warn("[PasswordController.forgotPassword] Email delivery skipped:", mailErr?.message || mailErr);
      }

      return res.status(200).json({
        success: true,
        message: "If that email exists, we've sent a reset link.",
      });

    } catch (error: any) {
      console.log(error);
      return res.status(500).json({
        success: false,
        message: "Failed to process forgot password request"
      });
    }
  }

  @Post("/reset-password")
  @Swagger("Reset Password", "Reset password using token")
  public async resetPassword(req: Request, res: Response) {
    try {
      const userRepo = dataSource.getRepository(User);
      const registerRepo = dataSource.getRepository(Register);
      const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
      const newPassword = req.body?.password ?? req.body?.newPassword ?? req.body?.new_password;
      const confirmPassword = req.body?.confirmPassword ?? req.body?.confirm_password;

      if (!token || !newPassword) {
        return res.status(400).json({ success: false, message: "Token and new password are required" });
      }

      if (String(newPassword).length < 6) {
        return res.status(400).json({ success: false, message: "Password must be at least 6 characters" });
      }

      if (confirmPassword !== undefined && String(confirmPassword) !== String(newPassword)) {
        return res.status(422).json({ success: false, message: "New passwords do not match" });
      }

      const user = await userRepo.findOne({ where: { resetPasswordToken: token } });

      if (user) {
        if (user.resetPasswordExpires && user.resetPasswordExpires < new Date()) {
          return res.status(400).json({ success: false, message: "Reset token has expired" });
        }

        const hashedPassword = await bcrypt.hash(String(newPassword), 12);
        user.password = hashedPassword;
        user.resetPasswordToken = null;
        user.resetPasswordExpires = null;
        user.mustChangePassword = false;
        await userRepo.save(user);

        if (user.email) {
          const reqIp = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.ip || "Unknown";
          EmailService.sendSecurityAlert(user.email, user.name || "User", "Password Reset Completed", reqIp).catch((e) => {
            console.warn("[PasswordController] Reset alert email skipped:", e?.message || e);
          });
        }

        return res.status(200).json({
          success: true,
          message: "Password has been successfully reset"
        });
      }

      const regTokenEntry = customerResetTokenStore.get(token);
      if (regTokenEntry) {
        if (Date.now() > regTokenEntry.expiresAt) {
          customerResetTokenStore.delete(token);
          return res.status(400).json({ success: false, message: "Reset token has expired" });
        }

        const customer = await registerRepo.findOne({ where: { id: regTokenEntry.registerId } });
        if (!customer) {
          customerResetTokenStore.delete(token);
          return res.status(404).json({ success: false, message: "Account not found" });
        }

        customer.password = await bcrypt.hash(String(newPassword), 12);
        await registerRepo.save(customer);
        customerResetTokenStore.delete(token);

        if (customer.email) {
          const reqIp = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.ip || "Unknown";
          EmailService.sendSecurityAlert(customer.email, customer.name || "User", "Password Reset Completed", reqIp).catch((e) => {
            console.warn("[PasswordController] Customer reset alert email skipped:", e?.message || e);
          });
        }

        return res.status(200).json({
          success: true,
          message: "Password has been successfully reset",
        });
      }

      return res.status(400).json({ success: false, message: "Invalid or expired reset token" });

    } catch (error: any) {
      console.log(error);
      return res.status(500).json({
        success: false,
        message: "Failed to reset password"
      });
    }
  }


    @Post("/change-password")
    @Middleware([
        authenticateMiddleware
    ])
    @Swagger("Change Password", "Change password for user or self")
    public async changePassword(
        req:any,
        res:any
    ){
        try{
            const body = req.body || {};
            const authUserId = Number(req.user?.id || req.user?.userId || req.user?.user_id || 0);
            if (!authUserId) {
                return res.status(401).json({
                    success: false,
                    message: "Unauthorized",
                });
            }

            const explicitTargetId = body.user_id || body.userId;
            const targetUserId = Number(explicitTargetId || authUserId);
            const isSelf = targetUserId === authUserId;
            const adminActor = isAdminUser(req);

            if (!isSelf && !adminActor) {
                return res.status(403).json({
                    success: false,
                    message: "Not authorized to change this user's password",
                });
            }

            const preferRegister = isSelf && req.user?.userType === "Customer";
            const found = await findAccountById(targetUserId, preferRegister);
            if(!found){
                return res.status(404).json({
                    success:false,
                    message:"User not found"
                });
            }

            const newPass = body.new_password || body.newPassword || body.password;
            const currentPass = body.current_password || body.currentPassword || body.oldPassword;

            if(!newPass || String(newPass).length < 6){
                return res.status(400).json({
                    success:false,
                    message:"New password is required (minimum 6 characters)"
                });
            }

            const targetUser = found.account;
            if (isSelf && !adminActor && targetUser.password) {
                if (!currentPass) {
                    return res.status(400).json({
                        success: false,
                        message: "Current password is required",
                    });
                }
                const matched = await bcrypt.compare(String(currentPass), targetUser.password);
                if(!matched){
                    return res.status(400).json({
                        success:false,
                        message:"Incorrect current password"
                    });
                }
            } else if (isSelf && currentPass && targetUser.password) {
                const matched = await bcrypt.compare(String(currentPass), targetUser.password);
                if (!matched) {
                    return res.status(400).json({
                        success: false,
                        message: "Incorrect current password",
                    });
                }
            }

            const hashed = await bcrypt.hash(String(newPass), 12);
            targetUser.password = hashed;
            if (!found.isRegister) {
                targetUser.mustChangePassword = false;
            }

            await found.repo.save(targetUser);

            if(targetUser.email){
                const reqIp = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.ip || "Unknown";
                EmailService.sendSecurityAlert(targetUser.email, targetUser.name || "User", "Account Password Updated", reqIp).catch((e:any)=>{
                    console.warn("[PasswordController] Change password alert skipped:", e?.message || e);
                });
            }

            return res.status(200).json({
                success:true,
                message:"Password updated successfully"
            });
        }
        catch(error:any){
            console.error("Error in changePassword:", error);
            return res.status(500).json({
                success:false,
                message:error.message || "Failed to change password"
            });
        }
    }


    @Post("/change-my-password")
    @Middleware([
        authenticateMiddleware
    ])
    @Swagger("Change My Password", "User changing their own password")
    public async changeMyPassword(
        req:any,
        res:any
    ){
        try{
            const body = req.body || {};
            const current_password = body.current_password || body.currentPassword || body.oldPassword;
            const new_password = body.new_password || body.newPassword;
            const confirm_password = body.confirm_password || body.confirmPassword;
            const userId = Number(req.user?.id || req.user?.userId || req.user?.user_id || 0);

            if(!userId){
                return res.status(401).json({
                    success:false,
                    message:"Unauthorized: User ID not found in session"
                });
            }

            const preferRegister = req.user?.userType === "Customer";
            const found = await findAccountById(userId, preferRegister);
            if(!found){
                return res.status(404).json({
                    success:false,
                    message:"User not found"
                });
            }

            if(!current_password){
                return res.status(400).json({
                    success:false,
                    message:"Old / current password is required"
                });
            }

            if(!new_password || String(new_password).length < 6){
                return res.status(400).json({
                    success:false,
                    message:"New password is required (minimum 6 characters)"
                });
            }

            if (confirm_password !== undefined && String(confirm_password) !== String(new_password)) {
                return res.status(422).json({
                    success: false,
                    message: "New passwords do not match",
                });
            }

            const user = found.account;
            if (!user.password) {
                return res.status(400).json({
                    success: false,
                    message: "No password set for this account yet",
                });
            }

            const matched = await bcrypt.compare(String(current_password), user.password);
            if(!matched){
                return res.status(400).json({
                    success:false,
                    message:"Incorrect current password"
                });
            }

            const hashed = await bcrypt.hash(String(new_password), 12);
            user.password = hashed;
            if (!found.isRegister) {
                user.mustChangePassword = false;
            }

            await found.repo.save(user);

            if(user.email){
                const reqIp = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.ip || "Unknown";
                EmailService.sendSecurityAlert(user.email, user.name || "User", "Personal Password Updated", reqIp).catch((e:any)=>{
                    console.warn("[PasswordController] Self password alert skipped:", e?.message || e);
                });
            }

            return res.status(200).json({
                success:true,
                message:"Password updated successfully"
            });
        }
        catch(error:any){
            console.error("Error in changeMyPassword:", error);
            return res.status(500).json({
                success:false,
                message:error.message || "Failed to update password"
            });
        }
    }

}
