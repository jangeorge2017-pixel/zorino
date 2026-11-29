CREATE TABLE IF NOT EXISTS public.rate_limit_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  identifier TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_events_identifier_created
  ON public.rate_limit_events (identifier, created_at);

ALTER TABLE public.rate_limit_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "service role rate limit events" ON public.rate_limit_events;
CREATE POLICY "service role rate limit events"
  ON public.rate_limit_events
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DO $$
BEGIN
  IF to_regclass('public.lowest_prices_today') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_lowest_prices_valid_image_catalog
      ON public.lowest_prices_today (country_code, currency, discount_percent DESC, product_name, id)
      WHERE image_url IS NOT NULL AND image_url <> '' AND image_url LIKE 'https://%';
    CREATE INDEX IF NOT EXISTS idx_lowest_prices_provider_catalog
      ON public.lowest_prices_today (provider, country_code, currency, product_id);
  END IF;

  IF to_regclass('public.external_prices') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_external_prices_lookup
      ON public.external_prices (is_current, country_code, currency, canonical_product_id, store_id);
  END IF;

  IF to_regclass('public.prices') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS idx_prices_lookup
      ON public.prices (is_current, country_code, currency, product_id, store_id);
  END IF;
END $$;
