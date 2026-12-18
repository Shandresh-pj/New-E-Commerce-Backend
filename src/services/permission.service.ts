import { IsNull, In } from "typeorm";
import { RolePermission } from "../entities/role-access";
import { Register } from "../entities/register";
import { User, UserRole } from "../entities/user";
import { StatusType, UserType } from "../utils/Role-Access";
import dataSource from "../config/database";
import logger from "../utils/logger";

export interface PermissionTokenContext {
  userType?: string;
  user_type?: string;
  roleId?: number;
  role_id?: number;
  email?: string;
  isSuperAdmin?: boolean;
  companyId?: number;
  branchId?: number;
}

export class PermissionService {

  private static async resolveAccount(
    userId: number,
    tokenCtx?: PermissionTokenContext,
  ): Promise<{
    account: any;
    isRegister: boolean;
    userRoles: UserRole[];
  } | null> {
    const userRepo = dataSource.getRepository(User);
    const registerRepo = dataSource.getRepository(Register);
    const userRoleRepo = dataSource.getRepository(UserRole);

    const ctxType = tokenCtx?.userType || tokenCtx?.user_type;
    const isCustomerCtx = ctxType === UserType.CUSTOMER;

    let user: User | null = null;
    let regUser: Register | null = null;

    if (isCustomerCtx) {
      regUser = await registerRepo.findOne({ where: { id: userId } });
      if (!regUser) {
        user = await userRepo.findOne({
          where: { id: userId, userType: UserType.CUSTOMER },
        });
      }
    } else {
      user = await userRepo.findOne({ where: { id: userId } });
      if (!user) {
        regUser = await registerRepo.findOne({ where: { id: userId } });
      }
    }

    if (user) {
      let userRoles = await userRoleRepo.find({
        where: { user_id: user.id },
        relations: { role: true, company: true, branch: true },
      });
      if (!userRoles.length) {
        const defaultRoleId = tokenCtx?.roleId ?? tokenCtx?.role_id ?? 8;
        userRoles = [
          {
            role: {
              id: defaultRoleId,
              name: user.userType || "Customer",
            },
            role_id: defaultRoleId,
            user_id: user.id,
            company: null,
            branch: null,
          } as any,
        ];
      }
      return { account: user, isRegister: false, userRoles };
    }

    if (regUser) {
      const roleId =
        regUser.roleId || tokenCtx?.roleId || tokenCtx?.role_id || 8;
      const userRoles = [
        {
          role: { id: roleId, name: "Customer" },
          role_id: roleId,
          user_id: regUser.id,
          company: regUser.company_id ? { id: regUser.company_id } : null,
          company_id: regUser.company_id ?? null,
          branch: null,
        } as any,
      ];
      return { account: regUser, isRegister: true, userRoles };
    }

    return null;
  }

  static async hasPermission(
    userId: number,
    menu: string,
    action: string,
    tokenCtx?: PermissionTokenContext,
  ): Promise<boolean> {
    try {
      const resolved = await this.resolveAccount(userId, tokenCtx);
      if (!resolved) return false;

      const { account, isRegister, userRoles } = resolved;

      // Super Admin receives unconstrained access across all menus & actions
      if (account.isSuperAdmin) return true;

      const { permissions } = await this.resolveAccess(
        account,
        userRoles,
        isRegister,
      );

      if (permissions.includes("FULL_ACCESS")) return true;

      const reqActionUpper = (action || "").toUpperCase();
      const reqMenuLower = (menu || "").toLowerCase().replace(/\/+$/, "");

      return permissions.some((p: any) => {
        if (!p || typeof p !== "object") return false;

        const menuPath = (p.menu?.path || p.menu_path || "").toLowerCase().replace(/\/+$/, "");
        const menuName = (p.menu?.name || p.menu_name || "").toLowerCase();

        const pathMatch = menuPath && (reqMenuLower === menuPath || reqMenuLower.startsWith(menuPath + "/"));
        const nameMatch = menuName && (reqMenuLower === menuName || reqMenuLower.startsWith(menuName + "/"));

        if (!pathMatch && !nameMatch) return false;

        const actUpper = (p.action || "").toUpperCase();
        if (actUpper === "ALL" || actUpper === "*" || actUpper === "FULL") return true;
        if (actUpper === reqActionUpper) return true;

        if ((reqActionUpper === "WRITE" || reqActionUpper === "CREATE") &&
            (actUpper === "WRITE" || actUpper === "CREATE")) return true;

        if (reqActionUpper === "APPROVE" && (p.canApprove === true || actUpper === "APPROVE")) return true;

        return false;
      });
    } catch (err) {
      logger.error("[PermissionService.hasPermission error]:", err);
      return false;
    }
  }


  // Scope-aware permission/menu resolution (global < admin < branch < employee,
  // most specific wins). Mirrors the login-time resolution exactly so both call
  // sites (login token issuance and the live "my access" refresh) stay in sync.
  static async resolveAccess(
    user: any,
    userRoles: UserRole[],
    isRegisterAccount: boolean = false,
  ): Promise<{ permissions: any[]; menus: any[] }> {

    if (user.isSuperAdmin) {
      return { permissions: ["FULL_ACCESS"], menus: ["ALL"] };
    }

    const rolePermissionRepo = dataSource.getRepository(RolePermission);

    const scopeConditions: any[] = [];

    for (const ur of userRoles) {
      const roleId = ur.role?.id ?? ur.role_id;
      if (!roleId) continue;
      const companyId = ur.company?.id ?? ur.company_id ?? null;
      const branchId = ur.branch?.id ?? ur.branch_id ?? null;

      scopeConditions.push({ role_id: roleId, company_id: IsNull(), branch_id: IsNull(), user_id: IsNull() });

      if (companyId) {
        scopeConditions.push({ role_id: roleId, company_id: companyId, branch_id: IsNull(), user_id: IsNull() });

        if (branchId) {
          scopeConditions.push({ role_id: roleId, company_id: companyId, branch_id: branchId, user_id: IsNull() });
        }
      }
    }

    // employee-level rows aimed at this user, only for internal users table
    if (!isRegisterAccount && user?.id) {
      scopeConditions.push({ user_id: user.id });
    }

    if (scopeConditions.length === 0) {
      return { permissions: [], menus: [] };
    }

    // Pending stays usable so rows created before the approve flow keep
    // working; Inactive/Suspended are shut off.
    const usableStatus = In([StatusType.ACTIVE, StatusType.PENDING]);

    logger.debug("[PermissionService] Querying role permissions with scope conditions:", scopeConditions);
    const matched = await rolePermissionRepo.find({
      where: scopeConditions.map(c => ({ ...c, status: usableStatus })),
      relations: { permission: { menu: true } },
    });
    logger.debug("[PermissionService] Role permissions fetched count:", matched.length);

    // Most specific scope wins per permission: employee > branch > admin > global
    const specificity = (rp: any) =>
      rp.user_id ? 4 : rp.branch_id ? 3 : rp.company_id ? 2 : 1;

    const byPermission = new Map<number, any>();

    for (const rp of matched) {
      const existing = byPermission.get(rp.permission_id);
      if (!existing || specificity(rp) > specificity(existing)) {
        byPermission.set(rp.permission_id, rp);
      }
    }

    const rolePermissions = Array.from(byPermission.values());

    const permissions = rolePermissions.map((rp: any) => ({
      id: rp.permission.id,
      action: rp.permission.action,
      canApprove: rp.canApprove,
      menu: {
        id: rp.permission.menu.id,
        name: rp.permission.menu.name,
        path: rp.permission.menu.path,
        icon: rp.permission.menu.icon,
        webIcon: rp.permission.menu.webIcon || rp.permission.menu.icon,
        appIcon: rp.permission.menu.appIcon || rp.permission.menu.icon,
      },
    }));

    let menus = rolePermissions.map((rp: any) => ({
      id: rp.permission.menu.id,
      name: rp.permission.menu.name,
      path: rp.permission.menu.path,
      icon: rp.permission.menu.icon,
      webIcon: rp.permission.menu.webIcon || rp.permission.menu.icon,
      appIcon: rp.permission.menu.appIcon || rp.permission.menu.icon,
    }));

    // remove duplicate menus
    menus = menus.filter((menu, index, self) => index === self.findIndex(m => m.id === menu.id));

    return { permissions, menus };
  }

  // Fresh roles/permissions/menus for a user, straight from the DB — used by
  // GET /auth/me/permissions and whenever role-access rows change, so a
  // client can refresh its access without needing a new login token.
  static async getUserAccess(userId: number, tokenCtx?: PermissionTokenContext) {
    logger.debug("[PermissionService] getUserAccess called for userId:", userId);
    const resolved = await this.resolveAccount(userId, tokenCtx);

    if (!resolved) {
      logger.error("[PermissionService] Error: User not found for id", userId);
      throw new Error("User not found");
    }

    const { account, isRegister, userRoles } = resolved;
    logger.debug(
      "[PermissionService] Account found:",
      account.email,
      "isRegister:",
      isRegister,
      "isSuperAdmin:",
      account.isSuperAdmin,
    );

    logger.debug("[PermissionService] Resolving scope-aware access...");
    const { permissions, menus } = await this.resolveAccess(
      account,
      userRoles,
      isRegister,
    );
    logger.debug("[PermissionService] Access resolved. Permissions:", permissions.length, "Menus:", menus.length);

    const roles = userRoles.map(r => ({
      roleId: r.role?.id ?? r.role_id,
      role: r.role?.name ?? "Customer",
      company: r.company ?? null,
      branch: r.branch ?? null,
    }));

    const { password, refreshToken, verificationToken, ...safeUser } = account as any;
    const resolvedType = isRegister
      ? UserType.CUSTOMER
      : account.userType || UserType.CUSTOMER;

    return {
      user: {
        ...safeUser,
        isSuperAdmin: Boolean(account.isSuperAdmin),
        userType: resolvedType,
        user_type: resolvedType,
      },
      isSuperAdmin: Boolean(account.isSuperAdmin),
      userType: resolvedType,
      user_type: resolvedType,
      roles,
      permissions,
      menus
    };
  }
}