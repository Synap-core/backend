"use client";

/** `/welcome` wired to the pod: the facts, the model, the view in the receiver frame. */
import { CardBody } from "@heroui/react";
import { ReceiverShell } from "../../_lib/receiver-shell";
import { memberSetupSteps, type WelcomeStepId } from "./welcome-model";
import { useMemberSetupFacts } from "./use-member-setup-facts";
import { WelcomeView } from "./welcome-view";

export function WelcomeIsland({
  podHost,
  identity,
  ids,
  asked,
}: {
  podHost?: string;
  identity?: string;
  /** This person's steps (default: a member's four). */
  ids?: readonly WelcomeStepId[];
  /** The step Home's card opened (`?step=`). */
  asked: WelcomeStepId | null;
}) {
  const { facts, approvedApps, refetch, isFetching, skip, unskip } =
    useMemberSetupFacts(ids);
  const setup = memberSetupSteps(facts, { ids, first: asked });
  return (
    <ReceiverShell podHost={podHost} identity={identity} width="sm">
      <CardBody className="gap-4 p-5 sm:p-6">
        <WelcomeView
          setup={setup}
          asked={asked}
          accounts={facts.accounts}
          apps={approvedApps}
          onSkip={skip}
          onReopen={unskip}
          onRetry={refetch}
          retrying={isFetching}
        />
      </CardBody>
    </ReceiverShell>
  );
}
