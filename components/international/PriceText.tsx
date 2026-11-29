"use client";

import { useLocale } from "next-intl";
import type { Locale } from "@/i18n/config";
import { useIntlPreferences } from "@/components/international/IntlPreferencesProvider";
import {
  toArabicPriceParts,
  toLatinNumerals,
} from "@/lib/international/arabic-numerals";
import { isSupportedCurrency } from "@/lib/international/config";
import { formatCurrency as formatCurrencyValue } from "@/lib/international/format";

type PriceTextProps = {
  amount: number;
  currency?: string;
  className?: string;
};

export default function PriceText({ amount, currency, className }: PriceTextProps) {
  const locale = useLocale() as Locale;
  const { currency: activeCurrency } = useIntlPreferences();
  const priceCurrency =
    currency && isSupportedCurrency(currency) ? currency : activeCurrency.code;

  if (locale !== "ar") {
    const formatted = formatCurrencyValue(amount, priceCurrency, { locale: "en" });
    return <span className={className}>{toLatinNumerals(formatted)}</span>;
  }

  const parts = toArabicPriceParts(amount, priceCurrency, {
    maximumFractionDigits: priceCurrency === "USD" ? 2 : 0,
  });
  return (
    <span className={className} dir="rtl" style={{ display: "inline-block" }}>
      <span style={{ direction: "ltr", display: "inline-block" }}>{parts.number}</span>
      <span style={{ marginRight: 4 }}>{parts.symbol}</span>
    </span>
  );
}