import bcrypt from "bcryptjs";
import {
Request,
Response
} from "express";

import {
Controller,
Post,
Get,
Put,
Delete,
Middleware
} from "../decorators";

import authenticateMiddleware
from "../middleware/authenticate.middleware";

import dataSource from "../config/database";

import { User } from "../entities/user";
import { UserAddress } from "../entities/userAddress";
import { Register } from "../entities/register";
import { buildPublicMediaUrl } from "../config/storage";

import {
CreateProfileDto,
UpdateProfileDto
} from "../dto";

import validate from "../middleware/validate";

@Controller("/profile")
export class ProfileController{


  private isPrivilegedProfileActor(req: any): boolean {
    if (req.user?.isSuperAdmin) return true;
    const ut = req.user?.userType || req.user?.user_type;
    return ut === "Admin" || ut === "Super_Admin";
  }

  private getSessionUserId(req: any): number {
    return Number(req.user?.id || req.user?.userId || req.user?.user_id || 0);
  }

// =====================================
// CREATE
// =====================================

@Post("/")
@Middleware([
authenticateMiddleware,
validate(CreateProfileDto)
])
public async create(
req:any,
res:any
){

try{

const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
const email = typeof req.body?.email === "string" ? req.body.email.trim() : "";
const rawPassword = req.body?.password ? String(req.body.password) : "";

if (!name || !email) {
  return res.status(400).json({
    success: false,
    message: "Name and email are required",
  });
}

if (!rawPassword || rawPassword.length < 6) {
  return res.status(400).json({
    success: false,
    message: "Password must be at least 6 characters",
  });
}

const requestedType = String(req.body?.usertype || req.body?.userType || "").trim();
const isCustomerCreate = requestedType.toLowerCase() === "customer";
const repo: any = isCustomerCreate
  ? dataSource.getRepository(Register)
  : dataSource.getRepository(User);

const exists = await repo.findOne({
  where: { email },
});

if (exists) {
  return res.status(400).json({
    success: false,
    message: "Email already exists",
  });
}

const hashedPassword = await bcrypt.hash(rawPassword, 12);

const imgFile = req.files && !Array.isArray(req.files) ? ((req.files as any)['image']?.[0] || (req.files as any)['profile_image']?.[0]) : req.file;
const bgFile = req.files && !Array.isArray(req.files) ? ((req.files as any)['background_image']?.[0] || (req.files as any)['cover_image']?.[0]) : undefined;

const image = imgFile ? buildPublicMediaUrl(`/uploads/images/${imgFile.filename}`) : (req.body?.image || undefined);
const background_image = bgFile ? buildPublicMediaUrl(`/uploads/images/${bgFile.filename}`) : req.body.background_image;

const payload: any = {
  name,
  email,
  password: hashedPassword,
  mobilenumber: req.body.mobilenumber ?? req.body.phone ?? "",
  address: req.body.address ?? "",
  status: req.body.status || (isCustomerCreate ? "ACTIVE" : "Active"),
  image,
};

if (!isCustomerCreate) {
  payload.background_image = background_image;
}

const user = repo.create(payload);
const saved = await repo.save(user);

const {
  password,
  ...safeUser
} = saved as any;

return res.status(201).json({
  success: true,
  message: "Profile created successfully",
  data: safeUser,
});

}
catch(error:any){

return res.status(500)
.json({

success:false,
message:error.message

});

}

}


// =====================================
// GET BY ID
// =====================================

@Get("/:id")
@Middleware([
authenticateMiddleware
])
  public async getById(
    req: any,
    res: any
  ) {
    try {
      if (!req.user) {
        return res.status(401).json({
          success: false,
          message: "Unauthorized"
        });
      }

      const userId = Number(req.params.id);
      if (isNaN(userId)) {
        return res.status(400).json({
          success: false,
          message: "Invalid user id"
        });
      }

      const sessionUserId = this.getSessionUserId(req);
      const userRepo = dataSource.getRepository(User);
      const registerRepo = dataSource.getRepository(Register);
      const preferCustomer =
        (req.user.userType === "Customer" && sessionUserId === userId) ||
        req.user.userType === "Customer";

      let user: any = null;
      if (preferCustomer) {
        user = await registerRepo.findOne({ where: { id: userId } });
        if (!user) {
          user = await userRepo.findOne({ where: { id: userId } });
        }
      } else {
        user = await userRepo.findOne({ where: { id: userId } });
        if (!user) {
          user = await registerRepo.findOne({ where: { id: userId } });
        }
      }

      if (!user) {
        return res.status(404).json({
          success: false,
          message: "User not found"
        });
      }

      if (!this.isPrivilegedProfileActor(req) && sessionUserId !== user.id) {
        return res.status(403).json({
          success: false,
          message: "Forbidden"
        });
      }

      const {
        password,
        verificationToken,
        resetPasswordToken,
        ...safeUser
      } = user as any;

      return res.status(200).json({
        success: true,
        data: safeUser
      });
    } catch (error: any) {
      return res.status(500).json({
        success: false,
        message: error.message
      });
    }
  }

// =====================================
// GET ALL
// =====================================

@Get("/")
@Middleware([
authenticateMiddleware
])
public async getAll(
req:any,
res:any
){

try{

const userType = req.user?.userType || req.user?.user_type;
if (userType === "Customer") {
  const { Register } = require("../entities/register");
  const registerRepo = dataSource.getRepository(Register);
  const registerUser = await registerRepo.findOne({
    where: { id: req.user.id }
  });

  if (registerUser) {
    const { password, ...safeUser } = registerUser;
    return res.json({
      success: true,
      page: 1,
      limit: 1,
      total: 1,
      data: [safeUser]
    });
  } else {
    return res.json({
      success: true,
      page: 1,
      limit: 1,
      total: 0,
      data: []
    });
  }
}

const repo=
dataSource.getRepository(
User
);

const page=
Math.max(
1,
Number(req.query.page)||1
);

const limit=
Math.min(
50,
Number(req.query.limit)||10
);

const [users,total]=
await repo.findAndCount({

skip:
(page-1)*limit,

take:
limit,

order:{
id:"DESC"
}

});


const safeUsers=
users.map(

({password,...rest})=>rest

);

return res.json({

success:true,

page,
limit,
total,

data:safeUsers

});

}
catch(error:any){

return res.status(500)
.json({

success:false,
message:error.message

});

}

}


// =====================================
// UPDATE
// =====================================

  @Put("/:id")
  @Middleware([
    authenticateMiddleware,
    validate(UpdateProfileDto)
  ])
  public async update(
    req: any,
    res: any
  ) {
    try {
      const userId = Number(req.params.id);
      if (isNaN(userId)) {
        return res.status(400).json({
          success: false,
          message: "Invalid user id"
        });
      }

      const sessionUserId = this.getSessionUserId(req);
      const userRepo = dataSource.getRepository(User);
      const registerRepo = dataSource.getRepository(Register);
      const preferCustomer = req.user?.userType === "Customer";

      let repo: any = userRepo;
      let isCustomer = false;
      let user: any = null;

      if (preferCustomer) {
        user = await registerRepo.findOne({ where: { id: userId } });
        if (user) {
          repo = registerRepo;
          isCustomer = true;
        } else {
          user = await userRepo.findOne({ where: { id: userId } });
        }
      } else {
        user = await userRepo.findOne({ where: { id: userId } });
        if (!user) {
          user = await registerRepo.findOne({ where: { id: userId } });
          if (user) {
            repo = registerRepo;
            isCustomer = true;
          }
        }
      }

      if (!user) {
        return res.status(404).json({
          success: false,
          message: "User not found"
        });
      }

      // self or privileged admin
      if (!this.isPrivilegedProfileActor(req) && sessionUserId !== user.id) {
        return res.status(403).json({
          success: false,
          message: "Forbidden"
        });
      }

      const nextEmail = typeof req.body?.email === "string" ? req.body.email.trim() : undefined;
      if (nextEmail && nextEmail !== user.email) {
        const emailExists = await repo.findOne({
          where: { email: nextEmail }
        });

        if (emailExists && emailExists.id !== user.id) {
          return res.status(400).json({
            success: false,
            message: "Email already exists"
          });
        }
      }

      const imgFile = req.files && !Array.isArray(req.files) ? ((req.files as any)['image']?.[0] || (req.files as any)['profile_image']?.[0]) : req.file;
      const bgFile = req.files && !Array.isArray(req.files) ? ((req.files as any)['background_image']?.[0] || (req.files as any)['cover_image']?.[0]) : undefined;

      const image = imgFile
        ? buildPublicMediaUrl(`/uploads/images/${imgFile.filename}`)
        : (req.body?.image !== undefined ? req.body.image : user.image);

      const background_image = bgFile
        ? buildPublicMediaUrl(`/uploads/images/${bgFile.filename}`)
        : (req.body?.background_image !== undefined ? req.body.background_image : user.background_image);

      const incomingMobile = req.body?.mobilenumber ?? req.body?.phone;
      const updateData: any = {
        name: req.body?.name !== undefined ? String(req.body.name).trim() : user.name,
        email: nextEmail ?? user.email,
        mobilenumber: incomingMobile !== undefined ? String(incomingMobile) : user.mobilenumber,
        address: req.body?.address !== undefined ? String(req.body.address) : user.address,
        status: req.body?.status !== undefined ? req.body.status : user.status,
        image: image,
      };

      if (!isCustomer) {
        updateData.background_image = background_image;
      }

      repo.merge(user, updateData);

      const updated = await repo.save(user);

      const {
        password,
        ...safeUser
      } = updated as any;

      return res.json({
        success: true,
        message: "Updated successfully",
        data: safeUser
      });
    } catch (error: any) {
      return res.status(500).json({
        success: false,
        message: error.message
      });
    }
  }

@Delete("/:id")
@Middleware([
authenticateMiddleware
])
  public async delete(
    req: any,
    res: any
  ) {
    try {
      const userId = Number(req.params.id);
      if (isNaN(userId)) {
        return res.status(400).json({
          success: false,
          message: "Invalid user id"
        });
      }

      const sessionUserId = this.getSessionUserId(req);
      if (!this.isPrivilegedProfileActor(req) && sessionUserId !== userId) {
        return res.status(403).json({
          success: false,
          message: "Forbidden"
        });
      }

      const userRepo = dataSource.getRepository(User);
      const registerRepo = dataSource.getRepository(Register);
      const preferCustomer = req.user?.userType === "Customer";

      let result: any = { affected: 0 };
      if (preferCustomer) {
        result = await registerRepo.delete(userId);
        if (!result.affected) {
          result = await userRepo.delete(userId);
        }
      } else {
        result = await userRepo.delete(userId);
        if (!result.affected) {
          result = await registerRepo.delete(userId);
        }
      }

      if (!result.affected) {
        return res.status(404).json({
          success: false,
          message: "User not found"
        });
      }

      return res.json({
        success: true,
        message: "Deleted successfully",
        data: { id: userId },
      });
    } catch (error: any) {
      return res.status(500).json({
        success: false,
        message: error.message
      });
    }
  }

  // =====================================
  // ADDRESS MANAGEMENT METHODS
  // =====================================

  public async getAddresses(req: any, res: Response, next: any) {
    try {
      const userId = Number(req.user?.id || req.user?.userId || req.user?.user_id);
      if (!userId || isNaN(userId)) {
        return res.status(401).json({ success: false, message: "Unauthorized or invalid user session" });
      }

      const addresses = await dataSource.getRepository(UserAddress).find({
        where: { userId },
        order: { isDefault: "DESC", created_at: "DESC" },
      });

      return res.json({
        success: true,
        message: "Addresses fetched successfully",
        data: addresses,
      });
    } catch (error) {
      next(error);
    }
  }

  public async addAddress(req: any, res: Response, next: any) {
    try {
      const userId = Number(req.user?.id || req.user?.userId || req.user?.user_id);
      if (!userId || isNaN(userId)) {
        return res.status(401).json({ success: false, message: "Unauthorized or invalid user session" });
      }

      const { label, name, phone, line1, line2, city, state, pincode, isDefault, receiver_type, receiverType, latitude, longitude, lat, lng } = req.body;

      if (!name || !phone || !line1 || !city || !state || !pincode) {
        return res.status(400).json({ success: false, message: "Missing required address fields" });
      }

      // Check if user exists in Register or User table
      const registerRepo = dataSource.getRepository(Register);
      const userRepo = dataSource.getRepository(User);

      const customerExists = await registerRepo.findOne({ where: { id: userId } });
      const internalUserExists = customerExists ? null : await userRepo.findOne({ where: { id: userId } });

      if (!customerExists && !internalUserExists) {
        return res.status(404).json({ success: false, message: "User account not found" });
      }

      const repository = dataSource.getRepository(UserAddress);

      if (isDefault) {
        await repository.update({ userId }, { isDefault: false });
      }

      const parsedLat = latitude !== undefined && latitude !== null ? Number(latitude) : (lat !== undefined && lat !== null ? Number(lat) : null);
      const parsedLng = longitude !== undefined && longitude !== null ? Number(longitude) : (lng !== undefined && lng !== null ? Number(lng) : null);

      const address = repository.create({
        userId,
        label: label || "Home",
        name,
        phone,
        line1,
        line2: line2 || "",
        city,
        state,
        pincode,
        isDefault: !!isDefault,
        receiverType: receiver_type || receiverType || "myself",
        latitude: parsedLat !== null && !isNaN(parsedLat) ? parsedLat : null,
        longitude: parsedLng !== null && !isNaN(parsedLng) ? parsedLng : null,
      });

      await repository.save(address);

      return res.status(201).json({
        success: true,
        message: "Address saved successfully",
        data: address,
      });
    } catch (error) {
      next(error);
    }
  }

  public async updateAddress(req: any, res: Response, next: any) {
    try {
      const userId = Number(req.user?.id || req.user?.userId || req.user?.user_id);
      const addressId = Number(req.params.id);

      if (!userId || isNaN(userId)) {
        return res.status(401).json({ success: false, message: "Unauthorized" });
      }

      if (!addressId || isNaN(addressId)) {
        return res.status(400).json({ success: false, message: "Invalid address ID" });
      }

      const { label, name, receiver_name, phone, line1, line2, city, state, pincode, isDefault, receiver_type, receiverType, latitude, longitude, lat, lng } = req.body;
      const repository = dataSource.getRepository(UserAddress);

      const address = await repository.findOne({
        where: { id: addressId, userId },
      });

      if (!address) {
        return res.status(404).json({ success: false, message: "Address not found" });
      }

      if (isDefault) {
        await repository.update({ userId }, { isDefault: false });
      }

      const parsedLat = latitude !== undefined && latitude !== null ? Number(latitude) : (lat !== undefined && lat !== null ? Number(lat) : undefined);
      const parsedLng = longitude !== undefined && longitude !== null ? Number(longitude) : (lng !== undefined && lng !== null ? Number(lng) : undefined);

      await repository.update(addressId, {
        label: label || address.label,
        name: name || receiver_name || address.name,
        phone: phone || address.phone,
        line1: line1 || address.line1,
        line2: line2 ?? address.line2,
        city: city || address.city,
        state: state || address.state,
        pincode: pincode || address.pincode,
        isDefault: isDefault !== undefined ? !!isDefault : address.isDefault,
        receiverType: receiver_type || receiverType || address.receiverType,
        latitude: parsedLat !== undefined ? (!isNaN(parsedLat) ? parsedLat : null) : address.latitude,
        longitude: parsedLng !== undefined ? (!isNaN(parsedLng) ? parsedLng : null) : address.longitude,
      });

      const updated = await repository.findOneBy({ id: addressId });

      return res.json({
        success: true,
        message: "Address updated successfully",
        data: updated,
      });
    } catch (error) {
      next(error);
    }
  }

  public async deleteAddress(req: any, res: Response, next: any) {
    try {
      const userId = Number(req.user?.id || req.user?.userId || req.user?.user_id);
      const addressId = Number(req.params.id);

      if (!userId || isNaN(userId)) {
        return res.status(401).json({ success: false, message: "Unauthorized" });
      }

      if (!addressId || isNaN(addressId)) {
        return res.status(400).json({ success: false, message: "Invalid address ID" });
      }

      const repository = dataSource.getRepository(UserAddress);
      const result = await repository.delete({
        id: addressId,
        userId,
      });

      if (!result.affected) {
        return res.status(404).json({ success: false, message: "Address not found" });
      }

      return res.json({ success: true, message: "Address deleted successfully" });
    } catch (error) {
      next(error);
    }
  }

  public async setDefaultAddress(req: any, res: Response, next: any) {
    try {
      const userId = Number(req.user?.id || req.user?.userId || req.user?.user_id);
      const addressId = Number(req.params.id);

      if (!userId || isNaN(userId)) {
        return res.status(401).json({ success: false, message: "Unauthorized" });
      }

      if (!addressId || isNaN(addressId)) {
        return res.status(400).json({ success: false, message: "Invalid address ID" });
      }

      const repository = dataSource.getRepository(UserAddress);
      const address = await repository.findOne({
        where: { id: addressId, userId },
      });

      if (!address) {
        return res.status(404).json({ success: false, message: "Address not found" });
      }

      await repository.update({ userId }, { isDefault: false });
      await repository.update(addressId, { isDefault: true });

      const updated = await repository.findOneBy({ id: addressId });

      return res.json({
        success: true,
        message: "Default address updated successfully",
        data: updated,
      });
    } catch (error) {
      next(error);
    }
  }
}