-- Speed up product search lookups on lowest_prices_today.
-- Safe/idempotent: uses IF NOT EXISTS and extension guard.
create extension if not exists pg_trgm;

create index if not exists idx_lowest_prices_today_product_name_trgm
  on public.lowest_prices_today using gin (product_name gin_trgm_ops);

create index if not exists idx_lowest_prices_today_product_name_norm_trgm
  on public.lowest_prices_today using gin (product_name_normalized gin_trgm_ops);

create index if not exists idx_lowest_prices_today_model_key
  on public.lowest_prices_today (model_key);

create index if not exists idx_lowest_prices_today_lowest_price
  on public.lowest_prices_today (lowest_price);

create index if not exists idx_lowest_prices_today_discount_percent
  on public.lowest_prices_today (discount_percent desc);
