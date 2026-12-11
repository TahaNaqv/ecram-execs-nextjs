export const CLOSE_PROTECTION_TIER_KEYS = [
  "cp_8h_1officer",
  "cp_12h_1officer",
  "cp_24h_2officers",
  "cp_advance_risk",
  "cp_risk_assessment_addon",
] as const;

export type CloseProtectionTierKey = (typeof CLOSE_PROTECTION_TIER_KEYS)[number];
export type CloseProtectionPricedKey = Exclude<CloseProtectionTierKey, "cp_24h_2officers">;
export type CloseProtectionRateOverrides = Partial<Record<CloseProtectionPricedKey, number>>;

export const CLOSE_PROTECTION_VAT_RATE = 0.21;
export const CLOSE_PROTECTION_SETTINGS_KEY = "close_protection_rates";
export const CLOSE_PROTECTION_SETTINGS_TAG = "close-protection-settings";

export type CloseProtectionTierDef = {
  key: CloseProtectionTierKey;
  /** Default rate in euro cents excl. VAT, or null for custom/on-request quotes. */
  defaultCents: number | null;
  /** Base rate where pricing starts from the configured figure. */
  fromRate: boolean;
  /** Custom quote that triggers manual confirmation with pending payment. */
  onRequest: boolean;
  hours: number | null;
  officers: number | null;
};

export const CLOSE_PROTECTION_TIERS: Record<CloseProtectionTierKey, CloseProtectionTierDef> = {
  cp_8h_1officer: {
    key: "cp_8h_1officer",
    defaultCents: 60000,
    fromRate: false,
    onRequest: false,
    hours: 8,
    officers: 1,
  },
  cp_12h_1officer: {
    key: "cp_12h_1officer",
    defaultCents: 90000,
    fromRate: true,
    onRequest: false,
    hours: 12,
    officers: 1,
  },
  cp_24h_2officers: {
    key: "cp_24h_2officers",
    defaultCents: null,
    fromRate: false,
    onRequest: true,
    hours: 24,
    officers: 1,
  },
  cp_advance_risk: {
    key: "cp_advance_risk",
    defaultCents: 120000,
    fromRate: false,
    onRequest: false,
    hours: 8,
    officers: 2,
  },
  cp_risk_assessment_addon: {
    key: "cp_risk_assessment_addon",
    defaultCents: 36000,
    fromRate: false,
    onRequest: false,
    hours: null,
    officers: null,
  },
};

export const DEFAULT_CLOSE_PROTECTION_LABELS: Record<CloseProtectionTierKey, string> = {
  cp_8h_1officer: "One Close Protection Officer (8 Hours)",
  cp_12h_1officer: "One Close Protection Officer (12 Hours)",
  cp_24h_2officers: "Close Protection Officer (24 Hour Coverage)",
  cp_advance_risk: "Two Close Protection Officers (8 Hours)",
  cp_risk_assessment_addon: "Security Advance Planning & Risk Assessment",
};

export type CloseProtectionPackageDef = {
  key: CloseProtectionTierKey;
  aliasKeys: readonly string[];
  title: string;
  rateLabel: string;
  defaultExclVat: number | null;
  onRequest: boolean;
  fromRate: boolean;
};

export const CLOSE_PROTECTION_PACKAGES: readonly CloseProtectionPackageDef[] = [
  {
    key: "cp_8h_1officer",
    aliasKeys: ["1_officer_8h"],
    title: "One Close Protection Officer 8 Hours",
    rateLabel: "€600",
    defaultExclVat: 600,
    onRequest: false,
    fromRate: false,
  },
  {
    key: "cp_12h_1officer",
    aliasKeys: ["1_officer_12h"],
    title: "One Close Protection Officer 12 Hours",
    rateLabel: "From €900",
    defaultExclVat: 900,
    onRequest: false,
    fromRate: true,
  },
  {
    key: "cp_24h_2officers",
    aliasKeys: ["24h_coverage"],
    title: "Close Protection Officer 24 Hour Coverage",
    rateLabel: "On Request",
    defaultExclVat: null,
    onRequest: true,
    fromRate: false,
  },
  {
    key: "cp_advance_risk",
    aliasKeys: ["2_officers_8h"],
    title: "Two Close Protection Officers 8 Hours",
    rateLabel: "€1,200",
    defaultExclVat: 1200,
    onRequest: false,
    fromRate: false,
  },
  {
    key: "cp_risk_assessment_addon",
    aliasKeys: ["advance_planning"],
    title: "Security Advance Planning & Risk Assessment",
    rateLabel: "€360",
    defaultExclVat: 360,
    onRequest: false,
    fromRate: false,
  },
];

const PACKAGE_BY_KEY = new Map<CloseProtectionTierKey, CloseProtectionPackageDef>(
  CLOSE_PROTECTION_PACKAGES.map((pkg) => [pkg.key, pkg]),
);

const ALIAS_TO_TIER = new Map<string, CloseProtectionTierKey>(
  CLOSE_PROTECTION_PACKAGES.flatMap((pkg) => pkg.aliasKeys.map((alias) => [alias, pkg.key] as const)),
);

export const CUSTOM_CLOSE_PROTECTION_ALERT =
  "Custom rate required for 24-Hour Close Protection (On Request). Please set the final security fare before approving or issuing a payment link.";

export type CloseProtectionPriceLine = {
  key: CloseProtectionTierKey;
  /** Rate in cents excl. VAT (0 when onRequest). */
  amount: number;
  vatRate: number;
  vat: number;
  onRequest: boolean;
  fromRate: boolean;
};

export type CloseProtectionNames = Partial<Record<CloseProtectionTierKey, string>> & {
  closeProtectionPrefix?: string;
  closeProtectionOnRequest?: string;
  closeProtectionFromPrefix?: string;
};

export function isCloseProtectionTier(value: unknown): value is CloseProtectionTierKey {
  return typeof value === "string" && (CLOSE_PROTECTION_TIER_KEYS as readonly string[]).includes(value);
}

export function normalizeCloseProtectionTier(value: unknown): CloseProtectionTierKey | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "none") return null;
  if (isCloseProtectionTier(trimmed)) return trimmed;
  return ALIAS_TO_TIER.get(trimmed.toLowerCase()) ?? null;
}

export function closeProtectionPackageTitle(tier: CloseProtectionTierKey): string {
  return PACKAGE_BY_KEY.get(tier)?.title ?? DEFAULT_CLOSE_PROTECTION_LABELS[tier];
}

export function matchCloseProtectionPackage(rawValue: unknown): CloseProtectionPackageDef | null {
  if (typeof rawValue !== "string") return null;
  const hay = rawValue.toLowerCase().trim();
  if (!hay || hay === "none") return null;
  const exact = normalizeCloseProtectionTier(hay);
  if (exact) return PACKAGE_BY_KEY.get(exact) ?? null;
  if (hay.includes("24h") || hay.includes("24 hour") || hay.includes("24-hour") || hay.includes("on_request") || hay.includes("on-request")) {
    return PACKAGE_BY_KEY.get("cp_24h_2officers") ?? null;
  }
  if (hay.includes("risk assessment") || hay.includes("advance planning") || hay.includes("advance_planning") || hay.includes("risk_assessment")) {
    return PACKAGE_BY_KEY.get("cp_risk_assessment_addon") ?? null;
  }
  if (hay.includes("2_officers") || hay.includes("two close protection")) {
    return PACKAGE_BY_KEY.get("cp_advance_risk") ?? null;
  }
  if (hay.includes("12h") || hay.includes("12 hours") || hay.includes("12-hour")) {
    return PACKAGE_BY_KEY.get("cp_12h_1officer") ?? null;
  }
  if (hay.includes("8h") || hay.includes("one close protection") || hay.includes("8 hours") || hay.includes("8-hour")) {
    return PACKAGE_BY_KEY.get("cp_8h_1officer") ?? null;
  }
  return null;
}

function storedCents(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.round(value);
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed);
  }
  return 0;
}

/** Close Protection already stored on a booking price, in euro cents excl. VAT. Extras win over the summary fields. */
export function closeProtectionNetCentsFromPrice(price: {
  extras?: unknown;
  customSecurityCents?: unknown;
  closeProtectionRateCents?: unknown;
} | null | undefined): number {
  if (!price) return 0;
  const extras = Array.isArray(price.extras) ? price.extras : [];
  const fromExtras = extras.reduce((sum, line) => {
    if (!isCloseProtectionExtraLine(line) || !line || typeof line !== "object") return sum;
    return sum + storedCents((line as { amount?: unknown }).amount);
  }, 0);
  if (fromExtras > 0) return fromExtras;
  return storedCents(price.customSecurityCents) || storedCents(price.closeProtectionRateCents);
}

export function isCloseProtectionExtraLine(line: unknown): boolean {
  if (!line || typeof line !== "object") return false;
  const rec = line as Record<string, unknown>;
  const key = String(rec.key ?? "").toLowerCase();
  if (isCloseProtectionTier(key) || ALIAS_TO_TIER.has(key)) return true;
  return (
    key.includes("close_protection") ||
    key.includes("close-protection") ||
    key.includes("closeprotection") ||
    key.includes("security") ||
    key.includes("officer")
  );
}

/** True when a stored quote request carries Close Protection in any supported column or JSON shape. */
export function requestHasCloseProtection(request: {
  closeProtection?: unknown;
  closeProtectionTier?: unknown;
  priceEstimate?: unknown;
} | null | undefined): boolean {
  if (!request) return false;
  if (request.closeProtection === true) return true;
  if (Array.isArray(request.closeProtection) && request.closeProtection.length > 0) return true;
  if (request.closeProtection && typeof request.closeProtection === "object") return true;
  if (normalizeCloseProtectionTier(request.closeProtectionTier)) return true;
  const price = request.priceEstimate;
  if (!price || typeof price !== "object") return false;
  const record = price as Record<string, unknown>;
  if (normalizeCloseProtectionTier(record.closeProtectionTier)) return true;
  if (record.closeProtectionSelected === true) return true;
  if (Array.isArray(record.closeProtection) && record.closeProtection.length > 0) return true;
  if (record.closeProtection && typeof record.closeProtection === "object") return true;
  if (Array.isArray(record.extras) && record.extras.some(isCloseProtectionExtraLine)) return true;
  return false;
}

export function normalizeCloseProtectionRateOverrides(raw: unknown): CloseProtectionRateOverrides {
  if (!raw || typeof raw !== "object") return {};
  const source = raw as Record<string, unknown>;
  const out: CloseProtectionRateOverrides = {};
  for (const key of CLOSE_PROTECTION_TIER_KEYS) {
    if (key === "cp_24h_2officers") continue;
    const val = source[key];
    if (typeof val === "number" && Number.isFinite(val) && val > 0) {
      out[key] = Math.round(val);
    }
  }
  return out;
}

export function closeProtectionPricedDefaults(): Record<CloseProtectionPricedKey, number> {
  return {
    cp_8h_1officer: CLOSE_PROTECTION_TIERS.cp_8h_1officer.defaultCents!,
    cp_12h_1officer: CLOSE_PROTECTION_TIERS.cp_12h_1officer.defaultCents!,
    cp_advance_risk: CLOSE_PROTECTION_TIERS.cp_advance_risk.defaultCents!,
    cp_risk_assessment_addon: CLOSE_PROTECTION_TIERS.cp_risk_assessment_addon.defaultCents!,
  };
}

export function closeProtectionRateCents(
  key: CloseProtectionTierKey,
  overrides?: CloseProtectionRateOverrides | null,
): number | null {
  const def = CLOSE_PROTECTION_TIERS[key];
  if (def.onRequest || def.defaultCents == null) return null;
  const override = overrides?.[key as CloseProtectionPricedKey];
  if (typeof override === "number" && Number.isFinite(override) && override > 0) {
    return Math.round(override);
  }
  return def.defaultCents;
}

export function closeProtectionRequiresManualConfirmation(key: CloseProtectionTierKey | null | undefined): boolean {
  return Boolean(key && CLOSE_PROTECTION_TIERS[key]?.onRequest);
}

export function closeProtectionVatCents(amountCents: number): number {
  return Math.round(Math.max(0, amountCents) * CLOSE_PROTECTION_VAT_RATE);
}

export function priceCloseProtection(
  key: CloseProtectionTierKey | null | undefined,
  overrides?: CloseProtectionRateOverrides | null,
): CloseProtectionPriceLine | null {
  if (!key || !isCloseProtectionTier(key)) return null;
  const def = CLOSE_PROTECTION_TIERS[key];
  const rate = closeProtectionRateCents(key, overrides);
  if (def.onRequest || rate == null) {
    return {
      key,
      amount: 0,
      vatRate: CLOSE_PROTECTION_VAT_RATE,
      vat: 0,
      onRequest: true,
      fromRate: false,
    };
  }
  return {
    key,
    amount: rate,
    vatRate: CLOSE_PROTECTION_VAT_RATE,
    vat: closeProtectionVatCents(rate),
    onRequest: false,
    fromRate: def.fromRate,
  };
}

/** Formats cents cleanly (€600.00, €1,200.00) for dropdown option labels. */
export function formatCloseProtectionBadgeEuro(cents: number): string {
  const euros = cents / 100;
  return `€${new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(euros)}`;
}

/**
 * True when an "On Request" Close Protection package (e.g. 24-Hour Coverage) was selected and still needs Admin
 * to enter the custom security fare before the booking can be approved or a payment link sent.
 */
export function hasPendingOnRequestCloseProtection(
  booking: { priceEstimate?: unknown; quotedAmount?: string | number | null } | null | undefined,
  activeChargeCount = 0,
): boolean {
  if (!booking || activeChargeCount > 0) return false;
  const price = booking.priceEstimate;
  if (!price || typeof price !== "object") return false;
  const record = price as Record<string, unknown>;
  if (typeof record.customSecurityCents === "number" && record.customSecurityCents > 0) return false;
  if (Array.isArray(record.closeProtection)) {
    const hasPricedCp = record.closeProtection.some(
      (item) => item && typeof item === "object" && Number((item as { amountExclVat?: unknown }).amountExclVat ?? 0) > 0,
    );
    if (hasPricedCp) return false;
  }
  if (record.pricePending === true || record.requiresManualQuote === true || record.onRequest === true) return true;
  if (
    normalizeCloseProtectionTier(record.closeProtectionTier) === "cp_24h_2officers" &&
    record.onRequest !== false &&
    record.pricePending !== false
  ) {
    return true;
  }
  if (Array.isArray(record.extras)) {
    return record.extras.some(
      (line) =>
        line &&
        typeof line === "object" &&
        (line as { onRequest?: unknown; amount?: unknown }).onRequest === true &&
        Number((line as { amount?: unknown }).amount ?? 0) <= 0,
    );
  }
  return false;
}

/** Line item label for receipts & breakdowns: "Private Security: One Close Protection Officer (8 Hours)". */
export function closeProtectionLineLabel(
  key: CloseProtectionTierKey,
  names?: CloseProtectionNames | null,
  includePrefix = true,
): string {
  const optionLabel = names?.[key]?.trim() || DEFAULT_CLOSE_PROTECTION_LABELS[key];
  if (!includePrefix) return optionLabel;
  const prefix = names?.closeProtectionPrefix?.trim() || "Private Security";
  return `${prefix}: ${optionLabel}`;
}

/** Concise duration / scope label shown on receipts & invoices. */
export function closeProtectionHoursLabel(key: CloseProtectionTierKey): string {
  const def = CLOSE_PROTECTION_TIERS[key];
  if (def.hours != null) return `${def.hours} Hours`;
  return "Risk Assessment";
}
