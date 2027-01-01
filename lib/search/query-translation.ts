import {
  expandArabicSearchQuery,
  translateArabicSegmentsInOrder,
} from "@/lib/search/arabic-search-dictionary";
import { detectAndTranslateArabic } from "@/lib/search/translation";

/**
 * Franco-Arab (Arabic written in Latin script) to English device-word mapping.
 * Keys are common Franco-Arab spellings, values are canonical English tokens.
 * Sorted longest-first so multi-word phrases match before single words.
 */
const FRANCO_ARAB_TRANSLITERATION: ReadonlyArray<[franco: string, english: string]> = ([
  ["macbook pro", "macbook pro"],
  ["macbook", "macbook"],
  ["airpods", "airpods"],
  ["air pods", "airpods"],
  ["apple watch", "apple watch"],
  ["iphone", "iphone"],
  ["ipad", "ipad"],
  ["apple", "apple"],
  ["pro", "pro"],
  ["max", "max"],
  ["ultra", "ultra"],
  ["mini", "mini"],
  ["plus", "plus"],
  ["fold", "fold"],
  ["flip", "flip"],
  ["galaxy", "galaxy"],
  ["samsung", "samsung"],
  ["pixel", "pixel"],
  ["watch", "watch"],
  ["gb", "gb"],
  ["tb", "tb"],
  ["ayfon", "iphone"],
  ["ayphone", "iphone"],
  ["aifon", "iphone"],
  ["aiphone", "iphone"],
  ["aypad", "ipad"],
  ["aipad", "ipad"],
  ["aypods", "airpods"],
  ["aipods", "airpods"],
  ["aypro", "pro"],
  ["aymax", "max"],
  ["ayultra", "ultra"],
  ["aymini", "mini"],
  ["ayplus", "plus"],
  ["ayfold", "fold"],
  ["ayflip", "flip"],
  ["aygalaxy", "galaxy"],
  ["aysamsung", "samsung"],
  ["aypixel", "pixel"],
  ["aywatch", "watch"],
  ["jigabayt", "gb"],
  ["jigabyte", "gb"],
  ["gigabayt", "gb"],
  ["gigabyte", "gb"],
  ["tirabayt", "tb"],
  ["terabayt", "tb"],
  ["terabyte", "tb"],
] as [string, string][]).sort((a, b) => b[0].length - a[0].length);

const francoCache = new Map<string, string>();

function uniqueTerms(parts: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of parts) {
    const term = part.trim();
    if (!term || seen.has(term)) continue;
    seen.add(term);
    result.push(term);
  }
  return result;
}

const ARABIC_SCRIPT_RE = /[\u0600-\u06FF]/;

/**
 * Clean retrieval query for an Arabic/Franco-Arab look-up. The dictionary
 * expansion returns MANY synonyms in one string ("washing machine washer غسالة")
 * which, fed verbatim to strict all-token retrieval, only matches titles that
 * contain EVERY synonym — usually none. This selects the best single English
 * phrase (most words, then longest) and keeps any Latin tokens the shopper
 * already typed, so the underlying store is searched the way it actually labels
 * its catalog while the original Arabic still drives ranking via originalQuery.
 */
function selectPrimarySearchPhrase(
  sourceQuery: string,
  translatedQuery: string,
  expansionEnglish: readonly string[],
  arabicFallback: string,
): string {
  const ordered = translateArabicSegmentsInOrder(sourceQuery).join(" ").trim();
  if (ordered && !ARABIC_SCRIPT_RE.test(ordered)) return ordered;
  if (!ARABIC_SCRIPT_RE.test(translatedQuery)) return translatedQuery;
  // Latin tokens the shopper actually typed (mixed queries keep them verbatim:
  // brand names, series, model numbers like "Infinix Note 30", "S24 Ultra").
  const latinFromSource = sourceQuery
    .split(/\s+/)
    .filter((token) => token && !ARABIC_SCRIPT_RE.test(token))
    .map((token) => token.replace(/[^\p{L}\p{N}+._-]/gu, ""))
    .filter(Boolean);
  const englishTerms = expansionEnglish.filter(
    (term) => term && !ARABIC_SCRIPT_RE.test(term),
  );
  const multiWordPhrases = [...englishTerms]
    .filter((term) => term.trim().split(/\s+/).length > 1)
    .sort(
      (a, b) =>
        b.split(/\s+/).length - a.split(/\s+/).length || b.length - a.length,
    );
  const singleWordTerms = englishTerms.filter((term) => term.trim().split(/\s+/).length === 1);

  // Prefer one concrete multi-word product phrase (e.g. "screen protector",
  // "washing machine"). If only single-word synonyms exist (case/cover/pouch),
  // keep ONE representative to avoid over-constraining AND matching.
  const selectedEnglish = multiWordPhrases.length > 0
    ? [multiWordPhrases[0]]
    : singleWordTerms.slice(0, 1);

  // Preserve Latin model/brand tokens from the original mixed query, then the
  // translated concept. This makes "???? Infinix Note 30" search as
  // "Infinix Note 30 case/cover" (or screen protector, etc.).
  const clean = uniqueTerms([...latinFromSource, ...selectedEnglish]).join(" ");
  if (clean) return clean;
  // Fallback: strip Arabic script from translatedQuery but keep latin/digits.
  const latinFromTranslated = translatedQuery
    .split(/\s+/)
    .filter((token) => token && !ARABIC_SCRIPT_RE.test(token));
  return uniqueTerms([...latinFromSource, ...latinFromTranslated]).join(" ") || arabicFallback || translatedQuery;
}

function transliterateFrancoArab(text: string): string {
  const lower = text.toLowerCase();
  const cached = francoCache.get(lower);
  if (cached) return cached;
  let out = lower;
  for (const [franco, english] of FRANCO_ARAB_TRANSLITERATION) {
    const re = new RegExp(`(?:^|\\s)${franco}(?=$|\\s)`, "gi");
    if (!re.test(out)) continue;
    out = out.replace(re, (match) =>
      match.startsWith(" ") ? ` ${english}` : english,
    );
  }
  const result = out.replace(/\s+/g, " ").trim();
  if (francoCache.size >= 2000) francoCache.clear();
  francoCache.set(lower, result);
  return result;
}

export async function translateSearchQuery(query: string): Promise<{
  originalQuery: string;
  translatedQuery: string;
  /** Best single-phrase query to actually send to retrieval (see below). */
  searchQuery: string;
  wasTranslated: boolean;
  isArabic: boolean;
  isFrancoArab: boolean;
  unresolvedArabic: boolean;
}> {
  if (!query || typeof query !== "string") {
    return {
      originalQuery: query,
      translatedQuery: query,
      searchQuery: query,
      wasTranslated: false,
      isArabic: false,
      isFrancoArab: false,
      unresolvedArabic: false,
    };
  }

  const trimmed = query.trim();
  if (!trimmed) {
    return {
      originalQuery: query,
      translatedQuery: query,
      searchQuery: query,
      wasTranslated: false,
      isArabic: false,
      isFrancoArab: false,
      unresolvedArabic: false,
    };
  }

  // First, try Arabic script translation (frozen utility)
  const arabicResult = await detectAndTranslateArabic(trimmed);
  const expansion = await expandArabicSearchQuery(trimmed, {
    allowDynamicTranslation: !arabicResult.wasTranslated,
  });
  const expandedTerms = uniqueTerms([
    ...(arabicResult.wasTranslated ? [arabicResult.translatedQuery] : []),
    ...expansion.english,
    ...expansion.arabic,
  ]);

  if (arabicResult.wasTranslated || expandedTerms.length > 0) {
    // Arabic script was translated, now apply Franco-Arab on the result
    // in case there are mixed scripts
    const expandedQuery = expandedTerms.length > 0 ? expandedTerms.join(" ") : arabicResult.translatedQuery;
    const francoResult = transliterateFrancoArab(expandedQuery);
    const wasFrancoTranslated = francoResult !== expandedQuery;
    return {
      originalQuery: query,
      translatedQuery: francoResult,
      searchQuery: selectPrimarySearchPhrase(
        trimmed,
        francoResult,
        expansion.english,
        arabicResult.wasTranslated ? arabicResult.translatedQuery : trimmed,
      ),
      wasTranslated: true,
      isArabic: true,
      isFrancoArab: wasFrancoTranslated,
      unresolvedArabic: Boolean((arabicResult as { unresolvedArabic?: boolean }).unresolvedArabic && expandedTerms.length === 0),
    };
  }

  if (arabicResult.isArabic && (arabicResult as { unresolvedArabic?: boolean }).unresolvedArabic) {
    return {
      originalQuery: query,
      translatedQuery: trimmed,
      searchQuery: trimmed,
      wasTranslated: false,
      isArabic: true,
      isFrancoArab: false,
      unresolvedArabic: true,
    };
  }

  // Not Arabic script - check for Franco-Arab (Latin script Arabic words)
  const francoResult = transliterateFrancoArab(trimmed);
  const isFrancoArab = francoResult !== trimmed.toLowerCase();

  if (isFrancoArab) {
    return {
      originalQuery: query,
      translatedQuery: francoResult,
      searchQuery: francoResult,
      wasTranslated: true,
      isArabic: false,
      isFrancoArab: true,
      unresolvedArabic: false,
    };
  }

  // No translation needed
  return {
    originalQuery: query,
    translatedQuery: trimmed,
    searchQuery: trimmed,
    wasTranslated: false,
    isArabic: false,
    isFrancoArab: false,
    unresolvedArabic: false,
  };
}