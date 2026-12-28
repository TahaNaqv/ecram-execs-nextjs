const ISO = /^\d{4}-\d{2}-\d{2}$/;

function utcDate(iso: string): Date {
  return new Date(`${iso}T12:00:00Z`);
}

function isoOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Add `days` banking days, skipping Saturday and Sunday. The start day itself is not counted. */
export function addBankingDays(startIso: string, days: number): string {
  if (!ISO.test(startIso) || days < 1) return startIso;
  const date = utcDate(startIso);
  let left = days;
  while (left > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    const weekday = date.getUTCDay();
    if (weekday !== 0 && weekday !== 6) left -= 1;
  }
  return isoOf(date);
}

export function monthBounds(month: string): { start: string; end: string } {
  const [year, mon] = month.split("-").map(Number);
  const last = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  // Month labels are Amsterdam calendar months (YYYY-MM), not UTC instants.
  return { start: `${month}-01`, end: `${month}-${String(last).padStart(2, "0")}` };
}

export function previousMonth(todayIso: string): string {
  const [year, mon] = todayIso.split("-").map(Number);
  const index = year * 12 + (mon - 1) - 1;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}
