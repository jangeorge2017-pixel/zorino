"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Bell,
  Crown,
  Heart,
  Search,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import IntlNavSelectors from "@/components/international/IntlNavSelectors";
import ThemeSwitcher from "@/components/ThemeSwitcher";
import { ZorinoLogo } from "@/components/ZorinoLogo";
import ZorinoHomeMobileMenu from "@/components/zorino-home/ZorinoHomeMobileMenu";
import ZorinoHomeNavLinks from "@/components/zorino-home/ZorinoHomeNavLinks";
import { useAuth } from "@/lib/auth/auth-context";
import "./nav.css";

/** Mobile portrait ONLY — landscape phones render the Tablet chrome. */
const MOBILE_MQ = "(max-width: 767px) and (orientation: portrait)";

export default function ZorinoHomeNav() {
  const t = useTranslations("common");
  const { user } = useAuth();
  const displayName = user
    ? user.name.split(" ")[0] || user.name
    : "User";
  const accountHref = user ? "/profile" : "/auth/login";

  const [isMobile, setIsMobile] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia(MOBILE_MQ);
    const sync = () => {
      setIsMobile(mq.matches);
      if (!mq.matches) setMenuOpen(false);
    };
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  const closeMenu = useCallback(() => setMenuOpen(false), []);

  return (
    <header className="zh-nav" data-sticky-chrome="primary">
      <div className="zh-nav__inner">
        <Link href="/" prefetch className="zh-nav__logo">
          {/* Desktop ~60px (~13% under prior 69); CSS token keeps lockup in sync */}
          <ZorinoLogo className="zh-nav__logo-lockup" displayHeight={61.6} />
        </Link>

        <ZorinoHomeNavLinks />

        {/*
          Cluster: display:contents on desktop/tablet →
          logo | links | utils | profile
          Mobile: flex group at the far end.
        */}
        <div className="zh-nav__cluster">
          <div className="zh-nav__utils">
            <div className="zh-nav__search-slot">
              <Link
                href="/search"
                prefetch
                className="zh-nav__icon-btn zh-nav__icon-btn--square zh-nav__icon-btn--search"
                aria-label={t("search")}
              >
                <Search size={20} strokeWidth={2} />
              </Link>
            </div>

            <div className="zh-nav__actions">
              <span className="zh-nav__desktop-theme">
                <ThemeSwitcher />
              </span>
              <span className="zh-nav__desktop-intl">
                <IntlNavSelectors />
              </span>
              <Link
                href="/wishlist"
                prefetch
                className="zh-nav__icon-btn zh-nav__wishlist zh-nav__icon-btn--wishlist"
              >
                <Heart size={20} strokeWidth={2} aria-hidden />
                <span className="zh-nav__wishlist-label">{t("wishlist")}</span>
              </Link>
              <Link
                href="/notifications"
                prefetch
                className="zh-nav__icon-btn zh-nav__icon-btn--square zh-nav__icon-btn--notify"
                aria-label={t("notifications")}
              >
                <Bell size={20} strokeWidth={2} aria-hidden />
              </Link>
            </div>
          </div>

          {isMobile ? (
            <button
              type="button"
              className="zh-nav__profile zh-nav__profile--menu"
              aria-label={t("menu")}
              aria-haspopup="dialog"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((value) => !value)}
            >
              <span className="zh-nav__avatar">
                <span className="zh-nav__avatar-ring" aria-hidden />
                <img
                  src={user?.avatar || "https://i.pravatar.cc/80"}
                  alt=""
                  width={36}
                  height={36}
                />
              </span>
            </button>
          ) : (
            <Link
              href={accountHref}
              className="zh-nav__profile"
              aria-label={user ? t("profile") : t("signIn")}
            >
              <span className="zh-nav__avatar">
                <span className="zh-nav__avatar-ring" aria-hidden />
                <img
                  src={user?.avatar || "https://i.pravatar.cc/80"}
                  alt=""
                  width={36}
                  height={36}
                />
              </span>
              <div className="zh-nav__profile-copy">
                <strong>
                  {t("hiUser", { name: displayName })}
                </strong>
                <span className="zh-nav__premium">
                  {t("premium")}
                  <Crown size={11} aria-hidden />
                </span>
              </div>
            </Link>
          )}
        </div>
      </div>

      <ZorinoHomeMobileMenu
        open={menuOpen}
        onClose={closeMenu}
        accountHref={accountHref}
        displayName={displayName}
      />
    </header>
  );
}
