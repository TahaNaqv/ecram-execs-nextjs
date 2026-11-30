import Image from "next/image";
import { LanguageSwitcher } from "../language-switcher";
import { currentLocale, getDict } from "@/lib/i18n/get-dictionary";
import { localizedPath } from "@/lib/i18n/pathnames";

/** Section anchors live on the home page; off-home routes point there. */
export async function SiteHeader({ route = "/" }: { route?: "/" | "/fleet" } = {}) {
  const [d, locale] = await Promise.all([getDict(), currentLocale()]);
  const home = localizedPath("/", locale);
  const section = (hash: string) => (route === "/" ? hash : `${home}${hash}`);
  return (
    <header className="sticky top-0 z-40 border-b border-ink-850 bg-ink-950/95 backdrop-blur-md">
      <div className="mx-auto my-0 flex max-w-[1280px] flex-wrap items-center justify-between gap-2 px-4 py-4 sm:px-6 md:px-8 lg:gap-3 xl:gap-5 xl:py-[22px] 2xl:max-w-[1440px]">
        <input className="nav-toggle" type="checkbox" id="nav-toggle" aria-label={d.nav.menu} aria-controls="primary-nav" />
        {" "}
        <a className="gap-3 no-underline flex items-center shrink-0" href={home}>
          <Image className="h-10 w-10 md:h-12 md:w-12" src="/assets/logo-mark.png" alt="" width={48} height={48} sizes="48px" priority />
          <span className="gap-[2px] flex flex-col">
          <span className="chrome font-display text-[18px] font-medium tracking-[0.26em] max-[400px]:text-[15px] max-[400px]:tracking-[0.14em] max-[350px]:text-[13px] max-[350px]:tracking-[0.08em] md:text-[22px] md:tracking-[0.32em]">
            ECRAM EXECS
          </span>
          {" "}
          <span className="hidden text-ink-450 font-display text-[9px] tracking-[0.42em] 2xl:block">
            {d.nav.tagline}
          </span>
          </span>
        </a>
        <label className="nav-burger" htmlFor="nav-toggle" aria-label={d.nav.openMenu}>
          <span></span>
          <span></span>
          <span></span>
        </label>
        {/* Seven links since the fleet page (22 Nov 2026), Fleet first: the 13px size and the 20px gap run up to 2xl so the bar and the button still fit on one row at 1280px (about 18px to spare in English); from 1800px (2xl) the gap opens to 32px */}
        <nav className="primary-nav gap-3 lg:gap-3.5 xl:gap-5 2xl:gap-8 flex flex-wrap text-[13px] 2xl:text-[14px] tracking-[0.02em] shrink" id="primary-nav" aria-label={d.nav.primaryLabel}>
          {/* First in the bar, and the one link that leaves the page: the fleet has its own page (22 Nov 2026) */}
          <a className="navlink" href={localizedPath("/fleet", locale)}>
            {d.nav.fleet}
          </a>
          <a className="navlink" href={section("#corporate")}>
            {d.nav.corporate}
          </a>
          <a className="navlink" href={section("#experience")}>
            {d.nav.experience}
          </a>
          <a className="navlink" href={section("#netherlands")}>
            {d.nav.destinations}
          </a>
          <a className="navlink" href={section("#services")}>
            {d.nav.services}
          </a>
          <a className="navlink" href={section("#protection")}>
            {d.nav.protection}
          </a>
          <a className="navlink" href={section("#concierge")}>
            {d.nav.concierge}
          </a>
        </nav>
        <div className="nav-lang flex items-center shrink-0">
          <LanguageSwitcher route={route} />
        </div>
        <div className="nav-actions gap-5 items-center flex shrink-0">
          <a className="py-0 px-3 lg:px-[14px] xl:px-[18px] border border-ink-250 no-underline items-center text-white inline-flex text-[10px] lg:text-[10.5px] xl:text-[11px] tracking-[0.18em] xl:tracking-[0.22em] min-h-[38px] xl:min-h-[42px] uppercase" href={section("#enquire")}>
            {d.common.requestQuote}
          </a>
        </div>
      </div>
    </header>
  );
}