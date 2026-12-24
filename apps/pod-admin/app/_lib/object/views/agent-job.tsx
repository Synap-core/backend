"use client";

/**
 * The Duty section of the agent page (0395, plan "Computer once, agents
 * inside" §6-§7; duties, founder decisions of 30 Nov 2026): what this agent
 * is FOR, chosen from the pod's duties with the ONE picker (`DutyPicker`),
 * never typed — and, for an agent made before seats, the OS user it runs as.
 * Shown for an agent on a computer AND one on no computer. Same agent, same
 * key: nothing is re-keyed, and the duty never renames it
 * (`agentUsers.setJob`, person-only, owner-only). Anchored `#job`: a move
 * refused because this agent holds the place links here.
 */

import { Button, Input } from "@heroui/react";
import { useState } from "react";
import { isUnclaimedSeat, seatLine } from "@synap-core/types/agents";
import { trpc } from "../../../../lib/trpc";
import { DutyPicker } from "../../duty-picker";
import { objectViewsT } from "./copy";
import { personError } from "../../person-error";

export function AgentJob({
  agentUserId,
  computerName,
  role,
  seat,
}: {
  agentUserId: string;
  /** The computer it runs on; null = it runs on none. */
  computerName: string | null;
  role: string | null;
  seat: string | null;
}) {
  const t = objectViewsT();
  const utils = trpc.useUtils();
  const [duty, setDuty] = useState<string | null>(role);
  const [osUser, setOsUser] = useState(
    isUnclaimedSeat(seat) ? "" : (seat ?? "")
  );
  const save = trpc.agentUsers.setJob.useMutation({
    onSuccess: () => {
      void utils.agentUsers.list.invalidate();
      void utils.agentUsers.roster.invalidate();
    },
  });
  // An OS user is a computer's: only an agent on one, made before seats.
  const seatEditable = !!computerName && isUnclaimedSeat(seat);
  const changed = duty !== role || (seatEditable && osUser.trim() !== "");
  // The page names its computer once (its fact); the duty never repeats it.
  const title = t("job.title");
  return (
    <section
      id="job"
      className="flex scroll-mt-4 flex-col gap-2.5"
      data-testid="agent-job"
    >
      <h2 className="text-tiny font-medium uppercase tracking-wide text-foreground/65">
        {title}
      </h2>
      <DutyPicker
        value={duty}
        onChange={(next) => {
          setDuty(next);
          save.reset();
        }}
        label={title}
        isDisabled={save.isPending}
      />
      {seatEditable ? (
        <Input
          size="sm"
          label={t("job.osUser")}
          placeholder={t("job.osUser.placeholder")}
          value={osUser}
          maxLength={64}
          onValueChange={setOsUser}
          isDisabled={save.isPending}
        />
      ) : computerName && seat ? (
        <p className="text-small text-foreground/65">
          {t("job.runsAs", { seat: seatLine(seat) ?? "" })}
        </p>
      ) : null}
      <p className="text-small text-foreground/65">{t("job.same")}</p>
      {save.error && (
        <p role="alert" className="text-small text-danger">
          {personError(save.error)}
        </p>
      )}
      <Button
        size="sm"
        variant="flat"
        className="self-start"
        isDisabled={!changed}
        isLoading={save.isPending}
        onPress={() =>
          save.mutate({
            agentUserId,
            role: duty,
            ...(seatEditable && osUser.trim() ? { seat: osUser.trim() } : {}),
          })
        }
      >
        {t("job.save")}
      </Button>
    </section>
  );
}
