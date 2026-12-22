"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AdminDrawer } from "@/app/(admin)/admin/_components/admin-drawer";
import { AdminModal } from "@/app/(admin)/admin/_components/admin-modal";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import { formatCurrency } from "@/lib/pricing/rates";
import { ActionForm } from "../../../_components/action-feedback";

type HubCopy = Dictionary["admin"]["corporate"]["hub"];

type PartnerBooking = {
  id: string;
  reference: string;
  passengerName: string;
  pickupDate: string;
  amount: number;
};

type PartnerProfile = {
  id: string;
  companyName: string;
  kvkNumber: string;
  kvrNumber: string;
  bookerName: string;
  totalSpend: number;
  totalTrips: number;
  avgTripValue: number;
  topVehicle: string;
  preferredContact: string;
  paymentTermsDays: number | string;
  requestedPaymentTermsDays: number | null;
  billing: {
    street: string;
    postcode: string;
    city: string;
    country: string;
    vatNumber: string;
    invoiceEmail: string;
  } | null;
  recentBookings: PartnerBooking[];
};

export function PartnerProfileClient({ partner, copy }: { partner: PartnerProfile; copy: HubCopy }) {
  // Manage which drawer or modal is active
  const router = useRouter();
  const [activeDrawer, setActiveDrawer] = useState<"bookings" | "billing" | null>(null);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);

  // Check if data exists for conditional drawer triggers
  const hasBookings = partner.recentBookings && partner.recentBookings.length > 0;
  const billing = partner.billing ?? { street: "", postcode: "", city: "", country: "", vatNumber: "", invoiceEmail: "" };
  const hasBillingData = Boolean(
    partner.totalSpend > 0 ||
    (partner.kvkNumber && partner.kvkNumber !== "—") ||
    billing.street ||
    billing.vatNumber ||
    billing.invoiceEmail,
  );

  return (
    <div className="p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Top Header & Action Buttons */}
      <div className="flex items-center justify-between border-b border-zinc-200 pb-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-zinc-950">{partner.companyName}</h1>
          <p className="text-xs text-zinc-500 mt-0.5">{interpolate(copy.bookerLine, { kvk: partner.kvkNumber, name: partner.bookerName })}</p>
        </div>

        <div className="flex items-center gap-2">
          {/* Edit Profile Button -> Opens Modal */}
          <button
            onClick={() => setIsEditModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-semibold text-zinc-700 shadow-xs hover:bg-zinc-50 transition-colors"
          >
            {copy.editProfile}
          </button>

          {/* Bookings Button -> Opens Drawer ONLY IF bookings exist */}
          {hasBookings && (
            <button
              onClick={() => setActiveDrawer("bookings")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-semibold text-zinc-700 shadow-xs hover:bg-zinc-50 transition-colors"
            >
              {interpolate(copy.viewBookings, { count: partner.recentBookings.length })}
            </button>
          )}

          {/* Billing Button -> Opens Drawer ONLY IF billing/spend data exists */}
          {hasBillingData && (
            <button
              onClick={() => setActiveDrawer("billing")}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-semibold text-zinc-700 shadow-xs hover:bg-zinc-50 transition-colors"
            >
              {copy.billingVat}
            </button>
          )}
        </div>
      </div>

      {/* Profile Dashboard Overview Grids */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-xs space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wider text-zinc-500">{copy.totalTrips}</p>
          <p className="text-2xl font-bold tracking-tight text-zinc-950">{partner.totalTrips}</p>
        </div>
        <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-xs space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wider text-zinc-500">{copy.avgTrip}</p>
          <p className="text-2xl font-bold tracking-tight text-zinc-950">{formatCurrency(partner.avgTripValue)}</p>
        </div>
        <div className="rounded-xl border border-zinc-950 bg-zinc-950 text-white p-5 shadow-xs space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">{copy.totalSpend}</p>
          <p className="text-2xl font-bold tracking-tight">{formatCurrency(partner.totalSpend)}</p>
        </div>
        <div className="rounded-xl border border-zinc-200 bg-white p-5 shadow-xs space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wider text-zinc-500">{copy.preferredVehicle}</p>
          <p className="text-lg font-bold tracking-tight text-zinc-950 truncate">{partner.topVehicle}</p>
        </div>
      </div>

      <ActionForm
        action={async (formData) => {
          const terms = String(formData.get("paymentTermsDays") ?? "");
          if (terms !== "3" && terms !== "7") return { error: "Payment terms must be 3 or 7 days." };
          const response = await fetch(`/api/admin/corporate/${partner.id}`, { method: "PATCH", body: formData });
          const result = await response.json().catch(() => ({ error: "Changes were not saved." })) as { error?: string };
          if (!response.ok) return { error: result.error ?? "Changes were not saved." };
          return { ok: true };
        }}
        success="Changes saved!"
        className="grid grid-cols-1 gap-4 md:grid-cols-[1fr_1fr_auto] md:items-end"
      >
        <input type="hidden" name="id" value={partner.id} />
        <label className="rounded-xl border border-zinc-200 bg-white p-5 shadow-xs text-xs font-semibold uppercase tracking-wider text-zinc-500">
          {copy.preferredMethod}
          <select name="preferredContact" defaultValue={partner.preferredContact ?? ""} className="mt-2 block h-10 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm font-medium normal-case tracking-normal text-zinc-950">
            <option value="">{copy.notSet}</option>
            <option value="email">{copy.methodEmail}</option>
            <option value="phone">{copy.methodPhone}</option>
            <option value="whatsapp">{copy.methodWhatsapp}</option>
          </select>
        </label>
        <label className="rounded-xl border border-zinc-200 bg-white p-5 shadow-xs text-xs font-semibold uppercase tracking-wider text-zinc-500">
          {copy.paymentWindow}
          <select name="paymentTermsDays" defaultValue={partner.paymentTermsDays === 3 || partner.paymentTermsDays === 7 ? String(partner.paymentTermsDays) : ""} required className="mt-2 block h-10 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm font-medium normal-case tracking-normal text-zinc-950">
            <option value="" disabled>Choose 3 or 7 days</option>
            <option value="3">{copy.days3}</option>
            <option value="7">{copy.days7}</option>
          </select>
          {partner.requestedPaymentTermsDays && !partner.paymentTermsDays ? (
            <span className="mt-2 block text-xs font-medium normal-case tracking-normal text-amber-800">{interpolate(copy.requestedWindow, { days: partner.requestedPaymentTermsDays })}</span>
          ) : null}
        </label>
        <button className="inline-flex h-10 items-center justify-center rounded-lg bg-zinc-950 px-4 text-xs font-semibold text-white hover:bg-zinc-800">
          {copy.save}
        </button>
      </ActionForm>

      {/* --- BOOKINGS SIDEBAR DRAWER --- */}
      <AdminDrawer
        isOpen={activeDrawer === "bookings"}
        onClose={() => setActiveDrawer(null)}
        title={interpolate(copy.bookingsTitle, { company: partner.companyName })}
        subtitle={copy.bookingsSubtitle}
      >
        <div className="space-y-4">
          <div className="flex justify-end">
            <Link
              href={`/admin/corporate/${partner.id}/bookings`}
              className="text-xs font-medium text-sky-700 hover:underline"
            >
              {copy.openFull}
            </Link>
          </div>

          <div className="rounded-xl border border-zinc-200 bg-white overflow-hidden">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-100 bg-zinc-50/50 text-[11px] uppercase tracking-wider text-zinc-500">
                <tr>
                  <th className="px-4 py-3 font-semibold">{copy.colReference}</th>
                  <th className="px-4 py-3 font-semibold">{copy.colPassenger}</th>
                  <th className="px-4 py-3 font-semibold text-right">{copy.colAmount}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {partner.recentBookings.map((b) => (
                  <tr
                    key={b.id}
                    className="cursor-pointer hover:bg-zinc-50/50"
                    onClick={() => router.push(`/admin/requests/${b.id}`)}
                  >
                    <td className="px-4 py-3 font-mono text-sky-700 font-bold">{b.reference}</td>
                    <td className="px-4 py-3">
                      <p className="font-semibold text-zinc-900">{b.passengerName}</p>
                      <p className="text-[11px] text-zinc-400">{b.pickupDate}</p>
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold">{formatCurrency(b.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </AdminDrawer>

      {/* --- BILLING SIDEBAR DRAWER --- */}
      <AdminDrawer
        isOpen={activeDrawer === "billing"}
        onClose={() => setActiveDrawer(null)}
        title={interpolate(copy.billingTitle, { company: partner.companyName })}
        subtitle={copy.billingSubtitle}
      >
        <div className="space-y-4">
          <div className="flex justify-end">
            <Link
              href={`/admin/corporate/${partner.id}/billing`}
              className="text-xs font-medium text-sky-700 hover:underline"
            >
              {copy.openFull}
            </Link>
          </div>

          <div className="rounded-xl border border-zinc-200 bg-white p-4 space-y-3">
            {!(billing.street || billing.postcode || billing.city || billing.vatNumber || billing.invoiceEmail) && (
              <p className="text-xs text-zinc-500">{copy.billingEmpty}</p>
            )}
            {[
              [copy.billingStreet, billing.street],
              [copy.billingPostcode, billing.postcode],
              [copy.billingCity, billing.city],
              [copy.billingCountry, billing.street ? billing.country : ""],
              [copy.billingVatNumber, billing.vatNumber],
              [copy.billingEmail, billing.invoiceEmail],
              [copy.kvkNumber, partner.kvkNumber],
              [copy.kvrNumber, partner.kvrNumber],
              [copy.ytdSpend, formatCurrency(partner.totalSpend)],
            ]
              .filter(([, value]) => value && value !== "—")
              .map(([label, value]) => (
                <p key={label} className="text-xs"><strong className="text-zinc-950">{label}:</strong> {value}</p>
              ))}
          </div>
        </div>
      </AdminDrawer>

      {/* --- EDIT PROFILE MODAL --- */}
      <AdminModal
        isOpen={isEditModalOpen}
        onClose={() => setIsEditModalOpen(false)}
        title={interpolate(copy.editTitle, { company: partner.companyName })}
        subtitle={copy.editSubtitle}
      >
        <div className="space-y-4 text-xs">
          <div>
            <label className="block font-medium text-zinc-700 mb-1">{copy.companyName}</label>
            <input
              type="text"
              defaultValue={partner.companyName}
              className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-950"
            />
          </div>
          <div>
            <label className="block font-medium text-zinc-700 mb-1">{copy.kvkNumber}</label>
            <input
              type="text"
              name="kvk"
              defaultValue={partner.kvkNumber === "—" ? "" : partner.kvkNumber}
              maxLength={8}
              inputMode="numeric"
              onChange={(event) => {
                event.currentTarget.value = event.currentTarget.value.replace(/\D/g, "").slice(0, 8);
              }}
              className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-950"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              onClick={() => setIsEditModalOpen(false)}
              className="rounded-lg border border-zinc-200 px-3 py-1.5 font-medium text-zinc-600 hover:bg-zinc-50"
            >
              {copy.cancel}
            </button>
            <button
              onClick={() => setIsEditModalOpen(false)}
              className="rounded-lg bg-zinc-950 px-3 py-1.5 font-medium text-white hover:bg-zinc-800"
            >
              {copy.save}
            </button>
          </div>
        </div>
      </AdminModal>
    </div>
  );
}