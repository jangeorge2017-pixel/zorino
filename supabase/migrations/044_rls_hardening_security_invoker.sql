-- Harden public catalog reads without changing application behavior.
-- 1) Keep RLS enabled on the public catalog tables the app reads anon.
-- 2) Re-assert read-only SELECT policies for anon/authenticated.
-- 3) Make compatibility views respect the caller's RLS (security_invoker).

ALTER TABLE IF EXISTS public.lowest_prices_today ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.stores ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read lowest_prices_today" ON public.lowest_prices_today;
CREATE POLICY "Public read lowest_prices_today"
  ON public.lowest_prices_today
  FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "Public read stores" ON public.stores;
CREATE POLICY "Public read stores"
  ON public.stores
  FOR SELECT
  TO anon, authenticated
  USING (is_active = TRUE);

DO $$
BEGIN
  IF to_regclass('public.product_prices') IS NOT NULL THEN
    ALTER VIEW public.product_prices SET (security_invoker = true);
  END IF;

  IF to_regclass('public.providers') IS NOT NULL THEN
    ALTER VIEW public.providers SET (security_invoker = true);
  END IF;
END $$;

COMMENT ON TABLE public.lowest_prices_today IS
  'Cached lowest offer per product; public read-only, writes via service role only';
COMMENT ON TABLE public.stores IS
  'Marketplace/store registry; public read-only (active only)';
