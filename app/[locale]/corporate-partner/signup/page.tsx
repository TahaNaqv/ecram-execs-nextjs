import { redirect } from "next/navigation";
import { currentLocale } from "@/lib/i18n/get-dictionary";
import { localizedPath } from "@/lib/i18n/pathnames";

/** Public corporate self-registration is closed. Invited users set a password from the emailed setup link. */
export default async function SignupPage() {
  redirect(localizedPath("/corporate-partner/login", await currentLocale()));
}
