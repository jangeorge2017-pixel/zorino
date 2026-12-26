import { NextResponse } from "next/server";
import { resolveStoreLogoSrc } from "@/lib/assets";
import { getStoresForPage } from "@/lib/data/homepage";
import { cachedWebResponse } from "@/lib/utils/web-response-cache";

export const dynamic = "force-dynamic";

export async function GET() {
  const body = await cachedWebResponse("api:stores", async () => {
    const stores = await getStoresForPage();
    const payload = stores.map((store) => ({
      id: store.id,
      name: store.name,
      slug: store.slug,
      logo: store.logoUrl || resolveStoreLogoSrc(store.slug),
      badge: store.logoInitial || store.name.slice(0, 2).toUpperCase(),
      website: store.website,
      integrationType: store.integrationType,
      supportedRegions: store.supportedRegions,
      supportedCurrencies: store.supportedCurrencies,
      isActive: store.isActive,
    }));
    return { stores: payload, total: payload.length };
  });

  const response = NextResponse.json(body);
  response.headers.set("Cache-Control", "public, s-maxage=300, stale-while-revalidate=600");
  return response;
}
