"use client";

/**
 * A document's versions in its time panel (versions plan b24e4f1a, Track 2
 * slice 4), drawn from `versions-model.ts`: the working copy first (what is
 * edited; "Make release" lives on it), then its releases, newest first
 * ("Release 3 · Pricing agreed", who released it, when), then "Show all
 * revisions", which reveals the saved drafts, an agent's run folded into one
 * row ("12 agent edits by Claude") that opens in place.
 *
 * Every row is a door to that version on the document's page, read-only
 * (`?at=`); a release also opens a compare (with the working copy, with the
 * release before it). Rows ride the request story's rail (`Item`), the one
 * grammar the panel's feed draws: the working copy is "now", a release is
 * done, a draft is a hollow mark, and each says what it is in words.
 *
 * States: loading, failed (Try again), stale (a refresh failed: the rows
 * read before stay, said), and no release yet (the one-line why, with
 * Make release on the working copy).
 */

import { useEffect, useId, useRef, useState } from "react";
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { ChevronDown, ChevronRight, GitCompare, RotateCw } from "lucide-react";
import type { Locale, TFunction } from "@synap-core/types/i18n";
import { formatDateTime, formatRelative } from "@synap-core/types/value-format";
import { Item } from "../../request/request-story-view";
import type { en } from "./copy";
import { MakeRelease } from "./make-release";
import type { TimeActor } from "./time-panel-model";
import { WORKING_COPY, type VersionAddress } from "./version-address";
import type {
  AgentRunEntry,
  DraftEntry,
  ReleaseEntry,
  VersionsModel,
} from "./versions-model";

type T = TFunction<typeof en>;

/** Releases shown before "Show all N releases" (beside the feed). */
export const RELEASES_SHOWN = 3;

function actorName(
  actor: TimeActor,
  t: T,
  /** After "by": "you", never "You", inside a sentence. */
  place: "subject" | "object" = "subject"
): string {
  if (actor.you) return t(place === "object" ? "actor.youObject" : "actor.you");
  if (actor.name) return actor.name;
  if (actor.kind === "agent") return t("actor.agent");
  if (actor.kind === "pod") return t("actor.pod");
  return t("actor.person");
}

export function releaseTitle(
  r: { number: number; label: string | null },
  t: T
): string {
  return r.label
    ? t("versions.release.label", { n: r.number, label: r.label })
    : t("versions.release", { n: r.number });
}

/**
 * A row door's accessible name: the visible text FIRST, then what it opens
 * ("Release 2 · Pricing agreed. Read release 2 (Pricing agreed)"), so a voice
 * user who says what they see reaches it (WCAG 2.5.3, label in name).
 */
export function openRowName(label: string, name: string, t: T): string {
  return `${label}. ${t("versions.read", { name })}`;
}

/** A row's title: a door to that version, read-only. */
function OpenRow({
  label,
  name,
  current,
  focusMe,
  onOpen,
  t,
}: {
  label: string;
  name: string;
  /** This is the version the page shows. */
  current: boolean;
  /** Take focus once drawn (the release just made). */
  focusMe?: boolean;
  onOpen: () => void;
  t: T;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusMe) ref.current?.focus();
  }, [focusMe]);
  return (
    <button
      ref={ref}
      type="button"
      aria-label={openRowName(label, name, t)}
      aria-current={current ? "page" : undefined}
      onClick={onOpen}
      className="self-start rounded-sm text-left text-[13px] font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus aria-[current=page]:underline"
    >
      {label}
    </button>
  );
}

export interface VersionsSectionProps {
  documentId: string;
  model: VersionsModel;
  t: T;
  locale: Locale;
  /** The person may edit the document: Make release is offered (the pod decides). */
  canRelease: boolean;
  /** What the page shows now (marks the row read). */
  reading: VersionAddress;
  /** Beside the feed: a few releases, then "Show all". */
  capped: boolean;
  onOpen: (next: VersionAddress) => void;
  loadMore: () => void;
  loadingMore: boolean;
  /** The release just made: its row takes focus once drawn. */
  landedId: string | null;
  onReleased: (versionId: string) => void;
}

export function VersionsSection(props: VersionsSectionProps) {
  const { model, t, locale } = props;
  const [allReleases, setAllReleases] = useState(false);
  const [revisions, setRevisions] = useState(false);
  const revisionsId = useId();
  const headingId = useId();
  const now = Date.now();

  if (model.status === "loading")
    return (
      <section
        data-versions="loading"
        aria-busy="true"
        aria-label={t("versions.loading")}
        className="flex flex-col gap-2"
      >
        {[0, 1].map((i) => (
          <span
            key={i}
            className="h-3 w-3/5 rounded bg-foreground/[0.06] motion-safe:animate-pulse"
          />
        ))}
      </section>
    );

  if (model.status === "failed")
    return (
      <section
        data-versions="failed"
        role="alert"
        className="flex flex-wrap items-center gap-2 text-[12.5px] text-status-stale"
      >
        <span>{t("versions.failed")}</span>
        {model.retry && (
          <Button
            size="sm"
            variant="flat"
            radius="full"
            startContent={<RotateCw aria-hidden className="h-3.5 w-3.5" />}
            onPress={model.retry}
          >
            {t("retry")}
          </Button>
        )}
      </section>
    );

  const releases =
    props.capped && !allReleases
      ? model.releases.slice(0, RELEASES_SHOWN)
      : model.releases;
  // The last save is already a release: nothing newer to release.
  const savedRelease = model.lastSaved
    ? (model.releases.find((r) => r.id === model.lastSaved!.id) ?? null)
    : null;
  const reading = props.reading;
  const readsWorking = reading.at === null && reading.compare === null;
  const lastSavedWhen = model.lastSaved
    ? formatRelative(model.lastSaved.at, now, { locale })
    : "";

  return (
    <section
      data-versions="ok"
      aria-labelledby={headingId}
      className="flex flex-col gap-1"
    >
      <h3 id={headingId} className="pb-1 text-[12px] text-foreground/60">
        {t("versions.title")}
      </h3>

      {model.stale && (
        <div
          data-versions-part="stale"
          role="status"
          className="flex flex-wrap items-center gap-2 pb-2 text-[12.5px] text-status-stale"
        >
          <span>{t("versions.stale")}</span>
          {model.retry && (
            <Button
              size="sm"
              variant="light"
              radius="full"
              startContent={<RotateCw aria-hidden className="h-3.5 w-3.5" />}
              onPress={model.retry}
            >
              {t("retry")}
            </Button>
          )}
        </div>
      )}

      <ol className="flex flex-col">
        {/* The working copy: the document as it is edited. */}
        <Item
          when=""
          mark="now"
          rail={releases.length > 0 ? "done" : null}
          node="now"
        >
          <div data-version-row="working" className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <OpenRow
                label={t("versions.working")}
                name={t("name.working")}
                current={readsWorking}
                onOpen={() => props.onOpen(WORKING_COPY)}
                t={t}
              />
              <span className="rounded-full border border-foreground/15 px-1.5 text-[11.5px] text-foreground/70">
                {t("versions.working.mark")}
              </span>
            </div>
            <span className="text-[12px] text-foreground/65">
              {model.lastSaved
                ? t("versions.working.saved", { when: lastSavedWhen })
                : t("versions.working.unsaved")}
            </span>
            {props.canRelease && model.lastSaved && savedRelease && (
              <span
                data-release-already={savedRelease.id}
                className="text-[12px] text-foreground/65"
              >
                {t("release.already.reason", { n: savedRelease.number })}
              </span>
            )}
            {props.canRelease && model.lastSaved && !savedRelease && (
              <div>
                <MakeRelease
                  documentId={props.documentId}
                  versionId={model.lastSaved.id}
                  nextNumber={model.nextReleaseNumber}
                  source={{ kind: "working", savedWhen: lastSavedWhen }}
                  name={t("name.working")}
                  t={t}
                  onMade={props.onReleased}
                  onRead={(id) => props.onOpen({ at: id, compare: null })}
                />
              </div>
            )}
          </div>
        </Item>

        {releases.map((r, i) => (
          <Item
            key={r.id}
            when={formatRelative(r.at, now, { locale })}
            mark="done"
            rail={i < releases.length - 1 ? "done" : null}
            node="past"
          >
            <ReleaseRow
              release={r}
              props={props}
              current={reading.at === r.id && reading.compare === null}
            />
          </Item>
        ))}
      </ol>

      {model.releases.length === 0 && (
        <div data-versions-part="no-release" className="flex flex-col gap-1">
          <p className="text-[13px] font-medium text-foreground">
            {t("versions.none.title")}
          </p>
          <p className="text-[12.5px] text-foreground/70">
            {t("versions.none.body")}
          </p>
        </div>
      )}

      {props.capped && model.releases.length > RELEASES_SHOWN && (
        <div>
          <Button
            size="sm"
            variant="light"
            radius="full"
            data-versions-part="all-releases"
            aria-expanded={allReleases}
            onPress={() => setAllReleases((a) => !a)}
          >
            {allReleases
              ? t("versions.releases.fewer")
              : t("versions.releases.all", { n: model.releases.length })}
          </Button>
        </div>
      )}

      <div>
        <Button
          size="sm"
          variant="light"
          radius="full"
          data-versions-part="revisions-toggle"
          aria-expanded={revisions}
          aria-controls={revisionsId}
          startContent={
            revisions ? (
              <ChevronDown aria-hidden className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight aria-hidden className="h-3.5 w-3.5" />
            )
          }
          onPress={() => setRevisions((r) => !r)}
        >
          {revisions
            ? t("versions.revisions.hide")
            : t("versions.revisions.show")}
        </Button>
      </div>
      <div id={revisionsId} hidden={!revisions}>
        {revisions && (
          <Revisions model={model} props={props} reading={reading} now={now} />
        )}
      </div>
    </section>
  );
}

function ReleaseRow({
  release: r,
  props,
  current,
}: {
  release: ReleaseEntry;
  props: VersionsSectionProps;
  current: boolean;
}) {
  const { t } = props;
  const title = releaseTitle(r, t);
  const name = r.label
    ? t("name.releaseLabel", { n: r.number, label: r.label })
    : t("name.release", { n: r.number });
  return (
    <div
      data-version-row="release"
      data-release-number={r.number}
      className="flex flex-col gap-1"
    >
      <div className="flex flex-wrap items-center gap-2">
        <OpenRow
          label={title}
          name={name}
          current={current}
          focusMe={props.landedId === r.id}
          onOpen={() => props.onOpen({ at: r.id, compare: null })}
          t={t}
        />
        {r.current && (
          <span
            data-release-current=""
            className="rounded-full border border-success/50 px-1.5 text-[11.5px] text-foreground/80"
          >
            {t("versions.release.current")}
          </span>
        )}
      </div>
      <span className="text-[12px] text-foreground/65">
        {t("versions.release.by", { who: actorName(r.by, t, "object") })}
      </span>
      <div>
        <Dropdown placement="bottom-start">
          <DropdownTrigger>
            <Button
              size="sm"
              variant="light"
              radius="full"
              data-release-compare={r.number}
              // Every release row has one: each says which it compares.
              aria-label={t("versions.compare.aria", { name })}
              startContent={<GitCompare aria-hidden className="h-3.5 w-3.5" />}
            >
              {t("versions.compare")}
            </Button>
          </DropdownTrigger>
          <DropdownMenu
            aria-label={t("versions.compare")}
            onAction={(key) => {
              if (key === "working") props.onOpen({ at: null, compare: r.id });
              else if (key === "previous" && r.previousId)
                props.onOpen({ at: r.id, compare: r.previousId });
            }}
          >
            {[
              <DropdownItem key="working">
                {t("versions.compare.working", { name })}
              </DropdownItem>,
              ...(r.previousId && r.previousNumber !== null
                ? [
                    <DropdownItem key="previous">
                      {t("versions.compare.previous", {
                        name,
                        n: r.previousNumber,
                      })}
                    </DropdownItem>,
                  ]
                : []),
            ]}
          </DropdownMenu>
        </Dropdown>
      </div>
    </div>
  );
}

function DraftLine({
  draft,
  props,
  reading,
  now,
}: {
  draft: DraftEntry;
  props: VersionsSectionProps;
  reading: VersionAddress;
  now: number;
}) {
  const { t, locale } = props;
  const label =
    draft.actor.kind === "pod"
      ? t("versions.draft.pod")
      : t("versions.draft.line", { who: actorName(draft.actor, t) });
  return (
    <div data-version-row="draft" className="flex flex-col gap-0.5">
      <OpenRow
        label={label}
        name={t("name.draft", {
          when: formatDateTime(draft.at, now, { locale }),
        })}
        current={reading.at === draft.id && reading.compare === null}
        onOpen={() => props.onOpen({ at: draft.id, compare: null })}
        t={t}
      />
      {draft.message && (
        <span className="text-[12px] text-foreground/65">{draft.message}</span>
      )}
    </div>
  );
}

function RunLine({
  run,
  props,
  reading,
  now,
}: {
  run: AgentRunEntry;
  props: VersionsSectionProps;
  reading: VersionAddress;
  now: number;
}) {
  const { t, locale } = props;
  const [open, setOpen] = useState(false);
  const listId = useId();
  const who = actorName(run.actor, t, "object");
  return (
    <div data-version-row="run" className="flex flex-col gap-1">
      <span className="text-[13px] text-foreground/90">
        {t("versions.run", { n: run.drafts.length, who })}
      </span>
      <div>
        <Button
          size="sm"
          variant="light"
          radius="full"
          aria-expanded={open}
          aria-controls={listId}
          startContent={
            open ? (
              <ChevronDown aria-hidden className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight aria-hidden className="h-3.5 w-3.5" />
            )
          }
          onPress={() => setOpen((o) => !o)}
        >
          {open
            ? t("versions.run.hide")
            : t("versions.run.show", { n: run.drafts.length })}
        </Button>
      </div>
      <ol id={listId} hidden={!open} className="flex flex-col gap-1 pl-3">
        {open &&
          run.drafts.map((d) => (
            <li key={d.id} className="flex flex-col">
              <OpenRow
                label={formatDateTime(d.at, now, { locale })}
                name={t("name.draft", {
                  when: formatDateTime(d.at, now, { locale }),
                })}
                current={reading.at === d.id && reading.compare === null}
                onOpen={() => props.onOpen({ at: d.id, compare: null })}
                t={t}
              />
            </li>
          ))}
      </ol>
    </div>
  );
}

function Revisions({
  model,
  props,
  reading,
  now,
}: {
  model: VersionsModel;
  props: VersionsSectionProps;
  reading: VersionAddress;
  now: number;
}) {
  const { t, locale } = props;
  if (model.revisions.length === 0)
    return (
      <p
        data-versions-part="no-revisions"
        className="py-1 text-[12.5px] text-foreground/70"
      >
        {t("versions.revisions.none")}
      </p>
    );
  return (
    <div data-versions-part="revisions" className="flex flex-col pt-1">
      <ol className="flex flex-col">
        {model.revisions.map((entry, i) => (
          <Item
            key={entry.kind === "run" ? entry.key : entry.id}
            when={formatRelative(entry.at, now, { locale })}
            mark="wait"
            rail={i < model.revisions.length - 1 ? "next" : null}
            node="past"
          >
            {entry.kind === "run" ? (
              <RunLine run={entry} props={props} reading={reading} now={now} />
            ) : (
              <DraftLine
                draft={entry}
                props={props}
                reading={reading}
                now={now}
              />
            )}
          </Item>
        ))}
      </ol>
      {model.moreRevisions && (
        <div>
          <Button
            size="sm"
            variant="light"
            radius="full"
            data-versions-part="more"
            isLoading={props.loadingMore}
            onPress={props.loadMore}
          >
            {t("versions.revisions.more")}
          </Button>
        </div>
      )}
    </div>
  );
}
