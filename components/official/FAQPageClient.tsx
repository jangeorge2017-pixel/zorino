"use client";

import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import Card from "@/components/ui/Card";
import OfficialContactCta from "@/components/official/OfficialContactCta";
import OfficialPageHero from "@/components/official/OfficialPageHero";
import { PageLayout } from "@/components/pages";
import { FAQ_COPY } from "@/lib/content/company-pages";
import {
  ChevronDown,
  CreditCard,
  HelpCircle,
  RefreshCw,
  ShoppingBag,
  Truck,
  User,
} from "lucide-react";

const CATEGORY_ICONS: Record<string, typeof HelpCircle> = {
  general: HelpCircle,
  account: User,
  deals: ShoppingBag,
  payments: CreditCard,
  shipping: Truck,
  technical: RefreshCw,
};

export default function FAQPageClient() {
  const t = useTranslations("faq");
  const locale = useLocale() === "ar" ? "ar" : "en";
  const copy = FAQ_COPY[locale];
  const [openKey, setOpenKey] = useState<string | null>(null);

  const toggle = (key: string) => setOpenKey(openKey === key ? null : key);

  return (
    <PageLayout>
      <div className="zor-official max-w-4xl mx-auto">
        <OfficialPageHero
          title={t("title")}
          subtitle={t("subtitle")}
          badge={locale === "ar" ? "مركز المساعدة" : "Help Center"}
          centered
        />

        <nav className="zor-official-toc mb-8" aria-label={copy.categoriesAria}>
          {copy.categories.map((cat) => (
            <a key={cat.id} href={`#faq-${cat.id}`} className="zor-official-toc__link">
              {cat.title}
            </a>
          ))}
        </nav>

        {copy.categories.map((category) => {
          const Icon = CATEGORY_ICONS[category.id] ?? HelpCircle;
          return (
            <section key={category.id} id={`faq-${category.id}`} className="mb-10">
              <div className="flex items-center gap-3 mb-5">
                <div className="zor-official-section__icon">
                  <Icon size={20} />
                </div>
                <h2 className="text-xl font-bold text-slate-900 dark:text-white">{category.title}</h2>
              </div>
              <div className="space-y-3">
                {category.questions.map((faq, qIndex) => {
                  const key = `${category.id}-${qIndex}`;
                  const isOpen = openKey === key;
                  return (
                    <Card
                      key={key}
                      className={`zor-faq-item zor-official-section${isOpen ? " zor-faq-item--open" : ""}`}
                    >
                      <button
                        type="button"
                        onClick={() => toggle(key)}
                        className="w-full text-left flex items-center justify-between gap-4"
                        aria-expanded={isOpen}
                      >
                        <span className="font-semibold text-slate-900 dark:text-white">{faq.q}</span>
                        <ChevronDown
                          size={18}
                          className={`text-[var(--zor-text-muted)] shrink-0 transition-transform duration-300${isOpen ? " rotate-180" : ""}`}
                        />
                      </button>
                      <div className="zor-faq-item__answer">
                        <div className="zor-faq-item__answer-inner">
                          <p className="text-[var(--zor-text-soft)] pt-4 leading-relaxed">{faq.a}</p>
                        </div>
                      </div>
                    </Card>
                  );
                })}
              </div>
            </section>
          );
        })}

        <OfficialContactCta
          heading={locale === "ar" ? "ما زالت لديك أسئلة؟" : "Still have questions?"}
          description={
            locale === "ar"
              ? "فريق الدعم جاهز لمساعدتك في أي شيء غير مذكور هنا."
              : "Our support team is ready to help with anything not covered here."
          }
          contactLabel={locale === "ar" ? "تواصل معنا" : "Contact Us"}
          faqLabel={locale === "ar" ? "زيارة الأسئلة الشائعة" : "Visit FAQ"}
        />
      </div>
    </PageLayout>
  );
}
