import Link from "next/link";
import { Suspense } from "react";
import { currentLocale, getDict } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { localizedPath } from "@/lib/i18n/pathnames";
import { PASSWORD_MIN } from "@/lib/corporate/validation";
import { setupCorporatePassword } from "@/lib/corporate/setup-actions";
import { CorporateShell, PanelSkeleton, corporateMetadata } from "../../_components/corporate-shell";
import { submitFullClass } from "../../_components/corporate-styles";

async function SetupForm({ searchParams }: { searchParams: Promise<{ token?: string; error?: string }> }) {
  const [locale, d, { token, error }] = await Promise.all([currentLocale(), getDict(), searchParams]);
  const t = d.corporatePartner;
  const message = error === "expired" ? t.setupExpired : error ? t.setupInvalid : "";
  return (
    <div className="mx-auto flex w-full max-w-[460px] flex-col gap-4">
      {message ? <p className="m-0 text-[14px] text-error">{message}</p> : null}
      <form action={setupCorporatePassword} className="flex flex-col gap-4">
        <input type="hidden" name="locale" value={locale} />
        <input type="hidden" name="token" value={token ?? ""} />
        <label className="flex flex-col gap-1 text-[14px] text-ink-800">
          {t.labelNewPassword}
          <input name="password" type="password" minLength={PASSWORD_MIN} required autoComplete="new-password" className="h-12 border border-ink-225 bg-white px-3 text-ink-950" />
        </label>
        <label className="flex flex-col gap-1 text-[14px] text-ink-800">
          {t.labelConfirmPassword}
          <input name="confirm" type="password" minLength={PASSWORD_MIN} required autoComplete="new-password" className="h-12 border border-ink-225 bg-white px-3 text-ink-950" />
        </label>
        <button className={submitFullClass}>{t.setupCta}</button>
      </form>
      <Link href={localizedPath("/corporate-partner/login", locale)} className="text-[14px] text-ink-950 underline underline-offset-4">
        {t.backToLogin}
      </Link>
    </div>
  );
}

export default async function SetupPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string; error?: string }> }) {
  const t = (await getDict()).corporatePartner;
  return (
    <CorporateShell route="/corporate-partner/setup-password" heading={t.setupHeading} intro={interpolate(t.setupIntro, { min: PASSWORD_MIN })} centered>
      <Suspense fallback={<PanelSkeleton />}>
        <SetupForm searchParams={searchParams} />
      </Suspense>
    </CorporateShell>
  );
}

export async function generateMetadata() {
  const t = (await getDict()).corporatePartner;
  return corporateMetadata("/corporate-partner/setup-password", t.setupMetaTitle, t.metaDescription, false);
}
