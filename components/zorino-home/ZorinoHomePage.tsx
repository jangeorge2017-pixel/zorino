import "@/app/zorino-home.css";
import "@/components/zorino-home/hero-composition-lock.css";
import "@/components/zorino-home/homepage-surface.css";
import "@/components/zorino-home/homepage-premium.css";
import "@/components/zorino-home/homepage-layout-flow.css";
import "@/components/deals/deals-page.css";
import "@/components/zorino-home/homepage-deals-preview.css";
import "@/components/zorino-home/homepage-refinements.css";
import "@/components/zorino-home/homepage-visual-polish.css";
import "@/components/zorino-home/homepage-visual-lock.css";
import "@/components/zorino-home/homepage-responsive.css";
import "@/components/zorino-home/homepage-desktop.css";
import "@/components/zorino-home/homepage-hero-rtl-ar.css";
import "@/components/zorino-home/homepage-mobile-rtl-ar.css";
import "@/components/zorino-home/zorino-home-section-header.css";
import "@/app/badge-amber.css";
import HomeHeroBackground from "@/components/zorino-home/HomeHeroBackground";
import HeroArtwork from "@/components/zorino-home/HeroArtwork";
import ZorinoHomeNav from "@/components/zorino-home/ZorinoHomeNav";
import ZorinoHomeHero from "@/components/zorino-home/ZorinoHomeHero";
import ZorinoHomeSearch from "@/components/zorino-home/ZorinoHomeSearch";
import ZorinoHomeQuickNav from "@/components/zorino-home/ZorinoHomeQuickNav";
import ZorinoHomeFeaturedCouponBrands from "@/components/zorino-home/ZorinoHomeFeaturedCouponBrands";
import ZorinoHomeCategories from "@/components/zorino-home/ZorinoHomeCategories";
import ZorinoHomeDealsPanel from "@/components/zorino-home/ZorinoHomeDealsPanel";
import ZorinoHomeCouponsPanel from "@/components/zorino-home/ZorinoHomeCouponsPanel";
import ZorinoHomeProductSections from "@/components/zorino-home/ZorinoHomeProductSections";
import ZorinoHomeCtaBand from "@/components/zorino-home/ZorinoHomeCtaBand";
import ZorinoHomeFooter from "@/components/zorino-home/ZorinoHomeFooter";
import SpaceParticlesClient from "@/components/zorino-home/SpaceParticlesClient";
import "@/components/zorino-home/homepage-landscape-phones.css";
import {
  getFeaturedCouponBrandsForHomepage,
  getHeroFloatingProducts,
  getHomepageCategories,
  getHomepageSectionProducts,
  getHomepageStats,
  getPopularSearchesLive,
  getPopularSearchesStatic,
  getTopCouponsForHomepage,
  getTrendingDeals,
} from "@/lib/data/homepage";
import { getStores } from "@/services/stores";
import { BLENDED_STORE_SLUGS } from "@/lib/integration/admitted-network";
import type { Store } from "@/lib/types/entities";

export const revalidate = 300;

const STATIC_POPULAR_SEARCHES = getPopularSearchesStatic();
const EMPTY_SECTIONS = { flash: [], priceDrops: [], newArrivals: [], topRated: [], editorsPicks: [] } as Awaited<ReturnType<typeof getHomepageSectionProducts>>;
const FALLBACK_STATS = {
  hero: [
    { key: "stores" as const, value: "0", label: "Stores", tone: "purple" as const },
    { key: "products" as const, value: "0", label: "Products", tone: "blue" as const },
    { key: "coupons" as const, value: "0", label: "Coupons", tone: "green" as const },
    { key: "tracking" as const, value: "Real-time", label: "Price Tracking", tone: "violet" as const },
  ],
  footer: [
    { key: "stores" as const, value: "0", label: "Stores" },
    { key: "products" as const, value: "0", label: "Products" },
    { key: "coupons" as const, value: "0", label: "Coupons" },
    { key: "users" as const, value: "0", label: "Happy Users" },
  ],
};

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      console.error(`[home] timeout after ${ms}ms: ${label}`);
      resolve(fallback);
    }, ms);
  });
  return Promise.race([
    promise.catch((error) => {
      console.error(`[home] ${label} failed:`, error);
      return fallback;
    }),
    timeout,
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function buildFeaturedStores(allStores: Store[]) {
  const bySlug = new Map(allStores.map((store) => [store.slug, store] as const));
  const seededStores = BLENDED_STORE_SLUGS.map((slug) => bySlug.get(slug));
  return [...seededStores, ...allStores]
    .filter((store): store is Store => Boolean(store))
    .filter(
      (store, index, list) =>
        list.findIndex((candidate) => candidate.slug === store.slug) === index,
    );
}

export default async function ZorinoHomePage() {
  // One bounded batch: strict per-query timeout + clean fallback (no hanging RSC streams).
  const [
    statsResult,
    categoriesResult,
    storesResult,
    floatingProductsResult,
    popularSearchesResult,
    dealsResult,
    couponsResult,
    featuredBrandsResult,
    sectionProductsResult,
  ] = await Promise.allSettled([
    withTimeout(getHomepageStats(), 3000, FALLBACK_STATS, "stats"),
    withTimeout(getHomepageCategories(), 3000, [] as Awaited<ReturnType<typeof getHomepageCategories>>, "categories"),
    withTimeout(getStores({ includeAllActive: true }), 3000, { data: [] as Store[], error: null as unknown }, "stores"),
    withTimeout(getHeroFloatingProducts(), 3000, [] as Awaited<ReturnType<typeof getHeroFloatingProducts>>, "hero-products"),
    withTimeout(getPopularSearchesLive(), 3000, STATIC_POPULAR_SEARCHES, "popular-searches"),
    withTimeout(getTrendingDeals(8), 3000, [] as Awaited<ReturnType<typeof getTrendingDeals>>, "deals"),
    withTimeout(getTopCouponsForHomepage(4), 3000, [] as Awaited<ReturnType<typeof getTopCouponsForHomepage>>, "coupons"),
    withTimeout(getFeaturedCouponBrandsForHomepage(8), 3000, [] as Awaited<ReturnType<typeof getFeaturedCouponBrandsForHomepage>>, "featured-brands"),
    withTimeout(getHomepageSectionProducts(), 3000, EMPTY_SECTIONS, "section-products"),
  ]);

  const stats = statsResult.status === "fulfilled" ? statsResult.value : FALLBACK_STATS;
  const categories = categoriesResult.status === "fulfilled" ? categoriesResult.value : [];
  const storesValue = storesResult.status === "fulfilled" ? storesResult.value : { data: [] as Store[] };
  const allStores = Array.isArray((storesValue as { data?: unknown }).data) ? ((storesValue as { data: Store[] }).data) : [];
  const featuredStores = buildFeaturedStores(allStores);
  const floatingProducts = floatingProductsResult.status === "fulfilled" ? floatingProductsResult.value : [];
  const popularSearches = popularSearchesResult.status === "fulfilled" ? popularSearchesResult.value : STATIC_POPULAR_SEARCHES;
  const deals = dealsResult.status === "fulfilled" ? dealsResult.value : [];
  const coupons = couponsResult.status === "fulfilled" ? couponsResult.value : [];
  const featuredBrands = featuredBrandsResult.status === "fulfilled" ? featuredBrandsResult.value : [];
  const sectionProducts = sectionProductsResult.status === "fulfilled" ? sectionProductsResult.value : EMPTY_SECTIONS;

  return (
    <div className="zh-page" style={{ position: "relative" }}>
      <div className="zh-page__background" aria-hidden="true" />
      <div className="zh-page__artwork-clip" aria-hidden="true">
        <div className="zh-page__artwork" />
      </div>
      <SpaceParticlesClient />
      <ZorinoHomeNav />
      <div className="zh-nav-spacer" aria-hidden="true" />

      <div className="zh-shell">
        <div className="zh-hero-zone">
          <ZorinoHomeHero
            stats={stats.hero}
            artworkSlot={<HeroArtwork floatingProducts={floatingProducts} />}
          />

          <div className="zh-hero-zone__tools">
            <div className="zh-hero-search">
              <ZorinoHomeSearch popularSearches={popularSearches} />
            </div>

            <div className="zh-categories-wrap">
              <ZorinoHomeCategories categories={categories} />
            </div>

            <HeroArtwork floatingProducts={floatingProducts} rotateOrbitProducts />
          </div>
        </div>

        <div className="zh-home-discovery-nav">
          <ZorinoHomeQuickNav />
        </div>

        <HomeHeroBackground>
          <section className="zh-commerce" aria-label="Trending deals and coupons">
            <ZorinoHomeDealsPanel deals={deals} />
            <ZorinoHomeCouponsPanel coupons={coupons} />
          </section>
        </HomeHeroBackground>

        {featuredBrands.length > 0 ? (
          <section className="zh-featured-brands-wrap" aria-label="Featured coupon brands">
            <ZorinoHomeFeaturedCouponBrands brands={featuredBrands} />
          </section>
        ) : null}

        <section className="zh-product-sections-wrap" aria-label="Featured products">
          <ZorinoHomeProductSections sections={sectionProducts} />
        </section>

        <section className="zh-cta-wrap" aria-label="Call to action">
          <ZorinoHomeCtaBand />
        </section>

        <section className="zh-footer-wrap">
          <ZorinoHomeFooter
            footerStats={stats.footer}
            featuredStores={featuredStores}
          />
        </section>
      </div>
    </div>
  );
}
