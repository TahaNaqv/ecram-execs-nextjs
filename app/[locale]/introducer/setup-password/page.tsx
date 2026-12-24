import { Suspense } from "react";
import type { Metadata } from "next";
import { setupIntroducerPassword } from "@/app/introducer/actions";
import { currentLocale, getDict } from "@/lib/i18n/get-dictionary";
import { CorporateShell } from "../../_components/corporate-shell";
import { submitFullClass } from "../../_components/corporate-styles";
import { control, Field } from "../../_components/form-field";

async function SetupForm({ searchParams }: { searchParams: Promise<{ token?: string; error?: string }> }) {
  const [locale, d, { token, error }] = await Promise.all([currentLocale(), getDict(), searchParams]);
  const t = d.introducerPortal;
  const message = error === "expired" ? t.setupExpired : error ? t.setupInvalid : "";
  return (
    <div className="mx-auto flex w-full max-w-[460px] flex-col gap-4 font-sans">
      {message ? <p className="m-0 text-center text-[14px] text-error">{message}</p> : null}
      <form action={setupIntroducerPassword} className="flex flex-col gap-6">
        <input type="hidden" name="locale" value={locale} />
        <input type="hidden" name="token" value={token ?? ""} />
        <Field idPrefix="i" label={t.password} name="password" className="border border-ink-225">
          <input id="i-password" name="password" type="password" minLength={12} required autoComplete="new-password" placeholder="••••••••" className={control} />
        </Field>
        <Field idPrefix="i" label={t.confirmPassword} name="confirm" className="border border-ink-225">
          <input id="i-confirm" name="confirm" type="password" minLength={12} required autoComplete="new-password" placeholder="••••••••" className={control} />
        </Field>
        <button className={`${submitFullClass} box-border`}>{t.savePassword}</button>
      </form>
    </div>
  );
}

export default async function IntroducerSetupPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string; error?: string }> }) {
  const t = (await getDict()).introducerPortal;
  return (
    <CorporateShell route="/introducer/setup-password" eyebrow={t.eyebrow} heading={t.setupHeading} intro={t.setupIntro} centered>
      <Suspense fallback={null}>
        <SetupForm searchParams={searchParams} />
      </Suspense>
    </CorporateShell>
  );
}

export async function generateMetadata(): Promise<Metadata> {
  const d = await getDict();
  return { title: d.introducerPortal.setupHeading, robots: { index: false, follow: false } };
}
