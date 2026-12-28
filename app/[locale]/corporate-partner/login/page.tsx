import { Suspense } from "react";
import { currentLocale, getDict } from "@/lib/i18n/get-dictionary";
import { localizedPath } from "@/lib/i18n/pathnames";
import { rethrowControlFlow } from "@/lib/errors/report";
import { LoginForm } from "../../_components/corporate-login-form";
import { ClearCorporateDrafts } from "../../_components/clear-corporate-drafts";
import { CorporateShell, SignedInNotice, corporateMetadata } from "../../_components/corporate-shell";

type LoginQuery = { next?: string | string[]; setup?: string | string[] };

/** The form, with the page the visitor came from (read from the address, so it sits behind <Suspense>). */
async function Form({ searchParams }: { searchParams: Promise<LoginQuery> }) {
  let next: string | undefined;
  let setup: string | undefined;
  try {
    const query = (await searchParams) ?? {};
    next = typeof query.next === "string" ? query.next : undefined;
    setup = typeof query.setup === "string" ? query.setup : undefined;
  } catch (err) {
    rethrowControlFlow(err);
    console.error("[corporate] login query failed", err);
  }
  const [locale, d] = await Promise.all([currentLocale(), getDict()]);

  return (
    <div className="mx-auto flex w-full max-w-[460px] flex-col gap-4">
      {/* A stale or unreadable session is ignored here, so the sign-in form still renders. */}
      <Suspense fallback={null}>
        <SignedInNotice />
      </Suspense>
      {setup === "success" ? <p className="m-0 text-center text-[14px] text-ink-700">{d.corporatePartner.setupSuccess}</p> : null}
      <LoginForm
        locale={locale}
        copy={d.corporatePartner}
        forgotHref={localizedPath("/corporate-partner/forgot-password", locale)}
        next={next}
      />
    </div>
  );
}

export default async function LoginPage({ params, searchParams }: PageProps<"/[locale]/corporate-partner/login">) {
  await params;
  const t = (await getDict()).corporatePartner;
  return (
    <CorporateShell route="/corporate-partner/login" heading={t.loginHeading} intro={t.loginIntro}>
      <ClearCorporateDrafts />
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
