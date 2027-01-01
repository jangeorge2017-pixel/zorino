/**
 * Brand + series lock for search queries (pure, zero imports so it is safe to
 * use from relevance, DB catalog, canonical assembly, and API routes without
 * introducing module cycles).
 *
 * When a query names a brand (or a brand-bound series like "galaxy") plus an
 * optional series ("note", "hot", …), the lock constrains EVERY relaxation
 * stage to that brand + series and rejects competing brands and incompatible
 * product types (appliances, laptops, backpacks, tissue boxes, pillow covers).
 */

export type BrandSeriesLock = {
  readonly hasLock: boolean;
  readonly brandIds: readonly string[];
  readonly seriesTokens: readonly string[];
  readonly wantsCase: boolean;
  readonly phoneContext: boolean;
};

type BrandSpec = {
  readonly id: string;
  readonly group: string;
  readonly queryAliases: readonly string[];
  readonly titleAliases: readonly string[];
  readonly skipCompeting?: boolean;
};

type BrandIndexEntry = {
  readonly spec: BrandSpec;
  readonly foldedQueryAliases: readonly string[];
  readonly foldedTitleAliases: readonly string[];
};

type SeriesSpec = {
  readonly id: string;
  readonly aliases: readonly string[];
  readonly impliesBrandId?: string;
  readonly onlyWithBrands?: readonly string[];
};

type SeriesIndexEntry = {
  readonly spec: SeriesSpec;
  readonly foldedAliases: readonly string[];
};

const BRAND_SPECS: readonly BrandSpec[] = [
  {
    id: "infinix",
    group: "infinix",
    queryAliases: ["infinix", "انفنكس", "إنفنكس", "انفنيكس", "إنفنيكس", "انفينكس"],
    titleAliases: ["infinix", "انفنكس", "إنفنكس", "انفنيكس", "انفينكس"],
  },
  {
    id: "tecno",
    group: "tecno",
    queryAliases: ["tecno", "تكنو", "تيكنو"],
    titleAliases: ["tecno", "تكنو", "تيكنو"],
  },
  {
    id: "samsung",
    group: "samsung",
    queryAliases: ["samsung", "سامسونج"],
    titleAliases: ["samsung", "galaxy", "سامسونج", "جالكسي", "جالاكسي"],
  },
  {
    id: "apple",
    group: "apple",
    queryAliases: ["apple", "ابل", "iphone", "ايفون"],
    titleAliases: ["apple", "iphone", "ابل", "ايفون"],
  },
  {
    id: "xiaomi",
    group: "xiaomi",
    queryAliases: ["xiaomi", "شاومي"],
    titleAliases: ["xiaomi", "شاومي"],
  },
  {
    id: "redmi",
    group: "xiaomi",
    queryAliases: ["redmi", "ريدمي"],
    titleAliases: ["redmi", "ريدمي"],
  },
  {
    id: "poco",
    group: "xiaomi",
    queryAliases: ["poco", "بوكو"],
    titleAliases: ["poco", "pocophone", "بوكو"],
  },
  {
    id: "oppo",
    group: "oppo",
    queryAliases: ["oppo", "اوبو"],
    titleAliases: ["oppo", "اوبو"],
  },
  {
    id: "realme",
    group: "realme",
    queryAliases: ["realme", "ريلمي"],
    titleAliases: ["realme", "ريلمي"],
  },
  {
    id: "vivo",
    group: "vivo",
    queryAliases: ["vivo", "فيفو"],
    titleAliases: ["vivo", "فيفو"],
  },
  {
    id: "huawei",
    group: "huawei",
    queryAliases: ["huawei", "هواوي"],
    titleAliases: ["huawei", "هواوي"],
  },
  {
    id: "honor",
    group: "honor",
    queryAliases: ["honor", "اونر", "هونر"],
    titleAliases: ["honor", "اونر", "هونر"],
  },
  {
    id: "nokia",
    group: "nokia",
    queryAliases: ["nokia", "نوكيا"],
    titleAliases: ["nokia", "نوكيا"],
  },
  {
    id: "motorola",
    group: "motorola",
    queryAliases: ["motorola", "موتورولا"],
    titleAliases: ["motorola", "moto", "موتورولا"],
  },
  {
    id: "oneplus",
    group: "oneplus",
    queryAliases: ["oneplus", "one plus", "ون بلس", "ونبلس"],
    titleAliases: ["oneplus", "one plus", "ون بلس", "ونبلس"],
  },
  {
    id: "sharp",
    group: "sharp",
    queryAliases: ["sharp", "شارب"],
    titleAliases: ["sharp", "شارب"],
  },
  {
    id: "blackshark",
    group: "blackshark",
    queryAliases: ["black shark", "blackshark", "بلاك شارك", "بلاك شارب"],
    titleAliases: ["black shark", "blackshark", "بلاك شارك", "بلاك شارب"],
  },
  {
    id: "lg",
    group: "lg",
    queryAliases: ["lg", "ال جي", "الجي"],
    titleAliases: ["lg", "ال جي", "الجي"],
  },
  {
    id: "tornado",
    group: "tornado",
    queryAliases: ["tornado", "تورنيدو"],
    titleAliases: ["tornado", "تورنيدو"],
  },
  {
    id: "fresh",
    group: "fresh",
    queryAliases: ["فريش"],
    titleAliases: ["fresh", "فريش"],
    skipCompeting: true,
  },
  {
    id: "beko",
    group: "beko",
    queryAliases: ["beko", "بيكو"],
    titleAliases: ["beko", "بيكو"],
  },
  {
    id: "sony",
    group: "sony",
    queryAliases: ["sony", "سوني"],
    titleAliases: ["sony", "xperia", "سوني"],
  },
  {
    id: "toshiba",
    group: "toshiba",
    queryAliases: ["toshiba", "توشيبا"],
    titleAliases: ["toshiba", "توشيبا"],
  },
  {
    id: "midea",
    group: "midea",
    queryAliases: ["midea", "ميديا"],
    titleAliases: ["midea", "ميديا"],
  },
  {
    id: "haier",
    group: "haier",
    queryAliases: ["haier", "هاير"],
    titleAliases: ["haier", "هاير"],
  },
  {
    id: "google",
    group: "google",
    queryAliases: ["google", "جوجل", "pixel"],
    titleAliases: ["google", "pixel", "جوجل"],
  },
];

const SERIES_SPECS: readonly SeriesSpec[] = [
  { id: "note", aliases: ["note", "نوت"] },
  { id: "hot", aliases: ["hot", "هوت"] },
  { id: "reno", aliases: ["reno", "رينو"] },
  { id: "spark", aliases: ["spark", "سبرك", "سبارك"] },
  { id: "camon", aliases: ["camon", "كامون"] },
  { id: "galaxy", aliases: ["galaxy", "جالكسي", "جالاكسي"], impliesBrandId: "samsung" },
  { id: "smart", aliases: ["smart", "سمارت"], onlyWithBrands: ["infinix", "tecno"] },
];

const PHONE_BRAND_IDS = new Set([
  "infinix",
  "tecno",
  "samsung",
  "apple",
  "xiaomi",
  "redmi",
  "poco",
  "oppo",
  "realme",
  "vivo",
  "huawei",
  "honor",
  "nokia",
  "motorola",
  "oneplus",
  "google",
  "sharp",
  "blackshark",
  "sony",
]);

const CASE_QUERY_ALIASES = ["case", "cases", "cover", "covers", "جراب", "كفر", "غطاء", "غلاف"];
const CASE_TITLE_WORDS = ["case", "cases", "cover", "covers", "جراب", "كفر", "غطاء", "غلاف"];

const NON_PHONE_QUERY_TERMS = [
  "tv", "television", "smart tv", "monitor",
  "laptop", "notebook", "macbook",
  "earbuds", "earphones", "headphones", "headset", "airpods",
  "watch", "smartwatch", "tablet", "ipad",
  "speaker", "camera", "charger", "cable", "washing machine", "washer",
  "refrigerator", "fridge", "microwave", "oven", "cooker", "air conditioner",
  "vacuum", "power bank",
  "شاشه", "تلفزيون", "تليفزيون", "لابتوب", "نوت بوك", "ماك بوك",
  "سماعه", "سماعات", "ايربودز", "هيدفون", "ساعه", "ساعه ذكيه", "تابلت", "ايباد",
  "مكبر صوت", "كاميرا", "شاحن", "كابل", "غساله", "ثلاجه", "ميكرويف", "مايكرويف",
  "بوتاجاز", "تكييف", "مكنسه", "باور بانك",
];

const NON_PHONE_APPLIANCE_TERMS = [
  "microwave", "microwaves", "refrigerator", "fridge", "freezer",
  "washing machine", "washing machines", "washer", "washers", "dishwasher",
  "oven", "cooker", "stove", "air conditioner", "air fryer", "vacuum",
  "blender", "water heater", "laptop", "laptops", "notebook", "notebooks",
  "macbook", "netbook", "projector", "ipad", "smart tv",
  "ميكرويف", "مايكرويف", "ثلاجه", "فريزر", "غساله", "جلايه", "فرن", "بوتاجاز",
  "تكييف", "مكيف", "مكنسه", "خلاط", "سخان", "لابتوب", "لاب توب", "كمبيوتر محمول",
];

const NON_PHONE_COVER_TERMS = [
  "backpack", "backpacks", "back pack", "laptop bag", "tote bag", "handbag",
  "shoulder bag", "messenger bag", "school bag", "travel bag", "duffel bag",
  "gym bag", "suitcase", "luggage", "briefcase", "pencil case", "pen case",
  "cosmetic bag", "makeup bag", "shopping bag", "storage bag", "storage box",
  "tissue box", "tissue boxes", "tissue cover", "tissue holder", "napkin holder",
  "pillow", "pillows", "pillowcase", "pillowcases", "pillow case", "pillow cases",
  "pillow cover", "pillow covers", "cushion", "cushions", "cushion cover",
  "cushion covers", "sofa cover", "sofa covers", "couch cover", "couch covers",
  "chair cover", "chair covers", "seat cover", "seat covers", "car cover",
  "car covers", "mattress cover", "bed cover", "bed sheet", "bedsheet",
  "table cover", "tablecloth", "table cloth", "curtain", "curtains",
  "shower curtain",
];

const ACCESSORY_ONLY_NOUNS = [
  "charger", "cable", "adapter", "screen protector", "tempered glass",
  "earbuds", "earphones", "headphones", "headset", "power bank",
  "شاحن", "كابل", "وصله", "اسكرين", "سكرين", "حمايه شاشه", "سماعه", "سماعات",
];

const ARABIC_RE = /[\u0600-\u06FF]/;

const LOCKABLE_BRAND_IDS = new Set(["infinix", "tecno", "fresh"]);
const LOCKABLE_PHONE_SERIES_IDS = new Set([
  "note",
  "hot",
  "spark",
  "camon",
  "smart",
]);

export function foldBrandLockText(text: string): string {
  return String(text ?? "")
    .normalize("NFKC")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0640\u0670]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/[ىی]/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0))
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function phraseBodySource(foldedPhrase: string): string {
  return foldedPhrase
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => {
      const escaped = escapeRegExp(token);
      return ARABIC_RE.test(token) ? `(?:ال)?${escaped}` : escaped;
    })
    .join("\\s+");
}

const REGEX_CACHE_LIMIT = 2000;
const PHRASE_REGEX_CACHE = new Map<string, RegExp>();

function phraseRegex(foldedPhrase: string): RegExp {
  const cached = PHRASE_REGEX_CACHE.get(foldedPhrase);
  if (cached) return cached;
  const regex = new RegExp(
    `(?:^|[^\\p{L}\\p{N}])${phraseBodySource(foldedPhrase)}(?:$|[^\\p{L}\\p{N}])`,
    "iu",
  );
  if (PHRASE_REGEX_CACHE.size >= REGEX_CACHE_LIMIT) {
    const oldest = PHRASE_REGEX_CACHE.keys().next().value;
    if (oldest !== undefined) PHRASE_REGEX_CACHE.delete(oldest);
  }
  PHRASE_REGEX_CACHE.set(foldedPhrase, regex);
  return regex;
}

function hasPhraseInFolded(foldedHay: string, foldedPhrase: string): boolean {
  if (!foldedPhrase) return false;
  return phraseRegex(foldedPhrase).test(foldedHay);
}

function hasAnyPhraseInFolded(foldedHay: string, foldedPhrases: readonly string[]): boolean {
  for (const phrase of foldedPhrases) {
    if (hasPhraseInFolded(foldedHay, phrase)) return true;
  }
  return false;
}

const BRAND_INDEX: readonly BrandIndexEntry[] = BRAND_SPECS.map((spec) => ({
  spec,
  foldedQueryAliases: spec.queryAliases.map(foldBrandLockText).filter(Boolean),
  foldedTitleAliases: spec.titleAliases.map(foldBrandLockText).filter(Boolean),
}));
const BRAND_BY_ID = new Map<string, BrandIndexEntry>(
  BRAND_INDEX.map((entry) => [entry.spec.id, entry] as const),
);

const SERIES_INDEX: readonly SeriesIndexEntry[] = SERIES_SPECS.map((spec) => ({
  spec,
  foldedAliases: spec.aliases.map(foldBrandLockText).filter(Boolean),
}));
const SERIES_BY_ID = new Map<string, SeriesIndexEntry>(
  SERIES_INDEX.map((entry) => [entry.spec.id, entry] as const),
);

const FOLDED_CASE_QUERY_ALIASES = CASE_QUERY_ALIASES.map(foldBrandLockText);
const FOLDED_CASE_TITLE_WORDS = CASE_TITLE_WORDS.map(foldBrandLockText);
const FOLDED_NON_PHONE_QUERY_TERMS = NON_PHONE_QUERY_TERMS.map(foldBrandLockText);
const FOLDED_NON_PHONE_APPLIANCE_TERMS = NON_PHONE_APPLIANCE_TERMS.map(foldBrandLockText);
const FOLDED_NON_PHONE_COVER_TERMS = NON_PHONE_COVER_TERMS.map(foldBrandLockText);
const FOLDED_ACCESSORY_ONLY_NOUNS = ACCESSORY_ONLY_NOUNS.map(foldBrandLockText);

type BrandQueryCandidate = {
  readonly brandId: string;
  readonly foldedAlias: string;
};

const BRAND_QUERY_CANDIDATES: readonly BrandQueryCandidate[] = BRAND_INDEX
  .flatMap((entry) =>
    entry.foldedQueryAliases.map((foldedAlias) => ({
      brandId: entry.spec.id,
      foldedAlias,
    })),
  )
  .sort((a, b) => b.foldedAlias.length - a.foldedAlias.length);

function findFirstUnclaimedSpan(
  foldedText: string,
  foldedAlias: string,
  claimed: ReadonlyArray<readonly [number, number]>,
): readonly [number, number] | null {
  const regex = new RegExp(
    `(?:^|[^\\p{L}\\p{N}])${phraseBodySource(foldedAlias)}(?:$|[^\\p{L}\\p{N}])`,
    "giu",
  );
  let match: RegExpExecArray | null;
  while ((match = regex.exec(foldedText)) !== null) {
    const full = match[0];
    const startOffset = full.length - full.trimStart().length;
    const start = match.index + startOffset;
    const end = match.index + full.length - (full.length - full.trimEnd().length);
    if (end > start) {
      const overlaps = claimed.some(([cs, ce]) => start < ce && cs < end);
      if (!overlaps) return [start, end];
    }
    if (regex.lastIndex <= match.index) regex.lastIndex = match.index + 1;
  }
  return null;
}

export function analyzeBrandSeriesLock(
  ...queries: ReadonlyArray<string | undefined>
): BrandSeriesLock {
  const brandIds = new Set<string>();
  const seriesTokens = new Set<string>();
  let wantsCase = false;
  const foldedQueries: string[] = [];

  for (const rawQuery of queries) {
    const trimmed = rawQuery?.trim();
    if (!trimmed) continue;
    const folded = foldBrandLockText(trimmed);
    if (!folded) continue;
    foldedQueries.push(folded);

    if (hasAnyPhraseInFolded(folded, FOLDED_CASE_QUERY_ALIASES)) {
      wantsCase = true;
    }

    const claimed: Array<readonly [number, number]> = [];
    for (const candidate of BRAND_QUERY_CANDIDATES) {
      if (brandIds.has(candidate.brandId)) {
        const span = findFirstUnclaimedSpan(folded, candidate.foldedAlias, claimed);
        if (span) claimed.push(span);
        continue;
      }
      const span = findFirstUnclaimedSpan(folded, candidate.foldedAlias, claimed);
      if (span) {
        claimed.push(span);
        brandIds.add(candidate.brandId);
      }
    }

    for (const series of SERIES_INDEX) {
      if (hasAnyPhraseInFolded(folded, series.foldedAliases)) {
        seriesTokens.add(series.spec.id);
      }
    }
  }

  for (const id of [...brandIds]) {
    if (!LOCKABLE_BRAND_IDS.has(id)) brandIds.delete(id);
  }

  const hasLockedPhoneBrand = brandIds.has("infinix") || brandIds.has("tecno");
  for (const seriesId of [...seriesTokens]) {
    if (!hasLockedPhoneBrand || !LOCKABLE_PHONE_SERIES_IDS.has(seriesId)) {
      seriesTokens.delete(seriesId);
      continue;
    }
    const entry = SERIES_BY_ID.get(seriesId);
    if (!entry || !entry.spec.onlyWithBrands) continue;
    if (!entry.spec.onlyWithBrands.some((id) => brandIds.has(id))) {
      seriesTokens.delete(seriesId);
    }
  }

  if (brandIds.size === 0) {
    return {
      hasLock: false,
      brandIds: [],
      seriesTokens: [],
      wantsCase,
      phoneContext: false,
    };
  }

  const combinedFoldedQuery = foldedQueries.join(" ");
  const hasPhoneBrand = [...brandIds].some((id) => PHONE_BRAND_IDS.has(id));
  const phoneContext =
    hasPhoneBrand &&
    !hasAnyPhraseInFolded(combinedFoldedQuery, FOLDED_NON_PHONE_QUERY_TERMS);

  return {
    hasLock: true,
    brandIds: [...brandIds],
    seriesTokens: [...seriesTokens],
    wantsCase,
    phoneContext,
  };
}

function findPhraseSpans(foldedHay: string, foldedPhrase: string): Array<readonly [number, number]> {
  const regex = new RegExp(
    `(?:^|[^\\p{L}\\p{N}])${phraseBodySource(foldedPhrase)}(?:$|[^\\p{L}\\p{N}])`,
    "giu",
  );
  const spans: Array<readonly [number, number]> = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(foldedHay)) !== null) {
    const full = match[0];
    const leading = full.length - full.trimStart().length;
    const trailing = full.length - full.trimEnd().length;
    const start = match.index + leading;
    const end = match.index + full.length - trailing;
    if (end > start) spans.push([start, end]);
    if (regex.lastIndex <= match.index) regex.lastIndex = match.index + 1;
  }
  return spans;
}

function maskSpans(foldedHay: string, spans: ReadonlyArray<readonly [number, number]>): string {
  if (spans.length === 0) return foldedHay;
  const chars = foldedHay.split("");
  for (const [start, end] of spans) {
    for (let i = start; i < end && i < chars.length; i++) chars[i] = " ";
  }
  return chars.join("");
}

function titlePassesBrandLockOnFolded(foldedHay: string, lock: BrandSeriesLock): boolean {
  if (!lock.hasLock) return true;

  const allowedGroups = new Set<string>();
  const allowedTitleAliases: string[] = [];
  for (const brandId of lock.brandIds) {
    const entry = BRAND_BY_ID.get(brandId);
    if (!entry) return false;
    allowedTitleAliases.push(...entry.foldedTitleAliases);
    allowedGroups.add(entry.spec.group);
  }
  if (!hasAnyPhraseInFolded(foldedHay, allowedTitleAliases)) return false;

  for (const seriesId of lock.seriesTokens) {
    const entry = SERIES_BY_ID.get(seriesId);
    if (!entry || !hasAnyPhraseInFolded(foldedHay, entry.foldedAliases)) return false;
  }

  // Mask allowed brands' own spans before checking competing brands so a
  // legitimate multi-word brand ("بلاك شارب" containing "شارب") is not
  // mistaken for a competing brand.
  const ownSpans: Array<readonly [number, number]> = [];
  for (const brandId of lock.brandIds) {
    const entry = BRAND_BY_ID.get(brandId);
    if (!entry) continue;
    for (const alias of entry.foldedTitleAliases) {
      ownSpans.push(...findPhraseSpans(foldedHay, alias));
    }
  }
  const maskedHay = maskSpans(foldedHay, ownSpans);

  for (const entry of BRAND_INDEX) {
    if (entry.spec.skipCompeting) continue;
    if (allowedGroups.has(entry.spec.group)) continue;
    if (hasAnyPhraseInFolded(maskedHay, entry.foldedTitleAliases)) return false;
  }

  if (lock.phoneContext) {
    if (hasAnyPhraseInFolded(foldedHay, FOLDED_NON_PHONE_APPLIANCE_TERMS)) return false;
    if (hasAnyPhraseInFolded(foldedHay, FOLDED_NON_PHONE_COVER_TERMS)) return false;
  }

  return true;
}

export function titlePassesBrandLock(title: string, lock: BrandSeriesLock): boolean {
  if (!lock.hasLock) return true;
  if (!title || typeof title !== "string") return false;
  return titlePassesBrandLockOnFolded(foldBrandLockText(title), lock);
}

export function titleMatchesLockedCaseWord(title: string): boolean {
  if (!title || typeof title !== "string") return false;
  return hasAnyPhraseInFolded(foldBrandLockText(title), FOLDED_CASE_TITLE_WORDS);
}

const HARDWARE_SPEC_RE =
  /(?:^|[^\p{L}\p{N}])(?:\d{1,4}\s*(?:gb|tb)|\d{4,5}\s*mah|\d{2,3}\s*mp|dimensity|helio|snapdragon|exynos|unisoc|5g)(?:$|[^\p{L}\p{N}])/iu;
const POWER_BANK_MAIN_RE = /(?:^|[^\p{L}\p{N}])power\s*bank(?:$|[^\p{L}\p{N}])/iu;
const POWER_BANK_AR_FOLDED = foldBrandLockText("باور بانك");
const FREE_GIFT_BUNDLE_RE = /(?:^|[^\p{L}\p{N}])(?:with\s+free|free\s+gift)(?:$|[^\p{L}\p{N}])/iu;
const FOR_ACCESSORY_RE = /(?:^|[^\p{L}\p{N}])(?:case|cover|pouch|screen\s+protector|tempered\s+glass|charger|cable|adapter|strap|band)\s+(?:for|compatible\s+with)(?:$|[^\p{L}\p{N}])/iu;

export function isGenuineLockedDeviceTitle(title: string, lock: BrandSeriesLock): boolean {
  if (!title || typeof title !== "string") return false;
  const foldedHay = foldBrandLockText(title);
  if (!titlePassesBrandLockOnFolded(foldedHay, lock)) return false;

  const hasCaseTerm = hasAnyPhraseInFolded(foldedHay, FOLDED_CASE_TITLE_WORDS);
  const hasHardware = HARDWARE_SPEC_RE.test(foldedHay);
  const freeGift = FREE_GIFT_BUNDLE_RE.test(foldedHay);
  const isPowerBankMain =
    (POWER_BANK_MAIN_RE.test(foldedHay) || hasPhraseInFolded(foldedHay, POWER_BANK_AR_FOLDED)) &&
    !freeGift;

  if (isPowerBankMain) return false;
  if (FOR_ACCESSORY_RE.test(foldedHay) && !freeGift) return false;
  if (hasHardware) return true;
  if (hasCaseTerm) return false;
  if (hasAnyPhraseInFolded(foldedHay, FOLDED_ACCESSORY_ONLY_NOUNS)) return false;
  return true;
}

/**
 * Final filter applied to results under a brand/series lock. Phone-context
 * queries that did not ask for a case keep genuine handsets only; case queries
 * keep everything that passes the brand+series+type lock.
 */
export function passesBrandLockFilter(title: string, lock: BrandSeriesLock): boolean {
  if (!lock.hasLock) return true;
  if (!titlePassesBrandLock(title, lock)) return false;
  if (lock.phoneContext && !lock.wantsCase) {
    return isGenuineLockedDeviceTitle(title, lock);
  }
  return true;
}

/**
 * Stable ordering rank for lock-filtered lists: for `wantsCase`, case-word
 * listings (including phone+case bundles) lead, then genuine phones, then any
 * remaining brand-locked items; for phone-only queries genuine phones lead.
 */
export function brandLockTitleRank(title: string, lock: BrandSeriesLock): number {
  if (!lock.hasLock) return 0;
  if (lock.wantsCase) {
    if (titleMatchesLockedCaseWord(title)) return 0;
    if (isGenuineLockedDeviceTitle(title, lock)) return 1;
    return 2;
  }
  if (lock.phoneContext) {
    return isGenuineLockedDeviceTitle(title, lock) ? 0 : 1;
  }
  return 0;
}

/**
 * Raw title aliases (Latin + Arabic) suitable for a PostgREST ILIKE prefilter.
 */
export function brandLockSqlValues(lock: BrandSeriesLock): {
  brandValues: string[];
  seriesValues: string[];
} {
  const brandValues = new Set<string>();
  const seriesValues = new Set<string>();
  for (const brandId of lock.brandIds) {
    const entry = BRAND_BY_ID.get(brandId);
    if (!entry) continue;
    for (const value of entry.spec.titleAliases) {
      const trimmed = value.trim();
      if (trimmed) brandValues.add(trimmed);
    }
  }
  for (const seriesId of lock.seriesTokens) {
    const entry = SERIES_BY_ID.get(seriesId);
    if (!entry) continue;
    for (const value of entry.spec.aliases) {
      const trimmed = value.trim();
      if (trimmed) seriesValues.add(trimmed);
    }
  }
  return { brandValues: [...brandValues], seriesValues: [...seriesValues] };
}
