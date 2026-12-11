import { interpolate } from "@/lib/i18n/interpolate";
import type { BookingCopy } from "./copy";

export const guestsText = (t: BookingCopy, pax: number) =>
  pax === 1 ? t.guestOne : interpolate(t.guestMany, { count: pax });

export const bagsText = (t: BookingCopy, bags: number) =>
  bags === 0 ? t.bagNone : bags === 1 ? t.bagOne : interpolate(t.bagMany, { count: bags });

const counted = (n: number, one: string, many: string) => (n === 1 ? one : interpolate(many, { count: n }));

/** "1 large bag, 2 small bags" — for sentences, not the tight guest button. */
export const luggageLine = (t: BookingCopy, bags: number, small: number) =>
  `${counted(bags, t.largeOne, t.largeMany)}, ${counted(small, t.smallOne, t.smallMany)}`;

/** "2 guests · 3 bags (1 large, 2 small)". Short enough for the booking bar. */
export const partyLine = (t: BookingCopy, pax: number, bags: number, small: number) => {
  const guests = pax === 1 ? t.guestOne : interpolate(t.guestMany, { count: pax });
  const total = bags + small;
  const all = total === 1 ? t.bagOne : interpolate(t.bagMany, { count: total });
  return `${guests} · ${all} ${interpolate(t.bagSplit, { large: bags, small })}`;
};
