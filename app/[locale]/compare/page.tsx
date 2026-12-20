import { after } from "next/server";
import ComparePageClient from "@/components/ComparePageClient";
import { generateMetadata as buildSeoMetadata } from "@/lib/seo/metadata";
import { canonicalCompareProducts } from "@/lib/canonical/consumption";
import { compareProductsForQuery } from "@/lib/data/multi-store-comparison";
import { enqueueBackgroundTask } from "@/lib/utils/background-tasks";
import type { CompareProductResult } from "@/services/compare";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  return buildSeoMetadata({
    title: "Compare Products",
    description: "Compare products side by side",
    pathname: "/compare",
    locale: locale === "ar" ? "ar" : "en",
  });
}

export default async function ComparePage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const params = await searchParams;
  const rawQuery = params.q;
  const query = (Array.isArray(rawQuery) ? rawQuery[0] : rawQuery)?.trim();
  // When a target product query is present, compare THAT exact product across
  // stores. Never fall back to the generic "Best Savings" catalogue — an empty
  // target result is shown as an empty comparison state instead.
  let products: CompareProductResult[] = [];
  if (query) {
    try {
      // First paint from the strict-timeout DB-only comparison; the full
      // cross-store comparison refreshes after the response.
      products = await compareProductsForQuery(query, 6, { fast: true });
      try {
        after(() => {
          enqueueBackgroundTask(`compare-page-warm:${query.toLowerCase()}`, () =>
            compareProductsForQuery(query, 6),
          );
        });
      } catch {
        // No request scope — skip warm-up.
      }
    } catch (error) {
      console.error("[compare-page] comparison failed:", error);
      products = [];
    }
  } else {
    try {
      products = await canonicalCompareProducts(6);
    } catch (error) {
      console.error("[compare-page] catalog comparison failed:", error);
      products = [];
    }
  }
  return <ComparePageClient products={products} targetedQuery={query ?? null} />;
}
