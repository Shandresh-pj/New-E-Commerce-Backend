import crypto from "crypto";
import { DTH_OPERATOR_MAP, DthOperatorId, detectDthOperator } from "../dth.constants";
import { DTH_SEED_PACKS } from "../dthCatalog.seed";
import {
  DthProviderCapabilities,
  IDthProviderAdapter,
  ProviderChannelResult,
  ProviderDetectionResult,
  ProviderHistoryResult,
  ProviderPlansResult,
  ProviderRechargeResult,
  ProviderSignalResult,
  ProviderSubscriberDetails,
  ProviderTxStatusResult,
} from "./dth-provider.interface";

const SANDBOX_NAMES = [
  "Rajesh Kumar",
  "Sunita Devi",
  "Manoj Tiwari",
  "Pooja Gupta",
  "Amit Mishra",
  "Kavita Rao",
];

const SANDBOX_CITIES = [
  "Mumbai, MH",
  "Delhi, DL",
  "Bengaluru, KA",
  "Hyderabad, TS",
  "Chennai, TN",
  "Pune, MH",
];

function hashDigits(digits: string): number {
  let h = 0;
  for (let i = 0; i < digits.length; i++) {
    h = (h * 31 + digits.charCodeAt(i)) >>> 0;
  }
  return h;
}

function shiftIsoDate(daysOffset: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysOffset);
  return d.toISOString();
}

/**
 * Explicitly opt-in sandbox provider for local development & automated tests ONLY.
 * Never selected automatically in production and always marks responses `source: "sandbox"` / `isSimulated: true`.
 */
export class SandboxDthProvider implements IDthProviderAdapter {
  readonly providerId = "sandbox" as const;
  readonly displayName = "Sandbox Simulator (Dev/Test Only)";
  readonly isLive = false;
  readonly capabilities: DthProviderCapabilities = {
    detectOperator: true,
    lookupSubscriber: true,
    getSubscription: false,
    getPlans: true,
    getChannels: false,
    getLastRecharge: true,
    getTransactionHistory: false,
    executeRecharge: true,
    checkTransactionStatus: false,
    refreshSignal: true,
    supportedRefreshTypes: ["quick", "heavy", "stb_reset"],
    refreshStatusTracking: false,
  };

  async detectOperator(subscriberId: string): Promise<ProviderDetectionResult> {
    const opId = detectDthOperator(subscriberId);
    return {
      supported: true,
      operatorId: opId,
      operatorName: DTH_OPERATOR_MAP[opId].name,
      rawOperator: opId,
      source: "sandbox",
      providerId: this.providerId,
      fetchedAt: new Date().toISOString(),
      message: "Sandbox detection (non-production test mode).",
    };
  }

  async lookupSubscriber(
    subscriberId: string,
    preferredOperator?: DthOperatorId
  ): Promise<ProviderSubscriberDetails> {
    const digits = subscriberId.replace(/\D/g, "");
    const operatorId: DthOperatorId = preferredOperator || detectDthOperator(digits);
    const op = DTH_OPERATOR_MAP[operatorId];
    const seed = hashDigits(digits);
    const pack = DTH_SEED_PACKS[seed % DTH_SEED_PACKS.length];
    const daysRemaining = (seed % 32) - 4;
    const balance = daysRemaining <= 0 ? 0 : (seed % 420) + 25;
    const boxStatus =
      daysRemaining <= 0
        ? "Suspended"
        : daysRemaining <= 5 || balance < 80
          ? "Low Balance"
          : "Active";
    const monthlyBurn = Math.round((130 + pack.monthlyPrice) * 1.18);
    const recommendedAmount = monthlyBurn > 450 ? 999 : monthlyBurn > 300 ? 499 : 299;
    const vc = digits
      .padEnd(11, "0")
      .slice(0, 11)
      .replace(/(\d{4})(\d{4})(\d{3})/, "$1 $2 $3");
    const lastFour = String((seed % 8999) + 1000);

    return {
      subscriberId: digits,
      operatorId,
      customerName: SANDBOX_NAMES[seed % SANDBOX_NAMES.length],
      mobileMasked: `+91 ••••••${lastFour}`,
      city: SANDBOX_CITIES[(seed >> 3) % SANDBOX_CITIES.length],
      pinCode: null,
      vcNumber: vc,
      stbModel: `${op.shortName} HD Set-Top Box`,
      accountStatus: boxStatus,
      boxStatus,
      signalQuality: 62 + (seed % 36),
      balance,
      validUntil: shiftIsoDate(daysRemaining),
      monthlyBurn,
      activePackName: pack.name,
      addonCount: seed % 3,
      channelCount: pack.channelCount + (seed % 3),
      lastRechargeDate: shiftIsoDate(-(5 + (seed % 26))),
      lastRechargeAmount: recommendedAmount,
      recommendedAmount,
      rawFieldsPresent: ["sandbox"],
      source: "sandbox",
      providerId: this.providerId,
      isSimulated: true,
      fetchedAt: new Date().toISOString(),
      message: "Simulated subscriber details (sandbox mode).",
    };
  }

  async getLastRecharge(subscriberId: string, operatorId: DthOperatorId) {
    const info = await this.lookupSubscriber(subscriberId, operatorId);
    return {
      amount: info.lastRechargeAmount,
      date: info.lastRechargeDate,
      source: "sandbox" as const,
      message: "Simulated last recharge (sandbox mode).",
    };
  }

  async getPlans(operatorId: DthOperatorId): Promise<ProviderPlansResult> {
    return {
      supported: true,
      operatorId,
      plans: DTH_SEED_PACKS.map((p) => ({
        id: p.code,
        name: p.name,
        description: p.description,
        language: p.language,
        category: p.tag || "Combo",
        channelCount: p.channelCount,
        hdCount: p.hdCount,
        sdCount: Math.max(0, p.channelCount - p.hdCount),
        monthlyPrice: p.monthlyPrice,
        prices: [{ amount: p.monthlyPrice, validity: "1 month", validityMonths: 1 }],
        source: "sandbox" as const,
      })),
      source: "sandbox",
      providerId: this.providerId,
      fetchedAt: new Date().toISOString(),
      message: "Simulated operator plans from seed catalog (sandbox mode).",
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
      message: "Subscriber-specific channels are not simulated by sandbox provider.",
    };
  }

  async getTransactionHistory(): Promise<ProviderHistoryResult> {
    return {
      supported: false,
      transactions: [],
      source: "unavailable",
      providerId: this.providerId,
      fetchedAt: new Date().toISOString(),
      message: "Provider-side transaction history is not available in sandbox mode.",
    };
  }

  async executeRecharge(input: {
    subscriberId: string;
    operatorId: DthOperatorId;
    amount: number;
    referenceId: string;
  }): Promise<ProviderRechargeResult> {
    const allowSandbox =
      process.env.NODE_ENV !== "production" ||
      String(process.env.DTH_ALLOW_SANDBOX_RECHARGE || "false").toLowerCase() === "true";
    if (!allowSandbox) {
      return {
        confirmed: false,
        isSimulated: true,
        providerRef: "",
        providerId: this.providerId,
        message: "Live DTH operator gateway is not configured in production. Recharge was not processed.",
      };
    }
    const token = crypto.randomBytes(4).toString("hex").toUpperCase();
    return {
      confirmed: true,
      isSimulated: true,
      providerRef: `SIM-${input.operatorId.toUpperCase()}-${token}`,
      providerId: this.providerId,
      message: `Simulated recharge confirmed for ${input.subscriberId} (sandbox mode).`,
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
      message: "Status polling is not available in sandbox mode.",
    };
  }

  async refreshSignal(input: {
    subscriberId: string;
    operatorId: DthOperatorId;
    refreshType?: "quick" | "heavy" | "stb_reset";
  }): Promise<ProviderSignalResult> {
    const mode = input.refreshType || "heavy";
    const token = crypto.randomBytes(4).toString("hex").toUpperCase();
    return {
      confirmed: false,
      status: "ACCEPTED",
      refreshType: mode,
      providerRef: `SIM-REF-${input.operatorId.toUpperCase()}-${token}`,
      isSimulated: true,
      providerId: this.providerId,
      message: `Sandbox ${mode} refresh accepted for ${DTH_OPERATOR_MAP[input.operatorId].shortName} (${input.subscriberId}). Not sent to a physical Set-Top Box.`,
    };
  }
}
