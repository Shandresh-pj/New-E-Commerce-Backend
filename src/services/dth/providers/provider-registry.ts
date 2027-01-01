import { DatayugeProvider } from "./datayuge.provider";
import {
  DthProviderCapabilities,
  DthProviderId,
  getProviderTimeoutMs,
  IDthProviderAdapter,
} from "./dth-provider.interface";
import { SandboxDthProvider } from "./sandbox.provider";
import { UnconfiguredDthProvider } from "./unconfigured.provider";
import { getWay2ApiTelemetry, Way2ApiProvider } from "./way2api.provider";

function hasDatayugeCredentials(): boolean {
  return Boolean(String(process.env.DATAYUGE_API_KEY || "").trim());
}

function hasWay2ApiCredentials(): boolean {
  return Boolean(String(process.env.WAY2API_API_KEY || "").trim());
}

export interface DthProviderDiagnostics {
  configuredProvider: string;
  providerId: DthProviderId;
  displayName: string;
  isLive: boolean;
  status: "configured" | "sandbox" | "unavailable";
  available: boolean;
  missingEnvVars: string[];
  timeoutMs: number;
  capabilities: DthProviderCapabilities;
  lastSuccessfulRequestAt?: string | null;
  lastErrorAt?: string | null;
  lastErrorCode?: string | null;
  lastErrorMessage?: string | null;
}

/**
 * Selects the configured DTH provider adapter purely from environment variables.
 * Never silently falls back to fake/sandbox data when credentials are missing.
 */
export function resolveDthProvider(): IDthProviderAdapter {
  const configured = String(process.env.DTH_PROVIDER || "").trim().toLowerCase();
  const isProd = process.env.NODE_ENV === "production";

  if (configured === "datayuge") {
    return hasDatayugeCredentials() ? new DatayugeProvider() : new UnconfiguredDthProvider();
  }

  if (configured === "way2api") {
    return hasWay2ApiCredentials() ? new Way2ApiProvider() : new UnconfiguredDthProvider();
  }

  if (configured === "sandbox") {
    if (!isProd || String(process.env.DTH_ALLOW_SANDBOX_RECHARGE || "false").toLowerCase() === "true") {
      return new SandboxDthProvider();
    }
    return new UnconfiguredDthProvider();
  }

  if (configured === "unconfigured") {
    return new UnconfiguredDthProvider();
  }

  // Auto-select ONLY verified live providers if credentials are configured.
  if (hasDatayugeCredentials()) return new DatayugeProvider();
  if (hasWay2ApiCredentials()) return new Way2ApiProvider();

  return new UnconfiguredDthProvider();
}

/**
 * Safe diagnostics for startup logs and admin health checks.
 * Reports ONLY variable names and status flags — NEVER secret values.
 */
export function getDthProviderDiagnostics(): DthProviderDiagnostics {
  const configured = String(process.env.DTH_PROVIDER || "").trim().toLowerCase() || "unset";
  const adapter = resolveDthProvider();
  const missingEnvVars: string[] = [];

  if (configured === "datayuge") {
    if (!String(process.env.DATAYUGE_API_KEY || "").trim()) missingEnvVars.push("DATAYUGE_API_KEY");
  } else if (configured === "way2api") {
    if (!String(process.env.WAY2API_API_KEY || "").trim()) missingEnvVars.push("WAY2API_API_KEY");
  } else if (adapter.providerId === "unconfigured") {
    if (configured === "unset" || configured === "unconfigured") {
      missingEnvVars.push("DTH_PROVIDER");
    }
    missingEnvVars.push(
      "DATAYUGE_API_KEY",
      "WAY2API_API_KEY"
    );
  }

  const status: DthProviderDiagnostics["status"] =
    adapter.providerId === "unconfigured"
      ? "unavailable"
      : adapter.isLive
        ? "configured"
        : "sandbox";

  const telemetry = adapter.providerId === "way2api" ? getWay2ApiTelemetry() : null;

  return {
    configuredProvider: configured,
    providerId: adapter.providerId,
    displayName: adapter.displayName,
    isLive: adapter.isLive,
    status,
    available: adapter.providerId !== "unconfigured",
    missingEnvVars,
    timeoutMs: getProviderTimeoutMs(),
    capabilities: adapter.capabilities,
    ...(telemetry || {}),
  };
}
