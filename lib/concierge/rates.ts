import { bookableFleet, liveRateOverrides } from "@/lib/fleet/catalog";
import type { Locale } from "@/lib/i18n/config";
import { MIN_HOURS, customerHourly, displayHourly, extraKmRate, formatCents, kmPerHour, type DayKind, type RateOverrides } from "@/lib/pricing/rates";

const DAYS: DayKind[] = ["weekday", "saturday", "sunday"];

const dayWord = (day: DayKind, locale: Locale) =>
  locale === "nl"
    ? day === "weekday"
      ? "een weekdag"
      : day === "saturday"
        ? "zaterdag"
        : "zondag"
    : day === "weekday"
      ? "a weekday"
      : day === "saturday"
        ? "Saturday"
        : "Sunday";

const floorHours = (minHours?: number) =>
  Number.isFinite(minHours) && (minHours as number) >= 1 ? Math.ceil(minHours as number) : MIN_HOURS;

export const asksAboutPrice = (message: string) =>
  /\b(price|prices|rate|rates|cost|costs|how much|hourly|per hour|tariff|fare|prijs|prijzen|tarief|tarieven|kost|kosten|per uur)\b/i.test(message);

export const asksAboutBookingRules = (message: string) =>
  /\b(min(imum)?\s*(hours?|hrs?|booking|duration|notice|lead)|booking\s*hours?|timing|notice|lead\s*time|how\s*early|how\s*far\s*ahead|waiting\s*time|cancellation|cancel\s*(policy|free)|minimale?\s*(uren|uur|boeking|duur|aanzegtermijn)|boekingsuren|aanzegtermijn|wachttijd|annulerings?)\b/i.test(
    message,
  );

export async function publicRateCard(locale: Locale, minHours = MIN_HOURS, overrides?: RateOverrides): Promise<string> {
  const activeOverrides = overrides ?? (await liveRateOverrides());
  const fleet = await bookableFleet();
  const minimum = locale === "nl" ? `Minimaal ${floorHours(minHours)} uur.` : `Minimum ${floorHours(minHours)} hours.`;
  return fleet.map((car) => {
    const parts = DAYS.flatMap((day) => {
      const rate = car.rates?.[day] ?? displayHourly(car.key, "public", day, activeOverrides);
      if (rate === null) return [];
      const per = locale === "nl" ? "per uur op" : "per hour on";
      return [`${formatCents(rate, locale)} ${per} ${dayWord(day, locale)}`];
    });
    const inclusive = customerHourly(car.key, "public", "weekday") != null;
    const km = car.includedKmPerHour ?? kmPerHour(car.key, activeOverrides);
    const corpKm = formatCents(car.corporateRatePerKm ?? extraKmRate("corporate", car.key, activeOverrides), locale);
    const pubKm = formatCents(car.publicRatePerKm ?? extraKmRate("public", car.key, activeOverrides), locale);
    const allowance =
      inclusive && km != null
        ? locale === "nl"
          ? ` ${km} km inbegrepen per uur. Extra kilometers: zakelijk ${corpKm}/km, particulier ${pubKm}/km.`
          : ` ${km} km included per hour. Extra kilometres: corporate ${corpKm}/km, public ${pubKm}/km.`
        : "";
    const included = inclusive ? (locale === "nl" ? " Inclusief 9% btw." : " Including 9% VAT.") : "";
    return `${car.name}: ${parts.join(", ")}. ${minimum}${included}${allowance}`;
  }).join("\n");
}

export async function namedCarRateReply(
  message: string,
  locale: Locale,
  minHours = MIN_HOURS,
  overrides?: RateOverrides,
): Promise<string | null> {
  if (!asksAboutPrice(message)) return null;
  const text = message.toLowerCase();
  const fleet = await bookableFleet();
  const car = fleet.find((offer) => text.includes(offer.name.toLowerCase()) || text.includes(offer.key.replaceAll("_", " ")));
  if (!car) return null;
  const activeOverrides = overrides ?? (await liveRateOverrides());
  const euro = (day: DayKind) => {
    const rate = car.rates?.[day] ?? displayHourly(car.key, "public", day, activeOverrides);
    return rate === null ? "" : formatCents(rate, locale);
  };
  const inclusive = customerHourly(car.key, "public", "weekday") != null;
  const km = car.includedKmPerHour ?? kmPerHour(car.key, activeOverrides);
  const corpKm = formatCents(car.corporateRatePerKm ?? extraKmRate("corporate", car.key, activeOverrides), locale);
  const pubKm = formatCents(car.publicRatePerKm ?? extraKmRate("public", car.key, activeOverrides), locale);
  const floor = floorHours(minHours);
  const allowance =
    inclusive && km != null
      ? locale === "nl"
        ? ` ${km} km inbegrepen per uur. Extra kilometers: zakelijk ${corpKm}/km, particulier ${pubKm}/km.`
        : ` ${km} km included per hour. Extra kilometres: corporate ${corpKm}/km, public ${pubKm}/km.`
      : "";
  if (locale === "nl") {
    const vat = inclusive
      ? "De uurtarieven zijn inclusief 9% btw."
      : "Het totaal van een rit komt van dit tarief; 9% btw en de servicefee komen erbij.";
    return `${car.name}: ${euro("weekday")} per uur op een weekdag, ${euro("saturday")} op zaterdag en ${euro("sunday")} op zondag. Minimaal ${floor} uur. ${vat}${allowance}`;
  }
  const vat = inclusive
    ? "These hourly rates include 9% VAT."
    : "A journey total uses this rate card; 9% BTW / VAT and the service fee are added.";
  return `${car.name}: ${euro("weekday")} per hour on a weekday, ${euro("saturday")} on Saturday and ${euro("sunday")} on Sunday. The minimum is ${floor} hours. ${vat}${allowance}`;
}

export function bookingRulesReply(
  message: string,
  locale: Locale,
  rules: { minHours: number; minNoticeHours: number; waitingMinutes: number; cancellationHours: number },
): string | null {
  if (!asksAboutBookingRules(message)) return null;
  const minHours = floorHours(rules.minHours);
  const notice = Math.max(0, rules.minNoticeHours);
  const waiting = Math.max(0, rules.waitingMinutes);
  const cancel = Math.max(0, rules.cancellationHours);
  const text = message.toLowerCase();

  const aboutHours = /\b(min(imum)?\s*(hours?|hrs?|booking|duration)|minimale?\s*(uren|uur|boeking|duur)|how long|duur)\b/i.test(text);
  const aboutNotice = /\b(notice|lead\s*time|how\s*early|how\s*far\s*ahead|aanzegtermijn)\b/i.test(text);
  const aboutWaiting = /\b(waiting|wachttijd)\b/i.test(text);
  const aboutCancel = /\b(cancel|cancellation|annuler)/i.test(text);

  if (locale === "nl") {
    if (aboutHours) return `De minimale boekingsduur is ${minHours} uur.`;
    if (aboutNotice) {
      return notice <= 0
        ? "U kunt zonder minimale aanzegtermijn boeken (Nederlandse tijd)."
        : notice === 1
          ? "Ophalingen vragen minstens 1 uur aanzegtermijn (Nederlandse tijd)."
          : `Ophalingen vragen minstens ${notice} uur aanzegtermijn (Nederlandse tijd).`;
    }
    if (aboutWaiting) return `Ongeveer ${waiting} minuten wachttijd bij ophaling zijn inbegrepen.`;
    if (aboutCancel) return `Annuleren is gratis tot ${cancel} uur voor ophaling, tenzij het team anders aangeeft.`;
    return `Minimaal ${minHours} uur per boeking. Ophalingen vragen minstens ${notice} uur aanzegtermijn. Ongeveer ${waiting} minuten wachttijd zijn inbegrepen. Annuleren is gratis tot ${cancel} uur van tevoren.`;
  }

  if (aboutHours) return `The minimum booking duration is ${minHours} hours.`;
  if (aboutNotice) {
    return notice <= 0
      ? "Pick-ups may be booked with no minimum notice (Netherlands time)."
      : notice === 1
        ? "Pick-ups need at least 1 hour's notice (Netherlands time)."
        : `Pick-ups need at least ${notice} hours' notice (Netherlands time).`;
  }
  if (aboutWaiting) return `About ${waiting} minutes of waiting at pick-up are included.`;
  if (aboutCancel) return `Cancellations are free until ${cancel} hours before pick-up unless the team says otherwise.`;
  return `Minimum booking duration is ${minHours} hours. Pick-ups need at least ${notice} hours' notice. About ${waiting} minutes of waiting are included. Cancellations are free until ${cancel} hours before pick-up.`;
}