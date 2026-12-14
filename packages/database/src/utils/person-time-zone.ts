import { and, eq, isNull } from "drizzle-orm";
import {
  DEFAULT_TIME_ZONE,
  isTimeZone,
  timeZoneOr,
} from "@synap-core/types/time";
import { users } from "../schema/index.js";

/**
 * The person's IANA zone (`users.timezone`): "UTC" when unset, or a name
 * the one check (`isTimeZone`, `@synap-core/types/time`) refuses. A failed
 * read throws; each caller decides how it degrades.
 */
export async function personTimeZone(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any,
  userId: string
): Promise<string> {
  const [row] = (await database
    .select({ timezone: users.timezone })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)) as Array<{ timezone: string | null }>;
  return timeZoneOr(row?.timezone);
}

/**
 * Who sends the zone:
 *   - `person`: the person chose it. Always stored, and marked chosen.
 *   - `device`: pod admin sends the device's zone on sign-in. Stored only
 *     while the zone is still the default UTC and the person never chose one
 *     (`timezone_chosen_at` null), so a device never overwrites a zone the
 *     person set, UTC included.
 */
export type TimeZoneSource = "person" | "device";

export type SetPersonTimeZoneResult =
  | { status: "set"; timeZone: string }
  /** `device` only: the stored zone was kept (chosen, or already not UTC). */
  | { status: "kept"; timeZone: string }
  | { status: "refused"; reason: string }
  | { status: "no_user" };

/**
 * THE write door for a person's zone (`users.setTimeZone`). One conditional
 * UPDATE, so a device's fill and the person's choice never race into
 * overwriting the choice.
 */
export async function setPersonTimeZone(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
  database: any,
  input: { userId: string; timeZone: string; source: TimeZoneSource }
): Promise<SetPersonTimeZoneResult> {
  const timeZone = input.timeZone.trim();
  if (!isTimeZone(timeZone)) {
    return {
      status: "refused",
      reason: `"${input.timeZone}" is not an IANA time zone name (e.g. Europe/Paris, America/New_York, UTC).`,
    };
  }
  const now = new Date();
  const [written] = (await (
    input.source === "person"
      ? database
          .update(users)
          .set({ timezone: timeZone, timezoneChosenAt: now, updatedAt: now })
          .where(eq(users.id, input.userId))
      : database
          .update(users)
          .set({ timezone: timeZone, updatedAt: now })
          .where(
            and(
              eq(users.id, input.userId),
              eq(users.timezone, DEFAULT_TIME_ZONE),
              isNull(users.timezoneChosenAt)
            )
          )
  ).returning({ timezone: users.timezone })) as Array<{ timezone: string }>;
  if (written) return { status: "set", timeZone: written.timezone };

  const [row] = (await database
    .select({ timezone: users.timezone })
    .from(users)
    .where(eq(users.id, input.userId))
    .limit(1)) as Array<{ timezone: string | null }>;
  if (!row) return { status: "no_user" };
  return { status: "kept", timeZone: timeZoneOr(row.timezone) };
}
