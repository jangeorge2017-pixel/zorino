"use client";

import Card from "@/components/ui/Card";
import OfficialContactCta from "@/components/official/OfficialContactCta";
import OfficialPageHero from "@/components/official/OfficialPageHero";
import { PageLayout } from "@/components/pages";
import {
  getLegalDocumentCopy,
  type LegalPageSlug,
} from "@/lib/content/official-pages";

type LegalDocumentClientProps = {
  slug: LegalPageSlug;
  locale: string;
};

const UI_COPY = {
  en: {
    questionsHeading: "Questions?",
    contactLabel: "Contact Us",
    faqLabel: "Visit FAQ",
  },
  ar: {
    questionsHeading: "لديك أسئلة؟",
    contactLabel: "تواصل معنا",
    faqLabel: "زيارة الأسئلة الشائعة",
  },
};

function sectionId(index: number) {
  return `section-${index + 1}`;
}

export default function LegalDocumentClient({ slug, locale }: LegalDocumentClientProps) {
  const isArabic = locale === "ar";
  const ui = isArabic ? UI_COPY.ar : UI_COPY.en;
  const {
    title,
    subtitle,
    badge,
    tocLabel,
    lastUpdatedLabel,
    ctaDescription,
    content,
  } = getLegalDocumentCopy(slug, locale);
  const { intro, sections, footerNote, contactEmail, contactHeading } = content;

  return (
    <PageLayout>
      <div className="zor-official max-w-4xl mx-auto">
        <OfficialPageHero
          title={title}
          subtitle={subtitle}
          badge={badge}
          lastUpdated
          lastUpdatedLabel={lastUpdatedLabel}
        />

        <nav className="zor-official-toc" aria-label={tocLabel}>
          {sections.map((section, index) => (
            <a
              key={section.title}
              href={`#${sectionId(index)}`}
              className="zor-official-toc__link"
            >
              {section.title}
            </a>
          ))}
        </nav>

        <Card className="zor-official-intro">
          <p className="text-[var(--zor-text-soft)] leading-relaxed text-[15px]">{intro}</p>
        </Card>

        <div className="space-y-5">
          {sections.map((section, index) => {
            const Icon = section.icon;
            return (
              <div key={section.title} id={sectionId(index)}>
                <Card className="zor-official-section">
                  <div className="flex items-start gap-4">
                    <div className="zor-official-section__icon" aria-hidden>
                      <Icon size={22} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <h2 className="zor-official-section__title">{section.title}</h2>
                      <div className="zor-official-section__body">
                        {section.paragraphs.map((p) => (
                          <p key={p}>{p}</p>
                        ))}
                        {section.bullets?.length ? (
                          <ul className="zor-official-section__list list-disc">
                            {section.bullets.map((item) => (
                              <li key={item}>{item}</li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </Card>
              </div>
            );
          })}
        </div>

        {footerNote ? (
          <Card className="mt-6">
            <p className="text-[var(--zor-text-soft)] text-sm leading-relaxed">{footerNote}</p>
          </Card>
        ) : null}

        <OfficialContactCta
          heading={contactHeading ?? ui.questionsHeading}
          description={ctaDescription}
          email={contactEmail}
          contactLabel={ui.contactLabel}
          faqLabel={ui.faqLabel}
        />
      </div>
    </PageLayout>
  );
}
