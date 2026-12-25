"use client";

import { useTranslations } from "next-intl";
import { ExternalLink, Tag, TrendingDown, Trophy, ChevronRight } from "lucide-react";
import { Link } from "@/i18n/navigation";
import StoreLogo from "@/components/StoreLogo";
import { buildAffiliateRedirectPath } from "@/lib/affiliate/generate";
import { isValidProductDestinationUrl } from "@/lib/affiliate/product-url";
import { buildSmartModelQuery } from "@/lib/search/model-matcher";
import { useIntlPreferences } from "@/components/international/IntlPreferencesProvider";
import type { CompareOffer } from "@/services/compare";

type PriceComparisonTableProps = {
  offers: CompareOffer[];
  productId: string;
  onShopClick?: (storeName: string) => void;
};

export default function PriceComparisonTable({
  offers,
  productId,
  onShopClick,
}: PriceComparisonTableProps) {
  const t = useTranslations("product");
  const tCommon = useTranslations("common");
  const { formatPrice } = useIntlPreferences();

  if (offers.length === 0) return null;

  return (
    <div className="price-comparison-wrap">
      <table className="price-comparison-table">
        <thead>
          <tr>
            <th scope="col">{t("tableStore")}</th>
            <th scope="col">{tCommon("price")}</th>
            <th scope="col">{tCommon("discount")}</th>
            <th scope="col">{t("tableStock")}</th>
            <th scope="col" className="price-comparison-action-col">
              {t("tableAction")}
            </th>
          </tr>
        </thead>
        <tbody>
          {offers.map((offer) => {
            const storeName = offer.store?.name ?? tCommon("stores");
            // NEVER fall back to a merchant homepage or an internal product path.
            // Only a real product-level external URL is an acceptable Shop target.
            const hasValidDestination = isValidProductDestinationUrl(offer.externalUrl);
            const shopUrl =
              hasValidDestination && offer.externalUrl
                ? buildAffiliateRedirectPath({
                    productId,
                    storeSlug: offer.store?.slug ?? offer.provider ?? "store",
                    destinationUrl: offer.externalUrl,
                    source: "compare_table",
                    countryCode: offer.countryCode ?? undefined,
                  })
                : null;
            return (
              <tr
                key={offer.id}
                className={offer.isLowest ? "price-comparison-row-cheapest" : undefined}
              >
                <td>
                  <div className="price-comparison-store">
                    <StoreLogo
                      slug={offer.store?.slug ?? offer.provider}
                      name={storeName}
                      logoUrl={offer.store?.logoUrl}
                      logoInitial={offer.store?.logoInitial}
                      alt={storeName}
                      className="price-comparison-store-logo"
                      fallbackClassName="price-comparison-store-initial"
                    />
                    <span>{storeName}</span>
                    {offer.isLowest && (
                      <span className="price-comparison-badge price-comparison-badge-cheapest">
                        <Trophy size={12} />
                        {t("cheapest")}
                      </span>
                    )}
                    {offer.isHighestDiscount && offer.discountPercent > 0 && (
                      <span className="price-comparison-badge price-comparison-badge-discount">
                        <Tag size={12} />
                        {t("bestDeal")}
                      </span>
                    )}
                  </div>
                </td>
                <td>
                  <span className="price-comparison-price">
                    {formatPrice(offer.price, offer.currency)}
                  </span>
                  {(offer.originalPrice ?? 0) > offer.price && (
                    <span className="price-comparison-original">
                      {formatPrice(offer.originalPrice ?? offer.price, offer.currency)}
                    </span>
                  )}
                </td>
                <td>
                  {offer.discountPercent > 0 ? (
                    <span className="price-comparison-discount">-{offer.discountPercent}%</span>
                  ) : (
                    <span className="price-comparison-no-discount">—</span>
                  )}
                </td>
                <td>
                  <span className={offer.inStock ? "price-comparison-in-stock" : "price-comparison-oos"}>
                    {offer.inStock ? tCommon("inStock") : tCommon("outOfStock")}
                  </span>
                </td>
                <td>
                  {shopUrl ? (
                    <a
                      href={shopUrl}
                      target="_blank"
                      rel="noopener noreferrer sponsored"
                      className="price-comparison-shop-link"
                      onClick={() => onShopClick?.(storeName)}
                    >
                      {t("shop")}
                      <ExternalLink size={12} />
                    </a>
                  ) : (
                    <span className="price-comparison-unavailable">
                      {t("shopUnavailable")}
                    </span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

type ComparePriceSummaryProps = {
  lowestPrice: number;
  highestDiscount: number;
  providerCount: number;
  cheapestStoreName: string;
  savingsVsHighest: number;
  savingsPercent?: number;
  /** Source currency of the aggregate stat values (defaults to USD). */
  currency?: string;
};

export function ComparePriceSummary({
  lowestPrice,
  highestDiscount,
  providerCount,
  cheapestStoreName,
  savingsVsHighest,
  savingsPercent,
  currency = "USD",
}: ComparePriceSummaryProps) {
  const t = useTranslations("product");
  const { formatPrice } = useIntlPreferences();

  return (
    <div className="compare-price-summary">
      <div className="compare-price-stat">
        <span className="compare-price-stat-label">{t("lowestPrice")}</span>
        <span className="compare-price-stat-value">
          {formatPrice(lowestPrice, currency)}
        </span>
        <span className="compare-price-stat-meta">
          {t("atStore", { store: cheapestStoreName })}
        </span>
      </div>
      <div className="compare-price-stat">
        <span className="compare-price-stat-label">{t("highestDiscount")}</span>
        <span className="compare-price-stat-value">-{highestDiscount}%</span>
        <span className="compare-price-stat-meta">
          <TrendingDown size={14} />
          {t("acrossStores", { count: providerCount })}
        </span>
      </div>
      {savingsVsHighest > 0 && (
        <div className="compare-price-stat">
          <span className="compare-price-stat-label">{t("youSaveUpTo")}</span>
          <span className="compare-price-stat-value">
            {formatPrice(savingsVsHighest, currency)}
          </span>
          <span className="compare-price-stat-meta">
            {savingsPercent
              ? t("vsHighestPercent", { percent: savingsPercent })
              : t("vsHighest")}
          </span>
        </div>
      )}
    </div>
  );
}

export function ComparePricesButton({
  productId,
  productName,
  className = "deal-compare-btn",
  onClick,
}: {
  productId: string;
  productName?: string;
  className?: string;
  onClick?: () => void;
}) {
  const t = useTranslations("product");
  const compareQuery = productName?.trim()
    ? buildSmartModelQuery(productName) || productName.trim()
    : "";
  // Always carry the exact target identity so /compare can focus THAT product
  // across stores instead of showing generic catalogue comparisons.
  const compareParams = new URLSearchParams();
  if (compareQuery) compareParams.set("q", compareQuery);
  if (productId) compareParams.set("productId", productId);
  const href = compareParams.toString()
    ? `/compare?${compareParams.toString()}`
    : `/product/${encodeURIComponent(productId)}#compare-prices`;

  return (
    <Link
      href={href}
      prefetch={false}
      className={className}
      onClick={onClick}
    >
      {t("comparePrices")}
      <ChevronRight size={16} />
    </Link>
  );
}
