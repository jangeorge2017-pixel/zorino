import CategoryDetailPageClient from "@/components/CategoryDetailPageClient";
import { getCategories } from "@/services/categories";
import { searchProductsSurface } from "@/lib/canonical/consumption/search";
import type { MockCategoryDetail } from "@/lib/mock/types";
import type { Category } from "@/lib/types/entities";
import { generateCategoryMetadata } from "@/lib/seo/metadata";
import {
  CATEGORY_SEARCH_KEYWORDS,
  filterProductsForCategory,
  getCategorySearchKeyword,
} from "@/lib/data/category-keywords";
import { createSupabaseAnonClient } from "@/lib/supabase/server";
import { isUsableRemoteProductImageUrl, normalizeProductImageUrl } from "@/lib/images/product-image";

export const dynamic = "force-dynamic";

type CategoryDetailPageProps = {
  params: Promise<{ slug: string; locale: string }>;
};

function categoryFromSlug(slug: string): Category {
  return {
    id: slug,
    name: slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
    slug,
    isActive: true,
    sortOrder: 0,
    productCount: 0,
  };
}

export async function generateMetadata({ params }: CategoryDetailPageProps) {
  const { slug, locale } = await params;
  const { data: categories } = await getCategories();
  const category = categories.find((c) => c.slug === slug) ?? categoryFromSlug(slug);
  return generateCategoryMetadata(
    {
      name: category.name,
      description: `Live deals and discounts for ${category.name}.`,
      slug: category.slug,
    },
    { locale: locale === "ar" ? "ar" : "en" },
  );
}

type CategoryProduct = MockCategoryDetail["products"][number];

async function getCategoryProductsFromDbFallback(slug: string): Promise<CategoryProduct[]> {
  try {
    const supabase = createSupabaseAnonClient();
    if (!supabase) return [];
    const keywords = (CATEGORY_SEARCH_KEYWORDS[slug] ?? [getCategorySearchKeyword(slug)]).slice(0, 6);
    const orParts = keywords.flatMap((kw) => {
      const safe = kw.replace(/[%_,().]/g, " ").trim();
      if (!safe) return [];
      return [`product_name.ilike.%${safe}%`, `title.ilike.%${safe}%`];
    });
    let query = (supabase as any)
      .from("lowest_prices_today")
      .select("id, product_id, product_name, title, image_url, lowest_price, original_price, store_name, provider, affiliate_url, external_url, country_code, currency, category_slug")
      .gt("lowest_price", 0)
      .like("image_url", "https://%")
      .not("affiliate_url", "is", null)
      .limit(80);
    if (orParts.length > 0) query = query.or(orParts.join(","));
    const { data, error } = await query;
    if (error || !data) return [];
    const seen = new Set<string>();
    const out: CategoryProduct[] = [];
    for (const row of data as any[]) {
      const name = String(row.product_name ?? row.title ?? "").trim();
      const imageSrc = normalizeProductImageUrl(row.image_url);
      const price = Number(row.lowest_price ?? 0);
      if (!name || !isUsableRemoteProductImageUrl(imageSrc) || !Number.isFinite(price) || price <= 0) continue;
      const original = Number(row.original_price ?? 0);
      const originalPrice = Number.isFinite(original) && original > price ? original : price;
      const destination = String(row.affiliate_url ?? row.external_url ?? "").trim();
      if (!destination.startsWith("https://")) continue;
      const key = String(row.product_id ?? row.id ?? name).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        id: String(row.product_id ?? row.id ?? key),
        name,
        imageSrc,
        price,
        originalPrice,
        discount: originalPrice > price ? Math.round(((originalPrice - price) / originalPrice) * 100) : 0,
        store: String(row.store_name ?? row.provider ?? "Store"),
        storeSlug: String(row.provider ?? "").toLowerCase(),
        rating: 0,
        reviewCount: 0,
        inStock: true,
        category: String(row.category_slug ?? slug),
        currency: String(row.currency ?? "USD").toUpperCase(),
        countryCode: String(row.country_code ?? "US").toUpperCase(),
        affiliateUrl: destination,
      } as CategoryProduct);
    }
    return filterProductsForCategory(out, slug).slice(0, 48);
  } catch {
    return [];
  }
}

export default async function CategoryDetailPage({ params }: CategoryDetailPageProps) {
  const { slug } = await params;
  const { data: categories } = await getCategories();
  const category = categories.find((c) => c.slug === slug) ?? categoryFromSlug(slug);

  const keywords = (CATEGORY_SEARCH_KEYWORDS[slug] ?? [getCategorySearchKeyword(slug)]).slice(0, 4);
  const results = await Promise.all(
    keywords.map((keyword) => searchProductsSurface(keyword, 60).catch(() => [])),
  );
  const byId = new Map<string, (typeof results)[number][number]>();
  for (const list of results) {
    for (const item of list) {
      const key = String(item.id ?? item.name ?? "");
      if (!key || byId.has(key)) continue;
      byId.set(key, item);
    }
  }
  const displayProducts = filterProductsForCategory([...byId.values()], slug);

  if (displayProducts.length < 8) {
    const dbFallback = await getCategoryProductsFromDbFallback(slug);
    const seen = new Set(displayProducts.map((p) => String(p.id ?? p.name).toLowerCase()));
    for (const item of dbFallback) {
      const key = String(item.id ?? item.name).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      displayProducts.push(item);
      if (displayProducts.length >= 48) break;
    }
  }

  const detail: MockCategoryDetail = {
    category: { ...category, productCount: displayProducts.length },
    description: `Live deals for ${category.name} across all stores.`,
    products: displayProducts,
  };

  return <CategoryDetailPageClient detail={detail} />;
}
