"use client";

import { Link } from "@/i18n/navigation";
import { useLocale, useTranslations } from "next-intl";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import OfficialContactCta from "@/components/official/OfficialContactCta";
import OfficialPageHero from "@/components/official/OfficialPageHero";
import { PageLayout } from "@/components/pages";
import { ABOUT_COPY } from "@/lib/content/company-pages";
import { Award, Eye, Globe, Heart, Shield, Target, Users, Zap } from "lucide-react";

const VALUE_ICONS = [Target, Eye, Heart];
const STAT_ICONS = [Globe, Zap, Shield, Heart];
const FEATURE_ICONS = [Shield, Zap, Globe, Users, Award, Heart];

export default function AboutPageClient() {
  const t = useTranslations("about");
  const locale = useLocale() === "ar" ? "ar" : "en";
  const copy = ABOUT_COPY[locale];

  return (
    <PageLayout>
      <div className="zor-official">
        <OfficialPageHero
          title={t("title")}
          subtitle={t("subtitle")}
          badge={copy.badge}
          centered
        />

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5 mb-8">
          {copy.values.map((value, index) => {
            const Icon = VALUE_ICONS[index];
            return (
              <Card key={value.title} hover className="zor-official-section text-center">
                <div className="zor-official-section__icon mx-auto mb-4">
                  <Icon size={22} />
                </div>
                <h3 className="zor-official-section__title">{value.title}</h3>
                <p className="zor-official-section__body text-sm">{value.description}</p>
              </Card>
            );
          })}
        </div>

        <div className="zor-official-stat-grid">
          {copy.stats.map((stat, index) => {
            const Icon = STAT_ICONS[index];
            return (
              <div key={stat.label} className="zor-official-stat">
                <div className="zor-official-section__icon mx-auto mb-3 w-10 h-10">
                  <Icon size={18} />
                </div>
                <div className="zor-official-stat__value">{stat.value}</div>
                <div className="zor-official-stat__label">{stat.label}</div>
              </div>
            );
          })}
        </div>

        <Card className="mb-8 zor-official-cta border-purple-500/30">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-8 items-center">
            <div>
              <h2 className="text-2xl font-bold text-slate-900 dark:text-white mb-4">{t("story")}</h2>
              {copy.story.map((paragraph) => (
                <p key={paragraph} className="text-[var(--zor-text-soft)] leading-relaxed mb-4">
                  {paragraph}
                </p>
              ))}
            </div>
            <div className="text-8xl text-center" aria-hidden>🚀</div>
          </div>
        </Card>

        <h2 className="text-2xl font-bold text-slate-900 dark:text-white mb-6 text-center">{t("team")}</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 mb-10">
          {copy.team.map((member) => (
            <Card key={member.name} hover className="text-center zor-official-section">
              <div className="text-5xl mb-3" aria-hidden>👨‍💼</div>
              <h3 className="font-semibold text-slate-900 dark:text-white">{member.name}</h3>
              <p className="text-[var(--zor-purple-light)] text-sm mb-2">{member.role}</p>
              <p className="text-[var(--zor-text-muted)] text-sm">{member.bio}</p>
            </Card>
          ))}
        </div>

        <h2 className="text-2xl font-bold text-slate-900 dark:text-white mb-6 text-center">{copy.whyTitle}</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 mb-10">
          {copy.features.map((feature, index) => {
            const Icon = FEATURE_ICONS[index];
            return (
              <Card key={feature.title} hover className="zor-official-section">
                <div className="flex gap-4">
                  <div className="zor-official-section__icon">
                    <Icon size={20} />
                  </div>
                  <div>
                    <h3 className="font-semibold text-slate-900 dark:text-white mb-1">{feature.title}</h3>
                    <p className="text-[var(--zor-text-muted)] text-sm">{feature.description}</p>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>

        <Card className="text-center mb-8 bg-gradient-to-r from-purple-600/80 to-indigo-600/80 border-0">
          <h2 className="text-2xl font-bold text-slate-900 dark:text-white mb-3">{copy.ctaTitle}</h2>
          <p className="text-slate-900 dark:text-white/85 mb-6 max-w-xl mx-auto">
            {copy.ctaDescription}
          </p>
          <div className="flex flex-wrap gap-3 justify-center">
            <Link href="/deals"><Button className="bg-white text-purple-700 hover:bg-gray-100">{copy.browseDeals}</Button></Link>
            <Link href="/auth/register"><Button variant="outline" className="border-slate-300 text-slate-900 hover:bg-slate-100 dark:border-white dark:text-white dark:hover:bg-white/10">{copy.signUp}</Button></Link>
          </div>
        </Card>

        <OfficialContactCta
          heading={copy.contactHeading}
          description={copy.contactDescription}
          contactLabel={locale === "ar" ? "تواصل معنا" : "Contact Us"}
          faqLabel={locale === "ar" ? "زيارة الأسئلة الشائعة" : "Visit FAQ"}
          showContactLink
        />
      </div>
    </PageLayout>
  );
}
