/**
 * /start/tools — "Add your tools": about six marketplace tiles chosen by the
 * intent answer, each added on its own through the Marketplace's install
 * (plan 07f25702, one flow). Skippable.
 *
 * Server component. Asks the pod where this person is
 * (`onboarding.startState`): a FAILED read lands on Home with the failure
 * shown, a finished journey goes Home, and the work question comes first
 * (`stepPageDestination`).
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
import { ToolsStepForm } from "./ToolsStepForm";

export const dynamic = "force-dynamic";

export default async function StartToolsPage() {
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
      step="start:tools"
      podHost={podHostOf(h)}
      identity={h.get("x-pod-admin-email") ?? undefined}
    >
      <ToolsStepForm
        intent={state.journey?.progress?.values?.start?.intent?.slug ?? null}
        toolsInstalled={stepCountsOf(state).toolsInstalled}
      />
    </StartIsland>
  );
}
