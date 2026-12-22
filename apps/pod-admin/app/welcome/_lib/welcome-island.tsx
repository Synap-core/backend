"use client";

/** `/welcome` wired to the pod: the facts, the model, the view in the receiver frame. */
import { CardBody } from "@heroui/react";
import { ReceiverShell } from "../../_lib/receiver-shell";
import { memberSetupSteps } from "./welcome-model";
import { useMemberSetupFacts } from "./use-member-setup-facts";
import { WelcomeView } from "./welcome-view";

export function WelcomeIsland({
  podHost,
  identity,
}: {
  podHost?: string;
  identity?: string;
}) {
  const { facts, approvedApps, refetch, isFetching, skip, unskip } =
    useMemberSetupFacts();
  const setup = memberSetupSteps(facts);
  return (
    <ReceiverShell podHost={podHost} identity={identity} width="sm">
      <CardBody className="gap-4 p-5 sm:p-6">
        <WelcomeView
          setup={setup}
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
