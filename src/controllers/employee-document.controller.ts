import fs from "fs";
import path from "path";
import { Request, Response } from "express";
import dataSource from "../config/database";
import { EmployeeDocument, DocumentVerificationStatus, DocumentType } from "../entities/employee_document.entity";
import { Employee } from "../entities/employee.entity";
import { UPLOADS_ROOT } from "../config/storage";
import { isR2Available, getMediaObject } from "../config/r2";
import { isSafeStoredFilename } from "../utils/fileValidation";
import { stripMediaSignature, signPrivateMediaUrl, verifySignedMediaRequest } from "../utils/mediaSign";
import { UserType } from "../utils/Role-Access";

export class EmployeeDocumentController {
  private static get repo() {
    return dataSource.getRepository(EmployeeDocument);
  }

  static async getDocuments(req: Request, res: Response): Promise<void> {
    try {
      const companyId = (req as any).user?.company_id || (req as any).user?.companyId || 1;
      const employeeId = req.query.employee_id ? Number(req.query.employee_id) : undefined;

      const where: any = { company_id: companyId };
      if (employeeId) {
        where.employee_id = employeeId;
      }

      const docs = await EmployeeDocumentController.repo.find({
        where,
        order: { created_at: "DESC" }
      });

      const formatted = docs.map(d => {
        const unsignedUrl = d.file_url ? stripMediaSignature(d.file_url) : "";
        return {
          ...d,
          file_url: unsignedUrl ? signPrivateMediaUrl(unsignedUrl, { forceSign: true }) : d.file_url,
          doc_type: d.document_type,
          file_name: unsignedUrl ? unsignedUrl.split("/").pop() : "document.pdf",
          is_verified: d.verification_status === DocumentVerificationStatus.APPROVED,
        };
      });

      res.status(200).json({
        success: true,
        data: formatted
      });
    } catch (error: any) {
      console.error("[EmployeeDocumentController.getDocuments]", error);
      res.status(500).json({ success: false, message: error.message });
    }
  }

  static async uploadDocument(req: Request, res: Response): Promise<void> {
    try {
      const companyId = (req as any).user?.company_id || (req as any).user?.companyId || 1;
      const { employee_id, document_type, doc_type, document_number, file_url } = req.body;
      const docType = document_type || doc_type;

      if (!docType) {
        res.status(400).json({
          success: false,
          message: "document_type is required."
        });
        return;
      }

      const uploadedFile = (req as any).file as Express.Multer.File | undefined;
      // Save only the unsigned path in DB under private `documents/`.
      // Responses return a short-lived HMAC-signed URL so Angular needs no header changes.
      const resolvedFileUrl = uploadedFile
        ? `/uploads/documents/${uploadedFile.filename}`
        : (file_url ? stripMediaSignature(String(file_url)) : undefined);

      if (!resolvedFileUrl) {
        res.status(400).json({
          success: false,
          message: "A document file or file_url is required."
        });
        return;
      }

      const doc = EmployeeDocumentController.repo.create({
        company_id: companyId,
        employee_id: Number(employee_id || 1),
        document_type: docType as DocumentType,
        document_number: document_number || "DOC-AUTO",
        file_url: resolvedFileUrl,
        verification_status: DocumentVerificationStatus.PENDING
      });

      await EmployeeDocumentController.repo.save(doc);

      res.status(201).json({
        success: true,
        message: "Document uploaded successfully and pending verification.",
        data: {
          ...doc,
          file_url: signPrivateMediaUrl(doc.file_url, { forceSign: true }),
          doc_type: doc.document_type,
          is_verified: false,
        }
      });
    } catch (error: any) {
      console.error("[EmployeeDocumentController.uploadDocument]", error);
      res.status(500).json({ success: false, message: error.message });
    }
  }

  static async verifyDocument(req: Request, res: Response): Promise<void> {
    try {
      const { id } = req.params;
      const { status, rejection_reason } = req.body;
      const companyId = (req as any).user?.company_id || (req as any).user?.companyId || 1;
      const reviewerId = (req as any).user?.userId || (req as any).user?.user_id;

      const doc = await EmployeeDocumentController.repo.findOne({
        where: { id: Number(id) }
      });

      if (!doc) {
        res.status(404).json({ success: false, message: "Document record not found." });
        return;
      }

      const targetStatus = status && String(status).toUpperCase() === "REJECTED"
        ? DocumentVerificationStatus.REJECTED
        : DocumentVerificationStatus.APPROVED;

      doc.verification_status = targetStatus;
      doc.rejection_reason = targetStatus === DocumentVerificationStatus.REJECTED ? rejection_reason : undefined;
      doc.verified_by = reviewerId;
      doc.verified_at = new Date();

      await EmployeeDocumentController.repo.save(doc);

      res.status(200).json({
        success: true,
        message: `Document verification ${targetStatus.toLowerCase()} successfully.`,
        data: {
          ...doc,
          file_url: signPrivateMediaUrl(doc.file_url, { forceSign: true }),
          doc_type: doc.document_type,
          is_verified: targetStatus === DocumentVerificationStatus.APPROVED,
        }
      });
    } catch (error: any) {
      console.error("[EmployeeDocumentController.verifyDocument]", error);
      res.status(500).json({ success: false, message: error.message });
    }
  }

  /**
   * Private authenticated download route for employee documents.
   * Allowed: Super Admin, same-company Admin / Branch Manager, or the owning employee (matching email).
   */
  static async serveDocumentFile(req: any, res: Response): Promise<void> {
    try {
      const filename = String(req.params.filename || "");
      if (!isSafeStoredFilename(filename)) {
        res.status(400).json({ success: false, message: "Invalid file name" });
        return;
      }

      const r2Key = `documents/${filename}`;
      const hasValidSig = verifySignedMediaRequest(r2Key, req.query.exp, req.query.sig);

      if (!hasValidSig) {
        const user = req.user;
        if (!user) {
          res.status(401).json({ success: false, message: "Unauthorized" });
          return;
        }

        if (!user.isSuperAdmin) {
          const doc = await EmployeeDocumentController.repo
            .createQueryBuilder("d")
            .where("d.file_url LIKE :needle", { needle: `%${filename}` })
            .getOne();

          if (!doc) {
            res.status(404).json({ success: false, message: "Document not found" });
            return;
          }

          const userCompanyId = Number(user.companyId ?? user.company_id ?? 0);
          const userType = String(user.userType || user.user_type || "").trim().toLowerCase();
          const isCompanyAdmin =
            userCompanyId > 0 &&
            userCompanyId === Number(doc.company_id) &&
            [UserType.SUPER_ADMIN, UserType.ADMIN, UserType.BRANCH_MANAGER]
              .map((r) => String(r).toLowerCase())
              .includes(userType);

          let isOwner = false;
          if (!isCompanyAdmin && user.email) {
            const emp = await dataSource.getRepository(Employee).findOne({
              where: { id: Number(doc.employee_id) },
            });
            if (emp?.email && emp.email.toLowerCase().trim() === String(user.email).toLowerCase().trim()) {
              isOwner = true;
            }
          }

          if (!isCompanyAdmin && !isOwner) {
            res.status(403).json({ success: false, message: "Forbidden" });
            return;
          }
        }
      }
      if (isR2Available()) {
        const obj = await getMediaObject(r2Key);
        if (!obj) {
          res.status(404).json({ success: false, message: "Document not found" });
          return;
        }
        const buf = Buffer.from(await obj.arrayBuffer());
        res.setHeader("Content-Type", obj.httpMetadata?.contentType || "application/octet-stream");
        res.setHeader("Cache-Control", "private, no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Content-Length", String(buf.length));
        res.send(buf);
        return;
      }

      const docsDir = path.resolve(path.join(UPLOADS_ROOT, "documents"));
      const filePath = path.resolve(path.join(docsDir, filename));
      if (!filePath.startsWith(docsDir + path.sep) || !fs.existsSync(filePath)) {
        res.status(404).json({ success: false, message: "Document not found" });
        return;
      }
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.sendFile(filePath);
    } catch (error: any) {
      console.error("[EmployeeDocumentController.serveDocumentFile]", error);
      res.status(500).json({ success: false, message: error.message || "Failed to load document" });
    }
  }
}
