/**
 * The ONE computation a document template has: line amounts and totals, in
 * INTEGER minor units (BigInt), never floating point.
 *
 *   amount   = quantity x unit_price, quantity read as integer thousandths
 *   subtotal = the sum of the amounts
 *   vat      = subtotal x vat_bp / 10000   (2000 basis points = 20 %)
 *   total    = subtotal + vat
 *
 * Each division rounds half AWAY FROM ZERO: 0.5 minor unit -> 1, -0.5 -> -1
 * (a credit line rounds like its debit). Only `amount` and `vat` divide.
 */

/** A quantity carries at most 3 decimals (1.5 days, 0.125 kg). */
const QUANTITY_SCALE = 1000;

/**
 * A quantity as integer thousandths, or null when it carries more than three
 * decimals or is not a finite number.
 */
export function quantityThousandths(quantity: number): bigint | null {
  if (!Number.isFinite(quantity)) return null;
  const scaled = Math.round(quantity * QUANTITY_SCALE);
  if (!Number.isSafeInteger(scaled)) return null;
  if (scaled / QUANTITY_SCALE !== quantity) return null;
  return BigInt(scaled);
}

/** `numerator / denominator` (denominator > 0), rounded half away from zero. */
export function divideRoundHalfAway(
  numerator: bigint,
  denominator: bigint
): bigint {
  const quotient = numerator / denominator; // truncates toward zero
  const remainder = numerator % denominator;
  const twice = (remainder < 0n ? -remainder : remainder) * 2n;
  if (twice < denominator) return quotient;
  return numerator < 0n ? quotient - 1n : quotient + 1n;
}

/** quantity (thousandths) x unit price (minor units), in minor units. */
export function lineAmount(thousandths: bigint, unitPrice: bigint): bigint {
  return divideRoundHalfAway(thousandths * unitPrice, BigInt(QUANTITY_SCALE));
}

export interface DocumentTotals {
  subtotal: bigint;
  vat: bigint;
  total: bigint;
}

export function computeTotals(
  amounts: readonly bigint[],
  vatBasisPoints: bigint
): DocumentTotals {
  const subtotal = amounts.reduce((sum, a) => sum + a, 0n);
  const vat = divideRoundHalfAway(subtotal * vatBasisPoints, 10000n);
  return { subtotal, vat, total: subtotal + vat };
}

/** Minor units as a plain decimal: 1306000 with 2 digits -> "13060.00". */
export function formatMinorUnits(minor: bigint, minorDigits: number): string {
  const negative = minor < 0n;
  const digits = (negative ? -minor : minor)
    .toString()
    .padStart(minorDigits + 1, "0");
  const whole = digits.slice(0, digits.length - minorDigits);
  const fraction = minorDigits > 0 ? `.${digits.slice(-minorDigits)}` : "";
  return `${negative ? "-" : ""}${whole}${fraction}`;
}
