/**
 * The secure-access step's one decision: what its main button says. Pure,
 * so each state is tested.
 *
 * With two ways in the person goes on ("Continue"). With fewer, or while the
 * count is unknown, they may still go on ("Skip for now", founder decision
 * R3 of 4 Oct 2026: skippable, with a persistent mark until done); the top
 * bar's mark keeps asking (`securityNudge`). A failed count is never read as
 * "enough".
 */
import type { PodCallResult } from "../../../../lib/pod-trpc";
import type { WaysIn } from "../../../_lib/presence/ways-in/ways-in-model";
import { stepPageDestination, type StartState } from "../../_lib/start-model";

export function accessContinue(state: WaysIn): "continue" | "skip" {
  return state.kind === "ready" && state.enough ? "continue" : "skip";
}

/**
 * Where `/start/access` goes, and how it is drawn. It is the last chapter, so
 * it may be revisited once the journey is finished (the quiet "Keep your
 * access" line leads here): a finished journey renders it as a `revisit`
 * (Done goes Home, nothing is recorded), and so does an admin who joined a pod
 * already set up: no journey is due, so no question comes first. A FAILED read, or the work question
 * still unanswered, redirects exactly as every step page does
 * (`stepPageDestination`).
 */
export function accessPageDestination(
  read: PodCallResult<StartState>
): { kind: "redirect"; href: string } | { kind: "render"; revisit: boolean } {
  const destination = stepPageDestination(read);
  if (destination.kind === "render") return { kind: "render", revisit: false };
  if (
    read.ok &&
    (!read.data.due ||
      read.data.next === null ||
      read.data.next === "start:done")
  ) {
    return { kind: "render", revisit: true };
  }
  return destination;
}
