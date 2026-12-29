"use client";

/**
 * Allow an access request from a ROW (Access P3): a Requests row and a
 * "Refused lately" row. A row's Allow sends what it shows (the pod refuses it
 * when the request asks otherwise), never a computer's limit raised unseen:
 * when the pod answers PRECONDITION_FAILED (the limit
 * must rise, or the key ended), nothing changed and the caller sends the
 * person to the Review page, which says it first (`allowRefusal`).
 *
 * Through the proof of presence (`useAllowAccessRequest`). Its receipts:
 * "Allowed", "Already allowed", "Sent for approval. Nothing has changed
 * yet." or, when the key widened and its agent's limit waits, what changed
 * ("partly"), each with the door to what waits; a failure says nothing
 * changed.
 */

import { useState } from "react";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { navHref } from "../../../lib/console-nav";
import { useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { useAllowAccessRequest } from "../presence/use-sensitive-actions";
import {
  failureReceipt,
  type DecisionError,
} from "../receipt/decision-receipt";
import { showReceipt } from "../receipt/decision-receipt-toast";
import { ACCESS_CATALOGS } from "./copy";
import {
  allowAnswerOf,
  allowPendingProposalId,
  allowRefusal,
} from "./request-view";

/** What a row's Allow came to: done (said in a receipt), or the page must say more. */
export type RowAllowOutcome = "done" | "review" | "failed";

export function useAllowRequestFromRow() {
  const t = useT(ACCESS_CATALOGS);
  const utils = trpc.useUtils();
  const allowDoor = useAllowAccessRequest();
  const [busyId, setBusyId] = useState<string | null>(null);

  async function allow(
    id: string,
    shown: readonly string[],
    words?: { proposed?: string }
  ): Promise<RowAllowOutcome> {
    setBusyId(id);
    try {
      const out = await allowDoor.mutateAsync({
        id,
        // A row raises no computer's limit: it shows none.
        shown: { permissions: [...shown], computer: [] },
      });
      const answer = allowAnswerOf(out);
      const proposalId = allowPendingProposalId(out);
      showReceipt(
        answer === "proposed" || answer === "partly"
          ? {
              // Part of it already changed: say what, and link the rest.
              title:
                answer === "partly"
                  ? t("access.request.partly", { key: out.request.key.name })
                  : (words?.proposed ?? t("access.request.proposed")),
              tone: "default",
              undo: false,
              ...(proposalId
                ? {
                    action: {
                      label: t("access.editor.review"),
                      href: navHref("review", { focus: proposalId }),
                    },
                  }
                : {}),
            }
          : {
              title:
                answer === "already"
                  ? t("access.request.alreadyAllowed")
                  : t("access.request.allowed"),
              description:
                answer === "already"
                  ? t("access.request.alreadyBody")
                  : t("access.request.allowedBody", {
                      key: out.request.key.name,
                    }),
              tone: "success",
              undo: false,
            }
      );
      void utils.access.invalidate();
      void utils.signals.invalidate();
      void utils.apiKeys.list.invalidate();
      return "done";
    } catch (err) {
      const e = err as DecisionError;
      if (redirectToLoginIfUnauthorized(e)) return "failed";
      const next = allowRefusal(e);
      // A CONFLICT's message says what happened (and what was saved, if
      // anything): say it, then send them to the page.
      if (next === "failed" || e.data?.code === "CONFLICT") {
        showReceipt(failureReceipt(t("access.request.failed"), e));
        void utils.access.invalidate();
        void utils.signals.invalidate();
      }
      return next;
    } finally {
      setBusyId(null);
    }
  }

  return { allow, busyId };
}
