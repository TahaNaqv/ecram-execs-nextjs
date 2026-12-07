import { bookingRules, DEFAULT_BOOKING_RULES, minHoursFrom } from "@/lib/admin/booking-rules";
import { bookableFleet, customRates, liveRateOverrides } from "@/lib/fleet/catalog";
import { cachedDriveEstimate } from "@/lib/fleet/estimate";
import { carsToPrice, customKmFromOffered } from "@/lib/pricing/booking";
import { cleanExtras } from "@/lib/pricing/extras";
import { priceBooking, type Segment } from "@/lib/pricing/rates";
import { MAX_STOPS } from "@/lib/quotes/stops";
import { withinLimit } from "@/lib/rate-limit";
import { visitor } from "@/lib/request-meta";

const clean = (s: string | null) => (s ?? "").trim().replace(/\s+/g, " ");

function parseCarsParam(raw: string | null): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function parseExtrasParam(raw: string | null): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/**
 * Distance and driving time for the booking's review step (see lib/fleet/estimate.ts). When optional pricing params
 * (`segment`, `pickupAt`) are supplied, also returns the live rate-card price using current admin overrides.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const from = clean(params.get("from"));
  const to = clean(params.get("to"));
  const stops = params.getAll("stop").map(clean).filter(Boolean);
  const ok = (s: string) => s.length >= 2 && s.length <= 200;
  if (!ok(from) || !ok(to) || stops.length > MAX_STOPS || !stops.every(ok)) return Response.json({ error: "invalid" }, { status: 400 });

  const { ipHash } = await visitor();
  if (!withinLimit(`route-estimate:${ipHash}`, 20, 60_000)) return Response.json({ error: "rate_limited" }, { status: 429 });

  const rawSegment = params.get("segment");
  const segment: Segment | null = rawSegment === "corporate" || rawSegment === "public" ? rawSegment : null;
  const pickupAt = clean(params.get("pickupAt"));

  try {
    const estimate = await cachedDriveEstimate(from, to, stops);
    if (!segment || !pickupAt) {
      return Response.json(
        { meters: estimate.meters, seconds: estimate.seconds },
        { headers: { "Cache-Control": "private, max-age=86400" } },
      );
    }

    const [offered, rates, rateOverrides, rules] = await Promise.all([
      bookableFleet().catch(() => undefined),
      customRates(),
      liveRateOverrides(),
      bookingRules().catch(() => null),
    ]);
    const hoursRaw = Number(params.get("hours"));
    const waitRaw = Number(params.get("waitMinutes"));
    const paxRaw = Number(params.get("passengers"));
    const bagsRaw = Number(params.get("luggage"));
    const { cars, suggested } = carsToPrice(
      {
        vehicle: clean(params.get("vehicle")) || null,
        vehicles: parseCarsParam(params.get("cars")),
        passengers: Number.isFinite(paxRaw) && paxRaw > 0 ? paxRaw : 1,
        luggage: Number.isFinite(bagsRaw) && bagsRaw >= 0 ? bagsRaw : 0,
      },
      offered,
    );
    const price = priceBooking({
      segment,
      pickupAt,
      hours: Number.isFinite(hoursRaw) && hoursRaw > 0 ? hoursRaw : null,
      driveSeconds: estimate.seconds,
      distanceMeters: estimate.meters,
      waitMinutes: Number.isFinite(waitRaw) && waitRaw > 0 ? waitRaw : 0,
      minHours: minHoursFrom(rules ?? DEFAULT_BOOKING_RULES),
      cars,
      suggested,
      extras: cleanExtras(parseExtrasParam(params.get("extras"))),
      customRates: rates,
      customKm: customKmFromOffered(offered),
      rateOverrides,
    });

    return Response.json(
      { meters: estimate.meters, seconds: estimate.seconds, price, rateOverrides },
      { headers: { "Cache-Control": "private, no-cache, no-store, must-revalidate" } },
    );
  } catch (err) {
    console.error("[route-estimate] failed", err);
    return Response.json({});
  }
}
