import { redirect } from "next/navigation";

export default async function DisclosureAliasPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  redirect(`/${locale}/affiliate-disclosure`);
}
