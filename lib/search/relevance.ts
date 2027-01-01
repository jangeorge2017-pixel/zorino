import {
  analyzeBrandSeriesLock,
  passesBrandLockFilter,
} from "@/lib/search/brand-lock";

/**
 * Marketplace-agnostic search relevance for device/product queries.
 * Used by AliExpress, eBay, and future provider integrations.
 *
 * Phase 3 engine: score-and-rank (not hard-drop), device-first tiers,
 * graduated accessory backfill when too few real products are found.
 */

/** Accessory terms — longer phrases listed first for substring checks. */
export const ACCESSORY_TERMS = [
  "screen protector",
  "screen filter",
  "privacy screen",
  "anti spy",
  "tempered glass",
  "docking station",
  "dock station",
  "phone case",
  "phone cover",
  "phone holder",
  "phone mount",
  "car phone mount",
  "car mount",
  "car charger",
  "wireless charger",
  "charging dock",
  "charging cable",
  "charging case",
  "usb cable",
  "camera lens",
  "replacement part",
  "replacement screen",
  "back glass",
  "rear glass",
  "glass housing",
  "rear housing",
  "chassis",
  "chasis",
  "housing",
  "leather case",
  "soft case",
  "hard case",
  "magnetic case",
  "silicone case",
  "swimming bag",
  "lavalier microphone",
  "lavalier mic",
  "wind muff",
  "magic keyboard",
  "keyboard",
  "sound card",
  "audio interface",
  "laminating machine",
  "laminating",
  "photo booth",
  "steering wheel",
  "organizer",
  "oca glass",
  "case",
  "cover",
  "charger",
  "cable",
  "protector",
  "tempered",
  "film",
  "sticker",
  "decal",
  "strap",
  "holder",
  "adapter",
  "stand",
  "mount",
  "skin",
  "shell",
  "pouch",
  "bag",
  "replacement",
  "silicone",
  "lens",
  "earphone",
  "earbud",
  "headphone",
  "microphone",
  "airbag",
  "gimbal",
  "tripod",
  "ring light",
  "sim tray",
  "sim card tool",
  "sticker ring",
  "magsafe ring",
  "magsafe sticker",
  "gamepad",
  "game controller",
  "telescopic",
  "thermal paste",
  "thermal grease",
  "thermal pad",
  "paste grease",
  "vacuum cleaner head",
  "clip latch",
  "latch tab",
  "backpack",
  "laptop stand",
  "laptop holder",
  "laptop bag",
  "cleaning pen",
  "charging port",
  "charging dock",
  "dock for",
  "capture card",
  "video capture",
  "hepa filter",
  "roller brush",
  "brush head",
  "filter roller",
  "laptop battery",
  "battery for",
  "cooling fan",
  "usb cooling",
  "aerial mast",
  "mast pole",
  "tpms",
  "tire pressure",
  "sim eject",
  "ejector tool",
  "ejector",
  "ejetor",
  "r-sim",
  "rsim",
  "unlock card",
  "nano unlock",
  "mouse pad",
  "mousepad",
  "desk pad",
  "power bank",
  "powerbank",
] as const;

/** Repair tools and spare parts — always excluded on device-model searches. */
export const REPAIR_AND_PARTS_TERMS = [
  "screen separator",
  "lcd separator",
  "separator machine",
  "vacuum separator",
  "repair tool",
  "opening tool",
  "pry tool",
  "spudger",
  "suction cup",
  "flex cable",
  "digitizer",
  "display assembly",
  "lcd display",
  "touch screen replacement",
  "back cover glass",
  "back glass",
  "rear glass",
  "glass housing",
  "rear housing",
  "chassis",
  "chasis",
  "housing",
  "housing frame",
  "middle frame",
  "bezel frame",
  "oca machine",
  "refurbish tool",
  "battery replacement",
  "replacement battery",
  "mobile phone battery",
  "phone battery",
  "capacity battery",
  "100% capacity",
  "battery health 100% capacity",
  "battery new oem",
  "mah battery",
  "mah eb-",
  " eb-b",
  "long lasting",
  "soldering station",
  "heat gun",
  "screen removal",
  "phone repair",
  "repair kit",
  "parts only",
  "for parts",
  "broken screen",
  "dc jack",
  "usb-c connector",
  "power jack",
  "type-c connector",
  "touch id sensor",
  "keycap",
  "key cap",
  "reballing",
  "bga stencil",
  "nand flash",
  "motherboard",
  "lcd panel",
  "screen panel",
  "ssd chip",
  "ssd for",
  "ssfor",
  "speaker for",
  "magsafe connector",
  "usb hub",
  "carte logique",
  "logic board",
  "logicboard",
  "main board",
  "mainboard",
  "i/o board",
  " i/o ",
  "mlb for",
  "mother ",
  " mother",
  "thermal paste",
  "thermal grease",
  "thermal conductivity",
  "paste grease",
  "conductivity paste",
  "clip latch",
  "latch tab",
  "head clip",
  "display only",
  "oem genuine part",
  "genuine part",
  "damaged flex",
  "flex shaft",
  "part damaged",
  "for parts or repair",
  "laptop battery",
  "battery for",
  "cooling fan",
  "sim eject",
  "ejector tool",
  "ejetor",
  "r-sim",
  "rsim",
  "unlock card",
  "nano unlock",
  "power bank",
  "powerbank",
] as const;

/** Accessory-only product types excluded on device-model searches. */
export const DEVICE_ACCESSORY_TYPES = [
  "stylus",
  " s pen",
  "touch pen",
  "electromagnetic pen",
  "fold edition stylus",
  "pen for",
  "pencil for",
  "stylus pen",
] as const;

/** Audio-family product words (AirPods & co). Used for same-family tiering. */
export const AUDIO_FAMILY_RE = /\b(airpods?|earbuds?|earphones?|headphones?|headsets?)\b/i;

/**
 * Query-side product families the user names. When a query pins one family
 * but a candidate title belongs to a different family with only weak token
 * overlap, the listing is unrelated (see analyzeSearchListing family guard).
 */
export const DEVICE_FAMILY_RE =
  /\b(airpods?|earbuds?|earphones?|headphones?|headsets?|iphone|ipad|macbook|galaxy|fold|flip|ps5|playstation|switch|nintendo|rtx|smartwatch|smart watch)\b/i;

/**
 * Whole-screen / display-panel phrases not covered by the raw repair term
 * list. Kept out of REPAIR_AND_PARTS_TERMS on purpose: checking them raw
 * would drop whole-device listings that merely name their panel spec
 * ("MacBook Pro 13 LCD Screen 16GB 512GB").
 */
const SCREEN_PART_PHRASES = [
  "amoled screen",
  "oled screen",
  "lcd screen",
  "lcd assembly",
  "screen & frame",
  "screen assembly",
  "screen glass",
  "front glass",
  "screen only",
  "screen replacement",
  "display replacement",
  "display panel",
  "touchscreen",
  "touch screen",
] as const;

/** Official device brands to prioritize / require on model-specific searches. */
export const OFFICIAL_DEVICE_BRANDS = [
  "apple",
  "samsung",
  "xiaomi",
  "redmi",
  "poco",
  "google",
  "pixel",
  "oneplus",
  "one plus",
  "sony",
  "playstation",
  "huawei",
  "honor",
  "oppo",
  "vivo",
  "realme",
  "motorola",
  "nokia",
  "nvidia",
  "geforce",
  "infinix",
  "tecno",
] as const;

/** Category names that strongly suggest a primary device listing. */
export const DEVICE_CATEGORY_HINTS = [
  "phones",
  "telecommunication",
  "tablet",
  "computer",
  "laptop",
  "notebook",
  "video game",
  "console",
  "games",
] as const;

export const MARKETPLACE_SEARCH_DEFAULTS = {
  /** AliExpress affiliate API max page_size; eBay Browse max is also 50. */
  PAGE_SIZE: 50,
  /** Scan API pages until MIN_FETCH_COUNT or catalog exhaustion. */
  MAX_PAGES: 12,
  /** Keep paging until at least this many unique listings are collected. */
  MIN_FETCH_COUNT: 100,
  /** Target ranking pool size. */
  TARGET_FETCH_COUNT: 300,
  /** Hide accessories when at least this many real devices are ranked. */
  MIN_DEVICES_BEFORE_HIDING_ACCESSORIES: 6,
  /** Default search results shown on the first page. */
  DEFAULT_LIMIT: 24,
} as const;

/** Match tier used for smart ranking (highest tier wins). */
export type ProductMatchTier =
  | "exact"
  | "model"
  | "series"
  | "brand"
  | "accessory"
  | "repair"
  | "none";

export interface SearchListingAnalysis {
  tier: ProductMatchTier;
  score: number;
  isDevice: boolean;
}

const TIER_BASE_SCORE: Record<ProductMatchTier, number> = {
  exact: 1000,
  model: 800,
  series: 600,
  brand: 400,
  accessory: 120,
  repair: -1,
  none: 0,
};

/**
 * True when the query is a bare Amazon ASIN (10-char alphanumeric code with at
 * least one letter, e.g. "B0BDHWDR12"). ASINs are product codes, not words, so
 * they cannot match against a title via normal token overlap — the relevance
 * engine must special-case them (see rankRawListings).
 */
export function looksLikeAsin(query: string): boolean {
  const t = query.trim();
  return /^[A-Z0-9]{6,12}$/.test(t) && /[A-Z]/.test(t);
}

/** Significant tokens from the user query (lowercased). Arabic script is
 * preserved so Arabic handset/device queries ("آيفون 15 برو ماكس") keep real
 * tokens instead of collapsing to English digits alone — a digit-only token
 * set previously classified Arabic device queries as generic "category". */
export function queryTokens(query: string): string[] {
  return query
    .toLowerCase()
    .replace(/[^a-z0-9\u0621-\u064A\u0660-\u0669\s.+-]/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

/**
 * True when `token` appears in `hay` as a whole word bounded by start/end or
 * any non-alphanumeric character. Blocks short-token substring floods: "pro"
 * will NOT match "waterproof" or "professional"; "15" will NOT match "x15-box".
 */
export function titleContainsWord(hay: string, token: string): boolean {
  if (!token) return false;
  const esc = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${esc}($|[^a-z0-9])`, "i").test(hay);
}

/* --------------------------------------------------------------------------
 * Arabic (RTL) matching helpers.
 *
 * `\b` in JS regexes is ASCII-only, so the English word-boundary patterns
 * never match Arabic text. Arabic also has no case and uses attached
 * prefixes/suffixes (the definite article ال, plural/suffix forms), so Arabic
 * matching normalises each side, strips the definite article from word starts,
 * then matches a term bounded by non-Arabic-letter/non-digit neighbours.
 * ------------------------------------------------------------------------ */

export const ARABIC_LETTER_CLASS = "\\u0621-\\u064A\\u0660-\\u0669";

/** Normalise Arabic orthography variants: hamza forms, ya/tanh marbuta. */
export function normalizeArabic(text: string): string {
  return text
    .replace(/[\u064B-\u0652\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/(^|\s)ال(?=[\u0621-\u064A])/g, "$1")
    .toLowerCase();
}

function escapeRegex(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * True when `term` appears in `hay` as a whole Arabic word (or phrase),
 * bounded by start/end or any non-Arabic-letter/non-digit neighbour. Homes
 * orthographic variants ("آيفون" / "إيفون" / "أيفون" → "ايفون", "٪38" etc.)
 * via normalizeArabic. Pure.
 */
export function hasArabicTerm(hay: string, term: string): boolean {
  if (!term) return false;
  const norm = normalizeArabic(hay);
  const esc = escapeRegex(normalizeArabic(term));
  if (!esc) return false;
  const notLetter = `[^${ARABIC_LETTER_CLASS}A-Za-z0-9]`;
  return new RegExp(
    `(?:^|${notLetter})${esc}(?:$|${notLetter})`,
    "i",
  ).test(norm);
}

/**
 * Core Arabic accessory vocabulary (cases, glass, chargers, cables, holders,
 * dummies…). Shared by the query-accessory answer ("جراب ايفون" = the user
 * WANTS a case) and the strict device-guard title drop ("جراب شفاف ايفون" is a
 * case product, never a phone). "سماعة/سماعات" (ear/head-phones) deliberately
 * live OUT of this base list — on an audio query they are the genuine product;
 * they are handled as handset-only accessory words in accessory-exclusion.
 */
export const ARABIC_ACCESSORY_TERMS: readonly string[] = [
  "\u062C\u0631\u0627\u0628",
  "\u0643\u0641\u0631",
  "\u063A\u0637\u0627\u0621",
  "\u062D\u0627\u0641\u0638\u0629",
  "\u062D\u0645\u0627\u064A\u0629",
  "\u062D\u0645\u0627\u064A\u0647 \u0634\u0627\u0634\u0629",
  "\u0627\u0633\u0643\u0631\u064A\u0646",
  "\u0627\u0633\u0643\u0631\u064A\u0646\u0647",
  "\u0633\u0643\u0631\u064A\u0646",
  "\u0648\u0627\u0642\u064A",
  "\u0632\u062C\u0627\u062C",
  "\u0632\u062C\u0627\u062C \u0645\u0642\u0648\u0649",
  "\u0634\u0627\u062D\u0646",
  "\u0634\u0648\u0627\u062D\u0646",
  "\u0633\u0644\u0643",
  "\u0627\u0633\u0644\u0627\u0643",
  "\u0643\u0627\u0628\u0644",
  "\u0643\u0627\u0628\u0644\u0627\u062A",
  "\u062D\u0627\u0645\u0644",
  "\u062D\u0648\u0627\u0645\u0644",
  "\u0633\u062A\u0627\u0646\u062F",
  "\u062F\u0639\u0627\u0645\u0629",
  "\u062F\u0645\u064A\u0647",
  "\u0642\u0644\u0645",
  "\u0627\u0633\u062A\u0631\u0627\u0628",
  "\u0628\u0637\u0627\u0631\u064A\u0629",
  "\u0644\u0635\u0642\u0629",
  "\u0645\u062D\u0648\u0644",
  "\u0648\u0635\u0644\u0629",
  "\u0648\u0635\u0644\u0647",
  "\u0628\u0627\u0648\u0631 \u0628\u0627\u0646\u0643",
  "\u0628\u062F\u064A\u0644",
];

/**
 * Arabic family words that pin a DEVICE intent on a bare single-token query —
 * mirrored from DEVICE_FAMILY_RE's English set (a lone "ايفون" must behave
 * like a lone "iphone": a device, so the strict handset guard engages).
 * Brand names (سامسونج, شاومي, هواوي…) are deliberately absent: a lone "سامسونج"
 * is a brand search, exactly like a lone "samsung" in English.
 */
export const ARABIC_DEVICE_FAMILY_PINS: readonly string[] = [
  "ايفون",
  "ايباد",
  "تابلت",
  "لابتوب",
  "ماك بوك",
  "سماعه",
  "سماعات",
  "ايربودز",
  "بلايستيشن",
  "اكسبوكس",
];

/** True when the Arabic query names a concrete device family on its own. */
export function pinsArabicDeviceFamily(query: string): boolean {
  return ARABIC_DEVICE_FAMILY_PINS.some((term) => hasArabicTerm(query, term));
}

/** True when the user query explicitly asks for an accessory. */
export function queryWantsAccessory(query: string): boolean {
  const phrase = query.trim().toLowerCase();
  return (
    ACCESSORY_TERMS.some((term) => phrase.includes(term)) ||
    REPAIR_AND_PARTS_TERMS.some((term) => phrase.includes(term)) ||
    ARABIC_ACCESSORY_TERMS.some((term) => hasArabicTerm(phrase, term))
  );
}

export type StrictIntentKind =
  | "washing-machine"
  | "microwave"
  | "refrigerator"
  | "air-fryer"
  | "cooker"
  | "air-conditioner"
  | "vacuum"
  | "blender"
  | "iron"
  | "perfume"
  | "screen-protector"
  | "charger"
  | "headphones"
  | "smart-tv"
  | "laptop"
  | "accessory-device";

export type StrictTitleState = "tier1" | "eligible" | "rejected";

export interface StrictIntent {
  kind: StrictIntentKind;
  accessoryTerms: readonly string[];
  deviceTerms: readonly string[];
}

function strictNormalize(value: string): string {
  return normalizeArabic(value)
    .replace(/[\u0640]/g, "")
    .replace(/[^a-z0-9\u0621-\u064A\u0660-\u0669\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function strictHasTerm(hay: string, term: string): boolean {
  const normalizedTerm = strictNormalize(term);
  if (!normalizedTerm) return false;
  const boundary = "[^\\p{L}\\p{N}]";
  return new RegExp(
    `(?:^|${boundary})${escapeRegex(normalizedTerm)}(?:$|${boundary})`,
    "iu",
  ).test(hay);
}

function strictHasAny(hay: string, terms: readonly string[]): boolean {
  return terms.some((term) => strictHasTerm(hay, term));
}

const STRICT_WASHING_DISALLOWED_TERMS: readonly string[] = [
  "coffee",
  "espresso",
  "sewing",
  "قهوه",
  "خياطه",
];

const STRICT_NON_PRODUCT_TITLE_TERMS: readonly string[] = [
  "accessories",
  "accessory",
  "bag",
  "brush",
  "cover",
  "covers",
  "decor",
  "egg",
  "figure",
  "filter",
  "filters",
  "holder",
  "hose",
  "knob",
  "liner",
  "liners",
  "magnet",
  "magnets",
  "mat",
  "miniature",
  "mold",
  "mould",
  "mount",
  "organizer",
  "ornament",
  "paper",
  "part",
  "parts",
  "pipe",
  "protector",
  "rack",
  "replacement",
  "shelf",
  "sleeve",
  "spare",
  "stand",
  "steamer",
  "sticker",
  "stickers",
  "tarpaulin",
  "toy",
  "tray",
  "جراب",
  "كفر",
  "غلاف",
  "غطاء",
  "حامل",
  "حمايه",
  "لعبه",
  "مجسم",
  "ملصق",
  "منظم",
  "مغناطيس",
  "قطعه",
];

const STRICT_ACCESSORY_QUERY_TERMS: readonly string[] = [
  "case",
  "cover",
  "screen protector",
  "protector",
  "tempered glass",
  "charger",
  "cable",
  "power bank",
  "mouse",
  "keyboard",
  ...ARABIC_ACCESSORY_TERMS,
];

const STRICT_ACCESSORY_TITLE_TERMS: readonly string[] = [
  "case",
  "cases",
  "cover",
  "covers",
  "screen protector",
  "protector",
  "protectors",
  "tempered glass",
  "charger",
  "chargers",
  "cable",
  "cables",
  "جراب",
  "كفر",
  "غلاف",
  "شاحن",
  "كابل",
  "زجاج",
  "زجاج مقوي",
  "حمايه شاشه",
  "اسكرينه",
  "اسكرينة",
  "اسكرين",
  "tempered glass",
  "screen protector",
];

const STRICT_COOKER_DISALLOWED_TERMS: readonly string[] = [
  "cover",
  "bag",
  "case",
  "knob",
  "pipe",
  "hose",
  " grill",
  "barbecue",
];

const STRICT_AIR_CONDITIONER_MODIFIERS: readonly string[] = [
  "split",
  "inverter",
  "ton",
  "window",
  "portable",
  "central",
];

const STRICT_BLENDER_DISALLOWED_TERMS: readonly string[] = [
  "jar",
  "jug",
  "blade",
  "cup",
  "knife",
];

const STRICT_IRON_DISALLOWED_TERMS: readonly string[] = [
  "board",
  "cover",
  "stand",
  "rest",
];

const STRICT_PERFUME_DISALLOWED_TERMS: readonly string[] = [
  "sample",
  "decant",
  "tester",
  "refill",
  "atomizer",
  "bottle only",
];

const STRICT_SCREEN_PROTECTOR_DISALLOWED_TERMS: readonly string[] = [
  "burner",
  "case",
  "camera",
  "cooker",
  "cooktop",
  "cover",
  "gas range",
  "hob",
  "pouch",
  "silicone",
  "stove",
  "tpu",
];

const STRICT_HEADPHONES_DISALLOWED_TERMS: readonly string[] = [
  "case",
  "cover",
  "tips",
  "ear tips",
  "cable",
  "charger",
  "holder",
  "stand",
  "for iphone",
  "for samsung",
];

const STRICT_DEVICE_TITLE_TERMS: Record<string, readonly string[]> = {
  iphone: ["iphone", "ايفون"],
  samsung: ["samsung", "سامسونج"],
  note: ["note", "نوت"],
  galaxy: ["galaxy", "جالاكسي"],
  macbook: ["macbook", "ماك بوك"],
  laptop: ["laptop", "notebook", "لابتوب"],
  ipad: ["ipad", "ايباد"],
  oppo: ["oppo", "اوبو"],
};

function strictHasDeviceTerm(hay: string, term: string): boolean {
  if (term === "note") {
    const boundary = "[^\\p{L}\\p{N}]";
    return new RegExp(`(?:^|${boundary})note\\s*\\d*(?:$|${boundary})`, "iu").test(
      hay,
    );
  }
  return strictHasAny(hay, STRICT_DEVICE_TITLE_TERMS[term] ?? [term]);
}

function strictDeviceTerms(query: string): string[] {
  const terms: string[] = [];
  if (strictHasAny(query, ["iphone", "ايفون"])) terms.push("iphone");
  if (strictHasAny(query, ["samsung", "سامسونج"])) terms.push("samsung");
  if (strictHasAny(query, ["note", "نوت"])) terms.push("note");
  if (strictHasAny(query, ["galaxy", "جالاكسي"])) terms.push("galaxy");
  if (strictHasAny(query, ["macbook", "ماك بوك"])) terms.push("macbook");
  if (strictHasAny(query, ["laptop", "لابتوب"])) terms.push("laptop");
  if (strictHasAny(query, ["ipad", "ايباد"])) terms.push("ipad");
  if (strictHasAny(query, ["oppo", "اوبو"])) terms.push("oppo");
  return terms;
}

export function analyzeStrictIntent(
  ...queries: ReadonlyArray<string | undefined>
): StrictIntent | null {
  for (const raw of queries) {
    if (!raw?.trim()) continue;
    const query = strictNormalize(raw);
    if (!query) continue;

    if (
      strictHasTerm(query, "washing machine") ||
      strictHasTerm(query, "غساله") ||
      strictHasTerm(query, "washer")
    ) {
      return { kind: "washing-machine", accessoryTerms: [], deviceTerms: [] };
    }
    if (strictHasAny(query, ["microwave", "مايكرويف", "مايكروويف"])) {
      return { kind: "microwave", accessoryTerms: [], deviceTerms: [] };
    }
    if (strictHasAny(query, ["refrigerator", "fridge", "freezer", "ثلاجه"])) {
      return { kind: "refrigerator", accessoryTerms: [], deviceTerms: [] };
    }
    if (strictHasTerm(query, "air fryer")) {
      return { kind: "air-fryer", accessoryTerms: [], deviceTerms: [] };
    }
    if (
      strictHasAny(query, [
        "gas cooker",
        "cooker",
        "stove",
        "bottlegaz",
        "بوتاجاز",
        "بوتجاز",
        "بوتاغاز",
        "فرن",
      ])
    ) {
      return { kind: "cooker", accessoryTerms: [], deviceTerms: [] };
    }
    if (
      strictHasAny(query, [
        "air conditioner",
        "air conditioning",
        "تكييف",
        "مكيف",
      ])
    ) {
      return { kind: "air-conditioner", accessoryTerms: [], deviceTerms: [] };
    }
    if (strictHasAny(query, ["vacuum", "vacuum cleaner", "مكنسة", "مكنسه", "hoover"])) {
      return { kind: "vacuum", accessoryTerms: [], deviceTerms: [] };
    }
    if (strictHasAny(query, ["blender", "mixer", "خلاط"])) {
      return { kind: "blender", accessoryTerms: [], deviceTerms: [] };
    }
    if (strictHasAny(query, ["clothes iron", "iron", "مكواة", "مكوه"])) {
      return { kind: "iron", accessoryTerms: [], deviceTerms: [] };
    }
    if (strictHasAny(query, ["perfume", "fragrance", "برفان", "عطر"])) {
      return { kind: "perfume", accessoryTerms: [], deviceTerms: [] };
    }
    if (
      strictHasAny(query, [
        "screen protector",
        "tempered glass",
        "اسكرينه",
        "اسكرينة",
        "اسكرين",
        "حمايه شاشه",
        "زجاج مقوي",
      ])
    ) {
      return { kind: "screen-protector", accessoryTerms: [], deviceTerms: [] };
    }
    if (strictHasAny(query, ["charger", "شاحن"])) {
      return { kind: "charger", accessoryTerms: [], deviceTerms: [] };
    }
    if (
      strictHasAny(query, [
        "headphones",
        "headphone",
        "earbuds",
        "earbud",
        "airpods",
        "سماعه",
        "سماعات",
        "ايربودز",
      ])
    ) {
      return { kind: "headphones", accessoryTerms: [], deviceTerms: [] };
    }
    if (strictHasAny(query, ["smart tv", "تلفاز", "تلفزيون"])) {
      return { kind: "smart-tv", accessoryTerms: [], deviceTerms: [] };
    }
    if (strictHasAny(query, ["laptop", "لابتوب"])) {
      return { kind: "laptop", accessoryTerms: [], deviceTerms: [] };
    }

    const accessoryTerms = STRICT_ACCESSORY_QUERY_TERMS.filter((term) =>
      strictHasTerm(query, term),
    );
    const deviceTerms = strictDeviceTerms(query);
    if (accessoryTerms.length > 0 && deviceTerms.length > 0) {
      return { kind: "accessory-device", accessoryTerms, deviceTerms };
    }
  }
  return null;
}

export function strictTitleState(
  title: string,
  intent: StrictIntent,
): StrictTitleState {
  const hay = strictNormalize(title);
  if (!hay) return "rejected";

  switch (intent.kind) {
    case "washing-machine": {
      if (strictHasAny(hay, STRICT_WASHING_DISALLOWED_TERMS)) return "rejected";
      if (strictHasAny(hay, STRICT_NON_PRODUCT_TITLE_TERMS)) return "rejected";
      if (strictHasTerm(hay, "غساله") || strictHasTerm(hay, "washer")) return "tier1";
      return strictHasTerm(hay, "washing") && strictHasTerm(hay, "machine")
        ? "tier1"
        : "rejected";
    }
    case "microwave":
      if (strictHasAny(hay, STRICT_NON_PRODUCT_TITLE_TERMS)) return "rejected";
      return strictHasAny(hay, ["microwave", "مايكرويف", "مايكروويف"])
        ? "tier1"
        : "rejected";
    case "refrigerator":
      if (strictHasAny(hay, STRICT_NON_PRODUCT_TITLE_TERMS)) return "rejected";
      return strictHasAny(hay, ["refrigerator", "fridge", "freezer", "ثلاجه"])
        ? "tier1"
        : "rejected";
    case "air-fryer": {
      if (strictHasAny(hay, STRICT_NON_PRODUCT_TITLE_TERMS)) return "rejected";
      if (!strictHasTerm(hay, "fryer")) return "rejected";
      return strictHasTerm(hay, "air") ? "tier1" : "eligible";
    }
    case "cooker": {
      if (strictHasAny(hay, STRICT_NON_PRODUCT_TITLE_TERMS)) return "rejected";
      if (strictHasAny(hay, STRICT_COOKER_DISALLOWED_TERMS)) return "rejected";
      return strictHasAny(hay, [
        "cooker",
        "stove",
        "gas range",
        "hob",
        "oven",
        "بوتاجاز",
        "بوتجاز",
        "فرن",
      ])
        ? "tier1"
        : "rejected";
    }
    case "air-conditioner": {
      if (strictHasAny(hay, STRICT_NON_PRODUCT_TITLE_TERMS)) return "rejected";
      if (strictHasAny(hay, ["conditioner", "conditioning", "تكييف", "مكيف"])) {
        return "tier1";
      }
      if (
        strictHasTerm(hay, "ac") &&
        strictHasAny(hay, STRICT_AIR_CONDITIONER_MODIFIERS)
      ) {
        return "tier1";
      }
      return "rejected";
    }
    case "vacuum": {
      if (strictHasAny(hay, STRICT_NON_PRODUCT_TITLE_TERMS)) return "rejected";
      return strictHasAny(hay, ["vacuum", "hoover", "مكنسة", "مكنسه"])
        ? "tier1"
        : "rejected";
    }
    case "blender": {
      if (strictHasAny(hay, STRICT_NON_PRODUCT_TITLE_TERMS)) return "rejected";
      if (!strictHasAny(hay, ["blender", "mixer", "خلاط"])) return "rejected";
      if (
        strictHasAny(hay, STRICT_BLENDER_DISALLOWED_TERMS) &&
        !/\b\d{3,4}\s*w\b/.test(hay) &&
        !strictHasTerm(hay, "set")
      ) {
        return "rejected";
      }
      return "tier1";
    }
    case "iron": {
      if (strictHasAny(hay, STRICT_NON_PRODUCT_TITLE_TERMS)) return "rejected";
      if (strictHasAny(hay, STRICT_IRON_DISALLOWED_TERMS)) return "rejected";
      return strictHasAny(hay, ["iron", "مكواة", "مكوه"]) ? "tier1" : "rejected";
    }
    case "perfume": {
      if (strictHasAny(hay, STRICT_NON_PRODUCT_TITLE_TERMS)) return "rejected";
      if (strictHasAny(hay, STRICT_PERFUME_DISALLOWED_TERMS)) return "rejected";
      return strictHasAny(hay, ["perfume", "fragrance", "برفان", "عطر"])
        ? "tier1"
        : "rejected";
    }
    case "screen-protector": {
      if (strictHasAny(hay, STRICT_SCREEN_PROTECTOR_DISALLOWED_TERMS)) return "rejected";
      return strictHasAny(hay, [
        "screen protector",
        "screen guard",
        "tempered glass",
        "glass protector",
        "حمايه شاشه",
        "حماية شاشة",
        "اسكرينه",
        "اسكرينة",
        "اسكرين",
        "زجاج مقوي",
      ])
        ? "tier1"
        : "rejected";
    }
    case "charger": {
      return strictHasAny(hay, ["charger", "charging adapter", "شاحن"])
        ? "tier1"
        : "rejected";
    }
    case "headphones": {
      if (strictHasAny(hay, STRICT_NON_PRODUCT_TITLE_TERMS)) return "rejected";
      if (strictHasAny(hay, STRICT_HEADPHONES_DISALLOWED_TERMS)) return "rejected";
      return strictHasAny(hay, [
        "headphone",
        "headphones",
        "earbud",
        "earbuds",
        "airpods",
        "سماعه",
        "سماعات",
        "ايربودز",
      ])
        ? "tier1"
        : "rejected";
    }
    case "smart-tv":
      if (strictHasAny(hay, STRICT_NON_PRODUCT_TITLE_TERMS)) return "rejected";
      return strictHasAny(hay, ["tv", "television", "تلفاز", "تلفزيون"])
        ? "tier1"
        : "rejected";
    case "laptop":
      if (strictHasAny(hay, STRICT_NON_PRODUCT_TITLE_TERMS)) return "rejected";
      return strictHasAny(hay, ["laptop", "notebook", "لابتوب"])
        ? "tier1"
        : "rejected";
    case "accessory-device": {
      if (!strictHasAny(hay, STRICT_ACCESSORY_TITLE_TERMS)) return "rejected";
      return intent.deviceTerms.every((term) => strictHasDeviceTerm(hay, term))
        ? "tier1"
        : "rejected";
    }
  }
}

export function strictTitleRank(
  title: string,
  intent: StrictIntent | null,
): number {
  if (!intent) return 0;
  const state = strictTitleState(title, intent);
  return state === "tier1" ? 2 : state === "eligible" ? 1 : 0;
}

export function filterStrictRelevantTitles<T>(
  items: readonly T[],
  queries: ReadonlyArray<string | undefined>,
  getTitle: (item: T) => string,
): T[] {
  const lock = analyzeBrandSeriesLock(...queries);
  if (lock.hasLock) {
    return items.filter((item) => passesBrandLockFilter(getTitle(item), lock));
  }
  const intent = analyzeStrictIntent(...queries);
  if (!intent) return [...items];
  return items.filter(
    (item) => strictTitleState(getTitle(item), intent) !== "rejected",
  );
}

/**
 * True for display/panel listings that are spare parts, not whole devices.
 * Whole-device titles that merely name their panel spec ("MacBook Pro 13
 * LCD Screen 16GB 512GB", "iPhone 15 OLED 256GB") carry a storage spec and no
 * part marker — those stay devices. Part-style titles ("… Screen & Frame OEM",
 * "… LCD Assembly 661-…", "… OLED Screen Grade C") have no storage, or a part
 * marker/code, and are repair parts.
 */
function isScreenPartOrDisplay(title: string): boolean {
  const hay = title.toLowerCase();
  if (!SCREEN_PART_PHRASES.some((phrase) => hay.includes(phrase))) return false;

  const hasStorage = /\b\d{1,5}\s*(gb|tb)\b/i.test(hay);
  if (!hasStorage) return true;

  return (
    /\b(assembly|replacement|only|glass|oem|&?\s*frame|front|for\s+parts|grade\s*c|panel)\b/i.test(
      hay,
    ) || /\b(661-|a\d{4}\b|sm-s\d{4}\b)\b/i.test(hay)
  );
}

export function isRepairOrPartsListing(hay: string): boolean {
  if (REPAIR_AND_PARTS_TERMS.some((term) => hay.includes(term))) return true;
  if (isScreenPartOrDisplay(hay)) return true;
  // Replacement batteries sold by mAh / Samsung part codes.
  if (/\b\d{3,5}\s*mah\b/i.test(hay)) return true;
  if (/\beb-[a-z0-9]{5,}\b/i.test(hay)) return true;
  // Apple logic-board part numbers and shorthand ("Map ... Mother 820-3209-A").
  if (/\b820[-\s]?\d{3,4}[-\sa-z0-9]*\b/i.test(hay)) return true;
  if (/\bmap\b[^,.]{0,40}\b(a1\d{3}|mother|820)\b/i.test(hay)) return true;
  if (/\b(a1\d{3})\b/i.test(hay) && /\b(mother|board|820|logic|mainboard)\b/i.test(hay)) {
    return true;
  }
  return false;
}

function looksLikeMacBookLaptop(hay: string, category?: string): boolean {
  if (!/\bmacbook\s+(air|pro)\b/.test(hay) && !/^apple\s+macbook/i.test(hay.trim())) {
    return false;
  }
  if (
    /\b(for\s+macbook|pour\s+macbook|replacement|panel|mother|magsafe|ssd|connector|jack|keycap|chip|stencil|genuine\s+for|genuine\s+oem|820-|logic\s*board|main\s*board|map\b|display\s+only|oem\s+genuine\s+part|flex\s+shaft|damaged)\b/.test(
      hay
    )
  ) {
    return false;
  }
  if (/\b(m1|m2|m3|m4|\d+\s*(gb|tb))\b/i.test(hay)) return true;
  return categorySuggestsDevice(category);
}

/** Brand names required in title for model-specific device queries. */
export function requiredBrandsForQuery(query: string): string[] | null {
  const q = query.trim().toLowerCase();

  if (/\b(iphone|ipad|macbook)\b/.test(q)) {
    return ["apple", "iphone", "ipad", "macbook"];
  }
  if (/\b(galaxy|samsung|fold)\b/.test(q)) {
    return ["samsung"];
  }
  if (/\b(xiaomi|redmi|poco)\b/.test(q)) {
    return ["xiaomi", "redmi", "poco"];
  }
  if (/\boppo\b/.test(q)) {
    return ["oppo"];
  }
  if (/\b(pixel|google)\b/.test(q)) {
    return ["google", "pixel"];
  }
  if (/\b(oneplus|one plus)\b/.test(q)) {
    return ["oneplus", "one plus"];
  }
  if (/\b(ps5|playstation)\b/.test(q)) {
    return ["sony", "playstation", "ps5"];
  }
  if (/\brtx\b/.test(q)) {
    return ["nvidia", "geforce", "rtx"];
  }

  return null;
}

/**
 * Strict brand-containment rule for a device query. When a query names a
 * concrete branded family ("iPhone", "Samsung Galaxy", "Pixel", "ايفون") the
 * search is brand-constrained: every result across ALL providers must carry at
 * least one of the family's branded names (Latin or Arabic aliases) or it is
 * unrelated sponsored inventory — a Bluetooth speaker, a scooter, a Samsung S25
 * on an "iPhone" query — and has no business on the page.
 *
 * Returns `null` when the query pins NO brand (unbranded queries like
 * "wireless earbuds" are untouched). `tokens` are the Latin brand names,
 * `arabic` the Arabic aliases; a title passes when it matches ANY entry from
 * EITHER list (word-bounded, case-insensitive for Latin).
 */
export type RequiredBrandTokens = {
  readonly tokens: readonly string[];
  readonly arabic: readonly string[];
};

/** Brand families (Arabic search keys → allowed Latin + Arabic aliases). */
export const ARABIC_BRAND_MUST_CONTAIN: ReadonlyArray<{
  readonly keys: readonly string[];
  readonly tokens: readonly string[];
  readonly arabic: readonly string[];
}> = [
  {
    keys: ["ايفون"],
    tokens: ["apple", "iphone"],
    arabic: ["ايفون"],
  },
  {
    keys: ["ايباد"],
    tokens: ["apple", "ipad"],
    arabic: ["ايباد"],
  },
  {
    keys: ["ماك بوك", "ماك"],
    tokens: ["apple", "macbook"],
    arabic: ["ماك بوك"],
  },
  {
    keys: ["سامسونج", "جالكسي", "جالاكسي", "جالكسى"],
    tokens: ["samsung", "galaxy"],
    arabic: ["سامسونج", "جالكسي", "جالاكسي", "جالكسى"],
  },
  {
    keys: ["شاومي"],
    tokens: ["xiaomi", "redmi", "poco"],
    arabic: ["شاومي"],
  },
  {
    keys: ["اوبو"],
    tokens: ["oppo"],
    arabic: ["اوبو"],
  },
  {
    keys: ["بلايستيشن", "بلاي ستيشن"],
    tokens: ["sony", "playstation", "ps5"],
    arabic: ["بلايستيشن", "بلاي ستيشن"],
  },
];

/**
 * Brand families the query hard-constrains, or `null` when the query names no
 * brand. Arabic queries are matched first (whole-Arabic-word, orthography-
 * normalised); Latin queries via word-boundary regex. Pure.
 */
export function requiredBrandTokensForQuery(
  query: string
): RequiredBrandTokens | null {
  const q = query.trim();
  if (!q) return null;

  for (const rule of ARABIC_BRAND_MUST_CONTAIN) {
    if (rule.keys.some((term) => hasArabicTerm(q, term))) {
      return { tokens: rule.tokens, arabic: rule.arabic };
    }
  }

  const lq = q.toLowerCase();

  // STRICT per-family must-contain: an "iphone" query requires iPhone/Apple in
  // every result — a title carrying only "ipad" / "macbook" (or the Arabic
  // ايباد / ماك بوك aliases) is a DIFFERENT family, unrelated sponsored
  // inventory on this query, and must drop. The old single combined rule
  // returned ["apple","iphone","ipad","macbook"] for ANY of the three family
  // words, so an "iphone" query accepted an "Apple iPad Pro" or a "MacBook
  // Air" that merely shared the brand. Each family is now its own hard rule.
  if (/\biphone\b/.test(lq)) {
    return { tokens: ["apple", "iphone"], arabic: ["ايفون"] };
  }
  if (/\bipad\b/.test(lq)) {
    return { tokens: ["apple", "ipad"], arabic: ["ايباد"] };
  }
  if (/\bmacbook\b/.test(lq)) {
    return { tokens: ["apple", "macbook"], arabic: ["ماك بوك"] };
  }
  if (/\b(galaxy|samsung|fold|flip)\b/.test(lq)) {
    return {
      tokens: ["samsung", "galaxy"],
      arabic: ["سامسونج", "جالكسي", "جالاكسي", "جالكسى"],
    };
  }
  if (/\b(xiaomi|redmi|poco)\b/.test(lq)) {
    return { tokens: ["xiaomi", "redmi", "poco"], arabic: ["شاومي"] };
  }
  if (/\boppo\b/.test(lq)) {
    return { tokens: ["oppo"], arabic: ["اوبو"] };
  }
  if (/\b(pixel|google)\b/.test(lq)) {
    return { tokens: ["google", "pixel"], arabic: [] };
  }
  if (/\b(oneplus|one plus)\b/.test(lq)) {
    return { tokens: ["oneplus", "one plus"], arabic: [] };
  }
  if (/\b(ps5|playstation)\b/.test(lq)) {
    return {
      tokens: ["sony", "playstation", "ps5"],
      arabic: ["بلايستيشن", "بلاي ستيشن"],
    };
  }
  if (/\brtx\b/.test(lq)) {
    return { tokens: ["nvidia", "geforce", "rtx"], arabic: [] };
  }

  return null;
}

/**
 * True when the title carries at least one branded family name required by the
 * query (Latin via word-boundary `titleContainsWord`, Arabic via whole-word
 * `hasArabicTerm`). Queries that pin no brand always pass. Pure.
 */
export function titleMeetsRequiredBrand(title: string, query: string): boolean {
  const req = requiredBrandTokensForQuery(query);
  if (!req) return true;
  if (req.tokens.some((token) => titleContainsWord(title, token))) return true;
  return req.arabic.some((term) => hasArabicTerm(title, term));
}

function brandMatchesQuery(hay: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (/\biphone\b/.test(q) && /\b(iphone|apple)\b/.test(hay)) return true;
  if (/\b(galaxy|samsung|fold)\b/.test(q) && /\b(samsung|galaxy)\b/.test(hay)) return true;
  if (/\bmacbook\b/.test(q) && /\b(macbook|apple)\b/.test(hay)) return true;
  if (/\b(ps5|playstation)\b/.test(q) && /\b(ps5|playstation|sony)\b/.test(hay)) return true;
  if (/\brtx\b/.test(q) && /\b(rtx|geforce|nvidia)\b/.test(hay)) return true;
  return OFFICIAL_DEVICE_BRANDS.some((brand) => q.includes(brand) && hay.includes(brand));
}

function queryOverlapScore(title: string, query: string): number {
  const tokens = queryTokens(query);
  if (tokens.length === 0) return 0;

  const hay = title.toLowerCase();
  if (titleMatchesQuery(title, query)) return 100;

  let matched = 0;
  for (const token of tokens) {
    if (titleContainsWord(hay, token)) matched++;
  }
  if (matched === 0) {
    return brandMatchesQuery(hay, query) ? 35 : 0;
  }

  return Math.round((matched / tokens.length) * 70);
}

function extractIphoneGeneration(hay: string): string | null {
  const match = hay.match(/\biphone\s*(\d{1,2})\b/i);
  return match ? match[1] : null;
}

function extractGalaxySModel(hay: string): string | null {
  const match = hay.match(/\b(?:galaxy\s*)?s(\d{1,2})\b/i);
  return match ? match[1] : null;
}

function extractRtxModel(hay: string): string | null {
  const match = hay.match(/\brtx\s*(\d{4})\b/i);
  return match ? match[1] : null;
}

/** Same model identifier (e.g. iPhone 15, S24, RTX 5090). */
export function hasSameModel(title: string, query: string): boolean {
  const q = query.toLowerCase();
  const hay = title.toLowerCase();

  const qIphone = extractIphoneGeneration(q);
  const tIphone = extractIphoneGeneration(hay);
  if (qIphone && tIphone) return qIphone === tIphone;

  const qS = q.match(/\bs(\d{1,2})\b/);
  const tS = extractGalaxySModel(hay);
  if (qS && tS) return qS[1] === tS;

  const qFold = q.match(/\bfold\s*(\d)?/);
  const tFold = hay.match(/\b(?:z\s*)?fold\s*(\d)?/);
  if (qFold && tFold) return (qFold[1] ?? "") === (tFold[1] ?? "");

  const qRtx = extractRtxModel(q);
  const tRtx = extractRtxModel(hay);
  if (qRtx && tRtx) return qRtx === tRtx;

  if (/\bps5\b/.test(q) && /\bps5\b/.test(hay)) return true;

  return titleMatchesQuery(title, query);
}

/**
 * True when the title references a genuine Samsung Galaxy device (brand echo
 * "galaxy phones" alone is marketing wording, not a family anchor — a knockoff
 * like "S-Phone S6 Edge … galaxy phones…" must never count as same-family).
 */
function hasGenuineGalaxyFamily(hay: string): boolean {
  if (/\bsamsung\b/.test(hay) && /\bgalaxy\b/.test(hay)) return true;
  if (/\bgalaxy\s+(?:z\s+)?(?:fold|flip)\b/i.test(hay)) return true;
  if (/\bgalaxy\s+(?:a|s|m|j|note|f|e|z)[\s\d-]?\d{0,4}\b/i.test(hay)) return true;
  if (/\bgalaxy\s+[a-z]?\d{1,4}\b/i.test(hay)) return true;
  return false;
}

/** Same product family / series (e.g. any iPhone, Galaxy S line, MacBook). */
export function hasSameSeries(title: string, query: string): boolean {
  const q = query.toLowerCase();
  const hay = title.toLowerCase();

  if (/\biphone\b/.test(q) && /\biphone\b/.test(hay)) return true;
  if (/\bairpods?\b/.test(q) && /\bairpods?\b/.test(hay)) return true;
  if (/\b(earbuds?|earphones?|headphones?|headsets?)\b/.test(q) &&
      /\b(earbuds?|earphones?|headphones?|headsets?)\b/.test(hay)) return true;
  if (/\b(galaxy|samsung|fold|flip)\b/.test(q) && hasGenuineGalaxyFamily(hay)) {
    return true;
  }
  if (/\bmacbook\b/.test(q) && /\bmacbook\b/.test(hay)) return true;
  if (/\b(ps5|playstation)\b/.test(q) && /\b(ps5|playstation)\b/.test(hay)) return true;
  if (/\brtx\b/.test(q) && /\brtx\b/.test(hay)) return true;
  if (/\bipad\b/.test(q) && /\bipad\b/.test(hay)) return true;
  if (/\bswitch\b/.test(q) && /\b(switch|nintendo)\b/.test(hay)) return true;
  if (/\b(laptop|notebook)\b/.test(q) && /\b(laptop|notebook|macbook)\b/.test(hay)) return true;

  return false;
}

export function hasOfficialBrand(title: string, query: string): boolean {
  const hay = title.toLowerCase();
  const required = requiredBrandsForQuery(query);
  if (required) {
    if (required.some((brand) => hay.includes(brand))) return true;
    // PS5 listings often lead with "PlayStation 5" without "Sony".
    if (/\b(ps5|playstation)\b/.test(query.toLowerCase()) && /\b(ps5|playstation\s*5)\b/.test(hay)) {
      return true;
    }
    return false;
  }
  return OFFICIAL_DEVICE_BRANDS.some((brand) => hay.includes(brand));
}

/** True when all query tokens appear in the title, with device-family shorthand. */
export function titleMatchesQuery(title: string, query: string): boolean {
  const tokens = queryTokens(query);
  if (tokens.length === 0) return false;

  const hay = title.toLowerCase();
  if (tokens.every((token) => titleContainsWord(hay, token))) return true;

  // "galaxy a55" / "galaxy s24" / "galaxy fold" — titles often omit "Galaxy".
  if (tokens.includes("galaxy")) {
    const modelTokens = tokens.filter((t) => t !== "galaxy");
    if (
      modelTokens.length > 0 &&
      /\bsamsung\b/.test(hay) &&
      modelTokens.every((t) => titleContainsWord(hay, t))
    ) {
      return true;
    }
  }

  // "macbook air" — accept "Apple MacBook Air M2".
  if (tokens.includes("macbook") && tokens.includes("air") && /\bmacbook\b/.test(hay) && /\bair\b/.test(hay)) {
    return true;
  }

  // "ps5" — accept "PlayStation 5" / "PS5 Console".
  if (tokens.length === 1 && tokens[0] === "ps5") {
    return /\b(ps5|playstation\s*5)\b/.test(hay);
  }

  // "rtx 5090" — accept "NVIDIA GeForce RTX 5090".
  if (tokens.includes("rtx")) {
    const rtxTokens = tokens.filter((t) => t !== "rtx");
    if (rtxTokens.length > 0 && /\brtx\b/.test(hay) && rtxTokens.every((t) => titleContainsWord(hay, t))) {
      return true;
    }
    if (tokens.length === 1 && tokens[0] === "rtx" && /\brtx\b/.test(hay)) return true;
  }

  // Brand-only queries: "Samsung", "iPhone", "MacBook".
  if (tokens.length === 1) {
    const token = tokens[0];
    if (["iphone", "samsung", "macbook", "ipad", "xiaomi", "ps5", "playstation"].includes(token)) {
      return titleContainsWord(hay, token) || (token === "samsung" && /\bgalaxy\b/.test(hay));
    }
  }

  return false;
}

function mentionsDeviceInForClause(hay: string): boolean {
  return (
    /\bfor\b[^.]{0,90}\b(iphone|ipad|samsung|galaxy|xiaomi|redmi|macbook|ps5|playstation)\b/.test(
      hay
    ) ||
    /\bpour\b[^.]{0,90}\b(iphone|ipad|samsung|galaxy|xiaomi|redmi|macbook|ps5|playstation)\b/.test(
      hay
    )
  );
}

function categorySuggestsDevice(category?: string): boolean {
  if (!category?.trim()) return false;
  const hay = category.toLowerCase();
  return DEVICE_CATEGORY_HINTS.some((hint) => hay.includes(hint));
}

function isAccessoryDominantTitle(hay: string): boolean {
  if (isRepairOrPartsListing(hay)) return true;

  // In-box extras on a device listing (e.g. "Includes Charging Cable") are not accessories.
  if (
    /\b\d+\s*(gb|tb)\b/.test(hay) &&
    /\b(includes|with)\b/.test(hay) &&
    /\b(cable|charger|adapter|controller)\b/.test(hay)
  ) {
    return false;
  }

  // Stylus/pen-style parts ("Galaxy S24 Ultra S Pen Stylus", "Pen for iPad")
  // are accessory-only products even when they lead with the device name.
  for (const term of DEVICE_ACCESSORY_TYPES) {
    if (hay.includes(term)) return true;
  }

  return ACCESSORY_TERMS.some((term) => hay.includes(term)) ||
    ARABIC_ACCESSORY_TERMS.some((term) => hasArabicTerm(hay, term));
}

/**
 * Title with leading sale/adjective tokens ("New Sealed", "Factory Unlocked",
 * "Genuine Original", …) stripped. Market feeds prepend these to phone titles
 * ("New Sealed Samsung Galaxy S24 Ultra S928U"), which used to defeat the
 * device-heading anchors and demote real devices to the brand band.
 */
function deviceHeadingTitle(title: string): string {
  const strip = /^(?:brand\s+new|new|sealed|factory\s+unlocked|factory|genuine|original|unlocked|renewed|refurbished)\b[\s-]*/i;
  const t = title.trim();
  return t.replace(strip, "").replace(strip, "").replace(strip, "");
}

/**
 * Heuristic: listing looks like a primary device (phone/tablet/laptop/console),
 * not an accessory or repair part.
 */
export function looksLikeDevice(title: string, category?: string): boolean {
  const hay = title.toLowerCase();

  if (isRepairOrPartsListing(hay)) return false;

  // Storage/components sold as parts — not whole devices.
  if (
    /\b(ssd|nvme|hard drive|hdd|motherboard|keycap|dc jack|connector jack|reballing|stencil|nand flash)\b/.test(
      hay
    )
  ) {
    return false;
  }

  if (isAccessoryDominantTitle(hay)) {
    const hasStrongDeviceSignal =
      /\b\d+\s*(gb|tb)\b/i.test(title) &&
      (/\b(gsm\s+)?unlocked\b/.test(hay) ||
        /\bsmartphone\b/.test(hay) ||
        /\b5g\b/.test(hay) ||
        /\bdual\s+sim\b/.test(hay) ||
        categorySuggestsDevice(category));

    if (!hasStrongDeviceSignal) return false;
  }

  // Phones / tablets with storage
  if (/\b\d+\s*(gb|tb)\b/i.test(title)) {
    if (/\b(iphone|ipad|galaxy|xiaomi|redmi|pixel|oneplus|infinix|tecno)\b/.test(hay)) return true;
    if (looksLikeMacBookLaptop(hay, category)) return true;
    if (categorySuggestsDevice(category) && !/\b(for\s+macbook|pour\s+macbook|mother|820-|logic\s*board)\b/.test(hay)) {
      return true;
    }
    if (/\b(unlocked|smartphone|dual\s+sim|5g)\b/.test(hay)) return true;
  }

  if (/\b(gsm\s+)?unlocked\b/.test(hay) && /\b(iphone|galaxy|xiaomi|ipad)\b/.test(hay)) {
    if (/\b(r-?sim|unlock\s+card|ejector|sim\s+eject)\b/.test(hay)) return false;
    return true;
  }
  if (/\bsmartphone\b/.test(hay)) return true;
  if (/\b(cell\s?phone|mobile\s+phone)\b/.test(hay)) return true;

  // iPad
  if (/\bipad\b/.test(hay) && /\b(pro|air|mini)\b/.test(hay)) {
    if (/\b\d+\s*(gb|tb)\b/i.test(title) || /\b(wifi|cellular|5g)\b/.test(hay)) return true;
  }

  // MacBook — whole laptops only, not panels/parts.
  if (looksLikeMacBookLaptop(hay, category)) return true;

  // NVIDIA RTX graphics cards
  if (/\brtx\s*\d{4}\b/i.test(hay) || /\bgeforce\s*rtx\b/i.test(hay)) {
    if (
      !/\b(water\s*block|backplate|bracket|riser|fan\s*only|cooler\s*only|thermal\s*paste|repaste)\b/.test(
        hay
      )
    ) {
      return true;
    }
  }
  if (/\bgraphics\s+card\b/.test(hay) && /\b(nvidia|rtx|geforce)\b/.test(hay)) {
    return true;
  }

  // Nintendo Switch consoles (not controllers / cases / docks)
  if (/\b(nintendo\s+)?switch\b/.test(hay)) {
    if (isAccessoryDominantTitle(hay)) return false;
    if (/\b(dock|charging\s+port|joy[-\s]?con|grip|screen\s+protector)\b/.test(hay)) return false;
    if (/\b(console|oled|lite|bundle)\b/.test(hay)) return true;
    if (/\bnintendo\b/.test(hay) && !/\b(for\s+switch|pour\s+switch)\b/.test(hay)) return true;
  }

  // PlayStation / PS5 consoles — not capture cards / accessories
  if (/\b(ps5|playstation\s*5)\b/.test(hay)) {
    if (
      /\b(capture\s+card|game\s+grabber|controller|headset|charging|stand|cover|skin|cooling\s+fan|cooler|fan\s+with)\b/.test(
        hay,
      )
    ) {
      return false;
    }
    if (/\b(console|disc|digital|edition|bundle)\b/.test(hay) || categorySuggestsDevice(category)) {
      return true;
    }
    if (/\bsony\b/.test(hay) || /^playstation/i.test(title.trim())) return true;
  }

  // Earbuds / headphones as primary audio products (AirPods & family). Genuine
  // earbuds must count as primary devices or an "airpods pro" query ranks them
  // in the accessory queue behind unrelated devices. Accessory-style titles
  // (cleaner kits, covers, straps, tips, cables, chargers) stay accessories.
  if (
    AUDIO_FAMILY_RE.test(hay) &&
    !/\b(for\s+|compatible\s+with|cover|case|strap|tip|tips|clean|cleaner|cleaning|kit|cable|charger|adapter|stand|holder|protector|sleeve|pouch|mount|skin)\b/.test(
      hay,
    )
  ) {
    return true;
  }

  // Generic laptops / notebooks (non-MacBook)
  if (/\b(laptop|notebook)\b/.test(hay) && !isAccessoryDominantTitle(hay)) {
    if (/\b(mouse\s*pad|desk\s*pad|sleeve|bag|stand|cooler|cooling\s+pad)\b/.test(hay)) {
      return false;
    }
    if (/\b\d+\s*(gb|tb|inch|"|hz)\b/i.test(title) || /\b(intel|amd|ryzen|core\s*i\d)\b/.test(hay)) {
      return true;
    }
  }

  // Monitors / TVs / cameras as primary products
  if (
    /\b(monitor|television|\btv\b|camera|smartwatch|smart\s+watch)\b/.test(hay) &&
    !isAccessoryDominantTitle(hay) &&
    !/\bfor\s+(iphone|samsung|galaxy|ipad|macbook|ps5|switch)\b/.test(hay)
  ) {
    return true;
  }

  // Galaxy Fold / Flip — phones only, not styluses.
  if (/\b(fold|flip)\b/.test(hay) && /\b(samsung|galaxy)\b/.test(hay)) {
    if (/\b(stylus|electromagnetic pen|touch pen|\ss pen\b|pen for)\b/.test(hay)) {
      return false;
    }
    if (/\b(unlocked|5g|\d+\s*(gb|tb))\b/i.test(title)) return true;
    if (/\b(z\s*fold|z\s*flip|galaxy\s*fold)\b/i.test(title) && /\d+\s*(gb|tb)/i.test(title)) {
      return true;
    }
  }

  if (!isAccessoryDominantTitle(hay)) {
    const lead = deviceHeadingTitle(title);
    if (/^(apple\s+)?iphone\s+\d/.test(lead)) return true;
    if (/^samsung\s+galaxy\s+[a-z]?\d+/i.test(lead)) return true;
    if (/^xiaomi\s+\d+/i.test(lead)) return true;
    if (/^apple\s+macbook/i.test(lead)) return true;
    if (/^sony\s+playstation/i.test(lead)) return true;
    // "iPhone 15 Pro 256GB" without leading Apple
    if (/\biphone\s+\d{2}\b/.test(lead) && /\b(pro|plus|max|\d+\s*(gb|tb))\b/i.test(lead)) return true;
  }

  return false;
}

/** Accessory-style listing for a device query (not a primary device). */
export function isAccessoryListing(title: string, query: string): boolean {
  const hay = title.toLowerCase();

  if (isRepairOrPartsListing(hay)) return true;

  for (const term of DEVICE_ACCESSORY_TYPES) {
    if (hay.includes(term)) return true;
  }

  // Compatibility/for-clause accessories: when a title says the product is
  // FOR a specific device family ("Privacy Screen Filter for Macbook",
  // "VR Glasses for Iphone", "Smart Bracelet … for Xiaomi Huawei Samsung",
  // "Mobile phone for Samsung"), it is an accessory for that family, never the
  // family's own device. This runs BEFORE the device heuristic so accessory
  // titles that also name a device-sounding word ("laptop", "smartphone",
  // "mobile phone") cannot masquerade as same-family devices.
  if (mentionsDeviceInForClause(hay)) {
    return true;
  }

  if (looksLikeDevice(title)) return false;

  const tokens = queryTokens(query);

  if (/\bfor\s+/.test(hay) || mentionsDeviceInForClause(hay)) {
    if (tokens.some((t) => hay.includes(`for ${t}`))) return true;
    if (mentionsDeviceInForClause(hay)) return true;
    if (/\bfor\s+(apple\s+)?iphone\b/.test(hay)) return true;
    if (/\bfor\s+samsung\b/.test(hay)) return true;
    if (/\bfor\s+galaxy\b/.test(hay)) return true;
    if (/\bfor\s+ipad\b/.test(hay)) return true;
    if (/\bfor\s+xiaomi\b/.test(hay)) return true;
    if (/\bfor\s+macbook\b/.test(hay)) return true;
    if (/\bfor\s+(ps5|playstation)\b/.test(hay)) return true;
    if (/\bcompatible\s+with\b/.test(hay)) return true;
  }

  for (const term of ACCESSORY_TERMS) {
    if (hay.includes(term)) return true;
  }

  // Arabic accessory titles ("جراب ايفون 15", "زجاج مقوي سامسونج") are never
  // the genuine device; without this an Arabic accessory could rank as a device
  // on an Arabic handset query.
  if (ARABIC_ACCESSORY_TERMS.some((term) => hasArabicTerm(hay, term))) return true;

  return false;
}

/**
 * True when the query names a concrete device product family ("iphone 15
 * pro max", "airpods pro", "macbook pro", "galaxy s24", …). Used by
 * analyzeSearchListing's family guard to keep unrelated devices/skins out.
 */
export function queryPinsDeviceFamily(query: string): boolean {
  return (
    DEVICE_FAMILY_RE.test(query.toLowerCase()) ||
    pinsArabicDeviceFamily(query)
  );
}

/**
 * Analyze a listing: assign match tier + composite score.
 * Repair/parts and unrelated listings get tier "repair" / "none".
 */
export function analyzeSearchListing(
  title: string,
  query: string,
  options?: { category?: string }
): SearchListingAnalysis {
  const tokens = queryTokens(query);
  if (tokens.length === 0) {
    return { tier: "none", score: 0, isDevice: false };
  }

  const hay = title.toLowerCase();
  const phrase = query.trim().toLowerCase();
  const wantsAccessory = queryWantsAccessory(query);
  const overlap = queryOverlapScore(title, query);

  if (isRepairOrPartsListing(hay)) {
    return { tier: "repair", score: -1, isDevice: false };
  }
  if (
    /\brtx\b/.test(query.toLowerCase()) &&
    /\b(water\s*block|backplate|bracket|riser|fan\s*only|cooler\s*only)\b/.test(hay)
  ) {
    return { tier: "repair", score: -1, isDevice: false };
  }
  if (overlap === 0) {
    return { tier: "none", score: 0, isDevice: false };
  }

  // Family guard: when the query pins one device family ("airpods pro",
  // "iphone 15 pro max", "macbook pro") but the title shares none of that
  // family and only overlaps a generic token ("pro", "max", "15"), the
  // listing is unrelated — a Xiaomi smartphone, a Huawei 4G router, or iPhone
  // back-glass for a MacBook query. Those previously won a free "brand"/
  // "series"/"accessory" tier. Genuine same-family listings (any iPhone for an
  // iPhone query, AirPods 2/3 for "airpods pro") still pass via hasSameSeries.
  const familyConflict = queryPinsDeviceFamily(query) && !hasSameSeries(title, query);
  if (familyConflict && overlap < 50) {
    return { tier: "none", score: 0, isDevice: false };
  }

  let isDevice = looksLikeDevice(title, options?.category);
  const isAccessory = isAccessoryListing(title, query);

  // Category-style queries (laptop, monitor, …): matching non-accessory titles count as primary products.
  if (
    !isDevice &&
    !isAccessory &&
    !wantsAccessory &&
    /\b(laptop|notebook|monitor|keyboard|mouse|smartwatch|camera|\btv\b|television|tablet)\b/.test(
      phrase,
    ) &&
    titleMatchesQuery(title, query) &&
    !isAccessoryDominantTitle(hay) &&
    !/\b(backpack|stand|holder|bag|sleeve|cooler|cooling pad|dock|capture|filter|brush|case|cover)\b/.test(
      hay,
    )
  ) {
    isDevice = true;
  }

  let tier: ProductMatchTier = "brand";

  if (wantsAccessory && isAccessory) {
    tier = phrase.length >= 2 && hay.includes(phrase) ? "exact" : "model";
  } else if (isDevice) {
    if (phrase.length >= 2 && hay.includes(phrase)) {
      tier = "exact";
    } else if (hasSameModel(title, query)) {
      tier = "model";
    } else if (hasSameSeries(title, query)) {
      tier = "series";
    } else if (hasOfficialBrand(title, query) || brandMatchesQuery(hay, query)) {
      tier = "brand";
    } else if (overlap >= 50) {
      // Device-shaped but no model/series/brand signal: keep only when it
      // overlaps most query tokens. Fringe devices (e.g. "Android TV-Projektor"
      // for a "MacBook Pro" query, "GT2 Pro Smartwatch" for "AirPods Pro")
      // otherwise grab a free "series" slot above genuine matches.
      tier = "series";
    } else {
      tier = "none";
    }
  } else if (isAccessory) {
    tier = "accessory";
  } else if (hasOfficialBrand(title, query) || brandMatchesQuery(hay, query)) {
    tier = "brand";
  } else if (overlap >= 50) {
    tier = "accessory";
  } else {
    return { tier: "none", score: 0, isDevice: false };
  }

  let score = TIER_BASE_SCORE[tier] + overlap + tokens.length * 5;

  if (isDevice) score += 60;
  if (hasOfficialBrand(title, query)) score += 40;

  const firstToken = tokens[0];
  if (hay.startsWith(firstToken) || hay.startsWith(`new ${firstToken}`)) score += 15;
  if (hay.startsWith(`apple ${firstToken}`) || hay.startsWith(`samsung ${firstToken}`)) {
    score += 20;
  }
  if (hay.startsWith("apple ") || hay.startsWith("samsung ") || hay.startsWith("sony ")) {
    score += 12;
  }
  if (hay.startsWith("nvidia ") || hay.startsWith("geforce ")) score += 12;

  if (wantsAccessory && isAccessory) score += 30;

  return { tier, score, isDevice };
}

/**
 * Score a listing title against the search query.
 * Returns -1 only for repair/parts and unrelated listings.
 */
export function scoreSearchRelevance(
  title: string,
  query: string,
  options?: { category?: string }
): number {
  const analysis = analyzeSearchListing(title, query, options);
  if (analysis.tier === "repair" || analysis.tier === "none") return -1;
  return analysis.score;
}

export function isRelevantTitle(
  title: string,
  query: string,
  options?: { category?: string }
): boolean {
  const analysis = analyzeSearchListing(title, query, options);
  return analysis.tier !== "none" && analysis.tier !== "repair";
}

/**
 * Rank listings by smart tiers. Devices first; accessories backfill only when
 * fewer than MIN_DEVICES_BEFORE_HIDING_ACCESSORIES real products were found.
 */
export function rankBySearchRelevance<T>(
  items: T[],
  query: string,
  getTitle: (item: T) => string,
  getCategory?: (item: T) => string | undefined
): T[] {
  const { MIN_DEVICES_BEFORE_HIDING_ACCESSORIES } = MARKETPLACE_SEARCH_DEFAULTS;

  const ranked = items
    .map((item) => {
      const title = getTitle(item);
      const analysis = analyzeSearchListing(title, query, {
        category: getCategory?.(item),
      });
      return { item, ...analysis };
    })
    .filter((row) => row.tier !== "none" && row.tier !== "repair")
    .sort((a, b) => b.score - a.score);

  const devices = ranked.filter((row) => row.isDevice && row.tier !== "accessory");

  if (devices.length >= MIN_DEVICES_BEFORE_HIDING_ACCESSORIES) {
    return devices.map((row) => row.item);
  }

  return ranked.map((row) => row.item);
}
