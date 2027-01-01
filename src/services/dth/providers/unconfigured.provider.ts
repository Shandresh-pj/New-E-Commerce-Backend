import { DthOperatorId } from "../dth.constants";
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

const NOT_CONFIGURED_MSG =
  "Live DTH provider API credentials are not configured. Set DTH_PROVIDER and provider keys in backend .env (see .env.example).";

export class UnconfiguredDthProvider implements IDthProviderAdapter {
  readonly providerId = "unconfigured" as const;
  readonly displayName = "No Live Provider Configured";
  readonly isLive = false;
  readonly capabilities: DthProviderCapabilities = {
    detectOperator: false,
    lookupSubscriber: false,
    getSubscription: false,
    getPlans: false,
    getChannels: false,
    getLastRecharge: false,
    getTransactionHistory: false,
    executeRecharge: false,
    checkTransactionStatus: false,
    refreshSignal: false,
    supportedRefreshTypes: [],
    refreshStatusTracking: false,
  };

  async detectOperator(): Promise<ProviderDetectionResult> {
    return {
      supported: false,
      operatorId: null,
      operatorName: null,
      source: "unavailable",
      providerId: this.providerId,
      fetchedAt: new Date().toISOString(),
      message: NOT_CONFIGURED_MSG,
      errorCode: "PROVIDER_NOT_CONFIGURED",
      retryable: false,
    };
  }

  async lookupSubscriber(
    _subscriberId: string,
    _operatorId?: DthOperatorId
  ): Promise<ProviderSubscriberDetails | null> {
    return null;
  }

  async getLastRecharge() {
    return {
      amount: null,
      date: null,
      source: "unavailable" as const,
      message: NOT_CONFIGURED_MSG,
    };
  }

  async getPlans(operatorId: DthOperatorId): Promise<ProviderPlansResult> {
    return {
      supported: false,
      operatorId,
      plans: [],
      source: "unavailable",
      providerId: this.providerId,
      fetchedAt: new Date().toISOString(),
      message: NOT_CONFIGURED_MSG,
      errorCode: "PROVIDER_NOT_CONFIGURED",
      retryable: false,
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
      message: NOT_CONFIGURED_MSG,
    };
  }

  async getTransactionHistory(): Promise<ProviderHistoryResult> {
    return {
      supported: false,
      transactions: [],
      source: "unavailable",
      providerId: this.providerId,
      fetchedAt: new Date().toISOString(),
      message: NOT_CONFIGURED_MSG,
    };
  }

  async executeRecharge(): Promise<ProviderRechargeResult> {
    return {
      confirmed: false,
      isSimulated: false,
      providerRef: "",
      providerId: this.providerId,
      message: "Live DTH recharge gateway is not configured. Recharge was not processed.",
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
      message: NOT_CONFIGURED_MSG,
    };
  }

  async refreshSignal(): Promise<ProviderSignalResult> {
    return {
      confirmed: false,
      status: "NOT_CONFIGURED",
      providerRef: null,
      isSimulated: false,
      providerId: this.providerId,
      message: "Real refresh integration is not configured for this operator.",
    };
  }
}
