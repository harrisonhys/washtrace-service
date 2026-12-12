/**
 * Normalise Indonesian mobile numbers (08…, 628…, +628…) to E.164 "+628…".
 * Returns null when the result is not a plausible E.164 Indonesian mobile number.
 * Format validity does not prove the number is active or owned by anyone (spec §12.1).
 */
export function normalizeIndonesianPhone(input: string): string | null {
  const compact = input.trim().replace(/[\s\-().]/g, "");
  let digits: string;
  if (/^\+628\d+$/.test(compact)) digits = compact.slice(1);
  else if (/^628\d+$/.test(compact)) digits = compact;
  else if (/^08\d+$/.test(compact)) digits = `62${compact.slice(1)}`;
  else return null;
  // E.164 max 15 digits; Indonesian mobile numbers are 62 + 8 + 8–11 digits.
  if (digits.length < 11 || digits.length > 15) return null;
  return `+${digits}`;
}
