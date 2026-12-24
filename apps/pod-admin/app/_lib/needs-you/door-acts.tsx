"use client";

/**
 * A door action's buttons on a needs-you row: the primary one, then the
 * smaller ones. Each opens its door's route (`needsYouDoorHref`), unless the
 * page it is drawn on does that door in place (`here`).
 */

import Link from "next/link";
import { Button } from "@heroui/react";
import type { LensRowDoorAct } from "@synap-core/types/lens";
import type { NeedsYouDoor } from "@synap-core/types/needs-you";
import { needsYouDoorHref, type DoorContext } from "./door-route";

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
  return (
    <div data-row-doors="" className="flex flex-wrap items-center gap-1.5">
      {[act, ...act.secondary].map((d, i) => {
        const local = here?.[d.door];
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
