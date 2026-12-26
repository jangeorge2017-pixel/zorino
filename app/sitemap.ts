import type { MetadataRoute } from "next";
import { createSupabaseAnonClient } from "@/lib/supabase/server";
import { IMPORTED_PRODUCT_SYNC_STATUS } from "@/lib/catalog/imported-products";
import { locales } from "@/i18n/config";
import { buildLocalizedUrl } from "@/lib/international/urls";
import { getSiteUrl } from "@/lib/site-url";

const BASE_URL = getSiteUrl();
const PRODUCT_PAGE_SIZE = 1000;
const MAX_PRODUCT_PAGES = 5;
const SITEMAP_QUERY_TIMEOUT_MS = 3_000;

async function fetchSitemapProductPage(from: number, to: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SITEMAP_QUERY_TIMEOUT_MS);
  try {
    return await supabaseFetchProductPage(from, to, controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function supabaseFetchProductPage(
  from: number,
  to: number,
  signal: AbortSignal,
) {
  const supabase = createSupabaseAnonClient();
  if (!supabase) return [] as { id: string; slug: string; updated_at: string | null }[];
  const { data: products } = await supabase
    .from("products")
    .select("id, slug, updated_at")
    .eq("is_active", true)
    .eq("sync_status", IMPORTED_PRODUCT_SYNC_STATUS)
    .range(from, to)
    .abortSignal(signal);
  return (products ?? []) as { id: string; slug: string; updated_at: string | null }[];
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const now = new Date();
  // Public marketing / catalog routes only (no private account UX).
  const staticPaths = [
    "",
    "/deals",
    "/coupons",
    "/categories",
    "/stores",
    "/products",
    "/about",
    "/contact",
    "/faq",
    "/privacy",
    "/terms",
    "/imprint",
    "/cookies",
    "/affiliate-disclosure",
    "/dmca",
    "/accessibility",
    "/blog",
  ];

  const entries: MetadataRoute.Sitemap = [];

  for (const locale of locales) {
    for (const path of staticPaths) {
      entries.push({
        url: buildLocalizedUrl(path || "/", locale, BASE_URL),
        lastModified: now,
        changeFrequency: path === "" ? "daily" : path === "/deals" ? "hourly" : "weekly",
        priority: path === "" ? 1 : 0.7,
      });
    }
  }

  for (let page = 0; page < MAX_PRODUCT_PAGES; page++) {
    const from = page * PRODUCT_PAGE_SIZE;
    const to = from + PRODUCT_PAGE_SIZE - 1;
    let rows: { id: string; slug: string; updated_at: string | null }[];
    try {
      rows = await fetchSitemapProductPage(from, to);
    } catch {
      break;
    }
    if (rows.length === 0) break;

    for (const product of rows) {
      for (const locale of locales) {
        entries.push({
          url: buildLocalizedUrl(`/product/${product.id}`, locale, BASE_URL),
          lastModified: product.updated_at ? new Date(product.updated_at) : now,
          changeFrequency: "daily",
          priority: 0.8,
        });
      }
    }

    if (rows.length < PRODUCT_PAGE_SIZE) break;
  }

  const supabase = createSupabaseAnonClient();
  if (supabase) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SITEMAP_QUERY_TIMEOUT_MS);
    try {
      const [{ data: categories }, { data: posts }] = await Promise.all([
        supabase
          .from("categories")
          .select("slug, updated_at")
          .eq("is_active", true)
          .limit(200)
          .abortSignal(controller.signal),
        supabase
          .from("blog_posts")
          .select("slug, updated_at, published_at")
          .eq("published", true)
          .limit(200)
          .abortSignal(controller.signal),
      ]);

      for (const category of (categories ?? []) as { slug: string; updated_at: string | null }[]) {
        for (const locale of locales) {
          entries.push({
            url: buildLocalizedUrl(`/categories/${category.slug}`, locale, BASE_URL),
            lastModified: category.updated_at ? new Date(category.updated_at) : now,
            changeFrequency: "weekly",
            priority: 0.6,
          });
        }
      }

      for (const post of (posts ?? []) as {
        slug: string;
        updated_at: string | null;
        published_at: string | null;
      }[]) {
        for (const locale of locales) {
          entries.push({
            url: buildLocalizedUrl(`/blog/${post.slug}`, locale, BASE_URL),
            lastModified: new Date(post.updated_at ?? post.published_at ?? now),
            changeFrequency: "weekly",
            priority: 0.5,
          });
        }
      }
    } catch {
      // Keep the static/product entries when Supabase is unavailable at build time.
    } finally {
      clearTimeout(timer);
    }
  }

  return entries;
}
