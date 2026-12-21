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

/** Compulsory vehicle-form fields. Coming-soon quarter stays optional and is edited on its own card. */
export function vehicleFormMissing(values: VehicleFormValues): VehicleFormField[] {
  const missing: VehicleFormField[] = [];
  if (!values.name.trim()) missing.push("name");
  if (!positiveInt(values.seats, 1, 16)) missing.push("seats");
  if (!positiveInt(values.luggage, 0, 30)) missing.push("luggage");
  for (const field of RATE_FIELDS) {
    const weekend = field.endsWith("Saturday") || field.endsWith("Sunday");
    const raw = values[field].trim().replace(",", ".");
    const zero = weekend && (raw === "0" || raw === "0.0" || raw === "0.00");
    if (!zero && !positiveEuros(values[field])) missing.push(field);
  }
  const kmNotApplicable = values.includedKmPerHour.trim() === "—";
  if (!kmNotApplicable && !positiveInt(values.includedKmPerHour, 0, 10000)) missing.push("includedKmPerHour");
  if (!kmNotApplicable && !kmRate(values.corporateRatePerKm)) missing.push("corporateRatePerKm");
  if (!kmNotApplicable && !kmRate(values.publicRatePerKm)) missing.push("publicRatePerKm");
  if (values.photoCount < 1) missing.push("photoCount");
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
