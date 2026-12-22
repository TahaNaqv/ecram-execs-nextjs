export const instant = false;
import { notFound } from "next/navigation";
import Link from "next/link";
import { getCorporatePartnerDetail } from "@/lib/admin/live-queries";
import { ArrowLeftIcon } from "../../../../_components/icons";
import { Card, PageBody, PageHeader } from "../../../../_components/ui";
import { adminDictionary } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { CorporateEditForm } from "../corporate-edit-form";

export default async function EditCorporatePartnerPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const detail = await getCorporatePartnerDetail(id);

  if (!detail) {
    notFound();
  }

  const { partner: p, contact } = detail;
  const { admin } = await adminDictionary();
  const copy = admin.corporate.hub;

  return (
    <PageBody>
      <div className="mb-4">
        <Link
          href={`/admin/corporate/${id}`}
          className="inline-flex items-center gap-1.5 text-[13px] font-medium text-zinc-500 hover:text-zinc-950 transition-colors"
        >
          <ArrowLeftIcon size={14} /> {copy.backToProfile}
        </Link>
      </div>

      <PageHeader
        title={interpolate(copy.editPageTitle, { company: p.companyName })}
        description={interpolate(copy.editPageDescription, { id })}
      />

      <div className="mt-6 max-w-3xl">
        <Card className="p-6">
          <CorporateEditForm
            id={id}
            companyName={p.companyName}
            kvk={p.kvk}
            status={p.status}
            bookerName={p.bookerName}
            bookerRole={p.bookerRole}
            phone={contact.phone ?? ""}
            copy={copy}
          />
          <div className="mt-3">
            <Link
              href={`/admin/corporate/${id}`}
              className="bg-zinc-100 hover:bg-zinc-200 text-zinc-800 font-semibold px-5 py-2.5 rounded-xl transition text-xs"
            >
              {copy.cancel}
            </Link>
          </div>
        </Card>
      </div>
    </PageBody>
  );
}