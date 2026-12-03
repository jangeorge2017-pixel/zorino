import { hasAccessoryTerm } from "@/lib/search/accessory-exclusion";
import { extractBrand, extractModelKey } from "@/lib/search/cluster";
import { isRepairOrPartsListing } from "@/lib/search/relevance";
import { normalizeLatin, normalizeText } from "@/lib/search/text-normalization";

export type FingerprintSpecKind =
  | "storage"
  | "weight"
  | "volume"
  | "size"
  | "length"
  | "cooling"
  | "btu";

export interface FingerprintSpec {
  kind: FingerprintSpecKind;
  value: string;
}

export interface ProductFingerprint {
  brand: string | null;
  model: string | null;
  coreType: string | null;
  keySpec: string | null;
  specs: FingerprintSpec[];
  query: string;
  accessory: boolean;
  key: string;
}

export interface FingerprintMatch {
  tier: 0 | 1 | 2;
  score: number;
  conflict: boolean;
}

type PhraseRule = { patterns: RegExp[] };

const GENERIC_MODEL_WORDS = new Set([
  "phone",
  "smartphone",
  "mobile",
  "tablet",
  "laptop",
  "notebook",
  "watch",
  "camera",
  "printer",
  "console",
  "television",
  "monitor",
  "headphones",
  "earbuds",
  "speaker",
  "washing",
  "machine",
  "washer",
  "dryer",
  "dishwasher",
  "refrigerator",
  "fridge",
  "freezer",
  "air",
  "conditioner",
  "conditioning",
  "microwave",
  "oven",
  "vacuum",
  "blender",
  "kettle",
  "toaster",
  "heater",
  "fan",
]);

const CORE_TYPE_LABELS: Record<string, string> = {
  "washing-machine": "washing machine",
  dryer: "dryer",
  dishwasher: "dishwasher",
  refrigerator: "refrigerator",
  freezer: "freezer",
  "air-conditioner": "air conditioner",
  microwave: "microwave",
  oven: "oven",
  "air-fryer": "air fryer",
  vacuum: "vacuum cleaner",
  blender: "blender",
  kettle: "kettle",
  toaster: "toaster",
  fan: "fan",
  heater: "heater",
  "water-heater": "water heater",
  tv: "television",
  monitor: "monitor",
  phone: "smartphone",
  tablet: "tablet",
  laptop: "laptop",
  headphones: "headphones",
  smartwatch: "smartwatch",
  camera: "camera",
  console: "console",
  printer: "printer",
};

const MODEL_CORE_TYPES: ReadonlyArray<[RegExp, string]> = [
  [/^(?:sm|gt)-[a-z]\d{3}/, "phone"],
  [/^(?:galaxy-)?(?:s|a|m|z|f|fold|flip|note)-?\d{2,4}/, "phone"],
  [/^iphone(?:-|\d)/, "phone"],
  [/^ipad(?:-|\d)/, "tablet"],
  [/^macbook(?:-|\d)/, "laptop"],
  [/^galaxy-watch(?:-|\d)/, "smartwatch"],
  [/^watch-?\d/, "smartwatch"],
  [/^rtx-?\d/, "laptop"],
  [/^ps[45]/, "console"],
  [/^xbox/, "console"],
  [/^thinkpad-/, "laptop"],
];

function compilePhrase(phrase: string): RegExp {
  const normalized = normalizeText(phrase).trim();
  const escaped = normalized
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\s+/g, "\\s+");
  return new RegExp(
    `(^|[^\\p{L}\\p{N}])${escaped}(?=$|[^\\p{L}\\p{N}])`,
    "u",
  );
}

function compileRules(rules: Record<string, readonly string[]>): Record<string, PhraseRule> {
  return Object.fromEntries(
    Object.entries(rules).map(([key, phrases]) => [
      key,
      { patterns: phrases.map(compilePhrase) },
    ]),
  );
}

const BRAND_RULES = compileRules({
  lg: ["lg", "ال جي", "إل جي"],
  samsung: ["samsung", "سامسونج", "سامسونغ"],
  whirlpool: ["whirlpool", "ويرلبول"],
  bosch: ["bosch", "بوش"],
  siemens: ["siemens", "سيمنس"],
  beko: ["beko", "بيكو"],
  electrolux: ["electrolux", "الكترولوكس"],
  midea: ["midea", "ميديا"],
  haier: ["haier", "هاير"],
  hisense: ["hisense", "هايسنس"],
  tcl: ["tcl"],
  sharp: ["sharp", "شارب"],
  panasonic: ["panasonic", "باناسونيك"],
  toshiba: ["toshiba", "توشيبا"],
  hitachi: ["hitachi", "هيتاشي"],
  daewoo: ["daewoo", "دايو"],
  arcelik: ["arcelik", "أرسيلك"],
  zanussi: ["zanussi", "زانوسي"],
  candy: ["candy", "كاندي"],
  indesit: ["indesit", "اندسيت"],
  hotpoint: ["hotpoint"],
  aeg: ["aeg"],
  philips: ["philips", "فيليبس"],
  dyson: ["dyson", "دايسون"],
  gree: ["gree", "جري"],
  carrier: ["carrier", "كاريير"],
  jvc: ["jvc"],
  fresh: ["fresh", "فريش"],
  unionaire: ["unionaire", "يونيون اير"],
  tornado: ["tornado", "تورنيدو"],
  kiriazi: ["kiriazi", "كريازي"],
  "white-point": ["white point", "وايت بوينت"],
  elba: ["elba", "إلبا"],
  nikai: ["nikai", "نيكاي"],
  fujitsu: ["fujitsu", "فوجيتسو"],
  mitsubishi: ["mitsubishi", "ميتسوبيشي"],
  kelvinator: ["kelvinator", "كلفيناتور"],
  "super-general": ["super general", "سوبر جنرال"],
  bissell: ["bissell", "بيسل"],
  xiaomi: ["xiaomi", "شاومي"],
  roborock: ["roborock"],
  "de-longhi": ["de longhi", "delonghi", "ديلونجي"],
  kenwood: ["kenwood", "كينوود"],
  apple: ["apple", "أبل"],
  sony: ["sony", "سوني"],
  nike: ["nike"],
  adidas: ["adidas"],
  dell: ["dell", "ديل"],
  hp: ["hp", "اتش بي"],
  lenovo: ["lenovo", "لينوفو"],
  asus: ["asus", "أسوس"],
  acer: ["acer", "أيسر"],
  huawei: ["huawei", "هواوي"],
  oppo: ["oppo", "أوبو"],
  realme: ["realme", "ريلمي"],
  oneplus: ["oneplus", "ون بلس"],
  google: ["google", "جوجل"],
  nokia: ["nokia", "نوكيا"],
  motorola: ["motorola", "موتورولا"],
  canon: ["canon", "كانون"],
  nikon: ["nikon", "نيكون"],
});

const CORE_TYPE_RULES = compileRules({
  dishwasher: ["dishwasher", "dish washer", "غسالة اطباق", "غساله اطباق", "غسالة صحون"],
  "washing-machine": [
    "washing machine",
    "washer",
    "front load washer",
    "top load washer",
    "غسالة",
    "غساله",
    "غسالة ملابس",
  ],
  dryer: ["clothes dryer", "tumble dryer", "dryer", "نشاف", "مجفف ملابس"],
  refrigerator: [
    "refrigerator",
    "fridge",
    "fridge freezer",
    "refrigerateur",
    "ثلاجة",
    "ثلاجه",
    "براد",
  ],
  freezer: ["freezer", "فريزر", "مجمد"],
  "air-conditioner": [
    "air conditioner",
    "air conditioning",
    "split ac",
    "split air conditioner",
    "ac unit",
    "مكيف",
    "تكييف",
    "مكيف هواء",
  ],
  "air-fryer": ["air fryer", "airfryer", "قلاية هوائية", "قلايه هوائيه"],
  microwave: ["microwave", "microwave oven", "ميكروويف", "مايكروويف"],
  oven: ["oven", "built in oven", "فرن", "فرن كهربائي"],
  vacuum: ["vacuum cleaner", "vacuum", "hoover", "مكنسة", "مكنسه"],
  blender: ["blender", "خلاط"],
  kettle: ["electric kettle", "kettle", "غلاية", "غلايه"],
  toaster: ["toaster", "محمصة", "محمصه"],
  heater: ["water heater", "electric heater", "heater", "سخان", "سخان مياه", "مدفأة"],
  fan: ["ceiling fan", "electric fan", "fan", "مروحة", "مروحه"],
  tv: [
    "television",
    "smart tv",
    "led tv",
    "oled tv",
    "qled tv",
    "tv",
    "تلفزيون",
    "تلفاز",
    "شاشة",
  ],
  monitor: ["monitor", "gaming monitor", "شاشة كمبيوتر"],
  phone: [
    "smartphone",
    "mobile phone",
    "cell phone",
    "iphone",
    "galaxy s",
    "galaxy z",
    "galaxy a",
    "galaxy note",
    "pixel",
    "redmi",
    "هاتف",
    "جوال",
    "موبايل",
    "ايفون",
  ],
  tablet: ["tablet", "ipad", "galaxy tab", "تابلت", "ايباد"],
  laptop: [
    "laptop",
    "notebook",
    "macbook",
    "chromebook",
    "thinkpad",
    "لابتوب",
    "كمبيوتر محمول",
  ],
  headphones: [
    "headphones",
    "headphone",
    "earphones",
    "earbuds",
    "airpods",
    "buds",
    "wireless buds",
    "سماعات",
    "سماعة",
    "هيدفون",
  ],
  smartwatch: [
    "smartwatch",
    "smart watch",
    "apple watch",
    "galaxy watch",
    "ساعة ذكية",
    "ساعه ذكيه",
  ],
  camera: ["camera", "dslr", "mirrorless camera", "كاميرا"],
  console: [
    "playstation",
    "ps5",
    "ps4",
    "xbox",
    "nintendo switch",
    "game console",
    "بلايستيشن",
  ],
  printer: ["printer", "طابعة", "طابعه"],
});

const SPEC_LIKE_TOKEN_RE =
  /^(?:\d+(?:\.\d+)?(?:kg|kgs|g|gram|grams|l|lt|ltr|liter|liters|ml|cm|mm|ft|feet|in|inch|inches|ton|tons|btu|gb|tb|mah|w|kw|v|hz|khz|ghz|mp)|[0-9]+[gk]|[0-9]{3,4}[pi]|\d{3,5}x\d{3,5})$/i;

const COMPONENT_MODEL_RE = /^(?:usb|hdmi|dp|vga|type)\d/i;

function findRuleKey(rules: Record<string, PhraseRule>, text: string): string | null {
  for (const [key, rule] of Object.entries(rules)) {
    if (rule.patterns.some((pattern) => pattern.test(text))) return key;
  }
  return null;
}

function normalizeModelCode(model: string): string {
  return normalizeLatin(model)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function compactModelCode(model: string): string {
  return normalizeModelCode(model).replace(/-/g, "");
}

function isModelToken(token: string): boolean {
  const value = token.replace(/^[-_]+|[-_]+$/g, "").toLowerCase();
  if (value.length < 3 || value.length > 32) return false;
  if (!/[a-z]/.test(value) || !/\d/.test(value)) return false;
  if (SPEC_LIKE_TOKEN_RE.test(value)) return false;
  if (COMPONENT_MODEL_RE.test(value)) return false;
  if (/^\d/.test(value) && !value.includes("-") && value.length < 6) return false;
  return true;
}

function modelFromToken(token: string): string {
  const score =
    token.length +
    (token.match(/\d/g)?.length ?? 0) * 2 +
    (token.includes("-") ? 4 : 0);
  return `${normalizeModelCode(token)}:${score}`;
}

function extractFallbackModel(title: string): string | null {
  const latin = normalizeLatin(title);
  const tokens = latin.match(/[a-z0-9]+(?:[-_][a-z0-9]+)*/gi) ?? [];
  let best: { model: string; score: number } | null = null;
  for (const token of tokens) {
    if (!isModelToken(token)) continue;
    const [model, rawScore] = modelFromToken(token).split(":");
    const score = Number(rawScore);
    if (!best || score > best.score) best = { model, score };
  }
  return best?.model ?? null;
}

function inferModelCoreType(model: string | null): string | null {
  if (!model) return null;
  for (const [pattern, coreType] of MODEL_CORE_TYPES) {
    if (pattern.test(model)) return coreType;
  }
  return null;
}

function extractModel(title: string): string | null {
  const structured = extractModelKey(title);
  if (structured) {
    const normalized = normalizeModelCode(structured);
    const compact = normalized.replace(/-/g, "");
    const generic = compact.split(/-/).every((part) => GENERIC_MODEL_WORDS.has(part));
    if (
      normalized.length >= 2 &&
      /[a-z]/.test(compact) &&
      /\d/.test(compact) &&
      !SPEC_LIKE_TOKEN_RE.test(compact) &&
      !generic
    ) {
      return normalized;
    }
  }
  return extractFallbackModel(title);
}

function storageInGb(spec: FingerprintSpec): number | null {
  if (spec.kind !== "storage") return null;
  const match = spec.value.match(/^(\d+(?:\.\d+)?)(tb|gb)$/i);
  if (!match) return null;
  const amount = Number(match[1]);
  return match[2].toLowerCase() === "tb" ? amount * 1024 : amount;
}

function btuValue(spec: FingerprintSpec): number | null {
  if (spec.kind === "btu") {
    const amount = Number(spec.value.match(/^(\d+(?:\.\d+)?)/)?.[1]);
    return Number.isFinite(amount) ? amount : null;
  }
  if (spec.kind === "cooling") {
    const amount = Number(spec.value.match(/^(\d+(?:\.\d+)?)/)?.[1]);
    return Number.isFinite(amount) ? amount * 12000 : null;
  }
  return null;
}

function specsEquivalent(a: FingerprintSpec, b: FingerprintSpec): boolean {
  if (a.kind !== b.kind) return false;
  if (a.value === b.value) return true;
  if (a.kind === "storage") {
    const left = storageInGb(a);
    const right = storageInGb(b);
    return left !== null && right !== null && left === right;
  }
  const leftBtu = btuValue(a);
  const rightBtu = btuValue(b);
  if (leftBtu !== null && rightBtu !== null) {
    return Math.abs(leftBtu - rightBtu) <= 1;
  }
  return false;
}

function specsConflict(target: FingerprintSpec[], candidate: FingerprintSpec[]): boolean {
  return target.some((left) =>
    candidate.some((right) => left.kind === right.kind && !specsEquivalent(left, right)),
  );
}

function addSpec(specs: FingerprintSpec[], kind: FingerprintSpecKind, value: string): void {
  if (specs.some((spec) => spec.kind === kind)) return;
  specs.push({ kind, value });
}

function extractStorageSpec(text: string): FingerprintSpec | null {
  let best: { value: string; amount: number } | null = null;
  for (const match of text.matchAll(/\b(\d{1,4})\s*(gb|tb)\b/g)) {
    const amount = Number(match[1]);
    const unit = match[2].toLowerCase();
    const after = text
      .slice(match.index + match[0].length, match.index + match[0].length + 14)
      .trimStart();
    if (/^(?:ram|memory|ddr\d?)\b/.test(after)) continue;
    const gb = unit === "tb" ? amount * 1024 : amount;
    if (!best || gb > best.amount) best = { value: `${amount}${unit}`, amount: gb };
  }
  return best ? { kind: "storage", value: best.value } : null;
}

function extractSpecs(text: string): FingerprintSpec[] {
  const specs: FingerprintSpec[] = [];
  const storage = extractStorageSpec(text);
  if (storage) specs.push(storage);

  const weight = text.match(/\b(\d+(?:\.\d+)?)\s*(?:kg|kgs)\b/);
  if (weight) addSpec(specs, "weight", `${weight[1]}kg`);

  const volume = text.match(/\b(\d{2,4}(?:\.\d+)?)\s*(?:l|lt|ltr|liter|liters|litre|litres)\b/);
  if (volume) addSpec(specs, "volume", `${volume[1]}l`);

  const inch =
    text.match(/\b(\d{1,3}(?:\.\d+)?)\s*(?:inch|inches|in)\b/) ??
    text.match(/\b(\d{1,3}(?:\.\d+)?)\s*["”]/);
  if (inch) addSpec(specs, "size", `${inch[1]} inch`);

  const feet = text.match(/\b(\d{1,2}(?:\.\d+)?)\s*(?:ft|feet|foot)\b/);
  if (feet) addSpec(specs, "length", `${feet[1]} ft`);

  const tons = text.match(/\b(\d(?:\.\d+)?)\s*(?:ton|tons)\b/);
  if (tons) addSpec(specs, "cooling", `${tons[1]} ton`);

  const btu = text.match(/\b(\d{4,6})\s*btu\b/);
  if (btu) addSpec(specs, "btu", `${btu[1]} btu`);

  return specs;
}

function specQueryValue(spec: FingerprintSpec): string {
  const number = spec.value.match(/\d+(?:\.\d+)?/)?.[0] ?? spec.value;
  switch (spec.kind) {
    case "storage":
      return `${number}${/tb$/i.test(spec.value) ? "tb" : "gb"}`;
    case "weight":
      return `${number}kg`;
    case "volume":
      return `${number}l`;
    case "size":
      return `${number} inch`;
    case "length":
      return `${number} ft`;
    case "cooling":
      return `${number} ton`;
    case "btu":
      return `${number} btu`;
  }
}

function buildKey(fingerprint: Omit<ProductFingerprint, "key">): string {
  return [
    fingerprint.brand ?? "",
    fingerprint.model ?? "",
    fingerprint.coreType ?? "",
    fingerprint.keySpec ?? "",
  ]
    .filter(Boolean)
    .join("|");
}

export function extractProductFingerprint(name: string): ProductFingerprint {
  const normalized = normalizeText(name);
  const brand = extractBrand(name) ?? findRuleKey(BRAND_RULES, normalized);
  const model = extractModel(name);
  const coreType =
    findRuleKey(CORE_TYPE_RULES, normalized) ?? inferModelCoreType(model);
  const specs = extractSpecs(normalized);
  const keySpec = specs[0]?.value ?? null;
  const accessory =
    hasAccessoryTerm(name) ||
    isRepairOrPartsListing(name.toLowerCase());

  const partial = {
    brand,
    model,
    coreType,
    keySpec,
    specs,
    query: "",
    accessory,
  };

  return {
    ...partial,
    query: buildQueryFromFingerprint(partial),
    key: buildKey(partial),
  };
}

function buildQueryFromFingerprint(
  fingerprint: Omit<ProductFingerprint, "key" | "query">,
): string {
  const parts: string[] = [];
  if (fingerprint.brand) parts.push(fingerprint.brand);
  if (fingerprint.model) {
    parts.push(...fingerprint.model.split("-"));
  } else if (fingerprint.coreType) {
    parts.push(CORE_TYPE_LABELS[fingerprint.coreType] ?? fingerprint.coreType);
  }
  for (const spec of fingerprint.specs) parts.push(specQueryValue(spec));
  return Array.from(new Set(parts.filter(Boolean))).slice(0, 8).join(" ");
}

export function buildFingerprintQuery(name: string): string {
  return extractProductFingerprint(name).query;
}

export function matchProductFingerprint(
  target: ProductFingerprint,
  candidate: ProductFingerprint,
): FingerprintMatch {
  const brandConflict =
    target.brand !== null &&
    candidate.brand !== null &&
    target.brand !== candidate.brand;
  const coreConflict =
    target.coreType !== null &&
    candidate.coreType !== null &&
    target.coreType !== candidate.coreType;
  const modelConflict =
    target.model !== null &&
    candidate.model !== null &&
    compactModelCode(target.model) !== compactModelCode(candidate.model);
  const accessoryConflict = target.accessory !== candidate.accessory;
  const specConflict = specsConflict(target.specs, candidate.specs);

  if (brandConflict || coreConflict || modelConflict || accessoryConflict || specConflict) {
    return { tier: 0, score: 0, conflict: true };
  }

  const sharedSpecs = target.specs.filter((spec) =>
    candidate.specs.some((other) => specsEquivalent(spec, other)),
  ).length;
  const modelMatch =
    target.model !== null &&
    candidate.model !== null &&
    compactModelCode(target.model) === compactModelCode(candidate.model);
  const brandMatch =
    target.brand !== null &&
    candidate.brand !== null &&
    target.brand === candidate.brand;
  const coreMatch =
    target.coreType !== null &&
    candidate.coreType !== null &&
    target.coreType === candidate.coreType;

  if (modelMatch && brandMatch) {
    return { tier: 1, score: 100 + sharedSpecs * 10, conflict: false };
  }

  const brandCompatible =
    target.brand === null || candidate.brand === null || brandMatch;
  const coreCompatible =
    target.coreType === null || candidate.coreType === null || coreMatch;

  if (coreMatch && brandCompatible) {
    return {
      tier: 2,
      score: 60 + sharedSpecs * 10 + (brandMatch ? 10 : 0),
      conflict: false,
    };
  }

  if (
    brandMatch &&
    target.coreType === null &&
    candidate.coreType === null &&
    target.model !== null &&
    candidate.model !== null
  ) {
    return { tier: 2, score: 50 + sharedSpecs * 10, conflict: false };
  }

  if (coreCompatible && brandCompatible && target.model === null && candidate.model === null) {
    return {
      tier: 2,
      score: 40 + sharedSpecs * 10 + (brandMatch ? 10 : 0),
      conflict: false,
    };
  }

  return { tier: 0, score: 0, conflict: false };
}

export function fingerprintGroupKeyForTarget(
  target: ProductFingerprint,
  candidate: ProductFingerprint,
): string {
  if (target.brand && target.model) {
    return `model:${target.brand}|${target.model}`;
  }
  return [
    target.brand ? "brand" : "type",
    target.brand ?? candidate.brand ?? "",
    target.coreType ?? candidate.coreType ?? "",
    candidate.model ?? "",
    candidate.keySpec ?? "",
  ].join("|");
}
