"use client";

import { useEffect } from "react";
import { useTranslations } from "next-intl";
import { PageErrorState, PageLayout } from "@/components/pages";

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations("common");

  useEffect(() => {
    console.error("[locale-error]", {
      message: error?.message,
      digest: error?.digest,
      stack: error?.stack,
    });
  }, [error]);

  const technicalCode = error?.digest
    ? `Error code: ${error.digest}`
    : error?.message
      ? `Error: ${error.message.slice(0, 80)}`
      : undefined;

  return (
    <PageLayout>
      <PageErrorState
        title={t("somethingWentWrong")}
        description={t("pageLoadFailed")}
        onRetry={reset}
        technicalCode={technicalCode}
      />
    </PageLayout>
  );
}
