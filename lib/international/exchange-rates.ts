import type { CurrencyCode } from "@/lib/international/config";

/**
 * Fallback exchange rates relative to USD.
 *
 * These are only the LAST-resort values when no override is configured. The
 * active rates can be overridden without a redeploy via environment variables
 * (see `resolveUsdBaseRates`), so a stale hardcoded rate never silently
 * mis-states a converted price:
 *
 * - `EXCHANGE_RATES_JSON` — a JSON object of `{ "EGP": 49.1, "EUR": 0.93 }`
 *   where each value is the number of that currency per 1 USD.
 * - `USD_EGP_RATE` — convenience override for the single most-used pair.
 *
 * Values are USD-based: `amountUsd = amount / rate[from]`.
 */
const DEFAULT_USD_BASE_RATES: Readonly<Record<CurrencyCode, number>> = {
  USD: 1,
  EUR: 0.92,
  GBP: 0.79,
  AED: 3.67,
  SAR: 3.75,
  EGP: 48.5,
  CAD: 1.36,
};

const RATE_CODES = Object.keys(DEFAULT_USD_BASE_RATES) as CurrencyCode[];

function readPositiveNumber(raw: unknown): number | null {
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value;
}

function applyRateOverrides(
  rates: Record<CurrencyCode, number>,
  env: NodeJS.ProcessEnv,
): void {
  const json = env.EXCHANGE_RATES_JSON;
  if (json && json.trim()) {
    try {
      const parsed: unknown = JSON.parse(json);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [code, raw] of Object.entries(parsed as Record<string, unknown>)) {
          const upper = code.trim().toUpperCase() as CurrencyCode;
          if (!RATE_CODES.includes(upper) || upper === "USD") continue;
          const value = readPositiveNumber(raw);
          if (value !== null) rates[upper] = value;
        }
      }
    } catch {
      // Malformed override must never crash pricing — keep the defaults.
    }
  }

  const egp = readPositiveNumber(env.USD_EGP_RATE);
  if (egp !== null) rates.EGP = egp;
}

/** Build the active USD-based rate table from the given environment. */
export function resolveUsdBaseRates(
  env: NodeJS.ProcessEnv = process.env,
): Readonly<Record<CurrencyCode, number>> {
  const rates: Record<CurrencyCode, number> = { ...DEFAULT_USD_BASE_RATES };
  applyRateOverrides(rates, env);
  return rates;
}

let activeRates: Readonly<Record<CurrencyCode, number>> | null = null;

function getActiveRates(): Readonly<Record<CurrencyCode, number>> {
  if (!activeRates) activeRates = resolveUsdBaseRates();
  return activeRates;
}

/** Test-only: forget the memoized env-derived rates. */
export function resetExchangeRatesForTests(): void {
  activeRates = null;
}

export type LiveExchangeRateProvider = {
  getRate: (from: CurrencyCode, to: CurrencyCode) => Promise<number>;
};

/** Synchronous conversion using the active rates (USD pivot). */
export function convertAmount(
  amount: number,
  from: CurrencyCode,
  to: CurrencyCode
): number {
  if (from === to) return amount;
  const rates = getActiveRates();
  const usd = amount / rates[from];
  return Math.round(usd * rates[to] * 100) / 100;
}

/** Architecture hook for live rates — swap implementation without changing callers. */
export async function getLiveExchangeRate(
  from: CurrencyCode,
  to: CurrencyCode,
  provider?: LiveExchangeRateProvider
): Promise<number> {
  if (provider) {
    return provider.getRate(from, to);
  }
  const rates = getActiveRates();
  return rates[to] / rates[from];
}

export function getStaticRates(): Readonly<Record<CurrencyCode, number>> {
  return getActiveRates();
}
