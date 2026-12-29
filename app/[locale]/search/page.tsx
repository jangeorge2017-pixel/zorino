import SearchPageClient from "@/components/SearchPageClient";
import { getSearchFilters, getSearchResultsPage } from "@/lib/data/homepage";
import { generateMetadata as buildSeoMetadata } from "@/lib/seo/metadata";
import { SEARCH_ENGINE_DEFAULTS } from "@/lib/search/types";
import { getServerIntlPreferences } from "@/lib/international/preferences";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type SearchPageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ q?: string; sort?: string }>;
};

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  return buildSeoMetadata({
    title: "Search",
    description: "Search products, deals, and stores across marketplaces",
    pathname: "/search",
    locale: locale === "ar" ? "ar" : "en",
    noIndex: true,
  });
}

const SEARCH_PAGE_TIMEOUT_MS = 4000;

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      console.error(`[search-page] timeout after ${ms}ms:`, label);
      resolve(fallback);
    }, ms);
  });
  return Promise.race([promise.finally(() => { if (timer) clearTimeout(timer); }), timeout]);
}

export default async function SearchPage({ params, searchParams }: SearchPageProps) {
  const { q = "", sort: sortRaw = "" } = await searchParams;
  const { locale } = await params;
  const trimmed = q.trim();
  const sort = sortRaw === "price" || sortRaw === "price_low" ? "price" : "relevance";
  // Resolve the visitor's ACTIVE currency (cookie > geo header > locale default)
  // so the strict device floor and the display seam both speak the visitor's
  // currency — US$150 vs EGP 7500 floors, and rendered prices, never raw EGP
  // digits judged against a USD baseline.
  const { currencyCode } = await getServerIntlPreferences(locale === "ar" ? "ar" : "en");
  const emptyPage: Awaited<ReturnType<typeof getSearchResultsPage>> = {
    items: [],
    total: 0,
    offset: 0,
    limit: SEARCH_ENGINE_DEFAULTS.PAGE_SIZE,
    hasMore: false,
  };

  let firstPage = emptyPage;
  try {
    firstPage = await withTimeout(
      getSearchResultsPage(trimmed, 0, SEARCH_ENGINE_DEFAULTS.PAGE_SIZE, sort, currencyCode),
      SEARCH_PAGE_TIMEOUT_MS,
      emptyPage,
      "getSearchResultsPage",
    );
  } catch (error) {
    const e = error as { message?: string; digest?: string; stack?: string };
    console.error("[search-page] failed to load results:", { message: e?.message, digest: e?.digest, stack: e?.stack });
    firstPage = emptyPage;
  }

  let filters: Awaited<ReturnType<typeof getSearchFilters>> = {
    categories: [],
    stores: [],
  };
  try {
    filters = await withTimeout(
      getSearchFilters(firstPage.items),
      1000,
      { categories: [], stores: [] },
      "getSearchFilters",
    );
  } catch (error) {
    const e = error as { message?: string; digest?: string; stack?: string };
    console.error("[search-page] failed to derive filters:", { message: e?.message, digest: e?.digest, stack: e?.stack });
  }

  return (
    <SearchPageClient
      initialQuery={trimmed}
      initialResults={firstPage.items}
      total={firstPage.total}
      hasMore={firstPage.hasMore}
      categories={filters.categories}
      stores={filters.stores}
      initialSortBy={sort === "price" ? "price_low" : "relevance"}
    />
  );
}