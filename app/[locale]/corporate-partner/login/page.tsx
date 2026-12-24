import { Suspense } from "react";
import Link from "next/link";
import { currentLocale, getDict } from "@/lib/i18n/get-dictionary";
import { localizedPath } from "@/lib/i18n/pathnames";
import { LoginForm } from "../../_components/corporate-login-form";
import { CorporateShell, SignedInNotice, corporateMetadata } from "../../_components/corporate-shell";

/** The form, with the page the visitor came from (read from the address, so it sits behind <Suspense>). */
async function Form({ searchParams }: Pick<PageProps<"/[locale]/corporate-partner/login">, "searchParams">) {
  const [locale, d, { next, setup }] = await Promise.all([currentLocale(), getDict(), searchParams]);

  return (
    <div className="mx-auto flex w-full max-w-[460px] flex-col gap-4">
      {/* Shows the signed-in notice if a session exists, but always displays the form below it */}
      <Suspense fallback={null}>
        <SignedInNotice />
      </Suspense>
      {setup === "success" ? <p className="m-0 text-center text-[14px] text-ink-700">{d.corporatePartner.setupSuccess}</p> : null}
      <LoginForm
        locale={locale}
        copy={d.corporatePartner}
        forgotHref={localizedPath("/corporate-partner/forgot-password", locale)}
        next={typeof next === "string" ? next : undefined}
      />
      <Link href={localizedPath("/introducer/login", locale)} className="text-center text-[13px] text-ink-700 underline underline-offset-4">
        {d.corporatePartner.introducerSwitch}
      </Link>
    </div>
  );
}

export default async function LoginPage({ searchParams }: PageProps<"/[locale]/corporate-partner/login">) {
  const t = (await getDict()).corporatePartner;
  return (
    <CorporateShell route="/corporate-partner/login" heading={t.loginHeading} intro={t.loginIntro}>
      <Suspense fallback={null}>
        <Form searchParams={searchParams} />
      </Suspense>
    </CorporateShell>
  );
}

export async function generateMetadata() {
  const t = (await getDict()).corporatePartner;
  return corporateMetadata("/corporate-partner/login", t.loginMetaTitle, t.metaDescription, false);
}