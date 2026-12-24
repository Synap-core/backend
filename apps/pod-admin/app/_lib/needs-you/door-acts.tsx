"use client";

/**
 * A door action's buttons on a needs-you row: the primary one, then the
 * smaller ones. Each opens its door's route (`needsYouDoorHref`), unless the
 * page it is drawn on does that door in place (`here`). `decision:accept` is
 * done in place on every page: the person's own status move, the same one the
 * decision's page makes (never auto-accepted: decision e82f81f4).
 */

import Link from "next/link";
import { Button, addToast } from "@heroui/react";
import type { LensRowDoorAct } from "@synap-core/types/lens";
import type { NeedsYouDoor } from "@synap-core/types/needs-you";
import { trpc } from "../../../lib/trpc";
import { personError } from "../person-error";
import { needsYouDoorHref, type DoorContext } from "./door-route";

/** The decision lifecycle's property and the move a realised decision takes. */
const DECISION_ACCEPT = {
  property: "decisionStatus",
  from: "proposed",
  to: "accepted",
} as const;

/** Accept the row's target decision in place; null when it names none. */
function useDecisionAccept(context: DoorContext): (() => void) | undefined {
  const utils = trpc.useUtils();
  const move = trpc.entities.update.useMutation({
    onSuccess: () =>
      Promise.all([
        utils.signals.list.invalidate(),
        utils.entities.get.invalidate(),
      ]),
    onError: (error) =>
      addToast({ color: "danger", title: personError(error) }),
  });
  const target = context.target;
  if (target?.kind !== "entity") return undefined;
  return () =>
    move.mutate({
      id: target.id,
      properties: { [DECISION_ACCEPT.property]: DECISION_ACCEPT.to },
      expectedStatus: DECISION_ACCEPT.from,
    });
}

export function DoorActs({
  act,
  context,
  here,
}: {
  act: LensRowDoorAct;
  context: DoorContext;
  /** Doors this page does itself; `null` = it cannot, so no button. */
  here?: Partial<Record<NeedsYouDoor, (() => void) | null>>;
}) {
  const accept = useDecisionAccept(context);
  const doors: Partial<Record<NeedsYouDoor, (() => void) | null>> = {
    ...(accept ? { "decision:accept": accept } : {}),
    ...here,
  };
  return (
    <div data-row-doors="" className="flex flex-wrap items-center gap-1.5">
      {[act, ...act.secondary].map((d, i) => {
        const local = doors[d.door];
        if (local === null) return null;
        // `ref` belongs to the primary door; the others stay target-based.
        const href = local
          ? null
          : needsYouDoorHref(
              d.door,
              i === 0 && act.ref ? { ...context, ref: act.ref } : context
            );
        if (!local && href === null) return null;
        const style = {
          size: "sm" as const,
          radius: "md" as const,
          "data-door": d.door,
          ...(i === 0
            ? { variant: "flat" as const, color: "primary" as const }
            : {
                variant: "light" as const,
                className: "type-meta text-foreground/70",
              }),
        };
        return href === null ? (
          <Button key={d.door} {...style} onPress={local}>
            {d.label}
          </Button>
        ) : (
          <Button key={d.door} {...style} as={Link} href={href}>
            {d.label}
          </Button>
        );
      })}
    </div>
  );
}
