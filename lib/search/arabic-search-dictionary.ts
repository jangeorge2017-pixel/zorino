import { normalizeArabicText } from "@/lib/search/text-normalization";
import { translateWithCache } from "@/lib/search/translation";
import { setBoundedCacheEntry } from "@/lib/utils/bounded-map-cache";
import {
  MEMORY_CACHE_MAX_ENTRIES,
  MEMORY_CACHE_TTL_MS,
} from "@/lib/memory-guard";

export type ArabicSearchExpansion = {
  english: string[];
  arabic: string[];
};

const ARABIC_RE = /[\u0600-\u06FF]/;
const DYNAMIC_CACHE_LIMIT = MEMORY_CACHE_MAX_ENTRIES;
const DYNAMIC_CACHE_TTL_MS = MEMORY_CACHE_TTL_MS;
const DYNAMIC_TRANSLATION_TIMEOUT_MS = 120;

const TRANSLITERATION: Readonly<Record<string, string>> = {
  "\u0627": "a",
  "\u0623": "a",
  "\u0625": "i",
  "\u0622": "a",
  "\u0628": "b",
  "\u062A": "t",
  "\u062B": "th",
  "\u062C": "g",
  "\u062D": "h",
  "\u062E": "kh",
  "\u062F": "d",
  "\u0630": "dh",
  "\u0631": "r",
  "\u0632": "z",
  "\u0633": "s",
  "\u0634": "sh",
  "\u0635": "s",
  "\u0636": "d",
  "\u0637": "t",
  "\u0638": "z",
  "\u0639": "a",
  "\u063A": "gh",
  "\u0641": "f",
  "\u0642": "q",
  "\u0643": "k",
  "\u0644": "l",
  "\u0645": "m",
  "\u0646": "n",
  "\u0647": "h",
  "\u0629": "a",
  "\u0648": "w",
  "\u064A": "y",
  "\u0649": "a",
};

const DICTIONARY_SOURCE: Readonly<Record<string, readonly string[]>> = {
  // Phones / brands
  "\u0627\u064A\u0641\u0648\u0646": ["iphone"],
  "\u0627\u064A\u0628\u0627\u062F": ["ipad"],
  "\u0627\u064A\u0631\u0628\u0648\u062F\u0632": ["airpods"],
  "\u0627\u064A\u0631\u0628\u0648\u062F": ["airpods"],
  "\u062C\u0648\u0627\u0644": ["phone", "mobile", "smartphone"],
  "\u0645\u0648\u0628\u0627\u064A\u0644": ["phone", "mobile", "smartphone"],
  "\u0647\u0627\u062A\u0641": ["phone", "mobile", "smartphone"],
  "\u062A\u0644\u064A\u0641\u0648\u0646": ["phone", "mobile", "smartphone"],
  "\u0633\u0627\u0645\u0633\u0648\u0646\u062C": ["samsung"],
  "\u062C\u0627\u0644\u0627\u0643\u0633\u064A": ["galaxy"],
  "\u062C\u0627\u0644\u0643\u0633\u064A": ["galaxy"],
  "\u0646\u0648\u062A": ["note"],
  "\u0634\u0627\u0648\u0645\u064A": ["xiaomi"],
  "\u0631\u064A\u062F\u0645\u064A": ["redmi"],
  "\u0647\u0648\u0627\u0648\u064A": ["huawei"],
  "\u0627\u0648\u0628\u0648": ["oppo"],
  "\u0641\u064A\u0641\u0648": ["vivo"],
  "\u0631\u064A\u0644\u0645\u064A": ["realme"],
  "\u0628\u064A\u0643\u0633\u0644": ["pixel"],
  "\u0648\u0646 \u0628\u0644\u0633": ["oneplus"],
  "\u0645\u0627\u0643 \u0628\u0648\u0643": ["macbook"],
  "\u0645\u0627\u0643\u0628\u0648\u0643": ["macbook"],
  "\u0644\u0627\u0628 \u062A\u0648\u0628": ["laptop"],
  "\u0644\u0627\u0628\u062A\u0648\u0628": ["laptop"],
  "\u0643\u0645\u0628\u064A\u0648\u062A\u0631": ["computer", "pc"],
  "\u062A\u0627\u0628\u0644\u062A": ["tablet"],
  "\u0633\u0627\u0639\u0629": ["watch"],
  "\u0633\u0627\u0639\u0629 \u0630\u0643\u064A\u0629": ["smart watch"],

  // Appliances (requested)
  "\u0628\u0648\u062A\u062C\u0627\u0632": ["cooker", "gas stove", "oven"],
  "\u0628\u0648\u062A\u0627\u062C\u0627\u0632": ["cooker", "gas stove", "oven"],
  "\u0628\u0648\u062A\u062C\u0627\u0632\u0627\u062A": ["cooker", "gas stove", "oven"],
  "\u0641\u0631\u0646": ["oven"],
  "\u062B\u0644\u0627\u062C\u0629": ["refrigerator", "fridge"],
  "\u062B\u0644\u0627\u062C\u0647": ["refrigerator", "fridge"],
  "\u062A\u0644\u0627\u062C\u0629": ["refrigerator", "fridge"],
  "\u062A\u0644\u0627\u062C\u0647": ["refrigerator", "fridge"],
  "\u062B\u0644\u0627\u062C\u0627\u062A": ["refrigerator", "fridge"],
  "\u0641\u0631\u064A\u0632\u0631": ["freezer"],
  "\u062F\u064A\u0628 \u0641\u0631\u064A\u0632\u0631": ["deep freezer"],
  "\u063A\u0633\u0627\u0644\u0629": ["washing machine", "washer"],
  "\u063A\u0633\u0627\u0644\u0647": ["washing machine", "washer"],
  "\u063A\u0633\u0627\u0644\u0627\u062A": ["washing machine", "washer"],
  "\u063A\u0633\u0627\u0644\u0629 \u0645\u0644\u0627\u0628\u0633": ["washing machine", "washer"],
  "\u063A\u0633\u0627\u0644\u0629 \u0627\u0637\u0628\u0627\u0642": ["dishwasher"],
  "\u062A\u0643\u064A\u064A\u0641": ["air conditioner", "ac"],
  "\u062A\u0643\u064A\u064A\u0641\u0627\u062A": ["air conditioner", "ac"],
  "\u0645\u0643\u064A\u0641": ["air conditioner", "ac"],
  "\u0645\u064A\u0643\u0631\u0648\u0648\u064A\u0641": ["microwave"],
  "\u0645\u064A\u0643\u0631\u0648\u064A\u0641": ["microwave"],
  "\u0645\u0627\u064A\u0643\u0631\u0648\u0648\u064A\u0641": ["microwave"],
  "\u0645\u0627\u064A\u0643\u0631\u0648\u064A\u0641": ["microwave"],

  // TV / audio
  "\u0634\u0627\u0634\u0629": ["tv", "smart tv", "screen", "monitor"],
  "\u0634\u0627\u0634\u0647": ["tv", "smart tv", "screen", "monitor"],
  "\u062A\u0644\u0641\u0632\u064A\u0648\u0646": ["tv", "smart tv", "television"],
  "\u062A\u0644\u064A\u0641\u0632\u064A\u0648\u0646": ["tv", "smart tv", "television"],
  "\u0633\u0645\u0627\u0639\u0629": ["headphones", "earbuds", "headset"],
  "\u0633\u0645\u0627\u0639\u0647": ["headphones", "earbuds", "headset"],
  "\u0633\u0645\u0627\u0639\u0627\u062A": ["headphones", "earbuds", "headset"],
  "\u0633\u0645\u0627\u0639\u0627\u062A \u0631\u0627\u0633": ["headphones", "headset"],
  "\u0633\u0645\u0627\u0639\u0627\u062A \u0627\u0630\u0646": ["earbuds", "earphones"],

  // Common accessories / other
  "\u0627\u0633\u0643\u0631\u064A\u0646\u0647": ["screen protector", "tempered glass"],
  "\u0627\u0633\u0643\u0631\u064A\u0646\u0629": ["screen protector", "tempered glass"],
  "\u0627\u0633\u0643\u0631\u064A\u0646": ["screen protector", "tempered glass"],
  "\u0648\u0627\u0642\u064A \u0634\u0627\u0634\u0629": ["screen protector", "tempered glass"],
  "\u0648\u0627\u0642\u064A \u0634\u0627\u0634\u0647": ["screen protector", "tempered glass"],
  "\u0644\u0635\u0642\u0629 \u0634\u0627\u0634\u0629": ["screen protector", "tempered glass"],
  "\u0632\u062C\u0627\u062C \u0634\u0627\u0634\u0629": ["screen protector", "tempered glass"],
  "\u0634\u0627\u0634\u0629 \u062D\u0645\u0627\u064A\u0629": ["screen protector", "tempered glass"],
  "\u062D\u0645\u0627\u064A\u0629 \u0634\u0627\u0634\u0629": ["screen protector", "tempered glass"],
  "\u0634\u0627\u062D\u0646": ["charger"],
  "\u0643\u0627\u0628\u0644": ["cable"],
  "\u0648\u0635\u0644\u0629": ["cable"],
  "\u0648\u0635\u0644\u0647": ["cable"],
  "\u063A\u0637\u0627\u0621": ["case", "cover"],
  "\u062C\u0631\u0627\u0628": ["case", "cover", "pouch"],
  "\u0643\u0641\u0631": ["case", "cover", "pouch"],
  "\u0643\u064A\u0633": ["case", "cover", "pouch", "bag"],
  "\u062D\u0627\u0641\u0638\u0629": ["case", "cover"],
  "\u062D\u0627\u0641\u0638\u0647": ["case", "cover"],
  "\u0628\u0637\u0627\u0631\u064A\u0629": ["battery"],
  "\u0628\u0637\u0627\u0631\u064A\u0647": ["battery"],
  "\u0628\u0627\u0648\u0631 \u0628\u0627\u0646\u0643": ["power bank"],
  "\u0634\u0627\u062D\u0646 \u0645\u062A\u0646\u0642\u0644": ["power bank"],
  "\u0637\u0627\u0628\u0639\u0629": ["printer"],
  "\u0637\u0627\u0628\u0639\u0647": ["printer"],
  "\u0645\u0643\u0646\u0633\u0629": ["vacuum cleaner", "vacuum"],
  "\u0645\u0643\u0646\u0633\u0647": ["vacuum cleaner", "vacuum"],
  "\u062E\u0644\u0627\u0637": ["blender", "mixer"],
  "\u0645\u0643\u0648\u0627\u0629": ["iron"],
  "\u0645\u0643\u0648\u0627\u0647": ["iron"],
  "\u0633\u062E\u0627\u0646": ["water heater", "heater"],
  "\u0645\u0631\u0648\u062D\u0629": ["fan"],
  "\u0645\u0631\u0648\u062D\u0647": ["fan"],
  "\u0644\u0645\u0628\u0629": ["bulb", "light"],
  "\u0643\u0627\u0645\u064A\u0631\u0627": ["camera"],
  "\u0645\u0627\u0648\u0633": ["mouse"],
  "\u0643\u064A\u0628\u0648\u0631\u062F": ["keyboard"],
  "\u0644\u0648\u062D\u0629 \u0645\u0641\u0627\u062A\u064A\u062D": ["keyboard"],
  "انفنكس": ["infinix"],
  "إنفنكس": ["infinix"],
  "انفنيكس": ["infinix"],
  "انفينكس": ["infinix"],
  "هوت": ["hot"],
  "سمارت": ["smart"],
  "بوكو": ["poco"],
  "اونر": ["honor"],
  "أونر": ["honor"],
  "هونر": ["honor"],
  "تكنو": ["tecno"],
  "تيكنو": ["tecno"],
  "نوكيا": ["nokia"],
  "موتورولا": ["motorola"],
  "ونبلس": ["oneplus"],
  "شارب": ["sharp"],
  "بلاك شارك": ["black shark"],
  "بلاك شارب": ["black shark"],
  "تورنيدو": ["tornado"],
  "فريش": ["fresh"],
  "بيكو": ["beko"],
  "الجي": ["lg"],
  "ال جي": ["lg"],
};

const DICTIONARY = new Map<string, string[]>();
for (const [key, values] of Object.entries(DICTIONARY_SOURCE)) {
  const normalizedKey = normalizeArabicSearch(key);
  const normalizedValues = values.map((value) => normalizeArabicSearch(value)).filter(Boolean);
  if (!normalizedKey) continue;
  DICTIONARY.set(normalizedKey, [
    ...new Set([...(DICTIONARY.get(normalizedKey) ?? []), ...normalizedValues]),
  ]);
}

const ENGLISH_TO_ARABIC_KEYS = new Map<string, Set<string>>();
for (const [rawKey, values] of Object.entries(DICTIONARY_SOURCE)) {
  const normalizedArabicKey = normalizeArabicSearch(rawKey);
  for (const value of values) {
    const normalizedEnglish = normalizeArabicSearch(value);
    if (!normalizedEnglish) continue;
    const set = ENGLISH_TO_ARABIC_KEYS.get(normalizedEnglish) ?? new Set<string>();
    set.add(rawKey);
    if (normalizedArabicKey) set.add(normalizedArabicKey);
    ENGLISH_TO_ARABIC_KEYS.set(normalizedEnglish, set);
  }
}

export function arabicTokenEnglishValues(token: string): string[] {
  const key = normalizeArabicSearch(token);
  return key ? [...(DICTIONARY.get(key) ?? [])] : [];
}

export function englishTokenArabicAliases(token: string): string[] {
  const key = normalizeArabicSearch(token).toLowerCase();
  return key ? [...(ENGLISH_TO_ARABIC_KEYS.get(key) ?? [])] : [];
}

const PHONETIC_ARABIC_CHARS: Readonly<Record<string, string>> = {
  "ا": "a",
  "ب": "b",
  "ت": "t",
  "ث": "th",
  "ج": "j",
  "ح": "h",
  "خ": "kh",
  "د": "d",
  "ذ": "dh",
  "ر": "r",
  "ز": "z",
  "س": "s",
  "ش": "sh",
  "ص": "s",
  "ض": "d",
  "ط": "t",
  "ظ": "z",
  "ع": "a",
  "غ": "gh",
  "ف": "f",
  "ق": "q",
  "ك": "k",
  "ل": "l",
  "م": "m",
  "ن": "n",
  "ه": "h",
};

/** Local, network-free phonetic transliteration for an unknown Arabic word. */
export function transliterateArabicWord(word: string): string {
  const cleaned = normalizeArabicSearch(word)
    .replace(/[ءؤئ]/g, "")
    .split(/\s+/)[0] ?? "";
  if (!cleaned) return "";
  let core = cleaned;
  if (core.startsWith("ال") && core.length > 4) core = core.slice(2);

  let out = "";
  for (let i = 0; i < core.length; i++) {
    const ch = core[i];
    if (ch === "و") {
      if (core[i + 1] === "و") {
        i++;
        out += "u";
      } else {
        const prev = i > 0 ? core[i - 1] : "";
        const prevIsConsonant = Boolean(prev) && prev !== "ا" && prev !== "و" && prev !== "ي";
        out += prevIsConsonant || i === core.length - 1 ? "u" : "w";
      }
      continue;
    }
    if (ch === "ي") {
      out += "i";
      continue;
    }
    if (ch === "ه" && i === core.length - 1 && core.length > 2) {
      out += "a";
      continue;
    }
    if (ch === "ع") {
      if (i === 0) out += "a";
      continue;
    }
    out += PHONETIC_ARABIC_CHARS[ch] ?? "";
  }

  const latin = out.toLowerCase().replace(/[^a-z]/g, "").replace(/^a+/, (m) => m.slice(0, 1));
  return latin.length >= 2 ? latin : latin || "brand";
}

const ARABIC_SEGMENT_STOPWORDS = new Set([
  "ال",
  "مع",
  "في",
  "من",
  "علي",
  "الي",
  "عن",
  "او",
  "بدون",
  "ل",
  "ب",
]);

/**
 * Translate an Arabic / mixed Arabic-Latin query in ORIGINAL TOKEN ORDER.
 * Multi-word dictionary phrases (up to 3 words) match before single tokens;
 * Latin tokens are preserved verbatim; unknown Arabic words use local phonetic
 * transliteration (never a network call). Output elements may be multi-word
 * English phrases ("washing machine", "black shark").
 */
export function translateArabicSegmentsInOrder(text: string): string[] {
  const rawTokens = String(text ?? "")
    .split(/\s+/)
    .map((token) => token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter(Boolean);
  const out: string[] = [];

  for (let i = 0; i < rawTokens.length; i++) {
    const token = rawTokens[i];
    if (!ARABIC_RE.test(token)) {
      out.push(token.toLowerCase());
      continue;
    }

    let matchedWidth = 0;
    let matchedValue = "";
    for (const width of [3, 2, 1]) {
      const slice = rawTokens.slice(i, i + width);
      if (slice.length < width) continue;
      if (!slice.every((part) => ARABIC_RE.test(part))) continue;
      const phraseKey = normalizeArabicSearch(slice.join(" "));
      if (!phraseKey) continue;
      const values = DICTIONARY.get(phraseKey);
      if (values && values.length > 0) {
        matchedWidth = width;
        matchedValue = values[0];
        break;
      }
    }

    if (matchedWidth > 0) {
      out.push(matchedValue);
      i += matchedWidth - 1;
      continue;
    }

    const normalized = normalizeArabicSearch(token);
    if (!normalized || ARABIC_SEGMENT_STOPWORDS.has(normalized)) continue;
    const phonetic = transliterateArabicWord(token);
    if (phonetic) out.push(phonetic);
  }

  return out;
}

const DYNAMIC_CACHE = new Map<string, { values: string[]; expiresAt: number }>();

function isArabicToken(token: string): boolean {
  return ARABIC_RE.test(token);
}

function transliterateToken(token: string): string {
  return [...token].map((char) => TRANSLITERATION[char] ?? "").join("");
}

function readDynamicCache(token: string): string[] | null {
  const entry = DYNAMIC_CACHE.get(token);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    DYNAMIC_CACHE.delete(token);
    return null;
  }
  DYNAMIC_CACHE.delete(token);
  DYNAMIC_CACHE.set(token, entry);
  return entry.values;
}

function writeDynamicCache(token: string, values: string[]): void {
  DYNAMIC_CACHE.delete(token);
  setBoundedCacheEntry(
    DYNAMIC_CACHE,
    token,
    { values, expiresAt: Date.now() + DYNAMIC_CACHE_TTL_MS },
    DYNAMIC_CACHE_LIMIT,
  );
}

export function resetArabicSearchDynamicCacheForTests(): void {
  DYNAMIC_CACHE.clear();
}

export function normalizeArabicSearch(text: string): string {
  return normalizeArabicText(text)
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .map((token) => token.replace(/^\u0627\u0644(?=.{2,})/, ""))
    .filter(Boolean)
    .join(" ")
    .trim();
}

export function getArabicSearchExpansionSync(query: string): ArabicSearchExpansion {
  const normalized = normalizeArabicSearch(query);
  const tokens = normalized.split(/\s+/).filter(Boolean);
  const english = new Set<string>();
  const arabic = new Set<string>();

  for (const token of tokens) {
    if (isArabicToken(token)) arabic.add(token);
    for (const value of DICTIONARY.get(token) ?? []) english.add(value);
  }

  for (const [key, values] of DICTIONARY) {
    if (!key.includes(" ")) continue;
    if (normalized !== key && !normalized.includes(` ${key} `) && !normalized.startsWith(`${key} `) && !normalized.endsWith(` ${key}`)) continue;
    for (const token of key.split(/\s+/)) arabic.add(token);
    for (const value of values) english.add(value);
  }

  return { english: [...english], arabic: [...arabic] };
}

async function translateArabicToken(token: string): Promise<string[]> {
  const cached = readDynamicCache(token);
  if (cached) return cached;

  let translated = token;
  try {
    const timeout = new Promise<string>((resolve) => {
      setTimeout(() => resolve(token), DYNAMIC_TRANSLATION_TIMEOUT_MS);
    });
    translated = await Promise.race([translateWithCache(token, "en", "ar"), timeout]);
  } catch {
    translated = token;
  }

  const values = new Set<string>();
  const normalizedTranslated = normalizeArabicSearch(translated);
  if (normalizedTranslated && normalizedTranslated !== token && !ARABIC_RE.test(normalizedTranslated)) {
    for (const part of normalizedTranslated.split(/\s+/)) {
      if (part.length > 1) values.add(part);
    }
  }
  const fallback = transliterateToken(token);
  if (fallback.length > 1 && !ARABIC_RE.test(fallback)) values.add(fallback);

  const result = [...values];
  writeDynamicCache(token, result);
  return result;
}

export async function expandArabicSearchQuery(
  query: string,
  options?: { allowDynamicTranslation?: boolean },
): Promise<ArabicSearchExpansion> {
  const expansion = getArabicSearchExpansionSync(query);
  if (options?.allowDynamicTranslation === false) return expansion;

  const english = new Set(expansion.english);
  const tokens = normalizeArabicSearch(query)
    .split(/\s+/)
    .filter((token) => token.length > 1 && isArabicToken(token) && !DICTIONARY.has(token));

  for (const values of await Promise.all(tokens.map((token) => translateArabicToken(token)))) {
    for (const value of values) english.add(value);
  }

  return { english: [...english], arabic: expansion.arabic };
}
