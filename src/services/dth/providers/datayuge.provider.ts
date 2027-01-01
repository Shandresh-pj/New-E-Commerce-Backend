import { DTH_OPERATOR_MAP, DthOperatorId } from "../dth.constants";
import {
  DthErrorCode,
  DthProviderCapabilities,
  fetchJsonWithTimeout,
  IDthProviderAdapter,
  maskMobileNumber,
  normalizeBoxStatus,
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
 * Verified Datayuge DTH operator_code values:
 * https://api.datayuge.com/api/v1/dth/customer/details
 */
const DATAYUGE_OPERATOR_CODES: Record<DthOperatorId, string> = {
  tataplay: "TSK",
  airtel: "ART",
  dishtv: "DSH",
  d2h: "VDH",
  sundirect: "SUN",
};

function pickFirst(obj: any, keys: string[]): any {
  if (!obj || typeof obj !== "object") return undefined;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && String(obj[k]).trim() !== "") {
      return obj[k];
    }
  }
  return undefined;
}

function parseNumberOrNull(val: any): number | null {
  if (val === undefined || val === null || val === "") return null;
  const cleaned = Number(String(val).replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(cleaned) ? cleaned : null;
}

function classifyDatayugeError(
  res: SafeFetchResult<any>,
  message: string
): { errorCode: DthErrorCode; retryable: boolean } {
  if (res.timedOut) return { errorCode: "PROVIDER_TIMEOUT", retryable: true };
  if (res.rateLimited) return { errorCode: "RATE_LIMITED", retryable: true };
  if (res.authFailed) return { errorCode: "PROVIDER_AUTH_FAILED", retryable: false };

  const lower = String(message || "").toLowerCase();
  if (
    lower.includes("invalid api") ||
    lower.includes("invalid key") ||
    lower.includes("apikey") ||
    lower.includes("unauthorized") ||
    lower.includes("forbidden") ||
    lower.includes("quota exceeded") ||
    lower.includes("authentication")
  ) {
    return {
      errorCode: lower.includes("quota exceeded") ? "RATE_LIMITED" : "PROVIDER_AUTH_FAILED",
      retryable: false,
    };
  }
  if (
    lower.includes("not found") ||
    lower.includes("no record") ||
    lower.includes("no data")
  ) {
    return { errorCode: "SUBSCRIBER_NOT_FOUND", retryable: false };
  }
  if (
    lower.includes("invalid customer") ||
    lower.includes("invalid subscriber") ||
    lower.includes("invalid id") ||
    lower.includes("invalid operator")
  ) {
    return { errorCode: "INVALID_SUBSCRIBER", retryable: false };
  }
  if (!res.ok) return { errorCode: "PROVIDER_UNAVAILABLE", retryable: true };
  return { errorCode: "PROVIDER_UNAVAILABLE", retryable: false };
}

function isDatayugeSuccess(payload: any): boolean {
  if (!payload || typeof payload !== "object") return false;
  if (payload.success === false) return false;
  const status = String(payload.status ?? "").trim().toLowerCase();
  if (status === "error" || status === "failed" || status === "fail") return false;
  if (payload.status_code !== undefined && Number(payload.status_code) >= 400) return false;
  return true;
}

function readDatayugeMessage(payload: any): string {
  return String(
    payload?.message ?? payload?.msg ?? payload?.error ?? payload?.status_message ?? ""
  ).trim();
}

export class DatayugeProvider implements IDthProviderAdapter {
  readonly providerId = "datayuge" as const;
  readonly displayName = "Datayuge API";
  readonly isLive = true;

  get capabilities(): DthProviderCapabilities {
    return {
      detectOperator: true,
      lookupSubscriber: true,
      getSubscription: false,
      getPlans: Boolean(String(process.env.DATAYUGE_PLANS_URL || "").trim()),
      getChannels: false,
      getLastRecharge: false,
      getTransactionHistory: false,
      executeRecharge: false,
      checkTransactionStatus: false,
      refreshSignal: false,
      supportedRefreshTypes: [],
      refreshStatusTracking: false,
    };
  }

  private get baseUrl(): string {
    return (process.env.DATAYUGE_BASE_URL || "https://api.datayuge.com").replace(/\/+$/, "");
  }

  private get apiKey(): string {
    return String(process.env.DATAYUGE_API_KEY || "").trim();
  }

  private get plansUrl(): string {
    return String(process.env.DATAYUGE_PLANS_URL || "").trim();
  }

  async detectOperator(subscriberId: string): Promise<ProviderDetectionResult> {
    const fetchedAt = new Date().toISOString();
    const digits = subscriberId.replace(/\D/g, "");
    const qs = new URLSearchParams({
      apikey: this.apiKey,
      consumer_id: digits,
    });
    const url = `${this.baseUrl}/v4/lookup/dth?${qs.toString()}`;
    const res = await fetchJsonWithTimeout(url, { method: "GET" }, { retryable: true });

    if (!res.ok || !res.data || !isDatayugeSuccess(res.data)) {
      const msg = !res.ok
        ? res.error || "Unable to reach Datayuge operator detection API."
        : readDatayugeMessage(res.data) || "Could not detect DTH operator from Datayuge.";
      const classified = classifyDatayugeError(res, msg);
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

    const rec = res.data.data ?? res.data.result ?? res.data;
    const rawOp = String(
      pickFirst(rec, [
        "operator_code",
        "operator",
        "operator_name",
        "provider",
        "dth_operator",
      ]) || ""
    );

    const codeMatch = (Object.entries(DATAYUGE_OPERATOR_CODES) as Array<[DthOperatorId, string]>).find(
      ([, code]) => code.toLowerCase() === rawOp.trim().toLowerCase()
    );
    const opId = codeMatch ? codeMatch[0] : normalizeOperatorToken(rawOp);

    return {
      supported: true,
      operatorId: opId,
      operatorName: opId ? DTH_OPERATOR_MAP[opId].name : rawOp || null,
      rawOperator: rawOp || null,
      source: opId ? "live" : "unavailable",
      providerId: this.providerId,
      fetchedAt,
      message: opId
        ? undefined
        : "Operator returned by Datayuge is not in the supported operator list.",
    };
  }

  async lookupSubscriber(
    subscriberId: string,
    operatorId?: DthOperatorId
  ): Promise<ProviderSubscriberDetails | null> {
    const fetchedAt = new Date().toISOString();
    const digits = subscriberId.replace(/\D/g, "");
    let resolvedOp: DthOperatorId | null = operatorId || null;

    if (!resolvedOp) {
      const detected = await this.detectOperator(digits);
      if (!detected.operatorId) return null;
      resolvedOp = detected.operatorId;
    }

    const qs = new URLSearchParams({
      operator_code: DATAYUGE_OPERATOR_CODES[resolvedOp],
      customer_id: digits,
      apikey: this.apiKey,
    });
    const url = `${this.baseUrl}/api/v1/dth/customer/details?${qs.toString()}`;
    const res = await fetchJsonWithTimeout(url, { method: "GET" }, { retryable: true });

    if (!res.ok || !res.data || !isDatayugeSuccess(res.data)) {
      const errMsg = !res.ok
        ? res.error || "Unable to reach Datayuge DTH Customer Info API."
        : readDatayugeMessage(res.data) || "Subscriber lookup failed on Datayuge.";
      const classified = classifyDatayugeError(res, errMsg);
      return {
        subscriberId: digits,
        operatorId: resolvedOp,
        customerName: null,
        mobileMasked: null,
        city: null,
        pinCode: null,
        vcNumber: null,
        stbModel: null,
        accountStatus: null,
        boxStatus: "Unknown",
        signalQuality: null,
        balance: null,
        validUntil: null,
        monthlyBurn: null,
        activePackName: null,
        addonCount: null,
        channelCount: null,
        lastRechargeDate: null,
        lastRechargeAmount: null,
        recommendedAmount: null,
        rawFieldsPresent: [],
        source: "unavailable",
        providerId: this.providerId,
        isSimulated: false,
        fetchedAt,
        message: errMsg,
        ...classified,
      };
    }

    const rec = res.data.data ?? res.data.result ?? res.data;
    const rawFieldsPresent = rec && typeof rec === "object" ? Object.keys(rec) : [];

    const rawName = pickFirst(rec, ["customer_name", "customerName", "name", "subscriber_name"]);
    const rawMobile = pickFirst(rec, ["mobile", "rmn", "registered_mobile", "phone"]);
    const rawStatus = pickFirst(rec, ["status", "account_status", "box_status"]);
    const rawBalance = parseNumberOrNull(pickFirst(rec, ["balance", "current_balance", "wallet_balance"]));
    const rawMonthly = parseNumberOrNull(
      pickFirst(rec, ["monthly_recharge", "monthly_amount", "plan_amount", "monthly"])
    );
    const rawNextDate = pickFirst(rec, [
      "next_recharge_date",
      "expiry_date",
      "valid_until",
      "NextRechargeDate",
    ]);
    const rawPlan = pickFirst(rec, ["plan_name", "planName", "current_plan", "pack_name", "plan"]);
    const rawLastAmt = parseNumberOrNull(pickFirst(rec, ["last_recharge_amount", "lastRechargeAmount"]));
    const rawLastDate = pickFirst(rec, ["last_recharge_date", "lastRechargeDate"]);
    const rawVc = pickFirst(rec, ["vc_number", "vc", "subscriber_id"]);
    const rawCity = pickFirst(rec, ["city", "address"]);
    const rawPin = pickFirst(rec, ["pin_code", "pincode"]);

    return {
      subscriberId: digits,
      operatorId: resolvedOp,
      customerName: rawName ? String(rawName).trim() : null,
      mobileMasked: maskMobileNumber(rawMobile),
      city: rawCity ? String(rawCity).trim() : null,
      pinCode: rawPin ? String(rawPin).trim() : null,
      vcNumber: rawVc ? String(rawVc).trim() : null,
      stbModel: null,
      accountStatus: rawStatus ? String(rawStatus).trim() : null,
      boxStatus: normalizeBoxStatus(rawStatus ? String(rawStatus) : null),
      signalQuality: null,
      balance: rawBalance,
      validUntil: rawNextDate ? String(rawNextDate).trim() : null,
      monthlyBurn: rawMonthly,
      activePackName: rawPlan ? String(rawPlan).trim() : null,
      addonCount: null,
      channelCount: null,
      lastRechargeDate: rawLastDate ? String(rawLastDate).trim() : null,
      lastRechargeAmount: rawLastAmt,
      recommendedAmount: rawMonthly,
      rawFieldsPresent,
      source: "live",
      providerId: this.providerId,
      isSimulated: false,
      fetchedAt,
    };
  }

  async getLastRecharge() {
    return {
      amount: null,
      date: null,
      source: "unavailable" as const,
      message: "Last recharge details are not guaranteed by Datayuge DTH Customer Info API.",
    };
  }

  async getPlans(operatorId: DthOperatorId): Promise<ProviderPlansResult> {
    const fetchedAt = new Date().toISOString();
    if (!this.plansUrl) {
      return {
        supported: false,
        operatorId,
        plans: [],
        source: "unavailable",
        providerId: this.providerId,
        fetchedAt,
        errorCode: "UNSUPPORTED_LOOKUP",
        retryable: false,
        message:
          "Datayuge DTH Recharge Plans endpoint is not configured. Set DATAYUGE_PLANS_URL in backend .env if included in your Datayuge plan.",
      };
    }

    const sep = this.plansUrl.includes("?") ? "&" : "?";
    const qs = new URLSearchParams({
      apikey: this.apiKey,
      operator_code: DATAYUGE_OPERATOR_CODES[operatorId],
    });
    const url = `${this.plansUrl}${sep}${qs.toString()}`;
    const res = await fetchJsonWithTimeout(url, { method: "GET" }, { retryable: true });

    if (!res.ok || !res.data || !isDatayugeSuccess(res.data)) {
      const msg = !res.ok
        ? res.error || "Failed to reach Datayuge DTH Plans API."
        : readDatayugeMessage(res.data) || "Failed to fetch DTH plans from Datayuge.";
      const classified = classifyDatayugeError(res, msg);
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

    const rawList =
      res.data?.data?.plans ??
      res.data?.plans ??
      (Array.isArray(res.data?.data) ? res.data.data : []);
    const plans: ProviderPlanItem[] = Array.isArray(rawList)
      ? rawList.map((p: any, idx: number) => {
          const amount = parseNumberOrNull(pickFirst(p, ["amount", "price", "rs", "monthly_price"]));
          const validity = pickFirst(p, ["validity", "duration"]);
          return {
            id: String(pickFirst(p, ["id", "plan_id", "code"]) || `dy-${operatorId}-${idx}`),
            name: String(pickFirst(p, ["plan_name", "name", "title", "desc"]) || `Plan ${idx + 1}`).trim(),
            description: pickFirst(p, ["desc", "description", "benefits"]) || null,
            language: pickFirst(p, ["language", "lang"]) || null,
            category: pickFirst(p, ["category", "type"]) || null,
            channelCount: parseNumberOrNull(pickFirst(p, ["channels", "channel_count"])),
            hdCount: parseNumberOrNull(pickFirst(p, ["hd_channels", "hd_count"])),
            sdCount: parseNumberOrNull(pickFirst(p, ["sd_channels", "sd_count"])),
            monthlyPrice: amount,
            prices:
              amount !== null
                ? [{ amount, validity: validity ? String(validity) : null, validityMonths: null }]
                : [],
            source: "live" as const,
          };
        })
      : [];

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
      message: "Subscriber-specific channel lists are not supported by Datayuge DTH API.",
    };
  }

  async getTransactionHistory(): Promise<ProviderHistoryResult> {
    return {
      supported: false,
      transactions: [],
      source: "unavailable",
      providerId: this.providerId,
      fetchedAt: new Date().toISOString(),
      message: "Provider-side transaction history is not supported by Datayuge DTH API.",
    };
  }

  async executeRecharge(): Promise<ProviderRechargeResult> {
    return {
      confirmed: false,
      isSimulated: false,
      providerRef: "",
      providerId: this.providerId,
      message: "Datayuge lookup/plans adapter does not execute DTH recharges.",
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
      message: "Recharge status checking is not supported by Datayuge DTH lookup adapter.",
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
        "This operator does not support signal refresh through the connected provider (Datayuge DTH API is lookup/plans only).",
    };
  }
}
