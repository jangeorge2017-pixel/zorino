-- 047: model_key for cross-store matching + fast fair search indexes
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

ALTER TABLE public.lowest_prices_today
  ADD COLUMN IF NOT EXISTS model_key text;

CREATE INDEX IF NOT EXISTS idx_lowest_prices_today_model_key
  ON public.lowest_prices_today (model_key);
CREATE INDEX IF NOT EXISTS idx_lowest_prices_today_model_key_trgm
  ON public.lowest_prices_today USING gin (model_key gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_lowest_prices_today_provider_store
  ON public.lowest_prices_today (provider, store_name);
CREATE INDEX IF NOT EXISTS idx_lowest_prices_today_provider_price
  ON public.lowest_prices_today (provider, lowest_price ASC);
CREATE INDEX IF NOT EXISTS idx_lowest_prices_today_name_norm_trgm
  ON public.lowest_prices_today USING gin (product_name_normalized gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_lowest_prices_today_store_norm_trgm
  ON public.lowest_prices_today USING gin (store_name gin_trgm_ops);
