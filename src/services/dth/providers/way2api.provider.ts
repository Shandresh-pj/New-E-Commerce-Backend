import { DTH_OPERATOR_MAP, DthOperatorId } from "../dth.constants";
import {
  DthErrorCode,
  DthProviderCapabilities,
  fetchJsonWithTimeout,
  IDthProviderAdapter,
  normalizeOperatorToken,
  ProviderChannelResult,
  ProviderDetectionResult,
  ProviderHistoryResult,
  ProviderPlanItem,
  ProviderPlansResult,
  ProviderRechargeResult,
  ProviderSignalResult,
  ProviderSubscriberDetails,
  ProviderTxStatusResult,
  SafeFetchResult,
} from "./dth-provider.interface";

/**
 * Official Way2API DTH Advance Information operator identifiers:
 * https://www.way2api.com/page/service/dth-advance-information
 * Aliases supported by Way2API: tata_sky -> tata_play, d2h -> videocon_d2h.
 */
const WAY2API_OPERATORS: Record<DthOperatorId, string> = {
  tataplay: "tata_play",
  airtel: "airtel_dth",
  dishtv: "dish_tv",
  d2h: "videocon_d2h",
  sundirect: "sun_direct",
};

// Safe in-memory provider telemetry (no API keys, no subscriber PII).
let lastSuccessfulRequestAt: string | null = null;
let lastErrorAt: string | null = null;
let lastErrorCode: DthErrorCode | null = null;
let lastErrorMessage: string | null = null;

export function getWay2ApiTelemetry() {
  return {
    lastSuccessfulRequestAt,
    lastErrorAt,
    lastErrorCode,
    lastErrorMessage,
  };
}

function recordSuccess(iso: string) {
  lastSuccessfulRequestAt = iso;
}

function recordFailure(iso: string, code: DthErrorCode, msg: string) {
  lastErrorAt = iso;
  lastErrorCode = code;
  lastErrorMessage = msg;
}

function cleanText(val: any): string | null {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  if (!s || s.toUpperCase() === "N/A" || s.toUpperCase() === "NA" || s === "-") return null;
  return s;
}

function pickFirstText(obj: any, keys: string[]): string | null {
  if (!obj || typeof obj !== "object") return null;
  for (const key of keys) {
    const val = cleanText(obj[key]);
    if (val !== null) return val;
  }
  return null;
}

function isLikelyPhoneNumber(val: string | null): boolean {
  if (!val) return false;
  const digits = val.replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 12 && /^[0-9+\-\s]+$/.test(val);
}

function parseNumberOrNull(val: any): number | null {
  const s = cleanText(val);
  if (s === null) return null;
  const n = Number(s.replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : null;
}

/**
 * Do NOT assume numeric status "1" means Active without provider confirmation.
 * Preserve raw accountStatus verbatim and only map explicit textual labels.
 */
function mapWay2ApiBoxStatus(raw?: string | null): "Active" | "Low Balance" | "Suspended" | "Unknown" {
  const s = cleanText(raw);
  if (!s) return "Unknown";
  const lower = s.toLowerCase();
  if (
    lower.includes("deactive") ||
    lower.includes("suspend") ||
    lower.includes("expired") ||
    lower.includes("inactive") ||
    lower.includes("off")
  ) {
    return "Suspended";
  }
  if (lower.includes("low")) return "Low Balance";
  if (lower === "active" || lower.includes("active")) return "Active";
  return "Unknown";
}

function classifyWay2ApiError(
  res: SafeFetchResult<any>,
  message: string
): { errorCode: DthErrorCode; retryable: boolean } {
  if (res.timedOut) return { errorCode: "PROVIDER_TIMEOUT", retryable: true };
  if (res.rateLimited || res.status === 429) {
    return { errorCode: "PROVIDER_RATE_LIMITED", retryable: false };
  }
  if (res.authFailed || res.status === 401 || res.status === 403) {
    return { errorCode: "PROVIDER_AUTH_FAILED", retryable: false };
  }
  if (res.status === 400) {
    return { errorCode: "INVALID_SUBSCRIBER", retryable: false };
  }
  if (res.status >= 500) {
    return { errorCode: "PROVIDER_UNAVAILABLE", retryable: true };
  }

  const lower = String(message || "").toLowerCase();
  if (
    lower.includes("invalid api key") ||
    lower.includes("missing api key") ||
    lower.includes("unauthorized") ||
    lower.includes("forbidden") ||
    lower.includes("authentication")
  ) {
    return { errorCode: "PROVIDER_AUTH_FAILED", retryable: false };
  }
  if (lower.includes("limit exceeded") || lower.includes("quota") || lower.includes("rate limit")) {
    return { errorCode: "PROVIDER_RATE_LIMITED", retryable: false };
  }
  if (lower.includes("not found") || lower.includes("no record") || lower.includes("no data")) {
    return { errorCode: "SUBSCRIBER_NOT_FOUND", retryable: false };
  }
  if (
    lower.includes("invalid subscriber") ||
    lower.includes("invalid dth") ||
    lower.includes("invalid number") ||
    lower.includes("invalid operator")
  ) {
    return { errorCode: "INVALID_SUBSCRIBER", retryable: false };
  }
  if (!res.ok) return { errorCode: "PROVIDER_UNAVAILABLE", retryable: true };
  return { errorCode: "PROVIDER_INVALID_RESPONSE", retryable: false };
}

function emptyFailure(
  digits: string,
  operatorId: DthOperatorId,
  fetchedAt: string,
  errorCode: DthErrorCode,
  retryable: boolean,
  message: string
): ProviderSubscriberDetails {
  recordFailure(fetchedAt, errorCode, message);
  return {
    subscriberId: digits,
    operatorId,
    providerCustomerId: null,
    providerOrderId: null,
    customerName: null,
    mobileMasked: null,
    address: null,
    city: null,
    district: null,
    state: null,
    pinCode: null,
    vcNumber: null,
    stbModel: null,
    accountStatus: null,
    boxStatus: "Unknown",
    signalQuality: null,
    balance: null,
    validUntil: null,
    switchOffDate: null,
    monthlyBurn: null,
    activePackName: null,
    addonCount: null,
    channelCount: null,
    lastRechargeDate: null,
    lastRechargeAmount: null,
    recommendedAmount: null,
    rawFieldsPresent: [],
    source: "unavailable",
    providerId: "way2api",
    isSimulated: false,
    fetchedAt,
    message,
    errorCode,
    retryable,
  };
}

export class Way2ApiProvider implements IDthProviderAdapter {
  readonly providerId = "way2api" as const;
  readonly displayName = "Way2API DTH Advance Information";
  readonly isLive = true;
  readonly capabilities: DthProviderCapabilities = {
    detectOperator: true,
    lookupSubscriber: true,
    getSubscription: false,
    getPlans: true,
    getChannels: false,
    getLastRecharge: true,
    getTransactionHistory: false,
    executeRecharge: false,
    checkTransactionStatus: false,
    refreshSignal: false,
    supportedRefreshTypes: [],
    refreshStatusTracking: false,
  };

  private get baseUrl(): string {
    return (process.env.WAY2API_BASE_URL || "https://app.way2api.com").replace(/\/+$/, "");
  }

  private get headers(): Record<string, string> {
    const key = String(process.env.WAY2API_API_KEY || "").trim();
    return {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    };
  }

  async detectOperator(subscriberId: string): Promise<ProviderDetectionResult> {
    const fetchedAt = new Date().toISOString();
    const digits = subscriberId.replace(/\D/g, "");
    // Single request — no automatic retry to conserve trial quota.
    const res = await fetchJsonWithTimeout(
      `${this.baseUrl}/api/v1/dth/operator-check`,
      {
        method: "POST",
        headers: this.headers,
        body: JSON.stringify({ dth_number: digits }),
      },
      { retryable: false }
    );

    if (!res.ok || !res.data || res.data.status === "FAILED" || res.data.success === false) {
      const msg = res.data?.message || res.error || "Operator detection failed on Way2API.";
      const classified = classifyWay2ApiError(res, msg);
      recordFailure(fetchedAt, classified.errorCode, msg);
      return {
        supported: true,
        operatorId: null,
        operatorName: null,
        source: "unavailable",
        providerId: this.providerId,
        fetchedAt,
        message: msg,
        ...classified,
      };
    }

    const result = res.data?.data?.result ?? res.data?.data ?? res.data;
    const rawOp = String(result?.operator || result?.operator_name || result?.dth_operator || "");
    const opId = normalizeOperatorToken(rawOp);

    if (opId) recordSuccess(fetchedAt);
    return {
      supported: true,
      operatorId: opId,
      operatorName: opId ? DTH_OPERATOR_MAP[opId].name : rawOp || null,
      rawOperator: rawOp || null,
      source: opId ? "live" : "unavailable",
      providerId: this.providerId,
      fetchedAt,
      message: opId ? undefined : "Operator returned by Way2API is not in the supported list.",
    };
  }

  async lookupSubscriber(
    subscriberId: string,
    operatorId?: DthOperatorId
  ): Promise<ProviderSubscriberDetails | null> {
    const fetchedAt = new Date().toISOString();
    const digits = subscriberId.replace(/\D/g, "");
    let resolvedOp: DthOperatorId | null = operatorId || null;

    // Only call operator-check when caller explicitly chose auto-detect (never as a mandatory extra call).
    if (!resolvedOp) {
      const detected = await this.detectOperator(digits);
      if (!detected.operatorId) return null;
      resolvedOp = detected.operatorId;
    }

    // Official Way2API DTH Advance Information endpoint — NO automatic retries (protects 500 trial quota).
    const res = await fetchJsonWithTimeout(
      `${this.baseUrl}/api/v1/dth/info`,
      {
        method: "POST",
        headers: this.headers,
        body: JSON.stringify({
          dth_number: digits,
          operator: WAY2API_OPERATORS[resolvedOp],
        }),
      },
      { retryable: false }
    );

    // Safe response diagnostic log — NEVER logs Authorization header or WAY2API_API_KEY.
    console.log("[Way2API] Lookup response:", {
      httpStatus: res.status,
      ok: res.ok,
      success: res.data?.success ?? null,
      status: res.data?.status ?? null,
      orderId: res.data?.data?.order_id ?? null,
      operatorRequested: WAY2API_OPERATORS[resolvedOp],
      operatorReturned: res.data?.data?.result?.operator ?? null,
      fieldsPresent:
        res.data?.data?.result && typeof res.data.data.result === "object"
          ? Object.keys(res.data.data.result).filter((k) => cleanText(res.data.data.result[k]) !== null)
          : [],
      message: res.data?.message ?? res.error ?? null,
    });

    if (!res.ok || !res.data || res.data.success === false || res.data.status === "FAILED") {
      const msg = res.data?.message || res.error || "Subscriber lookup failed on Way2API.";
      const classified = classifyWay2ApiError(res, msg);
      return emptyFailure(digits, resolvedOp, fetchedAt, classified.errorCode, classified.retryable, msg);
    }

    const orderId = cleanText(res.data?.data?.order_id);
    const rec = res.data?.data?.result;
    if (!rec || typeof rec !== "object") {
      return emptyFailure(
        digits,
        resolvedOp,
        fetchedAt,
        "PROVIDER_INVALID_RESPONSE",
        false,
        "Way2API returned an empty or invalid customer result."
      );
    }

    // Check operator mismatch if provider explicitly returns an operator identifier.
    const returnedOpToken = normalizeOperatorToken(rec.operator);
    if (returnedOpToken && returnedOpToken !== resolvedOp) {
      const msg = `Operator mismatch: requested ${DTH_OPERATOR_MAP[resolvedOp].name}, provider returned ${DTH_OPERATOR_MAP[returnedOpToken].name}.`;
      return emptyFailure(digits, resolvedOp, fetchedAt, "OPERATOR_MISMATCH", false, msg);
    }

    const rawFieldsPresent = Object.keys(rec).filter((k) => cleanText(rec[k]) !== null);
    if (rawFieldsPresent.length === 0) {
      return emptyFailure(
        digits,
        resolvedOp,
        fetchedAt,
        "PROVIDER_INVALID_RESPONSE",
        false,
        "Way2API returned empty customer details."
      );
    }

    recordSuccess(fetchedAt);

    const rawStatus = pickFirstText(rec, ["status", "account_status", "box_status", "connection_status"]);
    const rawBalance = parseNumberOrNull(
      pickFirstText(rec, ["balance", "current_balance", "wallet_balance", "amount"])
    );
    const rawMonthly = parseNumberOrNull(
      pickFirstText(rec, ["monthly_amount", "monthly_recharge", "monthly_pack_amount", "monthly", "pack_amount"])
    );
    const rawLastAmt = parseNumberOrNull(
      pickFirstText(rec, ["last_recharge_amount", "last_payment_amount", "recharge_amount", "lastRechargeAmount"])
    );
    const rawLastDate = pickFirstText(rec, [
      "last_recharge_date",
      "last_payment_date",
      "recharge_date",
      "lastRechargeDate",
    ]);
    const rawPlan = pickFirstText(rec, [
      "plan",
      "plan_name",
      "current_plan",
      "package_name",
      "pack_name",
      "plan_details",
      "active_plan",
    ]);
    const rawMobile = pickFirstText(rec, [
      "registered_mobile",
      "mobile",
      "rmn",
      "phone",
      "contact_number",
    ]);
    const rawDistrictCandidate = pickFirstText(rec, ["district", "dist"]);
    // Way2API occasionally places the registered mobile number into `district` for Airtel DTH.
    const rawDistrict =
      rawDistrictCandidate &&
      !isLikelyPhoneNumber(rawDistrictCandidate) &&
      rawDistrictCandidate !== rawMobile
        ? rawDistrictCandidate
        : null;

    return {
      subscriberId: cleanText(rec.dth_number) || digits,
      operatorId: resolvedOp,
      providerCustomerId: pickFirstText(rec, ["customer_id", "subscriber_id", "vc_number", "smart_card"]),
      providerOrderId: orderId,
      customerName: pickFirstText(rec, ["name", "customer_name", "subscriber_name"]),
      // Preserve Way2API masked/registered mobile directly.
      mobileMasked: rawMobile,
      address: pickFirstText(rec, ["address", "full_address", "installation_address"]),
      city: pickFirstText(rec, ["city", "town", "village"]),
      district: rawDistrict,
      state: pickFirstText(rec, ["state", "state_name"]),
      pinCode: pickFirstText(rec, ["pin_code", "pincode", "postal_code"]),
      vcNumber: pickFirstText(rec, ["vc_number", "dth_number", "smart_card"]),
      stbModel: pickFirstText(rec, ["stb_model", "model", "box_type"]),
      accountStatus: rawStatus,
      boxStatus: mapWay2ApiBoxStatus(rawStatus),
      signalQuality: null,
      balance: rawBalance,
      validUntil: pickFirstText(rec, ["next_recharge_date", "expiry_date", "valid_until", "due_date"]),
      switchOffDate: pickFirstText(rec, ["switch_off_date", "deactivation_date"]),
      monthlyBurn: rawMonthly,
      activePackName: rawPlan,
      addonCount: null,
      channelCount: parseNumberOrNull(pickFirstText(rec, ["channel_count", "channels"])),
      lastRechargeDate: rawLastDate,
      lastRechargeAmount: rawLastAmt,
      recommendedAmount: rawMonthly,
      rawFieldsPresent,
      source: "live",
      providerId: this.providerId,
      isSimulated: false,
      fetchedAt,
    };
  }

  async getLastRecharge(subscriberId: string, operatorId: DthOperatorId) {
    // Only returns last recharge via lookupSubscriber if called directly.
    const info = await this.lookupSubscriber(subscriberId, operatorId);
    return {
      amount: info?.lastRechargeAmount ?? null,
      date: info?.lastRechargeDate ?? null,
      source: info?.source ?? ("unavailable" as const),
      message:
        info?.source === "live"
          ? "Last recharge snapshot from Way2API DTH Advance Information (not a full transaction history)."
          : info?.message,
    };
  }

  async getPlans(operatorId: DthOperatorId): Promise<ProviderPlansResult> {
    const fetchedAt = new Date().toISOString();
    const res = await fetchJsonWithTimeout(
      `${this.baseUrl}/api/v1/dth/recharge-plans`,
      {
        method: "POST",
        headers: this.headers,
        body: JSON.stringify({ operator: WAY2API_OPERATORS[operatorId] }),
      },
      { retryable: false }
    );

    if (!res.ok || !res.data || res.data.status === "FAILED" || res.data.success === false) {
      const msg = res.data?.message || res.error || "Failed to fetch DTH plans from Way2API.";
      const classified = classifyWay2ApiError(res, msg);
      return {
        supported: true,
        operatorId,
        plans: [],
        source: "unavailable",
        providerId: this.providerId,
        fetchedAt,
        message: msg,
        ...classified,
      };
    }

    const rawPlans = res.data?.data?.result?.plans;
    const plans: ProviderPlanItem[] = Array.isArray(rawPlans)
      ? rawPlans.map((p: any, idx: number) => {
          const totalCh = parseNumberOrNull(p.channels);
          const hdCh = parseNumberOrNull(p.hd_channels);
          const prices = Array.isArray(p.prices)
            ? p.prices
                .map((pr: any) => ({
                  amount: Number(pr.amount),
                  validity: pr.validity ? String(pr.validity) : null,
                  validityMonths: parseNumberOrNull(pr.validity_months),
                }))
                .filter((pr: any) => Number.isFinite(pr.amount) && pr.amount > 0)
            : [];

          return {
            id: `w2a-${operatorId}-${idx}`,
            name: String(p.plan_name || `Plan ${idx + 1}`).trim(),
            description: null,
            language: p.language ? String(p.language) : null,
            category: p.category ? String(p.category) : null,
            channelCount: totalCh,
            hdCount: hdCh,
            sdCount: totalCh !== null && hdCh !== null ? Math.max(0, totalCh - hdCh) : null,
            monthlyPrice: prices[0]?.amount ?? null,
            prices,
            source: "live" as const,
          };
        })
      : [];

    recordSuccess(fetchedAt);
    return {
      supported: true,
      operatorId,
      plans,
      source: "live",
      providerId: this.providerId,
      fetchedAt,
    };
  }

  async getChannels(operatorId: DthOperatorId): Promise<ProviderChannelResult> {
    return {
      supported: false,
      operatorId,
      channels: [],
      source: "unavailable",
      providerId: this.providerId,
      fetchedAt: new Date().toISOString(),
      message: "Way2API DTH Advance Information does not return subscriber-specific channel lists.",
    };
  }

  async getTransactionHistory(): Promise<ProviderHistoryResult> {
    return {
      supported: false,
      transactions: [],
      source: "unavailable",
      providerId: this.providerId,
      fetchedAt: new Date().toISOString(),
      message:
        "Complete provider-side transaction history is not supported by Way2API DTH Advance Information.",
    };
  }

  async executeRecharge(): Promise<ProviderRechargeResult> {
    return {
      confirmed: false,
      isSimulated: false,
      providerRef: "",
      providerId: this.providerId,
      message: "Way2API DTH Advance Information does not execute DTH recharges.",
    };
  }

  async checkTransactionStatus(): Promise<ProviderTxStatusResult> {
    return {
      supported: false,
      status: "UNKNOWN",
      providerRef: null,
      source: "unavailable",
      providerId: this.providerId,
      checkedAt: new Date().toISOString(),
      message: "DTH recharge status checking is not supported by Way2API DTH Advance Information.",
    };
  }

  async refreshSignal(): Promise<ProviderSignalResult> {
    return {
      confirmed: false,
      status: "UNSUPPORTED",
      providerRef: null,
      isSimulated: false,
      providerId: this.providerId,
      message:
        "This operator does not support signal refresh through the connected provider (Way2API DTH Advance Information is lookup/plans only).",
    };
  }
}
