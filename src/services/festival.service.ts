import dataSource from "../config/database";
import { Festival, FestivalOccurrence, FestivalTheme, FestivalSource } from "../entities/festival.entity";
import { redisClient } from "../config/redis";
import { invalidateApiCache } from "../middleware/redisCache";

// ============================================================================
// TAMIL NADU & KERALA CULTURAL STATES REGISTRY (100% Tamil)
// ============================================================================
export const TN_KL_STATES_REGISTRY = [
  { code: "ALL", name: "தமிழ்நாடு & கேரளம் (அனைத்தும்)", region: "தென்னிந்தியா" },
  { code: "TN", name: "தமிழ்நாடு பண்பாடு", region: "தமிழ்நாடு" },
  { code: "KL", name: "கேரளப் பண்பாடு", region: "கேரளம்" }
];

const SUPPORTED_TN_KL_STATES = new Set(["ALL", "TN", "KL"]);

export interface DynamicFestivalOccurrenceInput {
  calendar_year: number;
  gregorian_date: string;
  tithi_name?: string;
  panchang_details?: string;
  is_gazetted_holiday?: boolean;
  is_restricted_holiday?: boolean;
  regional_holiday_states?: string[];
  applicable_states?: string[];
  source_reference?: string;
  notes?: string;
}

export interface DynamicFestivalInput {
  slug: string;
  name: string;
  native_name?: string;
  category: string;
  description?: string;
  significance?: string;
  greeting_title: string;
  greeting_message?: string;
  default_priority?: number;
  is_active?: boolean;
  theme?: {
    theme_name?: string;
    animation_type?: string;
    primary_color?: string;
    secondary_color?: string;
    accent_color?: string;
    background_gradient?: string;
    badge_text?: string;
    badge_icon?: string;
    illustration_preset?: string;
    particle_config?: any;
  };
  occurrences?: DynamicFestivalOccurrenceInput[];
}

export class FestivalService {
  private static readonly CACHE_TTL_SECONDS = 300; // 5 minutes
  private static localMemoryCache: Map<string, { data: any; expiry: number }> = new Map();

  /**
   * Return the current date formatted as 'YYYY-MM-DD' strictly in Indian Standard Time (Asia/Kolkata).
   */
  public static getCurrentISTDate(): string {
    const formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    });
    return formatter.format(new Date()); // Outputs YYYY-MM-DD
  }

  /**
   * Normalize date column values consistently across MySQL (string | Date) and PostgreSQL (string).
   */
  private static normalizeDateStr(val: string | Date): string {
    if (val instanceof Date) {
      return new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Kolkata",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }).format(val);
    }
    return String(val || "").slice(0, 10);
  }

  private static safeParseStringArray(raw: any, fallback: string[]): string[] {
    if (Array.isArray(raw)) return raw.map(s => String(s).toUpperCase());
    if (typeof raw === "string") {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.map(s => String(s).toUpperCase());
      } catch {
        return fallback;
      }
    }
    return fallback;
  }

  private static isStateApplicableToTNKL(states: string[], requestedState: string): boolean {
    const reqState = (requestedState || "ALL").toUpperCase();
    if (reqState === "ALL") {
      return states.some(s => SUPPORTED_TN_KL_STATES.has(s));
    }
    if (reqState === "TN" || reqState === "KL") {
      return states.includes("ALL") || states.includes(reqState);
    }
    return states.includes("ALL") || states.includes(reqState);
  }

  /**
   * Return the full IST time string and date object.
   */
  public static getISTTimeInfo(): { dateStr: string; timeStr: string; timestamp: string } {
    const now = new Date();
    const dateStr = this.getCurrentISTDate();
    const timeStr = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false
    }).format(now);

    return {
      dateStr,
      timeStr: `${timeStr} IST`,
      timestamp: now.toISOString()
    };
  }

  /**
   * Clear all festival-related caches (Redis + In-memory + API cache).
   */
  public static async clearCache(): Promise<void> {
    this.localMemoryCache.clear();
    invalidateApiCache("festivals");
    try {
      if (redisClient?.isReady) {
        const keys = await redisClient.keys("festival:*");
        if (keys && keys.length > 0) {
          await redisClient.del(keys);
        }
        const apiKeys = await redisClient.keys("cache:*festivals*");
        if (apiKeys && apiKeys.length > 0) {
          await redisClient.del(apiKeys);
        }
      }
    } catch (err) {
      console.warn("[FestivalService] Redis clearCache error:", err);
    }
  }

  private static async getCached<T>(key: string): Promise<T | null> {
    const mem = this.localMemoryCache.get(key);
    if (mem && mem.expiry > Date.now()) {
      return mem.data as T;
    }

    try {
      if (redisClient?.isReady) {
        const val = await redisClient.get(key);
        if (val) {
          const parsed = JSON.parse(val);
          this.localMemoryCache.set(key, { data: parsed, expiry: Date.now() + 60_000 });
          return parsed as T;
        }
      }
    } catch {
      // Fallback gracefully
    }

    return null;
  }

  private static async setCached(key: string, data: any, ttlSec: number = this.CACHE_TTL_SECONDS): Promise<void> {
    this.localMemoryCache.set(key, { data, expiry: Date.now() + (ttlSec * 1000) });
    try {
      if (redisClient?.isReady) {
        await (redisClient as any).set(key, JSON.stringify(data), { EX: ttlSec });
      }
    } catch {
      // Ignore Redis errors
    }
  }

  /**
   * Dynamically create or update a single festival, its theme, and its occurrences in the DB.
   * No static seed files are used — accepts runtime admin payload only.
   */
  public static async upsertFestival(festDef: DynamicFestivalInput): Promise<{ festival: Festival; occurrencesUpserted: number }> {
    const festRepo = dataSource.getRepository(Festival);
    const occRepo = dataSource.getRepository(FestivalOccurrence);
    const themeRepo = dataSource.getRepository(FestivalTheme);
    const sourceRepo = dataSource.getRepository(FestivalSource);

    // Ensure source entry exists
    const defaultProvider = "தமிழ்நாடு & கேரளா அரசு / பஞ்சாங்க நாட்காட்டி";
    let defaultSource = await sourceRepo.findOne({ where: { provider_name: defaultProvider } });
    if (!defaultSource) {
      defaultSource = sourceRepo.create({
        provider_name: defaultProvider,
        source_url: "https://www.tn.gov.in/holiday_list",
        verified_by: "SVK நிர்வாகம்",
        license_info: "தமிழ்நாடு மற்றும் கேரளா அரசு விடுமுறை & பஞ்சாங்கத் தரவுகள்"
      });
      await sourceRepo.save(defaultSource);
    }

    let festival = await festRepo.findOne({ where: { slug: festDef.slug } });
    const normalizedCategory = String(festDef.category || "REGIONAL").toUpperCase();

    if (!festival) {
      festival = festRepo.create({
        slug: festDef.slug,
        name: festDef.name,
        native_name: festDef.native_name ?? festDef.name,
        category: normalizedCategory,
        description: festDef.description,
        significance: festDef.significance,
        greeting_title: festDef.greeting_title,
        greeting_message: festDef.greeting_message,
        default_priority: festDef.default_priority ?? 90,
        is_active: festDef.is_active !== undefined ? Boolean(festDef.is_active) : true
      });
    } else {
      festival.name = festDef.name;
      if (festDef.native_name !== undefined) festival.native_name = festDef.native_name;
      festival.category = normalizedCategory;
      if (festDef.description !== undefined) festival.description = festDef.description;
      if (festDef.significance !== undefined) festival.significance = festDef.significance;
      festival.greeting_title = festDef.greeting_title;
      if (festDef.greeting_message !== undefined) festival.greeting_message = festDef.greeting_message;
      if (festDef.default_priority !== undefined) festival.default_priority = festDef.default_priority;
      if (festDef.is_active !== undefined) festival.is_active = Boolean(festDef.is_active);
    }
    await festRepo.save(festival);

    // Theme upsert
    if (festDef.theme) {
      let theme = await themeRepo.findOne({ where: { festival_id: festival.id } });
      if (!theme) {
        theme = themeRepo.create({
          festival_id: festival.id,
          theme_name: festDef.theme.theme_name || "tn_temple_gold",
          animation_type: festDef.theme.animation_type || "tn_cultural",
          primary_color: festDef.theme.primary_color || "#DC2626",
          secondary_color: festDef.theme.secondary_color || "#FDE047",
          accent_color: festDef.theme.accent_color || "#1A0505",
          background_gradient: festDef.theme.background_gradient,
          badge_text: festDef.theme.badge_text || "இன்றைய திருவிழா",
          badge_icon: festDef.theme.badge_icon || "sparkles",
          illustration_preset: festDef.theme.illustration_preset || "tn_kolam",
          particle_config: festDef.theme.particle_config ? JSON.stringify(festDef.theme.particle_config) : undefined
        });
      } else {
        if (festDef.theme.theme_name) theme.theme_name = festDef.theme.theme_name;
        if (festDef.theme.animation_type) theme.animation_type = festDef.theme.animation_type;
        if (festDef.theme.primary_color) theme.primary_color = festDef.theme.primary_color;
        if (festDef.theme.secondary_color) theme.secondary_color = festDef.theme.secondary_color;
        if (festDef.theme.accent_color) theme.accent_color = festDef.theme.accent_color;
        if (festDef.theme.background_gradient !== undefined) theme.background_gradient = festDef.theme.background_gradient;
        if (festDef.theme.badge_text) theme.badge_text = festDef.theme.badge_text;
        if (festDef.theme.badge_icon) theme.badge_icon = festDef.theme.badge_icon;
        if (festDef.theme.illustration_preset) theme.illustration_preset = festDef.theme.illustration_preset;
        if (festDef.theme.particle_config !== undefined) {
          theme.particle_config = festDef.theme.particle_config ? JSON.stringify(festDef.theme.particle_config) : undefined;
        }
      }
      await themeRepo.save(theme);
    }

    // Occurrences upsert (deduplicated by festival_id + calendar_year + gregorian_date)
    let occurrencesUpserted = 0;
    for (const occDef of festDef.occurrences || []) {
      const dateStr = this.normalizeDateStr(occDef.gregorian_date);
      let occ = await occRepo.findOne({
        where: {
          festival_id: festival.id,
          calendar_year: occDef.calendar_year,
          gregorian_date: dateStr
        }
      });

      const regionalStatesJson = JSON.stringify(occDef.regional_holiday_states || ["TN", "KL"]);
      const applicableStatesJson = JSON.stringify(occDef.applicable_states || ["TN", "KL"]);

      if (!occ) {
        occ = occRepo.create({
          festival_id: festival.id,
          calendar_year: occDef.calendar_year,
          gregorian_date: dateStr,
          tithi_name: occDef.tithi_name,
          panchang_details: occDef.panchang_details,
          is_gazetted_holiday: Boolean(occDef.is_gazetted_holiday),
          is_restricted_holiday: Boolean(occDef.is_restricted_holiday),
          regional_holiday_states: regionalStatesJson,
          applicable_states: applicableStatesJson,
          source_reference: occDef.source_reference || defaultProvider,
          is_verified: true,
          notes: occDef.notes
        });
      } else {
        if (occDef.tithi_name !== undefined) occ.tithi_name = occDef.tithi_name;
        if (occDef.panchang_details !== undefined) occ.panchang_details = occDef.panchang_details;
        if (occDef.is_gazetted_holiday !== undefined) occ.is_gazetted_holiday = Boolean(occDef.is_gazetted_holiday);
        if (occDef.is_restricted_holiday !== undefined) occ.is_restricted_holiday = Boolean(occDef.is_restricted_holiday);
        occ.regional_holiday_states = regionalStatesJson;
        occ.applicable_states = applicableStatesJson;
        occ.source_reference = occDef.source_reference || occ.source_reference || defaultProvider;
        occ.is_verified = true;
        if (occDef.notes !== undefined) occ.notes = occDef.notes;
      }
      await occRepo.save(occ);
      occurrencesUpserted++;
    }

    await this.clearCache();
    return { festival, occurrencesUpserted };
  }

  /**
   * Dynamically sync/upsert a batch of festivals passed via Admin API payload.
   * Zero static catalog files exist on disk — 100% database-driven.
   */
  public static async upsertFestivalCatalog(festivalsPayload: DynamicFestivalInput[]): Promise<{ festivalsCount: number; occurrencesCount: number }> {
    let totalFestivals = 0;
    let totalOccurrences = 0;

    for (const festDef of festivalsPayload) {
      const { occurrencesUpserted } = await this.upsertFestival(festDef);
      totalFestivals++;
      totalOccurrences += occurrencesUpserted;
    }

    await this.clearCache();
    return { festivalsCount: totalFestivals, occurrencesCount: totalOccurrences };
  }

  /**
   * Get today's active TN/KL festival(s) in Indian Standard Time (Asia/Kolkata).
   * All data is fetched 100% dynamically from the database — no static files used.
   * Optional state code filters TN or KL holidays (e.g. "TN", "KL", default "ALL").
   * Optional dateOverride (format: YYYY-MM-DD) enables demo / preview mode for any festival date.
   */
  public static async getTodayFestival(state: string = "ALL", dateOverride?: string): Promise<any> {
    const normalizedState = (state || "ALL").toUpperCase();
    const todayIST = (dateOverride && /^\d{4}-\d{2}-\d{2}$/.test(dateOverride))
      ? dateOverride
      : this.getCurrentISTDate();

    const cacheKey = `festival:today:${todayIST}:${normalizedState}`;
    const cached = await this.getCached<any>(cacheKey);
    if (cached) return cached;

    const occRepo = dataSource.getRepository(FestivalOccurrence);

    const occurrences = await occRepo
      .createQueryBuilder("occ")
      .innerJoinAndSelect("occ.festival", "fest")
      .leftJoinAndSelect("fest.theme", "theme")
      .where("occ.gregorian_date = :today", { today: todayIST })
      .andWhere("fest.is_active = :isActive", { isActive: true })
      .getMany();

    // Filter strictly by TN & KL regional applicability
    const applicableOccurrences = occurrences.filter((occ) => {
      const states = this.safeParseStringArray(occ.applicable_states, ["ALL"]);
      return this.isStateApplicableToTNKL(states, normalizedState);
    });

    // Sort by default_priority descending
    applicableOccurrences.sort((a, b) => (b.festival?.default_priority || 0) - (a.festival?.default_priority || 0));

    // Fetch upcoming TN/KL festivals
    const upcoming = await this.getUpcomingFestivals(6, normalizedState, todayIST);

    let result: any = null;

    if (applicableOccurrences.length > 0) {
      const primaryOcc = applicableOccurrences[0];
      const primaryFest = primaryOcc.festival;
      const primaryTheme = primaryFest?.theme;

      let isHolidayForState = primaryOcc.is_gazetted_holiday;
      const holidayStates = this.safeParseStringArray(primaryOcc.regional_holiday_states, []);
      if (
        holidayStates.includes("ALL") ||
        (normalizedState === "ALL" && (holidayStates.includes("TN") || holidayStates.includes("KL"))) ||
        holidayStates.includes(normalizedState)
      ) {
        isHolidayForState = true;
      }

      const defaultTheme = {
        theme_name: "tn_temple_gold",
        animation_type: "tn_cultural",
        primary_color: "#DC2626",
        secondary_color: "#FDE047",
        accent_color: "#1A0505",
        background_gradient: "linear-gradient(135deg, rgba(220, 38, 38, 0.25) 0%, rgba(26, 5, 5, 0.96) 50%, rgba(245, 158, 11, 0.2) 100%)",
        badge_text: "இன்றைய திருவிழா",
        badge_icon: "sparkles",
        illustration_preset: "tn_kolam"
      };

      result = {
        has_festival: true,
        ist_date: todayIST,
        server_time: this.getISTTimeInfo().timeStr,
        state_filter: normalizedState,
        festival: {
          id: primaryFest.id,
          slug: primaryFest.slug,
          name: primaryFest.name,
          native_name: primaryFest.native_name,
          category: String(primaryFest.category || "REGIONAL").toUpperCase(),
          description: primaryFest.description,
          significance: primaryFest.significance,
          greeting_title: primaryFest.greeting_title,
          greeting_message: primaryFest.greeting_message,
          default_priority: primaryFest.default_priority,
          tithi_name: primaryOcc.tithi_name,
          panchang_details: primaryOcc.panchang_details,
          is_gazetted_holiday: Boolean(primaryOcc.is_gazetted_holiday),
          is_restricted_holiday: Boolean(primaryOcc.is_restricted_holiday),
          is_holiday_for_state: Boolean(isHolidayForState),
          source_reference: primaryOcc.source_reference,
          theme: primaryTheme || defaultTheme
        },
        all_festivals_today: applicableOccurrences.map((occ) => ({
          id: occ.festival.id,
          slug: occ.festival.slug,
          name: occ.festival.name,
          native_name: occ.festival.native_name,
          category: String(occ.festival.category || "REGIONAL").toUpperCase(),
          description: occ.festival.description,
          significance: occ.festival.significance,
          greeting_title: occ.festival.greeting_title,
          greeting_message: occ.festival.greeting_message,
          default_priority: occ.festival.default_priority,
          tithi_name: occ.tithi_name,
          is_gazetted_holiday: Boolean(occ.is_gazetted_holiday),
          is_restricted_holiday: Boolean(occ.is_restricted_holiday),
          theme: occ.festival.theme || defaultTheme
        })),
        next_festival: upcoming.length > 0 ? upcoming[0] : null,
        upcoming_festivals: upcoming
      };
    } else {
      result = {
        has_festival: false,
        ist_date: todayIST,
        server_time: this.getISTTimeInfo().timeStr,
        state_filter: normalizedState,
        festival: null,
        all_festivals_today: [],
        next_festival: upcoming.length > 0 ? upcoming[0] : null,
        upcoming_festivals: upcoming
      };
    }

    await this.setCached(cacheKey, result, 120);
    return result;
  }

  /**
   * Get upcoming TN/KL festivals occurring after a reference date in IST.
   * Fully dynamic — queries the database only.
   */
  public static async getUpcomingFestivals(
    limit: number = 6,
    state: string = "ALL",
    fromDate?: string
  ): Promise<any[]> {
    const normalizedState = (state || "ALL").toUpperCase();
    const baseDate = (fromDate && /^\d{4}-\d{2}-\d{2}$/.test(fromDate))
      ? fromDate
      : this.getCurrentISTDate();
    const cacheKey = `festival:upcoming:${baseDate}:${normalizedState}:${limit}`;
    const cached = await this.getCached<any[]>(cacheKey);
    if (cached) return cached;

    const occRepo = dataSource.getRepository(FestivalOccurrence);

    const occurrences = await occRepo
      .createQueryBuilder("occ")
      .innerJoinAndSelect("occ.festival", "fest")
      .leftJoinAndSelect("fest.theme", "theme")
      .where("occ.gregorian_date > :baseDate", { baseDate })
      .andWhere("fest.is_active = :isActive", { isActive: true })
      .orderBy("occ.gregorian_date", "ASC")
      .addOrderBy("fest.default_priority", "DESC")
      .take(Math.max(limit * 4, 24))
      .getMany();

    const filtered: any[] = [];
    const seenFestivals = new Set<number>();
    const baseDateTime = new Date(`${baseDate}T00:00:00+05:30`).getTime();

    for (const occ of occurrences) {
      if (seenFestivals.has(occ.festival.id)) continue;

      const states = this.safeParseStringArray(occ.applicable_states, ["ALL"]);
      if (this.isStateApplicableToTNKL(states, normalizedState)) {
        seenFestivals.add(occ.festival.id);
        const occDateStr = this.normalizeDateStr(occ.gregorian_date);
        const occDateTime = new Date(`${occDateStr}T00:00:00+05:30`).getTime();
        const diffDays = Math.max(1, Math.ceil((occDateTime - baseDateTime) / (1000 * 60 * 60 * 24)));

        filtered.push({
          id: occ.festival.id,
          slug: occ.festival.slug,
          name: occ.festival.name,
          native_name: occ.festival.native_name,
          category: String(occ.festival.category || "REGIONAL").toUpperCase(),
          description: occ.festival.description,
          significance: occ.festival.significance,
          greeting_title: occ.festival.greeting_title,
          greeting_message: occ.festival.greeting_message,
          default_priority: occ.festival.default_priority,
          gregorian_date: occDateStr,
          tithi_name: occ.tithi_name,
          days_away: diffDays,
          relative_text: diffDays === 1 ? "நாளை" : `${diffDays} நாட்களில்`,
          is_gazetted_holiday: Boolean(occ.is_gazetted_holiday),
          is_restricted_holiday: Boolean(occ.is_restricted_holiday),
          theme: occ.festival.theme
        });

        if (filtered.length >= limit) break;
      }
    }

    await this.setCached(cacheKey, filtered, 180);
    return filtered;
  }

  /**
   * Get full annual TN/KL cultural & holiday calendar with search, category, and state filtering.
   * Fully dynamic — queries the database only.
   */
  public static async getCalendar(
    year: number,
    state: string = "ALL",
    category?: string,
    isHolidayOnly?: boolean
  ): Promise<any[]> {
    const normalizedState = (state || "ALL").toUpperCase();
    const normalizedCategory = category ? String(category).toUpperCase() : undefined;
    const cacheKey = `festival:calendar:${year}:${normalizedState}:${normalizedCategory || "ALL"}:${isHolidayOnly ? "1" : "0"}`;
    const cached = await this.getCached<any[]>(cacheKey);
    if (cached) return cached;

    const occRepo = dataSource.getRepository(FestivalOccurrence);
    let qb = occRepo
      .createQueryBuilder("occ")
      .innerJoinAndSelect("occ.festival", "fest")
      .leftJoinAndSelect("fest.theme", "theme")
      .where("occ.calendar_year = :year", { year })
      .andWhere("fest.is_active = :isActive", { isActive: true })
      .orderBy("occ.gregorian_date", "ASC")
      .addOrderBy("fest.default_priority", "DESC");

    if (normalizedCategory && normalizedCategory !== "ALL") {
      qb = qb.andWhere("UPPER(fest.category) = :category", { category: normalizedCategory });
    }

    if (isHolidayOnly) {
      qb = qb.andWhere("(occ.is_gazetted_holiday = :gTrue OR occ.is_restricted_holiday = :rTrue)", {
        gTrue: true,
        rTrue: true
      });
    }

    const occurrences = await qb.getMany();
    const seenOccKeys = new Set<string>();

    const result = occurrences
      .filter((occ) => {
        const states = this.safeParseStringArray(occ.applicable_states, ["ALL"]);
        if (!this.isStateApplicableToTNKL(states, normalizedState)) return false;

        // Guard against any legacy duplicate rows
        const dateStr = this.normalizeDateStr(occ.gregorian_date);
        const dedupKey = `${occ.festival.id}_${dateStr}`;
        if (seenOccKeys.has(dedupKey)) return false;
        seenOccKeys.add(dedupKey);
        return true;
      })
      .map((occ) => ({
        occurrence_id: occ.id,
        festival_id: occ.festival.id,
        slug: occ.festival.slug,
        name: occ.festival.name,
        native_name: occ.festival.native_name,
        category: String(occ.festival.category || "REGIONAL").toUpperCase(),
        description: occ.festival.description,
        significance: occ.festival.significance,
        greeting_title: occ.festival.greeting_title,
        greeting_message: occ.festival.greeting_message,
        default_priority: occ.festival.default_priority,
        calendar_year: occ.calendar_year,
        gregorian_date: this.normalizeDateStr(occ.gregorian_date),
        tithi_name: occ.tithi_name,
        panchang_details: occ.panchang_details,
        is_gazetted_holiday: Boolean(occ.is_gazetted_holiday),
        is_restricted_holiday: Boolean(occ.is_restricted_holiday),
        regional_holiday_states: this.safeParseStringArray(occ.regional_holiday_states, []),
        applicable_states: this.safeParseStringArray(occ.applicable_states, ["ALL"]),
        source_reference: occ.source_reference,
        is_verified: Boolean(occ.is_verified),
        theme: occ.festival.theme
      }));

    await this.setCached(cacheKey, result, 300);
    return result;
  }

  /**
   * Get Tamil Nadu & Kerala cultural states registry.
   */
  public static getStatesRegistry() {
    return TN_KL_STATES_REGISTRY;
  }
}
