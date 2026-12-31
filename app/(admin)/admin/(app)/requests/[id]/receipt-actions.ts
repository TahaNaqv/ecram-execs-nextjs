"use server";

import { eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { z } from "zod";
import { can } from "@/lib/admin/access";
import { requireAdmin } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { adminDictionary } from "@/lib/i18n/get-dictionary";
import { automaticRideTimes } from "@/lib/receipt/booking";
import { rideTimes, wallMinutes } from "@/lib/receipt/rules";

export type ReceiptDetailsState = { ok?: boolean; cleared?: boolean; error?: string };

const WALL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
/** A real day and time, as a datetime-local field sends it; "" for left empty */
const moment = z.union([z.literal(""), z.string().regex(WALL).refine((value) => {
  const minutes = wallMinutes(value);
  // A day that does not exist (31 February) rolls over when it is read: only a value that reads back the same is real
  return minutes !== null && new Date(minutes * 60_000).toISOString().slice(0, 16) === value;
})]);

const input = z.object({
  id: z.uuid(),
  intent: z.enum(["save", "clear"]).default("save"),
  plate: z.string().trim().max(40).regex(/^[A-Za-z0-9 ,-]*$/),
  startAt: moment,
  endAt: moment,
  // "57,3" or "57.3": one decimal at most
  km: z.string().trim().regex(/^(\d{1,5}([.,]\d)?)?$/),
});

/**
 * The team's corrections to a booking's ride receipt (the client, 30 Dec 2026): the plate of the car that drove, when the
 * ride started and ended, and its distance. A field left empty keeps its automatic value (lib/receipt/rules.ts); "Clear"
 * empties all four. Bookings staff only. Nothing else about the booking changes: not its pick-up, its price or its invoice.
 */
export async function saveReceiptDetails(_prev: ReceiptDetailsState, formData: FormData): Promise<ReceiptDetailsState> {
  const admin = await requireAdmin();
  const t = (await adminDictionary()).admin.rideReceipt;
  if (!can(admin.role, admin.permissions, "bookings")) return { error: t.notAllowed };
  const parsed = input.safeParse({
    id: formData.get("id"),
    intent: formData.get("intent") ?? "save",
    plate: formData.get("plate") ?? "",
    startAt: formData.get("startAt") ?? "",
    endAt: formData.get("endAt") ?? "",
    km: formData.get("km") ?? "",
  });
  if (!parsed.success) return { error: t.invalid };
  const { id, intent } = parsed.data;
  const clear = intent === "clear";
  const next = {
    receiptPlate: clear ? null : parsed.data.plate.toUpperCase().replace(/\s+/g, " ") || null,
    receiptStartAt: clear || !parsed.data.startAt ? null : `${parsed.data.startAt.replace("T", " ")}:00`,
    receiptEndAt: clear || !parsed.data.endAt ? null : `${parsed.data.endAt.replace("T", " ")}:00`,
    receiptDistanceKm: clear || !parsed.data.km ? null : Number(parsed.data.km.replace(",", ".")).toFixed(1),
  };

  const q = schema.quoteRequests;
  const result = await db.transaction(async (tx) => {
    const [before] = await tx
      .select({
        service: q.service,
        pickupAt: q.pickupAt,
        returnAt: q.returnAt,
        durationHours: q.durationHours,
        blockMinutes: q.blockMinutes,
        priceEstimate: q.priceEstimate,
        destinationWaits: q.destinationWaits,
        plate: q.receiptPlate,
        startAt: q.receiptStartAt,
        endAt: q.receiptEndAt,
        km: q.receiptDistanceKm,
      })
      .from(q)
      .where(eq(q.id, id))
      .for("update")
      .limit(1);
    if (!before) return { error: t.notFound } as const;
    // The ride cannot end before it starts, as the receipt will print them: each one the correction, else the automatic
    // value (so a start moved past the planned end of a return journey, or an end before the pick-up, is refused too)
    const times = rideTimes(automaticRideTimes(before), { startAt: next.receiptStartAt, endAt: next.receiptEndAt });
    const start = wallMinutes(times.start);
    const end = wallMinutes(times.end);
    if (!clear && start !== null && end !== null && end <= start) return { error: t.endBeforeStart } as const;
    const same =
      (before.plate ?? null) === next.receiptPlate &&
      wallMinutes(before.startAt) === wallMinutes(next.receiptStartAt) &&
      wallMinutes(before.endAt) === wallMinutes(next.receiptEndAt) &&
      (before.km === null ? null : Number(before.km)) === (next.receiptDistanceKm === null ? null : Number(next.receiptDistanceKm));
    if (same) return { ok: true } as const;
    await tx.update(q).set(next).where(eq(q.id, id));
    const cleared = !next.receiptPlate && !next.receiptStartAt && !next.receiptEndAt && !next.receiptDistanceKm;
    await tx.insert(schema.requestEvents).values({
      requestId: id,
      adminId: admin.id,
      event: "changes",
      params: {
        changes: [
          {
            kind: "receipt",
            ...(cleared ? { cleared: true } : {}),
            from: { plate: before.plate, startAt: before.startAt, endAt: before.endAt, km: before.km === null ? null : Number(before.km).toFixed(1) },
            to: { plate: next.receiptPlate, startAt: next.receiptStartAt, endAt: next.receiptEndAt, km: next.receiptDistanceKm },
          },
        ],
      },
    });
    return { ok: true } as const;
  });

  if ("error" in result) return { error: result.error };
  refresh();
  return { ok: true, cleared: clear };
}
