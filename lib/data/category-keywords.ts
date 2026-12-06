import { isUsableRemoteProductImageUrl } from "@/lib/images/product-image";
import { hasAccessoryTerm } from "@/lib/search/accessory-exclusion";
import { cleanSearchableText } from "@/lib/search/text-normalization";

/**
 * Maps category slugs to search keywords used by the search engine.
 * Each category maps to keywords that will retrieve relevant products.
 */
export const CATEGORY_SEARCH_KEYWORDS: Record<string, string[]> = {
  phones: ["smartphone", "phone", "iphone", "samsung", "galaxy", "xiaomi", "oppo", "realme", "mobile phone", "\u0647\u0627\u062A\u0641", "\u0645\u0648\u0628\u0627\u064A\u0644", "\u062C\u0648\u0627\u0644", "\u0627\u064A\u0641\u0648\u0646", "\u0633\u0627\u0645\u0633\u0648\u0646\u062C"],
  laptops: ["laptop", "macbook", "notebook", "dell", "hp", "lenovo", "asus", "chromebook", "\u0644\u0627\u0628\u062A\u0648\u0628", "\u0644\u0627\u0628 \u062A\u0648\u0628", "\u062D\u0627\u0633\u0648\u0628 \u0645\u062D\u0645\u0648\u0644", "\u0645\u0627\u0643 \u0628\u0648\u0643"],
  gaming: ["game console", "playstation", "ps5", "xbox", "nintendo", "gaming", "console", "\u0628\u0644\u0627\u064A\u0633\u062A\u064A\u0634\u0646", "\u0627\u0643\u0633 \u0628\u0648\u0643\u0633", "\u0646\u064A\u0646\u062A\u0646\u062F\u0648", "\u0627\u0644\u0639\u0627\u0628"],
  tvs: ["smart tv", "television", "tv", "oled", "qled", "led tv", "\u0634\u0627\u0634\u0629", "\u062A\u0644\u0641\u0632\u064A\u0648\u0646", "\u062A\u0644\u064A\u0641\u0632\u064A\u0648\u0646"],
  home: ["home", "kitchen", "furniture", "washing machine", "refrigerator", "microwave", "air conditioner", "home appliances", "\u0645\u0646\u0632\u0644", "\u0645\u0637\u0628\u062E", "\u0627\u062B\u0627\u062B", "\u063A\u0633\u0627\u0644\u0629", "\u062B\u0644\u0627\u062C\u0629", "\u0645\u064A\u0643\u0631\u0648\u0648\u064A\u0641", "\u062A\u0643\u064A\u064A\u0641", "\u0627\u062C\u0647\u0632\u0629 \u0645\u0646\u0632\u0644\u064A\u0629"],
  wearables: ["smartwatch", "watch", "fitness tracker", "\u0633\u0627\u0639\u0629 \u0630\u0643\u064A\u0629", "\u0633\u0627\u0639\u0627\u062A"],
  fashion: ["fashion", "shoes", "clothing", "\u0645\u0644\u0627\u0628\u0633", "\u0627\u062D\u0630\u064A\u0629", "\u0645\u0648\u0636\u0629"],
  electronics: ["electronics", "gadget", "\u0627\u0644\u0643\u062A\u0631\u0648\u0646\u064A\u0627\u062A"],
  audio: ["headphones", "earbuds", "speaker", "\u0633\u0645\u0627\u0639\u0627\u062A", "\u0633\u0645\u0627\u0639\u0629", "\u0645\u0643\u0628\u0631 \u0635\u0648\u062A"],
  beauty: ["beauty", "skincare", "cosmetics", "\u062C\u0645\u0627\u0644", "\u0639\u0646\u0627\u064A\u0629", "\u0645\u0643\u064A\u0627\u062C"],
  sports: ["sports", "fitness", "gym", "\u0631\u064A\u0627\u0636\u0629", "\u062C\u064A\u0645", "\u0644\u064A\u0627\u0642\u0629"],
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
  if (pc === slug) return true;
  if (pc.includes(slug) || slug.includes(pc)) return true;
  const keywords = CATEGORY_SEARCH_KEYWORDS[slug];
  if (keywords) {
    return keywords.some((kw) => pc.includes(kw.toLowerCase()));
  }
  return false;
}

const STRICT_DEVICE_CATEGORY_SLUGS = new Set(["phones", "laptops", "gaming", "tvs"]);

const STRICT_DEVICE_TERMS: Record<string, RegExp> = {
  phones: /\b(?:iphones?|smartphones?|mobile\s+phones?|cell\s+phones?|galaxy(?:\s+s\d+)?|google\s+pixel|pixel\s+\d+|oneplus|redmi|oppo|realme|xiaomi|huawei|phones?)\b|\u0647\u0627\u062A\u0641|\u0645\u0648\u0628\u0627\u064A\u0644|\u062C\u0648\u0627\u0644|\u0627\u064A\u0641\u0648\u0646|\u0633\u0627\u0645\u0633\u0648\u0646\u062C|\u0634\u0627\u0648\u0645\u064A|\u0627\u0648\u0628\u0648|\u0631\u064A\u0644\u0645\u064A/iu,
  laptops: /\b(?:laptops?|notebooks?|macbooks?|chromebooks?|ultrabooks?|thinkpads?|dell|hp|lenovo|asus)\b|\u0644\u0627\u0628\u062A\u0648\u0628|\u0644\u0627\u0628\s*\u062A\u0648\u0628|\u062D\u0627\u0633\u0648\u0628\s*\u0645\u062D\u0645\u0648\u0644|\u0645\u0627\u0643\s*\u0628\u0648\u0643/iu,
  gaming: /\b(?:game\s+consoles?|consoles?|playstations?|ps[345]|xboxes?|nintendo\s+switch|steam\s+deck|gaming)\b|\u0628\u0644\u0627\u064A\u0633\u062A\u064A\u0634\u0646|\u0627\u0643\u0633\s*\u0628\u0648\u0643\u0633|\u0646\u064A\u0646\u062A\u0646\u062F\u0648|\u0627\u0644\u0639\u0627\u0628|\u062C\u064A\u0645\u064A\u0646\u062C/iu,
  tvs: /\b(?:tvs?|televisions?|smart\s+tvs?|led\s+tvs?|oled\s+tvs?|qled\s+tvs?)\b|\u0634\u0627\u0634\u0629|\u0634\u0627\u0634\u0627\u062A|\u062A\u0644\u0641\u0632\u064A\u0648\u0646|\u062A\u0644\u064A\u0641\u0632\u064A\u0648\u0646/iu,
};

const DEVICE_ACCESSORY_RE =
  /\b(?:cases?|covers?|cables?|chargers?|stickers?|holders?|screen\s*protectors?|tempered\s*glass|wallets?|skins?|decals?|bags?|sleeves?|straps?|mounts?|brackets?|camera\s+lens(?:es)?|lens\s*protector|ear\s*pads?)\b|\u062C\u0631\u0627\u0628|\u0643\u0641\u0631|\u0643\u0627\u0628\u0644|\u0634\u0627\u062D\u0646|\u062D\u0627\u0641\u0638\u0629|\u0644\u0627\u0635\u0642|\u0627\u0633\u062A\u064A\u0643\u0631/iu;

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
  if (hasAccessoryTerm(text) || DEVICE_ACCESSORY_RE.test(text)) return false;

  if (STRICT_DEVICE_CATEGORY_SLUGS.has(slug)) {
    return STRICT_DEVICE_TERMS[slug]?.test(text) ?? false;
  }

  const keywords = CATEGORY_SEARCH_KEYWORDS[slug] ?? [slug.replace(/-/g, " ")];
  const lower = text.toLowerCase();
  return keywords.some((keyword) => lower.includes(keyword.toLowerCase()));
}

export function filterProductsForCategory<T extends CategoryFilterProduct>(
  products: readonly T[],
  categorySlug: string,
): T[] {
  const seen = new Set<string>();
  return products.filter((product) => {
    if (!productMatchesCategoryListing(product, categorySlug)) return false;
    const key = String(product.id ?? product.title ?? product.name ?? "");
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
