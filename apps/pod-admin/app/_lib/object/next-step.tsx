"use client";

/**
 * An object's next step, drawn (`next-step-model.ts`): its one act, and the
 * block an object page leads with.
 */

import Link from "next/link";
import { ObjectPageLink } from "../beside/beside-door";
import { Button } from "@heroui/react";
import {
  resolveActionLabel,
  resolveStatusMoveLabel,
} from "@synap-core/types/vocabulary";
import { trpc } from "../../../lib/trpc";
import { objectPage } from "./content/markdown-model";
import { StatusPill } from "../../(admin)/components/status-pill";
import { TurnOnButton, useProcessStatus } from "./use-process-status";
import { objectViewsT } from "./views/copy";
import {
  declineOptionOf,
  type NextStep,
  type NextStepAct,
} from "./next-step-model";
import { useOpenChangeInPlace } from "./proposed/open-change-context";

function TurnOnAct({
  act,
  name,
}: {
  act: Extract<NextStepAct, { kind: "turn_on" }>;
  name?: string;
}) {
  const status = useProcessStatus();
  return (
    <TurnOnButton
      status={status}
      target={{ kind: act.objectKind, id: act.id }}
      name={name}
    />
  );
}

/**
 * A thing's move to a status only a person may give it (a design's
 * approval), pressed in place: the kind's lifecycle names the status and the
 * property it lives in (`lifecycle.get`), and the move goes through the
 * governed status door (`entities.update` with the lifecycle key and the
 * status the page read, `expectedStatus`). The ONE filled button of the
 * step; a decision's person-only `done` carries its person-only `lost`
 * beside it as a quiet button (Accept and Reject, `declineOptionOf`). A
 * move the pod files for review says so; a failed one says nothing changed,
 * with its reason.
 */
function MoveAct({
  act,
  name,
}: {
  act: Extract<NextStepAct, { kind: "move" }>;
  name?: string;
}) {
  const t = objectViewsT();
  const utils = trpc.useUtils();
  const lifecycle = trpc.lifecycle.get.useQuery(
    { profileSlug: act.profileSlug },
    { retry: false, staleTime: 60_000 }
  );
  const move = trpc.entities.update.useMutation({
    onSuccess: () =>
      Promise.all([
        utils.entities.get.invalidate({ id: act.entityId }),
        utils.lifecycle.statusOf.invalidate(),
      ]),
  });
  const declared = lifecycle.data;
  const option = declared?.options.find((o) => o.key === act.to);
  // Nothing to press until the kind says where the status lives; an
  // unreadable lifecycle keeps the step's words (the line above) only.
  if (!declared || !option) return null;
  const proposed =
    move.data && (move.data as { status?: string }).status === "proposed";
  if (proposed) {
    return (
      <span className="text-[13px] text-foreground/70">
        {t("nextStep.move.proposed")}
      </span>
    );
  }
  const label = resolveStatusMoveLabel(option.label);
  const declineKey = declineOptionOf(act.profileSlug, declared.options, act.to);
  const decline = declared.options.find((o) => o.key === declineKey);
  const moveTo = (to: string) =>
    move.mutate({
      id: act.entityId,
      properties: { [declared.property]: to },
      expectedStatus: act.from,
    });
  return (
    <span className="flex flex-col items-end gap-1">
      <span className="flex items-center gap-2">
        {decline && (
          <Button
            aria-label={
              name
                ? t("nextStep.actOn", {
                    act: resolveStatusMoveLabel(decline.label),
                    name,
                  })
                : undefined
            }
            size="sm"
            variant="light"
            radius="md"
            isDisabled={move.isPending}
            onPress={() => moveTo(decline.key)}
          >
            {resolveStatusMoveLabel(decline.label)}
          </Button>
        )}
        <Button
          aria-label={
            name ? t("nextStep.actOn", { act: label, name }) : undefined
          }
          size="sm"
          color="primary"
          radius="md"
          isLoading={move.isPending}
          onPress={() => moveTo(act.to)}
        >
          {label}
        </Button>
      </span>
      {move.isError && (
        <span role="alert" className="text-[12px] text-danger">
          {t("nextStep.move.failed")} {move.error.message}
        </span>
      )}
    </span>
  );
}

/** The ONE act of a next step; `name` names the object in a list. */
export function NextStepAction({
  act,
  name,
}: {
  act: NextStepAct;
  name?: string;
}) {
  const inPlace = useOpenChangeInPlace();
  if (act.kind === "turn_on") return <TurnOnAct act={act} name={name} />;
  if (act.kind === "move") return <MoveAct act={act} name={name} />;
  if (act.kind === "review" && inPlace?.has(act.proposalId)) {
    // The change waits on this very page: opened here, like the chip.
    return (
      <Button
        size="sm"
        variant="light"
        radius="md"
        data-verb="next-step-review"
        data-next-step-review={act.proposalId}
        onPress={() => inPlace.open(act.proposalId)}
        aria-label={
          name
            ? objectViewsT()("nextStep.actOn", {
                act: resolveActionLabel("review", "imperative"),
                name,
              })
            : undefined
        }
        className="h-auto min-w-0 px-0 text-[13px] font-medium text-foreground underline decoration-foreground/25 underline-offset-2 hover:decoration-foreground data-[hover=true]:bg-transparent"
      >
        {resolveActionLabel("review", "imperative")}
      </Button>
    );
  }
  const href =
    act.kind === "open"
      ? objectPage(act.objectKind, act.id)
      : `/proposal/${encodeURIComponent(act.proposalId)}`;
  // An address this page cannot open is no door at all.
  if (!href) return null;
  const label = resolveActionLabel(
    act.kind === "open" ? "open" : "review",
    "imperative"
  );
  return (
    <ObjectPageLink
      href={href}
      aria-label={
        name
          ? objectViewsT()("nextStep.actOn", { act: label, name })
          : undefined
      }
      className="text-[13px] font-medium text-foreground underline decoration-foreground/25 underline-offset-2 hover:decoration-foreground"
    >
      {label}
    </ObjectPageLink>
  );
}

/**
 * What an object page leads with while the object needs the reader. Its act
 * on a session opens that session's page here (pod admin is the one app).
 * `mark={false}`: the
 * page's header already carries the object's one status chip.
 */
export function NextStepBlock({
  step,
  mark = true,
}: {
  step: NextStep | null;
  mark?: boolean;
}) {
  if (!step) return null;
  const t = objectViewsT();
  const sessionPage =
    step.act?.kind === "open" && step.act.objectKind === "session"
      ? objectPage("session", step.act.id)
      : null;
  return (
    <section
      aria-labelledby="next-step-title"
      data-next-step=""
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-medium bg-foreground/[0.03] p-3 ring-1 ring-inset ring-foreground/10"
    >
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span
          id="next-step-title"
          className="text-[12px] font-medium text-foreground/65"
        >
          {t("nextStep.title")}
        </span>
        <span className="flex flex-wrap items-center gap-2">
          {mark && <StatusPill kind={step.pill.kind} label={step.pill.label} />}
          {step.line && (
            <span className="text-[13px] text-foreground/85">{step.line}</span>
          )}
        </span>
      </span>
      {sessionPage ? (
        <Link
          href={sessionPage}
          className="shrink-0 text-[13px] font-medium text-foreground underline decoration-foreground/25 underline-offset-2 hover:decoration-foreground"
        >
          {t("nextStep.openSession")}
        </Link>
      ) : (
        step.act && (
          <span className="shrink-0">
            <NextStepAction act={step.act} />
          </span>
        )
      )}
    </section>
  );
}
