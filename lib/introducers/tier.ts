/**
 * Commission for one referred company steps down on each anniversary of that company's first completed or paid booking:
 * Year 1 2.5%, Year 2 2.0%, Year 3 1.5%, Year 4 1.0%, Year 5+ 0.5%.
 * Until that first booking, the company is Pending First Booking at the Year 1 rate.
 */

export const COMMISSION_SCHEDULE_BP = [250, 200, 150, 100, 50] as const;

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

export function anniversary(startIso: string, years: number): string {
  const match = startIso.match(ISO);
  if (!match) return startIso;
  const year = Number(match[1]) + years;
  const month = match[2];
  const day = Number(match[3]);
  const last = new Date(Date.UTC(year, Number(month), 0)).getUTCDate();
  return `${year}-${month}-${String(Math.min(day, last)).padStart(2, "0")}`;
}

export function accountYear(firstCompletedIso: string | null, onIso: string): number {
  if (!firstCompletedIso || !ISO.test(firstCompletedIso) || !ISO.test(onIso)) return 1;
  if (onIso < firstCompletedIso) return 1;
  let year = Number(onIso.slice(0, 4)) - Number(firstCompletedIso.slice(0, 4));
  if (anniversary(firstCompletedIso, year) > onIso) year -= 1;
  return Math.max(1, year + 1);
}

export function commissionBasisPoints(firstCompletedIso: string | null, onIso: string): number {
  const year = accountYear(firstCompletedIso, onIso);
  return COMMISSION_SCHEDULE_BP[Math.min(year, COMMISSION_SCHEDULE_BP.length) - 1];
}

export function nextStepDownDate(firstCompletedIso: string | null, onIso: string): string | null {
  if (!firstCompletedIso) return null;
  const year = accountYear(firstCompletedIso, onIso);
  if (year >= COMMISSION_SCHEDULE_BP.length) return null;
  return anniversary(firstCompletedIso, year);
}

export function formatRate(basisPoints: number): string {
  return `${(basisPoints / 100).toLocaleString("en-GB", { maximumFractionDigits: 2 })}%`;
}

export function tierLabel(firstCompletedIso: string | null, onIso: string): string {
  if (!firstCompletedIso) return `Pending First Booking · ${formatRate(COMMISSION_SCHEDULE_BP[0])}`;
  const year = accountYear(firstCompletedIso, onIso);
  return `Year ${year} · ${formatRate(commissionBasisPoints(firstCompletedIso, onIso))}`;
}
