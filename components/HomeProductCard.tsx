"use client";

import PriceText from "@/components/international/PriceText";
import { useLocale, useTranslations } from "next-intl";
import { Truck } from "lucide-react";
import ProductCardMedia from "@/components/ProductCardMedia";
import ProductCardActions from "@/components/ProductCardActions";
import StoreLogo from "@/components/StoreLogo";
import StarRating from "@/components/StarRating";
import WishlistButton from "@/components/WishlistButton";
import PriceAlertButton from "@/components/PriceAlertButton";
import ShareButton from "@/components/ShareButton";
import ProductDynamicBadge from "@/components/ProductDynamicBadge";
import PriceSparkline from "@/components/PriceSparkline";
import type { Locale } from "@/i18n/config";
import { toArabicNumerals } from "@/lib/international/arabic-numerals";
import { isUsableRemoteProductImageUrl } from "@/lib/images/product-image";
import {
  resolveDynamicBadge,
  type DynamicBadgeType,
} from "@/lib/homepage/badges";
import type { HomeSectionVariant } from "@/lib/homepage/sections";
import type { TrendingBadge } from "@/lib/types/entities";

export type HomeProductCardProps = {
  variant: HomeSectionVariant;
  productId: string;
  name: string;
  imageSrc: string;
  emoji?: string;
  price: number;
  originalPrice?: number;
  currency?: string;
  discount?: number;
  rating?: number;
  reviewCount?: number;
  storeName?: string;
  storeLogoSrc?: string;
  storeInitial?: string;
  shippingTime?: string;
  storesCompared?: number;
  dynamicBadge?: DynamicBadgeType;
  trendingBadge?: TrendingBadge | null;
  isNew?: boolean;
  isNewLow?: boolean;
  reason?: string;
  priceHistory?: number[];
  updatedLabel?: string;
  shopHref?: string;
  shopExternal?: boolean;
  onShopClick?: () => void;
  sparklineId?: string | number;
  compareOnly?: boolean;
  hideQuickActions?: boolean;
  referenceDealCard?: boolean;
};

const SPARKLINE_VARIANT: Record<
  HomeSectionVariant,
  "green" | "orange" | "purple" | "cyan" | "red" | "gold"
> = {
  "lowest-price": "green",
  "trending-products": "orange",
  "recommended-products": "purple",
  "recommended-for-you": "cyan",
  "trending-deals": "red",
  "top-coupons": "gold",
};

export default function HomeProductCard({
  variant,
  productId,
  name,
  imageSrc,
  emoji = "🛍️",
  price,
  originalPrice,
  currency,
  discount = 0,
  rating,
  reviewCount,
  storeName,
  storeLogoSrc,
  storeInitial,
  shippingTime = "2–5 days",
  storesCompared,
  dynamicBadge,
  trendingBadge,
  isNew,
  isNewLow,
  reason,
  priceHistory,
  updatedLabel,
  shopHref,
  shopExternal = false,
  onShopClick,
  sparklineId,
  compareOnly = false,
  hideQuickActions = false,
  referenceDealCard = false,
}: HomeProductCardProps) {
  const tCommon = useTranslations("common");
  const locale = useLocale() as Locale;
  const toCardNumerals = (s: string) => (locale === "ar" ? toArabicNumerals(s) : s);
  if (!isUsableRemoteProductImageUrl(imageSrc)) return null;

  const showOriginal = originalPrice !== undefined && originalPrice > price;
  const savingsAmount = showOriginal ? originalPrice! - price : 0;
  const showRating = rating !== undefined && rating > 0;
  const badgeType =
    dynamicBadge ??
    resolveDynamicBadge({
      variant,
      trendingBadge,
      isNew,
      isNewLow,
      discount,
    });

  return (
    <article className={`home-product-card product-card product-card--${variant}`}>
      <ProductCardMedia
        src={imageSrc}
        alt={name}
        fallback={<span className="deal-emoji">{emoji}</span>}
        badges={
          referenceDealCard ? (
            discount > 0 ? (
              <span className="home-product-discount-pill">
                {toCardNumerals(`-${discount}%`)}
              </span>
            ) : null
          ) : (
            <>
              <ProductDynamicBadge type={badgeType} />
              {discount > 0 ? (
                <span className="home-product-discount-pill">
                  {toCardNumerals(`-${discount}%`)}
                </span>
              ) : null}
            </>
          )
        }
      />

      {!hideQuickActions ? (
        <div className="product-card-quick-actions">
          <WishlistButton
            productId={productId}
            item={{
              id: productId,
              name,
              imageSrc,
              emoji,
              price,
              originalPrice: showOriginal ? originalPrice : undefined,
              discount: discount > 0 ? discount : undefined,
              store: storeName,
              storeSlug: undefined,
              inStock: true,
            }}
          />
          <ShareButton productId={productId} productName={name} />
          <PriceAlertButton productId={productId} />
        </div>
      ) : null}

      <div className="product-card-body">
        {reason ? <p className="home-product-reason">{reason}</p> : null}
        <h3 className="deal-name">{name}</h3>

        {showRating ? (
          <StarRating rating={rating} reviewCount={reviewCount} size="md" />
        ) : null}

        {referenceDealCard && badgeType === "price-dropped" ? (
          <div className="home-product-status-badge">
            <ProductDynamicBadge type="price-dropped" />
          </div>
        ) : null}

        <div className="home-product-pricing-block">
          <div className="deal-pricing">
            <PriceText amount={price} currency={currency} className="deal-price" />
            {showOriginal ? (
              <PriceText amount={originalPrice!} currency={currency} className="deal-original" />
            ) : null}
          </div>
          {!referenceDealCard && savingsAmount > 0 ? (
            <p className="home-product-savings">
              {tCommon("save")} <PriceText amount={savingsAmount} currency={currency} />
            </p>
          ) : null}
        </div>

        {(storeName || storeLogoSrc) && (
          <div className="deal-store-row">
            <div className="deal-store">
              <span className="store-logo">
                <StoreLogo
                  name={storeName}
                  logoUrl={storeLogoSrc}
                  logoInitial={storeInitial}
                  alt=""
                  className="store-logo-img"
                  fallbackClassName="store-logo-initial"
                />
              </span>
              <span className="home-product-store-name">{storeName}</span>
            </div>
            {storesCompared !== undefined && storesCompared > 1 ? (
              <span className="home-product-stores-compared">
                {storesCompared} stores
              </span>
            ) : null}
          </div>
        )}

        <div className="home-product-meta-row">
          {!referenceDealCard && shippingTime ? (
            <span className="home-product-shipping">
              <Truck size={12} />
              {shippingTime}
            </span>
          ) : null}
          {updatedLabel ? (
            <span className="deal-updated">{updatedLabel}</span>
          ) : null}
        </div>

        {priceHistory && priceHistory.length > 1 ? (
          <div className="deal-chart-row">
            <PriceSparkline
              data={priceHistory}
              id={sparklineId ?? productId}
              variant={SPARKLINE_VARIANT[variant]}
            />
          </div>
        ) : null}
      </div>

      <ProductCardActions
        productId={productId}
        productName={name}
        shopHref={shopHref}
        shopExternal={shopExternal}
        onShopClick={onShopClick}
        compareOnly={compareOnly}
      />
    </article>
  );
}
