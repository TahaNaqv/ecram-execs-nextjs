import Link from "next/link";
import { serviceFeeCents } from "@/lib/payments/schedule";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { QuoteRequest } from "@/lib/db/schema";
import { formatEuro } from "@/lib/admin/format";
import { adminDictionary } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { moneybirdConfigured, moneybirdInvoiceLink } from "@/lib/moneybird/config";
import { mollieConfigured } from "@/lib/mollie/config";
import { invoiceCents, lineGrossCents } from "@/lib/moneybird/invoice";
import { restInvoiceDue } from "@/lib/moneybird/terms";
import { amsterdamToday } from "@/lib/admin/financials-shared";
import { centsOf } from "@/lib/pricing/rates";
import { billingComplete, invoiceEligible, invoicesFor, isSent } from "@/lib/moneybird/sync";
import { AlertIcon, EuroIcon } from "../../../_components/icons";
import { btn, Card, CardHeader } from "../../../_components/ui";
import { CreditFeeForm, CreditForm, DueDateForm, ReissueButton, RetryButton } from "./moneybird-controls";

const euros = (cents: number | null | undefined) => (cents == null ? "—" : formatEuro((cents / 100).toFixed(2)));

const TONE: Record<string, string> = {
  paid: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  open: "bg-sky-50 text-sky-700 ring-sky-200",
  scheduled: "bg-sky-50 text-sky-700 ring-sky-200",
  pending_payment: "bg-sky-50 text-sky-700 ring-sky-200",
  late: "bg-amber-50 text-amber-800 ring-amber-200",
  reminded: "bg-amber-50 text-amber-800 ring-amber-200",
  uncollectible: "bg-red-50 text-red-700 ring-red-200",
  failed: "bg-red-50 text-red-700 ring-red-200",
  credited: "bg-zinc-100 text-zinc-800 ring-zinc-200",
};

/**
 * What the booking's main invoice should be for: the whole booking, or (a company on a payment window, whose booking fee
 * has an invoice of its own) the booking less the fee with its VAT.
 */
function mainCents(r: QuoteRequest, part: string): number | null {
  const total = invoiceCents({ quotedAmount: r.quotedAmount, priceEstimate: r.priceEstimate ?? null });
  if (part !== "rest" || total == null) return total;
  return total - lineGrossCents(centsOf(r.priceEstimate?.fee) ?? 0, "high");
}

const day = (iso: string | null | undefined) =>
  iso ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T12:00:00Z`)) : null;
const OPEN = ["open", "scheduled", "pending_payment", "reminded", "late"];

/**
 * The booking's invoice in Moneybird (lib/moneybird/sync.ts): its number and state, what is still open, links to it, and
 * what the team can do: try again after an error, or credit it once the booking is cancelled. Hidden when Moneybird is not
 * connected and nothing was ever invoiced, and for a booking that was never confirmed.
 */
/** Invoice actions beside Email and Call, so they are available before the invoice details further down. */
export async function MoneybirdHeaderActions({ r }: { r: QuoteRequest }) {
  const [rows, { admin }] = await Promise.all([invoicesFor(r.id), adminDictionary()]);
  const t = admin.moneybird;
  const connected = moneybirdConfigured();
  const confirmed = r.status === "confirmed" || r.status === "completed";
  const live = rows.find((row) => row.kind === "invoice" && !row.creditedAt && row.part !== "booking_fee") ?? null;
  if (!live && (!connected || !confirmed)) return null;
  const automatic = !live && confirmed && connected ? await invoiceEligible(r.id) : true;
  const bookingCents = mainCents(r, live?.part ?? "full");
  const sent = live ? isSent(live) : false;
  const differs = Boolean(live && sent && bookingCents != null && live.totalCents != null && bookingCents !== live.totalCents);
  const error = live?.lastError ?? null;
  const [partner] = error?.startsWith("billing_missing") && r.corporateContactId
    ? await db
        .select({ billingStreet: schema.corporateContacts.billingStreet, billingPostcode: schema.corporateContacts.billingPostcode, billingCity: schema.corporateContacts.billingCity })
        .from(schema.corporateContacts)
        .where(eq(schema.corporateContacts.id, r.corporateContactId))
        .limit(1)
    : [];
  const inMoneybird = live ? moneybirdInvoiceLink(live.moneybirdId || "") : null;
  const canRetry = connected && (!live ? confirmed : Boolean(error) && (!error?.startsWith("billing_missing") || (partner && billingComplete(partner))));
  return (
    <>
      {inMoneybird ? (
        <a href={inMoneybird} target="_blank" rel="noopener noreferrer" className={`${btn.base} ${btn.primary} h-9 px-3`}>{t.openInMoneybird}</a>
      ) : null}
      {canRetry ? <RetryButton requestId={r.id} copy={t} force={!live && !automatic} /> : null}
      {differs && live && connected ? <ReissueButton requestId={r.id} copy={t} /> : null}
    </>
  );
}

export async function MoneybirdCard({ r }: { r: QuoteRequest }) {
  const [rows, { admin }] = await Promise.all([invoicesFor(r.id), adminDictionary()]);
  const t = admin.moneybird;
  const connected = moneybirdConfigured();
  const confirmed = r.status === "confirmed" || r.status === "completed";
  if (rows.length === 0 && (!connected || !confirmed)) return null;

  const live = rows.find((row) => row.kind === "invoice" && !row.creditedAt && row.part !== "booking_fee") ?? null;
  // A company on a payment window: the booking fee has an invoice of its own, and the main invoice is the rest of the fare
  const fee = rows.find((row) => row.kind === "invoice" && !row.creditedAt && row.part === "booking_fee") ?? null;
  const restLater = Boolean(fee && !live && confirmed && !restInvoiceDue(r.pickupAt, amsterdamToday()));
  // A booking approved before Moneybird was connected is only invoiced when the team asks for it
  const automatic = !live && !fee && confirmed && connected ? await invoiceEligible(r.id) : true;
  const credits = rows.filter((row) => row.kind === "credit");
  const earlier = rows.filter((row) => row.kind === "invoice" && row !== live && row !== fee && row.state !== "void");
  const [partner] = r.corporateContactId
    ? await db
        .select({ id: schema.corporateContacts.id, billingStreet: schema.corporateContacts.billingStreet, billingPostcode: schema.corporateContacts.billingPostcode, billingCity: schema.corporateContacts.billingCity })
        .from(schema.corporateContacts)
        .where(eq(schema.corporateContacts.id, r.corporateContactId))
        .limit(1)
    : [];
  const bookingCents = mainCents(r, live?.part ?? "full");
  const sent = live ? isSent(live) : false;
  const differs = Boolean(live && sent && bookingCents != null && live.totalCents != null && bookingCents !== live.totalCents);
  const error = live?.lastError ?? fee?.lastError ?? null;
  const errorText = !error
    ? null
    : error.startsWith("billing_missing")
      ? t.billingMissing
      : error.startsWith("no_amount")
        ? t.noAmount
        : error.startsWith("total_mismatch")
          ? interpolate(t.totalMismatch, { detail: error.replace(/^total_mismatch:\s*/, "") })
          : error.startsWith("due_not_followed")
            ? t.dueNotFollowed
            : interpolate(t.error, { detail: error.replace(/^rejected:\s*/, "") });
  const stateLabel = (state: string) => (t.states as Record<string, string>)[state] ?? state;
  const badge = (state: string) => (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ${TONE[state] ?? "bg-zinc-100 text-zinc-700 ring-zinc-200"}`}>
      {stateLabel(state)}
    </span>
  );

  const dueLine = (row: { dueOn: string | null; termDays: number | null }) =>
    row.dueOn || row.termDays ? (
      <p className="m-0 text-right text-[13px] text-zinc-600">
        {[row.dueOn ? interpolate(t.dueOn, { date: day(row.dueOn) ?? "" }) : null, row.termDays ? interpolate(t.termDays, { days: row.termDays }) : null].filter(Boolean).join(" · ")}
      </p>
    ) : null;

  const links = (row: { id?: string; moneybirdId: string | null; url: string | null; paymentUrl?: string | null; totalCents?: number | null; state?: string }) => {
    const inMoneybird = moneybirdInvoiceLink(row.moneybirdId || "");

    return (
      <div className="flex flex-wrap gap-2">
        {inMoneybird && (
          <a
            className={`${btn.base} ${btn.secondary} ${btn.sm}`}
            href={inMoneybird}
            target="_blank"
            rel="noopener noreferrer"
            title="Open in Moneybird"
          >
            {t.openInMoneybird}
          </a>
        )}
      </div>
    );
  };

  return (
    <Card>
      <CardHeader title={t.title} icon={<EuroIcon />} />
      <div className="flex flex-col gap-4 p-5 text-sm">
        {!live && !restLater && confirmed && <p className="m-0 text-zinc-600">{automatic ? t.making : t.notAutomatic}</p>}

        {fee && (
          <div className="flex flex-col gap-2">
            <p className="m-0 text-xs font-semibold uppercase tracking-wider text-zinc-500">{t.bookingFeeInvoice}</p>
            <div className="flex items-center justify-between gap-3">
              <span className="font-semibold text-zinc-950">{fee.number ? interpolate(t.number, { number: fee.number }) : t.notSent}</span>
              {badge(fee.state)}
            </div>
            <p className="m-0 text-right text-[15px] font-semibold tabular-nums text-zinc-950">{euros(fee.totalCents)}</p>
            {dueLine(fee)}
            {links(fee)}
            {connected && isSent(fee) && OPEN.includes(fee.state) && <DueDateForm invoiceId={fee.id} due={fee.dueOn} copy={t} />}
          </div>
        )}

        {restLater && <p className="m-0 text-zinc-600">{t.restLater}</p>}

        {live && (
          <div className={`flex flex-col gap-2 ${fee ? "border-t border-zinc-100 pt-4" : ""}`}>
            {live.part === "rest" && <p className="m-0 text-xs font-semibold uppercase tracking-wider text-zinc-500">{t.restInvoice}</p>}
            <div className="flex items-center justify-between gap-3">
              <span className="font-semibold text-zinc-950">{live.number ? interpolate(t.number, { number: live.number }) : t.notSent}</span>
              {badge(live.state)}
            </div>
            <p className="m-0 text-right text-[15px] font-semibold tabular-nums text-zinc-950">{euros(live.totalCents ?? bookingCents)}</p>
            {dueLine(live)}
            {links(live)}
            {connected && sent && OPEN.includes(live.state) && <DueDateForm invoiceId={live.id} due={live.dueOn} copy={t} />}
          </div>
        )}

        {errorText && (
          <div className="flex flex-col gap-2 rounded-lg bg-red-50 p-3 text-[13px] text-red-900 ring-1 ring-inset ring-red-200">
            <p className="m-0 flex gap-2">
              <AlertIcon className="mt-0.5 shrink-0 text-red-600" />
              <span>{errorText}</span>
            </p>
            {error?.startsWith("billing_missing") && partner && (
              <Link className="font-medium underline" href={`/admin/corporate/${partner.id}/billing`}>
                {t.billingLink}
              </Link>
            )}
          </div>
        )}

        {differs && live && connected && (
          <div className="flex flex-col gap-3 rounded-lg bg-amber-50 p-3 text-[13px] text-amber-950 ring-1 ring-inset ring-amber-200">
            <p className="m-0 font-medium">{interpolate(t.priceChanged, { booking: euros(bookingCents), invoice: euros(live.totalCents) })}</p>
          </div>
        )}

        {live && sent && r.status === "cancelled" && connected && (
          <CreditForm
            requestId={r.id}
            copy={t}
            paid={live.state === "paid"}
            total={euros(live.totalCents)}
            // The rest of the fare has no fee line to keep: the fee is on its own invoice, which stands
            serviceFee={live.part !== "rest" && r.paymentPlan && r.priceEstimate?.fee ? euros(serviceFeeCents(r.priceEstimate)) : undefined}
          />
        )}

        {fee && isSent(fee) && r.status === "cancelled" && connected && <CreditFeeForm requestId={r.id} copy={t} total={euros(fee.totalCents)} />}

        {credits.filter((row) => Boolean(row.number) || (row.totalCents != null && row.totalCents !== 0) || Boolean(row.lastError)).map((row) => {
          // Money owed back: the credit is still open (negative), which happens only when the customer had already paid.
          // An unpaid invoice is settled against its credit instead, which leaves both "paid" and nothing to refund.
          const paidBack = row.unpaidCents != null && row.unpaidCents < 0 ? -row.unpaidCents : 0;
          return (
            <div key={row.id} className="flex flex-col gap-2 border-t border-zinc-100 pt-4">
              <div className="flex items-center justify-between gap-3">
                <span className="font-semibold text-zinc-950">{row.number ? interpolate(t.credit, { number: row.number }) : t.creditNotSent}</span>
                {row.number ? badge("credited") : null}
              </div>
              <p className="m-0 text-[13px] text-zinc-600">
                {interpolate(t.creditAmount, { amount: euros(row.totalCents == null ? null : -row.totalCents) })}
                {row.feeCents ? ` · ${interpolate(t.feeKept, { amount: euros(row.feeCents) })}` : ""}
              </p>
              {paidBack > 0 && (
                <p className="m-0 text-[13px] font-medium text-amber-800">
                  {interpolate(mollieConfigured() ? t.refundOwedMollie : t.refundOwed, { amount: euros(paidBack) })}
                </p>
              )}
              {row.lastError && <p className="m-0 text-[13px] text-red-700">{interpolate(t.error, { detail: row.lastError.replace(/^rejected:\s*/, "") })}</p>}
              {links(row)}
            </div>
          );
        })}

        {earlier.length > 0 && (
          <details className="border-t border-zinc-100 pt-4 text-[13px] text-zinc-600">
            <summary className="cursor-pointer font-medium text-zinc-800">{t.earlier}</summary>
            <ul className="m-0 mt-2 list-none p-0">
              {earlier.map((row) => (
                <li key={row.id}>
                  {row.number ?? row.reference} · {stateLabel(row.state)} · {euros(row.totalCents)}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </Card>
  );
}
