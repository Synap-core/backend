"use client";

/**
 * Making or changing a cell, one thing at a time: say what it should do; it is
 * being made; the cell itself, with one field to change it and one button to
 * keep it; the websites it reads, when it reads some; kept.
 *
 * Before it is kept the cell runs in review mode (`CellVersionPreview` does the
 * same): sample data, no write, no link and no website. So a website is reached
 * only once the person read its name and said yes, and the page says the
 * preview has none of its data yet.
 *
 * What is typed and what was made stay in this browser until it is kept: an
 * expired sign-in, a closed window or "Not now" loses nothing.
 */
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Input,
  Spinner,
  Textarea,
} from "@heroui/react";
import type { CellFrameReview } from "@synap-core/types/cell-bridge";
import { aiAvailabilityCopy } from "@synap-core/types/ai-availability";
import {
  resolveActionLabel,
  resolveObjectNoun,
} from "@synap-core/types/vocabulary";
import { ArrowUp, ChevronDown, Globe } from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { useT } from "../../lib/i18n/locale-provider";
import { redirectToLoginIfUnauthorized } from "../../lib/auth-redirect";
import { navHref } from "../../lib/console-nav";
import { trpc } from "../../lib/trpc";
import { useViewerId } from "../../lib/viewer-id";
import { SAMPLE_READ } from "../(admin)/display/blocks/cells/_lib/cell-sample-read";
import { ResourceRowError } from "../(admin)/components/resource-row";
import { SynapLockup } from "../_lib/brand/synap-mark";
import { useDesktopWindow } from "../_lib/desktop-window";
import { FillRegionContext } from "../_lib/object/content/fill-height";
import { moduleCellSource } from "../_lib/object/content/markdown-model";
import { ModuleCell } from "../_lib/object/content/rendered-object";
import { loadFailure, notFound } from "../_lib/object/load-failure";
import { useReauthOnUnauthorized } from "../_lib/object/use-reauth";
import { personError, reasonCodeOf } from "../_lib/person-error";
import { ReceiverHeader, useReceiverIdentity } from "../_lib/receiver-shell";
import {
  OpenFailure,
  OpenLoading,
  OpenMessage,
  openPath,
} from "../open/open-shell";
import { CellRun } from "../open/_views/cell-view";
import { en, fr } from "./copy";
import { appOnComputer, keptOnPod } from "./from-computer";
import {
  browserStore,
  holdDraft,
  isCell,
  lastSpace,
  newCellKey,
  readDraft,
  rememberSpace,
  saveOf,
  siteName,
  spacesToKeepIn,
  workOf,
  type CellWork,
  type Draft,
  type KeptCell,
} from "./make-model";

const CATALOGS = { en, fr };
const ON_SAMPLE: CellFrameReview = { source: "pod", sample: SAMPLE_READ };
const WISH_MAX = 2000;

interface Ask {
  sites: string[];
  added: string[];
  contentSha256: string;
}

type SignedOut = Parameters<typeof redirectToLoginIfUnauthorized>[0];

type Step =
  | { at: "ask" }
  | { at: "making" }
  | { at: "cell" }
  | { at: "sites"; ask: Ask }
  | { at: "kept"; cell: KeptCell };

/** What the last act left to say: nothing goes on by itself after it. */
type Note =
  | { kind: "said"; words: string }
  /** `again`: the making failed, so the same words can be tried again. */
  | { kind: "failed"; words: string; again?: true }
  | { kind: "conflict" };

export function MakeCell({
  wish,
  cellKey,
  fromComputer = false,
}: {
  wish: string;
  /** A cell already kept, to change; null makes a new one. */
  cellKey: string | null;
  fromComputer?: boolean;
}) {
  const t = useT(CATALOGS);
  const noun = resolveObjectNoun("cell");
  const read = trpc.widgetDefinitions.get.useQuery(
    { typeKey: cellKey ?? "" },
    { enabled: cellKey !== null, retry: false, refetchOnMount: "always" }
  );
  useReauthOnUnauthorized(read.error);
  if (cellKey === null) {
    return <Maker wish={wish} opened={null} fromComputer={fromComputer} />;
  }
  // Never from this browser's kept copy: a change starts from the cell as it is.
  if (read.isLoading || (read.isFetching && !read.isFetchedAfterMount)) {
    return <OpenLoading />;
  }
  // Once it is open, a later read that fails takes nothing off the screen.
  const failure = read.data
    ? null
    : (loadFailure(read.error, noun) ?? notFound(noun));
  if (failure) {
    return (
      <OpenFailure
        kind="cell"
        id={cellKey}
        failure={failure}
        onRetry={() => void read.refetch()}
        retrying={read.isFetching}
      />
    );
  }
  const cell = read.data as KeptCell;
  if (!workOf(cell)) {
    return (
      <OpenMessage
        kind="cell"
        title={t("locked.title")}
        message={t("locked.line")}
        chip={cell.name}
        action={
          <Button
            as={Link}
            href={openPath("cell", cell.typeKey)}
            size="sm"
            variant="flat"
            radius="md"
          >
            {t("locked.open")}
          </Button>
        }
      />
    );
  }
  return <Maker wish="" opened={cell} fromComputer={false} />;
}

function Maker({
  wish: handed,
  opened,
  fromComputer,
}: {
  wish: string;
  opened: KeptCell | null;
  fromComputer: boolean;
}) {
  const t = useT(CATALOGS);
  const utils = trpc.useUtils();
  const viewer = useViewerId();
  const [store] = useState(browserStore);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [cell, setCell] = useState(opened);
  const [work, setWork] = useState<CellWork | null>(
    opened ? workOf(opened) : null
  );
  const [step, setStep] = useState<Step>({ at: opened ? "cell" : "ask" });
  const [words, setWords] = useState(handed.slice(0, WISH_MAX));
  const [note, setNote] = useState<Note | null>(null);
  const [saving, setSaving] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [last, setLast] = useState<string | null>(null);
  const [moving, setMoving] = useState<{ name: string; html: string } | null>(
    null
  );
  const making = useRef<AbortController | null>(null);

  const ai = trpc.aiAvailability.get.useQuery(undefined, {
    retry: false,
    staleTime: 60_000,
  });
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    retry: false,
    staleTime: 60_000,
  });
  const mine = useMemo(() => spacesToKeepIn(spaces.data ?? []), [spaces.data]);
  // The last one used, while it is still theirs; else the first. Theirs to change.
  const offered = mine.find((s) => s.id === last) ?? mine[0];
  const spaceId = work?.workspaceId ?? picked ?? offered?.id ?? null;
  const spaceName =
    spaces.data?.find((s) => s.id === spaceId)?.name ??
    resolveObjectNoun("workspace");
  // The cell on screen is the kept one until something was made from it.
  const kept = cell !== null && cell.rendererSource === work?.source;

  // After the first paint: the server has neither this browser's drafts nor
  // the computer.
  useEffect(() => {
    setLast(lastSpace(store, viewer));
    if (fromComputer) {
      appOnComputer().then(
        (app) => {
          setMoving(app);
          setWords(t("move.wish"));
        },
        () => setNote({ kind: "failed", words: t("move.failed") })
      );
      return;
    }
    const held = readDraft(store, viewer);
    if (!held) return;
    if (opened) {
      if (held.work?.typeKey !== opened.typeKey) return;
      setWork(held.work);
      setNote({ kind: "said", words: t("draft.held") });
      return;
    }
    setDraft(held.work ? held : null);
    if (!handed && !held.work) setWords(held.wish);
    // Once, on arrival.
  }, []);
  useEffect(() => () => making.current?.abort(), []);

  const hold = (next: Draft | null) => holdDraft(store, viewer, next);

  function failed(err: unknown, words?: string) {
    redirectToLoginIfUnauthorized(err as SignedOut);
    setNote({ kind: "failed", words: personError(err, words) });
  }

  /** Runs on the person's own press only (`Make it`, `Change it`). */
  async function make() {
    const wish = words.trim();
    if (!wish || !spaceId || making.current) return;
    const from: Step = { at: work ? "cell" : "ask" };
    const stop = new AbortController();
    making.current = stop;
    setNote(null);
    setStep({ at: "making" });
    hold({ wish, work: kept ? null : work });
    try {
      const existingCode = work?.source ?? moving?.html;
      const made = await utils.client.widgetDefinitions.generateSource.mutate(
        { description: wish, ...(existingCode ? { existingCode } : {}) },
        { signal: stop.signal, context: { workspaceId: spaceId } }
      );
      if (stop.signal.aborted) return;
      if (!isCell(made.source)) {
        setNote({
          kind: "failed",
          words: t("making.notACell"),
          again: true,
        });
        setStep(from);
        return;
      }
      const name =
        work?.name ?? moving?.name ?? made.name ?? wish.slice(0, 60).trim();
      const next: CellWork = {
        ...(work ?? {
          typeKey: newCellKey(name),
          name,
          wish,
          base: null,
          workspaceId: null,
        }),
        source: made.source,
        sites: made.externalOrigins,
      };
      setWork(next);
      hold({ wish: next.wish, work: next });
      setWords("");
      setStep({ at: "cell" });
    } catch (err) {
      if (stop.signal.aborted) return;
      redirectToLoginIfUnauthorized(err as SignedOut);
      setNote({
        kind: "failed",
        words:
          reasonCodeOf(err) === "timeout"
            ? t("making.tooLong")
            : personError(err, t("making.failed")),
        again: true,
      });
      setStep(from);
    } finally {
      if (making.current === stop) making.current = null;
    }
  }

  function stopMaking() {
    making.current?.abort();
    making.current = null;
    setNote({ kind: "said", words: t("making.stopped") });
    setStep({ at: work ? "cell" : "ask" });
  }

  async function keep(target: CellWork, yes?: Ask) {
    if (!spaceId || saving) return;
    setSaving(true);
    setNote(null);
    try {
      const row = await utils.client.widgetDefinitions.upsert.mutate(
        saveOf(target, yes),
        { context: { workspaceId: spaceId } }
      );
      await done(row as KeptCell);
    } catch (err) {
      const ask = (err as { data?: { cellSites?: Ask } }).data?.cellSites;
      const code = reasonCodeOf(err);
      if (code === "CELL_SITES_NEED_A_YES" && ask?.contentSha256) {
        setStep({ at: "sites", ask });
        return;
      }
      setStep({ at: "cell" });
      if (code !== "CELL_CHANGED_MEANWHILE") {
        failed(err, t("cell.saveFailed"));
        return;
      }
      // An earlier try may have landed with its answer lost: then it is kept.
      const now = await podCell(target.typeKey).catch(() => null);
      if (now?.rendererSource === target.source) await done(now);
      else setNote({ kind: "conflict" });
    } finally {
      setSaving(false);
    }
  }

  const podCell = (typeKey: string) =>
    utils.client.widgetDefinitions.get.query({
      typeKey,
    }) as Promise<KeptCell | null>;

  async function done(row: KeptCell) {
    hold(null);
    if (row.workspaceId) rememberSpace(store, viewer, row.workspaceId);
    setDraft(null);
    setCell(row);
    setWork(workOf(row));
    setStep({ at: "kept", cell: row });
    void utils.widgetDefinitions.invalidate();
    if (!moving) return;
    setMoving(null);
    await keptOnPod(row.typeKey).catch(() =>
      setNote({ kind: "failed", words: t("kept.stillHere") })
    );
  }

  /** After somebody else saved: theirs on screen, or mine over it. */
  async function settle(whose: "mine" | "theirs") {
    if (!work) return;
    try {
      const now = await podCell(work.typeKey);
      const theirs = now && workOf(now);
      if (!theirs) throw new Error("gone");
      if (whose === "mine") {
        const over = { ...work, base: theirs.base };
        setWork(over);
        hold({ wish: over.wish, work: over });
        await keep(over);
        return;
      }
      hold(null);
      setCell(now);
      setWork(theirs);
      setNote(null);
    } catch (err) {
      failed(err, t("cell.saveFailed"));
    }
  }

  /** A draft of a kept cell goes on from the cell as the pod has it. */
  async function resume(held: CellWork) {
    try {
      if (held.base) setCell(await podCell(held.typeKey));
      setWork(held);
      setWords("");
      setNote(null);
      setStep({ at: "cell" });
    } catch (err) {
      failed(err);
    }
  }
  const said = note && (
    <NoteLine
      note={note}
      onSettle={settle}
      busy={saving}
      onAgain={step.at === "cell" ? () => void make() : undefined}
    />
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void make();
  };

  if (step.at === "making") {
    return (
      <Centre>
        <div role="status" className="flex flex-col items-center gap-5">
          <Spinner size="lg" />
          <Title>{t(work ? "making.change" : "making.new")}</Title>
          <p className="line-clamp-3 type-body text-foreground/80">{words}</p>
        </div>
        <p className="type-caption text-foreground/65">{t("making.line")}</p>
        <Button variant="flat" radius="full" onPress={stopMaking}>
          {t("making.stop")}
        </Button>
      </Centre>
    );
  }

  if (step.at === "sites" && work) {
    const { ask } = step;
    return (
      <Centre decides>
        <Title>
          {t(ask.sites.length === 1 ? "sites.title.one" : "sites.title.many")}
        </Title>
        <ul className="w-full divide-y divide-foreground/[0.07] rounded-large bg-content1 px-4 text-left ring-1 ring-inset ring-foreground/10">
          {ask.sites.map((site) => (
            <li key={site} className="flex items-center gap-3 py-3">
              <Globe
                aria-hidden
                className="h-4 w-4 shrink-0 text-foreground/55"
              />
              <span className="min-w-0 flex-1 break-all type-body font-medium text-foreground">
                {siteName(site)}
              </span>
              {work.base && ask.added.includes(site) && (
                <span className="type-meta text-foreground/65">
                  {t("sites.new")}
                </span>
              )}
            </li>
          ))}
        </ul>
        <p className="type-caption text-foreground/70">
          {t("sites.line", { name: work.name })}
        </p>
        <div className="flex flex-col items-center gap-2">
          <Button
            color="primary"
            size="lg"
            radius="full"
            isLoading={saving}
            onPress={() => void keep(work, ask)}
          >
            {t("sites.yes")}
          </Button>
          <Button
            variant="light"
            radius="full"
            isDisabled={saving}
            onPress={() => {
              const held = hold({ wish: work.wish, work });
              setNote({
                kind: "said",
                words: t(held ? "draft.held" : "draft.lost"),
              });
              setStep({ at: "cell" });
            }}
          >
            {t("sites.no")}
          </Button>
        </div>
      </Centre>
    );
  }

  if (step.at === "kept") {
    const { typeKey, name } = step.cell;
    return (
      <CellStage
        name={name}
        cell={<CellRun typeKey={typeKey} data={step.cell} title={name} fill />}
      >
        {said}
        <p role="status" className="text-center type-body text-foreground">
          {t("kept.line", { space: spaceName })}
        </p>
        <div className="flex justify-center gap-2">
          <Button
            variant="light"
            radius="full"
            onPress={() => {
              setNote(null);
              setStep({ at: "cell" });
            }}
          >
            {t("cell.changeIt")}
          </Button>
          <Button
            as={Link}
            href={openPath("cell", typeKey)}
            color="primary"
            radius="full"
          >
            {t("kept.open")}
          </Button>
        </div>
      </CellStage>
    );
  }

  if (step.at === "cell" && work) {
    const allowed = new Set(cell?.externalHosts ?? []);
    const about = kept
      ? null
      : work.sites.length > 0
        ? t(
            work.sites.every((s) => allowed.has(s))
              ? "cell.sitesAllowed"
              : "cell.sites",
            { sites: work.sites.map(siteName).join(", ") }
          )
        : work.source.includes("SynapWidget.query")
          ? t("cell.sample")
          : null;
    return (
      <CellStage
        name={work.name}
        cell={
          kept ? (
            <CellRun
              typeKey={work.typeKey}
              data={cell}
              title={work.name}
              fill
            />
          ) : (
            <Preview work={work} workspaceId={spaceId} />
          )
        }
      >
        {said}
        {/* One thing to answer first: whose version stays. */}
        {note?.kind !== "conflict" && (
          <>
            {about && (
              <p className="text-center type-caption text-foreground/70">
                {about}
              </p>
            )}
            <form onSubmit={submit} className="flex items-center gap-2">
              <Input
                aria-label={t("cell.change")}
                placeholder={t("cell.change")}
                value={words}
                onValueChange={setWords}
                maxLength={WISH_MAX}
                size="lg"
                radius="full"
                classNames={FIELD}
                className="min-w-0 flex-1"
                endContent={
                  words.trim() ? (
                    <Button
                      type="submit"
                      isIconOnly
                      size="sm"
                      radius="full"
                      variant={kept ? "solid" : "flat"}
                      color={kept ? "primary" : "default"}
                      aria-label={t("cell.changeIt")}
                      isDisabled={saving || !spaceId}
                    >
                      <ArrowUp aria-hidden className="h-4 w-4" />
                    </Button>
                  ) : null
                }
              />
              {!kept && (
                <Button
                  color="primary"
                  size="lg"
                  radius="full"
                  className="shrink-0"
                  isLoading={saving}
                  isDisabled={!spaceId}
                  onPress={() => void keep(work)}
                >
                  {t("cell.keep")}
                </Button>
              )}
            </form>
            {!kept && !work.workspaceId && (
              <Dropdown>
                <DropdownTrigger>
                  <Button
                    size="sm"
                    variant="light"
                    radius="full"
                    className="self-center text-foreground/70"
                    endContent={
                      <ChevronDown aria-hidden className="h-3.5 w-3.5" />
                    }
                  >
                    {t("cell.space", { space: spaceName })}
                  </Button>
                </DropdownTrigger>
                <DropdownMenu
                  aria-label={t("cell.space.pick")}
                  className="max-h-80 overflow-y-auto"
                  selectionMode="single"
                  disallowEmptySelection
                  selectedKeys={spaceId ? [spaceId] : []}
                  onAction={(id) => setPicked(String(id))}
                >
                  {mine.map((s) => (
                    <DropdownItem key={s.id}>{s.name}</DropdownItem>
                  ))}
                </DropdownMenu>
              </Dropdown>
            )}
          </>
        )}
      </CellStage>
    );
  }

  const availability = ai.isError ? null : ai.data?.availability;
  const blocked = availability?.blocksComposer
    ? aiAvailabilityCopy(availability)
    : null;
  return (
    <Centre>
      <Title>
        {moving ? t("move.title", { name: moving.name }) : t("ask.question")}
      </Title>
      {blocked ? (
        <>
          <p className="type-body text-foreground/80">{blocked.detail}</p>
          {blocked.cta && ai.data?.actionUrl && (
            <Button
              as="a"
              href={ai.data.actionUrl}
              target="_blank"
              rel="noopener noreferrer"
              color="primary"
              size="lg"
              radius="full"
            >
              {blocked.cta}
            </Button>
          )}
        </>
      ) : spaces.isError ? (
        <ResourceRowError
          message={t("ask.spacesFailed")}
          onRetry={() => void spaces.refetch()}
          retrying={spaces.isFetching}
        />
      ) : spaces.isSuccess && mine.length === 0 ? (
        <p className="type-body text-foreground/80">{t("ask.noSpace")}</p>
      ) : fromComputer && !moving ? (
        said
      ) : (
        <>
          <p className="type-body text-foreground/70">
            {t(moving ? "move.line" : "ask.line")}
          </p>
          <form
            onSubmit={submit}
            className="flex w-full flex-col items-center gap-5"
          >
            <Textarea
              aria-label={t("ask.question")}
              placeholder={t("ask.placeholder")}
              value={words}
              onValueChange={setWords}
              onKeyDown={(e) => {
                // Enter sends; Shift and Enter is a new line.
                if (
                  e.key !== "Enter" ||
                  e.shiftKey ||
                  e.nativeEvent.isComposing
                )
                  return;
                e.preventDefault();
                void make();
              }}
              maxLength={WISH_MAX}
              minRows={3}
              maxRows={8}
              autoFocus
              size="lg"
              radius="lg"
              classNames={FIELD}
            />
            {said}
            <Button
              type="submit"
              color="primary"
              size="lg"
              radius="full"
              isDisabled={!words.trim() || !spaceId}
            >
              {note?.kind === "failed" && note.again
                ? resolveActionLabel("retry", "imperative")
                : t("ask.make")}
            </Button>
          </form>
        </>
      )}
      {draft?.work && (
        <Button
          variant="light"
          radius="full"
          className="max-w-full text-foreground/70"
          onPress={() => void resume(draft.work!)}
        >
          <span className="truncate">
            {t("ask.draft", { name: draft.work.name })}
          </span>
        </Button>
      )}
    </Centre>
  );
}

/** A field stands on the page as a card does: the theme's paper and hairline. */
const FIELD = {
  // What is typed wraps as it is typed, not balanced like the words around it.
  input: "text-wrap",
  inputWrapper:
    "bg-content1 px-5 shadow-none ring-1 ring-inset ring-foreground/10 data-[hover=true]:bg-content1 group-data-[focus=true]:bg-content1 group-data-[focus=true]:ring-foreground/30",
};

/** A cell nobody kept yet, in review mode: no website, no write, no link. */
function Preview({
  work,
  workspaceId,
}: {
  work: CellWork;
  workspaceId: string | null;
}) {
  const source = useMemo(
    () =>
      moduleCellSource({
        rendererType: "frame",
        rendererSource: work.source,
        deps: work.base?.deps,
        workspaceId,
      }),
    [work.source, work.base?.deps, workspaceId]
  );
  if (!source) return null; // `isCell` let it in
  return (
    <ModuleCell
      key={work.source}
      source={source}
      identity={{ typeKey: work.typeKey }}
      title={work.name}
      review={ON_SAMPLE}
      fill
    />
  );
}

/**
 * One question or one sentence, in the middle of the page. `decides`: the
 * person allows something here, so the line saying which pod asks stays, in
 * a desktop window too.
 */
function Centre({
  decides = false,
  children,
}: {
  decides?: boolean;
  children: ReactNode;
}) {
  const alone = useDesktopWindow();
  const { podHost, identity, canGoHome } = useReceiverIdentity();
  return (
    <main className="flex min-h-dvh flex-col px-5">
      {(!alone || decides) && (
        <div className={alone ? "pt-10" : "pt-4"}>
          <ReceiverHeader
            podHost={podHost}
            identity={identity}
            canGoHome={canGoHome}
          />
        </div>
      )}
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center gap-5 text-balance py-10 text-center">
        {children}
      </div>
    </main>
  );
}

function Title({ children }: { children: ReactNode }) {
  return (
    <h1 className="font-heading type-display font-semibold leading-tight tracking-tight text-foreground">
      {children}
    </h1>
  );
}

/** The cell takes the page; what can be done with it is under it. */
function CellStage({
  name,
  cell,
  children,
}: {
  name: string;
  cell: ReactNode;
  children: ReactNode;
}) {
  const alone = useDesktopWindow();
  const { canGoHome } = useReceiverIdentity();
  return (
    <main className="flex h-dvh flex-col overflow-hidden">
      <header
        className={
          alone ? "sr-only" : "flex h-12 shrink-0 items-center gap-3 px-5"
        }
      >
        {!alone && (
          <SynapLockup
            href={canGoHome ? navHref("home") : undefined}
            size={18}
          />
        )}
        <h1 className="min-w-0 truncate type-caption font-medium text-foreground">
          {name}
        </h1>
      </header>
      <section aria-label={name} className="flex min-h-0 flex-1 flex-col">
        <FillRegionContext.Provider value>{cell}</FillRegionContext.Provider>
      </section>
      <footer className="mx-auto flex w-full max-w-2xl shrink-0 flex-col gap-3 text-balance px-5 pb-4 pt-3">
        {children}
      </footer>
    </main>
  );
}

function NoteLine({
  note,
  onSettle,
  onAgain,
  busy,
}: {
  note: Note;
  onSettle: (whose: "mine" | "theirs") => Promise<void>;
  /** Absent where the page's own button tries again. */
  onAgain?: () => void;
  busy: boolean;
}) {
  const t = useT(CATALOGS);
  if (note.kind === "said") {
    return (
      <p role="status" className="text-center type-caption text-foreground/80">
        {note.words}
      </p>
    );
  }
  if (note.kind === "failed") {
    return (
      <div className="w-full text-left">
        <ResourceRowError
          message={note.words}
          onRetry={note.again ? onAgain : undefined}
        />
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center gap-3">
      <p role="alert" className="text-center type-body text-foreground">
        {t("conflict.line")}
      </p>
      <div className="flex gap-2">
        <Button
          variant="light"
          radius="full"
          isDisabled={busy}
          onPress={() => void onSettle("theirs")}
        >
          {t("conflict.theirs")}
        </Button>
        <Button
          color="primary"
          radius="full"
          isLoading={busy}
          onPress={() => void onSettle("mine")}
        >
          {t("conflict.mine")}
        </Button>
      </div>
    </div>
  );
}
