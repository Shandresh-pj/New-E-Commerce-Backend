import crypto from "crypto";
import bcrypt from "bcryptjs";

import {
  Controller,
  Post,
  Get,
  Middleware,
  Swagger,
  Put,
  Delete
} from "../decorators";

import { NextFunction } from "express";

import authenticateMiddleware from "../middleware/authenticate.middleware";

import dataSource from "../config/database";

import { Company } from "../entities/company";
import { User, UserRole } from "../entities/user";
import { In, ILike } from "typeorm";
import { RolePermission } from "../entities/role-access";
import { BranchStock } from "../entities/branch_stock";
import { BiometricDevice, BiometricAuthLog } from "../entities/biometric_device.entity";
import { AttendanceNotification } from "../entities/attendance_notification.entity";
import { Attendance, AttendanceBreakLog } from "../entities/attendance.entity";
import { Salary } from "../entities/salary";
import { LeaveRequest } from "../entities/leave.entity";
import { Shift, ShiftAssignment } from "../entities/shift.entity";

import { BreakPolicy } from "../entities/break_policy.entity";
import { BreakSetting } from "../entities/break-setting.entity";
import { ProfitLoss } from "../entities/profit_loss.entity";
import { ProductApproval } from "../entities/productApproval";
import { InvoiceSettings } from "../entities/invoiceSettings";
import { Invoice } from "../entities/invoice";
import { DeliveryAssignment, DeliveryTracking } from "../entities/delivery.entity";
import { Order } from "../entities/order";
import { Employee } from "../entities/employee.entity";
import { Register } from "../entities/register";
import { UserAddress } from "../entities/userAddress";

import { EmailService } from "../utils/sendEmailOtp";

import { UserType } from "../utils/Role-Access";
import { Role } from "../entities/roles";
import { AuditLog } from "../entities/auditLogs";
import { Branch } from "../entities/branch";
import rateLimit from "express-rate-limit";
import { WorkerStore } from "../utils/workerStore";
import { auditMiddleware } from "../middleware/audit.Middleware";

const isWorkerRuntime =
  (typeof navigator === "object" &&
    navigator !== null &&
    navigator.userAgent === "Cloudflare-Workers") ||
  typeof (globalThis as any).WebSocketPair === "function";

export const verifyEmailLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: "Too many verification attempts",
  ...(isWorkerRuntime
    ? {
        store: new WorkerStore({ prefix: "verify-email:" }),
        keyGenerator: (req: any) => {
          const cfIp = req.headers?.["cf-connecting-ip"];
          if (typeof cfIp === "string" && cfIp.trim()) return cfIp.trim();
          const xff = req.headers?.["x-forwarded-for"];
          if (typeof xff === "string" && xff.trim()) return xff.split(",")[0].trim();
          return req.ip || "unknown";
        },
        validate: { keyGeneratorIpFallback: false },
      }
    : {}),
});

@Controller("/companies")
export class CompanyController {

  // ============================================
  // CREATE COMPANY
  // ============================================

@Post("/")
@Middleware([authenticateMiddleware,auditMiddleware("ADMIN"),])
@Swagger(
"Create Company",
"Super Admin Create Company"
)
public async create(
req:any,
res:any,
next:NextFunction
){

const queryRunner=
dataSource.createQueryRunner();

await queryRunner.connect();

await queryRunner.startTransaction();

try{

// =====================================
// ONLY SUPER ADMIN
// =====================================

if(!req.user.isSuperAdmin){

await queryRunner.rollbackTransaction();

return res.status(403).json({

success:false,
message:
"Only Super Admin can create companies"

});

}


// =====================================
// REQUEST BODY
// =====================================

const {
  name,
  email,
  phone,
  address,
  role_id,
  adminType,           // 'Admin' | 'Hospital_Admin'
  razorpay_key_id,
  razorpay_key_secret
} = req.body;

const gst_number = req.body.gst_number || null;

// Map frontend adminType to backend UserType enum
const resolvedUserType: UserType =
  adminType === 'Hospital_Admin' ? UserType.HOSPITAL_ADMIN : UserType.ADMIN;


// =====================================
// REPOSITORIES
// =====================================

const companyRepo=
queryRunner.manager.getRepository(
Company
);

const userRepo=
queryRunner.manager.getRepository(
User
);

const roleRepo=
queryRunner.manager.getRepository(
UserRole
);

const roleMasterRepo=
queryRunner.manager.getRepository(
Role
);


// =====================================
// NAME & EMAIL EXIST CHECK
// =====================================

const existingCompanyByName = await companyRepo.findOne({
  where: { name: ILike(name.trim()) }
});

if (existingCompanyByName) {
  await queryRunner.rollbackTransaction();
  return res.status(409).json({
    success: false,
    message: `Admin / Company with name '${name.trim()}' already exists`
  });
}

const existingUser=
await userRepo.findOne({
where:{
email
}
});

if(existingUser){

await queryRunner.rollbackTransaction();

return res.status(400).json({

success:false,
message:"Email already exists"

});

}


// =====================================
// ROLE VALIDATION
// =====================================

const role=
await roleMasterRepo.findOne({

where:{
id:role_id
}

});

if(!role){

await queryRunner.rollbackTransaction();

return res.status(404).json({

success:false,
message:"Role not found"

});

}


// =====================================
// OPTIONAL SECURITY
// Prevent assigning super admin
// =====================================

if(role.name==="SUPER_ADMIN"){

await queryRunner.rollbackTransaction();

return res.status(400).json({

success:false,
message:
"Super Admin role cannot be assigned"

});

}


// =====================================
// TEMP PASSWORD
// =====================================

const tempPassword=
crypto
.randomBytes(6)
.toString("hex");

const hashedPassword=
await bcrypt.hash(
tempPassword,
12
);

const verifyToken=
crypto.randomUUID();


// =====================================
// CREATE COMPANY ADMIN USER
// =====================================

const companyAdmin =
userRepo.create({

name:
`${name} Admin`,

email,

password:
hashedPassword,

mobilenumber:
phone,

emailVerified:
false,

verificationToken:
verifyToken,

mustChangePassword:
true,

isActive:true,

isSuperAdmin:false,

userType: resolvedUserType

});

const savedUser=
await userRepo.save(
companyAdmin
);


// =====================================
// CREATE COMPANY
// =====================================

const company = companyRepo.create({
  name,
  email,
  phone,
  address,
  gst_number,
  razorpay_key_id,
  razorpay_key_secret,
  owner_id: savedUser.id
});

const savedCompany=
await companyRepo.save(
company
);


// =====================================
// CREATE USER ROLE MAPPING
// =====================================

await roleRepo.save({

user:{
id:
savedUser.id
},

role:{
id:
role_id
},

company:{
id:
savedCompany.id
}

});



// =====================================
// COMMIT
// =====================================

await queryRunner.commitTransaction();


// =====================================
// EMAIL OUTSIDE TRANSACTION
// =====================================

EmailService.sendCompanyAdminCredentials(
  email,
  tempPassword,
  verifyToken
).catch((error: any) => {
  console.log("Mail Error:", error);
});


// =====================================
// RESPONSE
// =====================================

return res.status(201).json({
  success: true,
  message: "Company created successfully",
  companyId: savedCompany.id,

adminUserId:
savedUser.id

});

}
catch(error:any){

await queryRunner.rollbackTransaction();

return res.status(500)
.json({

success:false,
message:error.message

});

}
finally{

await queryRunner.release();

}

}

  @Put("/:id")
@Middleware([authenticateMiddleware])
@Swagger("Update Company", "Super Admin Update Company")
public async update(
  req: any,
  res: any,
  next: NextFunction
) {

  const queryRunner =
    dataSource.createQueryRunner();

  await queryRunner.connect();
  await queryRunner.startTransaction();

  try {

    if (!req.user.isSuperAdmin) {

      return res.status(403).json({
        success: false,
        message:
          "Only Super Admin can update companies"
      });

    }

    const companyId =
      Number(req.params.id);

    const {
      name,
      email,
      phone,
      address,
      gst_number,
      razorpay_key_id,
      razorpay_key_secret
    } = req.body;

    const companyRepo =
      queryRunner.manager.getRepository(
        Company
      );

    const userRepo =
      queryRunner.manager.getRepository(
        User
      );

    // ==========================
    // FIND COMPANY
    // ==========================

    const company =
      await companyRepo.findOne({
        where: {
          id: companyId
        }
      });

    if (!company) {

      await queryRunner.rollbackTransaction();

      return res.status(404).json({
        success: false,
        message:
          "Company not found"
      });

    }

    // ==========================
    // FIND COMPANY ADMIN
    // ==========================

    const companyAdmin =
      await userRepo.findOne({
        where: {
          id: company.owner_id
        }
      });

    // ==========================
    // EMAIL DUPLICATE CHECK
    // ==========================

    if (
      email &&
      email !== company.email
    ) {

      const existingUser =
        await userRepo.findOne({
          where: { email }
        });

      if (
        existingUser &&
        existingUser.id !==
        companyAdmin?.id
      ) {

        await queryRunner.rollbackTransaction();

        return res.status(400).json({
          success: false,
          message:
            "Email already exists"
        });

      }

    }

    // ==========================
    // UPDATE COMPANY
    // ==========================

    company.name =
      name ??
      company.name;

    company.email =
      email ??
      company.email;

    company.phone =
      phone ??
      company.phone;

    company.address =
      address ??
      company.address;
    company.gst_number =
      req.body.gst_number !== undefined
        ? (req.body.gst_number || null)
        : company.gst_number;

    company.razorpay_key_id =
      razorpay_key_id !== undefined
        ? razorpay_key_id
        : company.razorpay_key_id;

    if (razorpay_key_secret !== undefined && razorpay_key_secret !== "••••••••••••••••") {
      company.razorpay_key_secret = razorpay_key_secret;
    }

    await companyRepo.save(
      company
    );

    // ==========================
    // UPDATE ADMIN USER
    // ==========================

    if (companyAdmin) {

      companyAdmin.name = name
        ? `${name} Admin`
        : companyAdmin.name;


      companyAdmin.email =
        email ??
        companyAdmin.email;

      companyAdmin.mobilenumber =
        phone ??
        companyAdmin.mobilenumber;

      await userRepo.save(
        companyAdmin
      );

    }

    await queryRunner.commitTransaction();

    return res.status(200).json({

      success: true,
      message:
        "Company updated successfully",

      company

    });

  } catch (error: any) {

    await queryRunner.rollbackTransaction();

    return res.status(500).json({

      success: false,
      message:
        error.message

    });

  } finally {

    await queryRunner.release();

  }

}

  // ============================================
  // GET ALL COMPANIES
  // ============================================

@Get("/")
@Middleware([
authenticateMiddleware
])
@Swagger(
"Get Companies",
"Get companies with branches and employees"
)
public async getAll(
req:any,
res:any
){

try{


// Security

if(
!req.user
){

return res.status(401)
.json({

success:false,
message:"Unauthorized"

});

}


const repo=
dataSource.getRepository(
Company
);


let companies=[];


// Super admin

    if(req.user.isSuperAdmin) {
      companies = await repo.find({
        relations: {
          userRoles: {
            user: true,
            role: true,
            branch: true
          }
        },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          address: true,
          gst_number: true,
          razorpay_key_id: true,
          razorpay_key_secret: true
        },
        order: {
          id: "DESC"
        }
      });
    } else {
      if(!req.user.companyId) {
        return res.status(400).json({
          success: false,
          message: "No company assigned to this account"
        });
      }
      
      companies = await repo.find({
        where: { id: req.user.companyId },
        relations: {
          userRoles: {
            user: true,
            role: true,
            branch: true
          }
        },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          address: true,
          gst_number: true,
          razorpay_key_id: true,
          razorpay_key_secret: true
        },
        order: {
          id: "DESC"
        }
      });
    }

    const sanitizedCompanies = companies.map((c: any) => ({
      ...c,
      razorpay_key_secret: c.razorpay_key_secret ? "••••••••••••••••" : ""
    }));

    return res.status(200).json({
      success: true,
      count: sanitizedCompanies.length,
      data: sanitizedCompanies
    });
} catch(error:any){

console.log(
error
);

return res.status(500)
.json({

success:false,
message:error.message

});

}

}
  // ============================================
  // GET COMPANY BY ID
  // ============================================

  @Get("/:id")
  @Middleware([authenticateMiddleware])
  @Swagger("Get Company","Get Company By Id")
  public async getOne(
    req: any,
    res: any
  ) {

    if (!req.user.isSuperAdmin && req.user.companyId !== Number(req.params.id)) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to view this company's details"
      });
    }

    const repo =
      dataSource.getRepository(
        Company
      );

    const company =
      await repo.findOne({
        where: {
          id:
            Number(
              req.params.id
            )
        }
      });

    if (!company) {
      return res.status(404).json({
        success: false,
        message:
          "Company not found"
      });
    }

    if (company.razorpay_key_secret) {
      company.razorpay_key_secret = "••••••••••••••••";
    }

    return res.json({
      success: true,
      data: company
    });
  }

  // ============================================
  // VERIFY EMAIL
  // ============================================

@Get("/verify/:token")
@Swagger("Verify Email", "Verify user email securely")
public async verifyEmail(req: any, res: any) {
  const userRepo = dataSource.getRepository(User);

  try {
    const token = req.params.token;

    if (!token) {
      return res.status(400).json({
        success: false,
        message: "Token is required"
      });
    }

    const user = await userRepo.findOne({
      where: {
        verificationToken: token
      }
    });

    if (!user) {
      return res.status(400).json({
        success: false,
        message: "Invalid or already used token"
      });
    }

    // expiry validation
    if (
      user.verificationTokenExpires &&
      new Date() > user.verificationTokenExpires
    ) {
      return res.status(400).json({
        success: false,
        message: "Verification token expired"
      });
    }

    user.emailVerified = true;
    user.verificationToken = null;
    user.verificationTokenExpires = null;

    await userRepo.save(user);

    if (user.email) {
      EmailService.sendWelcomeEmail(user.email, user.name || "Admin").catch((e: any) => {
        console.warn("[Company Verify] Welcome email skipped:", e?.message || e);
      });
    }

    return res.json({
      success: true,
      message: "Email verified successfully"
    });

  } catch (error) {
    return res.status(500).json({
      success: false,
      message: "Internal server error"
    });
  }
}

@Delete("/:id")
@Middleware([
authenticateMiddleware
])
@Swagger(
"Delete Company",
"Delete company and related records (Super Admin only)"
)
public async delete(
req:any,
res:any
){

const queryRunner=
dataSource.createQueryRunner();

await queryRunner.connect();

await queryRunner.startTransaction();

try{

if(
!req.user?.isSuperAdmin
){

return res.status(403)
.json({

success:false,
message:
"Only Super Admin can delete companies"

});

}

    const companyId = Number(req.params.id);
    const companyRepo = queryRunner.manager.getRepository(Company);
    const company = await companyRepo.findOne({ where: { id: companyId } });

    if (!company) {
      await queryRunner.rollbackTransaction();
      return res.status(404).json({
        success: false,
        message: "Company not found"
      });
    }

    // Clean up all dependent metrics, logs, transactions and profiles first
    await queryRunner.manager.query(`DELETE FROM user_roles WHERE company_id = $1`, [companyId]);
    await queryRunner.manager.delete(RolePermission, { company_id: companyId });
    await queryRunner.manager.delete(BranchStock, { company_id: companyId });
    await queryRunner.manager.delete(BiometricAuthLog, { company_id: companyId });
    await queryRunner.manager.delete(BiometricDevice, { company_id: companyId });
    await queryRunner.manager.delete(AttendanceNotification, { company_id: companyId });
    await queryRunner.manager.delete(AttendanceBreakLog, { company_id: companyId });
    await queryRunner.manager.delete(Attendance, { company_id: companyId });
    await queryRunner.manager.delete(Salary, { company_id: companyId });
    await queryRunner.manager.delete(LeaveRequest, { company_id: companyId });
    await queryRunner.manager.delete(ShiftAssignment, { company_id: companyId });

    await queryRunner.manager.delete(Shift, { company_id: companyId });
    await queryRunner.manager.delete(BreakPolicy, { company_id: companyId });
    await queryRunner.manager.delete(BreakSetting, { company_id: companyId });
    await queryRunner.manager.delete(ProfitLoss, { company_id: companyId });
    await queryRunner.manager.delete(ProductApproval, { company_id: companyId });
    await queryRunner.manager.delete(InvoiceSettings, { company_id: companyId });
    await queryRunner.manager.delete(Invoice, { company_id: companyId });
    await queryRunner.manager.delete(DeliveryAssignment, { company_id: companyId });
    await queryRunner.manager.delete(DeliveryTracking, { company_id: companyId });
    await queryRunner.manager.delete(Order, { company_id: companyId });
    await queryRunner.manager.delete(Employee, { company_id: companyId });

    // Clean up customer addresses first to prevent Register constraints
    const registers = await queryRunner.manager.find(Register, { where: { company_id: companyId } });
    const registerIds = registers.map(r => r.id);
    if (registerIds.length > 0) {
      await queryRunner.manager.delete(UserAddress, { userId: In(registerIds) });
    }

    await queryRunner.manager.delete(Register, { company_id: companyId });
    await queryRunner.manager.query(`DELETE FROM branches WHERE company_id = $1`, [companyId]);

    await companyRepo.remove(company);

    await queryRunner.commitTransaction();

return res.status(200)
.json({

success:true,
message:
"Company deleted successfully"

});

}
catch(error:any){

if(
queryRunner.isTransactionActive
){

await queryRunner.rollbackTransaction();

}

return res.status(500)
.json({

success:false,
message:
error.message

});

}
finally{

await queryRunner.release();

}

}
  
}