"use client";

/**
 * Once a request applied, ONE door to start work from what it landed (plan
 * 1fb5ec9a §3.3, decision D6 "both, the match first"): "Start: <process>"
 * when a process fits it, else "Start a job about it". The pod ranks the
 * offers (`proposals.offers`); this draws the MAIN one as an exit to where
 * work is done, the desktop app (decision c91d26dc: pod admin builds no work
 * pages). Nothing while it is pending or rejected, or when it landed nothing
 * to start from; a failed read says so, with Try again.
 */

import { Button } from "@heroui/react";
import { isProposalApplied } from "@synap-core/types/proposals/landed";
import { trpc } from "../../../lib/trpc";
import { openIn, type Exit } from "../../../lib/open-in";
import { ExitLink } from "../../../lib/exit-link";
import { useReauthOnUnauthorized } from "../../_lib/object/use-reauth";
import type { TrpcErrorLike } from "../../_lib/object/load-failure";
import { readOf } from "./proposal-session-model";
import { proposalPageT } from "./copy";

/** The fields of an offer this reads (structural: the pod's `StartWorkOffer`). */
export type StartWorkOfferLike =
  | { kind: "process"; playbookId: string; name: string }
  | { kind: "blank"; subject: { id: string } };

/** The fields of `proposals.offers` this reads. */
export type StartWorkOffersLike =
  | { status: "ok"; offers: ReadonlyArray<StartWorkOfferLike> }
  | { status: "none" }
  | { status: "failed" };

/** What the page draws: the main exit, nothing, or a failed read. */
export type StartWorkView =
  | { kind: "exit"; label: string; exit: Exit }
  | { kind: "none" }
  | { kind: "failed" };

/** The MAIN offer (the first) as an exit to the desktop app. */
export function startWorkView(
  offers: StartWorkOffersLike,
  t = proposalPageT()
): StartWorkView {
  if (offers.status === "failed") return { kind: "failed" };
  if (offers.status !== "ok") return { kind: "none" };
  const main = offers.offers[0];
  if (!main) return { kind: "none" };
  return main.kind === "process"
    ? {
        kind: "exit",
        label: t("start.process", { name: main.name }),
        exit: openIn({
          kind: "objectInApp",
          objectKind: "playbook",
          id: main.playbookId,
        }),
      }
    : {
        kind: "exit",
        label: t("start.blank"),
        exit: openIn({
          kind: "objectInApp",
          objectKind: "entity",
          id: main.subject.id,
        }),
      };
}

export function StartWorkExit({
  proposalId,
  status,
}: {
  proposalId: string;
  status: string | null | undefined;
}) {
  const t = proposalPageT();
  const applied = isProposalApplied({ status });
  const query = trpc.proposals.offers.useQuery(
    { proposalId },
    { enabled: applied, retry: false, staleTime: 30_000 }
  );
  useReauthOnUnauthorized(query.error as TrpcErrorLike);
  const read = readOf<StartWorkOffersLike>(query, applied);
  if (read.state === "loading" || read.state === "absent") return null;
  const view =
    read.state === "failed"
      ? ({ kind: "failed" } as const)
      : startWorkView(read.value, t);
  if (view.kind === "none") return null;
  if (view.kind === "failed") {
    return (
      <div
        data-start-work="failed"
        className="flex flex-wrap items-center gap-3"
      >
        <p className="text-[12.5px] text-status-down">{t("start.failed")}</p>
        <Button
          size="sm"
          variant="flat"
          radius="md"
          onPress={() => void query.refetch()}
        >
          {t("read.retry")}
        </Button>
      </div>
    );
  }
  return (
    <div data-start-work="exit">
      <ExitLink exit={view.exit} label={view.label} />
    </div>
  );
}
