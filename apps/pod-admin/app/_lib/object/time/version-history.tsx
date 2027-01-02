"use client";

/**
 * A document's versions as a COLUMN, NEWEST FIRST: what is latest needs no
 * scroll. A thin rail runs through the marks. From the top:
 *   - a change waiting on the person (a pulsing ring, one door: Review);
 *   - the release door, the one primary action, only for who the pod lets
 *     release and only when the last save is no release yet;
 *   - the newer-release pointer, when an older release is being read;
 *   - the drafts saved since the last release, under "Not released yet";
 *   - each release (a numbered circle, its title, who and when, one line of
 *     what changed), with the drafts saved on the way to it folded under it
 *     as ONE disclosure row ("N drafts").
 * "Load older" ends the column when older rows are not read yet.
 *
 * Progressive disclosure: a row is one button, its whole face the target;
 * pressing it opens the row inline (one at a time) to the full message and
 * its actions (Open, Compare with now, and for a release Compare with the one
 * before). Nothing lives in a popover or a tooltip, so touch and keyboard
 * reach everything. The version being read wears a ring and the word
 * "Viewing"; the fold that holds it is open and stays open.
 *
 * It fills the drawer of the version column (`version-column.tsx`) and leads
 * the document's time panel (`time-panel.tsx`): one design in both places.
 * The grouping is pure (`groupHistory` in `versions-model.ts`).
 */

import {
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { Button } from "@heroui/react";
import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  GitCompare,
} from "lucide-react";
import type { Locale, TFunction } from "@synap-core/types/i18n";
import { formatRelative } from "@synap-core/types/value-format";
import { openIn } from "../../../../lib/open-in";
import type { en } from "./copy";
import { MakeRelease } from "./make-release";
import type { WaitingFacts } from "./time-panel-model";
import type { VersionAddress } from "./version-address";
import {
  DraftGlyph,
  NewerGlyph,
  ReleaseGlyph,
  VersionsNotice,
  WaitingGlyph,
  actorName,
  releaseTitle,
} from "./version-marks";
import {
  groupHistory,
  readingOn,
  type DraftEntry,
  type ReleaseGroup,
  type VersionsModel,
} from "./versions-model";

type T = TFunction<typeof en>;

const FOCUS =
  "focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus";

/** A row's face: one button, at least 40px high, the whole row the target. */
const FACE = `flex min-h-10 w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-foreground/5 ${FOCUS}`;

/**
 * One row of the column: the rail with its mark on the left, the row's own
 * content on the right. The rail line runs through the mark's middle (the
 * middle of a 40px face), and stops there at either end of the column.
 */
function Item({
  mark,
  glyph,
  first,
  last,
  children,
}: {
  /** The `data-version-mark` of the row; none for a heading or the door. */
  mark?: string;
  glyph: ReactNode;
  first: boolean;
  last: boolean;
  children: ReactNode;
}) {
  const line = first
    ? last
      ? "hidden"
      : "top-5 bottom-0"
    : last
      ? "top-0 h-5"
      : "inset-y-0";
  return (
    <li data-version-mark={mark} className="flex min-w-0 gap-2">
      <div className="relative flex w-7 shrink-0 justify-center" aria-hidden>
        <span
          className={`absolute left-1/2 w-px -translate-x-1/2 bg-foreground/20 ${line}`}
        />
        <span className="relative flex h-10 items-center">
          {glyph ? (
            <span className="rounded-full bg-background">{glyph}</span>
          ) : null}
        </span>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">{children}</div>
    </li>
  );
}

/** A row that opens inline: its face, and under it what it discloses. */
function Disclosure({
  open,
  onToggle,
  current,
  focusMe,
  t,
  face,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  current: boolean;
  focusMe?: boolean;
  t: T;
  face: ReactNode;
  /** The full message and the actions. */
  children: ReactNode;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusMe) ref.current?.focus();
  }, [focusMe]);
  return (
    <>
      <button
        ref={ref}
        type="button"
        aria-expanded={open}
        aria-current={current ? "page" : undefined}
        onClick={onToggle}
        className={`${FACE} ${current ? "ring-1 ring-primary" : ""}`}
      >
        <span className="flex min-w-0 flex-1 flex-col">{face}</span>
        {current && (
          <span className="shrink-0 type-label font-medium text-primary">
            {t("history.viewing")}
          </span>
        )}
        <ChevronDown
          aria-hidden
          className={`h-3.5 w-3.5 shrink-0 text-foreground/65 ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && (
        <div
          data-version-card=""
          className="flex flex-col gap-1 px-2 pb-2 pt-1"
        >
          {children}
        </div>
      )}
    </>
  );
}

export interface VersionHistoryProps {
  documentId: string;
  model: VersionsModel;
  /** The changes waiting on the person, as the feed names them. */
  waiting: readonly WaitingFacts[];
  t: T;
  locale: Locale;
  /** The pod lets this reader make a release. */
  canRelease: boolean;
  /** What the page shows now. */
  reading: VersionAddress;
  onOpen: (next: VersionAddress) => void;
  loadMore: () => void;
  loadingMore: boolean;
}

export function VersionHistory(props: VersionHistoryProps): ReactElement {
  const { model, waiting, t, locale } = props;
  // One row open at a time.
  const [openId, setOpenId] = useState<string | null>(null);
  // Folds the person opened (a fold holding the version read is open anyway).
  const [folds, setFolds] = useState<ReadonlySet<string>>(new Set());
  // The release just made: its row takes focus once the list shows it.
  const [landedId, setLandedId] = useState<string | null>(null);
  const waits = waiting.length > 0;

  if (model.status === "loading")
    return (
      <div
        data-version-line="loading"
        aria-busy="true"
        aria-label={t("versions.loading")}
        className="flex flex-col"
      >
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex min-h-10 items-center gap-2 px-2">
            <span className="h-4 w-4 shrink-0 rounded-full bg-foreground/[0.08] motion-safe:animate-pulse" />
            <span className="flex flex-1 flex-col gap-1">
              <span className="h-3 w-1/2 rounded bg-foreground/[0.08] motion-safe:animate-pulse" />
              <span className="h-3 w-3/4 rounded bg-foreground/[0.08] motion-safe:animate-pulse" />
            </span>
          </div>
        ))}
      </div>
    );
  if (model.status === "failed")
    return (
      <VersionsNotice
        part="failed"
        text={t("versions.failed")}
        retry={model.retry}
        t={t}
      />
    );
  if (model.line.length === 0 && !waits)
    return (
      <p data-version-line="none" className="type-meta text-foreground/65">
        {t("chip.none")}
      </p>
    );

  const now = Date.now();
  const ago = (at: string) => formatRelative(at, now, { locale });
  const first = model.line.length === 1 && !waits;
  // The version read, by its own id: the address may name it by its number.
  const on = readingOn(model, props.reading.at);
  const readId = on?.id ?? props.reading.at;
  const newer = props.reading.compare === null ? (on?.newer ?? null) : null;
  const isRead = (id: string) =>
    readId === id && props.reading.compare === null;
  const view = groupHistory(model.line, readId);
  const lastSaved = model.lastSaved;
  // The last save, when it may become a release: only for who the pod lets,
  // and only while it is no release yet.
  const toRelease =
    props.canRelease &&
    lastSaved !== null &&
    !model.releases.some((r) => r.id === lastSaved.id)
      ? lastSaved
      : null;

  const toggleRow = (id: string) => setOpenId(openId === id ? null : id);
  const foldOpen = (id: string, held: boolean) => held || folds.has(id);
  const toggleFold = (id: string) =>
    setFolds((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const actions = (
    id: string,
    /** A release's own predecessor: "Compare with release 1". */
    previous?: { id: string; number: number }
  ) => (
    <div className="flex flex-wrap gap-1">
      <Button
        size="sm"
        variant="light"
        radius="full"
        data-version-open={id}
        startContent={<ArrowUpRight aria-hidden className="h-3.5 w-3.5" />}
        onPress={() => props.onOpen({ at: id, compare: null })}
      >
        {t("line.open")}
      </Button>
      <Button
        size="sm"
        variant="light"
        radius="full"
        data-version-compare={id}
        startContent={<GitCompare aria-hidden className="h-3.5 w-3.5" />}
        onPress={() => props.onOpen({ at: null, compare: id })}
      >
        {t("line.compare")}
      </Button>
      {previous && (
        <Button
          size="sm"
          variant="light"
          radius="full"
          data-version-compare-previous={id}
          startContent={<GitCompare aria-hidden className="h-3.5 w-3.5" />}
          onPress={() => props.onOpen({ at: id, compare: previous.id })}
        >
          {t("line.comparePrevious", { n: previous.number })}
        </Button>
      )}
    </div>
  );

  // Every row of the column, top to bottom; the rail needs to know the ends.
  const rows: ((first: boolean, last: boolean) => ReactElement)[] = [];

  if (waits) {
    const next = waiting[0]!;
    rows.push((f, l) => (
      <Item
        key="waiting"
        mark="waiting"
        glyph={<WaitingGlyph />}
        first={f}
        last={l}
      >
        <div className="flex min-h-10 items-center gap-2 px-2 py-1">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="type-caption font-medium text-foreground">
              {t("waiting.line", { who: actorName(next.actor, t) })}
            </span>
            <span className="line-clamp-1 type-meta text-foreground/65">
              {waiting.length > 1
                ? `${t("head.waiting", { n: waiting.length })} · ${next.heading}`
                : next.heading}
            </span>
          </span>
          <Button
            as="a"
            href={
              openIn({ kind: "object", objectKind: "proposal", id: next.id })
                .href
            }
            size="sm"
            variant="flat"
            color="primary"
            radius="full"
            className="shrink-0"
            startContent={<ArrowUpRight aria-hidden className="h-3.5 w-3.5" />}
          >
            {t("waiting.review")}
          </Button>
        </div>
      </Item>
    ));
  }

  if (toRelease || first) {
    rows.push((f, l) => (
      <Item key="door" glyph={null} first={f} last={l}>
        <div className="flex min-h-10 items-center px-2 py-1">
          {toRelease ? (
            <MakeRelease
              documentId={props.documentId}
              versionId={toRelease.id}
              nextNumber={model.nextReleaseNumber}
              source={{ kind: "working", savedWhen: ago(toRelease.at) }}
              name={t("line.last")}
              t={t}
              onMade={setLandedId}
              onRead={(id) => props.onOpen({ at: id, compare: null })}
            />
          ) : (
            <span className="type-meta text-foreground/65">
              {t("line.first")}
            </span>
          )}
        </div>
      </Item>
    ));
  }

  if (newer) {
    rows.push((f, l) => (
      <Item key="newer" mark="newer" glyph={<NewerGlyph />} first={f} last={l}>
        <div className="flex min-h-10 items-center gap-2 px-2 py-1">
          <span className="min-w-0 flex-1 type-caption text-foreground">
            {t("newer.exists", { n: newer.number })}
          </span>
          <Button
            size="sm"
            variant="light"
            radius="full"
            className="shrink-0"
            data-version-newer={newer.id}
            onPress={() => props.onOpen({ at: newer.id, compare: null })}
          >
            {t("newer.open")}
          </Button>
        </div>
      </Item>
    ));
  }

  const draftRow = (d: DraftEntry) => {
    const when = ago(d.at);
    const pod = d.actor.kind === "pod";
    const who = pod ? t("versions.draft.pod") : actorName(d.actor, t);
    // The pod's own checkpoint says nothing its name does not.
    const message = pod ? null : d.message;
    const current = isRead(d.id);
    rows.push((f, l) => (
      <Item
        key={d.id}
        mark="draft"
        glyph={<DraftGlyph kind={d.actor.kind} current={current} />}
        first={f}
        last={l}
      >
        <Disclosure
          open={openId === d.id}
          onToggle={() => toggleRow(d.id)}
          current={current}
          t={t}
          face={
            <>
              <span className="type-caption text-foreground">
                {who}
                {d.actor.kind === "agent" && d.actor.name && (
                  <span className="sr-only"> ({t("actor.agent")})</span>
                )}
                <span className="text-foreground/65"> · {when}</span>
              </span>
              {message && openId !== d.id && (
                <span className="line-clamp-1 type-meta text-foreground/65">
                  {message}
                </span>
              )}
            </>
          }
        >
          {message && (
            <p className="whitespace-pre-wrap type-meta text-foreground/80">
              {message}
            </p>
          )}
          {actions(d.id)}
        </Disclosure>
      </Item>
    ));
  };

  /** "N drafts": a row that folds them, its chevron and state a mark. */
  const foldRow = (id: string, drafts: DraftEntry[], held: boolean) => {
    const open = foldOpen(id, held);
    rows.push((f, l) => (
      <Item
        key={`more:${id}`}
        mark="more"
        glyph={
          <span className="inline-block h-1.5 w-1.5 rounded-full bg-foreground/30" />
        }
        first={f}
        last={l}
      >
        <button
          type="button"
          data-version-line-part="more"
          aria-expanded={open}
          onClick={() => toggleFold(id)}
          className={`${FACE} type-meta text-foreground/65`}
        >
          {open ? (
            <ChevronDown aria-hidden className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <ChevronRight aria-hidden className="h-3.5 w-3.5 shrink-0" />
          )}
          {t("history.drafts", { n: drafts.length })}
        </button>
      </Item>
    ));
    if (open) drafts.forEach(draftRow);
  };

  const { unreleased } = view;
  if (unreleased.shown.length > 0) {
    rows.push((f, l) => (
      <Item key="unreleased" glyph={null} first={f} last={l}>
        <p className="flex min-h-10 items-center px-2 type-label text-foreground/65">
          {t("history.unreleased")}
        </p>
      </Item>
    ));
    unreleased.shown.forEach(draftRow);
    if (unreleased.folded.length > 0)
      foldRow("unreleased", unreleased.folded, unreleased.open);
  }

  const releaseRow = (g: ReleaseGroup) => {
    const { release } = g.mark;
    const title = releaseTitle(release, t);
    const current = isRead(g.id);
    const when = ago(release.at);
    rows.push((f, l) => (
      <Item
        key={g.id}
        mark="release"
        glyph={<ReleaseGlyph current={current}>{release.number}</ReleaseGlyph>}
        first={f}
        last={l}
      >
        <Disclosure
          open={openId === g.id}
          onToggle={() => toggleRow(g.id)}
          current={current}
          focusMe={landedId === g.id}
          t={t}
          face={
            <>
              <span className="type-caption font-medium text-foreground">
                {title}
              </span>
              <span className="type-meta text-foreground/65">
                {actorName(release.by, t)} · {when}
              </span>
              {g.mark.message && openId !== g.id && (
                <span className="line-clamp-1 type-meta text-foreground/80">
                  {g.mark.message}
                </span>
              )}
            </>
          }
        >
          {g.mark.message && (
            <p className="whitespace-pre-wrap type-meta text-foreground/80">
              {g.mark.message}
            </p>
          )}
          {actions(
            g.id,
            release.previousId && release.previousNumber !== null
              ? { id: release.previousId, number: release.previousNumber }
              : undefined
          )}
        </Disclosure>
      </Item>
    ));
    if (g.drafts.length > 1) foldRow(g.id, g.drafts, g.open);
    else g.drafts.forEach(draftRow);
  };
  view.groups.forEach(releaseRow);

  if (view.older) {
    rows.push((f, l) => (
      <Item
        key="older"
        mark="gap"
        glyph={
          <span className="inline-block h-1.5 w-1.5 rounded-full bg-foreground/30" />
        }
        first={f}
        last={l}
      >
        <button
          type="button"
          data-version-line-part="older"
          aria-disabled={props.loadingMore || undefined}
          onClick={props.loadMore}
          className={`${FACE} type-meta text-foreground/65`}
        >
          {t("versions.revisions.more")}
        </button>
      </Item>
    ));
  }

  return (
    <section
      data-version-line={first ? "first" : "ok"}
      aria-label={t("line.label")}
      className="flex min-w-0 flex-col gap-2"
    >
      <ol className="flex min-w-0 flex-col">
        {rows.map((draw, i) => draw(i === 0, i === rows.length - 1))}
      </ol>
      {model.stale && (
        <VersionsNotice
          part="stale"
          text={t("versions.stale")}
          retry={model.retry}
          t={t}
        />
      )}
    </section>
  );
}
