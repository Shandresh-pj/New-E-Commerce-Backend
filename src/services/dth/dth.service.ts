import bcrypt from "bcrypt";
import crypto from "crypto";
import dataSource from "../../config/database";
import { ApiError } from "../../exceptions/ApiError";
import { User, UserRole } from "../../entities/user";
import { Role } from "../../entities/roles";
import {
  DthBoxStatus,
  DthChannel,
  DthConnection,
  DthDealerLookup,
  DthDealerProfile,
  DthPack,
  DthPayment,
  DthRefreshLogStatus,
  DthRefreshLogType,
  DthSignalRefreshLog,
  DthTicket,
  DthTransaction,
  DthWalletTransaction,
} from "../../entities/dth.entity";
import { UserType } from "../../utils/Role-Access";
import { EmailService } from "../../utils/sendEmailOtp";
import { razorpayService } from "../razorpay.service";
import { removeIdempotencyKey, setIdempotencyKey } from "../../utils/idempotency";
import {
  DTH_ALLOWED_REGISTER_TYPES,
  DTH_BILLING,
  DTH_OPERATORS,
  DTH_OPERATOR_MAP,
  DthAccountType,
  DthOperatorId,
  calculatePackTotals,
  calculateValidityDays,
  resolvePromoDiscount,
  roundMoney,
} from "./dth.constants";
import { ensureDthCatalogSeeded } from "./dthCatalog.seed";
import { getDthOperatorProvider, getDthProviderAdapter } from "./dthOperatorProvider";
import { deleteDthCache, getDthCache, setDthCache } from "./dthCache.service";
import {
  DthDataSource,
  DthErrorCode,
  DthRefreshStatus,
  DthRefreshType,
  ProviderPlansResult,
  ProviderSubscriberDetails,
} from "./providers/dth-provider.interface";
import { getDthProviderDiagnostics } from "./providers/provider-registry";

function getPlanCacheTtlSec(): number {
  const n = Number(process.env.DTH_PLAN_CACHE_TTL_SEC || 21600);
  return Number.isFinite(n) && n >= 60 ? Math.round(n) : 21600;
}

function getLookupCacheTtlSec(): number {
  const n = Number(process.env.DTH_LOOKUP_CACHE_TTL_SEC || 300);
  return Number.isFinite(n) && n >= 30 ? Math.round(n) : 300;
}

function isAdminRole(role?: string | null): boolean {
  return role === UserType.ADMIN || role === UserType.SUPER_ADMIN;
}

function isDealerRole(role?: string | null): boolean {
  return role === UserType.DTH_DEALER || isAdminRole(role);
}

function todayDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDaysIso(baseIso: string, days: number): string {
  const now = Date.now();
  const parsed = new Date(baseIso).getTime();
  const start = Number.isFinite(parsed) && parsed > now ? parsed : now;
  return new Date(start + days * 24 * 60 * 60 * 1000).toISOString();
}

function daysFromNow(iso: string): number {
  const target = new Date(iso).getTime();
  if (!Number.isFinite(target)) return 0;
  return Math.ceil((target - Date.now()) / (24 * 60 * 60 * 1000));
}

function deriveBoxStatus(validUntil: string, balance: number): DthBoxStatus {
  const days = daysFromNow(validUntil);
  if (days <= 0) return "Suspended";
  if (days <= 5 || balance < 80) return "Low Balance";
  return "Active";
}

function makeRef(prefix: string): string {
  const ts = Date.now().toString(36).toUpperCase();
  const rnd = crypto.randomBytes(3).toString("hex").toUpperCase();
  return `${prefix}-${ts}-${rnd}`;
}

export class DthService {
  // ═══════════════════════════════════════════════════════════════════════════
  // 1. DTH REGISTRATION (reuses existing User, Role, UserRole, bcrypt, Email)
  // ═══════════════════════════════════════════════════════════════════════════
  async registerDthUser(input: {
    name: string;
    email: string;
    password: string;
    mobilenumber?: string;
    shopName?: string;
    address?: string;
    userType: string;
  }) {
    const rawType = String(input.userType || "").trim();
    if (!DTH_ALLOWED_REGISTER_TYPES.includes(rawType as DthAccountType)) {
      throw new ApiError(
        400,
        "Account type is required and must be either Dth-Delar or Dth-Customer"
      );
    }

    const accountType = rawType as DthAccountType;
    const mappedEnum =
      accountType === "Dth-Delar" ? UserType.DTH_DEALER : UserType.DTH_CUSTOMER;

    const cleanShopName = String(input.shopName || "").trim();
    if (accountType === "Dth-Delar" && !cleanShopName) {
      throw new ApiError(400, "Shop / Agency Name is required for Dth-Delar accounts");
    }

    const cleanEmail = input.email.trim().toLowerCase();
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const userRepo = queryRunner.manager.getRepository(User);
      const roleRepo = queryRunner.manager.getRepository(Role);
      const userRoleRepo = queryRunner.manager.getRepository(UserRole);
      const dealerRepo = queryRunner.manager.getRepository(DthDealerProfile);

      const exists = await userRepo.findOne({ where: { email: cleanEmail } });
      if (exists) {
        throw new ApiError(409, "Email already exists");
      }

      // Look up (or safely fail if unseeded) the exact role row in `roles`
      let role = await roleRepo.findOne({ where: { name: mappedEnum } });
      if (!role) {
        role = roleRepo.create({ name: mappedEnum, isActive: true });
        role = await roleRepo.save(role);
      }

      const hashedPassword = await bcrypt.hash(input.password, 12);

      const newUser = userRepo.create({
        name: input.name.trim(),
        email: cleanEmail,
        password: hashedPassword,
        mobilenumber: input.mobilenumber?.trim() || null,
        address: input.address?.trim() || null,
        userType: mappedEnum,
        isSuperAdmin: false,
        mustChangePassword: false,
        isActive: true,
      });

      const savedUser = await userRepo.save(newUser);

      await userRoleRepo.save(
        userRoleRepo.create({
          user_id: savedUser.id,
          role_id: role.id,
          company_id: null,
          branch_id: null,
        })
      );

      let dealerProfile: DthDealerProfile | null = null;
      if (mappedEnum === UserType.DTH_DEALER) {
        const dealerId = `DLR-${String(savedUser.id).padStart(4, "0")}${crypto
          .randomBytes(2)
          .toString("hex")
          .toUpperCase()}`;
        dealerProfile = dealerRepo.create({
          user_id: savedUser.id,
          dealerId,
          shopName: cleanShopName,
          walletBalance: 0,
          commissionRate: DTH_BILLING.DEFAULT_DEALER_COMMISSION_RATE,
          todayRecharges: 0,
          todayVolume: 0,
          todayCommission: 0,
          statsDate: todayDateKey(),
        });
        dealerProfile = await dealerRepo.save(dealerProfile);
      }

      await queryRunner.commitTransaction();

      // Non-blocking welcome email (reuses existing EmailService)
      EmailService.sendWelcomeEmail(
        savedUser.email,
        savedUser.name || "DTH Hub Member"
      ).catch((err: any) => {
        console.warn("[DTH Register] Welcome email skipped:", err?.message || err);
      });

      const { password: _pw, refreshToken: _rt, ...safeUser } = savedUser as any;
      return {
        user: {
          ...safeUser,
          shopName: dealerProfile?.shopName || undefined,
        },
        dealerProfile: dealerProfile
          ? this.serializeDealerProfile(dealerProfile, savedUser.name)
          : null,
      };
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 2. CATALOG (Packs & Channels)
  // ═══════════════════════════════════════════════════════════════════════════
  async listPacks() {
    await ensureDthCatalogSeeded();
    const rows = await dataSource.getRepository(DthPack).find({
      where: { isActive: true },
      order: { monthlyPrice: "ASC" },
    });
    return rows.map((p) => ({
      id: p.code,
      dbId: p.id,
      name: p.name,
      description: p.description,
      monthlyPrice: Number(p.monthlyPrice),
      channelCount: p.channelCount,
      hdCount: p.hdCount,
      tag: p.tag || undefined,
      badgeColor: p.badgeColor,
      language: p.language,
      highlights: p.highlights || [],
      includedChannelIds: p.includedChannelIds || [],
    }));
  }

  async listChannels() {
    await ensureDthCatalogSeeded();
    const rows = await dataSource.getRepository(DthChannel).find({
      where: { isActive: true },
      order: { channelNumber: "ASC" },
    });
    return rows.map((c) => ({
      id: c.code,
      dbId: c.id,
      name: c.name,
      channelNumber: c.channelNumber,
      category: c.category,
      language: c.language,
      isHD: c.isHD,
      price: Number(c.price),
      shortCode: c.shortCode,
      color: c.color,
    }));
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 3. CONNECTIONS (Strict ownership validation)
  // ═══════════════════════════════════════════════════════════════════════════
  async listConnections(userId: number) {
    const rows = await dataSource.getRepository(DthConnection).find({
      where: { user_id: userId },
      order: { isDefault: "DESC", id: "ASC" },
    });
    return rows.map((c) => this.serializeConnection(c));
  }

  async addConnection(
    userId: number,
    input: { nickname: string; operatorId: string; subscriberId: string }
  ) {
    await ensureDthCatalogSeeded();
    const repo = dataSource.getRepository(DthConnection);
    const digits = input.subscriberId.replace(/\D/g, "");
    const op = DTH_OPERATOR_MAP[input.operatorId as DthOperatorId];
    if (!op) throw new ApiError(400, "Unsupported DTH operator");

    const duplicate = await repo.findOne({
      where: { user_id: userId, operatorId: op.id, subscriberId: digits },
    });
    if (duplicate) {
      throw new ApiError(409, "This DTH connection is already linked to your account");
    }

    const existingCount = await repo.count({ where: { user_id: userId } });
    const defaultPack = await dataSource.getRepository(DthPack).findOne({
      where: { code: "pack-hindi-family-hd" },
    });
    const basePackPrice = defaultPack ? Number(defaultPack.monthlyPrice) : 179;
    const totals = calculatePackTotals(basePackPrice, 0);

    const vc = digits
      .padEnd(11, "0")
      .slice(0, 11)
      .replace(/(\d{4})(\d{4})(\d{3})/, "$1 $2 $3");

    const conn = repo.create({
      user_id: userId,
      nickname: input.nickname.trim(),
      operatorId: op.id,
      subscriberId: digits,
      vcNumber: vc,
      stbModel: `${op.shortName} HD Set-Top Box`,
      boxStatus: "Active",
      signalQuality: 88,
      balance: 0,
      validUntil: addDaysIso(new Date().toISOString(), 0),
      monthlyBurn: totals.total,
      activePackId: defaultPack?.code || "pack-hindi-family-hd",
      addonChannelIds: [],
      autoPay: false,
      lastSignalRefresh: null,
      isDefault: existingCount === 0,
    });

    const saved = await repo.save(conn);
    return this.serializeConnection(saved);
  }

  async removeConnection(userId: number, connectionId: number) {
    const repo = dataSource.getRepository(DthConnection);
    const conn = await repo.findOne({ where: { id: connectionId, user_id: userId } });
    if (!conn) throw new ApiError(404, "DTH connection not found");

    const wasDefault = conn.isDefault;
    await repo.remove(conn);

    if (wasDefault) {
      const next = await repo.findOne({ where: { user_id: userId }, order: { id: "ASC" } });
      if (next) {
        next.isDefault = true;
        await repo.save(next);
      }
    }
    return { removed: true, id: String(connectionId) };
  }

  async setDefaultConnection(userId: number, connectionId: number) {
    const repo = dataSource.getRepository(DthConnection);
    const conn = await repo.findOne({ where: { id: connectionId, user_id: userId } });
    if (!conn) throw new ApiError(404, "DTH connection not found");

    await repo.update({ user_id: userId }, { isDefault: false });
    conn.isDefault = true;
    const saved = await repo.save(conn);
    return this.serializeConnection(saved);
  }

  async toggleAutoPay(userId: number, connectionId: number) {
    const repo = dataSource.getRepository(DthConnection);
    const conn = await repo.findOne({ where: { id: connectionId, user_id: userId } });
    if (!conn) throw new ApiError(404, "DTH connection not found");

    conn.autoPay = !conn.autoPay;
    const saved = await repo.save(conn);
    return this.serializeConnection(saved);
  }

  async updateConnectionPack(
    userId: number,
    connectionId: number,
    input: { packId: string; addonChannelIds: string[]; paymentMethod?: string }
  ) {
    await ensureDthCatalogSeeded();
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const connRepo = queryRunner.manager.getRepository(DthConnection);
      const packRepo = queryRunner.manager.getRepository(DthPack);
      const channelRepo = queryRunner.manager.getRepository(DthChannel);
      const txRepo = queryRunner.manager.getRepository(DthTransaction);

      const conn = await connRepo.findOne({ where: { id: connectionId, user_id: userId } });
      if (!conn) throw new ApiError(404, "DTH connection not found");

      const pack = await packRepo.findOne({ where: { code: input.packId, isActive: true } });
      if (!pack) throw new ApiError(404, "Selected combo pack not found");

      const includedSet = new Set(pack.includedChannelIds || []);
      const requestedAddons = Array.from(new Set(input.addonChannelIds || [])).filter(
        (code) => !includedSet.has(code)
      );

      let addonSum = 0;
      const validAddonCodes: string[] = [];
      for (const code of requestedAddons) {
        const ch = await channelRepo.findOne({ where: { code, isActive: true } });
        if (!ch) throw new ApiError(400, `Invalid channel code: ${code}`);
        addonSum += Number(ch.price);
        validAddonCodes.push(ch.code);
      }

      const totals = calculatePackTotals(Number(pack.monthlyPrice), addonSum);
      const packChanged = conn.activePackId !== pack.code;

      conn.activePackId = pack.code;
      conn.addonChannelIds = validAddonCodes;
      conn.monthlyBurn = totals.total;
      const savedConn = await connRepo.save(conn);

      const tx = txRepo.create({
        user_id: userId,
        connection_id: conn.id,
        dealer_user_id: null,
        connectionName: conn.nickname,
        operatorId: conn.operatorId,
        subscriberId: conn.subscriberId,
        type: packChanged ? "pack_change" : "addon",
        title: packChanged
          ? `Switched to ${pack.name}`
          : `Updated Add-on Channels (${validAddonCodes.length})`,
        amount: totals.total,
        discount: 0,
        promoCode: null,
        commission: 0,
        paymentMethod: input.paymentMethod || "Wallet",
        status: "Success",
        validityAddedDays: null,
        referenceId: makeRef("PKC"),
        providerRef: null,
        idempotencyKey: null,
        isSimulated: false,
      });
      const savedTx = await txRepo.save(tx);

      await queryRunner.commitTransaction();
      return {
        connection: this.serializeConnection(savedConn),
        transaction: this.serializeTransaction(savedTx),
        billing: totals,
      };
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 4. SIGNAL REFRESH (Honest status engine + DB audit + ZERO fake signal %)
  // ═══════════════════════════════════════════════════════════════════════════
  private serializeRefreshLog(log: DthSignalRefreshLog) {
    return {
      refreshId: log.refreshCode,
      id: log.id,
      subscriberId: log.subscriberId,
      operatorId: log.operatorId as DthOperatorId,
      refreshType: log.refreshType as DthRefreshType,
      providerName: log.providerName,
      providerRef: log.providerRef || null,
      status: log.status as DthRefreshStatus,
      isSimulated: Boolean(log.isSimulated),
      ticketCode: log.ticketCode || null,
      failureReason: log.failureReason || null,
      requestedAt: log.requestedAt,
      respondedAt: log.respondedAt || null,
      completedAt: log.completedAt || null,
    };
  }

  async refreshSignal(
    userId: number,
    input: {
      connectionId?: number;
      subscriberId?: string;
      operatorId?: string;
      refreshType?: DthRefreshType;
      ticketCode?: string;
    },
    idempotencyKey?: string
  ) {
    const adapter = getDthProviderAdapter();
    const logRepo = dataSource.getRepository(DthSignalRefreshLog);
    const refreshType: DthRefreshType = input.refreshType || "heavy";
    const ticketCode = input.ticketCode ? String(input.ticketCode).trim().slice(0, 40) : null;
    const nowIso = new Date().toISOString();
    const cleanIdem = idempotencyKey?.trim() || "";
    const lockKey = cleanIdem ? `dth:signal_refresh:${userId}:${cleanIdem}` : "";

    // Idempotency replay protection (prevents duplicate STB refresh pings)
    if (cleanIdem) {
      const existing = await logRepo.findOne({
        where: { user_id: userId, idempotencyKey: cleanIdem },
      });
      if (existing) {
        return {
          ...this.serializeRefreshLog(existing),
          idempotentReplay: true,
          supportedRefreshTypes: adapter.capabilities.supportedRefreshTypes || [],
          message:
            existing.failureReason ||
            `Existing refresh request (${existing.status}) returned (idempotent replay).`,
        };
      }
      const acquired = await setIdempotencyKey(lockKey, 120);
      if (!acquired) {
        throw new ApiError(409, "A duplicate refresh request is already in progress.");
      }
    }

    try {

    let subscriberId = "";
    let operatorId: DthOperatorId | null = null;
    let connectionEntity: DthConnection | null = null;
    let lookupEntity: DthDealerLookup | null = null;
    let dealerUserId: number | null = null;

    if (input.connectionId) {
      const connRepo = dataSource.getRepository(DthConnection);
      connectionEntity = await connRepo.findOne({
        where: { id: input.connectionId, user_id: userId },
      });
      if (!connectionEntity) {
        throw new ApiError(404, "DTH connection not found");
      }
      subscriberId = connectionEntity.subscriberId.replace(/\D/g, "");
      operatorId = connectionEntity.operatorId as DthOperatorId;
    } else if (input.subscriberId && input.operatorId) {
      subscriberId = input.subscriberId.replace(/\D/g, "");
      operatorId = input.operatorId as DthOperatorId;
      dealerUserId = userId;
      const spec = DTH_OPERATOR_MAP[operatorId];
      if (!spec) {
        throw new ApiError(400, "Invalid DTH operator");
      }
      if (subscriberId.length < spec.minLength || subscriberId.length > spec.maxLength) {
        throw new ApiError(
          400,
          `Subscriber ID for ${spec.name} must be ${spec.minLength}${spec.minLength === spec.maxLength ? "" : `-${spec.maxLength}`} digits.`
        );
      }
      lookupEntity = await dataSource.getRepository(DthDealerLookup).findOne({
        where: { dealer_user_id: userId, operatorId, subscriberId },
      });
    } else {
      throw new ApiError(400, "Provide connectionId or subscriberId + operatorId");
    }

    const supportedTypes = adapter.capabilities.supportedRefreshTypes || [];
    const providerCanRefresh = Boolean(adapter.capabilities.refreshSignal);
    const modeSupported = supportedTypes.length === 0 ? false : supportedTypes.includes(refreshType);
    const refreshCode = makeRef("REF");

    // Persist audit row even when provider is NOT_CONFIGURED or UNSUPPORTED.
    const log = logRepo.create({
      refreshCode,
      user_id: userId,
      dealer_user_id: dealerUserId,
      connection_id: connectionEntity ? connectionEntity.id : null,
      subscriberId,
      operatorId,
      refreshType: refreshType as DthRefreshLogType,
      providerName: adapter.displayName,
      providerRef: null,
      status: "SUBMITTED" as DthRefreshLogStatus,
      isSimulated: !adapter.isLive && adapter.providerId === "sandbox",
      idempotencyKey: cleanIdem || null,
      ticketCode,
      failureReason: null,
      requestedAt: nowIso,
      respondedAt: null,
      completedAt: null,
    });

    if (adapter.providerId === "unconfigured") {
      const msg = "Real refresh integration is not configured for this operator.";
      log.status = "NOT_CONFIGURED";
      log.failureReason = msg;
      log.respondedAt = new Date().toISOString();
      log.completedAt = log.respondedAt;
      await logRepo.save(log);
      return {
        ...this.serializeRefreshLog(log),
        supportedRefreshTypes: supportedTypes,
        message: msg,
        connection: connectionEntity ? this.serializeConnection(connectionEntity) : undefined,
        customer: lookupEntity ? this.serializeDealerCustomer(lookupEntity) : null,
      };
    }

    if (!providerCanRefresh || !modeSupported) {
      const msg = `This operator does not support '${refreshType}' refresh through the connected provider (${adapter.displayName}).`;
      log.status = "UNSUPPORTED";
      log.failureReason = msg;
      log.respondedAt = new Date().toISOString();
      log.completedAt = log.respondedAt;
      await logRepo.save(log);
      return {
        ...this.serializeRefreshLog(log),
        supportedRefreshTypes: supportedTypes,
        message: msg,
        connection: connectionEntity ? this.serializeConnection(connectionEntity) : undefined,
        customer: lookupEntity ? this.serializeDealerCustomer(lookupEntity) : null,
      };
    }

    // Call authorized provider adapter (or opt-in sandbox simulator).
    const providerRes = await adapter.refreshSignal({
      subscriberId,
      operatorId,
      refreshType,
      idempotencyKey: cleanIdem || refreshCode,
    });

    const respondedAt = new Date().toISOString();
    log.status = providerRes.status;
    log.providerRef = providerRes.providerRef || null;
    log.isSimulated = Boolean(providerRes.isSimulated);
    log.respondedAt = respondedAt;
    if (
      providerRes.status === "EXECUTED" ||
      providerRes.status === "FAILED" ||
      providerRes.status === "TIMEOUT" ||
      providerRes.status === "NOT_CONFIGURED" ||
      providerRes.status === "UNSUPPORTED"
    ) {
      log.completedAt = respondedAt;
    }
    if (
      providerRes.status === "FAILED" ||
      providerRes.status === "TIMEOUT" ||
      providerRes.status === "NOT_CONFIGURED" ||
      providerRes.status === "UNSUPPORTED"
    ) {
      log.failureReason = providerRes.message;
    }
    await logRepo.save(log);

    // Update lastSignalRefresh timestamp ONLY when provider accepted/executed (NEVER fabricate signalQuality!).
    if (
      providerRes.status === "ACCEPTED" ||
      providerRes.status === "PENDING" ||
      providerRes.status === "EXECUTED"
    ) {
      if (connectionEntity) {
        connectionEntity.lastSignalRefresh = respondedAt;
        await dataSource.getRepository(DthConnection).save(connectionEntity);
      }
      if (lookupEntity) {
        lookupEntity.lastSignalRefresh = respondedAt;
        await dataSource.getRepository(DthDealerLookup).save(lookupEntity);
      }
    }

    // Link outcome to support ticket when ticketCode is provided (never fakes EXECUTED)
    if (ticketCode) {
      const ticketRepo = dataSource.getRepository(DthTicket);
      const ticket = await ticketRepo.findOne({ where: { ticketCode } });
      if (ticket) {
        ticket.etaText = `Refresh #${refreshCode} (${refreshType}): ${providerRes.status}`;
        if (providerRes.status === "ACCEPTED" || providerRes.status === "PENDING") {
          ticket.status = "In Progress";
        }
        await ticketRepo.save(ticket);
      }
    }

    return {
      ...this.serializeRefreshLog(log),
      supportedRefreshTypes: supportedTypes,
      message: providerRes.message,
      connection: connectionEntity ? this.serializeConnection(connectionEntity) : undefined,
      customer: lookupEntity ? this.serializeDealerCustomer(lookupEntity) : null,
    };
    } catch (err) {
      if (lockKey) {
        await removeIdempotencyKey(lockKey).catch(() => {});
      }
      throw err;
    }
  }

  async listSignalRefreshHistory(userId: number, limit = 10, isAdmin = false) {
    const safeLimit = Math.max(1, Math.min(50, Number(limit) || 10));
    const rows = await dataSource.getRepository(DthSignalRefreshLog).find({
      where: isAdmin ? {} : { user_id: userId },
      order: { id: "DESC" },
      take: safeLimit,
    });
    return rows.map((r) => this.serializeRefreshLog(r));
  }

  async getSignalRefreshStatus(userId: number, refreshCode: string, isAdmin = false) {
    const repo = dataSource.getRepository(DthSignalRefreshLog);
    const whereClause = isAdmin
      ? { refreshCode: String(refreshCode || "").trim() }
      : { refreshCode: String(refreshCode || "").trim(), user_id: userId };
    const log = await repo.findOne({ where: whereClause });
    if (!log) {
      throw new ApiError(404, "Signal refresh record not found");
    }

    const adapter = getDthProviderAdapter();
    if (
      log.providerRef &&
      (log.status === "SUBMITTED" || log.status === "ACCEPTED" || log.status === "PENDING") &&
      typeof adapter.getRefreshStatus === "function" &&
      adapter.capabilities.refreshStatusTracking
    ) {
      const checked = await adapter.getRefreshStatus({
        providerRef: log.providerRef,
        subscriberId: log.subscriberId,
        operatorId: log.operatorId as DthOperatorId,
      });
      if (checked.supported && checked.status !== log.status) {
        log.status = checked.status;
        if (checked.status === "EXECUTED" || checked.status === "FAILED" || checked.status === "TIMEOUT") {
          log.completedAt = checked.checkedAt;
        }
        if (checked.status === "FAILED" || checked.status === "TIMEOUT") {
          log.failureReason = checked.message;
        }
        await repo.save(log);
      }
      return {
        ...this.serializeRefreshLog(log),
        message: checked.message,
      };
    }

    return {
      ...this.serializeRefreshLog(log),
      message:
        log.failureReason ||
        (log.status === "EXECUTED"
          ? "The operator confirmed that the refresh command was executed."
          : log.status === "ACCEPTED"
            ? "Your refresh request has been accepted by the operator."
            : log.status === "PENDING"
              ? "Your refresh request is processing. Waiting for provider confirmation."
              : log.status === "NOT_CONFIGURED"
                ? "Real refresh integration is not configured for this operator."
                : log.status === "UNSUPPORTED"
                  ? "This operator does not support this refresh operation through the connected provider."
                  : `Current status: ${log.status}`),
    };
  }

  getSignalProvidersHealth() {
    const diag = getDthProviderDiagnostics();
    const adapter = getDthProviderAdapter();
    const supportedRefreshTypes = adapter.capabilities.supportedRefreshTypes || [];
    const canRefresh = Boolean(adapter.capabilities.refreshSignal);

    return {
      activeProvider: {
        providerId: diag.providerId,
        displayName: diag.displayName,
        isLive: diag.isLive,
        status: diag.status,
        available: diag.available,
        missingEnvVars: diag.missingEnvVars,
        timeoutMs: diag.timeoutMs,
        lastSuccessfulRequestAt: diag.lastSuccessfulRequestAt || null,
        lastErrorAt: diag.lastErrorAt || null,
        lastErrorCode: diag.lastErrorCode || null,
        lastErrorMessage: diag.lastErrorMessage || null,
      },
      operators: DTH_OPERATORS.map((op) => ({
        operatorId: op.id,
        operatorName: op.name,
        shortName: op.shortName,
        providerName: diag.displayName,
        credentialsConfigured: diag.available && diag.isLive,
        lookupSupported: Boolean(adapter.capabilities.lookupSubscriber),
        refreshSupported: canRefresh,
        supportedRefreshTypes,
        refreshStatusTracking: Boolean(adapter.capabilities.refreshStatusTracking),
        integrationStatus:
          diag.providerId === "unconfigured"
            ? "NOT_CONFIGURED"
            : canRefresh
              ? diag.isLive
                ? "CONFIGURED"
                : "SANDBOX"
              : "UNSUPPORTED",
        lastSuccessfulCheck: diag.lastSuccessfulRequestAt || null,
        lastError: diag.lastErrorMessage || null,
      })),
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 5. CUSTOMER RECHARGE (Server-side promo + idempotency + provider confirm)
  // ═══════════════════════════════════════════════════════════════════════════
  async customerRecharge(
    userId: number,
    input: {
      connectionId: number;
      amount: number;
      promoCode?: string;
      paymentMethod: string;
      title?: string;
      razorpay_order_id?: string;
      razorpay_payment_id?: string;
      razorpay_signature?: string;
    },
    idempotencyKey?: string
  ) {
    const baseAmount = Math.round(Number(input.amount));
    if (!Number.isFinite(baseAmount) || baseAmount < DTH_BILLING.MIN_RECHARGE_AMOUNT) {
      throw new ApiError(400, `Minimum recharge amount is ₹${DTH_BILLING.MIN_RECHARGE_AMOUNT}`);
    }

    const cleanIdem = idempotencyKey?.trim() || "";
    const idemRedisKey = cleanIdem ? `dth:cust_recharge:${userId}:${cleanIdem}` : "";
    if (idemRedisKey) {
      const existingTx = await dataSource.getRepository(DthTransaction).findOne({
        where: { user_id: userId, idempotencyKey: cleanIdem },
      });
      if (existingTx) {
        return { transaction: this.serializeTransaction(existingTx), idempotentReplay: true };
      }
      const acquired = await setIdempotencyKey(idemRedisKey, 3600);
      if (!acquired) {
        throw new ApiError(409, "Duplicate recharge request is already in progress");
      }
    }

    try {
      const { code: appliedPromo, discount } = resolvePromoDiscount(baseAmount, input.promoCode);
      const netPayable = Math.max(1, baseAmount - discount);

      // Verify Razorpay signature if supplied
      let gatewayVerified = false;
      if (input.razorpay_order_id && input.razorpay_payment_id && input.razorpay_signature) {
        const ok = razorpayService.verifySignature(
          input.razorpay_order_id,
          input.razorpay_payment_id,
          input.razorpay_signature
        );
        if (!ok) throw new ApiError(400, "Invalid Razorpay payment signature");
        gatewayVerified = true;
      } else if (process.env.NODE_ENV === "production") {
        throw new ApiError(
          400,
          "Verified payment gateway proof is required for live customer recharges"
        );
      }

      const queryRunner = dataSource.createQueryRunner();
      await queryRunner.connect();
      await queryRunner.startTransaction();

      try {
        const connRepo = queryRunner.manager.getRepository(DthConnection);
        const txRepo = queryRunner.manager.getRepository(DthTransaction);
        const payRepo = queryRunner.manager.getRepository(DthPayment);

        const conn = await connRepo.findOne({ where: { id: input.connectionId, user_id: userId } });
        if (!conn) throw new ApiError(404, "DTH connection not found");

        const refId = makeRef(input.paymentMethod.slice(0, 3).toUpperCase());
        const provider = getDthOperatorProvider();
        const providerRes = await provider.executeRecharge({
          subscriberId: conn.subscriberId,
          operatorId: conn.operatorId as DthOperatorId,
          amount: baseAmount,
          referenceId: refId,
        });

        if (!providerRes.confirmed) {
          throw new ApiError(502, providerRes.message || "Operator did not confirm recharge");
        }

        const addedDays = calculateValidityDays(baseAmount, Number(conn.monthlyBurn));
        const nextValidUntil = addDaysIso(conn.validUntil, addedDays);
        const nextBalance = roundMoney(Number(conn.balance) + baseAmount);
        conn.balance = nextBalance;
        conn.validUntil = nextValidUntil;
        conn.boxStatus = deriveBoxStatus(nextValidUntil, nextBalance);
        const savedConn = await connRepo.save(conn);

        const payment = payRepo.create({
          user_id: userId,
          purpose: "customer_recharge",
          amount: netPayable,
          currency: "INR",
          method: input.paymentMethod,
          razorpayOrderId: input.razorpay_order_id || null,
          razorpayPaymentId: input.razorpay_payment_id || null,
          referenceId: refId,
          status: gatewayVerified ? "verified" : "created",
          metadata: {
            baseAmount,
            discount,
            promoCode: appliedPromo,
            isSimulated: providerRes.isSimulated,
          },
        });
        await payRepo.save(payment);

        const tx = txRepo.create({
          user_id: userId,
          connection_id: conn.id,
          dealer_user_id: null,
          connectionName: conn.nickname,
          operatorId: conn.operatorId,
          subscriberId: conn.subscriberId,
          type: "recharge",
          title: input.title || "Quick DTH Recharge",
          amount: netPayable,
          discount,
          promoCode: appliedPromo,
          commission: 0,
          paymentMethod: input.paymentMethod,
          status: "Success",
          validityAddedDays: addedDays,
          referenceId: refId,
          providerRef: providerRes.providerRef || null,
          idempotencyKey: cleanIdem || null,
          isSimulated: providerRes.isSimulated,
        });
        const savedTx = await txRepo.save(tx);

        await queryRunner.commitTransaction();

        await deleteDthCache(`dth:lookup:${conn.operatorId}:${conn.subscriberId}`);

        return {
          connection: this.serializeConnection(savedConn),
          transaction: this.serializeTransaction(savedTx),
          isSimulated: providerRes.isSimulated,
          message: providerRes.message,
        };
      } catch (err) {
        await queryRunner.rollbackTransaction();
        throw err;
      } finally {
        await queryRunner.release();
      }
    } catch (err) {
      if (idemRedisKey) await removeIdempotencyKey(idemRedisKey);
      throw err;
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 6. DEALER PROFILE, LOOKUP & SAVED CUSTOMERS
  // ═══════════════════════════════════════════════════════════════════════════
  async getOrCreateDealerProfile(dealerUserId: number): Promise<DthDealerProfile> {
    const repo = dataSource.getRepository(DthDealerProfile);
    let profile = await repo.findOne({ where: { user_id: dealerUserId } });
    if (!profile) {
      const user = await dataSource.getRepository(User).findOne({ where: { id: dealerUserId } });
      profile = repo.create({
        user_id: dealerUserId,
        dealerId: `DLR-${String(dealerUserId).padStart(4, "0")}${crypto
          .randomBytes(2)
          .toString("hex")
          .toUpperCase()}`,
        shopName: user?.name ? `${user.name} DTH Center` : "DTH Dealer Center",
        walletBalance: 0,
        commissionRate: DTH_BILLING.DEFAULT_DEALER_COMMISSION_RATE,
        todayRecharges: 0,
        todayVolume: 0,
        todayCommission: 0,
        statsDate: todayDateKey(),
      });
      profile = await repo.save(profile);
    }

    const today = todayDateKey();
    if (profile.statsDate !== today) {
      profile.todayRecharges = 0;
      profile.todayVolume = 0;
      profile.todayCommission = 0;
      profile.statsDate = today;
      profile = await repo.save(profile);
    }

    return profile;
  }

  async getDealerProfile(dealerUserId: number) {
    const profile = await this.getOrCreateDealerProfile(dealerUserId);
    const user = await dataSource.getRepository(User).findOne({ where: { id: dealerUserId } });
    return this.serializeDealerProfile(profile, user?.name || "Dealer");
  }

  async listDealerCustomers(dealerUserId: number) {
    const rows = await dataSource.getRepository(DthDealerLookup).find({
      where: { dealer_user_id: dealerUserId },
      order: { updated_at: "DESC" },
      take: 100,
    });
    return rows.map((r) => this.serializeDealerCustomer(r));
  }

  async lookupSubscriber(
    dealerUserId: number,
    subscriberId: string,
    preferredOperator?: string
  ) {
    const digits = String(subscriberId || "").replace(/\D/g, "");
    const adapter = getDthProviderAdapter();
    const diagnostics = getDthProviderDiagnostics();
    let opId: DthOperatorId | null =
      preferredOperator &&
      preferredOperator !== "auto" &&
      DTH_OPERATOR_MAP[preferredOperator as DthOperatorId]
        ? (preferredOperator as DthOperatorId)
        : null;

    if (opId) {
      const spec = DTH_OPERATOR_MAP[opId];
      if (digits.length < spec.minLength || digits.length > spec.maxLength) {
        const expected =
          spec.minLength === spec.maxLength
            ? `${spec.minLength} digits`
            : `${spec.minLength} to ${spec.maxLength} digits`;
        throw new ApiError(
          400,
          `Enter a valid ${spec.name} ${spec.subscriberIdLabel} (${expected}).`,
          { code: "INVALID_SUBSCRIBER", operatorId: opId }
        );
      }
    } else if (digits.length < 9 || digits.length > 11) {
      throw new ApiError(400, "Enter a valid DTH / VC / Smart Card number (9 to 11 digits)", {
        code: "INVALID_SUBSCRIBER",
      });
    }

    if (!opId) {
      const detected = await adapter.detectOperator(digits);
      if (detected.operatorId) {
        opId = detected.operatorId;
      } else {
        const isUnconfigured = detected.providerId === "unconfigured";
        throw new ApiError(
          isUnconfigured ? 503 : 400,
          detected.message ||
            "Automatic operator detection failed. Please select the DTH operator manually.",
          {
            code: isUnconfigured ? "PROVIDER_NOT_CONFIGURED" : detected.errorCode || "UNSUPPORTED_LOOKUP",
            missingEnvVars: isUnconfigured ? diagnostics.missingEnvVars : undefined,
          }
        );
      }
    } else if (adapter.isLive && adapter.capabilities.detectOperator) {
      const verified = await adapter.detectOperator(digits);
      if (verified.operatorId && verified.operatorId !== opId) {
        const selectedName = DTH_OPERATOR_MAP[opId].name;
        const detectedName = DTH_OPERATOR_MAP[verified.operatorId].name;
        throw new ApiError(
          422,
          `Operator mismatch: You selected ${selectedName}, but provider verified this number belongs to ${detectedName}. Please select ${detectedName} and retry.`,
          {
            code: "OPERATOR_MISMATCH",
            selectedOperatorId: opId,
            detectedOperatorId: verified.operatorId,
          }
        );
      }
    }

    const lookupRepo = dataSource.getRepository(DthDealerLookup);
    const existing = await lookupRepo.findOne({
      where: { dealer_user_id: dealerUserId, operatorId: opId, subscriberId: digits },
    });

    const ttlMs = getLookupCacheTtlSec() * 1000;
    const nowMs = Date.now();
    const existingAgeMs = existing?.lookedUpAt ? nowMs - new Date(existing.lookedUpAt).getTime() : Infinity;

    if (existing && Number.isFinite(existingAgeMs) && existingAgeMs < ttlMs && !adapter.isLive) {
      return {
        ...this.serializeDealerCustomer(existing),
        dataSource: (existing.isSimulated ? "sandbox" : "cache") as DthDataSource,
        isCached: true,
        fetchedAt: existing.lookedUpAt,
      };
    }

    const fetched = await adapter.lookupSubscriber(digits, opId);
    if (!fetched || fetched.source === "unavailable") {
      if (existing) {
        return {
          ...this.serializeDealerCustomer(existing),
          dataSource: "cache" as DthDataSource,
          isCached: true,
          fetchedAt: existing.lookedUpAt,
          providerMessage: fetched?.message || adapter.displayName + " unavailable; showing cached record.",
        };
      }
      const isUnconfigured = adapter.providerId === "unconfigured";
      throw new ApiError(
        isUnconfigured ? 503 : 502,
        fetched?.message ||
          "Live DTH provider is unavailable or not configured. Please verify provider credentials.",
        {
          code: isUnconfigured
            ? "PROVIDER_NOT_CONFIGURED"
            : fetched?.errorCode || "PROVIDER_UNAVAILABLE",
          retryable: isUnconfigured ? false : Boolean(fetched?.retryable),
          missingEnvVars: isUnconfigured ? diagnostics.missingEnvVars : undefined,
        }
      );
    }

    const nowIso = fetched.fetchedAt || new Date().toISOString();
    const fields = {
      customerName: fetched.customerName || "Not available from provider",
      mobileMasked: fetched.mobileMasked || null,
      city: fetched.city || null,
      vcNumber: fetched.vcNumber || null,
      stbModel: fetched.stbModel || null,
      boxStatus: (fetched.boxStatus === "Unknown" ? "Active" : fetched.boxStatus) as DthBoxStatus,
      signalQuality: fetched.signalQuality ?? 0,
      balance: fetched.balance ?? 0,
      validUntil: fetched.validUntil || "",
      monthlyBurn: fetched.monthlyBurn ?? 0,
      activePackName: fetched.activePackName || "Not available from provider",
      addonCount: fetched.addonCount ?? 0,
      channelCount: fetched.channelCount ?? 0,
      lastRechargeDate: fetched.lastRechargeDate || null,
      lastRechargeAmount: fetched.lastRechargeAmount ?? 0,
      recommendedAmount: fetched.recommendedAmount ?? 0,
      isSimulated: fetched.isSimulated,
      lookedUpAt: nowIso,
    };

    const saved = existing
      ? await lookupRepo.save(Object.assign(existing, fields))
      : await lookupRepo.save(
          lookupRepo.create({
            dealer_user_id: dealerUserId,
            operatorId: fetched.operatorId,
            subscriberId: fetched.subscriberId,
            lastSignalRefresh: null,
            isSaved: false,
            ...fields,
          })
        );

    return {
      ...this.serializeDealerCustomer(saved),
      dataSource: fetched.source,
      providerId: fetched.providerId,
      isCached: false,
      fetchedAt: nowIso,
    };
  }

  async toggleSaveDealerCustomer(
    dealerUserId: number,
    input: { subscriberId: string; operatorId: string }
  ) {
    const digits = input.subscriberId.replace(/\D/g, "");
    const repo = dataSource.getRepository(DthDealerLookup);
    const record = await repo.findOne({
      where: { dealer_user_id: dealerUserId, operatorId: input.operatorId, subscriberId: digits },
    });
    if (!record) throw new ApiError(404, "Customer record not found in dealer directory");

    record.isSaved = !record.isSaved;
    const saved = await repo.save(record);
    return this.serializeDealerCustomer(saved);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 7. DEALER WALLET TOP-UP (Reuses RazorpayService)
  // ═══════════════════════════════════════════════════════════════════════════
  async createDealerWalletTopupOrder(dealerUserId: number, amount: number) {
    const safeAmount = Math.round(Number(amount));
    if (safeAmount < DTH_BILLING.MIN_WALLET_TOPUP || safeAmount > DTH_BILLING.MAX_WALLET_TOPUP) {
      throw new ApiError(
        400,
        `Top-up amount must be between ₹${DTH_BILLING.MIN_WALLET_TOPUP} and ₹${DTH_BILLING.MAX_WALLET_TOPUP}`
      );
    }

    const receipt = makeRef("WLT");
    const order = await razorpayService.createOrder(safeAmount, "INR", receipt);

    const payRepo = dataSource.getRepository(DthPayment);
    await payRepo.save(
      payRepo.create({
        user_id: dealerUserId,
        purpose: "dealer_wallet_topup",
        amount: safeAmount,
        currency: order.currency || "INR",
        method: "Razorpay",
        razorpayOrderId: order.id,
        razorpayPaymentId: null,
        referenceId: receipt,
        status: "created",
        metadata: { receipt },
      })
    );

    return {
      order_id: order.id,
      amount: order.amount,
      amountInr: safeAmount,
      currency: order.currency || "INR",
      receipt,
      key_id: process.env.RAZORPAY_KEY_ID || null,
    };
  }

  async topUpDealerWallet(
    dealerUserId: number,
    input: {
      amount: number;
      razorpay_order_id?: string;
      razorpay_payment_id?: string;
      razorpay_signature?: string;
    },
    idempotencyKey?: string
  ) {
    const safeAmount = Math.round(Number(input.amount));
    if (safeAmount < DTH_BILLING.MIN_WALLET_TOPUP || safeAmount > DTH_BILLING.MAX_WALLET_TOPUP) {
      throw new ApiError(400, "Invalid wallet top-up amount");
    }

    const hasGatewayProof = Boolean(
      input.razorpay_order_id && input.razorpay_payment_id && input.razorpay_signature
    );

    if (hasGatewayProof) {
      const ok = razorpayService.verifySignature(
        input.razorpay_order_id!,
        input.razorpay_payment_id!,
        input.razorpay_signature!
      );
      if (!ok) {
        throw new ApiError(400, "Invalid Razorpay payment signature");
      }
    } else if (process.env.NODE_ENV === "production") {
      throw new ApiError(
        403,
        "Verified Razorpay payment proof is required for wallet top-up in production"
      );
    }

    const cleanIdem = idempotencyKey?.trim() || input.razorpay_payment_id || "";
    const idemRedisKey = cleanIdem ? `dth:wallet_topup:${dealerUserId}:${cleanIdem}` : "";
    if (idemRedisKey) {
      const acquired = await setIdempotencyKey(idemRedisKey, 3600);
      if (!acquired) {
        throw new ApiError(409, "This wallet top-up has already been processed");
      }
    }

    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const dealerRepo = queryRunner.manager.getRepository(DthDealerProfile);
      const ledgerRepo = queryRunner.manager.getRepository(DthWalletTransaction);
      const payRepo = queryRunner.manager.getRepository(DthPayment);

      await this.getOrCreateDealerProfile(dealerUserId);

      const profile = await dealerRepo
        .createQueryBuilder("dp")
        .setLock("pessimistic_write")
        .where("dp.user_id = :uid", { uid: dealerUserId })
        .getOne();

      if (!profile) throw new ApiError(404, "Dealer profile not found");

      if (input.razorpay_payment_id) {
        const already = await ledgerRepo.findOne({
          where: { idempotencyKey: input.razorpay_payment_id },
        });
        if (already) {
          throw new ApiError(409, "Razorpay payment already credited to wallet");
        }
      }

      const before = roundMoney(Number(profile.walletBalance));
      const after = roundMoney(before + safeAmount);
      profile.walletBalance = after;
      const savedProfile = await dealerRepo.save(profile);

      const refId = makeRef("WTP");
      await ledgerRepo.save(
        ledgerRepo.create({
          dealer_user_id: dealerUserId,
          type: "topup",
          amount: safeAmount,
          balanceBefore: before,
          balanceAfter: after,
          referenceId: refId,
          description: hasGatewayProof
            ? `Razorpay top-up (${input.razorpay_payment_id})`
            : "Sandbox wallet top-up",
          idempotencyKey: cleanIdem || null,
        })
      );

      if (input.razorpay_order_id) {
        const existingPay = await payRepo.findOne({
          where: { razorpayOrderId: input.razorpay_order_id, user_id: dealerUserId },
        });
        if (existingPay) {
          existingPay.razorpayPaymentId = input.razorpay_payment_id || null;
          existingPay.status = "verified";
          await payRepo.save(existingPay);
        }
      }

      await queryRunner.commitTransaction();

      return {
        walletBalance: Number(savedProfile.walletBalance),
        referenceId: refId,
        verifiedByGateway: hasGatewayProof,
      };
    } catch (err) {
      await queryRunner.rollbackTransaction();
      if (idemRedisKey) await removeIdempotencyKey(idemRedisKey);
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 8. DEALER RECHARGE (Atomic QueryRunner + pessimistic lock + idempotency)
  // ═══════════════════════════════════════════════════════════════════════════
  async dealerRecharge(
    dealerUserId: number,
    input: {
      subscriberId: string;
      operatorId: string;
      amount: number;
      paymentMethod: string;
      useDealerWallet: boolean;
    },
    idempotencyKey?: string
  ) {
    const digits = input.subscriberId.replace(/\D/g, "");
    const safeAmount = Math.round(Number(input.amount));
    if (safeAmount < DTH_BILLING.MIN_RECHARGE_AMOUNT || safeAmount > DTH_BILLING.MAX_RECHARGE_AMOUNT) {
      throw new ApiError(400, "Invalid recharge amount");
    }

    const op = DTH_OPERATOR_MAP[input.operatorId as DthOperatorId];
    if (!op) throw new ApiError(400, "Unsupported DTH operator");

    const cleanIdem = idempotencyKey?.trim() || "";
    const idemRedisKey = cleanIdem ? `dth:dealer_recharge:${dealerUserId}:${cleanIdem}` : "";
    if (idemRedisKey) {
      const existing = await dataSource.getRepository(DthTransaction).findOne({
        where: { dealer_user_id: dealerUserId, idempotencyKey: cleanIdem },
      });
      if (existing) {
        return { transaction: this.serializeTransaction(existing), idempotentReplay: true };
      }
      const acquired = await setIdempotencyKey(idemRedisKey, 3600);
      if (!acquired) {
        throw new ApiError(409, "Duplicate dealer recharge request is already processing");
      }
    }

    try {
      await this.getOrCreateDealerProfile(dealerUserId);

      const queryRunner = dataSource.createQueryRunner();
      await queryRunner.connect();
      await queryRunner.startTransaction();

      try {
        const dealerRepo = queryRunner.manager.getRepository(DthDealerProfile);
        const lookupRepo = queryRunner.manager.getRepository(DthDealerLookup);
        const connRepo = queryRunner.manager.getRepository(DthConnection);
        const txRepo = queryRunner.manager.getRepository(DthTransaction);
        const ledgerRepo = queryRunner.manager.getRepository(DthWalletTransaction);

        const profile = await dealerRepo
          .createQueryBuilder("dp")
          .setLock("pessimistic_write")
          .where("dp.user_id = :uid", { uid: dealerUserId })
          .getOne();

        if (!profile) throw new ApiError(404, "Dealer profile not found");

        const walletBefore = roundMoney(Number(profile.walletBalance));
        if (input.useDealerWallet && walletBefore < safeAmount) {
          throw new ApiError(400, "Insufficient Dealer Wallet balance. Top up wallet first.");
        }

        // Compute commission server-side ONLY (never trust client value)
        const commRate = Number(profile.commissionRate) || DTH_BILLING.DEFAULT_DEALER_COMMISSION_RATE;
        const commission = roundMoney(safeAmount * commRate);

        const refId = makeRef("DLR");
        const provider = getDthOperatorProvider();
        const providerRes = await provider.executeRecharge({
          subscriberId: digits,
          operatorId: op.id,
          amount: safeAmount,
          referenceId: refId,
        });

        // NEVER update balances unless operator confirms recharge
        if (!providerRes.confirmed) {
          throw new ApiError(502, providerRes.message || "Operator did not confirm recharge");
        }

        // Reset daily stats if day rolled over
        const today = todayDateKey();
        if (profile.statsDate !== today) {
          profile.todayRecharges = 0;
          profile.todayVolume = 0;
          profile.todayCommission = 0;
          profile.statsDate = today;
        }

        let runningBalance = walletBefore;
        if (input.useDealerWallet) {
          const afterDebit = roundMoney(runningBalance - safeAmount);
          await ledgerRepo.save(
            ledgerRepo.create({
              dealer_user_id: dealerUserId,
              type: "recharge_debit",
              amount: -safeAmount,
              balanceBefore: runningBalance,
              balanceAfter: afterDebit,
              referenceId: `${refId}-DR`,
              description: `Recharge ${op.shortName} ${digits}`,
              idempotencyKey: cleanIdem || null,
            })
          );
          runningBalance = afterDebit;
        }

        const afterComm = roundMoney(runningBalance + commission);
        await ledgerRepo.save(
          ledgerRepo.create({
            dealer_user_id: dealerUserId,
            type: "commission_credit",
            amount: commission,
            balanceBefore: runningBalance,
            balanceAfter: afterComm,
            referenceId: `${refId}-CM`,
            description: `Commission ${(commRate * 100).toFixed(1)}% on ${op.shortName} ${digits}`,
            idempotencyKey: null,
          })
        );

        profile.walletBalance = afterComm;
        profile.todayRecharges += 1;
        profile.todayVolume = roundMoney(Number(profile.todayVolume) + safeAmount);
        profile.todayCommission = roundMoney(Number(profile.todayCommission) + commission);
        const savedProfile = await dealerRepo.save(profile);

        // Update dealer lookup record if present
        let customer = await lookupRepo.findOne({
          where: { dealer_user_id: dealerUserId, operatorId: op.id, subscriberId: digits },
        });
        const nowIso = new Date().toISOString();
        const monthlyBurn = customer ? Number(customer.monthlyBurn) : 365;
        const addedDays = calculateValidityDays(safeAmount, monthlyBurn);

        if (customer) {
          const nextValid = addDaysIso(customer.validUntil, addedDays);
          const nextBal = roundMoney(Number(customer.balance) + safeAmount);
          customer.balance = nextBal;
          customer.validUntil = nextValid;
          customer.boxStatus = deriveBoxStatus(nextValid, nextBal);
          customer.lastRechargeDate = nowIso;
          customer.lastRechargeAmount = safeAmount;
          customer.lookedUpAt = nowIso;
          customer = await lookupRepo.save(customer);
        }

        // Sync linked connection if subscriber exists in dealer's own connections
        const linkedConn = await connRepo.findOne({
          where: { user_id: dealerUserId, operatorId: op.id, subscriberId: digits },
        });
        if (linkedConn) {
          const nextValid = addDaysIso(linkedConn.validUntil, addedDays);
          const nextBal = roundMoney(Number(linkedConn.balance) + safeAmount);
          linkedConn.balance = nextBal;
          linkedConn.validUntil = nextValid;
          linkedConn.boxStatus = deriveBoxStatus(nextValid, nextBal);
          await connRepo.save(linkedConn);
        }

        const tx = txRepo.create({
          user_id: dealerUserId,
          connection_id: linkedConn?.id || null,
          dealer_user_id: dealerUserId,
          connectionName: customer ? `${customer.customerName} (Dealer)` : `${op.shortName} ${digits}`,
          operatorId: op.id,
          subscriberId: digits,
          type: "recharge",
          title: `Dealer Recharge · ${op.shortName}`,
          amount: safeAmount,
          discount: 0,
          promoCode: null,
          commission,
          paymentMethod: input.useDealerWallet ? "Wallet" : input.paymentMethod,
          status: "Success",
          validityAddedDays: addedDays,
          referenceId: refId,
          providerRef: providerRes.providerRef || null,
          idempotencyKey: cleanIdem || null,
          isSimulated: providerRes.isSimulated,
        });
        const savedTx = await txRepo.save(tx);

        await queryRunner.commitTransaction();

        await deleteDthCache(`dth:lookup:${op.id}:${digits}`);

        const user = await dataSource.getRepository(User).findOne({ where: { id: dealerUserId } });
        return {
          transaction: this.serializeTransaction(savedTx),
          updatedCustomer: customer ? this.serializeDealerCustomer(customer) : null,
          dealerProfile: this.serializeDealerProfile(savedProfile, user?.name || "Dealer"),
          commission,
          isSimulated: providerRes.isSimulated,
          message: providerRes.message,
        };
      } catch (err) {
        await queryRunner.rollbackTransaction();
        throw err;
      } finally {
        await queryRunner.release();
      }
    } catch (err) {
      if (idemRedisKey) await removeIdempotencyKey(idemRedisKey);
      throw err;
    }
  }

  async listDealerWalletTransactions(dealerUserId: number) {
    const rows = await dataSource.getRepository(DthWalletTransaction).find({
      where: { dealer_user_id: dealerUserId },
      order: { id: "DESC" },
      take: 100,
    });
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      amount: Number(r.amount),
      balanceBefore: Number(r.balanceBefore),
      balanceAfter: Number(r.balanceAfter),
      referenceId: r.referenceId,
      description: r.description,
      createdAt: r.created_at,
    }));
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 9. TRANSACTIONS & SUPPORT TICKETS (Strict ownership checks)
  // ═══════════════════════════════════════════════════════════════════════════
  async listTransactions(userId: number) {
    const rows = await dataSource.getRepository(DthTransaction).find({
      where: [{ user_id: userId }, { dealer_user_id: userId }],
      order: { id: "DESC" },
      take: 100,
    });
    return rows.map((t) => this.serializeTransaction(t));
  }

  async listTickets(userId: number) {
    const rows = await dataSource.getRepository(DthTicket).find({
      where: { user_id: userId },
      order: { id: "DESC" },
    });
    return rows.map((t) => this.serializeTicket(t));
  }

  async createTicket(
    userId: number,
    input: { connectionId: number; category: string; description: string }
  ) {
    const conn = await dataSource.getRepository(DthConnection).findOne({
      where: { id: input.connectionId, user_id: userId },
    });
    if (!conn) throw new ApiError(404, "DTH connection not found");

    const code = `TKT-${Math.floor(1000 + Math.random() * 9000)}-${crypto
      .randomBytes(1)
      .toString("hex")
      .toUpperCase()}`;

    const ticketRepo = dataSource.getRepository(DthTicket);
    const saved = await ticketRepo.save(
      ticketRepo.create({
        ticketCode: code,
        user_id: userId,
        connection_id: conn.id,
        connectionName: conn.nickname,
        category: input.category.trim(),
        description: input.description.trim(),
        status: "Open",
        etaText: "Agent response within 2 hrs",
      })
    );

    // Optional non-blocking ticket email
    const user = await dataSource.getRepository(User).findOne({ where: { id: userId } });
    if (user?.email) {
      EmailService.sendSupportTicketCreated(
        user.email,
        user.name || "Subscriber",
        saved.ticketCode,
        saved.category
      ).catch(() => {});
    }

    return this.serializeTicket(saved);
  }

  async resolveTicket(userId: number, ticketIdOrCode: string) {
    const repo = dataSource.getRepository(DthTicket);
    const isNumeric = /^\d+$/.test(ticketIdOrCode);
    const ticket = await repo.findOne({
      where: isNumeric
        ? { id: Number(ticketIdOrCode), user_id: userId }
        : { ticketCode: ticketIdOrCode, user_id: userId },
    });
    if (!ticket) throw new ApiError(404, "Support ticket not found");

    ticket.status = "Resolved";
    ticket.etaText = "Closed by subscriber";
    const saved = await repo.save(ticket);
    return this.serializeTicket(saved);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 10. ADMIN CONSOLE MANAGEMENT (Super_Admin / Admin only)
  // ═══════════════════════════════════════════════════════════════════════════
  async adminGetOverview() {
    await ensureDthCatalogSeeded();
    const userRepo = dataSource.getRepository(User);
    const dealerRepo = dataSource.getRepository(DthDealerProfile);
    const connRepo = dataSource.getRepository(DthConnection);
    const txRepo = dataSource.getRepository(DthTransaction);
    const ticketRepo = dataSource.getRepository(DthTicket);
    const packRepo = dataSource.getRepository(DthPack);
    const chRepo = dataSource.getRepository(DthChannel);

    const [
      totalDealers,
      totalCustomers,
      connections,
      transactions,
      openTickets,
      inProgressTickets,
      resolvedTickets,
      activePacks,
      activeChannels,
      dealers,
    ] = await Promise.all([
      userRepo.count({ where: { userType: UserType.DTH_DEALER } }),
      userRepo.count({ where: { userType: UserType.DTH_CUSTOMER } }),
      connRepo.find({ select: { operatorId: true, boxStatus: true } }),
      txRepo.find({ order: { id: "DESC" }, take: 500 }),
      ticketRepo.count({ where: { status: "Open" } }),
      ticketRepo.count({ where: { status: "In Progress" } }),
      ticketRepo.count({ where: { status: "Resolved" } }),
      packRepo.count({ where: { isActive: true } }),
      chRepo.count({ where: { isActive: true } }),
      dealerRepo.find({ select: { walletBalance: true, todayRecharges: true, todayVolume: true, todayCommission: true } }),
    ]);

    const totalWalletFloat = roundMoney(
      dealers.reduce((s, d) => s + Number(d.walletBalance || 0), 0)
    );
    const totalVolume = roundMoney(
      transactions.reduce((s, t) => s + Number(t.amount || 0), 0)
    );
    const totalCommissionPaid = roundMoney(
      transactions.reduce((s, t) => s + Number(t.commission || 0), 0)
    );
    const simulatedTransactions = transactions.filter((t) => t.isSimulated).length;

    const operatorCounts: Record<string, number> = {};
    for (const c of connections) {
      operatorCounts[c.operatorId] = (operatorCounts[c.operatorId] || 0) + 1;
    }

    return {
      totalDealers,
      totalCustomers,
      totalConnections: connections.length,
      totalWalletFloat,
      totalTransactions: transactions.length,
      totalVolume,
      totalCommissionPaid,
      simulatedTransactions,
      tickets: {
        open: openTickets,
        inProgress: inProgressTickets,
        resolved: resolvedTickets,
      },
      catalog: {
        activePacks,
        activeChannels,
      },
      operatorBreakdown: Object.entries(operatorCounts).map(([operatorId, count]) => ({
        operatorId,
        name: DTH_OPERATOR_MAP[operatorId as DthOperatorId]?.shortName || operatorId,
        count,
      })),
      recentTransactions: transactions.slice(0, 8).map((t) => this.serializeTransaction(t)),
    };
  }

  async adminListDealers(search?: string) {
    const rows = await dataSource.getRepository(DthDealerProfile).find({
      relations: { user: true },
      order: { id: "DESC" },
    });
    const q = String(search || "").trim().toLowerCase();
    const filtered = q
      ? rows.filter(
          (r) =>
            r.shopName.toLowerCase().includes(q) ||
            r.dealerId.toLowerCase().includes(q) ||
            r.user?.name?.toLowerCase().includes(q) ||
            r.user?.email?.toLowerCase().includes(q)
        )
      : rows;

    return filtered.map((p) => ({
      id: p.id,
      user_id: p.user_id,
      dealerId: p.dealerId,
      shopName: p.shopName,
      ownerName: p.user?.name || "—",
      email: p.user?.email || "—",
      mobilenumber: p.user?.mobilenumber || "",
      isActive: Boolean(p.user?.isActive),
      walletBalance: Number(p.walletBalance),
      commissionRate: Number(p.commissionRate),
      todayRecharges: p.todayRecharges,
      todayVolume: Number(p.todayVolume),
      todayCommission: Number(p.todayCommission),
      statsDate: p.statsDate,
      createdAt: p.created_at,
    }));
  }

  async adminUpdateDealerCommission(dealerProfileId: number, commissionRate: number) {
    const repo = dataSource.getRepository(DthDealerProfile);
    const profile = await repo.findOne({ where: { id: dealerProfileId }, relations: { user: true } });
    if (!profile) throw new ApiError(404, "Dealer profile not found");

    const safeRate = Math.round(Number(commissionRate) * 10000) / 10000;
    if (!Number.isFinite(safeRate) || safeRate < 0 || safeRate > 0.25) {
      throw new ApiError(400, "Commission rate must be between 0 and 0.25 (0% to 25%)");
    }

    profile.commissionRate = safeRate;
    const saved = await repo.save(profile);
    return {
      id: saved.id,
      dealerId: saved.dealerId,
      shopName: saved.shopName,
      commissionRate: Number(saved.commissionRate),
      walletBalance: Number(saved.walletBalance),
    };
  }

  async adminAdjustDealerWallet(
    dealerProfileId: number,
    amount: number,
    reason: string,
    adminUserId: number
  ) {
    const delta = roundMoney(Number(amount));
    if (!Number.isFinite(delta) || delta === 0) {
      throw new ApiError(400, "Adjustment amount must be non-zero");
    }

    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const dealerRepo = queryRunner.manager.getRepository(DthDealerProfile);
      const ledgerRepo = queryRunner.manager.getRepository(DthWalletTransaction);

      const profile = await dealerRepo
        .createQueryBuilder("dp")
        .setLock("pessimistic_write")
        .where("dp.id = :id", { id: dealerProfileId })
        .getOne();

      if (!profile) throw new ApiError(404, "Dealer profile not found");

      const before = roundMoney(Number(profile.walletBalance));
      const after = roundMoney(before + delta);
      if (after < 0) {
        throw new ApiError(400, "Adjustment would result in a negative wallet balance");
      }

      profile.walletBalance = after;
      const saved = await dealerRepo.save(profile);

      const refId = makeRef("ADJ");
      await ledgerRepo.save(
        ledgerRepo.create({
          dealer_user_id: profile.user_id,
          type: delta > 0 ? "topup" : "recharge_debit",
          amount: delta,
          balanceBefore: before,
          balanceAfter: after,
          referenceId: refId,
          description: `Admin #${adminUserId}: ${reason.trim()}`,
          idempotencyKey: null,
        })
      );

      await queryRunner.commitTransaction();
      return {
        id: saved.id,
        dealerId: saved.dealerId,
        walletBalance: Number(saved.walletBalance),
        referenceId: refId,
      };
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  async adminListConnections(search?: string, operatorId?: string) {
    const rows = await dataSource.getRepository(DthConnection).find({
      relations: { user: true },
      order: { id: "DESC" },
      take: 300,
    });
    const q = String(search || "").trim().toLowerCase();
    const filtered = rows.filter((c) => {
      if (operatorId && operatorId !== "all" && c.operatorId !== operatorId) return false;
      if (!q) return true;
      return (
        c.nickname.toLowerCase().includes(q) ||
        c.subscriberId.includes(q) ||
        c.user?.name?.toLowerCase().includes(q) ||
        c.user?.email?.toLowerCase().includes(q)
      );
    });

    return filtered.map((c) => ({
      ...this.serializeConnection(c),
      ownerName: c.user?.name || "—",
      ownerEmail: c.user?.email || "—",
      ownerType: c.user?.userType || "—",
    }));
  }

  async adminListTransactions(filters: {
    search?: string;
    type?: string;
    operatorId?: string;
  }) {
    const rows = await dataSource.getRepository(DthTransaction).find({
      relations: { user: true },
      order: { id: "DESC" },
      take: 300,
    });
    const q = String(filters.search || "").trim().toLowerCase();
    const filtered = rows.filter((t) => {
      if (filters.type && filters.type !== "all" && t.type !== filters.type) return false;
      if (filters.operatorId && filters.operatorId !== "all" && t.operatorId !== filters.operatorId) return false;
      if (!q) return true;
      return (
        t.referenceId.toLowerCase().includes(q) ||
        t.subscriberId.includes(q) ||
        t.connectionName.toLowerCase().includes(q) ||
        t.title.toLowerCase().includes(q) ||
        t.user?.email?.toLowerCase().includes(q)
      );
    });

    return filtered.map((t) => ({
      ...this.serializeTransaction(t),
      userName: t.user?.name || "—",
      userEmail: t.user?.email || "—",
    }));
  }

  async adminListTickets(status?: string) {
    const rows = await dataSource.getRepository(DthTicket).find({
      relations: { user: true },
      order: { id: "DESC" },
      take: 300,
    });
    const filtered =
      status && status !== "all" ? rows.filter((t) => t.status === status) : rows;
    return filtered.map((t) => ({
      ...this.serializeTicket(t),
      userName: t.user?.name || "—",
      userEmail: t.user?.email || "—",
    }));
  }

  async adminUpdateTicketStatus(
    ticketIdOrCode: string,
    status: "Open" | "In Progress" | "Resolved",
    etaText?: string
  ) {
    const repo = dataSource.getRepository(DthTicket);
    const isNumeric = /^\d+$/.test(ticketIdOrCode);
    const ticket = await repo.findOne({
      where: isNumeric ? { id: Number(ticketIdOrCode) } : { ticketCode: ticketIdOrCode },
      relations: { user: true },
    });
    if (!ticket) throw new ApiError(404, "Support ticket not found");

    ticket.status = status;
    if (etaText !== undefined) {
      ticket.etaText = etaText.trim() || null;
    } else if (status === "Resolved") {
      ticket.etaText = "Resolved by admin";
    }
    const saved = await repo.save(ticket);
    return {
      ...this.serializeTicket(saved),
      userName: ticket.user?.name || "—",
      userEmail: ticket.user?.email || "—",
    };
  }

  async adminListPacks() {
    await ensureDthCatalogSeeded();
    const rows = await dataSource.getRepository(DthPack).find({
      order: { monthlyPrice: "ASC" },
    });
    return rows.map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      description: p.description,
      monthlyPrice: Number(p.monthlyPrice),
      channelCount: p.channelCount,
      hdCount: p.hdCount,
      language: p.language,
      tag: p.tag,
      badgeColor: p.badgeColor,
      highlights: p.highlights || [],
      includedChannelIds: p.includedChannelIds || [],
      isActive: p.isActive,
    }));
  }

  async adminUpsertPack(input: any, id?: number) {
    const repo = dataSource.getRepository(DthPack);
    if (id) {
      const existing = await repo.findOne({ where: { id } });
      if (!existing) throw new ApiError(404, "DTH pack not found");
      Object.assign(existing, {
        code: input.code.trim(),
        name: input.name.trim(),
        description: input.description.trim(),
        monthlyPrice: roundMoney(input.monthlyPrice),
        channelCount: Math.round(input.channelCount),
        hdCount: Math.round(input.hdCount),
        language: input.language.trim(),
        tag: input.tag ?? null,
        badgeColor: input.badgeColor || "#2563EB",
        highlights: input.highlights || existing.highlights || [],
        includedChannelIds: input.includedChannelIds || existing.includedChannelIds || [],
        isActive: input.isActive !== undefined ? Boolean(input.isActive) : existing.isActive,
      });
      return repo.save(existing);
    }

    const dup = await repo.findOne({ where: { code: input.code.trim() } });
    if (dup) throw new ApiError(409, "Pack code already exists");

    return repo.save(
      repo.create({
        code: input.code.trim(),
        name: input.name.trim(),
        description: input.description.trim(),
        monthlyPrice: roundMoney(input.monthlyPrice),
        channelCount: Math.round(input.channelCount),
        hdCount: Math.round(input.hdCount),
        language: input.language.trim(),
        tag: input.tag ?? null,
        badgeColor: input.badgeColor || "#2563EB",
        highlights: input.highlights || [],
        includedChannelIds: input.includedChannelIds || [],
        isActive: input.isActive !== undefined ? Boolean(input.isActive) : true,
      })
    );
  }

  async adminTogglePack(id: number) {
    const repo = dataSource.getRepository(DthPack);
    const pack = await repo.findOne({ where: { id } });
    if (!pack) throw new ApiError(404, "DTH pack not found");
    pack.isActive = !pack.isActive;
    return repo.save(pack);
  }

  async adminListChannels() {
    await ensureDthCatalogSeeded();
    const rows = await dataSource.getRepository(DthChannel).find({
      order: { channelNumber: "ASC" },
    });
    return rows.map((c) => ({
      id: c.id,
      code: c.code,
      name: c.name,
      channelNumber: c.channelNumber,
      category: c.category,
      language: c.language,
      isHD: c.isHD,
      price: Number(c.price),
      shortCode: c.shortCode,
      color: c.color,
      isActive: c.isActive,
    }));
  }

  async adminUpsertChannel(input: any, id?: number) {
    const repo = dataSource.getRepository(DthChannel);
    if (id) {
      const existing = await repo.findOne({ where: { id } });
      if (!existing) throw new ApiError(404, "DTH channel not found");
      Object.assign(existing, {
        code: input.code.trim(),
        name: input.name.trim(),
        channelNumber: Math.round(input.channelNumber),
        category: input.category.trim(),
        language: input.language.trim(),
        isHD: Boolean(input.isHD),
        price: roundMoney(input.price),
        shortCode: input.shortCode.trim().toUpperCase(),
        color: input.color || "#2563EB",
        isActive: input.isActive !== undefined ? Boolean(input.isActive) : existing.isActive,
      });
      return repo.save(existing);
    }

    const dup = await repo.findOne({ where: { code: input.code.trim() } });
    if (dup) throw new ApiError(409, "Channel code already exists");

    return repo.save(
      repo.create({
        code: input.code.trim(),
        name: input.name.trim(),
        channelNumber: Math.round(input.channelNumber),
        category: input.category.trim(),
        language: input.language.trim(),
        isHD: Boolean(input.isHD),
        price: roundMoney(input.price),
        shortCode: input.shortCode.trim().toUpperCase(),
        color: input.color || "#2563EB",
        isActive: input.isActive !== undefined ? Boolean(input.isActive) : true,
      })
    );
  }

  async adminToggleChannel(id: number) {
    const repo = dataSource.getRepository(DthChannel);
    const ch = await repo.findOne({ where: { id } });
    if (!ch) throw new ApiError(404, "DTH channel not found");
    ch.isActive = !ch.isActive;
    return repo.save(ch);
  }

  // ── Extended Admin CRUD Endpoints ──────────────────────────────────────────
  async adminListUsers() {
    const rows = await dataSource.getRepository(User).find({
      where: [{ userType: UserType.DTH_CUSTOMER }, { userType: UserType.DTH_DEALER }],
      order: { id: "DESC" },
      take: 500,
    });
    return rows.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      mobilenumber: u.mobilenumber || "",
      userType: u.userType,
      isActive: Boolean(u.isActive),
    }));
  }

  async adminCreateDealer(input: {
    name: string;
    email: string;
    password: string;
    mobilenumber?: string;
    shopName: string;
    address?: string;
    commissionRate?: number;
    initialWalletBalance?: number;
  }, adminUserId: number) {
    const created = await this.registerDthUser({
      name: input.name,
      email: input.email,
      password: input.password,
      mobilenumber: input.mobilenumber,
      shopName: input.shopName,
      address: input.address,
      userType: "Dth-Delar",
    });

    const dealerRepo = dataSource.getRepository(DthDealerProfile);
    const profile = await dealerRepo.findOne({
      where: { user_id: created.user.id },
      relations: { user: true },
    });

    if (profile) {
      if (input.commissionRate !== undefined) {
        const safeRate = Math.round(Number(input.commissionRate) * 10000) / 10000;
        if (Number.isFinite(safeRate) && safeRate >= 0 && safeRate <= 0.25) {
          profile.commissionRate = safeRate;
          await dealerRepo.save(profile);
        }
      }
      if (input.initialWalletBalance && Number(input.initialWalletBalance) > 0) {
        await this.adminAdjustDealerWallet(
          profile.id,
          Number(input.initialWalletBalance),
          "Opening balance on dealer creation",
          adminUserId
        );
      }
      const fresh = await dealerRepo.findOne({
        where: { id: profile.id },
        relations: { user: true },
      });
      if (fresh) {
        return {
          id: fresh.id,
          user_id: fresh.user_id,
          dealerId: fresh.dealerId,
          shopName: fresh.shopName,
          ownerName: fresh.user?.name || "—",
          email: fresh.user?.email || "—",
          mobilenumber: fresh.user?.mobilenumber || "",
          isActive: Boolean(fresh.user?.isActive),
          walletBalance: Number(fresh.walletBalance),
          commissionRate: Number(fresh.commissionRate),
          todayRecharges: fresh.todayRecharges,
          todayVolume: Number(fresh.todayVolume),
          todayCommission: Number(fresh.todayCommission),
          statsDate: fresh.statsDate,
          createdAt: fresh.created_at,
        };
      }
    }

    return created;
  }

  async adminUpdateDealer(
    dealerProfileId: number,
    input: {
      shopName?: string;
      ownerName?: string;
      mobilenumber?: string;
      address?: string;
      commissionRate?: number;
      isActive?: boolean;
    }
  ) {
    const dealerRepo = dataSource.getRepository(DthDealerProfile);
    const userRepo = dataSource.getRepository(User);

    const profile = await dealerRepo.findOne({
      where: { id: dealerProfileId },
      relations: { user: true },
    });
    if (!profile) throw new ApiError(404, "Dealer profile not found");

    if (input.shopName !== undefined && input.shopName.trim()) {
      profile.shopName = input.shopName.trim();
    }
    if (input.commissionRate !== undefined) {
      const safeRate = Math.round(Number(input.commissionRate) * 10000) / 10000;
      if (!Number.isFinite(safeRate) || safeRate < 0 || safeRate > 0.25) {
        throw new ApiError(400, "Commission rate must be between 0 and 0.25 (0% to 25%)");
      }
      profile.commissionRate = safeRate;
    }
    await dealerRepo.save(profile);

    if (profile.user) {
      let userDirty = false;
      if (input.ownerName !== undefined && input.ownerName.trim()) {
        profile.user.name = input.ownerName.trim();
        userDirty = true;
      }
      if (input.mobilenumber !== undefined) {
        profile.user.mobilenumber = input.mobilenumber.trim() || null;
        userDirty = true;
      }
      if (input.address !== undefined) {
        profile.user.address = input.address.trim() || null;
        userDirty = true;
      }
      if (input.isActive !== undefined) {
        profile.user.isActive = Boolean(input.isActive);
        userDirty = true;
      }
      if (userDirty) {
        await userRepo.save(profile.user);
      }
    }

    return {
      id: profile.id,
      user_id: profile.user_id,
      dealerId: profile.dealerId,
      shopName: profile.shopName,
      ownerName: profile.user?.name || "—",
      email: profile.user?.email || "—",
      mobilenumber: profile.user?.mobilenumber || "",
      isActive: Boolean(profile.user?.isActive),
      walletBalance: Number(profile.walletBalance),
      commissionRate: Number(profile.commissionRate),
      todayRecharges: profile.todayRecharges,
      todayVolume: Number(profile.todayVolume),
      todayCommission: Number(profile.todayCommission),
      statsDate: profile.statsDate,
      createdAt: profile.created_at,
    };
  }

  async adminGetDealerWalletTransactions(dealerProfileId: number) {
    const profile = await dataSource.getRepository(DthDealerProfile).findOne({
      where: { id: dealerProfileId },
    });
    if (!profile) throw new ApiError(404, "Dealer profile not found");

    const rows = await dataSource.getRepository(DthWalletTransaction).find({
      where: { dealer_user_id: profile.user_id },
      order: { id: "DESC" },
      take: 200,
    });

    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      amount: Number(r.amount),
      balanceBefore: Number(r.balanceBefore),
      balanceAfter: Number(r.balanceAfter),
      referenceId: r.referenceId,
      description: r.description || "",
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
    }));
  }

  async adminDeleteDealer(dealerProfileId: number) {
    const dealerRepo = dataSource.getRepository(DthDealerProfile);
    const userRepo = dataSource.getRepository(User);

    const profile = await dealerRepo.findOne({
      where: { id: dealerProfileId },
      relations: { user: true },
    });
    if (!profile) throw new ApiError(404, "Dealer profile not found");

    const userId = profile.user_id;
    const dealerCode = profile.dealerId;
    await dealerRepo.remove(profile);

    if (profile.user) {
      profile.user.isActive = false;
      await userRepo.save(profile.user);
    }

    return { id: dealerProfileId, user_id: userId, dealerId: dealerCode, deleted: true };
  }

  async adminCreateConnection(input: {
    userId: number;
    nickname: string;
    operatorId: string;
    subscriberId: string;
    activePackId?: string;
    balance?: number;
    monthlyBurn?: number;
    boxStatus?: DthBoxStatus;
    signalQuality?: number;
    validUntil?: string;
    autoPay?: boolean;
  }) {
    await ensureDthCatalogSeeded();
    const user = await dataSource.getRepository(User).findOne({
      where: { id: Number(input.userId) },
    });
    if (!user) throw new ApiError(404, "Owner user not found");

    const connRepo = dataSource.getRepository(DthConnection);
    const existingCount = await connRepo.count({ where: { user_id: user.id } });
    const defaultPack = await dataSource.getRepository(DthPack).findOne({
      where: input.activePackId ? { code: input.activePackId } : { isActive: true },
      order: { monthlyPrice: "ASC" },
    });

    const monthlyBurn =
      input.monthlyBurn !== undefined
        ? roundMoney(input.monthlyBurn)
        : defaultPack
          ? calculatePackTotals(Number(defaultPack.monthlyPrice), 0).total
          : 365;
    const balance = input.balance !== undefined ? roundMoney(input.balance) : 0;
    const validUntil =
      input.validUntil && input.validUntil.trim()
        ? input.validUntil.trim()
        : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    const conn = connRepo.create({
      user_id: user.id,
      nickname: input.nickname.trim(),
      operatorId: input.operatorId,
      subscriberId: input.subscriberId.trim(),
      vcNumber: input.subscriberId.trim(),
      stbModel: `${DTH_OPERATOR_MAP[input.operatorId as DthOperatorId]?.shortName || "DTH"} HD Box`,
      boxStatus: input.boxStatus || deriveBoxStatus(validUntil, balance),
      signalQuality: input.signalQuality !== undefined ? Math.round(input.signalQuality) : 90,
      balance,
      validUntil,
      monthlyBurn,
      activePackId: input.activePackId || defaultPack?.code || "PACK-BASE",
      addonChannelIds: [],
      autoPay: Boolean(input.autoPay),
      isDefault: existingCount === 0,
    });

    const saved = await connRepo.save(conn);
    return {
      ...this.serializeConnection(saved),
      ownerName: user.name || "—",
      ownerEmail: user.email || "—",
      ownerType: user.userType || "—",
    };
  }

  async adminUpdateConnection(
    id: number,
    input: {
      nickname?: string;
      operatorId?: string;
      subscriberId?: string;
      activePackId?: string;
      balance?: number;
      monthlyBurn?: number;
      boxStatus?: DthBoxStatus;
      signalQuality?: number;
      validUntil?: string;
      autoPay?: boolean;
      isDefault?: boolean;
    }
  ) {
    const connRepo = dataSource.getRepository(DthConnection);
    const conn = await connRepo.findOne({ where: { id }, relations: { user: true } });
    if (!conn) throw new ApiError(404, "DTH connection not found");

    if (input.nickname !== undefined && input.nickname.trim()) conn.nickname = input.nickname.trim();
    if (input.operatorId !== undefined) conn.operatorId = input.operatorId;
    if (input.subscriberId !== undefined && input.subscriberId.trim()) {
      conn.subscriberId = input.subscriberId.trim();
    }
    if (input.activePackId !== undefined && input.activePackId.trim()) {
      conn.activePackId = input.activePackId.trim();
    }
    if (input.balance !== undefined) conn.balance = roundMoney(input.balance);
    if (input.monthlyBurn !== undefined) conn.monthlyBurn = roundMoney(input.monthlyBurn);
    if (input.boxStatus !== undefined) conn.boxStatus = input.boxStatus;
    if (input.signalQuality !== undefined) conn.signalQuality = Math.round(input.signalQuality);
    if (input.validUntil !== undefined && input.validUntil.trim()) {
      conn.validUntil = input.validUntil.trim();
    }
    if (input.autoPay !== undefined) conn.autoPay = Boolean(input.autoPay);
    if (input.isDefault !== undefined) {
      if (input.isDefault) {
        await connRepo.update({ user_id: conn.user_id }, { isDefault: false });
      }
      conn.isDefault = Boolean(input.isDefault);
    }

    const saved = await connRepo.save(conn);
    return {
      ...this.serializeConnection(saved),
      ownerName: conn.user?.name || "—",
      ownerEmail: conn.user?.email || "—",
      ownerType: conn.user?.userType || "—",
    };
  }

  async adminDeleteConnection(id: number) {
    const connRepo = dataSource.getRepository(DthConnection);
    const conn = await connRepo.findOne({ where: { id } });
    if (!conn) throw new ApiError(404, "DTH connection not found");
    await connRepo.remove(conn);
    return { id, deleted: true };
  }

  async adminRefreshConnectionSignal(id: number) {
    const connRepo = dataSource.getRepository(DthConnection);
    const conn = await connRepo.findOne({ where: { id } });
    if (!conn) throw new ApiError(404, "DTH connection not found");

    const provider = getDthOperatorProvider();
    const res = await provider.refreshSignal({
      subscriberId: conn.subscriberId,
      operatorId: conn.operatorId as DthOperatorId,
    });
    conn.lastSignalRefresh = new Date().toISOString();
    conn.signalQuality = Math.min(100, Math.max(conn.signalQuality, 92));
    await connRepo.save(conn);
    return {
      id: conn.id,
      subscriberId: conn.subscriberId,
      signalQuality: conn.signalQuality,
      lastSignalRefresh: conn.lastSignalRefresh,
      confirmed: res.confirmed,
      message: res.message,
      isSimulated: res.isSimulated,
    };
  }

  async adminUpdateTransactionStatus(
    id: number,
    status: "Success" | "Pending" | "Failed"
  ) {
    const repo = dataSource.getRepository(DthTransaction);
    const tx = await repo.findOne({ where: { id }, relations: { user: true } });
    if (!tx) throw new ApiError(404, "DTH transaction not found");
    tx.status = status;
    const saved = await repo.save(tx);
    return {
      ...this.serializeTransaction(saved),
      userName: tx.user?.name || "—",
      userEmail: tx.user?.email || "—",
    };
  }

  async adminDeleteTransaction(id: number) {
    const repo = dataSource.getRepository(DthTransaction);
    const tx = await repo.findOne({ where: { id } });
    if (!tx) throw new ApiError(404, "DTH transaction not found");
    await repo.remove(tx);
    return { id, deleted: true };
  }

  async adminListPayments(status?: string) {
    const rows = await dataSource.getRepository(DthPayment).find({
      relations: { user: true },
      order: { id: "DESC" },
      take: 300,
    });
    const filtered =
      status && status !== "all" ? rows.filter((p) => p.status === status) : rows;
    return filtered.map((p) => ({
      id: p.id,
      purpose: p.purpose,
      amount: Number(p.amount),
      currency: p.currency,
      method: p.method,
      razorpayOrderId: p.razorpayOrderId || "",
      razorpayPaymentId: p.razorpayPaymentId || "",
      referenceId: p.referenceId || "",
      status: p.status,
      userName: p.user?.name || "—",
      userEmail: p.user?.email || "—",
      createdAt: p.created_at instanceof Date ? p.created_at.toISOString() : String(p.created_at),
    }));
  }

  async adminCreateTicket(input: {
    userId: number;
    connectionId?: number;
    category: string;
    description: string;
    status?: "Open" | "In Progress" | "Resolved";
    etaText?: string;
  }) {
    const user = await dataSource.getRepository(User).findOne({
      where: { id: Number(input.userId) },
    });
    if (!user) throw new ApiError(404, "User not found");

    let connectionName = "General DTH Support";
    let connId: number | null = null;
    if (input.connectionId) {
      const conn = await dataSource.getRepository(DthConnection).findOne({
        where: { id: Number(input.connectionId) },
      });
      if (!conn) throw new ApiError(404, "Connection not found");
      connId = conn.id;
      connectionName = `${conn.nickname} (${conn.subscriberId})`;
    }

    const repo = dataSource.getRepository(DthTicket);
    const saved = await repo.save(
      repo.create({
        ticketCode: makeRef("TKT"),
        user_id: user.id,
        connection_id: connId,
        connectionName,
        category: input.category.trim(),
        description: input.description.trim(),
        status: input.status || "Open",
        etaText: input.etaText?.trim() || null,
      })
    );

    return {
      ...this.serializeTicket(saved),
      userName: user.name || "—",
      userEmail: user.email || "—",
    };
  }

  async adminUpdateTicket(
    ticketIdOrCode: string,
    input: {
      category?: string;
      description?: string;
      status?: "Open" | "In Progress" | "Resolved";
      etaText?: string;
    }
  ) {
    const repo = dataSource.getRepository(DthTicket);
    const isNumeric = /^\d+$/.test(ticketIdOrCode);
    const ticket = await repo.findOne({
      where: isNumeric ? { id: Number(ticketIdOrCode) } : { ticketCode: ticketIdOrCode },
      relations: { user: true },
    });
    if (!ticket) throw new ApiError(404, "Support ticket not found");

    if (input.category !== undefined && input.category.trim()) {
      ticket.category = input.category.trim();
    }
    if (input.description !== undefined && input.description.trim()) {
      ticket.description = input.description.trim();
    }
    if (input.status !== undefined) {
      ticket.status = input.status;
    }
    if (input.etaText !== undefined) {
      ticket.etaText = input.etaText.trim() || null;
    }

    const saved = await repo.save(ticket);
    return {
      ...this.serializeTicket(saved),
      userName: ticket.user?.name || "—",
      userEmail: ticket.user?.email || "—",
    };
  }

  async adminDeleteTicket(ticketIdOrCode: string) {
    const repo = dataSource.getRepository(DthTicket);
    const isNumeric = /^\d+$/.test(ticketIdOrCode);
    const ticket = await repo.findOne({
      where: isNumeric ? { id: Number(ticketIdOrCode) } : { ticketCode: ticketIdOrCode },
    });
    if (!ticket) throw new ApiError(404, "Support ticket not found");
    await repo.remove(ticket);
    return { id: ticketIdOrCode, deleted: true };
  }

  async adminDeletePack(id: number) {
    const repo = dataSource.getRepository(DthPack);
    const pack = await repo.findOne({ where: { id } });
    if (!pack) throw new ApiError(404, "DTH pack not found");
    await repo.remove(pack);
    return { id, code: pack.code, deleted: true };
  }

  async adminDeleteChannel(id: number) {
    const repo = dataSource.getRepository(DthChannel);
    const ch = await repo.findOne({ where: { id } });
    if (!ch) throw new ApiError(404, "DTH channel not found");
    await repo.remove(ch);
    return { id, code: ch.code, deleted: true };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 10. REAL-TIME UNIVERSAL LOOKUP, PACKAGES, CHANNELS, LAST-5 TX & STATUS
  // ═══════════════════════════════════════════════════════════════════════════
  getOperatorsAndCapabilities() {
    const diag = getDthProviderDiagnostics();
    return {
      operators: DTH_OPERATORS.map((o) => ({ ...o })),
      provider: {
        id: diag.providerId,
        displayName: diag.displayName,
        isLive: diag.isLive,
        capabilities: diag.capabilities,
        status: diag.status,
        available: diag.available,
        missingEnvVars: diag.missingEnvVars,
      },
      cachePolicy: {
        planCacheTtlSec: getPlanCacheTtlSec(),
        lookupCacheTtlSec: getLookupCacheTtlSec(),
      },
    };
  }

  getProviderHealth() {
    return getDthProviderDiagnostics();
  }

  private async fetchOperatorPlansCached(
    operatorId: DthOperatorId,
    forceRefresh = false
  ): Promise<ProviderPlansResult & { isCached: boolean }> {
    const cacheKey = `dth:plans:${operatorId}`;
    const adapter = getDthProviderAdapter();

    if (!forceRefresh) {
      const cached = await getDthCache<ProviderPlansResult>(cacheKey);
      if (cached && cached.plans.length > 0 && cached.providerId === adapter.providerId) {
        return {
          ...cached,
          source: cached.source === "sandbox" ? "sandbox" : "cache",
          isCached: true,
        };
      }
    }

    const live = await adapter.getPlans(operatorId);
    if (live.supported && live.plans.length > 0 && live.source !== "unavailable") {
      await setDthCache(cacheKey, live, getPlanCacheTtlSec());
    }
    return { ...live, isCached: false };
  }

  async getSubscriberTransactions(
    userId: number,
    userRole: string | undefined,
    subscriberId: string,
    limit = 5,
    operatorId?: DthOperatorId | null
  ) {
    const digits = String(subscriberId || "").replace(/\D/g, "");
    if (digits.length < 9 || digits.length > 11) {
      throw new ApiError(400, "Enter a valid DTH subscriber number (9 to 11 digits)", {
        code: "INVALID_SUBSCRIBER",
      });
    }
    const safeLimit = Math.max(1, Math.min(25, Math.round(Number(limit) || 5)));

    const repo = dataSource.getRepository(DthTransaction);
    const qb = repo
      .createQueryBuilder("tx")
      .where("tx.subscriberId = :sub", { sub: digits })
      .orderBy("tx.created_at", "DESC")
      .addOrderBy("tx.id", "DESC")
      .take(safeLimit);

    if (operatorId) {
      qb.andWhere("tx.operatorId = :op", { op: operatorId });
    }

    if (isAdminRole(userRole)) {
      // Admin/Super_Admin can view all
    } else if (isDealerRole(userRole)) {
      qb.andWhere("(tx.dealer_user_id = :uid OR tx.user_id = :uid)", { uid: userId });
    } else {
      qb.andWhere("tx.user_id = :uid", { uid: userId });
    }

    const rows = await qb.getMany();
    const adapter = getDthProviderAdapter();
    const providerHistory =
      operatorId && adapter.capabilities.getTransactionHistory
        ? await adapter.getTransactionHistory(digits, operatorId, safeLimit)
        : {
            supported: false,
            transactions: [],
            source: "unavailable" as DthDataSource,
            providerId: adapter.providerId,
            fetchedAt: new Date().toISOString(),
            message: operatorId
              ? `Provider-side transaction history is not supported by ${adapter.displayName}.`
              : "Select an operator to check provider-side transaction history availability.",
          };

    return {
      subscriberId: digits,
      operatorId: operatorId || null,
      limit: safeLimit,
      appTransactionsLabel: `SOURCE A — Last ${safeLimit} transactions in this application`,
      appTransactions: rows.map((t) => ({
        ...this.serializeTransaction(t),
        dataSource: t.isSimulated ? "sandbox" : "application_db",
      })),
      providerTransactions: providerHistory.transactions,
      providerHistoryStatus: {
        supported: providerHistory.supported,
        source: providerHistory.source,
        providerId: providerHistory.providerId,
        message: `SOURCE B — ${providerHistory.message}`,
        fetchedAt: providerHistory.fetchedAt,
      },
    };
  }

  async getTransactionDetail(
    userId: number,
    userRole: string | undefined,
    transactionId: string
  ) {
    const repo = dataSource.getRepository(DthTransaction);
    const isNumeric = /^\d+$/.test(transactionId);
    const tx = await repo.findOne({
      where: isNumeric ? { id: Number(transactionId) } : { referenceId: transactionId },
    });
    if (!tx) throw new ApiError(404, "DTH transaction not found");

    if (
      !isAdminRole(userRole) &&
      tx.user_id !== userId &&
      tx.dealer_user_id !== userId
    ) {
      throw new ApiError(403, "Not authorized to view this transaction");
    }

    return {
      ...this.serializeTransaction(tx),
      dataSource: tx.isSimulated ? "sandbox" : "application_db",
    };
  }

  async getRechargeStatus(
    userId: number,
    userRole: string | undefined,
    transactionId: string
  ) {
    const tx = await this.getTransactionDetail(userId, userRole, transactionId);
    const adapter = getDthProviderAdapter();
    const providerCheck = adapter.capabilities.checkTransactionStatus
      ? await adapter.checkTransactionStatus({
          referenceId: tx.referenceId,
          providerRef: tx.providerRef || null,
        })
      : null;

    const normalizedStatus =
      tx.status === "Success"
        ? "SUCCESS"
        : tx.status === "Failed"
          ? "FAILED"
          : "PENDING";

    return {
      transactionId: tx.id,
      referenceId: tx.referenceId,
      subscriberId: tx.subscriberId,
      operatorId: tx.operatorId,
      amount: tx.amount,
      status: normalizedStatus,
      isSimulated: Boolean(tx.isSimulated),
      providerVerification: providerCheck || {
        supported: false,
        status: "UNKNOWN",
        providerRef: tx.providerRef || null,
        source: "unavailable" as DthDataSource,
        providerId: adapter.providerId,
        checkedAt: new Date().toISOString(),
        message: "Live provider recharge status polling is not supported by the active adapter.",
      },
      updatedAt: tx.createdAt,
    };
  }

  async universalLookup(
    userId: number,
    userRole: string | undefined,
    input: {
      subscriberId: string;
      operatorId?: string;
      forceRefresh?: boolean;
      includePlans?: boolean;
    }
  ) {
    const digits = String(input.subscriberId || "").replace(/\D/g, "");
    const manualOp: DthOperatorId | null =
      input.operatorId &&
      input.operatorId !== "auto" &&
      DTH_OPERATOR_MAP[input.operatorId as DthOperatorId]
        ? (input.operatorId as DthOperatorId)
        : null;

    if (manualOp) {
      const spec = DTH_OPERATOR_MAP[manualOp];
      if (digits.length < spec.minLength || digits.length > spec.maxLength) {
        const expected =
          spec.minLength === spec.maxLength
            ? `${spec.minLength} digits`
            : `${spec.minLength} to ${spec.maxLength} digits`;
        throw new ApiError(
          400,
          `Enter a valid ${spec.name} ${spec.subscriberIdLabel} (${expected}).`,
          {
            code: "INVALID_SUBSCRIBER",
            operatorId: manualOp,
            minLength: spec.minLength,
            maxLength: spec.maxLength,
          }
        );
      }
    } else if (digits.length < 9 || digits.length > 11) {
      throw new ApiError(400, "Enter a valid DTH / VC / Smart Card number (9 to 11 digits)", {
        code: "INVALID_SUBSCRIBER",
      });
    }

    const adapter = getDthProviderAdapter();
    const diagnostics = getDthProviderDiagnostics();
    const nowIso = new Date().toISOString();

    // 1. Operator detection (NEVER guesses by number prefix on live/unconfigured providers)
    let operatorId: DthOperatorId | null = manualOp;
    let detection: {
      mode: "manual" | "provider" | "unavailable";
      status: DthDataSource;
      operatorId: DthOperatorId | null;
      operatorName: string | null;
      message?: string;
      errorCode?: DthErrorCode;
      retryable?: boolean;
    };

    if (manualOp) {
      // Validate selected operator against live provider detection ONLY for providers
      // that require a separate check. Way2API already validates operator inside POST /api/v1/dth/info
      // — skipping the extra call preserves free-trial quota and avoids duplicate requests.
      if (
        adapter.isLive &&
        adapter.capabilities.detectOperator &&
        adapter.providerId !== "way2api"
      ) {
        const verified = await adapter.detectOperator(digits);
        if (verified.operatorId && verified.operatorId !== manualOp) {
          const selectedName = DTH_OPERATOR_MAP[manualOp].name;
          const detectedName = DTH_OPERATOR_MAP[verified.operatorId].name;
          throw new ApiError(
            422,
            `Operator mismatch: You selected ${selectedName}, but provider verified this number belongs to ${detectedName}. Please select ${detectedName} and retry.`,
            {
              code: "OPERATOR_MISMATCH",
              selectedOperatorId: manualOp,
              detectedOperatorId: verified.operatorId,
              detectedOperatorName: detectedName,
            }
          );
        }
      }

      detection = {
        mode: "manual",
        status: adapter.isLive ? "live" : adapter.providerId === "sandbox" ? "sandbox" : "unavailable",
        operatorId: manualOp,
        operatorName: DTH_OPERATOR_MAP[manualOp].name,
      };
    } else {
      const detected = await adapter.detectOperator(digits);
      operatorId = detected.operatorId;
      detection = {
        mode: detected.supported ? "provider" : "unavailable",
        status: detected.source,
        operatorId: detected.operatorId,
        operatorName: detected.operatorName,
        message: detected.message,
        errorCode: detected.errorCode,
        retryable: detected.retryable,
      };
    }

    // 2. Last 5 application transactions (always real DB data, strictly scoped by owner & operator)
    const txBundle = await this.getSubscriberTransactions(userId, userRole, digits, 5, operatorId);

    if (!operatorId) {
      const isUnconfigured = adapter.providerId === "unconfigured";
      return {
        subscriberId: digits,
        operatorId: null,
        provider: {
          id: adapter.providerId,
          displayName: adapter.displayName,
          isLive: adapter.isLive,
          available: diagnostics.available,
          capabilities: adapter.capabilities,
        },
        detection,
        requiresManualOperator: !isUnconfigured,
        subscriber: null,
        subscriberStatus: {
          source: "unavailable" as DthDataSource,
          isCached: false,
          fetchedAt: nowIso,
          errorCode: isUnconfigured
            ? ("PROVIDER_NOT_CONFIGURED" as DthErrorCode)
            : (detection.errorCode || ("UNSUPPORTED_LOOKUP" as DthErrorCode)),
          retryable: isUnconfigured ? false : Boolean(detection.retryable),
          missingEnvVars: isUnconfigured ? diagnostics.missingEnvVars : undefined,
          message:
            detection.message ||
            "Automatic operator detection failed. Please select the DTH operator manually and retry.",
        },
        currentPackage: null,
        packagesStatus: {
          source: "unavailable" as DthDataSource,
          isCached: false,
          fetchedAt: nowIso,
          message: "Select an operator to view available packages.",
        },
        availablePlans: [],
        channelsStatus: {
          supported: false,
          source: "unavailable" as DthDataSource,
          message: "Select an operator to inspect channel availability.",
        },
        transactions: txBundle,
      };
    }

    // 3. Subscriber lookup (TTL cached with explicit source flag; invalidated on recharge)
    const lookupCacheKey = `dth:lookup:${operatorId}:${digits}`;
    let subscriber: ProviderSubscriberDetails | null = null;
    let subscriberIsCached = false;
    let subscriberMessage: string | undefined;
    let subscriberErrorCode: DthErrorCode | undefined;
    let subscriberRetryable = false;

    if (!input.forceRefresh) {
      const cached = await getDthCache<ProviderSubscriberDetails>(lookupCacheKey);
      if (cached && cached.providerId === adapter.providerId && cached.source !== "unavailable") {
        subscriber = { ...cached, source: cached.source === "sandbox" ? "sandbox" : "cache" };
        subscriberIsCached = true;
      }
    }

    if (!subscriber) {
      const fetched = await adapter.lookupSubscriber(digits, operatorId);
      if (fetched && fetched.source !== "unavailable") {
        subscriber = fetched;
        await setDthCache(lookupCacheKey, fetched, getLookupCacheTtlSec());
      } else {
        if (adapter.providerId === "unconfigured") {
          subscriberErrorCode = "PROVIDER_NOT_CONFIGURED";
          subscriberRetryable = false;
          subscriberMessage =
            "Live DTH provider credentials are not configured in backend .env. Configure DTH_PROVIDER and authorized provider keys, then restart the backend.";
        } else {
          subscriberErrorCode = fetched?.errorCode || "PROVIDER_UNAVAILABLE";
          subscriberRetryable = Boolean(fetched?.retryable);
          subscriberMessage =
            fetched?.message || "Subscriber information could not be retrieved from the provider.";
        }
      }
    }

    // 4. Optional operator plans (never fails whole lookup if unavailable)
    let plansBundle: (ProviderPlansResult & { isCached: boolean }) | null = null;
    if (input.includePlans !== false) {
      plansBundle = await this.fetchOperatorPlansCached(operatorId, Boolean(input.forceRefresh));
    }

    // 5. Save dealer lookup record ONLY when real/sandbox data was returned
    if (subscriber && isDealerRole(userRole)) {
      try {
        const lookupRepo = dataSource.getRepository(DthDealerLookup);
        const existing = await lookupRepo.findOne({
          where: { dealer_user_id: userId, operatorId, subscriberId: digits },
        });
        const fields = {
          customerName: subscriber.customerName || "Not available from provider",
          mobileMasked: subscriber.mobileMasked || null,
          city: subscriber.city || null,
          vcNumber: subscriber.vcNumber || null,
          stbModel: subscriber.stbModel || null,
          boxStatus: (subscriber.boxStatus === "Unknown" ? "Active" : subscriber.boxStatus) as DthBoxStatus,
          signalQuality: subscriber.signalQuality ?? 0,
          balance: subscriber.balance ?? 0,
          validUntil: subscriber.validUntil || "",
          monthlyBurn: subscriber.monthlyBurn ?? 0,
          activePackName: subscriber.activePackName || "Not available from provider",
          addonCount: subscriber.addonCount ?? 0,
          channelCount: subscriber.channelCount ?? 0,
          lastRechargeDate: subscriber.lastRechargeDate || null,
          lastRechargeAmount: subscriber.lastRechargeAmount ?? 0,
          recommendedAmount: subscriber.recommendedAmount ?? 0,
          isSimulated: subscriber.isSimulated,
          lookedUpAt: subscriber.fetchedAt,
        };
        if (existing) {
          await lookupRepo.save(Object.assign(existing, fields));
        } else {
          await lookupRepo.save(
            lookupRepo.create({
              dealer_user_id: userId,
              operatorId,
              subscriberId: digits,
              isSaved: false,
              lastSignalRefresh: null,
              ...fields,
            })
          );
        }
      } catch {
        // Non-fatal: lookup response still succeeds
      }
    }

    return {
      subscriberId: digits,
      operatorId,
      operator: DTH_OPERATOR_MAP[operatorId],
      provider: {
        id: adapter.providerId,
        displayName: adapter.displayName,
        isLive: adapter.isLive,
        available: diagnostics.available,
        capabilities: adapter.capabilities,
      },
      detection,
      requiresManualOperator: false,
      subscriber,
      subscriberStatus: {
        source: subscriber ? subscriber.source : ("unavailable" as DthDataSource),
        isCached: subscriberIsCached,
        fetchedAt: subscriber?.fetchedAt || nowIso,
        errorCode: subscriber ? undefined : subscriberErrorCode,
        retryable: subscriber ? false : subscriberRetryable,
        missingEnvVars:
          !subscriber && adapter.providerId === "unconfigured"
            ? diagnostics.missingEnvVars
            : undefined,
        message: subscriber?.message || subscriberMessage,
      },
      currentPackage: subscriber?.activePackName
        ? {
            name: subscriber.activePackName,
            monthlyAmount: subscriber.monthlyBurn,
            validUntil: subscriber.validUntil,
            source: subscriber.source,
          }
        : null,
      availablePlans: plansBundle?.plans || [],
      packagesStatus: plansBundle
        ? {
            source: plansBundle.source,
            isCached: plansBundle.isCached,
            fetchedAt: plansBundle.fetchedAt,
            supported: plansBundle.supported,
            message: plansBundle.message,
          }
        : {
            source: "unavailable" as DthDataSource,
            isCached: false,
            fetchedAt: nowIso,
            supported: false,
          },
      channelsStatus: {
        supported: adapter.capabilities.getChannels,
        source: "unavailable" as DthDataSource,
        message: adapter.capabilities.getChannels
          ? undefined
          : `${adapter.displayName} does not return subscriber-specific a-la-carte channel lists.`,
      },
      transactions: txBundle,
    };
  }

  async getSubscriberProfile(
    userId: number,
    userRole: string | undefined,
    subscriberId: string,
    operatorId?: string,
    forceRefresh = false
  ) {
    return this.universalLookup(userId, userRole, {
      subscriberId,
      operatorId,
      forceRefresh,
      includePlans: false,
    });
  }

  async getSubscriberPackages(
    userId: number,
    userRole: string | undefined,
    subscriberId: string,
    filters: {
      operatorId?: string;
      search?: string;
      language?: string;
      category?: string;
      sort?: string;
      forceRefresh?: boolean;
    }
  ) {
    const lookup = await this.universalLookup(userId, userRole, {
      subscriberId,
      operatorId: filters.operatorId,
      forceRefresh: filters.forceRefresh,
      includePlans: true,
    });

    if (!lookup.operatorId) {
      return {
        subscriberId: lookup.subscriberId,
        operatorId: null,
        currentPackage: null,
        operatorPlans: [],
        subscriberEligibleOffers: {
          supported: false,
          offers: [],
          message: "Select an operator first to load packages.",
        },
        status: lookup.packagesStatus,
      };
    }

    let plans = [...lookup.availablePlans];
    const q = String(filters.search || "").trim().toLowerCase();
    const lang = String(filters.language || "").trim().toLowerCase();
    const cat = String(filters.category || "").trim().toLowerCase();

    if (q) {
      plans = plans.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          (p.description || "").toLowerCase().includes(q) ||
          (p.language || "").toLowerCase().includes(q)
      );
    }
    if (lang && lang !== "all") {
      plans = plans.filter((p) => (p.language || "").toLowerCase().includes(lang));
    }
    if (cat && cat !== "all") {
      plans = plans.filter((p) => (p.category || "").toLowerCase().includes(cat));
    }

    if (filters.sort === "price_asc") {
      plans.sort((a, b) => (a.monthlyPrice ?? Infinity) - (b.monthlyPrice ?? Infinity));
    } else if (filters.sort === "price_desc") {
      plans.sort((a, b) => (b.monthlyPrice ?? -1) - (a.monthlyPrice ?? -1));
    } else if (filters.sort === "channels_desc") {
      plans.sort((a, b) => (b.channelCount ?? 0) - (a.channelCount ?? 0));
    }

    return {
      subscriberId: lookup.subscriberId,
      operatorId: lookup.operatorId,
      operator: lookup.operator,
      currentPackage: lookup.currentPackage,
      operatorPlans: plans,
      subscriberEligibleOffers: {
        supported: false,
        offers: [],
        message: "Operator plans are catalog-level offers; subscriber-specific eligibility is not supported by the active provider.",
      },
      status: lookup.packagesStatus,
      provider: lookup.provider,
    };
  }

  async getSubscriberChannels(
    subscriberId: string,
    filters: {
      operatorId?: string;
      category?: string;
      language?: string;
      quality?: string;
      search?: string;
    }
  ) {
    await ensureDthCatalogSeeded();
    const adapter = getDthProviderAdapter();
    const opId: DthOperatorId | undefined =
      filters.operatorId && DTH_OPERATOR_MAP[filters.operatorId as DthOperatorId]
        ? (filters.operatorId as DthOperatorId)
        : undefined;

    const providerResult = opId ? await adapter.getChannels(opId, subscriberId) : null;

    if (providerResult?.supported && providerResult.channels.length > 0) {
      return {
        subscriberId,
        operatorId: opId,
        source: providerResult.source,
        channelSourceType: "subscriber_live" as const,
        subscriberSpecificSupported: true,
        fetchedAt: providerResult.fetchedAt,
        subscribedChannels: providerResult.channels,
        catalogChannels: [],
        channels: providerResult.channels,
        message: providerResult.message,
      };
    }

    // Fallback transparently to admin-managed database catalog (NEVER misrepresented as live subscriber channels)
    const rows = await dataSource.getRepository(DthChannel).find({
      where: { isActive: true },
      order: { channelNumber: "ASC" },
    });

    const q = String(filters.search || "").trim().toLowerCase();
    const cat = String(filters.category || "").trim().toLowerCase();
    const lang = String(filters.language || "").trim().toLowerCase();
    const qual = String(filters.quality || "").trim().toLowerCase();

    const filtered = rows.filter((ch) => {
      if (cat && cat !== "all" && ch.category.toLowerCase() !== cat) return false;
      if (lang && lang !== "all" && !ch.language.toLowerCase().includes(lang)) return false;
      if (qual === "hd" && !ch.isHD) return false;
      if (qual === "sd" && ch.isHD) return false;
      if (q) {
        const hit =
          ch.name.toLowerCase().includes(q) ||
          ch.language.toLowerCase().includes(q) ||
          String(ch.channelNumber).includes(q);
        if (!hit) return false;
      }
      return true;
    });

    const mappedCatalog = filtered.map((ch) => ({
      id: ch.code,
      name: ch.name,
      channelNumber: ch.channelNumber,
      category: ch.category,
      language: ch.language,
      isHD: ch.isHD,
      price: Number(ch.price),
      shortCode: ch.shortCode,
      color: ch.color,
    }));

    return {
      subscriberId,
      operatorId: opId || null,
      source: "cache" as DthDataSource,
      channelSourceType: "reference_catalog" as const,
      subscriberSpecificSupported: false,
      fetchedAt: new Date().toISOString(),
      subscribedChannels: [],
      catalogChannels: mappedCatalog,
      channels: mappedCatalog,
      message:
        providerResult?.message ||
        "Showing reference channel catalog from application database. Subscriber-specific live channels are not available from the active provider.",
    };
  }

  // ── Serializers (aligned directly with mobile TypeScript interfaces) ──────
  private serializeConnection(c: DthConnection) {
    return {
      id: String(c.id),
      dbId: c.id,
      nickname: c.nickname,
      operatorId: c.operatorId,
      subscriberId: c.subscriberId,
      vcNumber: c.vcNumber || "",
      stbModel: c.stbModel || "",
      boxStatus: c.boxStatus,
      signalQuality: c.signalQuality,
      balance: Number(c.balance),
      validUntil: c.validUntil,
      monthlyBurn: Number(c.monthlyBurn),
      activePackId: c.activePackId,
      addonChannelIds: c.addonChannelIds || [],
      autoPay: c.autoPay,
      lastSignalRefresh: c.lastSignalRefresh || undefined,
      isDefault: c.isDefault,
    };
  }

  private serializeDealerProfile(p: DthDealerProfile, ownerName: string) {
    return {
      dealerId: p.dealerId,
      shopName: p.shopName,
      ownerName,
      walletBalance: Number(p.walletBalance),
      commissionRate: Number(p.commissionRate),
      todayRecharges: p.todayRecharges,
      todayVolume: Number(p.todayVolume),
      todayCommission: Number(p.todayCommission),
    };
  }

  private serializeDealerCustomer(r: DthDealerLookup) {
    return {
      subscriberId: r.subscriberId,
      operatorId: r.operatorId,
      customerName: r.customerName,
      mobileMasked: r.mobileMasked || "",
      city: r.city || "",
      vcNumber: r.vcNumber || "",
      stbModel: r.stbModel || "",
      boxStatus: r.boxStatus,
      signalQuality: r.signalQuality,
      balance: Number(r.balance),
      validUntil: r.validUntil,
      monthlyBurn: Number(r.monthlyBurn),
      activePackName: r.activePackName,
      addonCount: r.addonCount,
      channelCount: r.channelCount,
      lastRechargeDate: r.lastRechargeDate || r.lookedUpAt,
      lastRechargeAmount: Number(r.lastRechargeAmount),
      lastSignalRefresh: r.lastSignalRefresh || undefined,
      recommendedAmount: Number(r.recommendedAmount),
      isDemoGenerated: r.isSimulated,
      isSaved: r.isSaved,
      lookedUpAt: r.lookedUpAt,
    };
  }

  private serializeTransaction(t: DthTransaction) {
    return {
      id: String(t.id),
      connectionId: t.connection_id ? String(t.connection_id) : `dealer-${t.subscriberId}`,
      connectionName: t.connectionName,
      operatorId: t.operatorId,
      subscriberId: t.subscriberId,
      type: t.type,
      title: t.title,
      amount: Number(t.amount),
      discount: Number(t.discount) > 0 ? Number(t.discount) : undefined,
      promoCode: t.promoCode || undefined,
      commission: Number(t.commission) > 0 ? Number(t.commission) : undefined,
      paymentMethod: t.paymentMethod,
      status: t.status,
      createdAt: t.created_at instanceof Date ? t.created_at.toISOString() : String(t.created_at),
      validityAddedDays: t.validityAddedDays || undefined,
      referenceId: t.referenceId,
      providerRef: t.providerRef || undefined,
      isSimulated: t.isSimulated,
    };
  }

  private serializeTicket(t: DthTicket) {
    return {
      id: t.ticketCode,
      dbId: t.id,
      connectionId: t.connection_id ? String(t.connection_id) : "",
      connectionName: t.connectionName,
      category: t.category,
      description: t.description,
      status: t.status,
      createdAt: t.created_at instanceof Date ? t.created_at.toISOString() : String(t.created_at),
      updatedAt: t.updated_at instanceof Date ? t.updated_at.toISOString() : String(t.updated_at),
      etaText: t.etaText || undefined,
    };
  }
}

export const dthService = new DthService();
