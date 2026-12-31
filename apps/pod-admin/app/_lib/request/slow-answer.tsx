"use client";

/**
 * An approval that is out and not answered yet. After a few seconds it says
 * so; then the request is read again, on its own, until the pod answers
 * either way. It never sends the approval again: an approval that went
 * through shows as the request's new status, and the bar goes away with it.
 * Reload leaves a call that never answers, and shows the request as it is.
 */
import { useEffect, useRef, useState } from "react";
import { Button } from "@heroui/react";
import { trpc } from "../../../lib/trpc";
import { useT } from "../../../lib/i18n/locale-provider";
import { REQUEST_CATALOGS } from "./copy";

const SLOW_ANSWER_MS = 600_000;
const REREAD_EVERY_MS = 600_000;

export function SlowAnswer({
  proposalId,
  sending,
}: {
  proposalId: string;
  /** The approval is out (never while the person still confirms). */
  sending: boolean;
}) {
  const t = useT(REQUEST_CATALOGS);
  const utils = trpc.useUtils();
  const latest = useRef(utils);
  latest.current = utils;
  const [said, setSaid] = useState<"working" | "checking" | null>(null);

  useEffect(() => {
    if (!sending) return;
    let live = true;
    const slow = setTimeout(() => setSaid("working"), SLOW_ANSWER_MS);
    const again = setInterval(() => {
      setSaid("checking");
      // Read beside the page's own query: a failed read here must not
      // replace the request on screen. The next turn reads again.
      const { client, proposals } = latest.current;
      client.proposals.get.query({ proposalId }).then(
        (fresh) => {
          if (live) proposals.get.setData({ proposalId }, fresh);
        },
        () => undefined
      );
    }, REREAD_EVERY_MS);
    return () => {
      live = false;
      clearTimeout(slow);
      clearInterval(again);
      setSaid(null);
    };
  }, [sending, proposalId]);

  if (!sending) return null;
  return (
    <div
      role="status"
      data-slow-answer=""
      className="flex flex-wrap items-center gap-2 type-meta text-foreground/80"
    >
      {said && <span>{t(`slow.${said}`)}</span>}
      {said === "checking" && (
        <Button
          size="sm"
          variant="light"
          onPress={() => window.location.reload()}
        >
          {t("slow.reload")}
        </Button>
      )}
    </div>
  );
}
