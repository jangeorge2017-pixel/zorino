import "dotenv/config";
import { createClient } from "@supabase/supabase-js";

type AlertRow = { id: string; query: string; normalized_query: string; email: string; country: string | null; locale: string | null; };
type ProductRow = { product_name: string | null; lowest_price: number | null; currency: string | null; store_name: string | null; provider: string | null; image_url: string | null; affiliate_url: string | null; external_url: string | null; };

const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.log("[product-alerts] skip: Supabase service credentials unavailable"); process.exit(0); }
const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

function normalizeText(text) {
  return String(text || "")
    .normalize("NFC").normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC").toLowerCase()
    .replace(/[\u064B-\u0652\u0640\u0670]/g, "").replace(/[أإآ]/g, "ا").replace(/ى|\u06CC|\u06CE/g, "ي").replace(/ة/g, "ه")
    .replace(/[\u0660-\u0669]/g, (d) => String((d.charCodeAt(0) - 0x0660) % 10))
    .replace(/[\u06F0-\u06F9]/g, (d) => String((d.charCodeAt(0) - 0x06f0) % 10))
    .replace(/[\u002d\u2010\u2011\u2012\u2013\u2014\u2015\u2212\u00ad]/g, " ")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ").replace(/\s+/g, " ").trim();
}
function escHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c] || c)); }

async function sendEmail(to, subject, html) {
  const resend = process.env.RESEND_API_KEY;
  const from = process.env.ALERTS_FROM_EMAIL || process.env.RESEND_FROM || "Zorino <alerts@zorino.org>";
  if (resend) {
    const res = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${resend}`, "Content-Type": "application/json" }, body: JSON.stringify({ from, to: [to], subject, html }) });
    if (!res.ok) throw new Error(`resend ${res.status}: ${await res.text().catch(() => "")}`);
    return "resend";
  }
  const host = process.env.SMTP_HOST; const port = Number(process.env.SMTP_PORT || "587"); const user = process.env.SMTP_USER; const pass = process.env.SMTP_PASS;
  if (host && user && pass) {
    try {
      const nodemailer = await import("nodemailer");
      const transporter = nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass } });
      await transporter.sendMail({ from, to, subject, html });
      return "smtp";
    } catch (e) { console.warn("[product-alerts] SMTP unavailable:", e instanceof Error ? e.message : String(e)); }
  }
  return "none";
}

async function findMatch(alert) {
  const tokens = normalizeText(alert.normalized_query || alert.query).split(/\s+/).filter((t) => t.length > 1).slice(0, 4);
  if (tokens.length === 0) return null;
  let q = supabase.from("lowest_prices_today").select("product_name, lowest_price, currency, store_name, provider, image_url, affiliate_url, external_url").gt("lowest_price", 0).limit(20);
  for (const token of tokens.slice(0, 3)) q = q.ilike("product_name", `%${token}%`);
  const { data, error } = await q.order("computed_at", { ascending: false });
  if (error || !data) return null;
  const normalizedQuery = normalizeText(alert.normalized_query || alert.query);
  const picked = data.find((row) => { const name = normalizeText(String(row.product_name ?? "")); return tokens.every((t) => name.includes(t)) || normalizedQuery.split(/\s+/).filter(Boolean).every((t) => name.includes(t)); });
  return picked ?? data[0] ?? null;
}

async function main() {
  const { data: alerts, error } = await supabase.from("product_alerts").select("id, query, normalized_query, email, country, locale").eq("notified", false).order("created_at", { ascending: true }).limit(100);
  if (error) { console.log("[product-alerts] no table or query failed:", error.message); return; }
  const rows = alerts ?? [];
  console.log(`[product-alerts] pending alerts: ${rows.length}`);
  let notified = 0;
  for (const alert of rows) {
    try {
      const match = await findMatch(alert);
      if (!match) continue;
      const productName = String(match.product_name ?? "Product").trim();
      const price = Number(match.lowest_price ?? 0);
      const currency = String(match.currency ?? "USD");
      const store = String(match.store_name ?? match.provider ?? "Store");
      const image = String(match.image_url ?? "");
      const link = String(match.affiliate_url ?? match.external_url ?? "");
      const subject = `Zorino: ${productName} is available`;
      const html = `<div style="font-family:Arial,sans-serif;max-width:640px;margin:0 auto"><h2 style="margin:0 0 12px">Product available on Zorino</h2><p style="margin:0 0 16px">A product matching <strong>${escHtml(alert.query)}</strong> is now available.</p>${image ? `<img src="${escHtml(image)}" alt="${escHtml(productName)}" style="width:100%;max-width:420px;border-radius:12px;display:block;margin:0 0 16px"/>` : ""}<p style="margin:0 0 8px"><strong>Product:</strong> ${escHtml(productName)}</p><p style="margin:0 0 8px"><strong>Price:</strong> ${escHtml(price.toFixed(2))} ${escHtml(currency)}</p><p style="margin:0 0 8px"><strong>Store:</strong> ${escHtml(store)}</p>${link ? `<p style="margin:16px 0"><a href="${escHtml(link)}" style="display:inline-block;background:#0b57d0;color:#fff;padding:12px 18px;border-radius:10px;text-decoration:none">View product</a></p>` : ""}<p style="margin:16px 0 0;color:#666;font-size:12px">Direct link: ${escHtml(link || "N/A")}</p></div>`;
      const mode = await sendEmail(alert.email, subject, html);
      await supabase.from("product_alerts").update({ notified: true, notified_at: new Date().toISOString(), matched_product_name: productName, matched_store_name: store, matched_price: price, matched_currency: currency, matched_image_url: image, matched_product_url: link }).eq("id", alert.id);
      const { data: profile } = await supabase.from("profiles").select("id").eq("email", alert.email).maybeSingle();
      if (profile?.id) { await supabase.from("notifications").insert({ user_id: profile.id, type: "alert", title: "Product available", message: `${productName} is now available at ${store} for ${price.toFixed(2)} ${currency}.`, link: link || `/search?q=${encodeURIComponent(alert.query)}`, is_read: false }); }
      notified += 1;
      console.log(`[product-alerts] notified ${alert.email} (${mode}) for "${alert.query}" -> ${productName}`);
    } catch (e) { console.warn("[product-alerts] alert failed", alert.id, e instanceof Error ? e.message : String(e)); }
  }
  console.log(`[product-alerts] done. notified=${notified}`);
}

main().catch((e) => { console.error("[product-alerts] fatal", e); process.exit(1); });
