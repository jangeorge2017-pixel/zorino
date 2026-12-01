import { isUsableRemoteProductImageUrl } from "@/lib/images/product-image";
import { hasAccessoryTerm } from "@/lib/search/accessory-exclusion";
import { cleanSearchableText } from "@/lib/search/text-normalization";

/**
 * Maps category slugs to search keywords used by the search engine.
 * Each category maps to keywords that will retrieve relevant products.
 */
export const CATEGORY_SEARCH_KEYWORDS: Record<string, string[]> = {
  phones: ["smartphone", "phone", "mobile phone"],
  laptops: ["laptop", "notebook", "chromebook"],
  gaming: ["game console", "console", "gaming"],
  tvs: ["smart tv", "television", "tv"],
  home: ["home", "kitchen", "furniture"],
  wearables: ["smartwatch", "watch", "fitness tracker"],
  fashion: ["fashion", "shoes", "clothing"],
  electronics: ["electronics", "gadget"],
  audio: ["headphones", "earbuds", "speaker"],
  beauty: ["beauty", "skincare", "cosmetics"],
  sports: ["sports", "fitness", "gym"],
};

/**
 * Get the primary search keyword for a category slug.
 * Returns the first keyword from the mapping, or the slug itself as fallback.
 */
export function getCategorySearchKeyword(slug: string): string {
  const keywords = CATEGORY_SEARCH_KEYWORDS[slug];
  return keywords?.[0] ?? slug.replace(/-/g, " ");
}

/**
 * Check if a product's category field matches a given category slug.
 * Uses fuzzy matching to handle marketplace-specific category naming.
 */
export function productMatchesCategory(
  productCategory: string,
  categorySlug: string,
): boolean {
  const pc = (productCategory || "").toLowerCase();
  const slug = categorySlug.toLowerCase();
  if (!pc) return false;

  // Direct match
  if (pc === slug) return true;

  // Slug contains the product category or vice versa
  if (pc.includes(slug) || slug.includes(pc)) return true;

  // Check keyword variants
  const keywords = CATEGORY_SEARCH_KEYWORDS[slug];
  if (keywords) {
    return keywords.some((kw) => pc.includes(kw));
  }

  return false;
}

const STRICT_DEVICE_CATEGORY_SLUGS = new Set(["phones", "laptops", "gaming", "tvs"]);

const STRICT_DEVICE_TERMS: Record<string, RegExp> = {
  phones: /\b(?:iphones?|smartphones?|mobile\s+phones?|cell\s+phones?|galaxy\s+s\d+|google\s+pixel|pixel\s+\d+|oneplus|redmi|phones?)\b/i,
  laptops: /\b(?:laptops?|notebooks?|macbooks?|chromebooks?|ultrabooks?|thinkpads?)\b/i,
  gaming: /\b(?:game\s+consoles?|consoles?|playstations?|ps[3456]|xboxes?|nintendo\s+switch|steam\s+deck)\b/i,
  tvs: /\b(?:tvs?|televisions?|smart\s+tvs?|led\s+tvs?|oled\s+tvs?|qled\s+tvs?)\b/i,
};

const DEVICE_ACCESSORY_RE =
  /\b(?:bags?|stickers?|screen\s+guards?|protectors?|tempered\s+glass|camera\s+lens(?:es)?|cases?|covers?|holders?|stands?|chargers?|cables?|sleeves?|straps?|mounts?|brackets?|wallets?|skins?|decals?)\b/i;

export type CategoryFilterProduct = {
  id?: string | null;
  name?: string | null;
  title?: string | null;
  category?: string | null;
  imageSrc?: string | null;
  imageUrl?: string | null;
  image_url?: string | null;
};

export function productMatchesCategoryListing(
  product: CategoryFilterProduct,
  categorySlug: string,
): boolean {
  const slug = categorySlug.toLowerCase();
  const title = product.title ?? product.name ?? "";
  const category = product.category ?? "";
  const image = product.imageSrc ?? product.imageUrl ?? product.image_url;

  if (!title.trim() || !isUsableRemoteProductImageUrl(image)) return false;

  const text = cleanSearchableText(`${title} ${category}`);
  if (hasAccessoryTerm(text)) return false;

  if (STRICT_DEVICE_CATEGORY_SLUGS.has(slug)) {
    if (DEVICE_ACCESSORY_RE.test(text)) return false;
    return STRICT_DEVICE_TERMS[slug]?.test(text) ?? false;
  }

  const keywords = CATEGORY_SEARCH_KEYWORDS[slug] ?? [slug.replace(/-/g, " ")];
  return keywords.some((keyword) => text.toLowerCase().includes(keyword.toLowerCase()));
}

export function filterProductsForCategory<T extends CategoryFilterProduct>(
  products: readonly T[],
  categorySlug: string,
): T[] {
  return products.filter((product) => productMatchesCategoryListing(product, categorySlug));
}
