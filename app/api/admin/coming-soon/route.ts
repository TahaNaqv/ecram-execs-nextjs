import { unstable_rethrow } from "next/navigation";
import { NextResponse } from "next/server";
import { can } from "@/lib/admin/access";
import { publishFleetRevalidation } from "@/lib/admin/vehicle-rates";
import { requireAdmin } from "@/lib/auth/session";
import { readComingSoonSetting, saveComingSoonSetting } from "@/lib/fleet/coming-soon-save";

const NO_STORE = { "Cache-Control": "private, no-store" };

async function entriesFrom(request: Request): Promise<[string, string][] | null> {
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = (await request.json().catch(() => null)) as { soon?: Record<string, unknown> } | null;
    if (!body?.soon || typeof body.soon !== "object" || Array.isArray(body.soon)) return null;
    const entries: [string, string][] = [];
    for (const [key, expected] of Object.entries(body.soon)) {
      if (typeof expected !== "string") return null;
      entries.push([`soon:${key}`, "on"]);
      entries.push([`expected:${key}`, expected]);
    }
    return entries;
  }
  const form = await request.formData().catch(() => null);
  if (!form) return null;
  const entries: [string, string][] = [];
  for (const [name, value] of form.entries()) {
    if (typeof value === "string") entries.push([name, value]);
  }
  return entries;
}

export async function GET() {
  try {
    const admin = await requireAdmin();
    if (!can(admin.role, admin.permissions, "fleet")) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE });
    }
    return NextResponse.json({ soon: await readComingSoonSetting() }, { headers: NO_STORE });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[admin/coming-soon] GET failed", error);
    return NextResponse.json({ error: "Coming soon could not be loaded." }, { status: 500, headers: NO_STORE });
  }
}

/** Save bookable / coming soon for every vehicle, including the luggage trailer. All models may be coming soon. */
export async function PUT(request: Request) {
  try {
    const admin = await requireAdmin();
    if (!can(admin.role, admin.permissions, "fleet")) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE });
    }
    const entries = await entriesFrom(request);
    if (!entries) return NextResponse.json({ error: "Invalid coming soon input." }, { status: 400, headers: NO_STORE });
    const saved = await saveComingSoonSetting(entries, admin.id);
    if (!saved.ok) {
      return NextResponse.json({ error: "Expected window is too long.", key: saved.key }, { status: saved.status, headers: NO_STORE });
    }
    publishFleetRevalidation(false);
    return NextResponse.json({ ok: true, soon: saved.soon }, { status: 200, headers: NO_STORE });
  } catch (error) {
    unstable_rethrow(error);
    console.error("[admin/coming-soon] PUT failed", error);
    return NextResponse.json({ error: "Coming soon could not be saved." }, { status: 500, headers: NO_STORE });
  }
}
