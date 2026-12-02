import { VEHICLE_CHOICES } from "@/lib/fleet/vehicles";
import { CHAT_EXTRA_KEYS, CHOCOLATE_OPTIONS, MAX_PER_EXTRA } from "@/lib/pricing/extras";
import { PLACE_KINDS } from "@/lib/places/types";
import { hourlyDurations } from "@/lib/quotes/constants";

/** Union of common minimums so the model can send any Settings-backed duration. */
const TOOL_HOURLY_DURATIONS = [...new Set([...hourlyDurations(1), ...hourlyDurations(2), ...hourlyDurations(4)])].sort((a, b) => a - b);
import { MAX_STOPS, MAX_STOP_WAIT, stopWaitOptions } from "@/lib/quotes/stops";

/** All wait values the model may send: union of common included settings and longer tiers. */
const TOOL_STOP_WAITS = [
  ...new Set([0, 5, 10, 15, 20, 25, ...stopWaitOptions(15), ...stopWaitOptions(20), ...stopWaitOptions(30), MAX_STOP_WAIT]),
].sort((a, b) => a - b);

const text = (description: string) => ({ type: ["string", "null"], description });
const whole = (description: string) => ({ type: ["integer", "null"], description });

/**
 * The one tool the concierge model has: it changes the booking draft. It cannot send anything. Every field is optional (the
 * model sends only what changed) and null clears a field; what the model sends is cleaned and checked by lib/concierge/booking.ts.
 */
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
      mode: { type: ["string", "null"], enum: ["oneway", "hourly", null], description: '"oneway" (from A to B, optionally with stops) or "hourly" (a chauffeur by the hour, "as directed")' },
      from: text("Pick-up place: an address, airport, hotel or station"),
      to: text("Destination (one way only)"),
      fromKind: { type: ["string", "null"], enum: [...PLACE_KINDS, null], description: '"airport" when the pick-up is an airport (Schiphol, AMS, Rotterdam The Hague, Eindhoven, Brussels, any other), "aviation" for a private-aviation terminal, else station, hotel or place' },
      toKind: { type: ["string", "null"], enum: [...PLACE_KINDS, null], description: "The same for the destination" },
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
      ret: text('Return journey pick-up as "YYYY-MM-DDTHH:mm", Netherlands time; null for no return'),
      passengers: whole("Number of passengers including the visitor"),
      bags: whole("Number of large bags or suitcases, at most 6. Checked against the chosen car's boot."),
      small: whole("Number of small bags, hand luggage or backpacks, at most 8. These ride in the cabin and are not checked against the boot."),
      flight: text('Flight number for an airport pick-up, for example "KL 1002"'),
      vehicle: { type: ["string", "null"], enum: [...VEHICLE_CHOICES, null], description: 'Car chosen, or "advise" when the visitor has no preference' },
      purpose: { type: ["string", "null"], enum: ["business", "private", null], description: "Only for a one-way trip that does not involve an airport" },
      name: text("The visitor's full name"),
      email: text("The visitor's email address"),
      phone: text("The visitor's mobile number, with the country code if they gave one"),
      passengerName: text("Name of the person travelling, only when the visitor books for someone else"),
      passengerPhone: text("Mobile number of the person travelling, only when the visitor books for someone else"),
      notes: text("A note for the chauffeur, for example a child seat or bulky luggage"),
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

/**
 * The second tool: the visitor is shown the cars as a picture carousel in the chat, and chooses there. A car chosen arrives as
 * the visitor's own message and in the booking draft.
 */
export const SHOW_CARS_TOOL = {
  name: "show_cars",
  description:
    "Show the visitor the cars as a picture carousel under your reply, so they can look at the cars and choose one (or choose no preference). " +
    "Use it once the journey is clear and no car has been chosen yet, or whenever the visitor asks to see the cars or the fleet. " +
    "Do not list or describe the cars in words when you use it.",
  input_schema: { type: "object", additionalProperties: false, properties: {} },
} as const;

/**
 * The third tool: the visitor is shown a calendar and time picker in the chat for the pick-up, and chooses there instead of
 * typing. The date and time chosen arrive as the visitor's message and in the booking draft. Pick-up only: the client takes
 * no return journeys (lib/concierge/booking.ts).
 */
export const SHOW_DATE_PICKER_TOOL = {
  name: "show_date_picker",
  description:
    "Show the visitor a calendar and time picker under your reply, to choose the pick-up date and time. " +
    "Use it every time you ask for the pick-up date and time, instead of asking them to type it. They may still type a date and time in their own words: accept that too.",
  input_schema: { type: "object", additionalProperties: false, properties: {} },
} as const;
