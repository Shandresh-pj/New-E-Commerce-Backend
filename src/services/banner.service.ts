import { EntityManager, In } from "typeorm";
import dataSource from "../config/database";
import {
  Banner,
  BannerAuditLog,
  BannerCategory,
  BannerDisplayPlatform,
  BannerRedirectType,
  BannerSetting,
  BannerStatus,
  BannerType,
} from "../entities/banner.entity";
import { Category } from "../entities/category";
import { Product } from "../entities/products";
import { ProductStatus } from "../dto/products.dto";
import {
  isValidExternalUrl,
  isValidInternalPath,
  parseUtcDate,
  resolveEffectiveStatus,
  validateBannerPayload,
} from "../validators/banner.validator";
import { BannerCacheService } from "./bannerCache.service";

export interface BannerQueryFilters {
  search?: string;
  status?: string;
  platform?: string;
  banner_type?: string;
  category_id?: number;
  start_date?: string;
  end_date?: string;
  sortBy?: string;
  sortOrder?: "ASC" | "DESC";
  page?: number;
  limit?: number;
}

export interface AuditActor {
  userId?: number | null;
  email?: string | null;
  ip?: string | null;
}

export class BannerService {
  private get bannerRepo() {
    return dataSource.getRepository(Banner);
  }
  private get categoryRepo() {
    return dataSource.getRepository(Category);
  }
  private get productRepo() {
    return dataSource.getRepository(Product);
  }
  private get auditRepo() {
    return dataSource.getRepository(BannerAuditLog);
  }
  private get settingRepo() {
    return dataSource.getRepository(BannerSetting);
  }

  // ---------------------------------------------------------------------------
  // Audit Logging
  // ---------------------------------------------------------------------------
  async logAudit(
    action: string,
    bannerId: number | null,
    actor: AuditActor,
    changes: Record<string, any> | null = null,
    manager?: EntityManager
  ): Promise<void> {
    try {
      const repo = manager ? manager.getRepository(BannerAuditLog) : this.auditRepo;
      const entry = repo.create({
        banner_id: bannerId,
        action,
        performed_by: actor.userId ?? null,
        performed_by_email: actor.email ?? null,
        changes,
        ip_address: actor.ip ?? null,
      });
      await repo.save(entry);
    } catch (err: any) {
      console.warn("[BannerAudit] Failed to write audit log:", err?.message || err);
    }
  }

  // ---------------------------------------------------------------------------
  // Dynamic Reference Validation (Categories, Subcategories, Products)
  // ---------------------------------------------------------------------------
  async validateReferences(payload: {
    primary_category_id?: number | null;
    subcategory_id?: number | null;
    category_ids?: number[];
    redirect_type?: BannerRedirectType;
    redirect_target_id?: number | null;
    redirect_url?: string | null;
  }): Promise<void> {
    // 1. Validate primary category
    if (payload.primary_category_id) {
      const cat = await this.categoryRepo.findOne({
        where: { id: Number(payload.primary_category_id) },
      });
      if (!cat) {
        throw Object.assign(
          new Error(`Selected category (ID: ${payload.primary_category_id}) does not exist.`),
          { statusCode: 400 }
        );
      }
      if (!cat.status) {
        throw Object.assign(
          new Error(`Selected category '${cat.name}' is inactive and cannot be linked.`),
          { statusCode: 400 }
        );
      }
    }

    // 2. Validate subcategory (and ensure it belongs to primary category when both set)
    if (payload.subcategory_id) {
      const sub = await this.categoryRepo.findOne({
        where: { id: Number(payload.subcategory_id) },
      });
      if (!sub) {
        throw Object.assign(
          new Error(`Selected subcategory (ID: ${payload.subcategory_id}) does not exist.`),
          { statusCode: 400 }
        );
      }
      if (!sub.status) {
        throw Object.assign(
          new Error(`Selected subcategory '${sub.name}' is inactive and cannot be linked.`),
          { statusCode: 400 }
        );
      }
      if (
        payload.primary_category_id &&
        Number(sub.parent_id) !== Number(payload.primary_category_id)
      ) {
        throw Object.assign(
          new Error("Selected subcategory does not belong to the chosen parent category."),
          { statusCode: 400 }
        );
      }
    }

    // 3. Validate additional many-to-many category IDs
    if (Array.isArray(payload.category_ids) && payload.category_ids.length > 0) {
      const uniqueIds = Array.from(new Set(payload.category_ids.map(Number).filter((n) => n > 0)));
      if (uniqueIds.length > 0) {
        const found = await this.categoryRepo.find({ where: { id: In(uniqueIds) } });
        if (found.length !== uniqueIds.length) {
          throw Object.assign(
            new Error("One or more linked category IDs do not exist."),
            { statusCode: 400 }
          );
        }
        const inactiveCat = found.find((cat) => !cat.status);
        if (inactiveCat) {
          throw Object.assign(
            new Error(`Linked category '${inactiveCat.name}' is inactive and cannot be linked.`),
            { statusCode: 400 }
          );
        }
      }
    }

    // 4. Validate redirect destination
    const rType = payload.redirect_type;
    if (rType === BannerRedirectType.CATEGORY || rType === BannerRedirectType.SUBCATEGORY) {
      const targetId = Number(payload.redirect_target_id);
      if (!targetId || targetId <= 0) {
        throw Object.assign(new Error("Redirect category ID is required."), { statusCode: 400 });
      }
      const targetCat = await this.categoryRepo.findOne({ where: { id: targetId } });
      if (!targetCat || !targetCat.status) {
        throw Object.assign(
          new Error("Redirect target category does not exist or is inactive."),
          { statusCode: 400 }
        );
      }
    } else if (rType === BannerRedirectType.PRODUCT) {
      const targetId = Number(payload.redirect_target_id);
      if (!targetId || targetId <= 0) {
        throw Object.assign(new Error("Redirect product ID is required."), { statusCode: 400 });
      }
      const product = await this.productRepo.findOne({ where: { id: targetId } });
      if (!product || product.is_deleted || product.status !== ProductStatus.ACTIVE) {
        throw Object.assign(
          new Error("Redirect target product does not exist or is unavailable."),
          { statusCode: 400 }
        );
      }
    } else if (rType === BannerRedirectType.EXTERNAL_URL) {
      if (!isValidExternalUrl(String(payload.redirect_url || ""))) {
        throw Object.assign(
          new Error("External redirect URL must be a valid http:// or https:// URL."),
          { statusCode: 400 }
        );
      }
    } else if (rType === BannerRedirectType.INTERNAL_PAGE && payload.redirect_url) {
      if (!isValidInternalPath(String(payload.redirect_url))) {
        throw Object.assign(
          new Error("Internal redirect destination is not an allowed application route."),
          { statusCode: 400 }
        );
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Enrich Banner DTOs with Dynamic Target Metadata
  // ---------------------------------------------------------------------------
  private async resolveDestinationMeta(banner: Banner): Promise<{
    destination_label: string | null;
    destination_valid: boolean;
    category_name: string | null;
    subcategory_name: string | null;
  }> {
    const category_name = banner.primaryCategory?.name ?? null;
    const subcategory_name = banner.subcategory?.name ?? null;

    if (
      (banner.redirect_type === BannerRedirectType.CATEGORY ||
        banner.redirect_type === BannerRedirectType.SUBCATEGORY) &&
      banner.redirect_target_id
    ) {
      const cat =
        banner.primary_category_id === banner.redirect_target_id && banner.primaryCategory
          ? banner.primaryCategory
          : banner.subcategory_id === banner.redirect_target_id && banner.subcategory
          ? banner.subcategory
          : await this.categoryRepo.findOne({ where: { id: banner.redirect_target_id } });
      return {
        destination_label: cat ? cat.name : null,
        destination_valid: Boolean(cat && cat.status),
        category_name,
        subcategory_name,
      };
    }

    if (banner.redirect_type === BannerRedirectType.PRODUCT && banner.redirect_target_id) {
      const prod = await this.productRepo.findOne({ where: { id: banner.redirect_target_id } });
      return {
        destination_label: prod ? prod.name : null,
        destination_valid: Boolean(
          prod && !prod.is_deleted && prod.status === ProductStatus.ACTIVE
        ),
        category_name,
        subcategory_name,
      };
    }

    if (banner.redirect_type === BannerRedirectType.EXTERNAL_URL) {
      return {
        destination_label: banner.redirect_url || null,
        destination_valid: isValidExternalUrl(banner.redirect_url || ""),
        category_name,
        subcategory_name,
      };
    }

    return {
      destination_label: banner.redirect_url || "/home",
      destination_valid: !banner.redirect_url || isValidInternalPath(banner.redirect_url),
      category_name,
      subcategory_name,
    };
  }

  private isBannerVisibleForPlatform(
    banner: Banner,
    platform: "web" | "mobile",
    now: Date = new Date()
  ): boolean {
    if (banner.status !== BannerStatus.ACTIVE) return false;
    if (banner.manually_deactivated) return false;

    if (banner.start_date && now.getTime() < new Date(banner.start_date).getTime()) {
      return false;
    }
    if (banner.end_date && now.getTime() > new Date(banner.end_date).getTime()) {
      return false;
    }

    const p = banner.display_platform;
    if (platform === "web" && p !== BannerDisplayPlatform.WEB && p !== BannerDisplayPlatform.BOTH) {
      return false;
    }
    if (
      platform === "mobile" &&
      p !== BannerDisplayPlatform.MOBILE &&
      p !== BannerDisplayPlatform.BOTH
    ) {
      return false;
    }

    // Must have an image available for the requested platform (with fallback)
    const imageAvailable =
      platform === "mobile"
        ? Boolean(banner.mobile_image_url || banner.desktop_image_url)
        : Boolean(banner.desktop_image_url || banner.mobile_image_url);
    if (!imageAvailable) return false;

    return true;
  }

  // ---------------------------------------------------------------------------
  // Admin CRUD (Transactional)
  // ---------------------------------------------------------------------------
  async create(payload: any, actor: AuditActor): Promise<Banner> {
    // Auto-derive redirect_target_id before validation when redirecting to category/subcategory
    const redirectType: BannerRedirectType =
      payload.redirect_type || BannerRedirectType.INTERNAL_PAGE;
    let redirectTargetId = payload.redirect_target_id ? Number(payload.redirect_target_id) : null;
    if (redirectType === BannerRedirectType.CATEGORY && !redirectTargetId && payload.primary_category_id) {
      redirectTargetId = Number(payload.primary_category_id);
    }
    if (redirectType === BannerRedirectType.SUBCATEGORY && !redirectTargetId && payload.subcategory_id) {
      redirectTargetId = Number(payload.subcategory_id);
    }

    const validation = validateBannerPayload(
      { ...payload, redirect_type: redirectType, redirect_target_id: redirectTargetId },
      false
    );
    if (!validation.valid) {
      throw Object.assign(new Error(validation.errors.join(" ")), {
        statusCode: 400,
        errors: validation.errors,
      });
    }

    await this.validateReferences({
      primary_category_id: payload.primary_category_id ? Number(payload.primary_category_id) : null,
      subcategory_id: payload.subcategory_id ? Number(payload.subcategory_id) : null,
      category_ids: payload.category_ids,
      redirect_type: redirectType,
      redirect_target_id: redirectTargetId,
      redirect_url: payload.redirect_url,
    });

    const startDate = parseUtcDate(payload.start_date);
    const endDate = parseUtcDate(payload.end_date);
    const requestedStatus: BannerStatus = payload.status || BannerStatus.ACTIVE;
    const manuallyDeactivated = requestedStatus === BannerStatus.INACTIVE;
    const effectiveStatus = resolveEffectiveStatus(
      requestedStatus,
      startDate,
      endDate,
      manuallyDeactivated
    );

    const savedBanner = await dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(Banner);
      const mapRepo = manager.getRepository(BannerCategory);

      const banner = repo.create({
        title: String(payload.title).trim(),
        description: payload.description ? String(payload.description).trim() : null,
        desktop_image_url: payload.desktop_image_url || null,
        mobile_image_url: payload.mobile_image_url || null,
        tablet_image_url: payload.tablet_image_url || null,
        banner_type: (payload.banner_type as BannerType) || BannerType.PROMOTIONAL,
        redirect_type: redirectType,
        redirect_target_id: redirectTargetId,
        redirect_url: payload.redirect_url ? String(payload.redirect_url).trim() : null,
        primary_category_id: payload.primary_category_id
          ? Number(payload.primary_category_id)
          : null,
        subcategory_id: payload.subcategory_id ? Number(payload.subcategory_id) : null,
        display_platform:
          (payload.display_platform as BannerDisplayPlatform) || BannerDisplayPlatform.BOTH,
        display_order: Number(payload.display_order ?? 0),
        start_date: startDate,
        end_date: endDate,
        status: effectiveStatus,
        manually_deactivated: manuallyDeactivated,
        campaign_name: payload.campaign_name ? String(payload.campaign_name).trim() : null,
        internal_ref: payload.internal_ref ? String(payload.internal_ref).trim() : null,
        image_metadata: payload.image_metadata || null,
        created_by: actor.userId ?? null,
        updated_by: actor.userId ?? null,
      });

      const created = await repo.save(banner);

      // Persist many-to-many banner_categories mappings
      const mappedIds = new Set<number>();
      if (created.primary_category_id) mappedIds.add(created.primary_category_id);
      if (created.subcategory_id) mappedIds.add(created.subcategory_id);
      if (Array.isArray(payload.category_ids)) {
        payload.category_ids.forEach((cid: any) => {
          const n = Number(cid);
          if (n > 0) mappedIds.add(n);
        });
      }

      if (mappedIds.size > 0) {
        const mappings = Array.from(mappedIds).map((catId) =>
          mapRepo.create({
            banner_id: created.id,
            category_id: catId,
            is_primary: catId === created.primary_category_id,
          })
        );
        await mapRepo.save(mappings);
      }

      await this.logAudit("CREATE", created.id, actor, {
        title: created.title,
        status: created.status,
        display_platform: created.display_platform,
        redirect_type: created.redirect_type,
        redirect_target_id: created.redirect_target_id,
      }, manager);

      return created;
    });

    BannerCacheService.invalidate("created", savedBanner.id);
    return this.getById(savedBanner.id);
  }

  async update(id: number, payload: any, actor: AuditActor): Promise<Banner> {
    const existing = await this.bannerRepo.findOne({ where: { id } });
    if (!existing) {
      throw Object.assign(new Error("Banner not found."), { statusCode: 404 });
    }

    const primaryCatId =
      payload.primary_category_id !== undefined
        ? payload.primary_category_id
          ? Number(payload.primary_category_id)
          : null
        : existing.primary_category_id;
    const subCatId =
      payload.subcategory_id !== undefined
        ? payload.subcategory_id
          ? Number(payload.subcategory_id)
          : null
        : existing.subcategory_id;
    const redirectType = (payload.redirect_type ?? existing.redirect_type) as BannerRedirectType;
    let redirectTargetId =
      payload.redirect_target_id !== undefined
        ? payload.redirect_target_id
          ? Number(payload.redirect_target_id)
          : null
        : existing.redirect_target_id;
    if (redirectType === BannerRedirectType.CATEGORY && !redirectTargetId && primaryCatId) {
      redirectTargetId = primaryCatId;
    }
    if (redirectType === BannerRedirectType.SUBCATEGORY && !redirectTargetId && subCatId) {
      redirectTargetId = subCatId;
    }
    const redirectUrl =
      payload.redirect_url !== undefined
        ? payload.redirect_url
          ? String(payload.redirect_url).trim()
          : null
        : existing.redirect_url;

    const validation = validateBannerPayload(
      {
        ...existing,
        ...payload,
        redirect_type: redirectType,
        redirect_target_id: redirectTargetId,
        redirect_url: redirectUrl,
        start_date: payload.start_date !== undefined ? payload.start_date : existing.start_date,
        end_date: payload.end_date !== undefined ? payload.end_date : existing.end_date,
      },
      true
    );
    if (!validation.valid) {
      throw Object.assign(new Error(validation.errors.join(" ")), {
        statusCode: 400,
        errors: validation.errors,
      });
    }

    await this.validateReferences({
      primary_category_id: primaryCatId,
      subcategory_id: subCatId,
      category_ids: payload.category_ids,
      redirect_type: redirectType,
      redirect_target_id: redirectTargetId,
      redirect_url: redirectUrl,
    });

    const startDate =
      payload.start_date !== undefined ? parseUtcDate(payload.start_date) : existing.start_date;
    const endDate =
      payload.end_date !== undefined ? parseUtcDate(payload.end_date) : existing.end_date;

    const manuallyDeactivated =
      payload.status === BannerStatus.INACTIVE
        ? true
        : payload.status === BannerStatus.ACTIVE || payload.status === BannerStatus.SCHEDULED
        ? false
        : existing.manually_deactivated;

    const effectiveStatus = resolveEffectiveStatus(
      (payload.status as BannerStatus) ?? existing.status,
      startDate,
      endDate,
      manuallyDeactivated
    );

    await dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(Banner);
      const mapRepo = manager.getRepository(BannerCategory);

      Object.assign(existing, {
        ...(payload.title !== undefined && { title: String(payload.title).trim() }),
        ...(payload.description !== undefined && {
          description: payload.description ? String(payload.description).trim() : null,
        }),
        ...(payload.desktop_image_url !== undefined && {
          desktop_image_url: payload.desktop_image_url || null,
        }),
        ...(payload.mobile_image_url !== undefined && {
          mobile_image_url: payload.mobile_image_url || null,
        }),
        ...(payload.tablet_image_url !== undefined && {
          tablet_image_url: payload.tablet_image_url || null,
        }),
        ...(payload.banner_type !== undefined && { banner_type: payload.banner_type }),
        redirect_type: redirectType,
        redirect_target_id: redirectTargetId,
        redirect_url: redirectUrl,
        primary_category_id: primaryCatId,
        subcategory_id: subCatId,
        ...(payload.display_platform !== undefined && {
          display_platform: payload.display_platform,
        }),
        ...(payload.display_order !== undefined && {
          display_order: Number(payload.display_order),
        }),
        start_date: startDate,
        end_date: endDate,
        status: effectiveStatus,
        manually_deactivated: manuallyDeactivated,
        ...(payload.campaign_name !== undefined && {
          campaign_name: payload.campaign_name ? String(payload.campaign_name).trim() : null,
        }),
        ...(payload.internal_ref !== undefined && {
          internal_ref: payload.internal_ref ? String(payload.internal_ref).trim() : null,
        }),
        ...(payload.image_metadata !== undefined && { image_metadata: payload.image_metadata }),
        updated_by: actor.userId ?? null,
      });

      await repo.save(existing);

      // Refresh category mappings when any category field is included
      if (
        payload.primary_category_id !== undefined ||
        payload.subcategory_id !== undefined ||
        Array.isArray(payload.category_ids)
      ) {
        await mapRepo.delete({ banner_id: id });
        const mappedIds = new Set<number>();
        if (existing.primary_category_id) mappedIds.add(existing.primary_category_id);
        if (existing.subcategory_id) mappedIds.add(existing.subcategory_id);
        if (Array.isArray(payload.category_ids)) {
          payload.category_ids.forEach((cid: any) => {
            const n = Number(cid);
            if (n > 0) mappedIds.add(n);
          });
        }
        if (mappedIds.size > 0) {
          const mappings = Array.from(mappedIds).map((catId) =>
            mapRepo.create({
              banner_id: id,
              category_id: catId,
              is_primary: catId === existing.primary_category_id,
            })
          );
          await mapRepo.save(mappings);
        }
      }

      await this.logAudit("UPDATE", id, actor, { updatedFields: Object.keys(payload) }, manager);
    });

    BannerCacheService.invalidate("updated", id);
    return this.getById(id);
  }

  async setStatus(id: number, targetStatus: BannerStatus, actor: AuditActor): Promise<Banner> {
    const existing = await this.bannerRepo.findOne({ where: { id } });
    if (!existing) {
      throw Object.assign(new Error("Banner not found."), { statusCode: 404 });
    }

    const manuallyDeactivated = targetStatus === BannerStatus.INACTIVE;
    const effective = resolveEffectiveStatus(
      targetStatus,
      existing.start_date,
      existing.end_date,
      manuallyDeactivated
    );

    existing.status = effective;
    existing.manually_deactivated = manuallyDeactivated;
    existing.updated_by = actor.userId ?? null;
    await this.bannerRepo.save(existing);

    await this.logAudit(
      targetStatus === BannerStatus.ACTIVE
        ? "ACTIVATE"
        : targetStatus === BannerStatus.INACTIVE
        ? "DEACTIVATE"
        : "STATUS_CHANGE",
      id,
      actor,
      { requested: targetStatus, effective, manually_deactivated: manuallyDeactivated }
    );

    BannerCacheService.invalidate("status_changed", id);
    return this.getById(id);
  }

  async delete(id: number, actor: AuditActor): Promise<void> {
    const existing = await this.bannerRepo.findOne({ where: { id } });
    if (!existing) {
      throw Object.assign(new Error("Banner not found."), { statusCode: 404 });
    }

    await dataSource.transaction(async (manager) => {
      await manager.getRepository(Banner).remove(existing);
      await this.logAudit("DELETE", id, actor, { title: existing.title }, manager);
    });

    BannerCacheService.invalidate("deleted", id);
  }

  async getById(id: number): Promise<any> {
    const banner = await this.bannerRepo.findOne({
      where: { id },
      relations: {
        primaryCategory: true,
        subcategory: true,
        categoryMappings: { category: true },
      },
    });
    if (!banner) {
      throw Object.assign(new Error("Banner not found."), { statusCode: 404 });
    }
    const meta = await this.resolveDestinationMeta(banner);
    return {
      ...banner,
      ...meta,
      category_ids: (banner.categoryMappings || []).map((m) => m.category_id),
    };
  }

  async listAdmin(filters: BannerQueryFilters) {
    const page = Math.max(1, Number(filters.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(filters.limit) || 20));
    const skip = (page - 1) * limit;

    const qb = this.bannerRepo
      .createQueryBuilder("b")
      .leftJoinAndSelect("b.primaryCategory", "pc")
      .leftJoinAndSelect("b.subcategory", "sc")
      .leftJoinAndSelect("b.categoryMappings", "cm");

    if (filters.search) {
      const q = `%${filters.search.trim().toLowerCase()}%`;
      qb.andWhere(
        "(LOWER(b.title) LIKE :q OR LOWER(COALESCE(b.campaign_name, '')) LIKE :q OR LOWER(COALESCE(b.internal_ref, '')) LIKE :q)",
        { q }
      );
    }

    if (filters.status) {
      qb.andWhere("b.status = :status", { status: filters.status });
    }

    if (filters.platform) {
      qb.andWhere("b.display_platform = :platform", { platform: filters.platform });
    }

    if (filters.banner_type) {
      qb.andWhere("b.banner_type = :bType", { bType: filters.banner_type });
    }

    if (filters.category_id) {
      qb.andWhere(
        "(b.primary_category_id = :catId OR b.subcategory_id = :catId OR cm.category_id = :catId)",
        { catId: Number(filters.category_id) }
      );
    }

    const parsedStartDate = parseUtcDate(filters.start_date);
    if (parsedStartDate) {
      qb.andWhere("b.start_date >= :sDate", { sDate: parsedStartDate });
    }
    const parsedEndDate = parseUtcDate(filters.end_date);
    if (parsedEndDate) {
      qb.andWhere("b.end_date <= :eDate", { eDate: parsedEndDate });
    }

    const sortMap: Record<string, string> = {
      display_order: "b.display_order",
      created_at: "b.created_at",
      updated_at: "b.updated_at",
      title: "b.title",
      start_date: "b.start_date",
      end_date: "b.end_date",
      status: "b.status",
    };
    const sortCol = sortMap[filters.sortBy || "display_order"] || "b.display_order";
    const sortDir = filters.sortOrder === "DESC" ? "DESC" : "ASC";

    qb.orderBy(sortCol, sortDir).addOrderBy("b.created_at", "DESC");
    qb.skip(skip).take(limit);

    const [items, total] = await qb.getManyAndCount();
    const enriched = await Promise.all(
      items.map(async (b) => ({
        ...b,
        ...(await this.resolveDestinationMeta(b)),
        category_ids: (b.categoryMappings || []).map((m) => m.category_id),
      }))
    );

    return {
      items: enriched,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Public API — Strictly Sanitized, Centralized Platform Visibility Rules
  // ---------------------------------------------------------------------------
  async listPublic(platform: "web" | "mobile", categoryId?: number) {
    const now = new Date();
    const qb = this.bannerRepo
      .createQueryBuilder("b")
      .leftJoinAndSelect("b.primaryCategory", "pc")
      .leftJoinAndSelect("b.subcategory", "sc")
      .where("b.status = :status", { status: BannerStatus.ACTIVE })
      .andWhere("b.manually_deactivated = :manual", { manual: false })
      .andWhere("(b.display_platform = :platform OR b.display_platform = :both)", {
        platform,
        both: BannerDisplayPlatform.BOTH,
      })
      .andWhere("(b.start_date IS NULL OR b.start_date <= :now)", { now })
      .andWhere("(b.end_date IS NULL OR b.end_date >= :now)", { now });

    if (categoryId) {
      qb.andWhere(
        `(b.primary_category_id = :catId OR b.subcategory_id = :catId OR EXISTS (
          SELECT 1 FROM banner_categories bc WHERE bc.banner_id = b.id AND bc.category_id = :catId
        ))`,
        { catId: Number(categoryId) }
      );
    }

    qb.orderBy("b.display_order", "ASC").addOrderBy("b.created_at", "DESC");

    const candidates = await qb.getMany();
    const results: any[] = [];

    for (const banner of candidates) {
      if (!this.isBannerVisibleForPlatform(banner, platform, now)) continue;
      const meta = await this.resolveDestinationMeta(banner);
      if (!meta.destination_valid) continue;

      // Return only safe public fields (never expose internal_ref, created_by, etc.)
      results.push({
        id: banner.id,
        title: banner.title,
        description: banner.description,
        desktop_image_url: banner.desktop_image_url,
        mobile_image_url: banner.mobile_image_url,
        tablet_image_url: banner.tablet_image_url,
        image_url:
          platform === "mobile"
            ? banner.mobile_image_url || banner.desktop_image_url
            : banner.desktop_image_url || banner.mobile_image_url,
        banner_type: banner.banner_type,
        redirect_type: banner.redirect_type,
        redirect_target_id: banner.redirect_target_id,
        redirect_url: banner.redirect_url,
        primary_category_id: banner.primary_category_id,
        subcategory_id: banner.subcategory_id,
        category_name: meta.category_name,
        subcategory_name: meta.subcategory_name,
        destination_label: meta.destination_label,
        display_platform: banner.display_platform,
        display_order: banner.display_order,
        campaign_name: banner.campaign_name,
        start_date: banner.start_date,
        end_date: banner.end_date,
        updated_at: banner.updated_at,
      });
    }

    return {
      version: BannerCacheService.getVersion(),
      platform,
      count: results.length,
      items: results,
    };
  }

  async getPublicById(id: number) {
    const banner = await this.bannerRepo.findOne({
      where: { id, status: BannerStatus.ACTIVE, manually_deactivated: false },
      relations: { primaryCategory: true, subcategory: true },
    });
    if (!banner) {
      throw Object.assign(new Error("Banner not found or not currently active."), {
        statusCode: 404,
      });
    }
    const now = new Date();
    if (
      (banner.start_date && now.getTime() < new Date(banner.start_date).getTime()) ||
      (banner.end_date && now.getTime() > new Date(banner.end_date).getTime())
    ) {
      throw Object.assign(new Error("Banner is not currently within its active schedule."), {
        statusCode: 404,
      });
    }

    const meta = await this.resolveDestinationMeta(banner);
    return {
      id: banner.id,
      title: banner.title,
      description: banner.description,
      desktop_image_url: banner.desktop_image_url,
      mobile_image_url: banner.mobile_image_url,
      tablet_image_url: banner.tablet_image_url,
      banner_type: banner.banner_type,
      redirect_type: banner.redirect_type,
      redirect_target_id: banner.redirect_target_id,
      redirect_url: banner.redirect_url,
      primary_category_id: banner.primary_category_id,
      subcategory_id: banner.subcategory_id,
      category_name: meta.category_name,
      subcategory_name: meta.subcategory_name,
      destination_label: meta.destination_label,
      display_platform: banner.display_platform,
      display_order: banner.display_order,
      campaign_name: banner.campaign_name,
      start_date: banner.start_date,
      end_date: banner.end_date,
      updated_at: banner.updated_at,
    };
  }

  // ---------------------------------------------------------------------------
  // Automated Scheduling Transition Evaluator
  // ---------------------------------------------------------------------------
  async syncScheduledBanners(): Promise<{ activated: number; expired: number }> {
    const now = new Date();
    let activated = 0;
    let expired = 0;

    // Publish scheduled banners whose start_date has arrived (unless manually deactivated)
    const toActivate = await this.bannerRepo
      .createQueryBuilder("b")
      .where("b.status = :scheduled", { scheduled: BannerStatus.SCHEDULED })
      .andWhere("b.manually_deactivated = :manual", { manual: false })
      .andWhere("b.start_date IS NOT NULL AND b.start_date <= :now", { now })
      .andWhere("(b.end_date IS NULL OR b.end_date >= :now)", { now })
      .getMany();

    if (toActivate.length > 0) {
      for (const b of toActivate) {
        b.status = BannerStatus.ACTIVE;
      }
      await this.bannerRepo.save(toActivate);
      activated = toActivate.length;
    }

    // Expire active/scheduled banners whose end_date has passed
    const toExpire = await this.bannerRepo
      .createQueryBuilder("b")
      .where("b.status IN (:...statuses)", {
        statuses: [BannerStatus.ACTIVE, BannerStatus.SCHEDULED],
      })
      .andWhere("b.end_date IS NOT NULL AND b.end_date < :now", { now })
      .getMany();

    if (toExpire.length > 0) {
      for (const b of toExpire) {
        b.status = BannerStatus.EXPIRED;
      }
      await this.bannerRepo.save(toExpire);
      expired = toExpire.length;
    }

    if (activated > 0 || expired > 0) {
      BannerCacheService.invalidate("scheduler_sync");
      console.log(`[BannerScheduler] Sync complete: activated=${activated}, expired=${expired}`);
    }

    return { activated, expired };
  }

  // ---------------------------------------------------------------------------
  // Banner Settings & Audit Logs
  // ---------------------------------------------------------------------------
  async getSettings(): Promise<Record<string, string>> {
    const defaults: Record<string, string> = {
      max_upload_mb: String(process.env.BANNER_MAX_UPLOAD_MB || 5),
      autoplay_interval_ms: "4500",
      impression_threshold_pct: "50",
      cache_ttl_seconds: "60",
      allowed_formats: "jpeg,jpg,png,webp,avif",
    };

    const rows = await this.settingRepo.find();
    for (const r of rows) {
      defaults[r.key] = r.value;
    }
    return defaults;
  }

  async updateSettings(
    settings: Record<string, any>,
    actor: AuditActor
  ): Promise<Record<string, string>> {
    const allowedKeys = new Set([
      "max_upload_mb",
      "autoplay_interval_ms",
      "impression_threshold_pct",
      "cache_ttl_seconds",
      "allowed_formats",
    ]);

    for (const [key, value] of Object.entries(settings || {})) {
      if (!allowedKeys.has(key)) continue;
      let existing = await this.settingRepo.findOne({ where: { key } });
      if (existing) {
        existing.value = String(value);
        existing.updated_by = actor.userId ?? null;
        await this.settingRepo.save(existing);
      } else {
        await this.settingRepo.save(
          this.settingRepo.create({
            key,
            value: String(value),
            updated_by: actor.userId ?? null,
          })
        );
      }
    }

    await this.logAudit("UPDATE_SETTINGS", null, actor, settings);
    BannerCacheService.invalidate("settings_updated");
    return this.getSettings();
  }

  async getAuditLogs(limit: number = 50, bannerId?: number) {
    const qb = this.auditRepo.createQueryBuilder("a").orderBy("a.created_at", "DESC").take(limit);
    if (bannerId) {
      qb.where("a.banner_id = :bannerId", { bannerId });
    }
    return qb.getMany();
  }
}

export const bannerService = new BannerService();
