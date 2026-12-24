import { Suspense } from "react";
import type { Metadata } from "next";
import { currentLocale, getDict } from "@/lib/i18n/get-dictionary";
import { localizedPath } from "@/lib/i18n/pathnames";
import { CorporateShell } from "../../_components/corporate-shell";
import { IntroducerLoginForm } from "./introducer-login-form";

async function LoginForm({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const [locale, d, { error }] = await Promise.all([currentLocale(), getDict(), searchParams]);
  const t = d.introducerPortal;
  return (
    <IntroducerLoginForm
      locale={locale}
      emailLabel={t.email}
      emailPlaceholder={t.phEmail}
      passwordLabel={t.password}
      signInLabel={t.signIn}
      error={error ? t.loginError : undefined}
      corporateSwitch={t.corporateSwitch}
      corporateHref={localizedPath("/corporate-partner/login", locale)}
    />
  );
}

export default async function IntroducerLoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const t = (await getDict()).introducerPortal;
  return (
    <CorporateShell route="/introducer/login" eyebrow={t.eyebrow} heading={t.loginHeading} intro={t.loginIntro} centered>
      <Suspense fallback={null}>
        <LoginForm searchParams={searchParams} />
      </Suspense>
    </CorporateShell>
  );
}

export async function generateMetadata(): Promise<Metadata> {
  const d = await getDict();
  return { title: d.introducerPortal.metaTitle, robots: { index: false, follow: false } };
}
