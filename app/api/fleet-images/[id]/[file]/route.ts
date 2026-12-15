import { readFleetImage } from "@/lib/fleet/image-store";

/** A photograph uploaded for a fleet vehicle. The path is a slug and a numbered image, nothing else. */
export async function GET(_request: Request, ctx: RouteContext<"/api/fleet-images/[id]/[file]">) {
  const { id, file } = await ctx.params;
  const image = await readFleetImage(id, file);
  if (!image) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  return new Response(Buffer.from(image.bytes), {
    headers: {
      "Content-Type": image.type,
      "Content-Length": String(image.bytes.byteLength),
      "Cache-Control": "public, max-age=0, must-revalidate",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
