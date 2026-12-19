import Image from "next/image";
import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { bookingRules, leadMinutesFrom, leadTooSoonMessage, minHoursFrom } from "@/lib/admin/booking-rules";
import { closeProtectionRateOverrides } from "@/lib/admin/close-protection-rates";
import { readAddonOffers } from "@/lib/addons/offers";
import { bookableFleet, liveRateOverrides, trailerOffer } from "@/lib/fleet/catalog";
import { mollieConfigured } from "@/lib/mollie/config";
import { PUBLIC_LOCALES, type Locale } from "@/lib/i18n/config";
import { currentLocale, getDict, type Dictionary } from "@/lib/i18n/get-dictionary";
import { localizedPath, unprefixedPath } from "@/lib/i18n/pathnames";
import { PublicBooking } from "../_components/booking/public-booking";
import { LanguageSwitcher } from "../_components/language-switcher";
import { SiteFooter } from "../_components/sections";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await currentLocale();
  const d = await getDict();
  return {
    title: d.booking.pageTitle,
    description: d.booking.pageDescription,
    alternates: {
      canonical: localizedPath("/book", locale),
      languages: { ...Object.fromEntries(PUBLIC_LOCALES.map((l) => [l, localizedPath("/book", l)])), "x-default": unprefixedPath("/book") },
    },
  };
}

/** The fleet comes from the database, so it renders with the flow, behind the shell's Suspense boundary. */
async function BookingOffer({ locale, d }: { locale: Locale; d: Dictionary }) {
  // Read when the page is asked for, not when it is built: online payment is switched on by the server's settings
  await connection();
  const [vehicles, rules, rateOverrides, closeProtectionRates, trailer, addonOffers] = await Promise.all([
    bookableFleet(),
    bookingRules(),
    liveRateOverrides(),
    closeProtectionRateOverrides(),
    trailerOffer(),
    readAddonOffers(),
  ]);
  const leadMinutes = leadMinutesFrom(rules);
  const leadError = leadTooSoonMessage(rules, d.forms);
  return (
    <PublicBooking
      locale={locale}
      copy={d.booking}
      addOns={d.addOns}
      dateTimeCopy={d.dateTimePicker}
      messages={d.forms}
      fleetDict={d.fleetSection}
      vehicleAdvise={d.quoteForm.vehicleAdvise}
      vehicles={vehicles}
      trailerBookable={trailer.available}
      addonOffers={addonOffers}
      rateOverrides={rateOverrides}
      closeProtectionRates={closeProtectionRates}
      bookPath={localizedPath("/book", locale)}
      privacyHref={localizedPath("/privacy", locale)}
      homeHref={localizedPath("/", locale)}
      payOnline={mollieConfigured()}
      leadMinutes={leadMinutes}
      leadError={leadError}
      waitingMinutes={rules.waitingMinutes}
      cancellationHours={rules.cancellationHours}
      minHours={minHoursFrom(rules)}
    />
  );
}

/**
 * The booking flow after the hero's bar: choose a car, then who is travelling, then send. The trip comes in the query
 * string, so the page's shell is static and the flow renders once the URL is known.
 */
export default async function BookPage() {
  const [locale, d] = await Promise.all([currentLocale(), getDict()]);
  return (
    <div className="min-h-svh bg-ink-950 font-sans leading-[1.6] text-ink-150">
      <a className="skip-link" href="#main">
        {d.common.skipToContent}
      </a>
      <header className="sticky top-0 z-40 border-b border-ink-850 bg-ink-950/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1280px] items-center justify-between gap-4 px-4 py-4 sm:px-6 md:px-8 md:py-[18px] 2xl:max-w-[1440px]">
          <a href={localizedPath("/", locale)} className="chrome inline-flex items-center gap-2 font-display text-[15px] tracking-[0.2em] whitespace-nowrap no-underline md:gap-3 md:text-[22px] md:tracking-[0.32em]">
            <Image className="h-10 w-10 md:h-12 md:w-12" src="/assets/logo-mark.png" alt="" width={48} height={48} />
            <span>ECRAM EXECS</span>
          </a>
          <LanguageSwitcher route="/book" />
        </div>
      </header>
      <main id="main" className="light-surface bg-ink-50 text-ink-950">
        <div className="mx-auto flex max-w-[1280px] flex-col gap-6 px-4 pt-8 pb-16 sm:px-6 md:px-8 md:pt-10 2xl:max-w-[1440px]">
          <Suspense fallback={<div className="min-h-[60svh]" aria-busy="true" />}>
            <BookingOffer locale={locale} d={d} />
          </Suspense>
        </div>
      </main>
      <SiteFooter newsletter={false} />
    </div>
  );
}
