export type VehicleFormValues = {
  name: string;
  seats: string;
  luggage: string;
  rateWeekday: string;
  rateSaturday: string;
  rateSunday: string;
  corpRateWeekday: string;
  corpRateSaturday: string;
  corpRateSunday: string;
  includedKmPerHour: string;
  corporateRatePerKm: string;
  publicRatePerKm: string;
  photoCount: number;
};

export type VehicleFormField = keyof VehicleFormValues;

const RATE_FIELDS = [
  "rateWeekday",
  "rateSaturday",
  "rateSunday",
  "corpRateWeekday",
  "corpRateSaturday",
  "corpRateSunday",
] as const;

function positiveInt(raw: string, min: number, max: number) {
  if (!/^\d+$/.test(raw.trim())) return false;
  const value = Number(raw);
  return Number.isInteger(value) && value >= min && value <= max;
}

function positiveEuros(raw: string) {
  const value = Number(raw.trim().replace(",", "."));
  return Number.isFinite(value) && value > 0 && value <= 10000;
}

function kmRate(raw: string) {
  const value = Number(raw.trim().replace(",", "."));
  return Number.isFinite(value) && value > 0 && value <= 10000;
}

function weekendZero(raw: string) {
  const value = raw.trim().replace(",", ".");
  return value === "0" || value === "0.0" || value === "0.00";
}

function rateOk(field: (typeof RATE_FIELDS)[number], raw: string) {
  const weekend = field.endsWith("Saturday") || field.endsWith("Sunday");
  return (weekend && weekendZero(raw)) || positiveEuros(raw);
}

/** Compulsory vehicle-form fields. Coming-soon quarter stays optional and is edited on its own card.
 * An existing car may keep a blank legacy field; a filled field still has to be valid. */
export function vehicleFormMissing(values: VehicleFormValues, opts?: { allowBlank?: boolean; requirePhoto?: boolean }): VehicleFormField[] {
  const missing: VehicleFormField[] = [];
  const allowBlank = Boolean(opts?.allowBlank);
  if (!values.name.trim()) missing.push("name");
  if (values.seats.trim() ? !positiveInt(values.seats, 1, 16) : !allowBlank) missing.push("seats");
  if (values.luggage.trim() ? !positiveInt(values.luggage, 0, 30) : !allowBlank) missing.push("luggage");
  for (const field of RATE_FIELDS) {
    const raw = values[field];
    if (raw.trim() ? !rateOk(field, raw) : !allowBlank) missing.push(field);
  }
  const kmNotApplicable = values.includedKmPerHour.trim() === "—";
  if (!kmNotApplicable && (values.includedKmPerHour.trim() ? !positiveInt(values.includedKmPerHour, 0, 10000) : !allowBlank)) {
    missing.push("includedKmPerHour");
  }
  if (!kmNotApplicable && (values.corporateRatePerKm.trim() ? !kmRate(values.corporateRatePerKm) : !allowBlank)) {
    missing.push("corporateRatePerKm");
  }
  if (!kmNotApplicable && (values.publicRatePerKm.trim() ? !kmRate(values.publicRatePerKm) : !allowBlank)) {
    missing.push("publicRatePerKm");
  }
  const requirePhoto = opts?.requirePhoto ?? !allowBlank;
  if (requirePhoto && values.photoCount < 1) missing.push("photoCount");
  return missing;
}

export function vehicleFormValuesFrom(data: FormData, photoCount: number): VehicleFormValues {
  const text = (key: string) => String(data.get(key) ?? "");
  return {
    name: text("name"),
    seats: text("seats"),
    luggage: text("luggage"),
    rateWeekday: text("rateWeekday"),
    rateSaturday: text("rateSaturday"),
    rateSunday: text("rateSunday"),
    corpRateWeekday: text("corpRateWeekday"),
    corpRateSaturday: text("corpRateSaturday"),
    corpRateSunday: text("corpRateSunday"),
    includedKmPerHour: text("includedKmPerHour"),
    corporateRatePerKm: text("corporateRatePerKm"),
    publicRatePerKm: text("publicRatePerKm"),
    photoCount,
  };
}
