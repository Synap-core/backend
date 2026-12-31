/**
 * /start/ai — "Connect your AI": the AI tools the person uses, connected to
 * their pod (one flow, admin). Skippable; done once an AI is connected.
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
import { AiStepForm } from "./AiStepForm";

export const dynamic = "force-dynamic";

export default async function StartAiPage() {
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
      step="start:ai"
      podHost={podHostOf(h)}
      identity={h.get("x-pod-admin-email") ?? undefined}
    >
      <AiStepForm agentsConnected={stepCountsOf(state).agentsConnected} />
    </StartIsland>
  );
}
