"use client";

/**
 * A confirm ask's yes and no, drawn ON its Review row in the ask's own words
 * ("Yes, ship it" / "No, hold it"), so the question is answered without
 * opening it. It is the detail's answer, not a second one: the call is
 * `answerCall` (the fingerprint of the ask the reader SAW, so a re-ask
 * underneath is refused as stale), the door is `focusSessions.answerOutput`,
 * and a refusal reads as `classifyAskRefusal` words it, all as `AskAnswer`.
 * "Not now…" and every other mode stay in the detail.
 */

import { useState } from "react";
import { Button, addToast } from "@heroui/react";
import { Check, X } from "lucide-react";
import { ASK_COPY, classifyAskRefusal } from "@synap-core/types/ask";
import type { RequestRowAnswer } from "@synap-core/types/needs-you";
import { trpc } from "../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { useT } from "../../../../lib/i18n/locale-provider";
import { REQUEST_CATALOGS } from "../../../_lib/request/copy";
import { DECISION_VERB } from "../../../_lib/request/decision-footer";
import { answerCall, withSlotLabel, type AskSlot } from "./ask-detail";
import { refreshAfterAnswer } from "./ask-answer";

export function RowConfirmAnswers({
  slot,
  answers,
}: {
  slot: AskSlot;
  answers: readonly RequestRowAnswer[];
}) {
  const rt = useT(REQUEST_CATALOGS);
  const utils = trpc.useUtils();
  const [picked, setPicked] = useState<boolean | null>(null);
  const answer = trpc.focusSessions.answerOutput.useMutation({
    onSuccess: () => {
      addToast({ color: "success", title: rt("ask.sent") });
      refreshAfterAnswer(utils, slot.sessionId);
    },
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      const refusal = classifyAskRefusal(withSlotLabel(err.message, slot));
      if (refusal.kind === "failed") {
        addToast({ color: "danger", title: refusal.message });
        return;
      }
      // Stale is not a failure: re-read, and say so calmly.
      addToast({
        color: "default",
        title:
          refusal.kind === "ask_changed"
            ? ASK_COPY.askChanged
            : ASK_COPY.movedOn,
      });
      refreshAfterAnswer(utils, slot.sessionId);
    },
  });

  const press = (confirmed: boolean) => {
    const built = answerCall(slot, { type: "confirm", confirmed });
    if (!built.ok) {
      addToast({ color: "danger", title: built.message });
      return;
    }
    setPicked(confirmed);
    answer.mutate(built.call);
  };

  return (
    <div
      data-row-answers=""
      role="group"
      aria-label={rt("ask.yourAnswer")}
      className="flex flex-wrap items-center gap-2"
    >
      {answers.map((a) => {
        const yes = a.key === "yes";
        const pending = answer.isPending && picked === yes;
        return (
          <Button
            key={a.key}
            size="sm"
            radius="md"
            color={a.tone === "positive" ? "success" : "default"}
            variant={a.recommended ? "solid" : "flat"}
            className={`transition-transform active:scale-[0.96] ${DECISION_VERB}`}
            startContent={
              !pending &&
              (yes ? (
                <Check className="h-4 w-4" aria-hidden />
              ) : (
                <X className="h-4 w-4" aria-hidden />
              ))
            }
            isLoading={pending}
            isDisabled={answer.isPending}
            onPress={() => press(yes)}
          >
            {a.label}
          </Button>
        );
      })}
    </div>
  );
}
