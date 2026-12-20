"use client";

import { useState } from "react";
import { ActionForm } from "../../_components/action-feedback";
import { btn, field } from "../../_components/ui";
import { saveTrailer } from "./trailer-actions";

export type TrailerCardData = {
  availability: "available" | "unavailable" | "coming_soon";
  expected: string | null;
  /** Hourly, before VAT, euro cents */
  publicCents: number;
  corporateCents: number;
  cars: { id: string; name: string; canTow: boolean }[];
};

const euros = (cents: number) => (cents / 100).toFixed(2);

/**
 * The luggage trailer in one place (the client, Dec 2026): its status, its hourly rates and the cars that can tow it. It is
 * booked as an add-on behind a car with a tow bar, so it is not a vehicle in the register below.
 */
export function TrailerCard({ data, maxExpected }: { data: TrailerCardData; maxExpected: number }) {
  const [availability, setAvailability] = useState(data.availability);
  return (
    <section className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm">
      <h2 className="m-0 text-sm font-semibold text-zinc-950">Luggage trailer</h2>
      <p className="m-0 mt-1 text-xs text-zinc-500">
        Booked as an add-on behind a car with a tow bar, for at least 4 hours a ride. The rates are before VAT; 9% VAT is added on the booking. They apply every day.
      </p>
      <ActionForm action={saveTrailer} success="Luggage trailer saved." className="mt-4 flex flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex flex-col gap-1 text-xs font-medium text-zinc-700">
            Status
            <select
              name="availability"
              value={availability}
              onChange={(event) => setAvailability(event.target.value as TrailerCardData["availability"])}
              className={`${field} h-9`}
            >
              <option value="available">Available</option>
              <option value="coming_soon">Coming soon</option>
              <option value="unavailable">Unavailable</option>
            </select>
          </label>
          {availability === "coming_soon" ? (
            <label className="flex flex-col gap-1 text-xs font-medium text-zinc-700">
              Expected
              <input name="expected" defaultValue={data.expected ?? ""} maxLength={maxExpected} placeholder="e.g. Q1 2027" className={`${field} h-9`} />
            </label>
          ) : null}
          <label className="flex flex-col gap-1 text-xs font-medium text-zinc-700">
            Public rate (€/hr, excl. VAT)
            <input name="ratePublic" inputMode="decimal" required defaultValue={euros(data.publicCents)} className={`${field} h-9`} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-zinc-700">
            Corporate rate (€/hr, excl. VAT)
            <input name="rateCorporate" inputMode="decimal" required defaultValue={euros(data.corporateCents)} className={`${field} h-9`} />
          </label>
        </div>
        <fieldset className="m-0 border-0 p-0">
          <legend className="mb-2 p-0 text-xs font-medium text-zinc-700">Cars that can tow it (have a tow bar)</legend>
          {data.cars.length === 0 ? (
            <p className="m-0 text-xs text-zinc-500">No cars in the fleet yet.</p>
          ) : (
            <ul className="m-0 grid list-none gap-2 p-0 sm:grid-cols-2 lg:grid-cols-3">
              {data.cars.map((car) => (
                <li key={car.id}>
                  <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-zinc-200 px-3.5 py-2.5 text-sm text-zinc-950">
                    <input type="hidden" name="shown" value={car.id} />
                    <input type="checkbox" name="tow" value={car.id} defaultChecked={car.canTow} className="size-4" />
                    {car.name}
                  </label>
                </li>
              ))}
            </ul>
          )}
        </fieldset>
        <button className={`${btn.base} ${btn.primary} ${btn.md} w-fit`}>Save luggage trailer</button>
      </ActionForm>
    </section>
  );
}
