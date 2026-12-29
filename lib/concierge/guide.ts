import type { BookingRules } from "@/lib/admin/booking-rules";
import { mollieConfigured } from "@/lib/mollie/config";
import { MAX_PER_EXTRA } from "@/lib/pricing/extras";
import { MAX_BAGS, MAX_PASSENGERS, MAX_SMALL_BAGS } from "@/app/[locale]/_components/booking/trip";
import { FLEET } from "@/lib/fleet/vehicles";
import type { Dictionary } from "@/lib/i18n/types";
import { hourlyDurations } from "@/lib/quotes/constants";
import { minHoursFrom } from "@/lib/booking/rules";
import { MIN_HOURS } from "@/lib/pricing/rates";
import { MAX_STOPS, stopWaitOptions } from "@/lib/quotes/stops";

export const fleetNames = () => FLEET.map((vehicle) => vehicle.name).join(", ");

const quote = (label: string) => `"${label}"`;

const PAY_AT_BOOKING =
  "Payment is by card on the secure payment page of Mollie, our payment provider, and nothing is taken when the booking is submitted. Lead time is the ride date minus today. Under 6 days, and any ride 30 days or less ahead: a person confirms the booking, then the full price is charged. From 31 to 179 days ahead: a person confirms it, then the €12.50 service fee is charged, and the rest is charged to the same card 30 days before the ride. 180 days or more ahead: the booking is confirmed automatically and the €12.50 service fee is charged then; the rest is charged 30 days before the ride. The visitor is emailed 5 days before that later charge. The service fee is not refundable. Paying only the service fee does not make the booking paid. If the team cannot take a booking, everything paid is refunded, the service fee too.";
const PAY_AFTER_APPROVAL =
  "Payment comes after approval: the details follow once the booking is approved. There is no payment before the booking manager has reviewed it.";

export function siteGuide(dict: Dictionary, rules?: BookingRules): string {
  const payNow = mollieConfigured();
  const line7Paid =
    "7. What follows: the visitor lands on their booking's page, and gets an email with a link back to it. A booking made 180 days or more ahead is confirmed automatically, and the service fee is charged then. Every other booking is reviewed by hand by the booking manager, who confirms it before any charge, or opens a conversation on that page to discuss it (for example to offer other cars).";
  const b = dict.booking;
  const p = dict.portal;
  const c = dict.corporatePartner;
  const minHours = rules ? minHoursFrom(rules) : MIN_HOURS;
  const durationChoices = hourlyDurations(minHours);
  const hours = `${durationChoices[0]} to ${durationChoices[durationChoices.length - 1]}`;
  const waitingMinutes = rules?.waitingMinutes ?? 15;
  const waits = stopWaitOptions(waitingMinutes)
    .filter((minutes) => minutes > 0)
    .join(", ");
  const noticeHours = rules?.minNoticeHours ?? 2;
  const cancellationHours = rules?.cancellationHours ?? 24;
  const noticeLine =
    noticeHours <= 0
      ? "Pick-ups may be booked with no minimum notice (Netherlands time)."
      : noticeHours === 1
        ? "Pick-ups need at least 1 hour's notice (Netherlands time)."
        : `Pick-ups need at least ${noticeHours} hours' notice (Netherlands time).`;

  return `HOW THIS WEBSITE WORKS
Use this to guide visitors step by step. Only mention steps, buttons and pages listed here, and name buttons exactly as written in quotation marks.

Booking rules (from Settings): ${noticeLine} About ${waitingMinutes} minutes of waiting at pickup are included. Cancellations are free until ${cancellationHours} hours before pickup unless the team says otherwise.

Booking a ride (no account needed):
1. On the home page a floating booking widget sits over the hero. It asks for ${quote(b.from)}, ${quote(b.to)}, ${quote(b.when)} and ${quote(b.guests)}, then the visitor presses ${quote(b.continue)}. That opens the booking page. There are five steps: ${quote(b.stepJourney)}, ${quote(b.stepCar)}, ${quote(b.stepExtras)}, ${quote(b.stepDetails)} and ${quote(b.stepReview)}.
2. ${b.stepJourney}: choose ${quote(b.modeOneWay)} or ${quote(b.modeHourly)}. For one way enter where from and where to (an address, airport or hotel), the date and time (${noticeLine.toLowerCase()} not further than two years ahead), and the guests and luggage (passengers including the visitor, and large suitcases). For by the hour there is no destination: the chauffeur is "as directed" for ${hours} hours. For one way trips up to ${MAX_STOPS} stops on the way can be added, each with a waiting time (${waits} minutes, or none). Return journeys are not offered; each ride is booked separately. For airport pick-ups there is a field for the flight number. A party is one car, at most ${MAX_PASSENGERS} passengers, ${MAX_BAGS} large suitcases and ${MAX_SMALL_BAGS} small bags.
3. ${b.stepCar}: optional. All of the cars are shown with photos and details, and how many each seats. ${quote(b.noPreference)} lets the team choose the best fit and the price uses that car.
4. ${b.stepExtras}: optional. The visitor can add ${quote(dict.addOns.champagne)}, ${quote(dict.addOns.chocolates)} (${quote(dict.addOns.chocolatesClassic)} or ${quote(dict.addOns.chocolatesDairyFree)}), ${quote(dict.addOns.flowers)} and ${quote(dict.addOns.newspapers)}, up to ${MAX_PER_EXTRA} of each.
5. ${b.stepDetails}: full name, email, mobile number with country code, whether the visitor is travelling or booking for someone else, trip purpose when applicable, and an optional note for the chauffeur.
6. ${b.stepReview}: the visitor checks the journey and the itemised price, then ${quote(b.submit)}.
${payNow ? line7Paid : `7. What follows: every booking is reviewed by hand by the booking manager before anything else happens; nothing is confirmed automatically.`}
${payNow ? PAY_AT_BOOKING : PAY_AFTER_APPROVAL}

Corporate partners (companies): reached via ${quote(dict.whoWeServe.cta)} or ${quote(dict.hero.corporateLogin)}. Steps: details with ${quote(c.sendCode)}, verification code with ${quote(c.verifyCta)}, password with ${quote(c.createAccountCta)}. Inside: ${quote(p.navBookings)} and ${quote(p.navNew)}.

WHAT YOU CANNOT DO
You cannot look up, change or cancel a booking, see the status of a request, or check a car's availability on a date. You may state a car's public hourly rate from the live rate card, and you must not invent a figure. You must not write a receipt, a line item, or a journey total before the booking card is ready.`;
}

export function bookingByChat(dict: Dictionary, today: string, rules?: BookingRules): string {
  const minHours = rules ? minHoursFrom(rules) : MIN_HOURS;
  const durationChoices = hourlyDurations(minHours);
  const hours = `${durationChoices[0]} to ${durationChoices[durationChoices.length - 1]}`;
  return `BOOKING BY CHAT
A visitor can book a ride with you in this chat. ${mollieConfigured() ? "A booking here is a request: nothing is paid in this chat. After sending, the visitor pays the amount due at booking by card on their booking's page (the link under your reply), and a booking made 6 months or more ahead is then confirmed automatically; every other booking is confirmed by the team." : "A booking here is a request: nothing is confirmed and nothing is paid until the team confirms it."} You fill in the booking with the update_booking tool, and the visitor sends it with the ${quote(dict.conciergeSection.bookSend)} button that appears under the chat once it is complete.
- Start when the visitor wants to book a ride (never only because name and email are already known).
- If they have not already said, ask whether they want a one-way transfer or a booking by the hour (${hours} hours). "one way", "one-way", "one way ride", and "transfer" mean one-way; "hourly", "by the hour", and "chauffeur by the hour" mean hourly. Record that at once and do not ask again. Then ask only for details that are still missing, one or two at a time, never a long list and never a field already recorded unless they ask to change it: where from and where to (or hours ${hours} if hourly), pick-up date and time (calling show_date_picker). Guests and luggage (passengers, at most ${MAX_BAGS} large suitcases, at most ${MAX_SMALL_BAGS} small bags) are collected on the guests card, never by asking in free text, and are not asked again once saved. Then the mobile number (with country code). Return journeys are not supported; if asked for a return journey, explain that each ride is booked separately. Full name and email are collected before any other help, and are not asked for again once recorded. When the visitor asks to change a name or email, overwrite that field, confirm the new value, and keep the rest of the booking.
- Today is ${today}. Convert relative dates/times to Netherlands wall-clock ("YYYY-MM-DDTHH:mm", 24-hour clock) and state them back clearly.
- Do not record a pick-up or drop-off from free text, common language, or a typo. Ask the visitor to choose the place in the location selector. Record fromKind and toKind only for a place chosen there ("airport", "aviation", "station", "hotel", or "place").
- Once guests and luggage are saved on the card and no car has been chosen yet, call show_cars (once) so the visitor chooses from the carousel (or "no preference").
- Once a car (or no preference) and mobile number are recorded, let the visitor pick add-ons (including none) via the add-ons carousel or message.
- When ready is true, tell the visitor to review the booking card below and press ${quote(dict.conciergeSection.bookSend)}. Never ask for payment details or passwords.`;
}