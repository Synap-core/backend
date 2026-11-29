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
 * read says so, never an empty list.
 */

import { Button, Select, SelectItem, addToast } from "@heroui/react";
import { useState } from "react";
import { trpc } from "../../../../lib/trpc";
import { objectViewsT } from "./copy";

export function AgentMove({ agentUserId }: { agentUserId: string }) {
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
  });

  const current = targets.data?.current ?? null;
  const computers = targets.data?.computers ?? [];
  return (
    <section className="flex flex-col gap-2.5" data-testid="agent-move">
      <h2 className="text-tiny font-medium uppercase tracking-wide text-foreground/65">
        {t("move.title")}
      </h2>
      {!targets.error && (
        <p className="text-small text-foreground/85">
          {!targets.data
            ? t("move.reading")
            : current
              ? t("move.runsOn", { computer: current.name })
              : t("move.runsOnNone")}
        </p>
      )}
      {targets.error ? (
        <div className="flex items-center gap-2">
          <p role="alert" className="text-small text-danger">
            {t("move.failed")}
          </p>
          <Button
            size="sm"
            variant="light"
            onPress={() => void targets.refetch()}
          >
            {t("move.retry")}
          </Button>
        </div>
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
            onSelectionChange={(keys) =>
              setComputerId(Array.from(keys as Set<string>)[0] ?? null)
            }
          >
            {computers.map((c) => (
              <SelectItem key={c.id}>{c.name}</SelectItem>
            ))}
          </Select>
          <p className="text-small text-foreground/65">{t("move.same")}</p>
          {move.error && (
            <p role="alert" className="text-small text-danger">
              {move.error.message}
            </p>
          )}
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
      ) : null}
    </section>
  );
}
