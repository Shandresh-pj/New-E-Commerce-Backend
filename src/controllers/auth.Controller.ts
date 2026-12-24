import {
  Request,
  Response,
  NextFunction,
} from "express";

import bcrypt from "bcryptjs";
import path from "path";
import jwt from "jsonwebtoken";
import { generateToken, generateRefreshToken } from "../utils/jwt";

import {
  Controller,
  Post,
  Middleware,
  Swagger,
  Get,
  Delete,
} from "../decorators";

import validate from "../middleware/validate";

import dataSource from "../config/database";

import { Register } from "../entities/register";
import { CreateProfileDto, LoginDto, RegisterDto, UpdateProfileDto } from "../dto/register.dto";
import { Put } from "../decorators/put";
import authenticateMiddleware from "../middleware/authenticate.middleware";
// import { permissionGuard } from "../middleware/permissionGuard.middleware";
import { User, UserRole } from "../entities/user";
import { RolePermission } from "../entities/role-access";
import { PasswordReset } from "../entities/password-reset.entity";
import { EmailService, generateTempPassword } from "../utils/sendEmailOtp";

import { UserType } from "../utils/Role-Access";
import { Menu, Permission } from "../entities/menu";
import { Role } from "../entities/roles";
import { Company } from "../entities/company";
import { Branch } from "../entities/branch";
import { TenantService } from "../middleware/tenantFilter.middleware";
import { PermissionService } from "../services/permission.service";

const buildUploadedFileUrl = (
  file?: Express.Multer.File
): string | undefined => {
  if (!file) return undefined;
  const relativePath = path
    .relative(process.cwd(), file.path)
    .split(path.sep)
    .join("/");
  return `/${relativePath}`;
};

@Controller("/auth")
export class AuthController {

  // @Post("/register")
  // @Middleware([validate(RegisterDto)])
  // @Swagger("Register User", "Create normal user with default role")
  // public async register(req: any, res: any, next: NextFunction) {
  //   const queryRunner = dataSource.createQueryRunner();
  //   await queryRunner.connect();
  //   await queryRunner.startTransaction();

  //   try {

  //     const { name, email, password, mobilenumber } = req.body;

  //     const userRepo = queryRunner.manager.getRepository(User);
  //     const roleRepo = queryRunner.manager.getRepository(UserRole);

  //     const exists = await userRepo.findOne({ where: { email } });

  //     if (exists) {
  //       await queryRunner.rollbackTransaction();
  //       return res.status(400).json({
  //         message: "Email already exists"
  //       });
  //     }

  //     const hashed = await bcrypt.hash(password, 10);

  //     const user = userRepo.create({
  //       name,
  //       email,
  //       password: hashed,
  //       mobilenumber,
  //       isSuperAdmin: false
  //     });

  //     await userRepo.save(user);

  //     await roleRepo.save({
  //       user_id: user.id,
  //       role_id: 7, // CUSTOMER
  //       company_id: 1
  //     });

  //     await queryRunner.commitTransaction();

  //     return res.json({
  //       success: true,
  //       message: "User registered successfully",
  //       data: user
  //     });

  //   } catch (err) {
  //     await queryRunner.rollbackTransaction();
  //     next(err);
  //   } finally {
  //     await queryRunner.release();
  //   }
  // }

    // =====================================================
  // REGISTER (PUBLIC - CUSTOMER ONLY)
  // =====================================================

 @Post("/register")
@Middleware([validate(RegisterDto)])
@Swagger(
"Register User",
"Customer registration"
)
public async register(
req:any,
res:any,
next:NextFunction
){

const queryRunner=
dataSource.createQueryRunner();

await queryRunner.connect();

await queryRunner.startTransaction();

try{

const{

name,
email,
password,
mobilenumber,
role_id,
company_id

}=req.body;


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


// Email exists check

const exists=
await userRepo.findOne({

where:{
email
}

});

if(exists){

await queryRunner.rollbackTransaction();

return res.status(400)
.json({

success:false,
message:"Email already exists"

});

}


// Role validation

const role=
await roleMasterRepo.findOne({

where:{
id:role_id
}

});

if(!role){

await queryRunner.rollbackTransaction();

return res.status(404)
.json({

success:false,
message:"Role not found"

});

}


// Optional security
// Prevent Super Admin registration

if(
role.name==="Super_Admin"
){

await queryRunner.rollbackTransaction();

return res.status(403)
.json({

success:false,
message:
"Cannot assign Super Admin role"

});

}


// Password hash

const hashed=
await bcrypt.hash(
password,
12
);


// Create user

const user=
userRepo.create({

name,
email,
password:hashed,
mobilenumber,

userType:
UserType.CUSTOMER,

isSuperAdmin:false,

mustChangePassword:false,

isActive:true

});


const savedUser=
await userRepo.save(
user
);


// Save role mapping

// Save role mapping

await roleRepo.save({

user_id: savedUser.id,

role_id: role_id,

company_id:
company_id
?company_id
:undefined

});


await queryRunner
.commitTransaction();

EmailService.sendWelcomeEmail(
  savedUser.email,
  savedUser.name || "Valued Member"
).catch((mailErr: any) => {
  console.warn("[Auth Register] Welcome email skipped:", mailErr?.message || mailErr);
});

// remove password from response

const{
password:removed,
...userResponse
}=savedUser;


return res.status(201)
.json({

success:true,

message:
"User registered successfully",

data:
userResponse

});

}
catch(error:any){

await queryRunner
.rollbackTransaction();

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


  /**
   * LOGIN USER
   */
@Post("/login")
@Middleware([
validate(LoginDto)
])
public async login(
req:Request,
res:Response
){

try{

const{
email,
password
}=req.body;

const userRepo=
dataSource.getRepository(
User
);

const userRoleRepo=
dataSource.getRepository(
UserRole
);


// =====================================
// FIND USER
// =====================================

const user=
await userRepo.findOne({

where:{
email
}

});

if(!user){

return res.status(401)
.json({

success:false,
message:
"Invalid email or password"

});

}


// =====================================
// USER ACTIVE CHECK
// =====================================

if(!user.isActive){

return res.status(403)
.json({

success:false,
message:
"Account disabled"

});

}


// =====================================
// PASSWORD CHECK
// =====================================

const matched=
await bcrypt.compare(

password,
user.password

);

if(!matched){

return res.status(401)
.json({

success:false,
message:
"Invalid email or password"

});

}


// =====================================
// GET USER ROLES
// =====================================

const userRoles=
await userRoleRepo.find({

where:{

user:{
id:user.id
}

},

relations:{

role:true,
company:true,
branch:true

}

});


if(
!userRoles.length &&
!user.isSuperAdmin
){

return res.status(403)
.json({

success:false,
message:
"No role assigned"

});

}


// =====================================
// JWT â€” LEAN PAYLOAD (no permissions/menus)
// =====================================
// Permissions and menus are intentionally omitted from the JWT to keep
// the Authorization header small. Users with many role-permission rows
// can produce tokens >8KB which Render's nginx proxy rejects (431 error).
//
// The frontend fetches permissions fresh via GET /auth/me/permissions
// immediately after login and on every socket "permissions-updated" event,
// so embedding them in the token provides zero benefit.

    // Permissions and menus are intentionally omitted from the JWT...

const payload = {
  userId:      user.id,
  email:       user.email,
  userType:    user.userType,
  isSuperAdmin: user.isSuperAdmin,
  company_id:
    userRoles[0]?.company?.id ?? userRoles[0]?.company_id ?? null,
  branch_id:
    userRoles[0]?.branch?.id ?? userRoles[0]?.branch_id ?? null,
  roles: userRoles.map(x => ({
    roleId: x.role?.id ?? x.role_id ?? 0,
    name:   x.role?.name ?? ""
  })),
};

const token = generateToken(payload, "1d");
const refreshToken = generateRefreshToken({ userId: user.id }, "7d");

// Hash refresh token for security and save
const hashedRefreshToken = await bcrypt.hash(refreshToken, 12);
user.refreshToken = hashedRefreshToken;
await userRepo.save(user);

if (user.email) {
  const loginIp =
    (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() ||
    req.ip ||
    "Unknown";
  const countryHint =
    (req.headers["cf-ipcountry"] as string) ||
    (req.headers["x-vercel-ip-country"] as string) ||
    "Authenticated Web Session";
  EmailService.sendLoginAlert(
    user.email,
    user.name || "User",
    loginIp,
    countryHint
  ).catch((mailErr: any) => {
    console.warn("[Auth Login] Login alert email skipped:", mailErr?.message || mailErr);
  });
}


// =====================================
// REMOVE PASSWORD
// =====================================

const{
password:userPassword,
...safeUser

}=user;


// =====================================
// RESPONSE
// =====================================

// permissions/menus are NOT in the JWT or this response body.
// The frontend calls GET /auth/me/permissions immediately after login
// and on every socket "permissions-updated" event to get fresh access data.
return res.status(200)
.json({

success:true,

message:
"Login successful",

token,
refreshToken,

user:safeUser,

roles:
userRoles.map(

r=>({

roleId:
r.role.id,

role:
r.role.name,

company:
r.company,

branch:
r.branch

})

)

});

}
catch(error:any){

return res.status(500)
.json({

success:false,
message:
error.message

});

}

}

@Post("/create-superadmin")
@Swagger(
"Create SuperAdmin",
"Create first Super Admin or create additional Super Admins"
)
public async createSuperAdmin(
req:any,
res:any
){

const queryRunner=
dataSource.createQueryRunner();

await queryRunner.connect();

await queryRunner.startTransaction();

try{

const userRepo=
queryRunner.manager.getRepository(
User
);

const roleRepo=
queryRunner.manager.getRepository(
Role
);

const userRoleRepo=
queryRunner.manager.getRepository(
UserRole
);


// =====================================
// CHECK EXISTING SUPER ADMINS
// =====================================

const superAdminCount=
await userRepo.count({

where:{
isSuperAdmin:true
}

});


// =====================================
// IF SUPER ADMIN EXISTS
// REQUIRE AUTH
// =====================================

if(

superAdminCount>0 &&

!req.user?.isSuperAdmin

){

if(
queryRunner.isTransactionActive
){

await queryRunner.rollbackTransaction();

}

return res.status(403)
.json({

success:false,

message:
"Only Super Admin can create another Super Admin"

});

}


// =====================================
// REQUEST BODY
// =====================================

const{

name,
email,
password,
mobilenumber

}=req.body;


// =====================================
// VALIDATION
// =====================================

if(

!name ||
!email ||
!password ||
!mobilenumber

){

if(
queryRunner.isTransactionActive
){

await queryRunner.rollbackTransaction();

}

return res.status(400)
.json({

success:false,

message:
"All fields are required"

});

}


if(
password.length<6
){

if(
queryRunner.isTransactionActive
){

await queryRunner.rollbackTransaction();

}

return res.status(400)
.json({

success:false,

message:
"Password must be at least 8 characters"

});

}


// =====================================
// EMAIL EXISTS
// =====================================

const existing=
await userRepo.findOne({

where:{
email
}

});


if(existing){

if(
queryRunner.isTransactionActive
){

await queryRunner.rollbackTransaction();

}

return res.status(400)
.json({

success:false,

message:
"Email already exists"

});

}


// =====================================
// HASH PASSWORD
// =====================================

const hashedPassword=
await bcrypt.hash(
password,
12
);


// =====================================
// CREATE USER
// =====================================

const user=
userRepo.create({

name,
email,

password:
hashedPassword,

mobilenumber,

isSuperAdmin:true,

userType:
UserType.SUPER_ADMIN,

mustChangePassword:false,

isActive:true

});


const savedUser=
await userRepo.save(
user);


// =====================================
// GET ROLE
// =====================================

let superRole=
await roleRepo.findOne({

where:{

name:
"Super_Admin"

}

});


// =====================================
// CREATE ROLE IF MISSING
// =====================================

if(!superRole){

superRole=
roleRepo.create({

name:
"Super_Admin",

isActive:true

});

superRole=
await roleRepo.save(
superRole);

}


// =====================================
// ASSIGN ROLE
// =====================================

const userRole=
userRoleRepo.create({

user:{
id:savedUser.id
},

role:{
id:superRole.id
}

});

await userRoleRepo.save(
userRole);


// =====================================
// COMMIT
// =====================================

await queryRunner.commitTransaction();


// =====================================
// REMOVE PASSWORD
// =====================================

const{
password:removedPassword,
...safeUser

}=savedUser;


// =====================================
// RESPONSE
// =====================================

return res.status(201)
.json({

success:true,

message:
"Super Admin created successfully",

data:{

...safeUser,

role:
superRole.name

}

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

/**
 * SELECT CONTEXT
 */
@Post("/select-context")
@Middleware([authenticateMiddleware])
@Swagger("Select Context", "Company + Branch + Role selection")
public async selectContext(
  req: any,
  res: any
) {

  const {
    user_id,
    company_id,
    branch_id,
    role_id
  } = req.body;

  try {

    const userRepo =
      dataSource.getRepository(User);

    const permissionRepo =
      dataSource.getRepository(Permission);

    const rolePermissionRepo =
      dataSource.getRepository(RolePermission);

    const user =
      await userRepo.findOne({
        where: {
          id: user_id
        }
      });

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found"
      });
    }

    let permissions: any[] = [];
    let menus: any[] = [];

    // ===============================
    // SUPER ADMIN => FULL ACCESS
    // ===============================
    if (
      user.userType === UserType.SUPER_ADMIN ||
      user.isSuperAdmin === true
    ) {

      permissions =
        await permissionRepo.find({
          relations: {
            menu: true
          }
        });

      menus = permissions.map((p: any) => ({
        id: p.menu.id,
        name: p.menu.name,
        path: p.menu.path,
        icon: p.menu.icon
      }));

    }

    // ===============================
    // NORMAL USER => ROLE ACCESS
    // ===============================
    else {

      if (!role_id) {
        return res.status(400).json({
          success: false,
          message: "Role Id required"
        });
      }

      const rolePermissions =
        await rolePermissionRepo.find({
          where: {
            role_id
          },
          relations: {
            permission: {
              menu: true
            }
          }
        });

      permissions = rolePermissions.map(
        (rp: any) => rp.permission
      );

      menus = rolePermissions.map(
        (rp: any) => ({
          id: rp.permission.menu.id,
          name: rp.permission.menu.name,
          path: rp.permission.menu.path,
          icon: rp.permission.menu.icon
        })
      );
    }

    // Remove duplicate menus
    menus = menus.filter(
      (menu, index, self) =>
        index ===
        self.findIndex(
          m => m.id === menu.id
        )
    );

    // Create token â€” permissions and menus are NOT included in the JWT payload.
    // Embedding them causes tokens >8KB which Render's Nginx proxy rejects (431 error).
    // The frontend receives them in the response body and stores in sessionStorage.
    // On each API call the frontend sends only the compact token in Authorization header.
    const token = jwt.sign(
      {
        user_id,
        company_id,
        branch_id,
        role_id,

        userType: user.userType,
        isSuperAdmin: user.isSuperAdmin,

        // DO NOT include permissions or menus here â€” too large for HTTP headers
      },
      process.env.JWT_SECRET!,
      {
        expiresIn: "1d"  // Match the access token lifetime in /auth/login
      }
    );

    return res.status(200).json({
      success: true,
      message: "Context selected",

      token,

      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        userType: user.userType,
        isSuperAdmin: user.isSuperAdmin
      },

      menus,
      permissions
    });

  } catch (error: any) {

    return res.status(500).json({
      success: false,
      message: error.message
    });

  }
}


@Post("/create-user")
@Middleware([
authenticateMiddleware
])
public async createUser(
req:any,
res:any
){

const queryRunner=
dataSource.createQueryRunner();

await queryRunner.connect();
await queryRunner.startTransaction();

try{


// Only super admin

if(
!req.user?.isSuperAdmin
){

await queryRunner.rollbackTransaction();

return res.status(403)
.json({

success:false,
message:
"Only Super Admin can create users"

});

}


const{

name,
email,
mobilenumber,
userType,
role_id,
company_id,
branch_id

}=req.body;


const userRepo=
queryRunner.manager.getRepository(
User
);

const roleMapRepo=
queryRunner.manager.getRepository(
UserRole
);

const roleRepo=
queryRunner.manager.getRepository(
Role
);

const companyRepo=
queryRunner.manager.getRepository(
Company
);

const branchRepo=
queryRunner.manager.getRepository(
Branch
);


// email exists

const exists=
await userRepo.findOne({

where:{
email
}

});

if(exists){

await queryRunner.rollbackTransaction();

return res.status(409)
.json({

success:false,
message:
"Email already exists"

});

}


// validate role

const role=
await roleRepo.findOne({

where:{
id:role_id
}

});

if(!role){

await queryRunner.rollbackTransaction();

return res.status(404)
.json({

success:false,
message:
"Role not found"

});

}


// validate company

if(company_id){

const company=
await companyRepo.findOne({

where:{
id:company_id
}

});

if(!company){

await queryRunner.rollbackTransaction();

return res.status(404)
.json({

success:false,
message:
"Company not found"

});

}

}


// validate branch

if(branch_id){

const branch=
await branchRepo.findOne({

where:{
id:branch_id
}

});

if(!branch){

await queryRunner.rollbackTransaction();

return res.status(404)
.json({

success:false,
message:
"Branch not found"

});

}

}


// generate password

const tempPassword=
generateTempPassword();

const hashedPassword=
await bcrypt.hash(
tempPassword,
12
);


// create user

const user=
userRepo.create({

name,
email,
mobilenumber,

password:
hashedPassword,

userType,

mustChangePassword:true,

isActive:true,

isSuperAdmin:false

});


const savedUser=
await userRepo.save(
user
);


// assign role

await roleMapRepo.save({

user:{
id:savedUser.id
},

role:{
id:role_id
},

company:
company_id
?{
id:company_id
}
:undefined,

branch:
branch_id
?{
id:branch_id
}
:undefined

});


await queryRunner.commitTransaction();


// send mail outside transaction

EmailService
.sendTemporaryPassword(

email,
tempPassword,
name

).catch(console.error);


return res.status(201)
.json({

success:true,
message:
`${userType} created successfully`

});

}
catch(error:any){

await queryRunner.rollbackTransaction();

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

@Get("/") @Middleware([ authenticateMiddleware ]) 
public async getUsers( req:any, res:any )
{ 
  try{
    const repo = dataSource.getRepository(User);

    if (req.user.isSuperAdmin) {
      const users = await repo.find();
      return res.status(200).json({ success: true, count: users.length, data: users });
    }

    const qb = repo.createQueryBuilder("user")
      .innerJoin("user.userRoles", "ur");

    if (req.user.companyId) {
      qb.andWhere("ur.company_id = :companyId", { companyId: req.user.companyId });
    }

    if (req.user.branchId) {
      qb.andWhere("ur.branch_id = :branchId", { branchId: req.user.branchId });
    }

    const users = await qb.getMany();

    return res.status(200).json({
       success:true,
       count:users.length,
       data:users
      });
    } catch(error:any){
       return res.status(500).json({
        success:false,
        message:error.message
      });
    }
  }

  @Get("/:id") @Middleware([ authenticateMiddleware ])
  public async getUserById( req:any, res:any )
  { try
    { const user= await dataSource .getRepository(User) .findOne({ where:{ id:Number( req.params.id ) } }); 
    if(!user){ return res.status(404).json({
       success:false, 
       message:"User not found" 
      }); 
    } return res.status(200).json({
       success:true, 
       data:user }); 
      } catch(error:any){ 
        return res.status(500).json({
           success:false,
            message:error.message 
          }); 
        } 
      } 
      
/* ========================= Delete User ========================= */ 
@Delete("/:id") @Middleware([ authenticateMiddleware ]) 
public async deleteUser( req:any, res:any ){ 
  try{ 
    const userId = Number( req.params.id );
    const userRepo = dataSource.getRepository( User ); 
    const user = await userRepo.findOne({ where:{ id: userId } }); 
    if(!user){ 
      return res.status(404).json({
        success:false, 
        message:"User not found" 
      }); 
    } 

    const userRoleRepo = dataSource.getRepository(UserRole);
    const rolePermissionRepo = dataSource.getRepository(RolePermission);
    const passwordResetRepo = dataSource.getRepository(PasswordReset);

    // Clean up dependent child table entries first
    await userRoleRepo.delete({ user_id: userId });
    await rolePermissionRepo.delete({ user_id: userId });
    await passwordResetRepo.delete({ user_id: userId });

    await userRepo.delete( userId ); 
    
    return res.status(200).json({
       success:true, 
       message: "User removed successfully" 
    }); 
  } catch(error:any){
    return res.status(500).json({
      success:false,
      message:error.message
    });
  }
}


  // =====================================================
  // ADMIN: FORCE-SET USER PASSWORD (SA only)
  // =====================================================
  @Put("/admin-set-password/:userId")
  @Middleware([authenticateMiddleware])
  public async adminSetPassword(req: any, res: any) {
    try {
      if (!req.user?.isSuperAdmin) {
        return res.status(403).json({ success: false, message: "Super Admin only" });
      }
      const { newPassword } = req.body;
      if (!newPassword || newPassword.length < 6) {
        return res.status(400).json({ success: false, message: "newPassword must be at least 6 chars" });
      }
      const userRepo = dataSource.getRepository(User);
      const user = await userRepo.findOne({ where: { id: Number(req.params.userId) } });
      if (!user) return res.status(404).json({ success: false, message: "User not found" });
      user.password = await bcrypt.hash(newPassword, 12);
      user.mustChangePassword = false;
      await userRepo.save(user);
      return res.json({ success: true, message: "Password updated" });
    } catch (err: any) {
      return res.status(500).json({ success: false, message: err.message || "Failed to set password" });
    }
  }

  // =====================================================
  // MY ACCESS (LIVE ROLES/PERMISSIONS/MENUS)
  // =====================================================
  // Recomputes roles/permissions/menus straight from the DB for the
  // currently logged-in user. Called on demand by the frontend after a
  // "permissions-updated" socket signal, so a role-access change made by
  // an admin takes effect immediately without the user logging in again.
  @Get("/me/permissions")
  @Middleware([authenticateMiddleware])
  public async getMyPermissions(req: any, res: any) {
    try {
      const data = await PermissionService.getUserAccess(req.user.userId, req.user);
      return res.status(200).json({
        success: true,
        ...data,
      });
    } catch (error: any) {
      return res.status(404).json({ success: false, message: error.message });
    }
  }
  @Post("/refresh")
  @Swagger("Refresh Token", "Get a new access token using a valid refresh token")
  public async refresh(req: Request, res: Response) {
    try {
      const { refreshToken } = req.body;
      if (!refreshToken) {
        return res.status(401).json({ success: false, message: "Refresh token is required" });
      }

      const userRepo     = dataSource.getRepository(User);
      const userRoleRepo = dataSource.getRepository(UserRole);

      // Verify the refresh token using the dedicated refresh secret
      let decoded: any;
      try {
        const refreshSecret = process.env.JWT_REFRESH_SECRET || process.env.JWT_SECRET;
        if (!refreshSecret || refreshSecret.trim().length === 0) {
          return res.status(500).json({ success: false, message: "Server configuration error" });
        }
        decoded = jwt.verify(refreshToken, refreshSecret, { algorithms: ["HS256"] });
      } catch (err) {
        return res.status(403).json({ success: false, message: "Invalid or expired refresh token" });
      }

      const user = await userRepo.findOne({ where: { id: decoded.userId } });
      if (!user || !user.isActive) {
        return res.status(403).json({ success: false, message: "User not found or account disabled" });
      }

      // Verify the hashed refresh token stored in DB (enforces logout & rotation revocation)
      if (!user.refreshToken) {
        return res.status(403).json({ success: false, message: "Session revoked. Please log in again." });
      }
      const isMatch = await bcrypt.compare(refreshToken, user.refreshToken);
      if (!isMatch) {
        return res.status(403).json({ success: false, message: "Refresh token mismatch. Please log in again." });
      }

      // Fetch current roles
      const userRoles = await userRoleRepo.find({
        where: { user: { id: user.id } },
        relations: { role: true, company: true, branch: true }
      });

      // Build the same payload shape as /auth/login
      const payload = {
        userId:       user.id,
        email:        user.email,
        userType:     user.userType,
        isSuperAdmin: user.isSuperAdmin,
        company_id:   userRoles[0]?.company?.id ?? userRoles[0]?.company_id ?? null,
        branch_id:    userRoles[0]?.branch?.id  ?? userRoles[0]?.branch_id  ?? null,
        roles: userRoles.map(x => ({
          roleId: x.role.id,
          name:   x.role.name
        })),
      };

      // Issue a new access token (1d â€” same lifetime as login)
      const newAccessToken  = generateToken(payload, "1d");

      // Rotate the refresh token on every use (refresh token rotation)
      const newRefreshToken = generateRefreshToken({ userId: user.id }, "7d");
      const hashedNew       = await bcrypt.hash(newRefreshToken, 12);
      user.refreshToken     = hashedNew;
      await userRepo.save(user);

      // Return `accessToken` â€” this is what the Angular RefreshService expects
      return res.status(200).json({
        success:      true,
        message:      "Token refreshed successfully",
        accessToken:  newAccessToken,
        refreshToken: newRefreshToken,
      });
    } catch (error: any) {
      console.error("[Auth] refresh error:", error.message);
      return res.status(500).json({
        success: false,
        message: error.message || "Failed to refresh token"
      });
    }
  }

  @Get("/verify/:token")
  @Swagger("Verify Email", "Verify user email using token")
  public async verifyEmail(req: Request, res: Response) {
    try {
      const token = req.params.token as string;
      if (!token) {
        return res.status(400).json({ success: false, message: "Verification token is required" });
      }

      const userRepo = dataSource.getRepository(User);
      const user = await userRepo.findOne({ where: { verificationToken: token } });

      if (!user) {
        return res.status(404).json({ success: false, message: "Invalid verification token" });
      }

      if (user.verificationTokenExpires && user.verificationTokenExpires < new Date()) {
        return res.status(400).json({ success: false, message: "Verification token has expired" });
      }

      user.emailVerified = true;
      user.verificationToken = null;
      user.verificationTokenExpires = null;
      await userRepo.save(user);

      return res.status(200).json({
        success: true,
        message: "Email verified successfully"
      });
    } catch (error: any) {
      return res.status(500).json({
        success: false,
        message: error.message
      });
    }
  }

  // =====================================================
  // LOGOUT â€” Revoke Refresh Token
  // =====================================================
  // The frontend calls this on every logout to invalidate the refresh token.
  // Without this endpoint, every logout generates a 404 error on the client.
  // Token invalidation means even if someone obtains the refresh token, they
  // cannot use it after the user logs out.
  @Post("/logout")
  @Swagger("Logout / Revoke Token", "Invalidates the stored refresh token for the user")
  public async logout(req: Request, res: Response) {
    try {
      const { refreshToken } = req.body;

      if (refreshToken) {
        // Verify the token to extract the userId — do not crash if invalid
        try {
          const refreshSecret = process.env.JWT_REFRESH_SECRET || process.env.JWT_SECRET;
          if (refreshSecret && refreshSecret.trim().length > 0) {
            const decoded: any = jwt.verify(refreshToken, refreshSecret, { algorithms: ["HS256"] });
            if (decoded?.userId) {
              const userRepo = dataSource.getRepository(User);
              const user = await userRepo.findOne({ where: { id: decoded.userId } });
              if (user) {
                user.refreshToken = null as any;
                await userRepo.save(user);
              }
            }
          }
        } catch {
          // Expired or invalid token — still return 200 so client-side logout completes
        }
      }

      return res.status(200).json({ success: true, message: "Logged out successfully" });
    } catch (error: any) {
      return res.status(500).json({ success: false, message: error.message });
    }
  }
}

// ======================= Profile =======================