/**
 * The words the pod-care card writes, waiting here for the catalog door (i18n
 * rule: a folder's new words live in its `copy.ts`). English is the source;
 * the strict ICU subset of `@synap-core/types/i18n` formats them.
 *
 * English only, stated: the card is written by the server for one person and
 * stored as text, and per-reader rendering is not built (i18n §8). What the
 * host wrote (a refusal's detail) is content: passed in a param, verbatim.
 */
import { formatMessage, type ParamValue } from "@synap-core/types/i18n";

export const POD_CARE_COPY_EN = {
  "podCare.session.title": "Pod care",
  "podCare.session.goal":
    "Your pod stays healthy: you choose how it fixes what it finds.",

  "podCare.disk.label": "Free room on the disk “{disk}”",
  "podCare.disk.labelAgain": "Free room on the disk “{disk}” ({n})",
  "podCare.disk.labelRetry": "Try again: free room on the disk “{disk}”",
  "podCare.disk.why.forecast":
    "The disk “{disk}” fills up in about {days, plural, one {# day} other {# days}} at its recent rate: {free} free, growing {rate} a day.",
  "podCare.disk.why.free": "The disk “{disk}” is {pct}% full, {free} free.",
  "podCare.disk.why.full": "The disk “{disk}” is {pct}% full.",
  "podCare.disk.unblocks":
    "Your pod frees the room you pick, one step at a time",
  "podCare.disk.consequence":
    "Your pod asks its host to run the fix you pick. Nothing runs until you choose.",

  "podCare.remedy.freeDocker": "Free Docker’s build cache and old images",
  "podCare.remedy.freeBuildCache": "Free only Docker’s build cache",

  "podCare.option.days":
    "Frees about {freed}. At the recent rate, that is about {days, plural, one {# more day} other {# more days}}.",
  "podCare.option.noDays":
    "Frees about {freed}. How many days that buys is unknown: it may be another disk.",
  "podCare.option.notGrowing":
    "Frees about {freed}. The disk is not growing, so it buys no countable days.",
  "podCare.option.unknown": "The host has not said how much this frees.",

  "podCare.action.prune-build-cache": "trimming Docker’s build cache",
  "podCare.action.prune-old-images": "removing old release images",
  "podCare.action.restart-service": "restarting a service",

  "podCare.run.label": "Freeing room on the disk “{disk}”",
  "podCare.run.labelAgain": "Freeing room on the disk “{disk}” ({n})",
  "podCare.run.step": "Step {step} of {total}: {action}.",
  "podCare.run.waiting":
    "Step {step} of {total} waits for the host to finish another action.",
  "podCare.run.doneLabel": "Freed {freed} on the disk “{disk}”",
  "podCare.run.doneAtLeastLabel": "Freed at least {freed} on the disk “{disk}”",
  "podCare.run.doneUnknownLabel": "Ran the fix on the disk “{disk}”",
  "podCare.run.doneWhy":
    "The host finished every step and reported what it freed.",
  "podCare.run.doneAtLeastWhy":
    "The host finished every step; it did not say how much one of them freed.",
  "podCare.run.doneUnknownWhy":
    "The host finished every step and did not say how much it freed.",

  "podCare.failed.refused": "The host refused {action}: {detail}",
  "podCare.failed.failed": "The host could not finish {action}: {detail}",
  "podCare.failed.noDetail": "it gave no reason.",
  "podCare.failed.busy":
    "Nothing ran: another host action is still waiting (busy).",
  "podCare.failed.not_ready":
    "Nothing ran: the host is not ready to take actions yet, as right after an update (not_ready).",
  "podCare.failed.unavailable":
    "Nothing ran: this pod’s host has no door for actions (unavailable).",
  "podCare.failed.service_not_allowed":
    "Nothing ran: that service is not one the pod may restart (service_not_allowed).",
  "podCare.failed.lost":
    "The host’s answer to {action} was replaced before the pod could read it, so it is not known whether it ran.",
  "podCare.failed.timeout":
    "The host did not answer {action} within {minutes} minutes.",
} as const;

export type PodCareCopyKey = keyof typeof POD_CARE_COPY_EN;

/** Format one message in English (the only locale the card speaks today). */
export function podCareText(
  key: PodCareCopyKey,
  params?: Readonly<Record<string, ParamValue>>
): string {
  return formatMessage(POD_CARE_COPY_EN[key], params, "en");
}
