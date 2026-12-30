import type { QuoteRequest } from "@/lib/db/schema";
import { adminDictionary } from "@/lib/i18n/get-dictionary";
import { automaticRideValues } from "@/lib/receipt/booking";
import { BLANK, receiptDate, receiptKm, receiptTime, rideTimes, wallMinutes, wallText } from "@/lib/receipt/rules";
import { btn, Card, CardHeader } from "../../../_components/ui";
import { ReceiptDetailsForm } from "./receipt-form";

/** "27-12-2026 10:21" */
const moment = (value: string | null) => (wallMinutes(value) === null ? BLANK : `${receiptDate(value)} ${receiptTime(value)}`);
/** A stored wall-clock time as a datetime-local field takes it: "2026-12-27T10:21" */
const fieldMoment = (value: string | null) => {
  const minutes = wallMinutes(value);
  return minutes === null ? "" : wallText(minutes);
};

/**
 * The ride receipt (ritbewijs) of a booking: the download, and the four details a booking does not record as driven
 * (licence plate, start, end, distance). Each is filled automatically; the team corrects what was different on the day.
 */
export async function RideReceiptCard({ r }: { r: QuoteRequest }) {
  const [auto, { admin }] = await Promise.all([automaticRideValues(r), adminDictionary()]);
  const t = admin.rideReceipt;
  return (
    <Card>
      <CardHeader
        title={t.title}
        description={t.description}
        actions={
          <a href={`/api/admin/financials/receipt/${r.id}`} target="_blank" rel="noreferrer" className={`${btn.base} ${btn.secondary} ${btn.sm} shrink-0`}>
            {t.download}
          </a>
        }
      />
      <div className="p-5">
        <ReceiptDetailsForm
          id={r.id}
          copy={t}
          saved={{
            plate: r.receiptPlate ?? "",
            startAt: fieldMoment(r.receiptStartAt),
            endAt: fieldMoment(r.receiptEndAt),
            km: r.receiptDistanceKm == null ? "" : Number(r.receiptDistanceKm).toFixed(1).replace(".", ","),
          }}
          shown={{
            plate: auto.plate ?? BLANK,
            startAt: moment(auto.pickupAt),
            // With a corrected start and no corrected end, the end moves with the start
            endAt: moment(rideTimes(auto, { startAt: r.receiptStartAt, endAt: null }).end),
            km: auto.km === null ? BLANK : receiptKm(auto.km).replace(" km", ""),
          }}
        />
      </div>
    </Card>
  );
}
