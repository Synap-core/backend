import type { StatementSubject } from "../statement.js";

/** La Poste: its establishments' SIRETs do not all carry the usual digit. */
const LA_POSTE_SIREN = "356000000";

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const n = Number(digits[digits.length - 1 - i]);
    sum += i % 2 === 0 ? n : n > 4 ? 2 * n - 9 : 2 * n;
  }
  return sum % 10 === 0;
}

/** A SIREN (9 digits) or SIRET (14, starting with its SIREN), check digits right. */
export function isFrenchCompanyId({ scheme, value }: StatementSubject) {
  if (scheme === "siren") return /^\d{9}$/.test(value) && luhn(value);
  if (scheme !== "siret" || !/^\d{14}$/.test(value)) return false;
  const siren = value.slice(0, 9);
  if (!luhn(siren)) return false;
  if (luhn(value)) return true;
  const sum = [...value].reduce((total, digit) => total + Number(digit), 0);
  return siren === LA_POSTE_SIREN && sum % 5 === 0;
}
