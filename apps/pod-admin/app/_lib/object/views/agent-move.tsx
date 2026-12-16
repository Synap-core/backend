"use client";

/**
 * "Move to a computer" on the agent page (founder-approved 29 Nov 2026: no
 * more duplicate agents). The SAME agent — id, history, rules, posture and
 * keys — moves onto one of its person's computers; its keys are cut to the
 * computer's reach (`agentUsers.move`, the one re-host door; person-only,
 * signed in, its owner or a pod admin). An agent already in that place on
 * the computer is refused by name, never replaced.
 *
 * Where it may go is the pod's answer (`agentUsers.moveTargets`): a failed
 * read says so, never an empty list. Each computer names the agent already
 * in its place there (`holder`): one agent per program on a computer (0530),
 * whatever its duties, so a duty never frees a place. The way forward is
 * shown, not a dead end: move the holder elsewhere or remove it, on its own
 * page. Disconnecting or pausing frees nothing: the place is the agent's
 * row, live or not.
 */

import { Button, Select, SelectItem, addToast } from "@heroui/react";
import Link from "next/link";
import { useState } from "react";
import { trpc } from "../../../../lib/trpc";
import { agentHref } from "../../../../lib/console-nav";
import { MOVE_ANCHOR } from "../agent-runs";
import { FixAnchor } from "../fix-anchor";
import { WriteRefusal, writeRefusalDetail } from "../../receipt/write-refusal";
import { objectViewsT } from "./copy";
import { ResourceRowError } from "../../../(admin)/components/resource-row";

const LINK =
  "self-start rounded-sm text-small text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

export function AgentMove({
  agentUserId,
  showCurrent = true,
}: {
  agentUserId: string;
  /** Say where it runs now; off where the page already names its computer. */
  showCurrent?: boolean;
}) {
  const t = objectViewsT();
  const utils = trpc.useUtils();
  const targets = trpc.agentUsers.moveTargets.useQuery({ agentUserId });
  const [computerId, setComputerId] = useState<string | null>(null);
  const move = trpc.agentUsers.move.useMutation({
    onSuccess: (res) => {
      setComputerId(null);
      void utils.agentUsers.list.invalidate();
      void utils.agentUsers.roster.invalidate();
      void utils.agentUsers.moveTargets.invalidate({ agentUserId });
      addToast({
        title: t("move.done", { computer: res.computer.name }),
        color: "success",
      });
    },
    onError: (err) => {
      // The place was taken since the list was read: read who holds it.
      if (err.data?.reasonCode === "AGENT_MOVE_TAKEN")
        void utils.agentUsers.moveTargets.invalidate({ agentUserId });
    },
  });

  const current = targets.data?.current ?? null;
  const computers = targets.data?.computers ?? [];
  const selected = computers.find((c) => c.id === computerId) ?? null;
  const holder = selected?.holder ?? null;
  const takenError = move.error?.data?.reasonCode === "AGENT_MOVE_TAKEN";
  // A held place the list already names needs no second line. Any other
  // refusal: our title, the pod's sentence only when typed (`WriteRefusal`),
  // never a raw exception.
  const errorNode = !move.error ? null : takenError && holder ? null : (
    <WriteRefusal
      focus
      title={t("move.failed.title")}
      detail={writeRefusalDetail(move.error)}
    />
  );
  // The anchor a "Move it to a computer" fix lands on (`wakeFixDoor`).
  return (
    <FixAnchor id={MOVE_ANCHOR}>
      <section className="flex flex-col gap-2.5" data-testid="agent-move">
        <h2 className="text-tiny font-medium uppercase tracking-wide text-foreground/65">
          {t("move.title")}
        </h2>
        {!targets.error && showCurrent && (
          <p className="text-small text-foreground/85">
            {!targets.data
              ? t("move.reading")
              : current
                ? t("move.runsOn", { computer: current.name })
                : t("move.runsOnNone")}
          </p>
        )}
        {targets.error ? (
          <ResourceRowError
            message={t("move.failed")}
            onRetry={() => void targets.refetch()}
          />
        ) : targets.data && computers.length === 0 ? (
          <p className="text-small text-foreground/65">{t("move.none")}</p>
        ) : targets.data ? (
          <>
            <Select
              size="sm"
              radius="md"
              variant="bordered"
              label={t("move.to")}
              selectedKeys={computerId ? [computerId] : []}
              isDisabled={move.isPending}
              onSelectionChange={(keys) => {
                setComputerId(Array.from(keys as Set<string>)[0] ?? null);
                move.reset();
              }}
            >
              {computers.map((c) => (
                <SelectItem key={c.id}>{c.name}</SelectItem>
              ))}
            </Select>
            <p className="text-small text-foreground/65">{t("move.same")}</p>
            {selected && holder ? (
              <AgentMoveTaken holder={holder} computerName={selected.name} />
            ) : (
              <>
                {errorNode}
                <Button
                  size="sm"
                  variant="flat"
                  className="self-start"
                  isDisabled={!computerId}
                  isLoading={move.isPending}
                  onPress={() =>
                    computerId && move.mutate({ agentUserId, computerId })
                  }
                >
                  {t("move.action")}
                </Button>
              </>
            )}
          </>
        ) : null}
      </section>
    </FixAnchor>
  );
}

/**
 * The place on the chosen computer is held by another agent of the same
 * program: one agent per program on a computer (0530), whatever its duties,
 * so no duty frees it. What the person can do now: move that agent to
 * another computer, or remove it, on its own page. Never "retire" or
 * "disconnect": a paused or disconnected agent still holds its place.
 */
export function AgentMoveTaken({
  holder,
  computerName,
}: {
  holder: { id: string; name: string | null };
  computerName: string;
}) {
  const t = objectViewsT();
  const holderName = holder.name?.trim() || holder.id.slice(0, 8);
  return (
    <div className="flex flex-col gap-2.5" data-testid="agent-move-taken">
      <p className="text-small text-foreground/85">
        {t("move.taken", { holder: holderName, computer: computerName })}
      </p>
      <Link href={agentHref(holder.id)} className={LINK}>
        {t("move.openHolder", { holder: holderName })}
      </Link>
    </div>
  );
}
