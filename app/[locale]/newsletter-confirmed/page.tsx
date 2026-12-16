import Image from "next/image";
import type { Metadata } from "next";
import Link from "next/link";
import { LanguageSwitcher } from "../_components/language-switcher";
import { SiteFooter } from "../_components/sections";
import { currentLocale, getDict } from "@/lib/i18n/get-dictionary";
import { localizedPath } from "@/lib/i18n/pathnames";

export default async function NewsletterConfirmedPage() {
  const [locale, dict] = await Promise.all([currentLocale(), getDict()]);
  const t = dict.newsletterConfirmed;

  return (
    <div className="min-h-svh bg-ink-950 font-sans leading-[1.7] text-ink-150">
      <header className="sticky top-0 z-40 border-b border-ink-850 bg-ink-950/95 backdrop-blur-md">
        <div className="mx-auto max-w-[820px] px-4 py-4 sm:px-6 md:px-8 md:py-[22px]">
          <div className="flex items-center justify-between gap-4">
            <Link href={localizedPath("/", locale)} className="inline-flex items-center gap-3 whitespace-nowrap chrome font-display text-[20px] tracking-[0.32em] no-underline">
              <Image className="h-10 w-10" src="/assets/logo-mark.png" alt="" width={48} height={48} />
              ECRAM EXECS
            </Link>
            <LanguageSwitcher route="/newsletter-confirmed" />
          </div>
        </div>
      </header>
      <main id="main" className="mx-auto flex max-w-[820px] flex-col gap-6 px-4 pt-16 pb-20 sm:px-6 md:px-8 md:pt-24">
        <span className="font-display text-[12px] tracking-[0.42em] text-ink-450">{t.eyebrow}</span>
        <h1 className="m-0 max-w-[16em] font-serif text-[clamp(36px,6vw,56px)] leading-[1.08] font-light text-white">{t.heading}</h1>
        <p className="m-0 max-w-[46ch] text-[16px] leading-7 font-light text-ink-250">{t.body}</p>
        <Link href={localizedPath("/", locale)} className="mt-4 text-[12px] tracking-[0.24em] uppercase">
          {t.back}
        </Link>
      </main>
      <SiteFooter newsletter={false} />
    </div>
  );
}

export async function generateMetadata(): Promise<Metadata> {
  const d = await getDict();
  return {
    title: d.newsletterConfirmed.metaTitle,
    description: d.newsletterConfirmed.metaDescription,
    robots: { index: false, follow: false },
  };
}
