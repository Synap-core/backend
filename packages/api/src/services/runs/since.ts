/**
 * The `since` the run doors take: one ISO instant, shared by tRPC `runs.list`
 * and REST `GET /runs` so the two read the same horizon.
 *
 * Rejected (a 400 / BAD_REQUEST), not clamped, when it is more than a year
 * back: a silent clamp would hand the caller a feed that does not reach as far
 * as they asked. A FUTURE `since` is allowed (it just reads nothing).
 */

import { z } from "zod";
import { DAY_MS } from "@synap-core/types/time";

/** How far back `since` may reach. */
const RUNS_SINCE_MAX_BACK_MS = 365 * DAY_MS;

const RUNS_SINCE_TOO_OLD_MESSAGE = `since cannot be more than ${RUNS_SINCE_MAX_BACK_MS / DAY_MS} days in the past`;

export const runsSinceSchema = z
  .string()
  .datetime({ offset: true })
  .refine((v) => Date.parse(v) >= Date.now() - RUNS_SINCE_MAX_BACK_MS, {
    message: RUNS_SINCE_TOO_OLD_MESSAGE,
  })
  .describe(
    "Oldest instant the events-backed runs (capability, refused writes) read; default the last 30 days; at most 365 days back. The table ledgers ignore it."
  );
