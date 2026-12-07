/** Default missing or nonnumeric input and clamp a numeric value to the supported positive integer range. */
export function positiveQueryInt(raw: string | undefined, fallback: number, max: number): number {
  const value = Number(raw?.trim() || fallback);
  return Number.isNaN(value) ? fallback : Math.max(1, Math.min(max, Math.floor(value)));
}
