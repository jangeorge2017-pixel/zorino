/**
 * Translation utilities for search queries
 * Arabic detection + local dictionary + lightweight API fallback.
 */

import {
  getArabicSearchExpansionSync,
  translateArabicSegmentsInOrder,
} from "@/lib/search/arabic-search-dictionary";
import {
  readBoundedCacheEntry,
  setBoundedCacheEntry,
} from "@/lib/utils/bounded-map-cache";
import { fetchBounded } from "@/lib/utils/bounded-fetch";
import {
  MEMORY_CACHE_MAX_ENTRIES,
  MEMORY_CACHE_TTL_MS,
} from "@/lib/memory-guard";

const ARABIC_UNICODE_RANGES = [
  [0x0600, 0x06ff],
  [0x0750, 0x077f],
  [0x08a0, 0x08ff],
  [0xfb50, 0xfdff],
  [0xfe70, 0xfeff],
];

export function isArabic(text: string): boolean {
  if (!text || typeof text !== "string") return false;
  for (const char of text) {
    const code = char.charCodeAt(0);
    for (const [start, end] of ARABIC_UNICODE_RANGES) {
      if (code >= start && code <= end) return true;
    }
  }
  return false;
}

interface GoogleTranslateConfig {
  apiKey: string;
  baseUrl?: string;
}

let translateConfig: GoogleTranslateConfig | null = null;

export function initGoogleTranslate(): void {
  const apiKey = process.env.GOOGLE_TRANSLATE_API_KEY;
  if (apiKey) {
    translateConfig = { apiKey, baseUrl: "https://translation.googleapis.com/language/translate/v2" };
  }
}

export function isGoogleTranslateAvailable(): boolean {
  return translateConfig !== null && !!translateConfig.apiKey;
}

const LIBRETRANSLATE_ENDPOINTS = [
  "https://libretranslate.de/translate",
  "https://translate.argosopentech.com/translate",
  "https://libretranslate.com/translate",
];

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'");
}

async function translateWithLibreTranslate(
  text: string,
  targetLang: string = "en",
  sourceLang?: string,
): Promise<string> {
  const payload = { q: text, source: sourceLang || "auto", target: targetLang, format: "text" };
  for (const endpoint of LIBRETRANSLATE_ENDPOINTS) {
    try {
      const response = await fetchBounded(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(1200),
      });
      if (!response.ok) continue;
      const data = await response.json();
      if (data.translatedText) return decodeHtmlEntities(String(data.translatedText));
    } catch {
      // try next
    }
  }
  return text;
}

export async function translateText(
  text: string,
  targetLang: string = "en",
  sourceLang?: string,
): Promise<string> {
  if (!text || typeof text !== "string") return text;
  if (!translateConfig) initGoogleTranslate();
  if (!translateConfig) return translateWithLibreTranslate(text, targetLang, sourceLang);

  try {
    const params = new URLSearchParams({ q: text, target: targetLang, key: translateConfig.apiKey });
    if (sourceLang) params.set("source", sourceLang);
    const response = await fetchBounded(`${translateConfig.baseUrl}?${params.toString()}`, {
      method: "GET",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return translateWithLibreTranslate(text, targetLang, sourceLang);
    const data = await response.json();
    const translated = data.data?.translations?.[0]?.translatedText;
    return translated ? decodeHtmlEntities(String(translated)) : translateWithLibreTranslate(text, targetLang, sourceLang);
  } catch {
    return translateWithLibreTranslate(text, targetLang, sourceLang);
  }
}

interface CacheEntry {
  value: string;
  expiresAt: number;
}

const translationCache = new Map<string, CacheEntry>();
const TRANSLATION_CACHE_TTL = MEMORY_CACHE_TTL_MS;
const TRANSLATION_CACHE_MAX_ENTRIES = MEMORY_CACHE_MAX_ENTRIES;

function getCacheKey(text: string, targetLang: string, sourceLang?: string): string {
  return `${sourceLang || "auto"}:${targetLang}:${text}`;
}

function getCachedTranslation(text: string, targetLang: string, sourceLang?: string): string | null {
  const entry = readBoundedCacheEntry(translationCache, getCacheKey(text, targetLang, sourceLang));
  return entry ? entry.value : null;
}

function setCachedTranslation(text: string, translated: string, targetLang: string, sourceLang?: string): void {
  setBoundedCacheEntry(
    translationCache,
    getCacheKey(text, targetLang, sourceLang),
    { value: translated, expiresAt: Date.now() + TRANSLATION_CACHE_TTL },
    TRANSLATION_CACHE_MAX_ENTRIES,
  );
}

export async function translateWithCache(
  text: string,
  targetLang: string = "en",
  sourceLang?: string,
): Promise<string> {
  if (!text || typeof text !== "string") return text;
  const cached = getCachedTranslation(text, targetLang, sourceLang);
  if (cached !== null) return cached;
  const translated = await translateText(text, targetLang, sourceLang);
  setCachedTranslation(text, translated, targetLang, sourceLang);
  return translated;
}

function localArabicToEnglish(text: string): string | null {
  const ordered = translateArabicSegmentsInOrder(text).join(" ").trim();
  if (ordered && !isArabic(ordered)) return ordered;
  const expansion = getArabicSearchExpansionSync(text);
  const picked = expansion.english.find((v) => v.trim().split(/\s+/).length > 1) ?? expansion.english[0];
  return picked ? picked.trim() : null;
}

export async function detectAndTranslateArabic(query: string): Promise<{
  originalQuery: string;
  translatedQuery: string;
  wasTranslated: boolean;
  isArabic: boolean;
  unresolvedArabic: boolean;
}> {
  if (!query || typeof query !== "string") {
    return { originalQuery: query, translatedQuery: query, wasTranslated: false, isArabic: false, unresolvedArabic: false };
  }

  const isArabicQuery = isArabic(query);
  if (!isArabicQuery) {
    return { originalQuery: query, translatedQuery: query, wasTranslated: false, isArabic: false, unresolvedArabic: false };
  }

  const local = localArabicToEnglish(query);
  if (local) {
    return { originalQuery: query, translatedQuery: local, wasTranslated: true, isArabic: true, unresolvedArabic: false };
  }

  const translatedQuery = await translateWithCache(query, "en", "ar");
  const safeTranslated = translatedQuery && translatedQuery !== query && !isArabic(translatedQuery)
    ? translatedQuery
    : "";

  return {
    originalQuery: query,
    translatedQuery: safeTranslated || query,
    wasTranslated: Boolean(safeTranslated),
    isArabic: true,
    unresolvedArabic: !safeTranslated,
  };
}
