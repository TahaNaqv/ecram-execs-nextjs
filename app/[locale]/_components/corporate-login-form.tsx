"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { login } from "@/lib/corporate/account-actions";
import type { CorporateState } from "@/lib/corporate/state";
import type { Locale } from "@/lib/i18n/config";
import { Honeypot, Status, ghostClass, submitFullClass } from "@/app/[locale]/_components/corporate-ui";
import { control, Field } from "@/app/[locale]/_components/form-field";
import { EyeIcon, EyeOffIcon } from "@/app/(admin)/admin/_components/icons";
import { useLoginAutofillLock } from "./portal-login-guard";

export type LoginCopy = Record<
  "labelEmail" | "phEmail" | "labelPassword" | "loginCta" | "loggingIn" | "forgotLink" | "noAccount" | "signupLink" | "showPassword" | "hidePassword",
  string
> & { phPassword?: string };

export function LoginForm({
  locale,
  copy: t,
  forgotHref,
  signupHref,
  next,
}: {
  locale: Locale;
  copy: LoginCopy;
  forgotHref: string;
  signupHref: string;
  next?: string;
}) {
  const [state, action, pending] = useActionState<CorporateState, FormData>(login, { status: "idle" });
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [reveal, setReveal] = useState(false);
  const emailLock = useLoginAutofillLock();
  const passwordLock = useLoginAutofillLock();

  return (
    <div className="portal-login mx-auto flex w-full max-w-[460px] flex-col gap-8 font-sans">
      <form action={action} noValidate autoComplete="off" className="flex flex-col gap-6">
        <Field idPrefix="c" label={t.labelEmail} name="email" className="border border-ink-225">
          <input
            id="c-email"
            name="portal_email"
            type="email"
            required
            maxLength={200}
            autoComplete="new-password"
            placeholder={t.phEmail}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className={control}
            {...emailLock}
          />
        </Field>
        <div className="flex flex-col gap-3">
          <Field idPrefix="c" label={t.labelPassword} name="password" className="border border-ink-225">
            <div className="relative w-full">
              <input
                id="c-password"
                name="portal_secret"
                type={reveal ? "text" : "password"}
                required
                autoComplete="new-password"
                placeholder={t.phPassword ?? "••••••••"}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className={`${control} pr-11`}
                {...passwordLock}
              />
              <button
                type="button"
                onClick={() => setReveal((v) => !v)}
                aria-pressed={reveal}
                aria-controls="c-password"
                title={reveal ? t.hidePassword : t.showPassword}
                className="absolute right-3 top-1/2 -translate-y-1/2 flex cursor-pointer items-center justify-center border-none bg-transparent p-0 text-ink-500 hover:text-ink-900"
              >
                {reveal ? <EyeOffIcon /> : <EyeIcon />}
                <span className="sr-only">{reveal ? t.hidePassword : t.showPassword}</span>
              </button>
            </div>
          </Field>
          <Link href={forgotHref} className={`${ghostClass} self-end no-underline`}>
            {t.forgotLink}
          </Link>
        </div>
        <input type="hidden" name="locale" value={locale} />
        {next && <input type="hidden" name="next" value={next} />}
        <Honeypot />
        <button type="submit" disabled={pending} className={`${submitFullClass} box-border shrink-0 overflow-visible border border-solid border-[#1d4ed8] leading-normal`}>
          {pending ? t.loggingIn : t.loginCta}
        </button>
        <Status compact error={state.status === "error"}>{state.status === "error" ? state.message : undefined}</Status>
      </form>
      <p className="m-0 text-[14px] text-ink-700">
        {t.noAccount}{" "}
        <Link href={signupHref} className="text-ink-950 underline underline-offset-4">
          {t.signupLink}
        </Link>
      </p>
    </div>
  );
}

export default function LoginPage({ params }: { params: { locale: Locale } }) {
  return null;
}