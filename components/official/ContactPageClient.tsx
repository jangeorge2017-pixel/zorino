"use client";

import { Link } from "@/i18n/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import Button from "@/components/ui/Button";
import Card from "@/components/ui/Card";
import Input from "@/components/ui/Input";
import OfficialPageHero from "@/components/official/OfficialPageHero";
import { PageLayout } from "@/components/pages";
import { CONTACT_COPY } from "@/lib/content/company-pages";
import { getContactEmail } from "@/lib/site-url";
import { CheckCircle, HeadphonesIcon, Mail, MapPin, MessageSquare, Phone, Send } from "lucide-react";

const DEPARTMENT_ICONS = [MessageSquare, HeadphonesIcon, Send];

export default function ContactPageClient() {
  const t = useTranslations("contact");
  const locale = useLocale() === "ar" ? "ar" : "en";
  const copy = CONTACT_COPY[locale];
  const [formData, setFormData] = useState({ name: "", email: "", subject: "", message: "" });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    setIsSubmitting(false);
    setIsSubmitted(true);
    setTimeout(() => {
      setIsSubmitted(false);
      setFormData({ name: "", email: "", subject: "", message: "" });
    }, 3000);
  };

  const contactInfo = [
    {
      icon: Mail,
      label: copy.emailLabel,
      value: getContactEmail("support"),
      link: `mailto:${getContactEmail("support")}`,
    },
    { icon: Phone, label: copy.phoneLabel, value: "01201366598", link: "tel:+01201366598" },
    { icon: MapPin, label: copy.addressLabel, value: copy.address, link: null },
  ];

  const supportOptions = copy.departments.map((department, index) => ({
    ...department,
    icon: DEPARTMENT_ICONS[index],
    email: getContactEmail(
      index === 0 ? "info" : index === 1 ? "support" : "partnerships"
    ),
  }));

  return (
    <PageLayout>
      <div className="zor-official">
        <OfficialPageHero
          title={t("title")}
          subtitle={t("subtitle")}
          badge={locale === "ar" ? "الدعم" : "Support"}
          centered
        />

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 mb-10">
          <Card className="zor-official-section">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white mb-6">{copy.form.submit}</h2>
            {isSubmitted ? (
              <div className="text-center py-12 zor-official-section">
                <CheckCircle className="w-14 h-14 text-green-500 mx-auto mb-4" />
                <h3 className="text-lg font-semibold text-slate-900 dark:text-white mb-2">{t("messageSent")}</h3>
                <p className="text-[var(--zor-text-muted)]">{copy.form.responseTime}</p>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Input label={copy.form.name} value={formData.name} onChange={(e) => setFormData({ ...formData, name: e.target.value })} required />
                  <Input label={copy.form.email} type="email" value={formData.email} onChange={(e) => setFormData({ ...formData, email: e.target.value })} required />
                </div>
                <Input label={copy.form.subject} value={formData.subject} onChange={(e) => setFormData({ ...formData, subject: e.target.value })} required />
                <div className="zor-field">
                  <label className="zor-label" htmlFor="contact-message">{copy.form.message}</label>
                  <textarea
                    id="contact-message"
                    rows={5}
                    className="zor-input resize-none"
                    value={formData.message}
                    onChange={(e) => setFormData({ ...formData, message: e.target.value })}
                    required
                  />
                </div>
                <Button type="submit" className="w-full" disabled={isSubmitting}>
                  {isSubmitting ? copy.form.sending : copy.form.submit}
                </Button>
              </form>
            )}
          </Card>

          <div className="space-y-5">
            {contactInfo.map((item) => (
              <Card key={item.label} hover className="zor-official-section">
                <div className="flex items-center gap-4">
                  <div className="zor-official-section__icon">
                    <item.icon size={20} />
                  </div>
                  <div>
                    <p className="text-[var(--zor-text-muted)] text-sm">{item.label}</p>
                    {item.link ? (
                      <a href={item.link} className="text-slate-900 dark:text-white font-medium hover:text-[var(--zor-purple-light)] transition-colors">
                        {item.value}
                      </a>
                    ) : (
                      <p className="text-slate-900 dark:text-white font-medium">{item.value}</p>
                    )}
                  </div>
                </div>
              </Card>
            ))}

            <Card className="zor-official-cta">
              <h3 className="font-semibold text-slate-900 dark:text-white mb-4">{copy.departmentsTitle}</h3>
              <div className="space-y-4">
                {supportOptions.map((opt) => (
                  <div key={opt.title} className="flex gap-3">
                    <div className="zor-official-section__icon w-10 h-10 shrink-0">
                      <opt.icon size={18} />
                    </div>
                    <div>
                      <p className="text-slate-900 dark:text-white font-medium text-sm">{opt.title}</p>
                      <p className="text-[var(--zor-text-muted)] text-xs mb-1">{opt.description}</p>
                      <a href={`mailto:${opt.email}`} className="text-[var(--zor-purple-light)] text-sm hover:underline">
                        {opt.email}
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          </div>
        </div>

        <Card className="text-center zor-official-cta">
          <h2 className="zor-official-cta__title">{copy.faqTitle}</h2>
          <p className="zor-official-cta__text">{copy.faqDescription}</p>
          <Link href="/faq"><Button variant="outline">{copy.faqButton}</Button></Link>
        </Card>
      </div>
    </PageLayout>
  );
}
