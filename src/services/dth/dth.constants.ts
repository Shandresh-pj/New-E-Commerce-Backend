export const DTH_OPERATORS = [
  {
    id: "tataplay",
    name: "Tata Play",
    shortName: "Tata Play",
    subscriberIdLabel: "Subscriber ID",
    tollFree: "1800-208-6633",
    minLength: 10,
    maxLength: 10,
  },
  {
    id: "airtel",
    name: "Airtel Digital TV",
    shortName: "Airtel DTH",
    subscriberIdLabel: "Customer ID",
    tollFree: "1800-103-6065",
    minLength: 10,
    maxLength: 10,
  },
  {
    id: "dishtv",
    name: "Dish TV",
    shortName: "Dish TV",
    subscriberIdLabel: "VC Number",
    tollFree: "1800-258-3474",
    minLength: 10,
    maxLength: 11,
  },
  {
    id: "d2h",
    name: "d2h",
    shortName: "d2h",
    subscriberIdLabel: "Customer ID",
    tollFree: "1800-212-212",
    minLength: 9,
    maxLength: 11,
  },
  {
    id: "sundirect",
    name: "Sun Direct",
    shortName: "Sun Direct",
    subscriberIdLabel: "Smart Card Number",
    tollFree: "1800-123-7575",
    minLength: 10,
    maxLength: 11,
  },
] as const;

export type DthOperatorId = (typeof DTH_OPERATORS)[number]["id"];

export const DTH_OPERATOR_IDS: DthOperatorId[] = DTH_OPERATORS.map((o) => o.id);

export const DTH_OPERATOR_MAP = Object.fromEntries(
  DTH_OPERATORS.map((o) => [o.id, o])
) as Record<DthOperatorId, (typeof DTH_OPERATORS)[number]>;

export const DTH_BILLING = {
  BASE_NCF: 130, // Monthly Network Capacity Fee for up to 100 SD channels (before GST)
  GST_RATE: 0.18,
  DEFAULT_DEALER_COMMISSION_RATE: 0.025, // 2.5%
  MIN_RECHARGE_AMOUNT: 100,
  MAX_RECHARGE_AMOUNT: 50000,
  MIN_WALLET_TOPUP: 100,
  MAX_WALLET_TOPUP: 100000,
} as const;

export interface DthPromoRule {
  code: string;
  discountType: "flat" | "percent";
  value: number;
  minAmount: number;
  maxDiscount?: number;
}

export const DTH_PROMO_CODES: DthPromoRule[] = [
  {
    code: "DTH50",
    discountType: "flat",
    value: 50,
    minAmount: 399,
  },
  {
    code: "FIRST100",
    discountType: "flat",
    value: 100,
    minAmount: 999,
  },
  {
    code: "SAVE10",
    discountType: "percent",
    value: 10,
    minAmount: 299,
    maxDiscount: 150,
  },
];

export const DTH_ALLOWED_REGISTER_TYPES = ["Dth-Delar", "Dth-Customer"] as const;
export type DthAccountType = (typeof DTH_ALLOWED_REGISTER_TYPES)[number];

export function detectDthOperator(raw: string): DthOperatorId {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.startsWith("015") || digits.startsWith("025")) return "dishtv";
  if (digits.startsWith("41") || digits.startsWith("42")) return "sundirect";
  if (digits.startsWith("3")) return "airtel";
  if (digits.startsWith("1")) return "tataplay";
  return "d2h";
}

export function roundMoney(value: number): number {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

export function calculatePackTotals(packMonthlyPrice: number, addonSum: number) {
  const ncf = DTH_BILLING.BASE_NCF;
  const subtotal = roundMoney(ncf + packMonthlyPrice + addonSum);
  const gst = roundMoney(subtotal * DTH_BILLING.GST_RATE);
  const total = Math.round(subtotal + gst);
  return { ncf, packPrice: roundMoney(packMonthlyPrice), addonSum: roundMoney(addonSum), subtotal, gst, total };
}

export function calculateValidityDays(amount: number, monthlyBurn: number): number {
  const safeBurn = Math.max(1, Number(monthlyBurn) || 300);
  const daily = safeBurn / 30;
  return Math.max(1, Math.round(Number(amount) / daily));
}

export function resolvePromoDiscount(amount: number, promoCode?: string | null): { code: string | null; discount: number } {
  const cleanCode = String(promoCode || "").trim().toUpperCase();
  if (!cleanCode) return { code: null, discount: 0 };

  const rule = DTH_PROMO_CODES.find((p) => p.code === cleanCode);
  if (!rule) return { code: null, discount: 0 };
  if (amount < rule.minAmount) return { code: null, discount: 0 };

  if (rule.discountType === "flat") {
    return { code: rule.code, discount: Math.min(amount - 1, rule.value) };
  }

  const raw = Math.round((amount * rule.value) / 100);
  const capped = rule.maxDiscount ? Math.min(raw, rule.maxDiscount) : raw;
  return { code: rule.code, discount: Math.min(amount - 1, capped) };
}
