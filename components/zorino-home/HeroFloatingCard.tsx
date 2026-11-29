"use client";

import AssetImage from "@/components/AssetImage";
import { getHeroOrbitAnimationDelay } from "@/lib/hero/orbit";
import type { FloatingProductCard } from "@/lib/types/entities";

type HeroFloatingCardProps = {
  product: FloatingProductCard;
};

/** True when host equals the domain or is a strict subdomain of it. */
function isHostOrSubdomainOf(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/** Prefer the largest available CDN variant for orbit product art. */
function preferOrbitImageSrc(src: string): string {
  if (!src || src.startsWith("/")) return src;
  try {
    const url = new URL(src);
    const host = url.hostname.toLowerCase();
    if (host === "images.unsplash.com") {
      url.searchParams.set("w", "2000");
      url.searchParams.set("q", "95");
      url.searchParams.set("auto", "format");
      // fit=max keeps the full original framing (no CDN crop)
      url.searchParams.set("fit", "max");
      url.searchParams.delete("h");
      return url.toString();
    }
    if (
      isHostOrSubdomainOf(host, "media-amazon.com") ||
      isHostOrSubdomainOf(host, "ssl-images-amazon.com")
    ) {
      return src
        .replace(/_SL\d+_/g, "_SL2000_")
        .replace(/\._SS\d+_/, "._SS2000_")
        .replace(/_AC_UL\d+_/, "_AC_SL2000_")
        .replace(/_AC_UX\d+_/, "_AC_SL2000_");
    }
    if (isHostOrSubdomainOf(host, "alicdn.com") || isHostOrSubdomainOf(host, "aliexpress.com")) {
      // Prefer largest square variant; fall back to stripping size suffix for original
      const enlarged = src.replace(/_\d+x\d+\./, "_1200x1200.");
      if (enlarged !== src) return enlarged;
      return src.replace(/_\d+x\d+\./, ".");
    }
    if (isHostOrSubdomainOf(host, "nooncdn.com") || isHostOrSubdomainOf(host, "noon.com")) {
      return src.replace(/\/[a-z]?_?\d+x\d+\//i, "/").replace(/_\d+x\d+(\.\w+)/, "$1");
    }
    return src;
  } catch {
    return src;
  }
}

function getOrbitCardTitle(label?: string): string | null {
  if (!label) return null;
  const title = label.replace(/^View\s+/i, "").replace(/\s+from\s+.+$/i, "").trim();
  return title || null;
}

export default function HeroFloatingCard({ product }: HeroFloatingCardProps) {
  const delay = getHeroOrbitAnimationDelay(product.position);
  const className = `zh-orbit-card${product.href ? " zh-orbit-card--link" : ""}`;
  const style = { animationDelay: `${delay}s` };
  const title = getOrbitCardTitle(product.label);

  const content = (
    <>
      <div className="zh-orbit-card__media">
        <AssetImage
          src={preferOrbitImageSrc(product.imageSrc)}
          alt=""
          fill
          className="zh-orbit-card__img"
          sizes="(min-width: 1280px) 640px, (min-width: 768px) 400px, 224px"
          objectFit="cover"
          priority
        />
        {product.discount ? (
          <span className="zh-orbit-card__discount">{product.discount}</span>
        ) : null}
      </div>
      {title ? (
        <span className="zh-orbit-card__title" aria-hidden="true">
          <span className="zh-orbit-card__title-text">{title}</span>
        </span>
      ) : null}
      <div className="zh-orbit-card__prices">
        {product.price ? (
          <span className="zh-orbit-card__price">{product.price}</span>
        ) : null}
        {product.original ? (
          <span className="zh-orbit-card__was">{product.original}</span>
        ) : null}
      </div>
    </>
  );

  if (!product.href) {
    return (
      <article
        className={className}
        data-orbit-position={product.position}
        style={style}
      >
        {content}
      </article>
    );
  }

  return (
    <a
      href={product.href}
      className={className}
      data-orbit-position={product.position}
      style={style}
      aria-label={product.label || "View featured deal"}
      target={product.external ? "_blank" : undefined}
      rel={product.external ? "noopener noreferrer" : undefined}
    >
      {content}
    </a>
  );
}
