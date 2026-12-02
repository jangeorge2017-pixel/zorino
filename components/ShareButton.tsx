"use client";

import { useCallback } from "react";
import { useLocale } from "next-intl";
import { Share2 } from "lucide-react";
import { getPathname } from "@/i18n/navigation";

type ShareButtonProps = {
  productId: string;
  productName: string;
};

export default function ShareButton({ productId, productName }: ShareButtonProps) {
  const locale = useLocale();

  const handleShare = useCallback(
    async (event: React.MouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.stopPropagation();
      const pathname = getPathname({
        href: `/product/${encodeURIComponent(productId)}`,
        locale,
      });
      const url = new URL(pathname, window.location.origin).toString();

      try {
        if (navigator.share) {
          await navigator.share({ title: productName, url });
          return;
        }
        await navigator.clipboard.writeText(url);
      } catch {
        /* user cancelled or clipboard blocked */
      }
    },
    [locale, productId, productName],
  );

  return (
    <button
      type="button"
      className="product-share-btn"
      aria-label={`Share ${productName}`}
      onClick={handleShare}
    >
      <Share2 size={15} />
    </button>
  );
}
