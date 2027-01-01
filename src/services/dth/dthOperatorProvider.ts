import { DthOperatorId } from "./dth.constants";
import {
  DthDataSource,
  DthRefreshStatus,
  DthRefreshType,
  IDthProviderAdapter,
  ProviderSignalResult,
} from "./providers/dth-provider.interface";
import { resolveDthProvider } from "./providers/provider-registry";

export interface OperatorLookupResult {
  subscriberId: string;
  operatorId: DthOperatorId;
  customerName: string;
  mobileMasked: string;
  city: string;
  vcNumber: string;
  stbModel: string;
  boxStatus: "Active" | "Low Balance" | "Suspended";
  signalQuality: number;
  balance: number;
  validUntil: string;
  monthlyBurn: number;
  activePackName: string;
  addonCount: number;
  channelCount: number;
  lastRechargeDate: string;
  lastRechargeAmount: number;
  recommendedAmount: number;
  isSimulated: boolean;
  source?: DthDataSource;
}

export interface OperatorRechargeResult {
  confirmed: boolean;
  isSimulated: boolean;
  providerRef: string;
  message: string;
}

export interface OperatorSignalResult {
  confirmed: boolean;
  status: DthRefreshStatus;
  providerRef?: string | null;
  providerId: string;
  isSimulated: boolean;
  message: string;
}

export interface IDthOperatorProvider {
  readonly isLive: boolean;
  lookupSubscriber(
    subscriberId: string,
    operatorId?: DthOperatorId
  ): Promise<OperatorLookupResult | null>;
  executeRecharge(input: {
    subscriberId: string;
    operatorId: DthOperatorId;
    amount: number;
    referenceId: string;
  }): Promise<OperatorRechargeResult>;
  refreshSignal(input: {
    subscriberId: string;
    operatorId: DthOperatorId;
    refreshType?: DthRefreshType;
    idempotencyKey?: string;
  }): Promise<OperatorSignalResult>;
}

/**
 * Backward-compatible facade over the new capability-aware provider registry.
 * Existing callers keep working without changing their signatures.
 */
class LegacyOperatorProviderFacade implements IDthOperatorProvider {
  private readonly adapter: IDthProviderAdapter;

  constructor(adapter: IDthProviderAdapter) {
    this.adapter = adapter;
  }

  get isLive(): boolean {
    return this.adapter.isLive;
  }

  async lookupSubscriber(
    subscriberId: string,
    preferredOperator?: DthOperatorId
  ): Promise<OperatorLookupResult | null> {
    const info = await this.adapter.lookupSubscriber(subscriberId, preferredOperator);
    if (!info || info.source === "unavailable") return null;

    return {
      subscriberId: info.subscriberId,
      operatorId: info.operatorId,
      customerName: info.customerName || "Not available from provider",
      mobileMasked: info.mobileMasked || "",
      city: info.city || "",
      vcNumber: info.vcNumber || "",
      stbModel: info.stbModel || "",
      boxStatus: info.boxStatus === "Unknown" ? "Active" : info.boxStatus,
      signalQuality: info.signalQuality ?? 0,
      balance: info.balance ?? 0,
      validUntil: info.validUntil || new Date().toISOString(),
      monthlyBurn: info.monthlyBurn ?? 0,
      activePackName: info.activePackName || "Not available from provider",
      addonCount: info.addonCount ?? 0,
      channelCount: info.channelCount ?? 0,
      lastRechargeDate: info.lastRechargeDate || "",
      lastRechargeAmount: info.lastRechargeAmount ?? 0,
      recommendedAmount: info.recommendedAmount ?? 0,
      isSimulated: info.isSimulated,
      source: info.source,
    };
  }

  async executeRecharge(input: {
    subscriberId: string;
    operatorId: DthOperatorId;
    amount: number;
    referenceId: string;
  }): Promise<OperatorRechargeResult> {
    const res = await this.adapter.executeRecharge(input);
    return {
      confirmed: res.confirmed,
      isSimulated: res.isSimulated,
      providerRef: res.providerRef,
      message: res.message,
    };
  }

  async refreshSignal(input: {
    subscriberId: string;
    operatorId: DthOperatorId;
    refreshType?: DthRefreshType;
    idempotencyKey?: string;
  }): Promise<OperatorSignalResult> {
    const res: ProviderSignalResult = await this.adapter.refreshSignal(input);
    return {
      confirmed: res.confirmed,
      status: res.status,
      providerRef: res.providerRef || null,
      providerId: res.providerId,
      isSimulated: res.isSimulated,
      message: res.message,
    };
  }
}

export function getDthProviderAdapter(): IDthProviderAdapter {
  return resolveDthProvider();
}

export function getDthOperatorProvider(): IDthOperatorProvider {
  return new LegacyOperatorProviderFacade(resolveDthProvider());
}
