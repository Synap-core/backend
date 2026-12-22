/**
 * How an automation that STARTS a process is named and marked (process owns
 * its starts, step 3). A start the process's activator compiled (join role
 * `activator` or `link`) carries machine text as its stored name; it is named
 * by its sentence instead: the When (`ruleWhenWords`) and the process, through
 * ONE copy message per locale. A hand-written starter (role `starter`) and any
 * hand-named automation keep their own name; every start gets the mark
 * "Starts <process>", a door to the process page.
 *
 * Pure: no React, no tRPC. The list row and the automation page's header and
 * breadcrumb call the same `startDisplayName`.
 */
import { ruleWhenWords } from "@synap-core/types/automations";
import type { TFunction } from "@synap-core/types/i18n";
import type { en } from "./copy";

/** `automations.listPage` rows' `startsProcess` / `automations.get`'s `compiledStartOf`. */
export interface StartsProcess {
  playbookId: string;
  playbookName: string;
  role: string;
}

/** The translator the catalogs in `copy.ts` give. */
type Translate = TFunction<typeof en>;

/** A start a process compiled: its name is the pod's machine text, never a person's. */
export function isCompiledStart(
  starts: StartsProcess | null | undefined
): starts is StartsProcess {
  return !!starts && (starts.role === "activator" || starts.role === "link");
}

export interface StartNamed {
  name: string;
  triggerType: string;
  triggerConfig: unknown;
}

/** The name to draw: the sentence for a compiled start, else the stored name. */
export function startDisplayName(
  t: Translate,
  rule: StartNamed,
  starts: StartsProcess | null | undefined
): string {
  if (!isCompiledStart(starts)) return rule.name;
  const when = ruleWhenWords(
    rule.triggerType,
    rule.triggerConfig as Record<string, unknown> | null
  ).text;
  return t("start.name", { when, process: starts.playbookName });
}

/** The mark of any start (compiled or hand-written), or null. */
export function startMark(
  t: Translate,
  starts: StartsProcess | null | undefined
): { label: string; processId: string } | null {
  return starts
    ? {
        label: t("start.mark", { process: starts.playbookName }),
        processId: starts.playbookId,
      }
    : null;
}
