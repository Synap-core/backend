"use client";

/**
 * A document's versions as ONE line (founder design 8bfbdfdb, Proposal 2),
 * oldest to newest: a big numbered circle per release, a small dot per saved
 * draft between them, and a pulsing ring at the end for a change waiting on
 * the person. Icons carry the meaning (a flag: a release; a spark: an
 * agent's; a person: a person's); each mark's accessible name says the same
 * in words.
 *
 * Hover shows a mark's card (who, when, the one line of what changed,
 * Compare with now, Open this version); a press or Enter opens the same card
 * as a popover, which touch and the keyboard reach. Hover never takes focus:
 * the page under it may be being written in.
 *
 * While the page reads a version older than the document's release, one more
 * mark follows that version: a ring pointing on, whose card opens the newer
 * release.
 *
 * The flag after the last mark makes the last save a release, only for who
 * the pod lets release and only when that save is none yet. A document with
 * one version shows one circle. A long stretch of drafts folds
 * (`foldLine`); older rows load from the gap that stands for them.
 *
 * It fills the drawer of the version column (`version-column.tsx`) and leads
 * the document's time panel (`time-panel.tsx`); the column itself shows only
 * where the versions stand. Before a first release the flag is a labelled button.
 */

import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
} from "@heroui/react";
import {
  ArrowUpRight,
  ChevronLeft,
  Flag,
  GitCompare,
  Minus,
  type LucideIcon,
} from "lucide-react";
import type { Locale, TFunction } from "@synap-core/types/i18n";
import { formatRelative } from "@synap-core/types/value-format";
import { openIn } from "../../../../lib/open-in";
import type { en } from "./copy";
import { MakeRelease } from "./make-release";
import type { WaitingFacts } from "./time-panel-model";
import type { VersionAddress } from "./version-address";
import {
  ACTOR_ICON,
  DraftGlyph,
  NewerGlyph,
  ReleaseGlyph,
  VersionsNotice,
  WaitingGlyph,
  actorName,
  releaseTitle,
} from "./version-marks";
import {
  foldLine,
  type LineItem,
  type LineMark,
  type ReleaseEntry,
  type VersionsModel,
  readingOn,
} from "./versions-model";

type T = TFunction<typeof en>;

const FOCUS =
  "rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus";

/** One side of the line through a mark; none past either end. */
function Thread({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={`h-px flex-1 ${on ? "bg-foreground/20" : ""}`}
    />
  );
}

/** A mark on the line, with its card on hover and on press. */
function Mark({
  name,
  current,
  focusMe,
  before,
  after,
  wide,
  card,
  children,
}: {
  /** What a screen reader hears: what the icon and the card say. */
  name: string;
  /** This is the version the page shows. */
  current?: boolean;
  /** Take focus once drawn (the release just made). */
  focusMe?: boolean;
  before: boolean;
  after: boolean;
  wide?: boolean;
  card: (close: () => void) => ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [hover, setHover] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusMe) ref.current?.focus();
  }, [focusMe]);
  const body = card(() => {
    setOpen(false);
    setHover(false);
  });
  return (
    <Popover placement="bottom" isOpen={open} onOpenChange={setOpen}>
      <Tooltip
        placement="bottom"
        delay={150}
        closeDelay={150}
        isOpen={hover && !open}
        onOpenChange={setHover}
        content={body}
      >
        <span className="inline-flex">
          <PopoverTrigger>
            <button
              ref={ref}
              type="button"
              aria-label={name}
              aria-current={current ? "page" : undefined}
              className={`flex h-8 items-center ${wide ? "w-9" : "w-6"} ${FOCUS}`}
            >
              <Thread on={before} />
              {children}
              <Thread on={after} />
            </button>
          </PopoverTrigger>
        </span>
      </Tooltip>
      <PopoverContent aria-label={name}>{body}</PopoverContent>
    </Popover>
  );
}

/** A mark's card: who, when, one line of what changed, and its actions. */
function Card({
  icon: Icon,
  title,
  who,
  when,
  line,
  children,
}: {
  icon: LucideIcon;
  title?: string;
  who: string;
  when: string;
  line: string | null;
  children: ReactNode;
}) {
  return (
    <div
      data-version-card=""
      className="flex max-w-[260px] flex-col gap-1 px-1 py-1.5 text-left"
    >
      <p className="flex items-center gap-1.5 type-caption font-medium text-foreground">
        <Icon aria-hidden className="h-3.5 w-3.5 shrink-0 text-foreground/65" />
        {title ?? who}
      </p>
      <p className="type-meta text-foreground/65">
        {title ? `${who} · ${when}` : when}
      </p>
      {line && (
        <p className="line-clamp-2 type-meta text-foreground/80">{line}</p>
      )}
      <div className="-mx-2 flex flex-wrap">{children}</div>
    </div>
  );
}

export interface VersionCirclesProps {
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

export function VersionCircles(props: VersionCirclesProps): ReactElement {
  const { model, waiting, t, locale } = props;
  const [unfolded, setUnfolded] = useState(false);
  // The release just made: its circle takes focus once the list shows it.
  const [landedId, setLandedId] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const newestId = model.line[model.line.length - 1]?.id ?? null;
  const waits = waiting.length > 0;
  // The newest end is the one that matters: a line wider than its place
  // starts there, and stays where the person scrolled when older rows load.
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [newestId, waits]);

  if (model.status === "loading")
    return (
      <div
        data-version-line="loading"
        aria-busy="true"
        aria-label={t("versions.loading")}
        className="flex h-9 items-center gap-2"
      >
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className="h-4 w-4 rounded-full bg-foreground/[0.08] motion-safe:animate-pulse"
          />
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
  const whole = foldLine(model.line, true);
  const folded = foldLine(model.line, false);
  // The version read, by its own id: the address may name it by its number.
  const on = readingOn(model, props.reading.at);
  const readId = on?.id ?? props.reading.at;
  const newer = props.reading.compare === null ? (on?.newer ?? null) : null;
  // The version being read is never behind a fold.
  const readingFolded =
    readId !== null &&
    whole.some((i) => i.id === readId) &&
    !folded.some((i) => i.id === readId);
  const open = unfolded || readingFolded;
  const items = open ? whole : folded;
  const isRead = (id: string) =>
    readId === id && props.reading.compare === null;
  const lastSaved = model.lastSaved;
  const releasable =
    props.canRelease &&
    lastSaved !== null &&
    !model.releases.some((r) => r.id === lastSaved.id);

  const actions = (
    id: string,
    close: () => void,
    /** A release's own predecessor: "Compare with release 1". */
    previous?: { id: string; number: number }
  ) => (
    <>
      <Button
        size="sm"
        variant="light"
        radius="full"
        data-version-compare={id}
        startContent={<GitCompare aria-hidden className="h-3.5 w-3.5" />}
        onPress={() => {
          close();
          props.onOpen({ at: null, compare: id });
        }}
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
          onPress={() => {
            close();
            props.onOpen({ at: id, compare: previous.id });
          }}
        >
          {t("line.comparePrevious", { n: previous.number })}
        </Button>
      )}
      <Button
        size="sm"
        variant="light"
        radius="full"
        data-version-open={id}
        startContent={<ArrowUpRight aria-hidden className="h-3.5 w-3.5" />}
        onPress={() => {
          close();
          props.onOpen({ at: id, compare: null });
        }}
      >
        {t("line.open")}
      </Button>
    </>
  );

  const drawVersion = (
    mark: Exclude<LineMark, { kind: "gap" }>,
    before: boolean,
    after: boolean
  ) => {
    const current = isRead(mark.id);
    if (mark.kind === "release") {
      const { release } = mark;
      const title = releaseTitle(release, t);
      const when = ago(release.at);
      return (
        <Mark
          name={t("line.release.aria", {
            title,
            who: actorName(release.by, t, "object"),
            when,
          })}
          current={current}
          focusMe={landedId === release.id}
          before={before}
          after={after}
          wide
          card={(close) => (
            <Card
              icon={Flag}
              title={title}
              who={actorName(release.by, t)}
              when={when}
              line={mark.message}
            >
              {actions(
                mark.id,
                close,
                release.previousId && release.previousNumber !== null
                  ? { id: release.previousId, number: release.previousNumber }
                  : undefined
              )}
            </Card>
          )}
        >
          <ReleaseGlyph current={current}>{release.number}</ReleaseGlyph>
        </Mark>
      );
    }
    const { actor } = mark;
    const when = ago(mark.at);
    const name =
      actor.kind === "pod"
        ? t("line.version.pod", { when })
        : t(actor.kind === "agent" ? "line.version.agent" : "line.version", {
            who: actorName(actor, t, "object"),
            when,
          });
    return (
      <Mark
        name={name}
        current={current}
        before={before}
        after={after}
        card={(close) => (
          <Card
            icon={ACTOR_ICON[actor.kind]}
            who={
              actor.kind === "pod"
                ? t("versions.draft.pod")
                : actorName(actor, t)
            }
            when={when}
            // The pod's own checkpoint says nothing its name does not.
            line={actor.kind === "pod" ? null : mark.message}
          >
            {actions(mark.id, close)}
          </Card>
        )}
      >
        <DraftGlyph kind={actor.kind} current={current} />
      </Mark>
    );
  };

  const drawItem = (item: LineItem, before: boolean, after: boolean) => {
    if (item.kind === "gap")
      return (
        <button
          type="button"
          data-version-line-part="older"
          aria-label={t("versions.revisions.more")}
          title={t("versions.revisions.more")}
          aria-disabled={props.loadingMore || undefined}
          onClick={props.loadMore}
          className={`flex h-8 w-8 items-center text-foreground/65 hover:text-foreground ${FOCUS}`}
        >
          <Thread on={before} />
          <ChevronLeft aria-hidden className="h-3.5 w-3.5 shrink-0" />
          <Thread on={after} />
        </button>
      );
    if (item.kind === "more") {
      const label = open ? t("line.fewer") : t("line.more", { n: item.n });
      return (
        <button
          type="button"
          data-version-line-part="more"
          aria-expanded={open}
          aria-label={label}
          title={label}
          onClick={() => setUnfolded(!open)}
          className={`flex h-8 min-w-9 items-center type-label text-foreground/65 hover:text-foreground ${FOCUS}`}
        >
          <Thread on={before} />
          <span className="px-0.5">
            {open ? <Minus aria-hidden className="h-3 w-3" /> : `+${item.n}`}
          </span>
          <Thread on={after} />
        </button>
      );
    }
    return drawVersion(item, before, after);
  };

  return (
    <section
      data-version-line={first ? "first" : "ok"}
      aria-label={t("line.label")}
      className="flex min-w-0 flex-col"
    >
      <div className="flex min-w-0 items-center gap-1">
        <div ref={scroller} className="min-w-0 overflow-x-auto">
          <ol className="flex w-max items-center py-0.5">
            {items.map((item, i) => {
              const more = i < items.length - 1 || waits;
              const next = newer && item.id === readId ? newer : null;
              return (
                <Fragment key={item.id}>
                  <li data-version-mark={item.kind} className="flex shrink-0">
                    {drawItem(item, i > 0, more || next !== null)}
                  </li>
                  {next && (
                    <li data-version-mark="newer" className="flex shrink-0">
                      <NewerMark
                        release={next}
                        after={more}
                        onOpen={props.onOpen}
                        t={t}
                      />
                    </li>
                  )}
                </Fragment>
              );
            })}
            {waits && (
              <li data-version-mark="waiting" className="flex shrink-0">
                <WaitingMark
                  waiting={waiting}
                  before={items.length > 0}
                  ago={ago}
                  t={t}
                />
              </li>
            )}
          </ol>
        </div>
        {first && !releasable && (
          <span className="type-meta text-foreground/65">
            {t("line.first")}
          </span>
        )}
        {releasable && (
          <MakeRelease
            // The first release is an invitation: its button says so in words.
            mark={model.releases.length > 0}
            documentId={props.documentId}
            versionId={lastSaved.id}
            nextNumber={model.nextReleaseNumber}
            source={{ kind: "working", savedWhen: ago(lastSaved.at) }}
            name={t("line.last")}
            t={t}
            onMade={setLandedId}
            onRead={(id) => props.onOpen({ at: id, compare: null })}
          />
        )}
      </div>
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

/** After the version read: the newer release, one line and its door. */
function NewerMark({
  release,
  after,
  onOpen,
  t,
}: {
  release: ReleaseEntry;
  after: boolean;
  onOpen: (next: VersionAddress) => void;
  t: T;
}) {
  const says = t("newer.exists", { n: release.number });
  return (
    <Mark
      name={says}
      before
      after={after}
      card={(close) => (
        <div
          data-version-card=""
          className="flex items-center gap-1 px-1 type-caption text-foreground"
        >
          <span>{says}</span>
          <Button
            size="sm"
            variant="light"
            radius="full"
            data-version-newer={release.id}
            onPress={() => {
              close();
              onOpen({ at: release.id, compare: null });
            }}
          >
            {t("newer.open")}
          </Button>
        </div>
      )}
    >
      <NewerGlyph />
    </Mark>
  );
}

/** The change waiting on the person, at the end of the line, with its card. */
function WaitingMark({
  waiting,
  before,
  ago,
  t,
}: {
  waiting: readonly WaitingFacts[];
  before: boolean;
  ago: (at: string) => string;
  t: T;
}) {
  const next = waiting[0]!;
  const at = next.createdAt ? new Date(next.createdAt).toISOString() : null;
  return (
    <Mark
      name={t("line.waiting", { who: actorName(next.actor, t, "object") })}
      before={before}
      after={false}
      // Room for the pulse, so the line never scrolls with it.
      wide
      card={() => (
        <Card
          icon={ACTOR_ICON[next.actor.kind]}
          title={t("waiting.line", { who: actorName(next.actor, t) })}
          who={t("head.waiting", { n: waiting.length })}
          when={at ? ago(at) : t("when.now")}
          line={next.heading}
        >
          <Button
            as="a"
            href={
              openIn({
                kind: "object",
                objectKind: "proposal",
                id: next.id,
              }).href
            }
            size="sm"
            variant="light"
            radius="full"
            startContent={<ArrowUpRight aria-hidden className="h-3.5 w-3.5" />}
          >
            {t("waiting.review")}
          </Button>
        </Card>
      )}
    >
      <WaitingGlyph />
    </Mark>
  );
}
