/**
 * The time window of `synap_get_entities` (decision 34706bfd): ADVERTISED as
 * one short loose object, PARSED strictly here before the read runs. Its
 * shape is taught in one description line, not a nested schema every caller
 * pays for on every listing (founder, 7 Nov 2026: tool definitions target 2K
 * tokens; the `ask` wire schema follows the same rule). A wrong shape is
 * refused with the shape named, never read as "no window".
 */
import { z } from "zod";
import { TIME_READ_CAPS } from "@synap-core/types/cell-bridge";

export const TIME_WINDOW_STATUS_CATEGORIES = [
  "open",
  "active",
  "paused",
  "done",
  "lost",
] as const;

/** The real contract: every key the window takes, and nothing else. */
export const TimeWindowSchema = z
  .object({
    from: z.string(),
    to: z.string(),
    statusCategory: z.array(z.enum(TIME_WINDOW_STATUS_CATEGORIES)).optional(),
    /**
     * IANA zone an all-day date is read in; default UTC. Accepted, not
     * advertised in the one-line wire description (its token budget);
     * documented on the Hub door (`GET /entities/window`).
     */
    timeZone: z.string().optional(),
  })
  .strict();

export type TimeWindow = z.infer<typeof TimeWindowSchema>;

export const TIME_WINDOW_WIRE_DESCRIPTION = `Everything DATED in [from, to) across EVERY kind: {from, to: ISO-8601, at most ${TIME_READ_CAPS.dated.wideDays} days apart; statusCategory?: (open|active|paused|done|lost)[]}. Needs workspaceId and/or projectId, no profileSlug. Each row names the date field that matched and its role.`;

/** The window a caller sent, parsed, or the refusal that names its shape. */
export function parseTimeWindow(
  value: unknown
): { ok: true; window: TimeWindow } | { ok: false; error: string } {
  const parsed = TimeWindowSchema.safeParse(value);
  if (parsed.success) return { ok: true, window: parsed.data };
  return {
    ok: false,
    error: `window must be {from, to, statusCategory?, timeZone?}: ${z.prettifyError(parsed.error)}`,
  };
}
