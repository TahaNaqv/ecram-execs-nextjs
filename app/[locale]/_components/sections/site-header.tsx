import Image from "next/image";
import { LanguageSwitcher } from "../language-switcher";
import { currentLocale, getDict } from "@/lib/i18n/get-dictionary";
import { localizedPath, type AppRoute } from "@/lib/i18n/pathnames";

/** Section anchors live on the home page; off-home routes point there. */
export async function SiteHeader({ route = "/" }: { route?: AppRoute } = {}) {
  const [d, locale] = await Promise.all([getDict(), currentLocale()]);
  const home = localizedPath("/", locale);
  const section = (hash: string) => (route === "/" ? hash : `${home}${hash}`);
  return (
    <header className="sticky top-0 z-40 border-b border-ink-850 bg-ink-950/95 backdrop-blur-md">
      <div className="site-header-bar mx-auto my-0 flex max-w-[1280px] flex-wrap items-center justify-between gap-2 px-4 py-4 sm:px-6 md:px-8 min-[1280px]:flex-nowrap xl:py-[22px] 2xl:max-w-[1440px]">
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
        {/* Seven links since the fleet page (22 Nov 2026). Desktop starts at 1280px: below that the seven links, Partner Login, and the reservation button cannot share one row, including at this theme's lg (1001px) and xl (1101px). */}
        <nav className="primary-nav flex flex-nowrap items-center gap-2 whitespace-nowrap text-[13px] tracking-[0.02em] min-[1440px]:gap-4 2xl:gap-6 2xl:text-[14px]" id="primary-nav" aria-label={d.nav.primaryLabel}>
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
          <div className="partner-login-drawer">
            <a className="navlink" href={localizedPath("/corporate-partner/login", locale)}>
              {d.nav.corporatePortal}
            </a>
            <a className="navlink" href={localizedPath("/introducer/login", locale)}>
              {d.nav.introducerPortal}
            </a>
          </div>
        </nav>
        <div className="nav-end flex shrink-0 flex-nowrap items-center gap-2 min-[1440px]:gap-4 xl:gap-6">
          <div className="nav-actions flex shrink-0 items-center">
            <a className="nav-reserve box-border inline-flex h-9 shrink-0 items-center whitespace-nowrap border border-white/80 px-3 py-2 text-xs tracking-[0.14em] text-white uppercase no-underline transition hover:bg-white hover:text-[#0A1638] min-[1440px]:px-4 min-[1440px]:tracking-[0.18em]" href={section("#enquire")}>
              {d.common.requestQuote}
            </a>
          </div>
          <span className="nav-action-divider hidden h-5 w-px bg-white/15 min-[1280px]:block" aria-hidden="true" />
          <div className="nav-lang flex items-center gap-3 shrink-0">
            <details className="partner-login">
              <summary className="box-border inline-flex h-9 cursor-pointer list-none items-center gap-1.5 whitespace-nowrap border border-white/25 bg-white/[0.03] px-3 py-2 text-xs tracking-[0.14em] text-slate-200 uppercase transition hover:border-white/50 hover:text-white min-[1440px]:px-4 min-[1440px]:tracking-[0.18em]">
                {d.nav.partnerLogin}
                <svg className="h-3.5 w-3.5 opacity-75" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </summary>
              <div className="partner-login-menu right-0 mt-2 w-56 origin-top-right border border-white/15 bg-[#0A1638] shadow-xl">
                <a href={localizedPath("/corporate-partner/login", locale)}>{d.nav.corporatePortal}</a>
                <a href={localizedPath("/introducer/login", locale)}>{d.nav.introducerPortal}</a>
              </div>
            </details>
            <LanguageSwitcher route={route} />
          </div>
        </div>
      </div>
    </header>
  );
}