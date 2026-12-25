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
import { Suspense } from "react";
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

/**
 * Hero orbit artwork depends on the live merged catalog (the slowest data
 * source). Streaming it keeps that fetch off the above-the-fold critical path;
 * the fallback is the artwork's own empty state, so nothing shifts (orbit cards
 * are absolutely positioned).
 *
 * The second instance (in the tools area) rotates its product pool so its
 * parked card shows a different product image than the hero artwork's card.
 */
async function HeroArtworkSection({
  rotateOrbitProducts = false,
}: {
  rotateOrbitProducts?: boolean;
}) {
  let floatingProducts: Awaited<ReturnType<typeof getHeroFloatingProducts>> = [];
  try {
    floatingProducts = await getHeroFloatingProducts();
  } catch (error) {
    console.error("[home] hero artwork failed:", error);
  }
  return (
    <HeroArtwork
      floatingProducts={floatingProducts}
      rotateOrbitProducts={rotateOrbitProducts}
    />
  );
}

/** Trending deals + top coupons — streamed so they never block first paint. */
async function CommerceSection() {
  const [dealsResult, couponsResult] = await Promise.allSettled([
    getTrendingDeals(8),
    getTopCouponsForHomepage(4),
  ]);
  const deals = dealsResult.status === "fulfilled" ? dealsResult.value : [];
  const coupons = couponsResult.status === "fulfilled" ? couponsResult.value : [];
  if (dealsResult.status === "rejected") console.error("[home] deals failed:", dealsResult.reason);
  if (couponsResult.status === "rejected") console.error("[home] coupons failed:", couponsResult.reason);

  return (
    <>
      <ZorinoHomeDealsPanel deals={deals} />
      <ZorinoHomeCouponsPanel coupons={coupons} />
    </>
  );
}

/** Below-the-fold product grids — streamed independently of the shell. */
async function ProductSectionsContent() {
  let sectionProducts = { flash: [], priceDrops: [], newArrivals: [], topRated: [], editorsPicks: [] } as Awaited<ReturnType<typeof getHomepageSectionProducts>>;
  try {
    sectionProducts = await getHomepageSectionProducts();
  } catch (error) {
    console.error("[home] product sections failed:", error);
  }
  return <ZorinoHomeProductSections sections={sectionProducts} />;
}

/** Search bar — live popular terms stream in without blocking the shell. */
async function SearchSection() {
  let popularSearches = STATIC_POPULAR_SEARCHES;
  try {
    popularSearches = await getPopularSearchesLive();
  } catch (error) {
    console.error("[home] popular searches failed:", error);
  }
  return <ZorinoHomeSearch popularSearches={popularSearches} />;
}

/**
 * Featured coupon brands — real coupons from the database only. The section is
 * omitted entirely when no live coupons exist (no fabricated fallback offers).
 */
async function FeaturedCouponBrandsSection() {
  let brands: Awaited<ReturnType<typeof getFeaturedCouponBrandsForHomepage>> = [];
  try {
    brands = await getFeaturedCouponBrandsForHomepage(8);
  } catch (error) {
    console.error("[home] featured brands failed:", error);
    return null;
  }
  if (brands.length === 0) return null;

  return (
    <section
      className="zh-featured-brands-wrap"
      aria-label="Featured coupon brands"
    >
      <ZorinoHomeFeaturedCouponBrands brands={brands} />
    </section>
  );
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
  // Keep the above-the-fold shell server-driven and cacheable.
  const [statsResult, categoriesResult, storesResult] = await Promise.allSettled([
    getHomepageStats(),
    getHomepageCategories(),
    getStores({ includeAllActive: true }),
  ]);

  const stats =
    statsResult.status === "fulfilled"
      ? statsResult.value
      : {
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
  const categories = categoriesResult.status === "fulfilled" ? categoriesResult.value : [];
  const allStores =
    storesResult.status === "fulfilled" && Array.isArray(storesResult.value?.data)
      ? storesResult.value.data
      : [];
  const featuredStores = buildFeaturedStores(allStores);

  if (statsResult.status === "rejected") console.error("[home] stats failed:", statsResult.reason);
  if (categoriesResult.status === "rejected") console.error("[home] categories failed:", categoriesResult.reason);
  if (storesResult.status === "rejected") console.error("[home] stores failed:", storesResult.reason);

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
            artworkSlot={
              <Suspense fallback={<HeroArtwork floatingProducts={[]} />}>
                <HeroArtworkSection />
              </Suspense>
            }
          />

          <div className="zh-hero-zone__tools">
            <div className="zh-hero-search">
              <Suspense
                fallback={
                  <ZorinoHomeSearch popularSearches={STATIC_POPULAR_SEARCHES} />
                }
              >
                <SearchSection />
              </Suspense>
            </div>

            <div className="zh-categories-wrap">
              <ZorinoHomeCategories categories={categories} />
            </div>

            <Suspense fallback={<HeroArtwork floatingProducts={[]} />}>
              <HeroArtworkSection rotateOrbitProducts />
            </Suspense>
          </div>
        </div>

        <div className="zh-home-discovery-nav">
          <ZorinoHomeQuickNav />
        </div>

        <HomeHeroBackground>
          <section className="zh-commerce" aria-label="Trending deals and coupons">
            <Suspense
              fallback={
                <>
                  <div className="zh-panel" aria-hidden style={{ minHeight: 560 }} />
                  <div className="zh-panel" aria-hidden style={{ minHeight: 560 }} />
                </>
              }
            >
              <CommerceSection />
            </Suspense>
          </section>
        </HomeHeroBackground>

        <Suspense
          fallback={
            <div className="zh-featured-brands-wrap" aria-hidden>
              <div className="zh-panel" style={{ minHeight: 420 }} />
            </div>
          }
        >
          <FeaturedCouponBrandsSection />
        </Suspense>

        <section className="zh-product-sections-wrap" aria-label="Featured products">
          <Suspense
            fallback={
              <div
                className="zh-product-sections"
                aria-hidden
                style={{ minHeight: 900 }}
              />
            }
          >
            <ProductSectionsContent />
          </Suspense>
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
