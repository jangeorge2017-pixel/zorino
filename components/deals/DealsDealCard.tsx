"use client";

import { Clock } from "lucide-react";
import ListingProductCard from "@/components/ListingProductCard";
import { isUsableRemoteProductImageUrl } from "@/lib/images/product-image";
import type { Deal } from "@/lib/types/entities";

type DealsDealCardProps = {
  deal: Deal;
  endsInLabel: string;
  featuredLabel?: string;
};

export default function DealsDealCard({
  deal,
  endsInLabel,
  featuredLabel,
}: DealsDealCardProps) {
  const imageSrc = deal.product?.imageUrl ?? "";
  if (!isUsableRemoteProductImageUrl(imageSrc)) return null;

  return (
    <div className="zor-deals-page__card">
      <ListingProductCard
        product={{
          id: deal.product?.id ?? deal.id,
          name: deal.product?.name ?? deal.title,
          imageSrc,
          emoji: deal.product?.emoji ?? undefined,
          price: deal.price,
          originalPrice: deal.originalPrice,
          currency: deal.product?.currency ?? deal.currency,
          discount: Math.round(deal.discount),
          rating: deal.product?.rating ?? undefined,
          reviewCount: deal.product?.reviewCount ?? undefined,
          store: deal.store?.name ?? undefined,
          storeSlug: deal.store?.slug ?? undefined,
          affiliateUrl: deal.product?.affiliateUrl ?? undefined,
          productUrl: deal.affiliateUrl ?? undefined,
        }}
        showWishlist
        featuredLabel={deal.isFeatured ? featuredLabel : undefined}
      />
      {endsInLabel ? (
        <p className="listing-deal-meta">
          <Clock size={14} aria-hidden />
          {endsInLabel}
        </p>
      ) : null}
    </div>
  );
}
