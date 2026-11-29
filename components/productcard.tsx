import HomeProductCard from "@/components/HomeProductCard";
import ReferenceSectionHeader from "@/components/ReferenceSectionHeader";
import DealsCarousel from "@/components/DealsCarousel";
import { HOME_SECTIONS } from "@/lib/homepage/sections";
import { buildAffiliateRedirectPath } from "@/lib/affiliate/generate";
import { resolveProductDestination } from "@/lib/affiliate/product-url";
import { getTrendingDeals } from "@/lib/data/homepage";
import { getProductBadgesMap } from "@/services/trending/queries";
import type { TrendingDealCard } from "@/lib/types/entities";

function DealCard({ deal }: { deal: TrendingDealCard }) {
  const destination = resolveProductDestination(deal.affiliateUrl);
  if (!destination) return null;
  const shopHref = buildAffiliateRedirectPath({
    productId: String(deal.productId ?? deal.id),
    storeSlug: deal.store,
    destinationUrl: destination,
    source: "trending_deals_reference",
  });

  return (
    <HomeProductCard
      variant="trending-deals"
      productId={String(deal.productId ?? deal.id)}
      name={deal.name}
      imageSrc={deal.imageSrc}
      emoji={deal.emoji}
      price={deal.price}
      originalPrice={deal.originalPrice}
      currency={deal.currency}
      discount={deal.discount}
      rating={deal.rating}
      reviewCount={deal.reviews}
      storeName={deal.store}
      storeLogoSrc={deal.storeLogoSrc}
      storeInitial={deal.storeInitial}
      storesCompared={deal.providerCount}
      shippingTime="Limited time"
      priceHistory={deal.priceHistory}
      trendingBadge={deal.badge}
      dynamicBadge="price-dropped"
      updatedLabel={`Updated ${deal.updatedMins} min ago`}
      sparklineId={deal.id}
      shopHref={shopHref}
      shopExternal
      hideQuickActions
      referenceDealCard
    />
  );
}

export default async function ProductCard() {
  const deals = await getTrendingDeals();
  const productIds = deals.map((d) => String(d.productId ?? d.id));
  const badges = await getProductBadgesMap(productIds);
  const dealsWithBadges = deals.map((deal) => ({
    ...deal,
    badge: badges.get(String(deal.productId ?? deal.id)) ?? deal.badge ?? null,
  }));

  if (deals.length === 0) {
    return null;
  }

  return (
    <section
      id={HOME_SECTIONS["trending-deals"].sectionId}
      className="home-section-shell home-section-shell--trending-deals trending-section ref-panel"
    >
      <ReferenceSectionHeader
        headingId="trending-deals-heading"
        title="Trending Deals"
        linkHref="/deals"
        linkLabel="View all deals"
      />

      <DealsCarousel>
        {dealsWithBadges.map((deal) => (
          <DealCard key={deal.id} deal={deal} />
        ))}
      </DealsCarousel>
    </section>
  );
}
