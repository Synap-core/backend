/** The arguments of `number.claim` (`claim-number.ts`). Light: no database. */
import { z } from "zod";

/** A whole number (`574`, `0574`) or a three-part version (`1.10.0`). */
const NUMBER_TEXT = /^(?:\d{1,9}|\d{1,9}\.\d{1,9}\.\d{1,9})$/;

export const NUMBER_BUMPS = ["major", "minor", "patch"] as const;

export const claimNumberParams = z.object({
  /** What is numbered. Lower-cased: one spelling, one series. */
  series: z
    .string()
    .trim()
    .toLowerCase()
    .min(3)
    .max(200)
    .regex(
      /^[a-z0-9@][a-z0-9@._/:-]*$/,
      "use letters, digits and @ . _ / : - only, with no spaces"
    ),
  /** The one piece of work that will use the number. */
  for: z.string().trim().min(3).max(300),
  /** The highest number already in use where the numbers land. */
  floor: z
    .union([
      z.string().trim(),
      z.number().int().nonnegative().transform(String),
    ])
    .pipe(
      z
        .string()
        .regex(NUMBER_TEXT, "a whole number (574) or a version (1.10.0)")
    ),
  /** Versions only: which part goes up. */
  bump: z.enum(NUMBER_BUMPS).optional(),
});
