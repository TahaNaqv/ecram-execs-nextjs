"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { SearchIcon, PlusIcon, XIcon, BriefcaseIcon } from "../../_components/icons";
import type { CorporatePartnerRow } from "@/lib/admin/live-queries";
import { deleteCorporatePartner } from "@/lib/admin/corporate-actions";
import { refreshOnce } from "@/lib/nav/refresh-once";
import { E164, PAY_AT_BOOKING, PAYMENT_TERMS_MESSAGE, billingEmailSchema, corporateVatLiveError, kvkLiveError, maskCorporateVat, maskCountry, maskKvk, parsePaymentTerms, paymentTermsFormValue } from "@/lib/validation/partner-fields";
import { AgreementAndSetup, AuthorisedUsersPanel } from "./corporate-drawer-ops";
import { AdminPhoneField } from "../../_components/admin-phone-field";
import { formatEuro, formatPickup, STATUS_STYLE } from "@/lib/admin/format";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import { interpolate } from "@/lib/i18n/interpolate";
import type { RequestStatus } from "@/lib/quotes/constants";
import { pushToast } from "../../_components/action-feedback";
import { LIST_PAGE_SIZE, ListPagination, useListPage } from "../../_components/list-pagination";

type HubCopy = Dictionary["admin"]["corporate"]["hub"];

/** A plain text box. Chromium will not move a caret through type=email, and overflow on the input stops arrow keys from scrolling the value. */
const emailField =
  "box-border w-full min-w-0 max-w-full bg-white text-zinc-900 [text-overflow:clip] focus:outline-none focus:ring-2 focus:ring-black/5";
const phoneError = "Enter the phone in international format, starting with + and the country code.";

/** The partner's payment window: 3 or 7 days, or null when the team withdrew its terms (it pays at booking). */
const termsOf = (partner: { paymentTermsDays: number | null }): number | null => partner.paymentTermsDays;

function BillingPanel({ partner, copy }: { partner: CorporatePartnerRow; copy: HubCopy }) {
  const billing = partner.billing;
  const filled = Boolean(billing.street || billing.postcode || billing.city || billing.vatNumber || billing.invoiceEmail);
  const lines: [string, string][] = filled
    ? [
        [copy.billingStreet, billing.street],
        [copy.billingPostcode, billing.postcode],
        [copy.billingCity, billing.city],
        [copy.billingCountry, billing.country],
        [copy.billingVatNumber, billing.vatNumber],
        [copy.billingEmail, billing.invoiceEmail],
        [copy.kvkNumber, partner.kvk],
      ]
    : [[copy.kvkNumber, partner.kvk]];
  return (
    <div className="space-y-3 rounded-xl border border-zinc-200 bg-zinc-50 p-4">
      <h4 className="text-xs font-semibold text-zinc-900">{copy.billingLedger}</h4>
      {!filled && <p className="text-[11px] text-zinc-500">{copy.billingEmpty}</p>}
      <dl className="m-0 space-y-2">
        {lines.filter(([, value]) => value && value !== "—").map(([label, value]) => (
          <div key={label}>
            <dt className="text-[11px] font-semibold text-zinc-950">{label}</dt>
            <dd className="m-0 text-[11px] text-zinc-600">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function CorporateDirectoryHub({
  initialPartners = [],
  copy,
  statuses,
  introducers = [],
  fleet = [],
  openPartnerId = null,
}: {
  initialPartners: CorporatePartnerRow[];
  copy: HubCopy;
  statuses: Dictionary["admin"]["statuses"];
  introducers?: { id: string; name: string; active: boolean }[];
  fleet?: { key: string; name: string }[];
  openPartnerId?: string | null;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [partners, setPartners] = useState<CorporatePartnerRow[]>(initialPartners);
  const [partnerSource, setPartnerSource] = useState(initialPartners);
  const [searchQuery, setSearchQuery] = useState("");

  // Selected partner for the right-side profile sidebar drawer
  const [selectedPartner, setSelectedPartner] = useState<CorporatePartnerRow | null>(null);
  
  // Sub-drawers/modals inside the profile sidebar
  const [activeTabDrawer, setActiveTabDrawer] = useState<"bookings" | "billing" | "edit" | "users" | null>(null);

  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [addKvk, setAddKvk] = useState("");
  const [addVat, setAddVat] = useState("");
  const [addCountry, setAddCountry] = useState("NL");
  const [editKvk, setEditKvk] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [partnerToDelete, setPartnerToDelete] = useState<CorporatePartnerRow | null>(null);

  if (initialPartners !== partnerSource) {
    setPartnerSource(initialPartners);
    setPartners(initialPartners);
    setSelectedPartner((current) => (current ? initialPartners.find((p) => p.id === current.id) ?? null : null));
  }

  useEffect(() => {
    refreshOnce(router);
  }, [router]);

  const [openedFromQuery, setOpenedFromQuery] = useState<string | null>(null);
  if (openPartnerId && openedFromQuery !== openPartnerId) {
    const match = partners.find((partner) => partner.id === openPartnerId);
    if (match) {
      setOpenedFromQuery(openPartnerId);
      setSelectedPartner(match);
      setEditKvk(maskKvk(match.kvk === "—" ? "" : match.kvk, match.billing.country || "NL"));
      setFieldErrors({});
      setActiveTabDrawer("edit");
    }
  }
  if (!openPartnerId && openedFromQuery) setOpenedFromQuery(null);

  const closeDrawer = () => {
    setSelectedPartner(null);
    if (openPartnerId) router.replace("/admin/corporate");
  };

  const filteredPartners = partners.filter((p) => {
    const matchesSearch =
      p.companyName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      p.kvk.toLowerCase().includes(searchQuery.toLowerCase()) ||
      p.bookerName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      p.email.toLowerCase().includes(searchQuery.toLowerCase());
    return matchesSearch;
  });

  const { page, pages, from, to, total, slice: paginatedPartners, setPage } = useListPage(filteredPartners, LIST_PAGE_SIZE);

  const handleAddPartner = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setAddError(null);
    const formElement = e.currentTarget;
    const formData = new FormData(formElement);

    const phone = String(formData.get("phone") ?? "");
    if (!E164.test(phone)) {
      setAddError(phoneError);
      return;
    }
    const kvkIssue = kvkLiveError(String(formData.get("kvk") ?? ""), addCountry || "NL");
    const vatIssue = corporateVatLiveError(maskCorporateVat(String(formData.get("vatNumber") ?? "")));
    if (kvkIssue || vatIssue) {
      setFieldErrors({ kvk: kvkIssue, vatNumber: vatIssue });
      setAddError(kvkIssue || vatIssue);
      return;
    }
    startTransition(async () => {
      const response = await fetch("/api/admin/corporate", { method: "POST", body: formData });
      const res = await response.json().catch(() => ({ error: copy.createFailed })) as { error?: string; warning?: string; fields?: Record<string, string> };
      if (!response.ok) {
        setFieldErrors(res.fields ?? {});
        setAddError(res.error || copy.createFailed);
        return;
      }
      setIsAddModalOpen(false);
      pushToast(res && "warning" in res && res.warning ? res.warning : "Account created. The setup link was emailed.");
      refreshOnce(router, true);
    });
  };

  const handleDeletePartner = (id: string) => {
    startTransition(async () => {
      const res = await deleteCorporatePartner(id);
      if (res && !res.ok) {
        alert(res.error || "Failed to delete account");
        return;
      }
      setPartners((prev) => prev.filter((p) => p.id !== id));
      setSelectedPartner(null);
      setPartnerToDelete(null);
      pushToast("Partner removed!");
      refreshOnce(router);
    });
  };

  const handleUpdatePartner = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!selectedPartner) return;
    const formElement = e.currentTarget;
    const formData = new FormData(formElement);
    formData.set("id", selectedPartner.id);

    const phone = String(formData.get("phone") ?? "");
    if (!E164.test(phone)) {
      pushToast(phoneError, false);
      return;
    }
    const kvkIssue = kvkLiveError(String(formData.get("kvk") ?? ""), selectedPartner?.billing.country || "NL");
    const terms = String(formData.get("paymentTermsDays") ?? "").trim().toLowerCase();
    const termsOk = parsePaymentTerms(terms).ok;
    const billingEmail = String(formData.get("billingEmail") ?? "").trim().toLowerCase();
    formData.set("billingEmail", billingEmail);
    const billingIssue = billingEmailSchema.safeParse(billingEmail);
    if (kvkIssue || !termsOk || !billingIssue.success) {
      const billingError = billingIssue.success ? "" : "Enter a valid billing email.";
      setFieldErrors({
        kvk: kvkIssue,
        paymentTermsDays: termsOk ? "" : PAYMENT_TERMS_MESSAGE,
        billingEmail: billingError,
      });
      pushToast(kvkIssue || billingError || PAYMENT_TERMS_MESSAGE, false);
      return;
    }
    startTransition(async () => {
      const response = await fetch(`/api/admin/corporate/${selectedPartner.id}`, { method: "PATCH", body: formData });
      const res = await response.json().catch(() => ({ error: "Changes were not saved." })) as { error?: string; fields?: Record<string, string> };
      if (!response.ok) {
        setFieldErrors(res.fields ?? {});
        pushToast(res.error || "Changes were not saved.", false);
        return;
      }
      pushToast("Changes saved!");
      refreshOnce(router);
    });
  };

  return (
    <div className="w-full relative">
      {/* Corporate Partner Management Table */}
      <div className="rounded-2xl border border-zinc-200 bg-white shadow-sm overflow-hidden flex flex-col w-full">
        {/* Top Controls Bar */}
        <div className="p-5 border-b border-zinc-100 flex flex-wrap items-center justify-between gap-4 bg-zinc-50/50">
          <div className="relative flex-1 min-w-[260px] max-w-md">
            <span className="absolute inset-y-0 left-0 flex items-center pl-3 text-zinc-400">
              <SearchIcon size={16} />
            </span>
            <input
              type="text"
              placeholder={copy.searchPlaceholder}
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPage(1);
              }}
              className="w-full bg-white border border-zinc-200 rounded-xl pl-9 pr-4 py-2.5 text-xs text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5"
            />
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setAddError(null);
                setIsAddModalOpen(true);
              }}
              className="bg-black hover:bg-zinc-800 text-white font-semibold text-xs px-4 py-2.5 rounded-xl transition shadow-sm flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <PlusIcon size={14} /> {copy.addPartner}
            </button>
          </div>
        </div>

        {/* Table */}
        <div className="overflow-x-auto w-full">
          {paginatedPartners.length === 0 ? (
            <div className="p-12 text-center text-xs text-zinc-500">
              <div className="grid size-12 place-items-center rounded-2xl bg-zinc-100 mx-auto mb-3 text-zinc-400">
                <BriefcaseIcon size={20} />
              </div>
              <p className="font-semibold text-zinc-900 text-sm">{copy.emptyTitle}</p>
              <p className="mt-1 text-zinc-500">{copy.emptyNote}</p>
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-100 bg-zinc-50/80 text-[11px] uppercase tracking-wider text-zinc-500 font-semibold">
                <tr>
                  <th className="px-6 py-4">{copy.colCompany}</th>
                  <th className="px-6 py-4">{copy.colKvk}</th>
                  <th className="px-6 py-4">{copy.colBooker}</th>
                  <th className="px-6 py-4 text-right">{copy.colSpend}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {paginatedPartners.map((partner) => (
                  <tr
                    key={partner.id}
                    onClick={() => {
                      setSelectedPartner(partner);
                      setEditKvk(maskKvk(partner.kvk === "—" ? "" : partner.kvk, partner.billing.country || "NL"));
                      setFieldErrors({});
                      setActiveTabDrawer("edit");
                    }}
                    className="hover:bg-zinc-50/80 transition-colors cursor-pointer group"
                  >
                    <td className="px-6 py-4 font-semibold text-zinc-950">
                      <div className="flex items-center gap-3">
                        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-zinc-100 text-zinc-900 font-mono text-[11px] font-bold group-hover:bg-black group-hover:text-white transition-colors">
                          {partner.companyName.substring(0, 2).toUpperCase()}
                        </span>
                        <span className="text-sm">{partner.companyName}</span>
                      </div>
                    </td>
                    <td className="px-6 py-4 font-mono text-zinc-600">{partner.kvk}</td>
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-3">
                        <div className="size-8 shrink-0 rounded-full bg-zinc-200 flex items-center justify-center text-[11px] font-bold text-zinc-700">
                          {partner.bookerName.split(" ").map((n) => n[0]).slice(0, 2).join("")}
                        </div>
                        <div>
                          <p className="font-medium text-zinc-900">{partner.bookerName}</p>
                          <p className="text-[11px] text-zinc-500">({partner.bookerRole})</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4 text-right font-mono font-medium text-zinc-900">
                      {formatEuro(partner.totalSpend)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <ListPagination
          page={page}
          pages={pages}
          from={from}
          to={to}
          total={total}
          onPage={setPage}
          pageSize={LIST_PAGE_SIZE}
          noun={total === 1 ? "partner" : "partners"}
        />
      </div>

      {/* --- RIGHT-SIDE PROFILE SIDEBAR DRAWER --- */}
      {selectedPartner && (
        <div className="fixed inset-0 z-50 flex justify-end bg-zinc-950/40 backdrop-blur-xs animate-fade-in">
          <div className="bg-white border-l border-zinc-200 w-full max-w-xl h-full p-6 shadow-2xl flex flex-col justify-between overflow-y-auto">
            <div className="space-y-6">
              {/* Drawer Header & Action Buttons */}
              <div className="flex items-center justify-between pb-4 border-b border-zinc-100">
                <div>
                  <h2 className="text-xl font-bold tracking-tight text-zinc-950">{selectedPartner.companyName}</h2>
                  <p className="mt-1 text-xs text-zinc-500">
                    {interpolate(copy.bookerLine, { kvk: selectedPartner.kvk, name: selectedPartner.bookerName })}
                  </p>
                </div>
                <button
                  onClick={closeDrawer}
                  className="text-zinc-400 hover:text-zinc-900 p-1.5 rounded-lg hover:bg-zinc-100 cursor-pointer"
                >
                  <XIcon size={18} />
                </button>
              </div>

              {/* Conditional Quick Action Buttons */}
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => {
                    if (selectedPartner) setEditKvk(maskKvk(selectedPartner.kvk === "—" ? "" : selectedPartner.kvk, selectedPartner.billing.country || "NL"));
                    setFieldErrors({});
                    setActiveTabDrawer(activeTabDrawer === "edit" ? null : "edit");
                  }}
                  className={`rounded-full border px-4 py-2 text-xs font-semibold transition-colors ${
                    activeTabDrawer === "edit"
                      ? "border-zinc-950 bg-zinc-950 text-white"
                      : "border-zinc-200 bg-white text-zinc-800 hover:bg-zinc-50"
                  }`}
                >
                  {activeTabDrawer === "edit" ? copy.viewOverview : copy.editProfile}
                </button>

                <button
                  type="button"
                  onClick={() => setActiveTabDrawer("bookings")}
                  className={`rounded-full border px-4 py-2 text-xs font-semibold transition-colors ${
                    activeTabDrawer === "bookings"
                      ? "border-zinc-950 bg-zinc-950 text-white"
                      : "border-zinc-200 bg-white text-zinc-800 hover:bg-zinc-50"
                  }`}
                >
                  {interpolate(copy.viewBookings, { count: selectedPartner.bookings?.length || selectedPartner.activeBookings })}
                </button>

                <button
                  type="button"
                  onClick={() => setActiveTabDrawer("billing")}
                  className={`rounded-full border px-4 py-2 text-xs font-semibold transition-colors ${
                    activeTabDrawer === "billing"
                      ? "border-zinc-950 bg-zinc-950 text-white"
                      : "border-zinc-200 bg-white text-zinc-800 hover:bg-zinc-50"
                  }`}
                >
                  {copy.billingVat}
                </button>

                <button
                  type="button"
                  onClick={() => setActiveTabDrawer("users")}
                  className={`rounded-full border px-4 py-2 text-xs font-semibold transition-colors ${
                    activeTabDrawer === "users"
                      ? "border-zinc-950 bg-zinc-950 text-white"
                      : "border-zinc-200 bg-white text-zinc-800 hover:bg-zinc-50"
                  }`}
                >
                  {copy.authorisedUsers}
                </button>
              </div>

              {/* Conditional Sub-views inside the sidebar drawer */}
              {activeTabDrawer === "bookings" ? (
                <div className="rounded-2xl border border-zinc-200 bg-zinc-50 p-5">
                  <div className="mb-4 flex items-start justify-between gap-3">
                    <div>
                      <h4 className="text-sm font-bold text-zinc-950">{copy.recentBookings}</h4>
                      <p className="mt-0.5 text-[11px] text-zinc-500">{interpolate(copy.recentBookingsNote, { company: selectedPartner.companyName })}</p>
                    </div>
                    <Link href={`/admin/corporate/${selectedPartner.id}/bookings`} className="shrink-0 text-[11px] font-medium text-sky-700 hover:underline">
                      {copy.openFull}
                    </Link>
                  </div>
                  {(selectedPartner.bookings ?? []).length === 0 ? (
                    <p className="rounded-lg border border-zinc-200 bg-white px-4 py-6 text-center text-xs text-zinc-500">{copy.noBookings}</p>
                  ) : (
                    <ul className="m-0 flex list-none flex-col gap-2 p-0">
                      {selectedPartner.bookings.map((booking) => {
                        const route = [booking.collection, booking.destination].filter(Boolean).join(" → ");
                        const status = booking.status as RequestStatus;
                        return (
                          <li key={booking.id}>
                            <Link href={`/admin/requests/${booking.id}`} className="block rounded-lg border border-zinc-200 bg-white p-3 no-underline hover:bg-zinc-50">
                              <span className="flex items-center justify-between gap-3">
                                <span className="font-mono text-xs font-bold text-sky-700">{booking.reference}</span>
                                <span className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${STATUS_STYLE[status] ?? "bg-zinc-100 text-zinc-700 ring-zinc-200"}`}>
                                  {statuses[status] ?? booking.status}
                                </span>
                              </span>
                              <span className="mt-1.5 block text-xs font-medium text-zinc-950">{route || booking.passengerName}</span>
                              <span className="mt-0.5 block text-[11px] text-zinc-500">
                                {[booking.pickupAt ? formatPickup(booking.pickupAt) : null, formatEuro(booking.amount), booking.passengerName].filter(Boolean).join(" · ")}
                              </span>
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              ) : activeTabDrawer === "billing" ? (
                <BillingPanel partner={selectedPartner} copy={copy} />
              ) : activeTabDrawer === "users" ? (
                <AuthorisedUsersPanel key={selectedPartner.id} partner={selectedPartner} copy={copy} />
              ) : activeTabDrawer === "edit" ? (
                <form key={selectedPartner.id} onSubmit={handleUpdatePartner} className="rounded-2xl border border-zinc-200 bg-zinc-50 p-5 text-xs">
                  <h4 className="mb-4 text-sm font-bold text-zinc-950">{copy.editDetails}</h4>

                  <div>
                    <label className="mb-1.5 block font-medium text-zinc-800">{copy.companyLegalName}</label>
                    <input
                      type="text"
                      name="companyName"
                      defaultValue={selectedPartner.companyName}
                      className="h-10 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5"
                    />
                  </div>

                  <div className="mt-4 grid grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1.5 block font-medium text-zinc-800">{copy.colKvk}</label>
                      <input
                        type="text"
                        name="kvk"
                        maxLength={(selectedPartner?.billing.country || "NL").toUpperCase() === "NL" ? 8 : 32}
                        inputMode={(selectedPartner?.billing.country || "NL").toUpperCase() === "NL" ? "numeric" : "text"}
                        placeholder={(selectedPartner?.billing.country || "NL").toUpperCase() === "NL" ? "12345678" : undefined}
                        title={(selectedPartner?.billing.country || "NL").toUpperCase() === "NL" ? "Enter a KvK number of 8 digits." : "Registration number may contain letters, digits, spaces, and hyphens."}
                        value={editKvk}
                        onChange={(event) => {
                          const country = selectedPartner?.billing.country || "NL";
                          const next = maskKvk(event.target.value, country);
                          setEditKvk(next);
                          setFieldErrors((current) => ({ ...current, kvk: kvkLiveError(next, country) }));
                        }}
                        aria-invalid={Boolean(fieldErrors.kvk || kvkLiveError(editKvk, selectedPartner?.billing.country || "NL"))}
                        className={`h-10 w-full rounded-lg border bg-white px-3 font-mono text-sm text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5 ${fieldErrors.kvk || kvkLiveError(editKvk, selectedPartner?.billing.country || "NL") ? "border-red-500" : "border-zinc-200"}`}
                      />
                      {fieldErrors.kvk || kvkLiveError(editKvk, selectedPartner?.billing.country || "NL") ? <p className="mt-1 text-xs text-red-600">{fieldErrors.kvk || kvkLiveError(editKvk, selectedPartner?.billing.country || "NL")}</p> : null}
                    </div>
                    <div>
                      <label className="mb-1.5 block font-medium text-zinc-800">{copy.preferredVehicle}</label>
                      <select
                        name="preferredVehicle"
                        defaultValue={selectedPartner.preferredVehicleKey ?? ""}
                        className="h-10 w-full cursor-pointer rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5"
                      >
                        <option value="">{copy.vehicleUnset}</option>
                        {fleet.map((vehicle) => (
                          <option key={vehicle.key} value={vehicle.key}>{vehicle.name}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="mt-4 grid grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1.5 block font-medium text-zinc-800">{copy.preferredMethod}</label>
                      <select
                        name="preferredContact"
                        defaultValue={selectedPartner.preferredContact ?? ""}
                        className="h-10 w-full cursor-pointer rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5"
                      >
                        <option value="">{copy.notSet}</option>
                        <option value="email">{copy.methodEmail}</option>
                        <option value="phone">{copy.methodPhone}</option>
                        <option value="whatsapp">{copy.methodWhatsapp}</option>
                      </select>
                    </div>
                    <div className="col-span-2">
                      <label className="mb-1.5 block font-medium text-zinc-800">Introducer</label>
                      <select
                        name="introducerId"
                        defaultValue={selectedPartner.introducerId ?? ""}
                        className="h-10 w-full cursor-pointer rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5"
                      >
                        <option value="">{copy.notSet}</option>
                        {introducers.filter((person) => person.active || person.id === selectedPartner.introducerId).map((person) => (
                          <option key={person.id} value={person.id}>{person.name}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1.5 block font-medium text-zinc-800">{copy.paymentWindow}</label>
                      <select
                        name="paymentTermsDays"
                        key={`${selectedPartner.id}:${paymentTermsFormValue(termsOf(selectedPartner))}`}
                        defaultValue={paymentTermsFormValue(termsOf(selectedPartner))}
                        className="h-10 w-full cursor-pointer rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5"
                      >
                        <option value="3">{copy.days3}</option>
                        <option value="7">{copy.days7}</option>
                        <option value={PAY_AT_BOOKING}>{copy.payAtBooking}</option>
                      </select>
                      {selectedPartner.requestedPaymentTermsDays && selectedPartner.requestedPaymentTermsDays !== Number(selectedPartner.paymentTermsDays) ? (
                        <p className="m-0 mt-1.5 text-xs font-medium text-amber-800">{interpolate(copy.requestedWindow, { days: selectedPartner.requestedPaymentTermsDays })}</p>
                      ) : null}
                    </div>
                  </div>

                  <div className="mt-4">
                    <label className="mb-1.5 block font-medium text-zinc-800">{copy.billingEmailField}</label>
                    <input
                      type="email"
                      name="billingEmail"
                      required
                      maxLength={255}
                      defaultValue={selectedPartner.billingEmail}
                      onChange={(event) => {
                        event.currentTarget.value = event.currentTarget.value.toLowerCase();
                        setFieldErrors((current) => ({ ...current, billingEmail: "" }));
                      }}
                      aria-invalid={Boolean(fieldErrors.billingEmail)}
                      className={`h-10 w-full rounded-lg border bg-white px-3 text-sm text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5 ${fieldErrors.billingEmail ? "border-red-500" : "border-zinc-200"}`}
                    />
                    {fieldErrors.billingEmail ? <p className="mt-1 text-xs text-red-600">{fieldErrors.billingEmail}</p> : null}
                  </div>

                  <div className="mt-4 grid grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1.5 block font-medium text-zinc-800">{copy.bookerName}</label>
                      <input
                        type="text"
                        name="bookerName"
                        defaultValue={selectedPartner.bookerName}
                        className="h-10 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5"
                      />
                    </div>
                    <div>
                      <label className="mb-1.5 block font-medium text-zinc-800">{copy.bookerRole}</label>
                      <input
                        type="text"
                        name="bookerRole"
                        defaultValue={selectedPartner.bookerRole}
                        className="h-10 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5"
                      />
                    </div>
                  </div>

                  <div className="mt-4 grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="min-w-0">
                      <label className="mb-1.5 block font-medium text-zinc-800">{copy.bookerEmail}</label>
                      <input
                        type="text"
                        inputMode="email"
                        autoComplete="email"
                        spellCheck={false}
                        name="email"
                        defaultValue={selectedPartner.email}
                        aria-invalid={Boolean(fieldErrors.email)}
                        className={`${emailField} h-10 rounded-lg border px-3 text-sm ${fieldErrors.email ? "border-red-500" : "border-zinc-200"}`}
                      />
                      {fieldErrors.email ? <p className="mt-1 text-xs text-red-600">{fieldErrors.email}</p> : null}
                    </div>
                    <div className="min-w-0">
                      <label className="mb-1.5 block font-medium text-zinc-800">{copy.phone} *</label>
                      <AdminPhoneField key={selectedPartner.id} stored={selectedPartner.phone} required />
                    </div>
                  </div>

                  <div className="mt-5 flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setActiveTabDrawer(null)}
                      className="rounded-lg bg-zinc-200 px-4 py-2 text-xs font-semibold text-zinc-700 hover:bg-zinc-300"
                    >
                      {copy.cancel}
                    </button>
                    <button
                      type="submit"
                      disabled={isPending || Boolean(kvkLiveError(editKvk, "NL"))}
                      className="rounded-lg bg-zinc-950 px-4 py-2 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50"
                    >
                      {copy.save}
                    </button>
                  </div>
                </form>
              ) : null}
              {activeTabDrawer === "edit" ? (
                <AgreementAndSetup
                  partner={selectedPartner}
                  agreementLabel={copy.agreementPdf}
                  viewLabel={copy.viewAgreement}
                  setupLabel={copy.sendSetupLink}
                />
              ) : activeTabDrawer === "users" || activeTabDrawer === "bookings" || activeTabDrawer === "billing" ? null : (
                <>
                  {/* Compact Overview Cards */}
                  <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 space-y-1">
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">{copy.activeBookings}</p>
                      <p className="text-xl font-bold tracking-tight text-zinc-950">{selectedPartner.activeBookings}</p>
                    </div>
                    <div className="rounded-xl border border-zinc-950 bg-zinc-950 text-white p-4 space-y-1">
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">{copy.spendMtd}</p>
                      <p className="text-xl font-bold tracking-tight">{formatEuro(selectedPartner.totalSpend)}</p>
                    </div>
                  </div>

                  {/* Booker Contact Details */}
                  <div className="space-y-3">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">{copy.primaryContact}</h3>
                    <div className="bg-zinc-50 p-4 rounded-xl border border-zinc-200/80 space-y-2 text-xs">
                      <div className="flex justify-between">
                        <span className="text-zinc-500">{copy.name}</span>
                        <span className="font-semibold text-zinc-900">{selectedPartner.bookerName}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-zinc-500">{copy.role}</span>
                        <span className="text-zinc-700">{selectedPartner.bookerRole}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-zinc-500">{copy.email}</span>
                        <span className="font-mono text-zinc-700">{selectedPartner.email}</span>
                      </div>
                      <div className="flex justify-between gap-4">
                        <span className="text-zinc-500">{copy.phoneLabel}</span>
                        <span className="font-mono text-zinc-700">{selectedPartner.phone}</span>
                      </div>
                      <div className="flex justify-between gap-4">
                        <span className="text-zinc-500">{copy.preferredMethod}</span>
                        <span className="font-semibold text-zinc-900">
                          {selectedPartner.preferredContact === "email" ? copy.methodEmail : selectedPartner.preferredContact === "phone" ? copy.methodPhone : selectedPartner.preferredContact === "whatsapp" ? copy.methodWhatsapp : copy.notSet}
                        </span>
                      </div>
                      <div className="flex justify-between gap-4">
                        <span className="text-zinc-500">{copy.paymentWindow}</span>
                        <span className="font-semibold text-zinc-900">
                          {termsOf(selectedPartner) == null ? copy.payAtBooking : termsOf(selectedPartner) === 7 ? copy.days7 : copy.days3}
                        </span>
                      </div>
                      <div className="flex justify-between gap-4">
                        <span className="text-zinc-500">{copy.preferredVehicle}</span>
                        <span className="font-semibold text-zinc-900">{selectedPartner.preferredVehicle === "—" ? copy.vehicleUnset : selectedPartner.preferredVehicle}</span>
                      </div>
                      <div className="flex justify-between gap-4">
                        <span className="text-zinc-500">Introducer</span>
                        <span className="font-semibold text-zinc-900">{selectedPartner.introducerName ?? copy.notSet}</span>
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Bottom Actions */}
            <div className="pt-6 border-t border-zinc-100 flex items-center justify-between">
              <button
                type="button"
                onClick={() => setPartnerToDelete(selectedPartner)}
                className="text-rose-600 hover:bg-rose-50 font-semibold px-3 py-2 rounded-xl text-xs transition cursor-pointer"
              >
                {copy.deleteAccount}
              </button>
              <button
                type="button"
                onClick={closeDrawer}
                className="bg-zinc-100 hover:bg-zinc-200 text-zinc-800 font-semibold px-4 py-2 rounded-xl text-xs transition cursor-pointer"
              >
                {copy.close}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Custom Delete Confirmation Modal with Close (X) Button */}
      {partnerToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/60 backdrop-blur-sm p-4">
          <div className="bg-white border border-zinc-200 rounded-2xl max-w-md w-full p-6 shadow-2xl relative space-y-4">
            <button
              onClick={() => setPartnerToDelete(null)}
              className="absolute top-4 right-4 text-zinc-400 hover:text-zinc-900 p-1 cursor-pointer"
            >
              <XIcon size={18} />
            </button>
            <h3 className="text-base font-semibold text-zinc-950">Delete Corporate Partner</h3>
            <p className="text-xs text-zinc-600 pr-6">
              {copy.deleteConfirm} ({partnerToDelete.companyName})
            </p>
            <div className="pt-3 border-t border-zinc-100 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => handleDeletePartner(partnerToDelete.id)}
                disabled={isPending}
                className="bg-rose-600 hover:bg-rose-500 text-white font-semibold px-5 py-2 rounded-xl text-xs cursor-pointer disabled:opacity-50"
              >
                {isPending ? "Deleting..." : "Confirm Delete"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add New Partner Modal */}
      {isAddModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/60 backdrop-blur-xs p-4">
          <div className="bg-white border border-zinc-200 rounded-2xl max-w-lg w-full max-h-[min(90vh,840px)] overflow-y-auto p-6 shadow-2xl relative">
            <button
              onClick={() => {
                setIsAddModalOpen(false);
                setAddError(null);
              }}
              className="absolute top-4 right-4 text-zinc-400 hover:text-zinc-900 p-1 cursor-pointer"
            >
              <XIcon size={18} />
            </button>
            <h3 className="text-base font-semibold text-zinc-950 mb-1">{copy.addTitle}</h3>
            <p className="text-xs text-zinc-500 mb-4">{copy.addNote}</p>

            {addError && (
              <div className="mb-4 rounded-xl bg-rose-50 border border-rose-200 p-3 text-xs text-rose-700">
                {addError}
              </div>
            )}

            <form onSubmit={handleAddPartner} className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-zinc-700 mb-1">{copy.companyLegalName}</label>
                <input
                  name="companyName"
                  type="text"
                  required
                  placeholder={copy.companyPlaceholder}
                  className="w-full bg-white border border-zinc-200 rounded-xl px-3.5 py-2.5 text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5"
                />
              </div>
              <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="min-w-0">
                  <label className="block font-medium text-zinc-700 mb-1">{copy.colKvk}</label>
                  <input
                    name="kvk"
                    type="text"
                    maxLength={(addCountry || "NL").toUpperCase() === "NL" ? 8 : 32}
                    inputMode={(addCountry || "NL").toUpperCase() === "NL" ? "numeric" : "text"}
                    title={(addCountry || "NL").toUpperCase() === "NL" ? "Enter a KvK number of 8 digits." : "Registration number may contain letters, digits, spaces, and hyphens."}
                    placeholder={(addCountry || "NL").toUpperCase() === "NL" ? "12345678" : copy.kvkPlaceholder}
                    value={addKvk}
                    onChange={(event) => {
                      const next = maskKvk(event.target.value, addCountry || "NL");
                      setAddKvk(next);
                      setFieldErrors((current) => ({ ...current, kvk: kvkLiveError(next, addCountry || "NL") }));
                    }}
                    aria-invalid={Boolean(fieldErrors.kvk || kvkLiveError(addKvk, addCountry || "NL"))}
                    className={`w-full bg-white border rounded-xl px-3.5 py-2.5 font-mono text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5 ${fieldErrors.kvk || kvkLiveError(addKvk, addCountry || "NL") ? "border-red-500" : "border-zinc-200"}`}
                  />
                  {fieldErrors.kvk || kvkLiveError(addKvk, addCountry || "NL") ? <p className="mt-1 text-xs text-red-600">{fieldErrors.kvk || kvkLiveError(addKvk, addCountry || "NL")}</p> : null}
                </div>
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">{copy.bookerRoleTitle}</label>
                  <input
                    name="bookerRole"
                    type="text"
                    placeholder={copy.rolePlaceholder}
                    className="w-full bg-white border border-zinc-200 rounded-xl px-3.5 py-2.5 text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5"
                  />
                </div>
              </div>
              <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="min-w-0">
                  <label className="block font-medium text-zinc-700 mb-1">{copy.bookerName}</label>
                  <input
                    name="bookerName"
                    type="text"
                    required
                    placeholder={copy.namePlaceholder}
                    className="w-full bg-white border border-zinc-200 rounded-xl px-3.5 py-2.5 text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5"
                  />
                </div>
                <div className="min-w-0">
                  <label className="block font-medium text-zinc-700 mb-1">{copy.bookerEmail}</label>
                  <input
                    name="email"
                    type="text"
                    inputMode="email"
                    autoComplete="email"
                    spellCheck={false}
                    required
                    placeholder={copy.emailPlaceholder}
                    aria-invalid={Boolean(fieldErrors.email)}
                    className={`${emailField} rounded-xl border px-3.5 py-2.5 ${fieldErrors.email ? "border-red-500" : "border-zinc-200"}`}
                  />
                  {fieldErrors.email ? <p className="mt-1 text-xs text-red-600">{fieldErrors.email}</p> : null}
                </div>
              </div>
              <div className="min-w-0">
                <label className="block font-medium text-zinc-700 mb-1">Direct Phone *</label>
                <AdminPhoneField required rounded="xl" />
              </div>

              <div className="grid grid-cols-1 gap-3 border-t border-zinc-100 pt-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="block font-medium text-zinc-700 mb-1">{copy.paymentWindow}</label>
                  <select name="paymentTermsDays" defaultValue="3" required className="w-full bg-white border border-zinc-200 rounded-xl px-3.5 py-2.5 text-zinc-900">
                    <option value="3">{copy.days3}</option>
                    <option value="7">{copy.days7}</option>
                    <option value={PAY_AT_BOOKING}>{copy.payAtBooking}</option>
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-medium text-zinc-700 mb-1">{copy.billingStreet}</label>
                  <input name="billingStreet" type="text" required maxLength={200} className="w-full bg-white border border-zinc-200 rounded-xl px-3.5 py-2.5 text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5" />
                </div>
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">{copy.billingPostcode}</label>
                  <input name="billingPostcode" type="text" required maxLength={20} className="w-full bg-white border border-zinc-200 rounded-xl px-3.5 py-2.5 text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5" />
                </div>
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">{copy.billingCity}</label>
                  <input name="billingCity" type="text" required maxLength={100} className="w-full bg-white border border-zinc-200 rounded-xl px-3.5 py-2.5 text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5" />
                </div>
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">{copy.billingCountry}</label>
                  <input
                    name="billingCountry"
                    type="text"
                    required
                    maxLength={2}
                    value={addCountry}
                    onChange={(event) => setAddCountry(maskCountry(event.target.value))}
                    className="w-full bg-white border border-zinc-200 rounded-xl px-3.5 py-2.5 uppercase text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5"
                  />
                </div>
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">{copy.billingVatNumber}</label>
                  <input
                    name="vatNumber"
                    type="text"
                    maxLength={16}
                    placeholder="NL123456789B01"
                    value={addVat}
                    onChange={(event) => {
                      const next = maskCorporateVat(event.target.value);
                      setAddVat(next);
                      setFieldErrors((current) => ({ ...current, vatNumber: corporateVatLiveError(next) }));
                    }}
                    aria-invalid={Boolean(fieldErrors.vatNumber || corporateVatLiveError(addVat))}
                    className={`w-full bg-white border rounded-xl px-3.5 py-2.5 text-zinc-900 focus:outline-none focus:ring-2 focus:ring-black/5 ${fieldErrors.vatNumber || corporateVatLiveError(addVat) ? "border-red-500" : "border-zinc-200"}`}
                  />
                  {fieldErrors.vatNumber || corporateVatLiveError(addVat) ? <p className="mt-1 text-xs text-red-600">{fieldErrors.vatNumber || corporateVatLiveError(addVat)}</p> : null}
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-medium text-zinc-700 mb-1">{copy.billingEmail}</label>
                  <input name="billingEmail" type="email" required maxLength={255} className={`${emailField} rounded-xl border border-zinc-200 px-3.5 py-2.5`} />
                </div>
              </div>

              <div className="pt-4 border-t border-zinc-100 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsAddModalOpen(false);
                    setAddError(null);
                  }}
                  className="bg-zinc-100 hover:bg-zinc-200 text-zinc-800 font-semibold px-4 py-2 rounded-xl cursor-pointer"
                >
                  {copy.cancel}
                </button>
                <button
                  type="submit"
                  disabled={isPending || Boolean(kvkLiveError(addKvk, "NL") || corporateVatLiveError(addVat))}
                  className="bg-black hover:bg-zinc-800 text-white font-semibold px-5 py-2 rounded-xl cursor-pointer disabled:opacity-50"
                >
                  {isPending ? copy.registering : copy.registerPartner}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}