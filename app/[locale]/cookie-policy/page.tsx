import { redirect } from "next/navigation";

export default async function CookiePolicyAliasPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  redirect(`/${locale}/cookies`);
}
