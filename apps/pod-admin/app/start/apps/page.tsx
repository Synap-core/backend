/**
 * /start/apps — "The apps you can use now": the applications this pod already
 * approved, shown as doors (plan 07f25702, one flow). Continue only.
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
import { stepPageDestination, type StartState } from "../_lib/start-model";
import { AppsStepForm } from "./AppsStepForm";

export const dynamic = "force-dynamic";

export default async function StartAppsPage() {
  const h = await headers();
  const read = await callPodQuery<StartState>(
    "onboarding.startState",
    undefined,
    h
  );
  const destination = stepPageDestination(read);
  if (destination.kind === "redirect") redirect(destination.href);

  return (
    <StartIsland
      step="start:apps"
      podHost={podHostOf(h)}
      identity={h.get("x-pod-admin-email") ?? undefined}
    >
      <AppsStepForm />
    </StartIsland>
  );
}
