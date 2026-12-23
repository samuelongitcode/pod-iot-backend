/** class-transformer helpers for query/body normalisation (non-strings pass through to validation). */
type Params = { value: unknown };

export const toUpper = ({ value }: Params): unknown => (typeof value === 'string' ? value.toUpperCase() : value);
export const toTrimmed = ({ value }: Params): unknown => (typeof value === 'string' ? value.trim() : value);
export const toTrimmedLower = ({ value }: Params): unknown => (typeof value === 'string' ? value.trim().toLowerCase() : value);
export const toTrimmedUpper = ({ value }: Params): unknown => (typeof value === 'string' ? value.trim().toUpperCase() : value);
