import { MAX_BAGS, MAX_PASSENGERS, MAX_SMALL_BAGS } from "@/app/[locale]/_components/booking/trip";
import { CLOSE_PROTECTION_TIER_KEYS } from "@/lib/pricing/close-protection";
import { CHAT_EXTRA_KEYS, CHOCOLATE_OPTIONS, MAX_PER_EXTRA } from "@/lib/pricing/extras";
import { PLACE_KINDS } from "@/lib/places/types";
import { hourlyDurations } from "@/lib/quotes/constants";
import { MAX_STOPS, MAX_STOP_WAIT, stopWaitOptions } from "@/lib/quotes/stops";

const TOOL_HOURLY_DURATIONS = [...new Set([...hourlyDurations(1), ...hourlyDurations(2), ...hourlyDurations(4)])].sort((a, b) => a - b);

const TOOL_STOP_WAITS = [
  ...new Set([0, 5, 10, 15, 20, 25, ...stopWaitOptions(15), ...stopWaitOptions(20), ...stopWaitOptions(30), MAX_STOP_WAIT]),
].sort((a, b) => a - b);

const text = (description: string) => ({ type: ["string", "null"], description });
const whole = (description: string) => ({ type: ["integer", "null"], description });

export const BOOKING_TOOL = {
  name: "update_booking",
  description:
    "Record or change details of the visitor's booking draft. Send only the fields the visitor has just given or changed, " +
    "exactly as they said them; send null to clear a field. Never guess a value the visitor has not given. " +
    "The answer lists what is still missing and what is wrong.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      mode: {
        type: ["string", "null"],
        enum: ["oneway", "hourly", null],
        description:
          '"oneway" when they say one way, one-way, one way ride, or transfer (from A to B, optionally with stops). "hourly" when they say hourly, by the hour, or chauffeur by the hour. Record it as soon as they say so, and do not ask again.',
      },
      from: text("Do not record a pick-up from free text or a typo. The visitor must choose it in the location selector."),
      to: text("Do not record a destination from free text or a typo. The visitor must choose it in the location selector."),
      fromKind: {
        type: ["string", "null"],
        enum: [...PLACE_KINDS, null],
        description: '"airport" when the pick-up is an airport, "aviation" for private aviation, else station, hotel or place',
      },
      toKind: {
        type: ["string", "null"],
        enum: [...PLACE_KINDS, null],
        description: "The same for the destination",
      },
      stops: {
        type: ["array", "null"],
        maxItems: MAX_STOPS,
        description: "Stops on the way for a one-way trip, in order, each with the minutes the chauffeur waits there. The whole list is replaced each time it is sent.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["place"],
          properties: { place: { type: "string" }, wait: { type: "integer", enum: TOOL_STOP_WAITS } },
        },
      },
      hours: { type: ["integer", "null"], enum: [...TOOL_HOURLY_DURATIONS, null], description: "Hours booked, for an hourly booking" },
      at: text('Pick-up date and time as "YYYY-MM-DDTHH:mm", 24-hour clock, Netherlands time'),
      ret: text("Not supported; do not set a return trip"),
      passengers: whole(`Number of passengers including the visitor (1 to ${MAX_PASSENGERS})`),
      bags: whole(`Number of large bags or suitcases (0 to ${MAX_BAGS}). Checked against the chosen car's boot.`),
      small: whole(`Number of small bags, hand luggage or backpacks (0 to ${MAX_SMALL_BAGS}). These ride in the cabin and are not checked against the boot.`),
      flight: text('Flight number for an airport pick-up, for example "KL 1002"'),
      vehicle: { type: ["string", "null"], description: 'Car chosen, a live fleet key, or "advise" when the visitor has no preference' },
      vehicles: {
        type: ["array", "null"],
        description: "Every car chosen, with its quantity. Replaces the previous list. The same shape as the website booking form.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["key", "count"],
          properties: {
            key: { type: "string" },
            count: { type: "integer", minimum: 1, maximum: 5 },
          },
        },
      },
      who: { type: ["string", "null"], enum: ["me", "other", null], description: '"me" if the visitor is travelling, or "other" if booking for someone else' },
      purpose: { type: ["string", "null"], enum: ["business", "private", null], description: 'Occasion of the ride: "business" or "private"' },
      company: text("Company or organization name when purpose is business"),
      kvk: text("8-digit KVK / CoC number when purpose is business"),
      name: text("The visitor's full name"),
      email: text("The visitor's email address"),
      phone: text("The visitor's mobile number, with the country code if they gave one"),
      passengerName: text('Name of the person travelling, only when who is "other"'),
      passengerPhone: text('Mobile number of the person travelling, only when who is "other"'),
      notes: text("A note for the chauffeur, for example a child seat or bulky luggage"),
      closeProtection: {
        type: ["string", "null"],
        enum: [...CLOSE_PROTECTION_TIER_KEYS, "none"],
        description:
          'Private security / close protection package, or "none" when the visitor declines. Use the same package keys as the booking form.',
      },
      extras: {
        type: ["array", "null"],
        description:
          "Add-ons for the ride, including the luggage trailer. Send the whole list each time; it replaces the previous one. " +
          "An empty list means the visitor wants none. null clears the answer so it can be asked again. " +
          `Each item is one catalogue add-on (trailer at most 1; others at most ${MAX_PER_EXTRA}). ` +
          'chocolates needs option "classic" or "dairy_free". The trailer is billed by the hour (minimum hours on the rate card).',
        items: {
          type: "object",
          additionalProperties: false,
          required: ["key", "count"],
          properties: {
            key: { type: "string", enum: [...CHAT_EXTRA_KEYS] },
            count: { type: "integer", minimum: 1, maximum: MAX_PER_EXTRA },
            option: { type: "string", enum: [...CHOCOLATE_OPTIONS], description: 'For chocolates only: "classic" or "dairy_free"' },
          },
        },
      },
    },
  },
} as const;

export const SHOW_CARS_TOOL = {
  name: "show_cars",
  description:
    "Show the visitor the cars with the single recommended vehicle highlighted under your reply, so they can pick one or use the recommendation. " +
    "Use it once the journey is clear and no vehicle is chosen yet, or when the visitor asks about cars.",
  input_schema: { type: "object", additionalProperties: false, properties: {} },
} as const;

export const SHOW_DATE_PICKER_TOOL = {
  name: "show_date_picker",
  description:
    "Show the visitor a calendar and time picker under your reply to choose pick-up date and time.",
  input_schema: { type: "object", additionalProperties: false, properties: {} },
} as const;

export const SHOW_LOCATION_PICKER_TOOL = {
  name: "show_location_picker",
  description:
    "Show the location picker widget under your reply when the visitor is selecting or clarifying a pick-up or drop-off location.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["field"],
    properties: {
      field: { type: "string", enum: ["from", "to", "stop"] },
      query: text("Optional partial address, airport, hotel, or station typed by the visitor"),
      kind: { type: ["string", "null"], enum: [...PLACE_KINDS, null] },
    },
  },
} as const;