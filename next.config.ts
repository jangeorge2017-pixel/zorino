import type { NextConfig } from "next";
import path from "node:path";
import createNextIntlPlugin from "next-intl/plugin";
import { PRODUCT_IMAGE_REMOTE_PATTERNS } from "./lib/images/product-image";

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "X-XSS-Protection", value: "1; mode=block" },
];

const cspValue = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://static.cloudflareinsights.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "img-src 'self' data: https:",
  "font-src 'self' data: https://fonts.gstatic.com",
  "connect-src 'self' https://static.cloudflareinsights.com https://*.cloudflareinsights.com",
  "media-src 'self'",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

securityHeaders.push({ key: "Content-Security-Policy", value: cspValue });

const isProduction = process.env.NODE_ENV === "production";

// Sandbox marketplace image hosts (e.g. eBay Sandbox) are only encountered when
// running locally against sandbox credentials. They are never served in
// production, so we only whitelist them outside of production builds.
const devOnlyImagePatterns = isProduction
  ? []
  : [
      { protocol: "http" as const, hostname: "**.ebay.com", pathname: "/**" },
      { protocol: "https" as const, hostname: "**.ebay.com", pathname: "/**" },
    ];

const nextConfig: NextConfig = {
  output: "standalone",
  productionBrowserSourceMaps: false,
  cacheMaxMemorySize: 16 * 1024 * 1024,
  typescript: {
    ignoreBuildErrors: true,
  },
  experimental: {
    cpus: 1,
    workerThreads: false,
  },
  serverExternalPackages: ["playwright", "playwright-core"],
  outputFileTracingExcludes: {
    "/*": ["./node_modules/playwright/**/*", "./node_modules/playwright-core/**/*", "./scripts/**/*"],
    "/api/*": [
      "./node_modules/playwright/**/*",
      "./node_modules/playwright-core/**/*",
      "./lib/sync/scraper/**/*",
      "./scripts/**/*",
    ],
  },
  turbopack: {
    // Pin Turbopack root so dev resolves `next` from this app, not a nested lockfile/root.
    root: path.resolve(__dirname),
  },
  images: {
    unoptimized: true,
    remotePatterns: [
      ...PRODUCT_IMAGE_REMOTE_PATTERNS,
      ...devOnlyImagePatterns,
      // OAuth avatar providers
      { protocol: "https" as const, hostname: "lh3.googleusercontent.com", pathname: "/**" },
      { protocol: "https" as const, hostname: "platform-lookaside.fbsbx.com", pathname: "/**" },
      { protocol: "https" as const, hostname: "graph.facebook.com", pathname: "/**" },
      { protocol: "https" as const, hostname: "secure.gravatar.com", pathname: "/**" },
      { protocol: "https" as const, hostname: "gravatar.com", pathname: "/**" },
    ],
    formats: ["image/avif", "image/webp"],
    qualities: [75, 85, 92],
  },
  poweredByHeader: false,
  compress: true,
  async headers() {
    const headers = [...securityHeaders];
    if (isProduction) {
      headers.push({
        key: "Strict-Transport-Security",
        value: "max-age=31536000; includeSubDomains; preload",
      });
    }
    return [
      {
        source: "/(.*)",
        headers,
      },
    ];
  },
};

export default withNextIntl(nextConfig);
