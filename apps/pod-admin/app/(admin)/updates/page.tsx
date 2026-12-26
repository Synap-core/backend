"use client";

/**
 * Updates — which version this pod runs and how it updates.
 *
 *   • Release        — the release the last record proves, and what the last
 *                      update did (applied / rolled back / failed) with its
 *                      recorded reason in plain words.
 *   • Auto-update    — the switch and the channel (shown here only, once),
 *                      both stored on the POD
 *                      (`/api/pod-updates`). Editable only by a pod admin
 *                      (`canEdit`); the pod re-checks on every write.
 *   • Update now     — a button (pod admins): the host action door
 *                      (`podHealth.requestAction` "update-now"); the HOST
 *                      picks the release (its channel's latest), refuses a
 *                      pinned pod, and runs it like any update request. The
 *                      console never shows a command to type on the server
 *                      (founder, 21 Dec 2026).
 *   • Renderers      — a door to Building blocks › Renderers, where Synap's
 *                      renderers and their updates are handled (one door:
 *                      this page never draws a second copy). That card
 *                      links back to Auto-update and Update now here.
 *
 * A LAB pod (`view.lab`) shows ONE card instead of the three above: a status
 * line, a quiet Update now and a "Change how often" disclosure (`LabCard`,
 * `labCardView`). Any other pod is unchanged.
 *
 * Words: `_lib/copy.ts` (English source, French draft).
 *
 * A failed read is an error with Retry, never the default setting shown as the
 * owner's choice; a 404 is an older pod that cannot do this yet.
 */

import { Button, Radio, RadioGroup, Switch, addToast } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "@synap-core/types/i18n";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { trpc } from "../../../lib/trpc";
import { useHostActions } from "../health/_lib/use-host-actions";
import { formatRelative, formatTimestamp } from "../../../lib/format";
import { navWord } from "../components/copy";
import { displayTabHref } from "../display/_lib/display-tabs";
import { PageHeader, PageShell } from "../components/page-header";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../components/resource-row";
import { SectionCard } from "../components/section-card";
import { StatusPill } from "../components/status-pill";
import {
  AUTO_UPDATE_ANCHOR,
  autoSubline,
  currentRelease,
  diskCleanFor,
  hostLine,
  type HostLine,
  LAB_CHANNEL_CHOICES,
  labCardView,
  type HostMark,
  outcomeView,
  PENDING_STUCK_MS,
  shownAuto,
  shownChannel,
  UPDATE_CHANNELS,
  UPDATE_NOW_ANCHOR,
  UPDATE_NOW_ACTION,
  updateNowState,
  type HostActionsView,
  type UpdateNowState,
  type PodUpdatesView,
  type UpdateChannel,
  type UpdateSettings,
} from "./_lib/updates-model";
import {
  POD_UPDATES_KEY,
  PodUpdatesError,
  readPodUpdatesResponse,
  usePodUpdates,
} from "./_lib/use-pod-updates";
import { en, fr } from "./_lib/copy";
import { useT } from "../../../lib/i18n/locale-provider";

const CATALOGS = { en, fr };

export default function UpdatesPage() {
  const t = useT(CATALOGS);
  const q = usePodUpdates();

  return (
    <PageShell>
      <PageHeader
        title={navWord("updates")}
        description={t("page.description")}
      />
      {q.isLoading ? (
        // The three cards the page lands with, so nothing jumps on arrival.
        <div className="flex flex-col gap-4" aria-busy="true">
          {(["release.title", "auto.title", "now.title"] as const).map(
            (key) => (
              <SectionCard key={key} title={t(key)}>
                <ResourceRowSkeleton count={key === "release.title" ? 2 : 1} />
              </SectionCard>
            )
          )}
        </div>
      ) : q.isError || !q.data ? (
        <SectionCard title={t("release.title")}>
          {q.error instanceof PodUpdatesError && q.error.status === 404 ? (
            <ResourceRowEmpty message={t("release.older")} />
          ) : (
            <ResourceRowError
              message={t("release.failed")}
              onRetry={() => void q.refetch()}
            />
          )}
        </SectionCard>
      ) : q.data.lab ? (
        // A lab installs every build by itself: one card, not three.
        <LabCard view={q.data} />
      ) : (
        <div className="flex flex-col gap-4">
          <ReleaseCard view={q.data} />
          <div id={AUTO_UPDATE_ANCHOR} className="scroll-mt-4">
            <AutoUpdateCard view={q.data} />
          </div>
          <div id={UPDATE_NOW_ANCHOR} className="scroll-mt-4">
            <UpdateNowCard
              channel={shownChannel(q.data)}
              canEdit={q.data.canEdit}
            />
          </div>
        </div>
      )}
      <div className="mt-4">
        <RenderersDoor />
      </div>
    </PageShell>
  );
}

// ─── Renderers: a door to Display ──────────────────────────────────

function RenderersDoor() {
  const t = useT(CATALOGS);
  return (
    <SectionCard title={t("renderers.title")}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[12.5px] text-foreground/65">
          {t("renderers.door")}
        </p>
        <Button
          as={Link}
          href={displayTabHref("renderers")}
          size="sm"
          radius="md"
          variant="flat"
        >
          {t("renderers.door.open")}
        </Button>
      </div>
    </SectionCard>
  );
}

// ─── Release ────────────────────────────────────────────────────────

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
      <dt className="shrink-0 text-[12px] text-foreground/65 sm:w-36">
        {label}
      </dt>
      <dd className="min-w-0 break-words text-[12.5px] text-foreground">
        {value}
      </dd>
    </div>
  );
}

function ReleaseCard({ view }: { view: PodUpdatesView }) {
  const t = useT(CATALOGS);
  const { lastUpdate } = view;
  const release = currentRelease(lastUpdate);
  const outcome =
    lastUpdate.kind === "recorded" ? outcomeView(lastUpdate.outcome) : null;
  const when = lastUpdate.kind === "recorded" ? lastUpdate.outcome.at : null;
  // No room to update: the same clean action Pod health offers (one door).
  const cleanAction = view.canEdit ? diskCleanFor(lastUpdate) : null;
  const { onHostAction, sendingAction } = useHostActions();

  return (
    <SectionCard title={t("release.title")} hint={t("release.hint")}>
      <div className="flex flex-col gap-4">
        <dl className="flex flex-col gap-2">
          <Fact
            label={t("release.current")}
            value={
              release ? (
                <span className="font-mono">{release}</span>
              ) : (
                t("release.notRecorded")
              )
            }
          />
          {when && (
            <Fact
              label={t("release.last")}
              value={`${formatTimestamp(when)} (${formatRelative(when)})`}
            />
          )}
        </dl>

        {outcome ? (
          <div className="flex flex-wrap items-start gap-3">
            <StatusPill kind={outcome.kind} label={outcome.label} />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <p className="text-[13px] text-foreground">{outcome.sentence}</p>
              {outcome.reason && (
                <p className="text-[12.5px] text-foreground/65">
                  {t("release.why", { reason: outcome.reason })}
                </p>
              )}
              {cleanAction && (
                <div className="flex flex-col items-start gap-1 pt-1">
                  <p className="text-[12.5px] text-foreground/65">
                    {t("release.disk.hint")}
                  </p>
                  <Button
                    size="sm"
                    variant="flat"
                    isLoading={sendingAction === cleanAction}
                    isDisabled={sendingAction !== null}
                    onPress={() => onHostAction(cleanAction)}
                  >
                    {t("release.disk.run")}
                  </Button>
                </div>
              )}
            </div>
          </div>
        ) : (
          <p className="text-[12.5px] text-foreground/65">
            {lastUpdate.kind === "unreadable"
              ? t("release.unreadable")
              : t("release.none")}
          </p>
        )}
      </div>
    </SectionCard>
  );
}

// ─── Auto-update ────────────────────────────────────────────────────

/** The mark's word and the line's sentence: the words are `copy.ts`'s, the choice is `hostLine`'s. */
type T = TFunction<typeof en>;

const MARK_KEYS: Record<HostMark, keyof typeof en> = {
  scheduled: "auto.host.mark.scheduled",
  notRunning: "auto.host.mark.notRunning",
  waiting: "auto.host.mark.waiting",
  notScheduled: "auto.host.mark.notScheduled",
  serverDecides: "auto.host.mark.serverDecides",
  notReportedYet: "auto.host.mark.notReportedYet",
  unreadable: "auto.host.mark.unreadable",
};

function hostSentence(t: T, line: HostLine): string {
  const { channel, window } = line.params;
  // An empty window drops its clause rather than printing "nightly  (server time)".
  const hasWindow = window.length > 0;
  switch (line.token) {
    case "on":
      return hasWindow
        ? t("auto.host.on", { channel, window })
        : t("auto.host.onNoWindow", { channel });
    case "overrideOn":
      return hasWindow
        ? t("auto.host.overrideOn", { channel, window })
        : t("auto.host.overrideOnNoWindow", { channel });
    case "overrideOff":
      return t("auto.host.overrideOff");
    case "timerOffLinked":
      return t("auto.host.timerOffLinked");
    case "timerOff":
      return t("auto.host.timerOff");
    case "timerInactive":
      return t("auto.host.timerInactive");
    case "hostOff":
      return t("auto.host.hostOff");
    case "pending":
      return t("auto.host.pending");
    case "absent":
      return t("auto.host.absent");
    case "unreadable":
      return t("auto.host.unreadable");
    case "unknown":
      return t("auto.host.unknown");
  }
}

/** True once `active` has held for `ms`; resets the moment it stops. */
function useHeldFor(active: boolean, ms: number): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!active) {
      setHeld(false);
      return;
    }
    const id = setTimeout(() => setHeld(true), ms);
    return () => clearTimeout(id);
  }, [active, ms]);
  return held;
}

const SUBLINE_KEYS = {
  on: "auto.on",
  off: "auto.off",
  intentOn: "auto.intentOn",
  intentOff: "auto.intentOff",
} as const;

/** The one save of the setting (switch and channel), shared by both layouts. */
function useSaveSettings(t: T) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (patch: Partial<UpdateSettings>) => {
      const res = await fetch("/api/pod-updates/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      return readPodUpdatesResponse(res);
    },
    // The pod answers with the full view, so the saved setting is what it
    // stored — not what this page hoped it stored.
    onSuccess: (next) => queryClient.setQueryData(POD_UPDATES_KEY, next),
    onError: (err) =>
      addToast({
        title: t("auto.save.failed"),
        description:
          err instanceof PodUpdatesError && err.status === 403
            ? t("auto.save.forbidden")
            : t("auto.save.retry"),
        color: "danger",
      }),
  });
}

function AutoUpdateCard({ view }: { view: PodUpdatesView }) {
  const t = useT(CATALOGS);
  const { canEdit } = view;

  const save = useSaveSettings(t);

  const host = hostLine(view);
  const overridden = host?.overridden ?? false;
  const locked = !canEdit || save.isPending || overridden;
  const subline = autoSubline(view);
  const channel = shownChannel(view);
  const consequence = UPDATE_CHANNELS.find(
    (c) => c.id === channel
  )?.consequence;
  const stuck = useHeldFor(host?.token === "pending", PENDING_STUCK_MS);

  return (
    <SectionCard title={t("auto.title")} hint={t("auto.hint")}>
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-[13px] text-foreground">
              {t("auto.switch")}
            </span>
            {subline && (
              <span className="text-[12.5px] text-foreground/65">
                {t(SUBLINE_KEYS[subline])}
              </span>
            )}
          </div>
          <Switch
            size="sm"
            isSelected={shownAuto(view)}
            isDisabled={locked}
            onValueChange={(auto) => save.mutate({ auto })}
            aria-label={t("auto.switch")}
          />
        </div>

        {/* Polite live region, always mounted so a change of line is announced. */}
        <div aria-live="polite">
          {host && (
            // What the server itself does: one mark (none for an old pod) and one sentence.
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-start gap-3">
                {host.mark && (
                  <StatusPill
                    kind={host.kind}
                    label={t(MARK_KEYS[host.mark])}
                  />
                )}
                <p
                  className={`min-w-0 flex-1 text-[12.5px] ${
                    host.mark ? "text-foreground" : "text-foreground/65"
                  }`}
                >
                  {hostSentence(t, host)}
                  {stuck && host.token === "pending" && (
                    <> {t("auto.host.pendingStuck")}</>
                  )}
                </p>
              </div>
              {host.door === "update-now" && (
                <Link
                  href={`#${UPDATE_NOW_ANCHOR}`}
                  className="w-fit text-[12.5px] text-primary underline underline-offset-2"
                >
                  {t("auto.door.updateNow")}
                </Link>
              )}
            </div>
          )}
        </div>

        <RadioGroup
          label={t("auto.channel")}
          size="sm"
          value={channel}
          isDisabled={locked}
          onValueChange={(next) =>
            save.mutate({ channel: next as UpdateChannel })
          }
          classNames={{ label: "text-[12px] text-foreground/65" }}
        >
          {UPDATE_CHANNELS.map((c) => (
            <Radio key={c.id} value={c.id} description={c.description}>
              {c.label}
            </Radio>
          ))}
        </RadioGroup>
        {consequence && (
          <p className="text-[12.5px] text-foreground/65">{consequence}</p>
        )}
        {!canEdit && (
          <p className="text-[12.5px] text-foreground/65">
            {t("auto.adminOnly")}
          </p>
        )}
      </div>
    </SectionCard>
  );
}

// ─── Update now ─────────────────────────────────────────────────────

function updateNowLine(t: T, s: UpdateNowState): string | null {
  const when = "at" in s && s.at ? formatRelative(s.at) : "";
  switch (s.kind) {
    case "idle":
      return null;
    case "waiting":
      return t("now.waiting");
    case "busy":
      return t("now.busy");
    case "started":
      return t("now.started", { when });
    case "refused":
      return t(`now.refused.${s.reason}`, { when });
    case "failed":
      return t("now.failed", { when });
  }
}

/** Update now's state and door, shared by both layouts (pod admins only, like the door itself). */
function useUpdateNow(t: T, canEdit: boolean) {
  const health = trpc.podHealth.get.useQuery(undefined, {
    enabled: canEdit,
    refetchInterval: 30_000,
    retry: false,
  });
  const { onHostAction, sendingAction } = useHostActions();
  const state = updateNowState(
    (health.data?.actions as HostActionsView | undefined) ?? null
  );
  return {
    state,
    line: updateNowLine(t, state),
    blocked: state.kind === "waiting" || state.kind === "busy",
    sendingAction,
    onHostAction,
  };
}

function UpdateNowCard({
  channel,
  canEdit,
}: {
  channel: UpdateChannel;
  canEdit: boolean;
}) {
  const t = useT(CATALOGS);
  const label = UPDATE_CHANNELS.find((c) => c.id === channel)?.label ?? channel;
  const { line, blocked, sendingAction, onHostAction } = useUpdateNow(
    t,
    canEdit
  );
  return (
    <SectionCard title={t("now.title")} hint={t("now.hint")}>
      <div className="flex flex-col gap-3">
        <p className="text-[12.5px] text-foreground/65">
          {t("now.body", { channel: label })}
        </p>
        {canEdit ? (
          <Button
            size="sm"
            variant="flat"
            className="w-fit"
            isDisabled={blocked}
            isLoading={sendingAction === UPDATE_NOW_ACTION}
            onPress={() => onHostAction(UPDATE_NOW_ACTION)}
          >
            {t("now.run")}
          </Button>
        ) : (
          <p className="text-[12.5px] text-foreground/65">
            {t("now.adminOnly")}
          </p>
        )}
        {line && <p className="text-[12.5px] text-foreground">{line}</p>}
      </div>
    </SectionCard>
  );
}

// ─── Lab: one card ──────────────────────────────────────────────────

/** The clock time of an ISO instant, in the browser's locale (the date is in the age). */
function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function LabCard({ view }: { view: PodUpdatesView }) {
  const t = useT(CATALOGS);
  const { canEdit } = view;
  const save = useSaveSettings(t);
  const now = useUpdateNow(t, canEdit);
  const [open, setOpen] = useState(false);
  const lab = labCardView(view, now.state);
  if (!lab) return null;
  const locked =
    !canEdit || save.isPending || (hostLine(view)?.overridden ?? false);

  return (
    <div id={AUTO_UPDATE_ANCHOR} className="scroll-mt-4">
      <div id={UPDATE_NOW_ANCHOR} className="scroll-mt-4">
        <SectionCard title={t("release.title")}>
          <div className="flex flex-col gap-4">
            {/* Polite live region: an update starting or failing is announced. */}
            <div
              aria-live="polite"
              className="flex flex-wrap items-center gap-3"
            >
              <StatusPill kind={lab.kind} label={t(lab.statusKey)} />
              <span className="type-meta text-foreground/65">
                {lab.at
                  ? t("lab.build", {
                      age: formatRelative(lab.at),
                      time: clockTime(lab.at),
                    })
                  : t("lab.build.none")}
              </span>
            </div>

            <div className="flex flex-col gap-1">
              <p className="type-caption text-foreground">
                {t(lab.summaryKey)}
              </p>
              {lab.channelLine && (
                <p className="type-meta text-foreground/65">
                  {t(`lab.channel.${lab.channelLine}`)}
                </p>
              )}
            </div>

            {canEdit ? (
              <div className="flex flex-col items-start gap-1">
                <Button
                  size="sm"
                  variant={lab.updateNowPrimary ? "solid" : "flat"}
                  color={lab.updateNowPrimary ? "primary" : "default"}
                  isDisabled={now.blocked}
                  isLoading={now.sendingAction === UPDATE_NOW_ACTION}
                  onPress={() => now.onHostAction(UPDATE_NOW_ACTION)}
                >
                  {t("now.run")}
                </Button>
                <p className="type-meta text-foreground/65">
                  {t("lab.now.hint")}
                </p>
              </div>
            ) : (
              <p className="type-meta text-foreground/65">
                {t("now.adminOnly")}
              </p>
            )}
            {now.line && (
              <p className="type-meta text-foreground">{now.line}</p>
            )}

            <div className="flex flex-col items-start gap-3">
              <Button
                size="sm"
                variant="light"
                aria-expanded={open}
                onPress={() => setOpen((o) => !o)}
              >
                {t("lab.change")}
              </Button>
              {open && (
                <RadioGroup
                  aria-label={t("lab.change")}
                  size="sm"
                  value={lab.channel}
                  isDisabled={locked}
                  onValueChange={(next) =>
                    save.mutate({ channel: next as UpdateChannel })
                  }
                >
                  {LAB_CHANNEL_CHOICES.map((c) => (
                    <Radio key={c.id} value={c.id}>
                      {t(c.labelKey)}
                    </Radio>
                  ))}
                </RadioGroup>
              )}
            </div>
          </div>
        </SectionCard>
      </div>
    </div>
  );
}
