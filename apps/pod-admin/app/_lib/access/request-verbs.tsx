"use client";

/**
 * An access request's verbs, as its decision bar draws them (the Review
 * page, `AccessRequestReview`): Allow (the one primary, filled), then Allow
 * less… and Not now (bordered), all ONE size (`DECISION_VERB`), primary
 * first and left-aligned like a proposal's Approve and Reject. A verb the
 * request's status does not allow is absent, never disabled; while one is
 * in flight, every verb holds.
 *
 * Founder, 29 Nov 2026, on the first draw (Allow `md` beside two `sm`
 * flat verbs, inside a bordered box): "three buttons are different size …
 * remove that card". The bar itself is `DecisionFooter`.
 */

import { Button } from "@heroui/react";
import { DECISION_VERB } from "../request/decision-footer";
import type { RequestView } from "./request-view";

export function AccessRequestVerbs({
  actions,
  busy,
  labels,
  onAllow,
  onAllowLess,
  onNotNow,
}: {
  actions: RequestView["actions"];
  /** The verb in flight, if any: it spins, and every verb holds. */
  busy: "allow" | "dismiss" | null;
  labels: {
    readonly allow: string;
    readonly allowLess: string;
    readonly notNow: string;
  };
  onAllow: () => void;
  onAllowLess: () => void;
  onNotNow: () => void;
}) {
  return (
    <div data-decision-verbs="" className="flex flex-wrap items-center gap-2">
      {actions.allow ? (
        <Button
          color="primary"
          className={DECISION_VERB}
          isLoading={busy === "allow"}
          isDisabled={busy !== null}
          onPress={onAllow}
          data-verb="allow"
        >
          {labels.allow}
        </Button>
      ) : null}
      {actions.allowLess ? (
        <Button
          variant="bordered"
          className={DECISION_VERB}
          isDisabled={busy !== null}
          onPress={onAllowLess}
          data-verb="allow-less"
        >
          {labels.allowLess}
        </Button>
      ) : null}
      {actions.notNow ? (
        <Button
          variant="bordered"
          className={DECISION_VERB}
          isLoading={busy === "dismiss"}
          isDisabled={busy !== null}
          onPress={onNotNow}
          data-verb="not-now"
        >
          {labels.notNow}
        </Button>
      ) : null}
    </div>
  );
}
