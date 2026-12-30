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
  CardBody,
  Select,
  SelectItem,
  Spinner,
  Textarea,
} from "@heroui/react";
import type { CellFrameReview } from "@synap-core/types/cell-bridge";
import { aiAvailabilityCopy } from "@synap-core/types/ai-availability";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { Globe } from "lucide-react";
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
import { ReceiverShell, useReceiverIdentity } from "../_lib/receiver-shell";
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

type Step =
  | { at: "ask" }
  | { at: "making" }
  | { at: "cell" }
  | { at: "sites"; ask: Ask }
  | { at: "kept"; cell: KeptCell };

/** What the last act left to say: nothing goes on by itself after it. */
type Note =
  | { kind: "said"; words: string }
  | { kind: "failed"; words: string }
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
    redirectToLoginIfUnauthorized(
      err as Parameters<typeof redirectToLoginIfUnauthorized>[0]
    );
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
        setNote({ kind: "failed", words: t("making.notACell") });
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
      failed(err, t("making.failed"));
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
  const said = note && <NoteLine note={note} onSettle={settle} busy={saving} />;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void make();
  };

  if (step.at === "making") {
    return (
      <Island>
        <div role="status" className="flex flex-col items-start gap-4">
          <Spinner size="sm" />
          <h1 className="type-title text-foreground">
            {t(work ? "making.change" : "making.new")}
          </h1>
          <p className="line-clamp-3 type-body text-foreground/80">{words}</p>
          <p className="type-caption text-foreground/65">{t("making.line")}</p>
        </div>
        <Button
          className="mt-5 self-start"
          variant="flat"
          radius="md"
          onPress={stopMaking}
        >
          {t("making.stop")}
        </Button>
      </Island>
    );
  }

  if (step.at === "sites" && work) {
    const { ask } = step;
    // A decision: the line saying which pod asks stays, in any window.
    return (
      <ReceiverShell width="sm">
        <CardBody className="gap-4 px-5 py-6 sm:px-7 sm:py-7">
          <h1 className="type-title text-foreground">
            {t(ask.sites.length === 1 ? "sites.title.one" : "sites.title.many")}
          </h1>
          <ul className="flex flex-col divide-y divide-foreground/[0.07]">
            {ask.sites.map((site) => (
              <li key={site} className="flex items-center gap-2.5 py-2.5">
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
          <div className="flex flex-wrap gap-2 pt-1">
            <Button
              color="primary"
              radius="md"
              isLoading={saving}
              onPress={() => void keep(work, ask)}
            >
              {t("sites.yes")}
            </Button>
            <Button
              variant="light"
              radius="md"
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
        </CardBody>
      </ReceiverShell>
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
        <div className="flex flex-wrap items-center gap-2">
          <p
            role="status"
            className="min-w-0 flex-1 type-caption text-foreground/80"
          >
            {t("kept.line", { space: spaceName })}
          </p>
          <Button
            variant="light"
            radius="md"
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
            radius="md"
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
              <p className="type-caption text-foreground/70">{about}</p>
            )}
            <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
              <WishField
                label={t("cell.change")}
                value={words}
                onValue={setWords}
                onEnter={() => void make()}
                className="min-w-full flex-1 sm:min-w-0"
              />
              {words.trim() && (
                <Button
                  type="submit"
                  radius="md"
                  variant={kept ? "solid" : "flat"}
                  color={kept ? "primary" : "default"}
                  isDisabled={saving || !spaceId}
                >
                  {t("cell.changeIt")}
                </Button>
              )}
              {!kept && !work.workspaceId && (
                <Select
                  aria-label={t("cell.space")}
                  selectedKeys={spaceId ? [spaceId] : []}
                  onSelectionChange={(keys) => {
                    const [id] = [...keys];
                    if (id) setPicked(String(id));
                  }}
                  variant="bordered"
                  radius="md"
                  className="w-44"
                >
                  {mine.map((s) => (
                    <SelectItem key={s.id}>{s.name}</SelectItem>
                  ))}
                </Select>
              )}
              {!kept && (
                <Button
                  color="primary"
                  radius="md"
                  isLoading={saving}
                  isDisabled={!spaceId}
                  onPress={() => void keep(work)}
                >
                  {t("cell.keep")}
                </Button>
              )}
            </form>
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
    <Island>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <h1 className="type-title text-foreground">
          {moving ? t("move.title", { name: moving.name }) : t("ask.question")}
        </h1>
        {said}
        {blocked ? (
          <div className="flex flex-col items-start gap-2">
            <p className="type-body text-foreground">{blocked.detail}</p>
            {blocked.cta && ai.data?.actionUrl && (
              <a
                href={ai.data.actionUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="type-meta font-medium text-primary underline underline-offset-2"
              >
                {blocked.cta}
              </a>
            )}
          </div>
        ) : spaces.isError ? (
          <ResourceRowError
            message={t("ask.spacesFailed")}
            onRetry={() => void spaces.refetch()}
            retrying={spaces.isFetching}
          />
        ) : spaces.isSuccess && mine.length === 0 ? (
          <p className="type-body text-foreground/80">{t("ask.noSpace")}</p>
        ) : fromComputer && !moving ? null : (
          <>
            {moving && (
              <p className="type-caption text-foreground/70">
                {t("move.line")}
              </p>
            )}
            <WishField
              label={t("ask.question")}
              placeholder={t("ask.placeholder")}
              value={words}
              onValue={setWords}
              onEnter={() => void make()}
              minRows={3}
              autoFocus
            />
            <Button
              type="submit"
              color="primary"
              radius="md"
              className="self-start"
              isDisabled={!words.trim() || !spaceId}
            >
              {t("ask.make")}
            </Button>
          </>
        )}
        {draft?.work && (
          <p className="flex flex-wrap items-center gap-2 type-caption text-foreground/70">
            {t("ask.draft", { name: draft.work.name })}
            <Button
              size="sm"
              variant="light"
              radius="md"
              onPress={() => void resume(draft.work!)}
            >
              {t("ask.continue")}
            </Button>
          </p>
        )}
      </form>
    </Island>
  );
}

/** The field a person says it in: Enter sends, Shift and Enter is a new line. */
function WishField({
  label,
  placeholder,
  value,
  onValue,
  onEnter,
  minRows = 1,
  autoFocus,
  className,
}: {
  label: string;
  placeholder?: string;
  value: string;
  onValue: (value: string) => void;
  onEnter: () => void;
  minRows?: number;
  autoFocus?: boolean;
  className?: string;
}) {
  return (
    <Textarea
      aria-label={label}
      placeholder={placeholder ?? label}
      value={value}
      onValueChange={onValue}
      onKeyDown={(e) => {
        if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing)
          return;
        e.preventDefault();
        onEnter();
      }}
      maxLength={WISH_MAX}
      minRows={minRows}
      autoFocus={autoFocus}
      maxRows={6}
      variant="bordered"
      radius="md"
      className={className}
    />
  );
}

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

/** One question or one sentence, in the middle: the card, or a window of its own. */
function Island({ children }: { children: ReactNode }) {
  if (useDesktopWindow()) {
    return (
      <main className="flex min-h-dvh flex-col justify-center px-6 py-10">
        <div className="mx-auto w-full max-w-md">{children}</div>
      </main>
    );
  }
  return (
    <ReceiverShell width="sm">
      <CardBody className="px-5 py-6 sm:px-7 sm:py-7">{children}</CardBody>
    </ReceiverShell>
  );
}

/** The cell takes the window; what can be done with it is one bar under it. */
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
          alone ? "sr-only" : "flex h-12 shrink-0 items-center gap-3 px-4"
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
      <footer className="shrink-0 border-t border-foreground/10 px-4 py-3">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2.5">
          {children}
        </div>
      </footer>
    </main>
  );
}

function NoteLine({
  note,
  onSettle,
  busy,
}: {
  note: Note;
  onSettle: (whose: "mine" | "theirs") => Promise<void>;
  busy: boolean;
}) {
  const t = useT(CATALOGS);
  if (note.kind === "said") {
    return (
      <p role="status" className="type-caption text-foreground/80">
        {note.words}
      </p>
    );
  }
  if (note.kind === "failed") return <ResourceRowError message={note.words} />;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p
        role="alert"
        className="min-w-0 flex-1 basis-64 type-caption text-foreground"
      >
        {t("conflict.line")}
      </p>
      <div className="flex gap-2">
        <Button
          variant="light"
          radius="md"
          isDisabled={busy}
          onPress={() => void onSettle("theirs")}
        >
          {t("conflict.theirs")}
        </Button>
        <Button
          color="primary"
          radius="md"
          isLoading={busy}
          onPress={() => void onSettle("mine")}
        >
          {t("conflict.mine")}
        </Button>
      </div>
    </div>
  );
}
