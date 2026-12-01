"use client";

import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { Star } from "lucide-react";
import StoreLogo from "@/components/StoreLogo";
import ProductCardMedia from "@/components/ProductCardMedia";
import ProductCardActions from "@/components/ProductCardActions";
import WishlistButton from "@/components/WishlistButton";
import { buildAffiliateRedirectPath } from "@/lib/affiliate/generate";
import { cleanStoreName } from "@/lib/search/types";
import { resolveProductDestination } from "@/lib/affiliate/product-url";
import { isUsableRemoteProductImageUrl } from "@/lib/images/product-image";
import type { Locale } from "@/i18n/config";
import PriceText from "@/components/international/PriceText";
import { toArabicNumerals } from "@/lib/international/arabic-numerals";

export type ListingProductCardData = {
  id: string;
  name: string;
  imageSrc: string;
  emoji?: string;
  price: number;
  originalPrice?: number;
  discount?: number;
  rating?: number;
  reviewCount?: number;
  salesCount?: number;
  store?: string;
  storeSlug?: string;
  storeLogoSrc?: string;
  storeLogoInitial?: string;
  category?: string;
  inStock?: boolean;
  currency?: string;
  affiliateUrl?: string;
  productUrl?: string;
};

type ListingProductCardProps = {
  product: ListingProductCardData;
  showWishlist?: boolean;
  featuredLabel?: string;
};

function marketplaceBadgeLabel(storeSlug?: string, store?: string): string | null {
  const slug = storeSlug?.trim().toLowerCase();
  if (slug === "aliexpress") return "AliExpress";
  if (slug === "ebay") return "eBay";
  if (slug === "amazon") return "Amazon";
  if (slug === "amazon-eg") return "Amazon Egypt";
  if (slug === "walmart") return "Walmart";
  if (slug === "temu") return "Temu";
  if (slug === "noon") return "Noon";
  if (slug === "jumia") return "Jumia";
  if (slug === "best-buy" || slug === "bestbuy") return "Best Buy";
  if (slug === "nike") return "Nike";
  if (slug === "apple") return "Apple";
  if (slug === "foot-locker" || slug === "footlocker") return "Foot Locker";
  const cleanStore = cleanStoreName(store);
  if (cleanStore) return cleanStore;
  if (!slug) return null;
  if (slug.startsWith("admitad_") || slug.startsWith("admitad-")) {
    return slug
      .replace(/^admitad[_-]/, "")
      .replace(/[_-]+/g, " ")
      .replace(/\b\w/g, (m) => m.toUpperCase());
  }
  return slug.replace(/[_-]+/g, " ").replace(/\b\w/g, (m) => m.toUpperCase());
}

export default function ListingProductCard({
  product,
  showWishlist = true,
  featuredLabel,
}: ListingProductCardProps) {
  const tCommon = useTranslations("common");
  const tProduct = useTranslations("product");
  const locale = useLocale() as Locale;
  const [imageError, setImageError] = useState(false);
  const toCardNumerals = (s: string) => (locale === "ar" ? toArabicNumerals(s) : s);

  if (imageError || !isUsableRemoteProductImageUrl(product.imageSrc)) return null;

  const destination = resolveProductDestination(product.affiliateUrl, product.productUrl);
  if (!destination) return null;

  const discount =
    product.discount ??
    (product.originalPrice && product.originalPrice > product.price
      ? Math.round(((product.originalPrice - product.price) / product.originalPrice) * 100)
      : 0);

  const salesLabel = product.salesCount ?? product.reviewCount;
  const marketplace = marketplaceBadgeLabel(product.storeSlug, product.store);
  const shopHref = buildAffiliateRedirectPath({
    productId: product.id,
    storeSlug: product.storeSlug || "unknown",
    destinationUrl: destination,
    source: "search",
  });

  const discountBadge =
    discount > 0 ? (
      <span className="deal-discount product-card-badge">
        {toCardNumerals(`-${discount}%`)}
      </span>
    ) : null;

  const storeBadge = marketplace ? (
    <span
      className="deal-marketplace product-card-badge"
      data-marketplace={product.storeSlug || undefined}
    >
      <StoreLogo
        slug={product.storeSlug}
        name={marketplace ?? product.store}
        logoUrl={product.storeLogoSrc}
        logoInitial={product.storeLogoInitial}
        alt=""
      />
      <span>{marketplace}</span>
    </span>
  ) : null;

  return (
    <article className="deal-card product-card listing-product-card">
      <ProductCardMedia
        src={product.imageSrc}
        alt={product.name}
        fallback={undefined}
        onImageError={() => setImageError(true)}
        badges={discountBadge}
        badgesEnd={storeBadge}
      />

      <div className="product-card-body">
        {featuredLabel ? (
          <span className="listing-featured-badge zor-deals-page__featured-badge product-card-badge product-card-badge--featured">
            {featuredLabel}
          </span>
        ) : null}
        <h3 className="deal-name">{product.name}</h3>
        {/* Always render store/rating slots so equal-height grids stay uniform */}
        <p
          className={`trending-card-store${
            product.category || product.store ? "" : " is-empty"
          }`}
        >
          {[product.category, cleanStoreName(product.store)].filter(Boolean).join(" • ") || "\u00a0"}
        </p>

        <div
          className={`deal-rating${(product.rating ?? 0) > 0 ? "" : " is-empty"}`}
          aria-hidden={(product.rating ?? 0) > 0 ? undefined : true}
        >
          {(product.rating ?? 0) > 0 ? (
            <>
              <Star size={14} className="star-filled" fill="currentColor" />
              <span className="deal-reviews">
                {product.rating}
                {salesLabel
                  ? ` (${salesLabel.toLocaleString("en-US")}${
                      product.salesCount != null ? ` ${tProduct("sold")}` : ""
                    })`
                  : ""}
              </span>
            </>
          ) : (
            "\u00a0"
          )}
        </div>

        <div className="deal-pricing">
          <PriceText amount={product.price} currency={product.currency} className="deal-price" />
          {product.originalPrice && product.originalPrice > product.price && (
            <PriceText
              amount={product.originalPrice}
              currency={product.currency}
              className="deal-original"
            />
          )}
        </div>

        {product.inStock !== undefined ? (
          <p className={`listing-stock ${product.inStock ? "in-stock" : "out-of-stock"}`}>
            {product.inStock ? tCommon("inStock") : tCommon("outOfStock")}
          </p>
        ) : (
          <p className="listing-stock is-empty" aria-hidden>
            {"\u00a0"}
          </p>
        )}
      </div>

      <ProductCardActions
        productId={product.id}
        productName={product.name}
        shopHref={shopHref}
        shopExternal={Boolean(shopHref)}
      />

      {showWishlist && (
        <div className="listing-secondary-actions">
          <WishlistButton
            productId={product.id}
            item={{
              id: product.id,
              name: product.name,
              imageSrc: product.imageSrc,
              emoji: product.emoji,
              price: product.price,
              originalPrice:
                product.originalPrice && product.originalPrice > product.price
                  ? product.originalPrice
                  : undefined,
              discount: discount > 0 ? discount : undefined,
              store: product.store,
              storeSlug: product.storeSlug,
              inStock: product.inStock ?? true,
            }}
            className="listing-wishlist-btn"
          />
        </div>
      )}
    </article>
  );
}
