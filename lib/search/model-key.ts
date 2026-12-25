import { normalizeText, stripECommerceNoise } from "@/lib/search/text-normalization";

const NOISE = new Set([
  "new","original","genuine","official","authentic","free","shipping","delivery","offer","sale","discount","best","price","buy","shop","limited","stock","warranty","guarantee","for","with","the","and","edition","global","version","unlocked","dual","sim","mobile","phone","smartphone","case","cover",
  "جديد","اصلي","اصليه","عرض","عروض","شحن","مجاني","مجانا","ضمان","افضل","سعر","شراء","توصيل","جوال","موبايل","هاتف","نسخة","عالمي","للبيع"
]);

const BRAND_RULES: Array<[RegExp, string]> = [
  [/\b(apple|iphone|ipad|macbook|airpods|imac)\b|ابل|ايفون|اىفون|ايفو|ايباد|ماك\s*بوك|ايربودز/u, "apple"],
  [/\b(samsung|galaxy)\b|سامسونج|سامسونغ|جالكسي|جلاكسى|جلاكس/u, "samsung"],
  [/\b(xiaomi|redmi|poco|mi\s?\d)\b|شاومي|ريدمي|بوكو/u, "xiaomi"],
  [/\b(huawei|honor)\b|هواوي|هونر/u, "huawei"],
  [/\b(oppo)\b|اوبو/u, "oppo"],
  [/\b(realme)\b|ريلمي/u, "realme"],
  [/\b(nokia)\b|نوكيا/u, "nokia"],
  [/\b(lg)\b|ال\s*جي|الجي/u, "lg"],
  [/\b(sony|playstation|ps5|ps4)\b|سوني|بلايستيشن/u, "sony"],
  [/\b(lenovo|thinkpad)\b|لينوفو/u, "lenovo"],
  [/\b(hp|hewlett)\b|اتش\s*بي/u, "hp"],
  [/\b(dell)\b|ديل/u, "dell"],
  [/\b(asus)\b|اسوس/u, "asus"],
  [/\b(acer)\b|ايسر/u, "acer"],
  [/\b(msi)\b/u, "msi"],
  [/\b(anker)\b|انكر/u, "anker"],
  [/\b(jbl)\b/u, "jbl"],
  [/\b(canon)\b|كانون/u, "canon"],
  [/\b(nikon)\b|نيكون/u, "nikon"],
  [/\b(bosch)\b|بوش/u, "bosch"],
  [/\b(toshiba)\b|توشيبا/u, "toshiba"],
  [/\b(fresh)\b|فريش/u, "fresh"],
  [/\b(tornado)\b|تورنادو/u, "tornado"],
  [/\b(zanussi)\b|زانوسي/u, "zanussi"],
  [/\b(haier)\b|هاير/u, "haier"],
  [/\b(midea)\b|ميديا/u, "midea"],
  [/\b(sharp)\b|شارب/u, "sharp"],
  [/\b(philips)\b|فيليبس/u, "philips"],
  [/\b(panasonic)\b|باناسونيك/u, "panasonic"],
];

const TYPE_RULES: Array<[RegExp, string]> = [
  [/غساله|washing machine|washer/u, "washing-machine"],
  [/ثلاجه|براد|refrigerator|fridge/u, "refrigerator"],
  [/ميكروويف|microwave/u, "microwave"],
  [/\b(tv|television|smart tv)\b|تلفزيون|شاشه/u, "tv"],
  [/\b(ac|air conditioner|air-conditioning)\b|مكيف|تكييف/u, "ac"],
  [/مكنسه|vacuum/u, "vacuum"],
  [/خلاط|blender/u, "blender"],
  [/غلايه|kettle/u, "kettle"],
  [/\boven\b|فرن/u, "oven"],
  [/سماعه|headphone|earbuds|airpods|ايربودز/u, "audio"],
  [/لابتوب|laptop|notebook/u, "laptop"],
  [/تابلت|tablet|ipad|ايباد/u, "tablet"],
  [/ساعة|watch/u, "watch"],
];

// Secondary specs that describe configuration/packaging, not the core model
// identity. Two listings of the SAME handset ("8GB RAM, Dual SIM, 5G, Middle
// East Version") must collapse to the identical model key, so these are
// stripped before brand/model/capacity extraction. RAM is stripped FIRST so its
// "8GB" can never be mistaken for the storage capacity of a "256GB" handset.
const SECONDARY_SPEC_PATTERNS: readonly RegExp[] = [
  /\b\d{1,3}\s*gb\s*(?:ram|memory)\b/giu,
  /\b(?:ram|memory)\s*[:=]?\s*\d{1,3}\s*gb\b/giu,
  /\b(?:single|dual|triple|quad)[\s-]*sim\b/giu,
  /\bsim\s*(?:free|slot|tray|only)\b/giu,
  /\b(?:5g|4g|lte|volte|5g\s*nr|wifi)\b/giu,
  /\b(?:middle[\s-]*east|mena|uae|ksa|saudi|gcc|usa|us)\s*(?:version|edition|variant)\b/giu,
  /\b(?:international|global|local|regional)\s*(?:version|edition|variant)?\b/giu,
  /\b\d{1,2}\s*(?:year|yr|month|mo|week|wk|day)s?\s*(?:warranty|guarantee)\b/giu,
  /\b(?:official|local|manufacturer|seller|shop)\s*(?:warranty|guarantee)\b/giu,
];

function clean(s: string): string {
  let t = normalizeText(stripECommerceNoise(s));
  for (const pattern of SECONDARY_SPEC_PATTERNS) t = t.replace(pattern, " ");
  return t
    .replace(/[^\p{L}\p{N}\s.+-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractBrandKey(title: string): string {
  const t = clean(title);
  for (const [re, brand] of BRAND_RULES) if (re.test(t)) return brand;
  return "";
}

export function extractModelKey(title: string): string {
  const raw = clean(title);
  const t = raw.replace(/\b(gb|tb|ram|storage|mah|inch|in|cm|l|liter|litre|kg|w|watt)\b/giu, " ");
  let m = t.match(/\b(?:iphone|ايفون|اىفون)\s*([0-9]{1,2})?\s*(pro max|pro|plus|mini)?/iu);
  if (m) return `iphone-${m[1] || ""}${m[2] ? `-${m[2].replace(/\s+/g, "-")}` : ""}`.replace(/-+/g, "-").replace(/^-|-$/g, "");
  m = t.match(/\b(?:galaxy|جالكسي|جلاكسى|جلاكس)\s*([aszm][0-9]{1,3}|note\s*[0-9]{1,2}|[0-9]{1,3})\s*(ultra|plus|fe)?/iu);
  if (m) return `galaxy-${String(m[1]).replace(/\s+/g, "-")}${m[2] ? `-${m[2]}` : ""}`;
  if (/macbook|ماك بوك/u.test(t)) { m = t.match(/\b(?:macbook|ماك\s*بوك)\s*(pro|air)?(?:\s*m([1234]))?/iu); return `macbook${m?.[1] ? `-${m[1]}` : ""}${m?.[2] ? `-m${m[2]}` : ""}`; }
  if (/ipad|ايباد/u.test(t)) { m = t.match(/\b(?:ipad|ايباد)\s*(pro|air|mini)?\s*([0-9]{1,2})?/iu); return `ipad${m?.[1] ? `-${m[1]}` : ""}${m?.[2] ? `-${m[2]}` : ""}`.replace(/-+$/,"") || "ipad"; }
  if (/airpods|ايربودز/u.test(t)) { m = t.match(/\b(?:airpods|ايربودز)\s*(pro|max)?\s*([0-9])?/iu); return `airpods${m?.[1] ? `-${m[1]}` : ""}${m?.[2] ? `-${m[2]}` : ""}`.replace(/-+$/,"") || "airpods"; }
  m = t.match(/\b([a-z]{1,5}[- ]?\d{2,6}[a-z0-9-]{0,10})\b/iu);
  if (m) return m[1].replace(/\s+/g, "-").toLowerCase();
  return "";
}

export function extractCapacityKey(title: string, storageOnly = false): string {
  const t = clean(title);
  // Storage devices (phones/tablets/laptops) only ever key on GB/TB. Other
  // families (vacuum litres, TV inches, charger wattage) keep the wider unit
  // set so their genuine capacity is not lost.
  const re = storageOnly
    ? /\b(\d{1,4})\s*(tb|gb)\b/giu
    : /\b(\d{1,4})\s*(tb|gb|mah|l|liter|litre|ltr|kg|inch|in|"|cm|w|watt)\b/giu;
  const matches = Array.from(t.matchAll(re));
  if (matches.length === 0) return "";
  const m = matches[0];
  const unitMap: Record<string, string> = { liter:"l", litre:"l", ltr:"l", inch:"in", '"':"in", watt:"w" };
  const unit = unitMap[m[2].toLowerCase()] || m[2].toLowerCase();
  return `${m[1]}${unit}`;
}

export function hasConflictingCapacityTokens(title: string, storageOnly = false): boolean {
  const t = clean(title);
  const re = storageOnly
    ? /\b(\d{1,4})\s*(tb|gb)\b/giu
    : /\b(\d{1,4})\s*(tb|gb|mah|l|liter|litre|ltr|kg|inch|in|"|cm|w|watt)\b/giu;
  const unitMap: Record<string, string> = { liter:"l", litre:"l", ltr:"l", inch:"in", '"':"in", watt:"w" };
  const values = new Set<string>();
  for (const m of t.matchAll(re)) {
    const unit = unitMap[m[2].toLowerCase()] || m[2].toLowerCase();
    values.add(`${m[1]}${unit}`);
    if (values.size > 1) return true;
  }
  return false;
}

export function extractTypeKey(title: string): string {
  const t = clean(title);
  for (const [re, type] of TYPE_RULES) if (re.test(t)) return type;
  return "";
}

export function buildModelKey(title: string, options?: { includeCapacity?: boolean }): string | null {
  const brand = extractBrandKey(title);
  const model = extractModelKey(title);
  // A model key must name a concrete model. A bare brand ("apple") or a bare
  // product type ("refrigerator") is never a model identity — returning one
  // would merge every Apple product into a single bogus comparison group.
  if (!model) return null;
  const type = extractTypeKey(title);
  const storageDevice =
    /^(iphone|ipad|galaxy|macbook|airpods)/.test(model) ||
    type === "tablet" ||
    type === "laptop";
  const multiCapacity = hasConflictingCapacityTokens(title, storageDevice);
  const includeCapacity = options?.includeCapacity ?? !multiCapacity;
  const capacity = includeCapacity ? extractCapacityKey(title, storageDevice) : "";
  const parts = [brand, model, capacity].filter(Boolean);
  return parts.join("-").replace(/-+/g, "-");
}

/**
 * Broader family key: brand + core model (or product type), WITHOUT storage /
 * capacity. This is the fallback used when an exact storage-qualified key only
 * has one store, so same-model variants ("iPhone 15 Pro Max" 128GB vs 256GB)
 * can still be compared side by side.
 */
export function buildModelFamilyKey(title: string): string | null {
  const brand = extractBrandKey(title);
  const model = extractModelKey(title);
  const type = extractTypeKey(title);
  // Keep the type fallback for category-level comparison ("washing machine"),
  // but never emit a bare brand with no model/type.
  if (!model && !type) return null;
  const parts = [brand, model || type].filter(Boolean);
  return parts.join("-").replace(/-+/g, "-");
}

export function modelKeySimilarity(a: string | null | undefined, b: string | null | undefined): number {
  const ka = (a || "").trim().toLowerCase();
  const kb = (b || "").trim().toLowerCase();
  if (!ka || !kb) return 0;
  if (ka === kb) return 1;
  const ta = new Set(ka.split(/[^a-z0-9]+/).filter(Boolean));
  const tb = new Set(kb.split(/[^a-z0-9]+/).filter(Boolean));
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  const union = new Set([...ta, ...tb]).size;
  return union === 0 ? 0 : inter / union;
}

export function titlesMatchByModelKey(a: string, b: string): { match: boolean; score: number; keyA: string | null; keyB: string | null } {
  const keyA = buildModelKey(a);
  const keyB = buildModelKey(b);
  const brandA = extractBrandKey(a);
  const brandB = extractBrandKey(b);
  if (brandA && brandB && brandA !== brandB) return { match: false, score: 0, keyA, keyB };
  if (keyA && keyB && keyA === keyB) return { match: true, score: 1, keyA, keyB };
  const score = modelKeySimilarity(keyA, keyB);
  const modelA = extractModelKey(a);
  const modelB = extractModelKey(b);
  if (modelA && modelB && modelA === modelB) return { match: true, score: Math.max(score, 0.9), keyA, keyB };
  return { match: score >= 0.75, score, keyA, keyB };
}
