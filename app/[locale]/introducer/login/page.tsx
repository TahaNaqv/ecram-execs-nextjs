import { Suspense } from "react";
import type { Metadata } from "next";
import { currentLocale, getDict } from "@/lib/i18n/get-dictionary";
import { CorporateShell } from "../../_components/corporate-shell";
import { IntroducerLoginForm } from "./introducer-login-form";

async function LoginForm({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const [locale, d, query] = await Promise.all([currentLocale(), getDict(), searchParams]);
  const t = d.introducerPortal;
  const error = typeof query?.error === "string" ? query.error : undefined;
  return (
    <IntroducerLoginForm
      locale={locale}
      emailLabel={t.email}
      emailPlaceholder={t.phEmail}
      passwordLabel={t.password}
      signInLabel={t.signIn}
      error={error ? t.loginError : undefined}
    />
  );
}

export default async function IntroducerLoginPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  await params;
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
