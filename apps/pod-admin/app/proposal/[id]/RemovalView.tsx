"use client";

/**
 * A waiting deletion, drawn from what the pod measured of it
 * (`review.removal`). Its request carries only an id, so its diff has no row:
 * without this the page drew nothing, and a change nothing draws has no bar.
 *
 * Only what the pod sent is said. A count that is absent was not measured
 * (never read as none), and a removal with no name is not drawn at all: the
 * reader would approve deleting something they cannot tell.
 */

import { resolveRecordKind } from "@synap-core/types/vocabulary";
import type { ProposalRemoval } from "@synap-core/types/proposals";
import { kindIcon, kindLabel } from "../../_lib/object/kind-icon";
import { proposalPageT } from "./copy";

/** The removal the pod projected, when it says what is removed. */
export function namedRemoval(review: unknown): ProposalRemoval | null {
  const removal = (review as { removal?: ProposalRemoval } | null)?.removal;
  return removal?.name?.trim() ? removal : null;
}

export function RemovalView({
  removal,
  spaceName,
}: {
  removal: ProposalRemoval;
  /** The request's space, when this reader may see its name. */
  spaceName: string | null;
}) {
  const t = proposalPageT();
  const KindIcon = kindIcon(removal.kind);
  const goes = [
    removal.propertyCount === undefined
      ? null
      : t("removal.fields", { n: removal.propertyCount }),
    removal.relationCount === undefined
      ? null
      : t("removal.links", { n: removal.relationCount }),
    removal.hasDocument === undefined
      ? null
      : t(removal.hasDocument ? "removal.document" : "removal.noDocument"),
    removal.roles?.length
      ? t("removal.roles", {
          n: removal.roles.length,
          names: removal.roles.join(", "),
        })
      : null,
  ].filter((part): part is string => part !== null);
  return (
    <div
      data-removal=""
      className="flex min-w-0 flex-col gap-1.5 type-caption leading-relaxed text-foreground/90"
    >
      <p className="flex min-w-0 flex-wrap items-center gap-1.5 text-foreground/70">
        <KindIcon aria-hidden className="h-3.5 w-3.5 shrink-0" />
        <span>
          {[
            removal.entityId
              ? resolveRecordKind(removal.kind)
              : kindLabel(removal.kind),
            spaceName,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </p>
      {goes.length > 0 && (
        <p>{t("removal.goes", { parts: goes.join(" · ") })}</p>
      )}
      <p data-removal-recoverable={String(removal.recoverable)}>
        {t(removal.recoverable ? "removal.canUndo" : "removal.cannotUndo")}
      </p>
    </div>
  );
}
