-- 006_product_alerts.sql
-- Product availability alerts ("Notify me when available")

create table if not exists public.product_alerts (
  id uuid primary key default gen_random_uuid(),
  query text not null,
  normalized_query text not null,
  email text not null,
  country text,
  locale text,
  notified boolean not null default false,
  notified_at timestamptz,
  matched_product_name text,
  matched_store_name text,
  matched_price numeric,
  matched_currency text,
  matched_image_url text,
  matched_product_url text,
  created_at timestamptz not null default now()
);

create index if not exists idx_product_alerts_pending on public.product_alerts (notified, normalized_query);
create index if not exists idx_product_alerts_email on public.product_alerts (email);

alter table public.product_alerts enable row level security;
