"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import Button from "@/components/ui/Button";
import Input from "@/components/ui/Input";
import { useAuth } from "@/lib/auth/auth-context";

export default function NotifyAvailabilityCard({ query, className = "" }: { query: string; className?: string }) {
  const t = useTranslations("compare");
  const locale = useLocale();
  const { user } = useAuth();
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<"idle" | "saving" | "ok" | "error">("idle");
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!email && user?.email) setEmail(user.email);
  }, [user?.email, email]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    const value = email.trim();
    if (!q) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      setStatus("error");
      setMessage(t("notifyAvailabilityInvalid"));
      return;
    }
    setStatus("saving");
    setMessage("");
    try {
      const res = await fetch("/api/product-alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: q, email: value, locale }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean } | null;
      if (!res.ok || data?.ok !== true) throw new Error("failed");
      setStatus("ok");
      setMessage(t("notifyAvailabilitySuccess"));
    } catch {
      setStatus("error");
      setMessage(t("notifyAvailabilityError"));
    }
  };

  if (!query.trim()) return null;

  return (
    <div className={`zor-notify-availability ${className}`.trim()}>
      <div className="zor-notify-availability__copy">
        <h3 className="zor-notify-availability__title">{t("notifyAvailabilityTitle")}</h3>
        <p className="zor-notify-availability__subtitle">{t("notifyAvailabilitySubtitle")}</p>
      </div>
      <form className="zor-notify-availability__form" onSubmit={onSubmit}>
        <Input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={t("notifyAvailabilityEmail")}
          aria-label={t("notifyAvailabilityEmail")}
          required
        />
        <Button type="submit" disabled={status === "saving"}>{status === "saving" ? "..." : t("notifyAvailabilityCta")}</Button>
      </form>
      {message ? <p className={`zor-notify-availability__message is-${status}`}>{message}</p> : null}
    </div>
  );
}
