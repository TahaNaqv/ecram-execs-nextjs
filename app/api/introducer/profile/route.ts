import { getIntroducer } from "@/lib/introducers/session";

const NO_STORE = { "Cache-Control": "private, no-store" };

/** Introducers cannot change profile or bank fields. Admin records those from the signed agreement. */
async function rejectWrite() {
  const introducer = await getIntroducer();
  if (!introducer) return new Response("Not found", { status: 404, headers: NO_STORE });
  return new Response("Forbidden", { status: 403, headers: NO_STORE });
}

export async function GET() {
  const introducer = await getIntroducer();
  if (!introducer) return new Response("Not found", { status: 404, headers: NO_STORE });
  return Response.json(
    { id: introducer.id, name: introducer.legalName || introducer.name, email: introducer.email, status: introducer.status },
    { headers: NO_STORE },
  );
}

export const PATCH = rejectWrite;
export const PUT = rejectWrite;
export const POST = rejectWrite;
