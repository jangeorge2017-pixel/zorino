/**
 * Diagnostic: print the strongest multi-store model_key groups in the catalog.
 *
 * "Multi-store" = a single normalized model_key carrying offers from at least
 * two distinct stores — i.e. a genuinely comparable product. Keys are filtered
 * to those that name a concrete model (contain a digit) so category-only keys
 * like "refrigerator" or bare brands like "apple" never masquerade as a match.
 *
 * Run: node scripts/audit-model-key-groups.mjs
 */
import { createClient } from "@supabase/supabase-js";
import fs from "node:fs";

for (const line of fs.readFileSync(".env.local", "utf8").split(/\n/)) {
  const t = line.trim();
  if (!t || t.startsWith("#")) continue;
  const i = t.indexOf("=");
  if (i < 0) continue;
  const k = t.slice(0, i).trim();
  const v = t.slice(i + 1).trim().replace(/^['"]|['"]$/g, "");
  if (!process.env[k]) process.env[k] = v;
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  process.exit(1);
}

const supabase = createClient(url, key, { auth: { persistSession: false } });

const PAGE = 1000;
const groups = new Map();
let scanned = 0;

for (let from = 0; ; from += PAGE) {
  const { data, error } = await supabase
    .from("lowest_prices_today")
    .select("id, model_key, store_id, provider, currency")
    .not("model_key", "is", null)
    .neq("model_key", "")
    .order("id", { ascending: true })
    .range(from, from + PAGE - 1);
  if (error) {
    console.error("read_error", error.message);
    process.exit(1);
  }
  if (!data || data.length === 0) break;

  for (const row of data) {
    scanned += 1;
    const mk = String(row.model_key || "").trim();
    if (!/\d/.test(mk)) continue;
    const store = String(row.store_id || row.provider || "unknown");
    let g = groups.get(mk);
    if (!g) {
      g = { rows: 0, stores: new Set(), providers: new Set(), currencies: new Set() };
      groups.set(mk, g);
    }
    g.rows += 1;
    g.stores.add(store);
    if (row.provider) g.providers.add(String(row.provider));
    if (row.currency) g.currencies.add(String(row.currency));
  }

  if (data.length < PAGE) break;
}

const ranked = [...groups.entries()]
  .filter(([, g]) => g.stores.size >= 2)
  .sort((a, b) => b[1].stores.size - a[1].stores.size || b[1].rows - a[1].rows)
  .slice(0, 5);

console.log(`scanned=${scanned} model_key_groups=${groups.size} multi_store=${ranked.length}`);
for (const [mk, g] of ranked) {
  console.log(
    `${mk}  stores=${g.stores.size} rows=${g.rows} currencies=${[...g.currencies].join(",")}`,
  );
}
