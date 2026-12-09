import { unstable_rethrow } from "next/navigation";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { can } from "@/lib/admin/access";
import { getAllVehicles, getKmRateCardRows } from "@/lib/admin/live-queries";
import {
  applyVehicleKmPatch,
  applyVehicleRatePatch,
  publishFleetRevalidation,
  readStoredRateOverrides,
  resolveVehicleOverrideKey,
  writeStoredRateOverrides,
} from "@/lib/admin/vehicle-rates";
import { requireAdmin } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { isMissingColumnError } from "@/lib/db/vehicle-km-columns";
import { isTrailerKey, isTrailerVehicle, normalizeVehicleKey } from "@/lib/fleet/vehicles";

type Params = { params: Promise<{ id: string }> };

const NO_STORE = { "Cache-Control": "private, no-store" };

const updateSchema = z.object({
  includedKmPerHour: z.number().int().min(0).max(10_000).nullable().optional(),
  corporateRatePerKm: z.number().int().min(1, "KM rate must be greater than €0.00.").max(1_000_000).nullable().optional(),
  publicRatePerKm: z.number().int().min(1, "KM rate must be greater than €0.00.").max(1_000_000).nullable().optional(),
  rateWeekday: z.number().int().min(1, "Rate must be greater than €0.00.").max(1_000_000).nullable().optional(),
  rateSaturday: z.number().int().min(1, "Rate must be greater than €0.00.").max(1_000_000).nullable().optional(),
  rateSunday: z.number().int().min(1, "Rate must be greater than €0.00.").max(1_000_000).nullable().optional(),
  corpRateWeekday: z.number().int().min(1, "Rate must be greater than €0.00.").max(1_000_000).nullable().optional(),
  corpRateSaturday: z.number().int().min(1, "Rate must be greater than €0.00.").max(1_000_000).nullable().optional(),
  corpRateSunday: z.number().int().min(1, "Rate must be greater than €0.00.").max(1_000_000).nullable().optional(),
});

async function readBody(request: Request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

export async function GET(_request: Request, { params }: Params) {
  try {
    const admin = await requireAdmin();
    if (!can(admin.role, admin.permissions, "fleet")) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const { id } = await params;
    const [vehicles, rateCard] = await Promise.all([getAllVehicles(), getKmRateCardRows()]);
    const normalized = resolveVehicleOverrideKey(id);
    const vehicle = vehicles.find((v) => v.id === id) ?? null;
    const rateCardEntry = rateCard.find((r) => r.key === id || r.key === normalized) ?? null;
    if (!vehicle && !rateCardEntry) {
      return NextResponse.json({ error: "Vehicle not found." }, { status: 404 });
    }
    return NextResponse.json({ vehicle, rateCardEntry }, { headers: NO_STORE });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[admin/vehicles/[id]] GET failed", error);
    return NextResponse.json({ error: "Vehicle could not be loaded." }, { status: 500 });
  }
}

async function handleUpdate(request: Request, { params }: Params) {
  try {
    const admin = await requireAdmin();
    if (!can(admin.role, admin.permissions, "fleet")) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const { id } = await params;
    const parsed = updateSchema.safeParse(await readBody(request));
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid vehicle rate values.",
          fields: Object.fromEntries(parsed.error.issues.map((issue) => [issue.path.join("."), issue.message])),
        },
        { status: 400 },
      );
    }

    const [vehicles, rateCard] = await Promise.all([getAllVehicles(), getKmRateCardRows()]);
    const vehicle = vehicles.find((v) => v.id === id) ?? null;
    const resolvedKey = vehicle
      ? isTrailerVehicle(vehicle)
        ? "trailer"
        : (normalizeVehicleKey(vehicle.modelKey ?? vehicle.id) ?? vehicle.id)
      : resolveVehicleOverrideKey(id);
    const rateCardEntry = rateCard.find((r) => r.key === resolvedKey || r.key === id) ?? null;
    if (!vehicle && !rateCardEntry) {
      return NextResponse.json({ error: "Vehicle not found." }, { status: 404 });
    }

    const trailer = isTrailerKey(resolvedKey) || (vehicle ? isTrailerVehicle(vehicle) : false);
    if (trailer && parsed.data.includedKmPerHour != null) {
      return NextResponse.json(
        { error: "Luggage Trailer does not have an included kilometre allowance." },
        { status: 400 },
      );
    }

    const overrides = await readStoredRateOverrides();
    if (
      parsed.data.rateWeekday !== undefined ||
      parsed.data.rateSaturday !== undefined ||
      parsed.data.rateSunday !== undefined
    ) {
      applyVehicleRatePatch(overrides, resolvedKey, "public", {
        ...(parsed.data.rateWeekday !== undefined ? { weekday: parsed.data.rateWeekday } : {}),
        ...(parsed.data.rateSaturday !== undefined ? { saturday: parsed.data.rateSaturday } : {}),
        ...(parsed.data.rateSunday !== undefined ? { sunday: parsed.data.rateSunday } : {}),
      });
    }
    if (
      parsed.data.corpRateWeekday !== undefined ||
      parsed.data.corpRateSaturday !== undefined ||
      parsed.data.corpRateSunday !== undefined
    ) {
      applyVehicleRatePatch(overrides, resolvedKey, "corporate", {
        ...(parsed.data.corpRateWeekday !== undefined ? { weekday: parsed.data.corpRateWeekday } : {}),
        ...(parsed.data.corpRateSaturday !== undefined ? { saturday: parsed.data.corpRateSaturday } : {}),
        ...(parsed.data.corpRateSunday !== undefined ? { sunday: parsed.data.corpRateSunday } : {}),
      });
    }

    const kmPatch: {
      includedKmPerHour?: number | null;
      corporateRatePerKm?: number | null;
      publicRatePerKm?: number | null;
    } = {};
    if (trailer) kmPatch.includedKmPerHour = null;
    else if (parsed.data.includedKmPerHour !== undefined) kmPatch.includedKmPerHour = parsed.data.includedKmPerHour;
    if (parsed.data.corporateRatePerKm !== undefined) kmPatch.corporateRatePerKm = parsed.data.corporateRatePerKm;
    if (parsed.data.publicRatePerKm !== undefined) kmPatch.publicRatePerKm = parsed.data.publicRatePerKm;
    applyVehicleKmPatch(overrides, resolvedKey, kmPatch);

    if (vehicle) {
      const baseSet = {
        ...(parsed.data.rateWeekday !== undefined ? { rateWeekday: parsed.data.rateWeekday } : {}),
        ...(parsed.data.rateSaturday !== undefined ? { rateSaturday: parsed.data.rateSaturday } : {}),
        ...(parsed.data.rateSunday !== undefined ? { rateSunday: parsed.data.rateSunday } : {}),
        updatedAt: new Date(),
      };
      const fullSet = {
        ...baseSet,
        ...("includedKmPerHour" in kmPatch ? { includedKmPerHour: kmPatch.includedKmPerHour } : {}),
        ...("corporateRatePerKm" in kmPatch ? { corporateRatePerKm: kmPatch.corporateRatePerKm } : {}),
        ...("publicRatePerKm" in kmPatch ? { publicRatePerKm: kmPatch.publicRatePerKm } : {}),
      };
      try {
        await db.update(schema.vehicles).set(fullSet).where(eq(schema.vehicles.id, vehicle.id));
      } catch (error) {
        if (!isMissingColumnError(error)) throw error;
        if (Object.keys(baseSet).length > 1) {
          await db.update(schema.vehicles).set(baseSet).where(eq(schema.vehicles.id, vehicle.id));
        }
      }
    } else if (rateCardEntry) {
      const allRows = await db
        .select({ id: schema.vehicles.id, modelKey: schema.vehicles.modelKey, name: schema.vehicles.name })
        .from(schema.vehicles);
      for (const row of allRows) {
        const rowKey = isTrailerVehicle(row)
          ? "trailer"
          : (normalizeVehicleKey(row.modelKey ?? row.id) ?? row.id);
        if (rowKey !== resolvedKey) continue;
        try {
          await db
            .update(schema.vehicles)
            .set({
              ...("includedKmPerHour" in kmPatch ? { includedKmPerHour: kmPatch.includedKmPerHour } : {}),
              ...("corporateRatePerKm" in kmPatch ? { corporateRatePerKm: kmPatch.corporateRatePerKm } : {}),
              ...("publicRatePerKm" in kmPatch ? { publicRatePerKm: kmPatch.publicRatePerKm } : {}),
              updatedAt: new Date(),
            })
            .where(eq(schema.vehicles.id, row.id));
        } catch (error) {
          if (!isMissingColumnError(error)) throw error;
        }
      }
    }

    await writeStoredRateOverrides(admin.id, overrides);
    publishFleetRevalidation(false);

    const [nextVehicles, nextRateCard] = await Promise.all([getAllVehicles(), getKmRateCardRows()]);
    return NextResponse.json(
      {
        ok: true,
        vehicle: nextVehicles.find((v) => v.id === id) ?? null,
        rateCardEntry: nextRateCard.find((r) => r.key === resolvedKey || r.key === id) ?? null,
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    unstable_rethrow(error);
    console.error("[admin/vehicles/[id]] update failed", error);
    return NextResponse.json({ error: "Vehicle rates could not be saved." }, { status: 500 });
  }
}

export async function PUT(request: Request, ctx: Params) {
  return handleUpdate(request, ctx);
}

export async function PATCH(request: Request, ctx: Params) {
  return handleUpdate(request, ctx);
}
