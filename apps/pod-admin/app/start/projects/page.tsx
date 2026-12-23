/**
 * /start/projects — "Start your first projects": template cards proposed from
 * the intent answer and the tools on the pod; nothing is created until the
 * admin confirms in the Marketplace's install (plan 07f25702, one flow).
 * Skippable.
 *
 * Server component, the same gate as the other steps: a FAILED read lands on
 * Home with the failure shown, a finished journey goes Home, and the work
 * question comes first (`stepPageDestination`).
 *
 * Admin-tier (the default for an unlisted path, `lib/route-policy.ts`).
 */

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { callPodQuery } from "../../../lib/pod-trpc";
import { podHostOf } from "../_lib/pod-host";
import { StartIsland } from "../_lib/start-island";
import {
  stepCountsOf,
  stepPageDestination,
  type StartState,
} from "../_lib/start-model";
import { ProjectsStepForm } from "./ProjectsStepForm";

export const dynamic = "force-dynamic";

export default async function StartProjectsPage() {
  const h = await headers();
  const read = await callPodQuery<StartState>(
    "onboarding.startState",
    undefined,
    h
  );
  const destination = stepPageDestination(read);
  if (destination.kind === "redirect") redirect(destination.href);
  const { state } = destination;

  return (
    <StartIsland
      step="start:projects"
      podHost={podHostOf(h)}
      identity={h.get("x-pod-admin-email") ?? undefined}
    >
      <ProjectsStepForm
        intent={state.journey?.progress?.values?.start?.intent?.slug ?? null}
        projectsCount={stepCountsOf(state).projectsCount}
      />
    </StartIsland>
  );
}
