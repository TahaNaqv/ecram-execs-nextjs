import { createHash } from "node:crypto";
import { readFleetImage } from "@/lib/fleet/image-store";

const IMAGE_CACHE = "public, max-age=3600, stale-while-revalidate=86400";

/** A photograph uploaded for a fleet vehicle. The path is a slug and a numbered image, nothing else. */
export async function GET(request: Request, ctx: RouteContext<"/api/fleet-images/[id]/[file]">) {
  const { id, file } = await ctx.params;
  const image = await readFleetImage(id, file);
  if (!image) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  const etag = `"${createHash("sha1").update(image.bytes).digest("hex")}"`;
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers: { ETag: etag, "Cache-Control": IMAGE_CACHE } });
  }
  return new Response(Buffer.from(image.bytes), {
    headers: {
      "Content-Type": image.type,
      "Content-Length": String(image.bytes.byteLength),
      "Cache-Control": IMAGE_CACHE,
      ETag: etag,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
