export const instant = false;
import { redirect } from "next/navigation";

export default async function EditCorporatePartnerPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  redirect(`/admin/corporate?partner=${encodeURIComponent(id)}`);
}
