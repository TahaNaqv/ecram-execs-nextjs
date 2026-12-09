import { unstable_rethrow } from "next/navigation";
import { NextResponse } from "next/server";
import { z } from "zod";
import { can } from "@/lib/admin/access";
import { getAllVehicles, getKmRateCardRows } from "@/lib/admin/live-queries";
import { persistVehicleKmOverrides } from "@/lib/admin/vehicle-rates";
import { requireAdmin } from "@/lib/auth/session";
import { isTrailerKey } from "@/lib/fleet/vehicles";

const NO_STORE = { "Cache-Control": "private, no-store" };

const kmPatchSchema = z
  .object({
    key: z.string().trim().min(1).max(64).optional(),
    id: z.string().trim().min(1).max(64).optional(),
    includedKmPerHour: z.number().int().min(0).max(10_000).nullable().optional(),
    corporateRatePerKm: z.number().int().min(1, "KM rate must be greater than €0.00.").max(1_000_000).nullable().optional(),
    publicRatePerKm: z.number().int().min(1, "KM rate must be greater than €0.00.").max(1_000_000).nullable().optional(),
  })
  .superRefine((item, ctx) => {
    const target = item.key ?? item.id;
    if (!target) {
      ctx.addIssue({ code: "custom", path: ["key"], message: "Vehicle key or id is required." });
      return;
    }
    if (isTrailerKey(target) && item.includedKmPerHour != null) {
      ctx.addIssue({
        code: "custom",
        path: ["includedKmPerHour"],
        message: "Luggage Trailer does not have an included kilometre allowance.",
      });
    }
  });

const payloadSchema = z.union([
  kmPatchSchema,
  z.object({ items: z.array(kmPatchSchema).min(1).max(100) }),
]);

async function readBody(request: Request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

export async function GET() {
  try {
    const admin = await requireAdmin();
    if (!can(admin.role, admin.permissions, "fleet")) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const [vehicles, rateCard] = await Promise.all([getAllVehicles(), getKmRateCardRows()]);
    return NextResponse.json({ vehicles, rateCard }, { headers: NO_STORE });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[admin/vehicles] GET failed", error);
    return NextResponse.json({ error: "Vehicles could not be loaded." }, { status: 500 });
  }
}

async function handleUpsert(request: Request) {
  try {
    const admin = await requireAdmin();
    if (!can(admin.role, admin.permissions, "fleet")) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const parsed = payloadSchema.safeParse(await readBody(request));
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid vehicle rate input.",
          fields: Object.fromEntries(parsed.error.issues.map((issue) => [issue.path.join("."), issue.message])),
        },
        { status: 400 },
      );
    }

    const items = "items" in parsed.data ? parsed.data.items : [parsed.data];
    const currentRows = await getKmRateCardRows();
    const byKey = new Map(currentRows.map((r) => [r.key, r]));

    await persistVehicleKmOverrides(
      admin.id,
      items.map((item) => {
        const key = (item.key ?? item.id)!;
        const existing = byKey.get(key);
        return {
          key,
          includedKmPerHour:
            item.includedKmPerHour !== undefined ? item.includedKmPerHour : (existing?.includedKmPerHour ?? null),
          corporateRatePerKm:
            item.corporateRatePerKm !== undefined ? item.corporateRatePerKm : (existing?.corporateRatePerKm ?? null),
          publicRatePerKm:
            item.publicRatePerKm !== undefined ? item.publicRatePerKm : (existing?.publicRatePerKm ?? null),
        };
      }),
    );

    const [vehicles, rateCard] = await Promise.all([getAllVehicles(), getKmRateCardRows()]);
    return NextResponse.json({ ok: true, vehicles, rateCard }, { headers: NO_STORE });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[admin/vehicles] update failed", error);
    return NextResponse.json({ error: "Vehicle rates could not be saved." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  return handleUpsert(request);
}

export async function PUT(request: Request) {
  return handleUpsert(request);
}

export async function PATCH(request: Request) {
  return handleUpsert(request);
}
