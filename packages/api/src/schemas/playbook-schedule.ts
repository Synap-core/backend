/**
 * The RETIRED `schedule` input of a playbook (`{ cron, enabled, mode?,
 * handToAgentId? }`). A schedule is a `schedule` activator: the write door
 * folds this input into one (`foldScheduleInput`) and nothing writes the
 * `playbooks.schedule` column any more. The input stays accepted so older
 * producers (a pending proposal, an old package version) keep their schedule.
 * A row still carrying the column is folded by the activator pass at boot
 * (`playbook-activators.ts`) until the column is dropped.
 *
 * LOOSE object: unknown keys survive. `null` stays accepted (nothing to fold).
 */

import { z } from "zod";
import {
  PLAYBOOK_SCHEDULE_MODES,
  normalizePlaybookScheduleMode,
  type PlaybookActivator,
  type PlaybookScheduleMode,
} from "@synap/playbooks";
import {
  activatorKey,
  playbookActivatorSchema,
  readPlaybookProcess,
} from "./playbook-process.js";

const playbookScheduleSchema = z
  .looseObject({
    cron: z.string().optional(),
    enabled: z.boolean().optional(),
    mode: z
      .enum(
        PLAYBOOK_SCHEDULE_MODES as readonly [
          PlaybookScheduleMode,
          ...PlaybookScheduleMode[],
        ]
      )
      .optional(),
    handToAgentId: z.string().trim().min(1).optional(),
  })
  .nullable();

/** The door form: input type `unknown`, so internal producers forward jsonb uncast. */
export const playbookScheduleInputSchema = z
  .unknown()
  .pipe(playbookScheduleSchema);

/**
 * The `schedule` activator a retired schedule says, or why none can (a cron
 * the rule grammar cannot spell, a hand-off beside an appointment, an
 * appointment per thing). null when there is no schedule (no cron).
 *
 * A retired schedule was read in UTC: its activator keeps that zone (a new
 * activator defaults to its owner's). A playbook with a subject kind ran once
 * per thing of it: `per_thing` (its `subjectProfile.filter` still selects
 * which). `armed: false` (its backing automation was paused) or
 * `enabled: false` installs it paused.
 */
export function scheduleActivatorOf(
  schedule: unknown,
  subjectKind: string | null,
  armed = true
): { activator: PlaybookActivator } | { error: string } | null {
  if (!schedule || typeof schedule !== "object") return null;
  const s = schedule as Record<string, unknown>;
  const cron = typeof s.cron === "string" ? s.cron.trim() : "";
  if (!cron) return null;
  const handTo =
    typeof s.handToAgentId === "string" ? s.handToAgentId.trim() : "";
  const parsed = playbookActivatorSchema.safeParse({
    on: "schedule",
    cron,
    timezone: "UTC",
    mode: normalizePlaybookScheduleMode(s.mode),
    ...(subjectKind ? { size: "per_thing" } : {}),
    ...(handTo ? { handToAgentId: handTo } : {}),
    ...(s.enabled === true && armed ? {} : { startsPaused: true }),
  });
  if (!parsed.success) {
    return {
      error: `schedule: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
    };
  }
  return { activator: parsed.data as PlaybookActivator };
}

/**
 * The door's fold of a retired `schedule` input: the `subjectProfile` to store,
 * its activators carrying the `schedule` activator the input says (appended
 * unless that clock is declared already), or why it cannot become one (a cron
 * the rule grammar cannot spell, a second clock beside a declared schedule
 * activator, a pause of a declared one: its worker is paused instead).
 */
export function foldScheduleInput(
  schedule: unknown,
  subjectProfile: unknown
): { subjectProfile: Record<string, unknown> | null } | { error: string } {
  const stored = (subjectProfile as Record<string, unknown> | null) ?? null;
  const process = readPlaybookProcess(subjectProfile);
  const folded = scheduleActivatorOf(schedule, process.profileSlug);
  if (!folded) return { subjectProfile: stored };
  if ("error" in folded) return folded;
  const key = activatorKey(folded.activator);
  if (process.activators.some((a) => activatorKey(a) === key)) {
    return folded.activator.startsPaused
      ? {
          error:
            "this schedule is declared as an activator: pause its worker instead of schedule.enabled",
        }
      : { subjectProfile: stored };
  }
  if (process.activators.some((a) => a.on === "schedule")) {
    return {
      error:
        "this playbook declares its schedule as an activator: change its schedule activator instead of schedule",
    };
  }
  const declared = Array.isArray(stored?.activators) ? stored.activators : [];
  return {
    subjectProfile: {
      ...(stored ?? {}),
      activators: [...declared, folded.activator],
    },
  };
}
