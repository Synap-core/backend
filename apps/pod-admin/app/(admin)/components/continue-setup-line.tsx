"use client";

/**
 * "Continue setup": one quiet line above every console page while onboarding
 * is due for this person (founder, 19 Dec 2026: "make sure the onboarding is
 * properly finished, and we don't forget the user when they move away from
 * it"). Before it, only opening `/` brought a person back to `/start`; a deep
 * link, Home included, said nothing.
 *
 * It names the next step and its place ("Step 2 of 3: Keep two ways to
 * confirm it’s you"), with the same trail the `/start` frame draws, and ONE
 * door to that step. Once the pod says setup is done, it is gone.
 *
 * The rule is the model's (`continueSetupLine`, `start/_lib/start-model.ts`)
 * over the ONE read the root gate makes (`onboarding.startState`). This file
 * only reads it:
 *  - asked again each time the shell mounts (`refetchOnMount: "always"`) and
 *    drawn only from an answer the pod gave in THIS mount: the query cache is
 *    kept on disk (`lib/query-persist.ts`), and a copy from before the person
 *    finished setup must never draw the line again on the page they land on;
 *  - a failed read draws nothing (a nudge, not the door; Home's band says the
 *    failure where the root gate lands);
 *  - only a pod admin is asked: a member is never onboarded (v1).
 *
 * The top bar's ⚠ waits while this line points at a step before or at the
 * secure-access step (`nudgeMarks`): one nudge at a time, the journey first.
 */

import { Button } from "@heroui/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { StartStepId } from "@synap-core/types/onboarding/start";
import { useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import {
  continueSetupLine,
  type ContinueSetupLine as Line,
} from "../../start/_lib/start-model";
import { StartStepTrail } from "../../start/_lib/step-trail";
import { en, fr } from "./copy";
import { useConsoleRole } from "./side-nav-role";

const CATALOGS = { en, fr };

/**
 * Each step's name. Typed over every step id but `done` (never a page): a
 * new step fails the build here until it is named.
 */
const STEP_NAME = {
  "start:intent": "setup.step.intent",
  "start:tools": "setup.step.tools",
  "start:projects": "setup.step.projects",
  "start:apps": "setup.step.apps",
  "start:ai": "setup.step.ai",
  "start:access": "setup.step.access",
} as const satisfies Record<
  Exclude<StartStepId, "start:done">,
  keyof typeof en
>;

/** The line, or null: the shell's line and the top bar read the same answer. */
export function useContinueSetupLine(): Line | null {
  const role = useConsoleRole();
  const pathname = usePathname() ?? "";
  const read = trpc.onboarding.startState.useQuery(undefined, {
    enabled: role === "admin",
    retry: false,
    refetchOnMount: "always",
  });
  const answered =
    read.isFetchedAfterMount && !read.isError && read.data ? read.data : null;
  return continueSetupLine({ role, pathname, read: answered });
}

export function ContinueSetupLine() {
  const t = useT(CATALOGS);
  const line = useContinueSetupLine();
  if (!line || line.step === "start:done") return null;
  return (
    <div
      data-continue-setup={line.step}
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-foreground/[0.06] px-4 py-1.5"
    >
      <StartStepTrail n={line.n} of={line.of} className="w-10 shrink-0" />
      <p className="min-w-0 flex-1 text-[12.5px] text-foreground/75">
        {t("setup.line", {
          n: line.n,
          of: line.of,
          step: t(STEP_NAME[line.step]),
        })}
      </p>
      <Button
        as={Link}
        href={line.href}
        prefetch={false}
        size="sm"
        variant="light"
        radius="md"
      >
        {t("setup.continue")}
      </Button>
    </div>
  );
}
