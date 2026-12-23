/**
 * Supported telemetry parameters and units.
 *
 * The parameters table (seeded from PARAMETERS) is the source of truth for which parameters exist
 * and their plausible range. Unit aliases and conversions are code, because a conversion is logic:
 * every accepted reading is stored in the parameter's canonical unit so queries and alert thresholds
 * compare like with like.
 */
export interface ParameterSeed {
  name: string;
  displayName: string;
  canonicalUnit: string;
  minValue: number;
  maxValue: number;
}

export const PARAMETERS: ParameterSeed[] = [
  { name: 'ph', displayName: 'pH', canonicalUnit: 'pH', minValue: 0, maxValue: 14 },
  { name: 'temperature', displayName: 'Temperature', canonicalUnit: '°C', minValue: -40, maxValue: 125 },
  { name: 'humidity', displayName: 'Relative humidity', canonicalUnit: '%', minValue: 0, maxValue: 100 },
  { name: 'dissolved_oxygen', displayName: 'Dissolved oxygen', canonicalUnit: 'mg/L', minValue: 0, maxValue: 50 },
  { name: 'turbidity', displayName: 'Turbidity', canonicalUnit: 'NTU', minValue: 0, maxValue: 4000 },
  { name: 'conductivity', displayName: 'Conductivity', canonicalUnit: 'µS/cm', minValue: 0, maxValue: 200000 },
  { name: 'pressure', displayName: 'Pressure', canonicalUnit: 'kPa', minValue: 0, maxValue: 10000 },
  { name: 'battery_voltage', displayName: 'Battery voltage', canonicalUnit: 'V', minValue: 0, maxValue: 60 },
];

type Converter = (value: number) => number;

/**
 * For each canonical unit: the unit spellings devices may send, and how to convert them.
 * Lookup is case-sensitive on purpose for SI prefixes (mS vs MS) but includes common variants.
 */
const UNIT_ALIASES: Record<string, Record<string, Converter>> = {
  pH: { pH: (v) => v, ph: (v) => v, PH: (v) => v },
  '°C': {
    '°C': (v) => v,
    C: (v) => v,
    degC: (v) => v,
    celsius: (v) => v,
    '°F': (v) => ((v - 32) * 5) / 9,
    F: (v) => ((v - 32) * 5) / 9,
    degF: (v) => ((v - 32) * 5) / 9,
    K: (v) => v - 273.15,
  },
  '%': { '%': (v) => v, percent: (v) => v, '%RH': (v) => v },
  'mg/L': { 'mg/L': (v) => v, 'mg/l': (v) => v, ppm: (v) => v },
  NTU: { NTU: (v) => v, ntu: (v) => v },
  'µS/cm': { 'µS/cm': (v) => v, 'uS/cm': (v) => v, 'mS/cm': (v) => v * 1000 },
  kPa: { kPa: (v) => v, Pa: (v) => v / 1000, bar: (v) => v * 100, psi: (v) => v * 6.894757 },
  V: { V: (v) => v, mV: (v) => v / 1000 },
};

/** Converts a value to the canonical unit; null when the unit is not accepted for that parameter. */
export function toCanonical(canonicalUnit: string, unit: string, value: number): number | null {
  const converter = UNIT_ALIASES[canonicalUnit]?.[unit.trim()];
  if (!converter) return null;
  // round away floating point noise from conversions (e.g. 82.4°F -> 28.000000000000004°C)
  return Math.round(converter(value) * 1e6) / 1e6;
}

export function acceptedUnits(canonicalUnit: string): string[] {
  return Object.keys(UNIT_ALIASES[canonicalUnit] ?? {});
}
