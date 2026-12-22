import { asc, desc, eq } from "drizzle-orm";
import { formatTimestamp } from "@/lib/admin/format";
import { db, schema } from "@/lib/db";
import { btn, Card, CardHeader, field } from "../../../_components/ui";
import { ActionForm } from "../../../_components/action-feedback";
import { ArchivePartner } from "./archive-partner";
import { AgreementUploadForm, AuthorisedUserForm, PartnerRecordForm } from "./partner-ops-forms";
import { restorePartner, sendAuthorisedUserSetup, setAuthorisedUserActive, setAuthorisedUserRole } from "./ops-actions";

export async function PartnerOps({ contactId }: { contactId: string }) {
  const [contact] = await db.select().from(schema.corporateContacts).where(eq(schema.corporateContacts.id, contactId)).limit(1);
  if (!contact) return null;
  const [users, history, managers, introducers] = await Promise.all([
    db.select({
      id: schema.corporateUsers.id,
      name: schema.corporateUsers.name,
      email: schema.corporateUsers.email,
      phone: schema.corporateUsers.phone,
      position: schema.corporateUsers.position,
      role: schema.corporateUsers.role,
      active: schema.corporateUsers.active,
      status: schema.corporateUsers.status,
      passwordSetAt: schema.corporateUsers.passwordSetAt,
    }).from(schema.corporateUsers).where(eq(schema.corporateUsers.corporateAccountId, contactId)).orderBy(asc(schema.corporateUsers.name)),
    db
      .select({
        id: schema.corporateAudit.id,
        field: schema.corporateAudit.field,
        before: schema.corporateAudit.before,
        after: schema.corporateAudit.after,
        createdAt: schema.corporateAudit.createdAt,
        by: schema.adminUsers.name,
      })
      .from(schema.corporateAudit)
      .leftJoin(schema.adminUsers, eq(schema.adminUsers.id, schema.corporateAudit.adminId))
      .where(eq(schema.corporateAudit.contactId, contactId))
      .orderBy(desc(schema.corporateAudit.createdAt))
      .limit(30),
    db.select({ id: schema.adminUsers.id, name: schema.adminUsers.name }).from(schema.adminUsers).orderBy(asc(schema.adminUsers.name)),
    db.select({ id: schema.introducers.id, name: schema.introducers.name, active: schema.introducers.active }).from(schema.introducers).orderBy(asc(schema.introducers.name)),
  ]);
  return (
    <div className="mt-6 grid gap-4">
      <Card>
        <CardHeader title="Partner record" description={contact.archivedAt ? "Archived" : "Billing and who looks after this account. Preferred contact and the payment window are on the overview."} />
        <PartnerRecordForm
          id={contact.id}
          kvkNumber={contact.kvkNumber ?? ""}
          billingStreet={contact.billingStreet ?? ""}
          billingPostcode={contact.billingPostcode ?? ""}
          billingCity={contact.billingCity ?? ""}
          vatNumber={contact.vatNumber ?? ""}
          billingEmail={contact.billingEmail ?? contact.invoiceEmail ?? ""}
          preferences={contact.preferences ?? ""}
          accountManagerId={contact.accountManagerId ?? ""}
          introducerId={contact.introducerId ?? ""}
          managers={managers}
          introducers={introducers}
        />
      </Card>
      <Card>
        <CardHeader title="Signed agreement" description="The Corporate Account Agreement stays on this admin record. Corporate users never see it." />
        <div className="grid gap-3 px-5 py-4">
          {contact.agreementPdfUrl ? (
            <a className="text-sm underline" href={`/api/admin/corporate/agreement?id=${contact.id}`}>View signed agreement</a>
          ) : (
            <p className="m-0 text-sm text-zinc-500">No agreement uploaded yet.</p>
          )}
          <AgreementUploadForm id={contact.id} />
        </div>
      </Card>
      <Card>
        <CardHeader title="Authorised users" description="Company admins see every booking and the consolidated invoices. Authorised bookers can place and view the company's bookings." />
        <ul className="m-0 list-none px-5 py-3">
          {users.map((user) => (
            <li key={user.id} className="border-b border-zinc-100 py-3 text-sm">
              <p className="m-0 font-medium text-zinc-950">{user.name} · {user.role === "company_admin" ? "Company admin" : "Authorised booker"} · {user.status}</p>
              <p className="m-0 text-zinc-600">{user.email}{user.phone ? ` · ${user.phone}` : ""}{user.position ? ` · ${user.position}` : ""}{user.passwordSetAt ? "" : " · Password not set"}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <ActionForm action={sendAuthorisedUserSetup} success="Setup link sent!">
                  <input type="hidden" name="id" value={user.id} />
                  <button className={`${btn.base} ${btn.secondary} ${btn.sm}`}>Send Account Setup Link</button>
                </ActionForm>
                <ActionForm action={setAuthorisedUserActive} success={user.active ? "User suspended." : "User restored."}>
                  <input type="hidden" name="id" value={user.id} />
                  <input type="hidden" name="active" value={user.active ? "0" : "1"} />
                  <button className={`${btn.base} ${btn.ghost} ${btn.sm}`}>{user.active ? "Suspend" : "Restore"}</button>
                </ActionForm>
                <ActionForm action={setAuthorisedUserRole} success="Role updated.">
                  <input type="hidden" name="id" value={user.id} />
                  <select name="role" defaultValue={user.role} className={`${field} h-8`}>
                    <option value="authorised_booker">Authorised booker</option>
                    <option value="company_admin">Company admin</option>
                  </select>
                  <button className={`${btn.base} ${btn.ghost} ${btn.sm}`}>Save role</button>
                </ActionForm>
              </div>
            </li>
          ))}
        </ul>
        <AuthorisedUserForm contactId={contact.id} />
      </Card>
      <Card>
        <CardHeader title="Change history" />
        <ul className="m-0 list-none px-5 py-3 text-sm text-zinc-700">
          {history.length === 0 ? <li className="py-2 text-zinc-500">No changes recorded yet.</li> : history.map((row) => (
            <li key={row.id} className="border-b border-zinc-100 py-2">
              <span className="font-medium text-zinc-950">{row.by ?? "A team member"}</span>
              {" changed "}
              {row.field}
              {": "}
              {row.before ?? "—"}
              {" → "}
              {row.after ?? "—"}
              <span className="mt-0.5 block text-xs text-zinc-500">{formatTimestamp(row.createdAt)}</span>
            </li>
          ))}
        </ul>
      </Card>
      <Card>
        <CardHeader title="Archive" description="Archiving keeps the record and takes the partner off the active list." />
        {contact.archivedAt ? (
          <ActionForm action={restorePartner} success="Partner restored!" className="px-5 py-4">
            <input type="hidden" name="id" value={contact.id} />
            <button className={`${btn.base} ${btn.secondary} ${btn.md}`}>Restore partner</button>
          </ActionForm>
        ) : (
          <ArchivePartner id={contact.id} />
        )}
      </Card>
    </div>
  );
}
