import { redirect } from "next/navigation";

const LEGAL_ALIASES: Record<string, string> = {
  privacy: "privacy",
  "privacy-policy": "privacy",
  terms: "terms",
  "terms-of-service": "terms",
  cookies: "cookies",
  "cookie-policy": "cookies",
  affiliate: "affiliate-disclosure",
  "affiliate-disclosure": "affiliate-disclosure",
  disclosure: "affiliate-disclosure",
  imprint: "imprint",
  dmca: "dmca",
  copyright: "dmca",
  accessibility: "accessibility",
  about: "about",
  contact: "contact",
  faq: "faq",
  blog: "blog",
};

export default async function LegalAliasPage({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}) {
  const { locale, slug } = await params;
  const target = LEGAL_ALIASES[slug] ?? "imprint";
  redirect(`/${locale}/${target}`);
}
