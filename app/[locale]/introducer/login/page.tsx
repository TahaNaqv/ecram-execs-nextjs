import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { loginIntroducer } from "@/app/introducer/actions";
import { currentLocale, getDict } from "@/lib/i18n/get-dictionary";
import { localizedPath } from "@/lib/i18n/pathnames";
import { SiteFooter, SiteHeader } from "../../_components/sections";

async function LoginForm({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const [locale, d, { error }] = await Promise.all([currentLocale(), getDict(), searchParams]);
  const t = d.introducerPortal;
  return (
    <div className="light-surface mx-auto flex w-full max-w-[460px] flex-col gap-4 bg-ink-50 p-5 text-ink-950 sm:p-6">
      <h1 className="m-0 font-serif text-[32px] font-normal">{t.loginHeading}</h1>
      <p className="m-0 text-[14px] text-ink-700">{t.loginIntro}</p>
      {error ? <p className="m-0 text-[14px] text-error">{t.loginError}</p> : null}
      <form action={loginIntroducer} className="flex flex-col gap-4">
        <input type="hidden" name="locale" value={locale} />
        <label className="flex flex-col gap-2 text-[11px] tracking-[0.16em] text-ink-600 uppercase">
          {t.email}
          <input name="email" type="email" required autoComplete="email" className="h-12 border border-ink-225 bg-white px-3 text-[15px] tracking-normal text-ink-950 normal-case" />
        </label>
        <label className="flex flex-col gap-2 text-[11px] tracking-[0.16em] text-ink-600 uppercase">
          {t.password}
          <input name="password" type="password" required autoComplete="current-password" className="h-12 border border-ink-225 bg-white px-3 text-[15px] tracking-normal text-ink-950 normal-case" />
        </label>
        <button className="min-h-12 bg-ink-950 px-6 text-[12px] font-semibold tracking-[0.18em] text-white uppercase">{t.signIn}</button>
      </form>
      <Link href={localizedPath("/corporate-partner/login", locale)} className="text-center text-[13px] text-ink-700 underline underline-offset-4">
        {t.corporateSwitch}
      </Link>
    </div>
  );
}

export default function IntroducerLoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  return (
    <div className="min-h-svh bg-ink-950 text-ink-150">
      <SiteHeader route="/introducer/login" />
      <main className="mx-auto flex max-w-[1280px] justify-center px-4 py-12 sm:px-6">
        <Suspense fallback={null}>
          <LoginForm searchParams={searchParams} />
        </Suspense>
      </main>
      <SiteFooter newsletter={false} />
    </div>
  );
}

export async function generateMetadata(): Promise<Metadata> {
  const d = await getDict();
  return { title: d.introducerPortal.metaTitle, robots: { index: false, follow: false } };
}
