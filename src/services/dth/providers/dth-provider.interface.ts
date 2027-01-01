import { DthOperatorId } from "../dth.constants";

export type DthProviderId = "datayuge" | "way2api" | "sandbox" | "unconfigured";
export type DthDataSource = "live" | "cache" | "sandbox" | "unavailable";
export type DthErrorCode =
  | "PROVIDER_NOT_CONFIGURED"
  | "PROVIDER_AUTH_FAILED"
  | "PROVIDER_RATE_LIMITED"
  | "PROVIDER_UNAVAILABLE"
  | "PROVIDER_TIMEOUT"
  | "INVALID_SUBSCRIBER"
  | "OPERATOR_MISMATCH"
  | "UNSUPPORTED_LOOKUP"
  | "SUBSCRIBER_NOT_FOUND"
  | "PROVIDER_INVALID_RESPONSE"
  | "RATE_LIMITED"
  | "INTERNAL_SERVER_ERROR";

export type DthRefreshType = "quick" | "heavy" | "stb_reset";

export type DthRefreshStatus =
  | "NOT_CONFIGURED"
  | "UNSUPPORTED"
  | "VALIDATION_FAILED"
  | "SUBMITTED"
  | "ACCEPTED"
  | "PENDING"
  | "EXECUTED"
  | "FAILED"
  | "TIMEOUT"
  | "UNKNOWN";

export interface DthProviderCapabilities {
  detectOperator: boolean;
  lookupSubscriber: boolean;
  getSubscription: boolean;
  getPlans: boolean;
  getChannels: boolean;
  getLastRecharge: boolean;
  getTransactionHistory: boolean;
  executeRecharge: boolean;
  checkTransactionStatus: boolean;
  refreshSignal: boolean;
  supportedRefreshTypes?: DthRefreshType[];
  refreshStatusTracking?: boolean;
}

export interface ProviderDetectionResult {
  supported: boolean;
  operatorId: DthOperatorId | null;
  operatorName: string | null;
  rawOperator?: string | null;
  source: DthDataSource;
  providerId: DthProviderId;
  fetchedAt: string;
  message?: string;
  errorCode?: DthErrorCode;
  retryable?: boolean;
}

export interface ProviderSubscriberDetails {
  subscriberId: string;
  operatorId: DthOperatorId;
  providerCustomerId?: string | null;
  providerOrderId?: string | null;
  customerName: string | null;
  mobileMasked: string | null;
  address?: string | null;
  city: string | null;
  district?: string | null;
  state?: string | null;
  pinCode: string | null;
  vcNumber: string | null;
  stbModel: string | null;
  accountStatus: string | null;
  boxStatus: "Active" | "Low Balance" | "Suspended" | "Unknown";
  signalQuality: number | null;
  balance: number | null;
  validUntil: string | null;
  switchOffDate?: string | null;
  monthlyBurn: number | null;
  activePackName: string | null;
  addonCount: number | null;
  channelCount: number | null;
  lastRechargeDate: string | null;
  lastRechargeAmount: number | null;
  recommendedAmount: number | null;
  rawFieldsPresent: string[];
  source: DthDataSource;
  providerId: DthProviderId;
  isSimulated: boolean;
  fetchedAt: string;
  message?: string;
  errorCode?: DthErrorCode;
  retryable?: boolean;
}

export interface ProviderPlanPriceOption {
  amount: number;
  validity: string | null;
  validityMonths: number | null;
}

export interface ProviderPlanItem {
  id: string;
  name: string;
  description: string | null;
  language: string | null;
  category: string | null;
  channelCount: number | null;
  hdCount: number | null;
  sdCount: number | null;
  monthlyPrice: number | null;
  prices: ProviderPlanPriceOption[];
  source: DthDataSource;
}

export interface ProviderPlansResult {
  supported: boolean;
  operatorId: DthOperatorId;
  plans: ProviderPlanItem[];
  source: DthDataSource;
  providerId: DthProviderId;
  fetchedAt: string;
  message?: string;
  errorCode?: DthErrorCode;
  retryable?: boolean;
}

export interface ProviderChannelResult {
  supported: boolean;
  operatorId: DthOperatorId;
  channels: Array<{
    id: string;
    name: string;
    channelNumber: number | null;
    category: string | null;
    language: string | null;
    isHD: boolean | null;
    price: number | null;
  }>;
  source: DthDataSource;
  providerId: DthProviderId;
  fetchedAt: string;
  message?: string;
}

export interface ProviderHistoryResult {
  supported: boolean;
  transactions: Array<{
    transactionId: string;
    subscriberId: string;
    operatorId: DthOperatorId;
    amount: number;
    status: string;
    date: string;
    providerRef?: string | null;
  }>;
  source: DthDataSource;
  providerId: DthProviderId;
  fetchedAt: string;
  message: string;
}

export interface ProviderRechargeResult {
  confirmed: boolean;
  pending?: boolean;
  isSimulated: boolean;
  providerRef: string;
  message: string;
  providerId: DthProviderId;
}

export interface ProviderTxStatusResult {
  supported: boolean;
  status: "SUCCESS" | "PENDING" | "FAILED" | "UNKNOWN";
  providerRef: string | null;
  message: string;
  source: DthDataSource;
  providerId: DthProviderId;
  checkedAt: string;
}

export interface ProviderSignalResult {
  confirmed: boolean;
  status: DthRefreshStatus;
  refreshType?: DthRefreshType;
  providerRef?: string | null;
  isSimulated: boolean;
  message: string;
  providerId: DthProviderId;
  rawStatus?: string | null;
}

export interface ProviderRefreshStatusResult {
  supported: boolean;
  status: DthRefreshStatus;
  providerRef: string | null;
  message: string;
  providerId: DthProviderId;
  checkedAt: string;
}

export interface IDthProviderAdapter {
  readonly providerId: DthProviderId;
  readonly displayName: string;
  readonly isLive: boolean;
  readonly capabilities: DthProviderCapabilities;

  detectOperator(subscriberId: string): Promise<ProviderDetectionResult>;
  lookupSubscriber(
    subscriberId: string,
    operatorId?: DthOperatorId
  ): Promise<ProviderSubscriberDetails | null>;
  getLastRecharge(
    subscriberId: string,
    operatorId: DthOperatorId
  ): Promise<{ amount: number | null; date: string | null; source: DthDataSource; message?: string }>;
  getPlans(operatorId: DthOperatorId): Promise<ProviderPlansResult>;
  getChannels(
    operatorId: DthOperatorId,
    subscriberId?: string
  ): Promise<ProviderChannelResult>;
  getTransactionHistory(
    subscriberId: string,
    operatorId: DthOperatorId,
    limit: number
  ): Promise<ProviderHistoryResult>;
  executeRecharge(input: {
    subscriberId: string;
    operatorId: DthOperatorId;
    amount: number;
    referenceId: string;
  }): Promise<ProviderRechargeResult>;
  checkTransactionStatus(input: {
    referenceId: string;
    providerRef?: string | null;
  }): Promise<ProviderTxStatusResult>;
  refreshSignal(input: {
    subscriberId: string;
    operatorId: DthOperatorId;
    refreshType?: DthRefreshType;
    idempotencyKey?: string;
  }): Promise<ProviderSignalResult>;
  getRefreshStatus?(input: {
    providerRef: string;
    subscriberId: string;
    operatorId: DthOperatorId;
  }): Promise<ProviderRefreshStatusResult>;
}

export function getProviderTimeoutMs(): number {
  const raw = Number(process.env.DTH_PROVIDER_TIMEOUT_MS || 10000);
  if (!Number.isFinite(raw) || raw < 1000 || raw > 60000) return 10000;
  return Math.round(raw);
}

export function maskMobileNumber(raw?: string | number | null): string | null {
  if (raw === null || raw === undefined) return null;
  const digits = String(raw).replace(/\D/g, "");
  if (digits.length < 4) return null;
  const last4 = digits.slice(-4);
  return `+91 ••••••${last4}`;
}

export function normalizeOperatorToken(raw?: string | null): DthOperatorId | null {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[\s_\-]+/g, "");
  if (!s) return null;
  if (s.includes("tata") || s === "ttv" || s === "ts") return "tataplay";
  if (s.includes("airtel") || s === "atv" || s === "adtv") return "airtel";
  if (s.includes("dish") || s === "dtv") return "dishtv";
  if (s.includes("d2h") || s.includes("videocon") || s === "vtv") return "d2h";
  if (s.includes("sun") || s === "stv") return "sundirect";
  return null;
}

export function normalizeBoxStatus(
  raw?: string | null
): "Active" | "Low Balance" | "Suspended" | "Unknown" {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return "Unknown";
  if (s.includes("deactive") || s.includes("suspend") || s.includes("expired") || s.includes("inactive")) {
    return "Suspended";
  }
  if (s.includes("low")) return "Low Balance";
  if (s.includes("active")) return "Active";
  return "Unknown";
}

export interface SafeFetchResult<T = any> {
  ok: boolean;
  status: number;
  data: T | null;
  error?: string;
  timedOut?: boolean;
  rateLimited?: boolean;
  authFailed?: boolean;
}

/**
 * HTTP JSON fetch with timeout and safe read-only retry (GET or explicitly marked idempotent reads).
 * NEVER logs URLs/headers containing API secrets.
 */
export async function fetchJsonWithTimeout<T = any>(
  url: string,
  init: RequestInit,
  options: { timeoutMs?: number; retries?: number; retryable?: boolean } = {}
): Promise<SafeFetchResult<T>> {
  const timeoutMs = options.timeoutMs ?? getProviderTimeoutMs();
  const maxRetries = options.retryable ? (options.retries ?? 2) : 0;

  let lastResult: SafeFetchResult<T> = { ok: false, status: 0, data: null, error: "Request failed" };

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...init, signal: controller.signal });
      const text = await res.text();
      let parsed: any = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = { rawText: text.slice(0, 200) };
        }
      }

      if (res.status === 401 || res.status === 403) {
        lastResult = {
          ok: false,
          status: res.status,
          data: parsed,
          authFailed: true,
          error:
            parsed?.message ||
            parsed?.Message ||
            `Provider authentication failed (HTTP ${res.status}). Check credentials and IP whitelist.`,
        };
      } else if (res.status === 429) {
        lastResult = {
          ok: false,
          status: 429,
          data: parsed,
          rateLimited: true,
          error: "Provider rate limit reached. Please retry shortly.",
        };
      } else if (!res.ok) {
        lastResult = {
          ok: false,
          status: res.status,
          data: parsed,
          error: parsed?.message || parsed?.Message || `Provider returned HTTP ${res.status}`,
        };
      } else {
        return { ok: true, status: res.status, data: parsed as T };
      }

      if (attempt < maxRetries && (res.status === 429 || res.status >= 500)) {
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
        continue;
      }
      return lastResult;
    } catch (err: any) {
      const isTimeout = err?.name === "AbortError";
      lastResult = {
        ok: false,
        status: 0,
        data: null,
        timedOut: isTimeout,
        error: isTimeout
          ? `Provider request timed out after ${timeoutMs}ms`
          : "Unable to reach DTH provider",
      };
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
        continue;
      }
      return lastResult;
    } finally {
      clearTimeout(timer);
    }
  }

  return lastResult;
}
