import { Suspense } from "react";
import type { Metadata } from "next";
import { setupIntroducerPassword } from "@/app/introducer/actions";
import { currentLocale, getDict } from "@/lib/i18n/get-dictionary";
import { SiteFooter, SiteHeader } from "../../_components/sections";

async function SetupForm({ searchParams }: { searchParams: Promise<{ token?: string; error?: string }> }) {
  const [locale, d, { token, error }] = await Promise.all([currentLocale(), getDict(), searchParams]);
  const t = d.introducerPortal;
  const message = error === "expired" ? t.setupExpired : error ? t.setupInvalid : "";
  return (
    <div className="light-surface mx-auto flex w-full max-w-[460px] flex-col gap-4 bg-ink-50 p-5 text-ink-950 sm:p-6">
      <h1 className="m-0 font-serif text-[32px] font-normal">{t.setupHeading}</h1>
      <p className="m-0 text-[14px] text-ink-700">{t.setupIntro}</p>
      {message ? <p className="m-0 text-[14px] text-error">{message}</p> : null}
      <form action={setupIntroducerPassword} className="flex flex-col gap-4">
        <input type="hidden" name="locale" value={locale} />
        <input type="hidden" name="token" value={token ?? ""} />
        <label className="flex flex-col gap-2 text-[11px] tracking-[0.16em] text-ink-600 uppercase">
          {t.password}
          <input name="password" type="password" minLength={12} required autoComplete="new-password" className="h-12 border border-ink-225 bg-white px-3 text-[15px] tracking-normal text-ink-950 normal-case" />
        </label>
        <label className="flex flex-col gap-2 text-[11px] tracking-[0.16em] text-ink-600 uppercase">
          {t.confirmPassword}
          <input name="confirm" type="password" minLength={12} required autoComplete="new-password" className="h-12 border border-ink-225 bg-white px-3 text-[15px] tracking-normal text-ink-950 normal-case" />
        </label>
        <button className="min-h-12 bg-ink-950 px-6 text-[12px] font-semibold tracking-[0.18em] text-white uppercase">{t.savePassword}</button>
      </form>
    </div>
  );
}

export default function IntroducerSetupPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string; error?: string }> }) {
  return (
    <div className="min-h-svh bg-ink-950 text-ink-150">
      <SiteHeader route="/introducer/setup-password" />
      <main className="mx-auto flex max-w-[1280px] justify-center px-4 py-12 sm:px-6">
        <Suspense fallback={null}>
          <SetupForm searchParams={searchParams} />
        </Suspense>
      </main>
      <SiteFooter newsletter={false} />
    </div>
  );
}

export async function generateMetadata(): Promise<Metadata> {
  const d = await getDict();
  return { title: d.introducerPortal.setupHeading, robots: { index: false, follow: false } };
}
