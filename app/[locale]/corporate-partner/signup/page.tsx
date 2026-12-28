import { redirect } from "next/navigation";
import { currentLocale } from "@/lib/i18n/get-dictionary";
import { localizedPath } from "@/lib/i18n/pathnames";

/** Public corporate self-signup is closed. Onboarding is admin-created and invite-only. */
export default async function SignupPage() {
  const locale = await currentLocale();
  redirect(localizedPath("/corporate-partner/login", locale));
}
