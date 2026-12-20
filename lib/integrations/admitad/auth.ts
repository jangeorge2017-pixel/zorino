/**
 * Admitad Publisher API OAuth 2.0 authentication.
 *
 * Uses client-credentials grant via POST body params (Admitad requires
 * client_id + client_secret in the request body, not Basic auth header).
 * Token is cached in memory and auto-refreshed before expiry.
 *
 * Credentials are read from environment variables (Vercel Production
 * is the authoritative source) with DB integration_settings fallback
 * via getIntegrationCredential().
 */

import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });

import { getIntegrationCredential } from "@/lib/integration/credentials";
import { fetchBounded } from "@/lib/utils/bounded-fetch";

const TOKEN_URL = "https://api.admitad.com/token/";

const REQUIRED_SCOPES = [
  "advcampaigns",
  "advcampaigns_for_website",
  "websites",
  "deeplink_generator",
  "coupons",
  "coupons_for_website",
].join(" ");

type TokenResponse = {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token: string;
  scope: string;
};

let cachedToken: { accessToken: string; expiresAt: number } | null = null;

function getCredentials(): { clientId: string; clientSecret: string } | null {
  const clientId =
    process.env.ADMITAD_CLIENT_ID?.trim() ||
    getIntegrationCredential("ADMITAD_CLIENT_ID")?.trim() ||
    undefined;
  const clientSecret =
    process.env.ADMITAD_CLIENT_SECRET?.trim() ||
    getIntegrationCredential("ADMITAD_CLIENT_SECRET")?.trim() ||
    undefined;
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

/**
 * Obtain a fresh access_token via client-credentials grant.
 * Admitad auth flow may vary by account/version; try multiple methods.
 */
export async function obtainAccessToken(): Promise<string> {
  const creds = getCredentials();
  if (!creds) throw new Error("ADMITAD_CLIENT_ID / ADMITAD_CLIENT_SECRET not set");

  let basic = "";
  try {
    if (typeof Buffer !== "undefined") {
      basic = Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString("base64");
    } else if (typeof btoa !== "undefined") {
      basic = btoa(`${creds.clientId}:${creds.clientSecret}`);
    }
  } catch {}

  const attempts: Array<{
    name: string;
    headers: Record<string, string>;
    body: string;
  }> = [
    basic
      ? {
          name: "basic+scope",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Authorization: `Basic ${basic}`,
          },
          body: new URLSearchParams({
            grant_type: "client_credentials",
            scope: REQUIRED_SCOPES,
          }).toString(),
        }
      : null,
    basic
      ? {
          name: "basic",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Authorization: `Basic ${basic}`,
          },
          body: new URLSearchParams({
            grant_type: "client_credentials",
          }).toString(),
        }
      : null,
    {
      name: "body+scope",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        scope: REQUIRED_SCOPES,
      }).toString(),
    },
    {
      name: "body-noscope",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
      }).toString(),
    },
  ].filter(Boolean) as Array<{
    name: string;
    headers: Record<string, string>;
    body: string;
  }>;

  let lastErr = "";
  for (const attempt of attempts) {
    try {
      const resp = await fetchBounded(TOKEN_URL, {
        method: "POST",
        headers: attempt.headers,
        body: attempt.body,
        signal: AbortSignal.timeout(15_000),
      });

      if (!resp.ok) {
        const text = await resp.text().catch(() => "");
        lastErr = `(${attempt.name}) HTTP ${resp.status} - ${text}`;
        continue;
      }

      const data: TokenResponse = await resp.json();
      const expiresAt = Date.now() + (data.expires_in - 60) * 1000;
      cachedToken = { accessToken: data.access_token, expiresAt };

      console.log(
        `[admitad-auth] obtained access_token via ${attempt.name}, expires in ${data.expires_in}s, scope: ${data.scope}`,
      );
      return data.access_token;
    } catch (err) {
      lastErr = `(${attempt.name}) ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  throw new Error(`Admitad token request failed: ${lastErr}`);
}

/**
 * Get a valid access_token, using the cache if still fresh.
 */
export async function getAccessToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAt) {
    return cachedToken.accessToken;
  }
  return obtainAccessToken();
}

/**
 * Invalidate cached token (call on 401 responses).
 */
export function invalidateToken(): void {
  cachedToken = null;
}
