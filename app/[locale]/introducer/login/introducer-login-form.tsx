"use client";

import Link from "next/link";
import { useState } from "react";
import { loginIntroducer } from "@/app/introducer/actions";
import { submitFullClass } from "../../_components/corporate-styles";
import { control, Field } from "../../_components/form-field";
import { useLoginAutofillLock } from "../../_components/portal-login-guard";

export function IntroducerLoginForm({
  locale,
  emailLabel,
  emailPlaceholder,
  passwordLabel,
  signInLabel,
  error,
  corporateSwitch,
  corporateHref,
}: {
  locale: string;
  emailLabel: string;
  emailPlaceholder: string;
  passwordLabel: string;
  signInLabel: string;
  error?: string;
  corporateSwitch: string;
  corporateHref: string;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const emailLock = useLoginAutofillLock();
  const passwordLock = useLoginAutofillLock();

  return (
    <div className="portal-login mx-auto flex w-full max-w-[460px] flex-col gap-4 font-sans">
      {error ? <p className="m-0 text-center font-sans text-[14px] text-error">{error}</p> : null}
      <form action={loginIntroducer} autoComplete="off" className="flex flex-col gap-6">
        <input type="hidden" name="locale" value={locale} />
        <Field idPrefix="i" label={emailLabel} name="email" className="border border-ink-225">
          <input
            id="i-email"
            name="portal_email"
            type="email"
            required
            autoComplete="new-password"
            placeholder={emailPlaceholder}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className={control}
            {...emailLock}
          />
        </Field>
        <Field idPrefix="i" label={passwordLabel} name="password" className="border border-ink-225">
          <input
            id="i-password"
            name="portal_secret"
            type="password"
            required
            autoComplete="new-password"
            placeholder="••••••••"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className={control}
            {...passwordLock}
          />
        </Field>
        <button className={`${submitFullClass} box-border`}>{signInLabel}</button>
      </form>
      <Link href={corporateHref} className="text-center font-sans text-[13px] text-ink-700 underline underline-offset-4">
        {corporateSwitch}
      </Link>
    </div>
  );
}
