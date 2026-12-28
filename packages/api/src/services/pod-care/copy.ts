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
import { humanizeToken } from "@synap-core/types/vocabulary";

export const POD_CARE_COPY_EN = {
  "podCare.session.title": "Pod care",
  "podCare.session.goal":
    "Your pod stays healthy: you choose how it fixes what it finds.",

  "podCare.disk.label": "Free room on {disk}",
  "podCare.disk.labelAgain": "Free room on {disk} ({n})",
  "podCare.disk.labelRetry": "Try again: free room on {disk}",
  "podCare.disk.why.forecast":
    "At its recent rate, {disk} fills up in about {days, plural, one {# day} other {# days}}: {free} free, growing {rate} a day.",
  "podCare.disk.why.free":
    "Space is running low on {disk}: {pct}% full, {free} free.",
  "podCare.disk.why.full": "Space is running low on {disk}: {pct}% full.",
  "podCare.disk.why.biggest2":
    "Biggest: {first} {firstSize}, {second} {secondSize}.",
  "podCare.disk.why.biggest1": "Biggest: {first} {firstSize}.",
  "podCare.disk.why.notMeasured": "What uses it is not measured yet.",
  "podCare.disk.name.data": "the data disk",
  "podCare.disk.name.docker": "the apps disk",
  "podCare.disk.name.backups": "the backups disk",
  "podCare.disk.name.other": "the {label} disk",
  "podCare.cat.database": "the database",
  "podCare.cat.files": "files",
  "podCare.cat.backups": "local backup copies",
  "podCare.cat.images": "app images",
  "podCare.cat.buildCache": "the build cache",
  "podCare.disk.unblocks":
    "Your pod frees the room you pick, one step at a time",
  "podCare.disk.consequence":
    "Your pod asks its host to run the fix you pick. Nothing runs until you choose.",

  "podCare.remedy.freeDocker": "Free the build cache and old images",
  "podCare.remedy.freeBuildCache": "Free only the build cache",
  "podCare.option.nowAfter":
    "Now {used} of {total}, full around {fullNow}. After about {after}, full around {fullAfter}.",
  "podCare.option.nowAfterNotGrowing":
    "Now {used} of {total}, not filling up. After about {after}.",

  "podCare.option.days":
    "Frees about {freed}. At the recent rate, that is about {days, plural, one {# more day} other {# more days}}.",
  "podCare.option.noDays":
    "Frees about {freed}. How many days that buys is unknown: it may be another disk.",
  "podCare.option.notGrowing":
    "Frees about {freed}. The disk is not growing, so it buys no countable days.",
  "podCare.option.unknown": "The host has not said how much this frees.",

  "podCare.action.prune-build-cache": "trimming the build cache",
  "podCare.action.prune-old-images": "removing old release images",
  "podCare.action.restart-service": "restarting a service",
  "podCare.action.update-now": "updating the pod",

  "podCare.run.label": "Freeing room on {disk}",
  "podCare.run.labelAgain": "Freeing room on {disk} ({n})",
  "podCare.run.step": "Step {step} of {total}: {action}.",
  "podCare.run.waiting":
    "Step {step} of {total} waits for the host to finish another action.",
  "podCare.run.doneLabel": "Freed {freed} on {disk}",
  "podCare.run.doneAtLeastLabel": "Freed at least {freed} on {disk}",
  "podCare.run.doneUnknownLabel": "Ran the fix on {disk}",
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

  // Notices: a failure the pod cannot fix by itself. The card says what
  // failed, in the server's own numbers, and the steps that fix it; it
  // closes by itself once the condition clears.
  "podCare.notice.labelAgain": "{label} ({n})",
  "podCare.notice.unblocks":
    "Your pod is covered again once this works; the card then closes by itself",
  "podCare.notice.closes":
    "This card closes by itself once your pod sees it working again.",

  "podCare.backup.label": "Get your backups working again",
  "podCare.backup.why.failed":
    "The newest backup, or its restore check, failed. Last good backup: {when}.",
  "podCare.backup.why.suspect":
    "The newest backup saw data missing (a sudden drop), so it is not trusted. Last good backup: {when}.",
  "podCare.backup.why.stale":
    "No backup has succeeded since {when}; one is expected every day.",
  "podCare.backup.when.never": "none yet",
  "podCare.backup.step.open":
    "Open Backups in pod admin and read what the newest run says.",
  "podCare.backup.step.run":
    "On the pod host, run `synap backup` and read its error.",

  "podCare.job.label": "Get TimescaleDB job {job} running again",
  "podCare.job.why.since":
    "{what} has not succeeded since {when} (it runs every {every}). Last error: {error}",
  "podCare.job.why.never":
    "{what} has never succeeded in {runs} runs. Last error: {error}",
  "podCare.job.noError": "none recorded.",
  "podCare.job.what": "{proc}",
  "podCare.job.whatOn": "{proc} of {table}",
  "podCare.job.proc.policy_compression": "Compression",
  "podCare.job.proc.policy_retention": "Retention",
  "podCare.job.proc.policy_reorder": "Reordering",
  "podCare.job.proc.policy_refresh_continuous_aggregate": "The refresh",
  "podCare.job.proc.policy_job_stat_history_retention":
    "Clearing the job history",
  "podCare.job.step.extension":
    "First update the TimescaleDB extension (its own card): an extension behind its image is the first suspect.",
  "podCare.job.step.doctor":
    "On the pod host, run `synap doctor` and read its timescaledb-jobs line.",
  "podCare.job.step.runbook":
    "If the database lags its image, follow deploy/runbooks/timescaledb-update.md.",

  "podCare.queue.label": "Get the scheduled job {queue} running again",
  "podCare.queue.why.since":
    "{queue} has failed {failures} runs in a row and has not succeeded since {when} (it runs every {every}). Last error: {error}",
  "podCare.queue.why.never":
    "{queue} has failed all {failures} of its runs so far. Last error: {error}",
  "podCare.queue.step.logs":
    "On the pod host, run `synap logs` and look for {queue} to read the whole error.",
  "podCare.queue.step.doctor":
    "Run `synap doctor`: it checks the database and the services the job needs.",

  "podCare.vaultKey.label": "Give your pod its vault key",
  "podCare.vaultKey.why":
    "Your pod has no VAULT_SERVER_KEY, so it cannot encrypt webhook signing secrets. Kept in plain text: {count}. Senders keep working.",
  "podCare.vaultKey.step.update":
    "On the pod host, run `synap update --force`: it adds VAULT_SERVER_KEY to deploy/.env if there is none, then restarts the pod, which moves the secrets into the vault.",
  "podCare.vaultKey.step.manual":
    "If the pod had a key before, put that same key back in deploy/.env instead (a new one cannot read what the old one encrypted), then restart.",
  "podCare.events.label": "Decide how long your pod keeps events",
  "podCare.events.why":
    "The record of everything that happens on your pod (its events) now holds {rows} events and takes {size}. That is {pct}% of the size at which you wanted to decide again how long events are kept (5 million events or 3 GB, whichever comes first). It is time to decide how long to keep events.",
  "podCare.events.step.decide":
    "Decide how long events should be kept: all of them for good, or only the most recent months.",
  "podCare.events.step.tell":
    "Tell the person who runs your pod, so the keeping time can be set. This card closes by itself once the history is well under that size.",
  "podCare.extension.label": "Update the TimescaleDB extension",
  "podCare.extension.why":
    "The database runs TimescaleDB {installed}; its postgres image ships {available}. Background jobs (compression, retention) can fail until it is updated.",
  "podCare.extension.step.enable":
    "On the pod host, run `synap config set SYNAP_UPDATE_TSDB_EXTENSION=update`.",
  "podCare.extension.step.update":
    "Then run `synap update --force`: it takes a backup, stops the services for about a minute and updates the extension.",
} as const;

export type PodCareCopyKey = keyof typeof POD_CARE_COPY_EN;

/**
 * A disk's name, as Storage and Health say it ("the data disk", "the apps
 * disk", "the backups disk"): never the host's raw label in quotes.
 */
export function podCareDiskName(label: string): string {
  if (label === "data" || label === "docker" || label === "backups")
    return formatMessage(
      POD_CARE_COPY_EN[`podCare.disk.name.${label}`],
      {},
      "en"
    );
  return formatMessage(
    POD_CARE_COPY_EN["podCare.disk.name.other"],
    { label: humanizeToken(label).toLowerCase() },
    "en"
  );
}

/**
 * Format one message in English (the only locale the card speaks today). A
 * `disk` param carries the host's label; the card says its NAME
 * (`podCareDiskName`), so no caller can print the raw label.
 */
export function podCareText(
  key: PodCareCopyKey,
  params?: Readonly<Record<string, ParamValue>>
): string {
  const named =
    params && typeof params.disk === "string"
      ? { ...params, disk: podCareDiskName(params.disk) }
      : params;
  return formatMessage(POD_CARE_COPY_EN[key], named, "en");
}
