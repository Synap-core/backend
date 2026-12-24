"use client";

/**
 * The routes under what was typed, for BOTH placements of the pod's one
 * input (Home's pill, the ⌘K bar): the reads, the acts and the rows. The
 * rules are `routes-model.ts`; this file only asks the pod and draws.
 *
 * Doors (each is the person's own act, through the door a person uses):
 *   match    `playbooks.match`       suggestions only, nothing runs
 *   run      `playbooks.run`         governed: `proposed` is success, the
 *                                    request is shown with its door and the
 *                                    run is never sent again
 *   session  `focusSessions.create`  a session on the words, no process
 *   note     `capture.execute`       ONE `note` entity with the text: no AI
 *                                    classifies it, nothing starts
 *
 * A file attached to the input rides on the last two only (`attach-model.ts`):
 * the note's door keeps it with the note; a session's file goes through the
 * upload door once the session exists, into the session's space and room.
 */

import { Button, Input, Select, SelectItem, Switch } from "@heroui/react";
import { NotebookPen, Play, Workflow } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";

import {
  navHref,
  objectHrefFor,
  SEARCH_DESTINATION,
  type NavAudience,
} from "../../../lib/console-nav";
import { useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { podUrl } from "../../../lib/pod-address";
import { openPath } from "../../open/open-shell";
import { useDebounced } from "../picker/picker";
import {
  attachmentMime,
  base64OfDataUrl,
  sessionFileLanding,
  uploadSessionFile,
} from "./attach-model";
import { COMMAND_BAR_CATALOGS } from "./copy";
import { RecordField } from "./record-field";
import {
  alreadyFiled,
  defaultHighlight,
  failedOutcome,
  keepOutcome,
  leadingProcess,
  moveHighlight,
  noteTitle,
  ROUTE_MIN_CHARS,
  rowWrites,
  runOutcome,
  SESSION_FROM_WORDS_HOLDS_FILE,
  sessionFileOutcome,
  type IntentRow,
  type KeepAnswerLike,
  type ProcessInput,
  type ProcessMatchLike,
  type RouteOutcome,
  type RecordAnswer,
  type RecordOffer,
} from "./routes-model";

const MATCH_DEBOUNCE_MS = 250;
/** The kind a kept text is saved as (the capture door's own fallback kind). */
const NOTE_KIND = "note";

export type Said = Extract<RouteOutcome, { kind: "said" }>;
type RouteRow = Exclude<IntentRow<never>, { kind: "find" }>;

/** Where a route's result opens: the app's own link builders. */
export function routeHref(to: { object: string; id: string }): string {
  if (to.object === "proposal") return SEARCH_DESTINATION.proposal.href(to.id);
  return openPath(to.object, to.id);
}

/** The file's bytes as base64, as the note's door takes them. */
function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(base64OfDataUrl(String(reader.result ?? "")));
    reader.readAsDataURL(file);
  });
}

export function useIntentRoutes({
  active,
  query,
  attachment = null,
  onGo,
  onKept,
  onFileSent,
}: {
  active: boolean;
  query: string;
  /** The file attached to the input, if any: it rides on the route taken. */
  attachment?: File | null;
  /** Land on the page of what was started. */
  onGo: (href: string) => void;
  /** The words were saved: the input can let go of them. */
  onKept: (saved: string) => void;
  /** The route the file rode on was taken: the input lets go of the file. */
  onFileSent?: () => void;
}) {
  const typed = query.trim();
  // The words once typing has rested: only then is the pod asked.
  const settled = useDebounced(
    typed.length >= ROUTE_MIN_CHARS ? typed : "",
    MATCH_DEBOUNCE_MS
  );

  const match = trpc.playbooks.match.useQuery(
    { intentText: settled, limit: 3 },
    {
      // A file has no door to a process run: with one, no process is looked
      // for (`intentRows` draws none).
      enabled: active && !attachment && settled.length >= ROUTE_MIN_CHARS,
      staleTime: 30_000,
      retry: 0,
    }
  );
  const answered = !!attachment || (settled === typed && !match.isFetching);
  const process =
    !attachment && answered && match.data
      ? leadingProcess(match.data.playbooks)
      : null;

  const run = trpc.playbooks.run.useMutation();
  const session = trpc.focusSessions.create.useMutation();
  const keep = trpc.capture.execute.useMutation();
  /** The file is being read or sent (neither mutation is pending then). */
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
  const [asking, setAsking] = useState<{
    process: ProcessMatchLike;
    inputs: ProcessInput[];
  } | null>(null);

  /** The rows whose request waits for approval, for the words typed. */
  const [filed, setFiled] = useState<ReadonlySet<string>>(new Set());
  const justKept = useRef(false);
  /**
   * A route is being taken. Set in the same tick as the act, before the
   * mutation's own `isPending` is drawn: two Enters in one frame send once.
   */
  const taking = useRef(false);

  // Other words, or the input closed: what was said about the last ones no
  // longer stands. Only the input a kept note emptied keeps its confirmation.
  useEffect(() => {
    // The mark stands for ONE change of the words: always spent here.
    const kept = justKept.current;
    justKept.current = false;
    if (!(kept && !typed)) setSaid(null);
    setAsking(null);
    setFiled(new Set());
  }, [typed, active]);

  /** The route's own act happened: the input lets go of words and file. */
  function letGo(saved: string, file: File | null) {
    justKept.current = true;
    onKept(saved);
    if (file) onFileSent?.();
  }

  function land(outcome: RouteOutcome) {
    if (outcome.kind === "go") onGo(routeHref(outcome.to));
    else setSaid(outcome);
  }

  function runProcess(p: ProcessMatchLike, params?: Record<string, unknown>) {
    // No space is named: the run lands in the process's own home, by the run
    // door's rules. The space the match was asked in is a guess (the first
    // one the person is in) and is never passed on as their choice.
    taking.current = true;
    run.mutate(
      {
        playbookId: p.id,
        ...(params ? { params } : {}),
        reasoning: typed,
      },
      {
        onSettled: () => {
          taking.current = false;
        },
        onSuccess: (answer) => {
          setAsking(null);
          const outcome = runOutcome(p.name, answer);
          if (outcome.kind === "said" && outcome.tone === "wait") {
            setFiled((f) => new Set(f).add(`process-${p.id}`));
          }
          land(outcome);
        },
        onError: (err) => land(failedOutcome(err, "route.run.failed")),
      }
    );
  }

  /** Takes a route row. `page` rows are links: the caller opens them. */
  function take(row: RouteRow) {
    if (pending || taking.current || alreadyFiled(row, filed)) return;
    setSaid(null);
    if (row.kind === "process") {
      if (row.how.act === "ask") {
        setAsking({ process: row.process, inputs: row.how.inputs });
      } else if (row.how.act === "run") {
        runProcess(row.process);
      }
    } else if (row.kind === "session") {
      const saved = typed;
      const file = attachment;
      taking.current = true;
      session.mutate(
        { goal: typed },
        {
          onSettled: () => {
            taking.current = false;
          },
          onSuccess: (s) => {
            const to = { object: "session", id: s.id } as const;
            if (!file) return land({ kind: "go", to });
            // The session exists: its file follows, into its space and room.
            const landing = sessionFileLanding(s);
            if (!landing.ok) {
              letGo(saved, file);
              return land(sessionFileOutcome(s.id, "no-space"));
            }
            setSending(true);
            void uploadSessionFile({
              podUrl: podUrl(),
              file,
              fileName: file.name,
              workspaceId: landing.workspaceId,
              channelId: landing.channelId,
            }).then((sent) => {
              setSending(false);
              const outcome = sessionFileOutcome(s.id, sent);
              // Staying on the page with the session started: the words and
              // the file are let go, or Enter would start it a second time.
              if (outcome.kind === "said") letGo(saved, file);
              else onFileSent?.();
              land(outcome);
            });
          },
          onError: (err) => land(failedOutcome(err, "route.session.failed")),
        }
      );
    } else {
      const saved = typed;
      const file = attachment;
      const send = (raw?: string) =>
        keep.mutate(
          {
            entities: [
              {
                tempId: "note",
                profileSlug: NOTE_KIND,
                // A file kept with no words is named after the file.
                title: noteTitle(typed, file?.name ?? typed),
                ...(typed ? { content: typed } : {}),
              },
            ],
            relations: [],
            ...(file && raw !== undefined
              ? {
                  keepRaw: true,
                  file: {
                    content: raw,
                    mimeType: attachmentMime(file),
                    filename: file.name,
                  },
                }
              : {}),
          },
          {
            onSettled: () => {
              taking.current = false;
            },
            onSuccess: (answer) => {
              const outcome = keepOutcome(answer as KeepAnswerLike, !!file);
              if (
                outcome.kind === "said" &&
                (outcome.tone !== "fail" || outcome.kept)
              ) {
                letGo(saved, file);
              }
              if (outcome.kind === "said" && outcome.tone === "wait") {
                setFiled((f) => new Set(f).add(row.key));
              }
              land(outcome);
            },
            onError: (err) => land(failedOutcome(err, "route.keep.failed")),
          }
        );
      taking.current = true;
      if (!file) send();
      else {
        setSending(true);
        readBase64(file).then(
          (raw) => {
            setSending(false);
            send(raw);
          },
          () => {
            setSending(false);
            taking.current = false;
            // Nothing was sent: the note is not kept without its file.
            land({
              kind: "said",
              tone: "fail",
              message: { key: "attach.unreadable", vars: { name: file.name } },
            });
          }
        );
      }
    }
  }

  const pending =
    run.isPending || session.isPending || keep.isPending || sending;

  return {
    process,
    /** The match door failed: said on the session row, never "no process". */
    matchFailed: !attachment && answered && match.isError,
    /** The process row may still arrive for the words typed. */
    settling: typed.length >= ROUTE_MIN_CHARS && !answered,
    pending,
    said,
    asking,
    take,
    answerAsk: (params: Record<string, unknown>) => {
      if (asking && !pending && !taking.current) {
        runProcess(asking.process, params);
      }
    },
    cancelAsk: () => setAsking(null),
  };
}

export type IntentRoutes = ReturnType<typeof useIntentRoutes>;

/** A process's own page, where a run that needs a record is started. */
export function processHref(role: NavAudience, id: string): string {
  return objectHrefFor(
    role,
    `${navHref("processes")}/${encodeURIComponent(id)}`,
    "playbook",
    id
  );
}

// ─── The highlight ──────────────────────────────────────────────────────────

/**
 * Which row Enter takes, for BOTH placements. The person's own pick is kept
 * by the row's KEY and for the words it was made on: rows that arrive late or
 * leave never slide another row under the key, and new words drop the pick.
 * With no pick, the first door (`defaultHighlight`); `-1` = no row.
 */
export function useRowHighlight<R extends { key: string; kind: string }>(
  rows: readonly R[],
  words: string
) {
  const [picked, setPicked] = useState<{ key: string; words: string } | null>(
    null
  );
  const at =
    picked && picked.words === words
      ? rows.findIndex((r) => r.key === picked.key)
      : -1;
  const activeIdx = at >= 0 ? at : defaultHighlight(rows);
  const pick = (row: R | undefined) =>
    setPicked(row ? { key: row.key, words } : null);
  return {
    activeIdx,
    /** ArrowDown / ArrowUp: the person's own pick, a row that writes too. */
    move: (key: "ArrowDown" | "ArrowUp") =>
      pick(rows[moveHighlight(activeIdx, key, rows.length)]),
    /**
     * A pointer over a row highlights a door only: rows drawn under a resting
     * pointer must never put a row that writes under Enter.
     */
    hover: (row: R) => {
      if (!rowWrites(row)) pick(row);
    },
  };
}

// ─── Rows ───────────────────────────────────────────────────────────────────

/** The heading of one of the list's groups (Open, Start work, Keep). */
export function RouteGroupHeading({
  id,
  group,
}: {
  id: string;
  group: "open" | "start" | "keep";
}) {
  const t = useT(COMMAND_BAR_CATALOGS);
  return (
    <div
      id={id}
      className="px-2 py-1 text-[10.5px] font-medium uppercase tracking-wider text-foreground/65"
    >
      {group === "open"
        ? t("group.open")
        : group === "start"
          ? t("group.startWork")
          : t("group.keep")}
    </div>
  );
}

/**
 * Above the routes when the find drew no row: still looking, or nothing
 * found for the words (said, never left to the routes to imply). `failed` =
 * a read behind the rows failed: its own line says so, this one says nothing.
 */
export function FindLine({
  words,
  settling,
  failed,
}: {
  words: string;
  settling: boolean;
  failed: boolean;
}) {
  const t = useT(COMMAND_BAR_CATALOGS);
  if (!words || (failed && !settling)) return null;
  return (
    <p
      role="status"
      data-find-line={settling ? "searching" : "none"}
      className="px-4 py-2.5 text-[12.5px] text-foreground/65"
    >
      {settling ? t("find.searching") : t("find.none", { words })}
    </p>
  );
}

/** The keys of the list, under it: Enter opens, Cmd/Ctrl+Enter starts. */
export function KeyHints({ esc }: { esc: "clear" | "close" }) {
  const t = useT(COMMAND_BAR_CATALOGS);
  // Known only in the browser, after the first draw.
  const [mac, setMac] = useState(true);
  useEffect(() => {
    setMac(/Mac|iPhone|iPad/.test(navigator.platform));
  }, []);
  return (
    <span data-key-hints>
      <kbd className="font-mono">↑↓</kbd> {t("keys.move")} ·{" "}
      <kbd className="font-mono">↵</kbd> {t("keys.open")} ·{" "}
      <kbd className="font-mono">{mac ? "⌘↵" : "Ctrl ↵"}</kbd> {t("keys.start")}{" "}
      · <kbd className="font-mono">esc</kbd>{" "}
      {esc === "clear" ? t("keys.clear") : t("keys.close")}
    </span>
  );
}

/** A route row: an option like a find row, with the words of its act. */
export function RouteRowView({
  id,
  row,
  typed,
  attachedName,
  active,
  matchFailed,
  onSelect,
  onHover,
}: {
  id: string;
  row: RouteRow;
  typed: string;
  /** The attached file's name: the two routes say they carry it. */
  attachedName?: string;
  active: boolean;
  matchFailed: boolean;
  onSelect: () => void;
  onHover: () => void;
}) {
  const t = useT(COMMAND_BAR_CATALOGS);
  let Icon = Workflow;
  let primary: string;
  let secondary: string;
  if (row.kind === "process") {
    const { process: p, how } = row;
    primary =
      how.act === "page"
        ? t("process.open", { name: p.name })
        : t("process.run", { name: p.name });
    secondary =
      how.act === "ask"
        ? t("process.asks", {
            reason: p.reason,
            inputs: how.inputs.map((i) => i.label).join(", "),
          })
        : how.act === "page"
          ? t("process.page", { reason: p.reason })
          : p.reason;
  } else if (row.kind === "session") {
    Icon = Play;
    primary = t("session.row", { text: typed });
    secondary = matchFailed ? t("session.matchFailed") : t("session.line");
  } else {
    Icon = NotebookPen;
    // A file with no words: the note is named after the file.
    primary =
      typed || !attachedName
        ? t("note.row", { text: typed })
        : t("note.rowFile", { name: attachedName });
    secondary = t("note.line");
  }
  if (attachedName && row.kind !== "process") {
    secondary = t("attach.with", { line: secondary, name: attachedName });
  }
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      onClick={onSelect}
      onMouseEnter={onHover}
      className={[
        "flex w-full cursor-pointer items-center gap-3 rounded-md px-2.5 py-2 text-left transition-colors",
        active
          ? "bg-foreground/[0.07] text-foreground"
          : "text-foreground/85 hover:bg-content2/50",
      ].join(" ")}
    >
      <Icon
        className="h-4 w-4 shrink-0 text-foreground/45"
        strokeWidth={2}
        aria-hidden
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[12.5px] font-medium">{primary}</span>
        <span className="truncate text-[11px] text-foreground/65">
          {secondary}
        </span>
      </div>
    </div>
  );
}

/**
 * Under the list while a file is attached and "Start work on" is not offered:
 * why, in one line (`SESSION_FROM_WORDS_HOLDS_FILE`).
 */
export function RouteFileLine({ attached }: { attached: boolean }) {
  const t = useT(COMMAND_BAR_CATALOGS);
  if (!attached || SESSION_FROM_WORDS_HOLDS_FILE) return null;
  return (
    <p data-file-line className="px-4 pb-2.5 text-[11.5px] text-foreground/65">
      {t("attach.noSession")}
    </p>
  );
}

const DOOR =
  "shrink-0 rounded-md text-[12.5px] text-foreground/80 underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

/** What a taken route answered: one line, with the door to what it made. */
export function RouteSaid({
  routes,
  onDoor,
}: {
  routes: IntentRoutes;
  onDoor?: () => void;
}) {
  const t = useT(COMMAND_BAR_CATALOGS);
  if (routes.pending) {
    return <Line tone="ok">{t("working")}</Line>;
  }
  return routes.said ? <SaidLine said={routes.said} onDoor={onDoor} /> : null;
}

/** One answer of a start door, in the catalog's words, with its door. */
export function SaidLine({
  said,
  onDoor,
}: {
  said: Said;
  onDoor?: () => void;
}) {
  const t = useT(COMMAND_BAR_CATALOGS);
  // The keys are the catalog's own (`CommandBarCopyKey` in the model).
  const say = t as (key: string, vars?: Record<string, string>) => string;
  return (
    <Line
      tone={said.tone}
      door={
        said.door ? (
          <Link
            href={routeHref(said.door.to)}
            prefetch={false}
            onClick={onDoor}
            className={DOOR}
          >
            {say(said.door.key)}
          </Link>
        ) : undefined
      }
    >
      {say(said.message.key, said.message.vars)}
      {said.detailWords ? (
        <span className="block text-[11.5px] text-foreground/65">
          {say(said.detailWords.key, said.detailWords.vars)}
        </span>
      ) : null}
      {said.detail ? (
        <span className="block text-[11.5px] text-foreground/65">
          {said.detail}
        </span>
      ) : null}
    </Line>
  );
}

function Line({
  tone,
  door,
  children,
}: {
  tone: Said["tone"];
  door?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      role="status"
      className={[
        "flex items-center justify-between gap-3 border-t border-foreground/[0.06] px-4 py-2.5 text-[12.5px]",
        tone === "fail" ? "text-status-down" : "text-foreground/85",
      ].join(" ")}
    >
      <span className="min-w-0">{children}</span>
      {door}
    </div>
  );
}

/**
 * The step a process's required inputs are asked in, before it runs: one
 * field per input the process declares `required` with no default.
 */
export function RouteAsk({
  routes,
  onBack,
}: {
  routes: IntentRoutes;
  /** Back to the list (the button or Esc): the input takes the focus again. */
  onBack?: () => void;
}) {
  const asking = routes.asking;
  if (!asking) return null;
  // Keyed by the process: what was answered for one never fills another's.
  return (
    <RouteAskForm
      key={asking.process.id}
      routes={routes}
      asking={asking}
      onBack={onBack}
    />
  );
}

function RouteAskForm({
  routes,
  asking,
  onBack,
}: {
  routes: IntentRoutes;
  asking: NonNullable<IntentRoutes["asking"]>;
  onBack?: () => void;
}) {
  const t = useT(COMMAND_BAR_CATALOGS);
  return (
    <ProcessAskForm
      name={asking.process.name}
      inputs={asking.inputs}
      pending={routes.pending}
      submitLabel={t("ask.run")}
      onSubmit={(params) => routes.answerAsk(params)}
      onBack={() => {
        routes.cancelAsk();
        onBack?.();
      }}
    />
  );
}

/**
 * What a playbook asks before it starts, one field per input. Key it by the
 * playbook: what was answered for one never fills another's.
 */
export function ProcessAskForm({
  name,
  inputs,
  pending,
  submitLabel,
  onSubmit,
  onBack: back,
  quiet = false,
  recordOffer = null,
}: {
  name: string;
  inputs: ProcessInput[];
  pending: boolean;
  submitLabel: string;
  onSubmit: (params: Record<string, unknown>, record?: RecordAnswer) => void;
  onBack: () => void;
  /** The page's one filled button is elsewhere. */
  quiet?: boolean;
  /** What the last try left of the record field: put first, and said. */
  recordOffer?: RecordOffer | null;
}) {
  const t = useT(COMMAND_BAR_CATALOGS);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [record, setRecord] = useState<RecordAnswer | null>(null);
  useEffect(() => {
    if (recordOffer)
      setRecord(recordOffer.pick ? { id: recordOffer.pick } : null);
  }, [recordOffer]);
  const set = (input: string, value: unknown) =>
    setValues((v) => ({ ...v, [input]: value }));
  const ready = inputs.every(
    (i) =>
      i.field === "boolean" ||
      (i.field === "record"
        ? record !== null
        : String(values[i.name] ?? "").trim() !== "")
  );
  const submit = () => {
    const params: Record<string, unknown> = {};
    for (const i of inputs) {
      if (i.field === "record") continue;
      const raw = values[i.name];
      params[i.name] =
        i.field === "boolean"
          ? raw === true
          : i.field === "number"
            ? Number(raw)
            : String(raw).trim();
    }
    onSubmit(params, record ?? undefined);
  };
  return (
    <form
      className="flex flex-col gap-3 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !pending) submit();
      }}
      onKeyDown={(e) => {
        // Esc goes back to the list; the words typed are kept.
        if (e.key !== "Escape" || pending) return;
        e.preventDefault();
        e.stopPropagation();
        back();
      }}
    >
      <p className="text-[12.5px] font-medium text-foreground">
        {t("ask.title", { name: name })}
      </p>
      {inputs.map((i, idx) =>
        i.field === "record" && i.record ? (
          <RecordField
            key={`${i.name}${recordOffer?.rows[0]?.id ?? ""}`}
            need={i.record}
            offer={recordOffer}
            value={record}
            onChange={setRecord}
            autoFocus={idx === 0}
          />
        ) : i.field === "boolean" ? (
          <Switch
            key={i.name}
            size="sm"
            isSelected={values[i.name] === true}
            onValueChange={(v) => set(i.name, v)}
          >
            {i.label}
          </Switch>
        ) : i.field === "enum" ? (
          <Select
            key={i.name}
            size="sm"
            label={i.label}
            selectedKeys={
              typeof values[i.name] === "string"
                ? [values[i.name] as string]
                : []
            }
            onSelectionChange={(keys) =>
              set(i.name, Array.from(keys as Set<string>)[0] ?? "")
            }
          >
            {i.options.map((o) => (
              <SelectItem key={o}>{o}</SelectItem>
            ))}
          </Select>
        ) : (
          <Input
            key={i.name}
            size="sm"
            autoFocus={idx === 0}
            type={i.field === "number" ? "number" : "text"}
            label={i.label}
            value={String(values[i.name] ?? "")}
            onValueChange={(v) => set(i.name, v)}
          />
        )
      )}
      <div className="flex items-center gap-2">
        <Button
          type="submit"
          size="sm"
          {...(quiet
            ? { variant: "flat" as const }
            : { color: "primary" as const })}
          isDisabled={!ready}
          isLoading={pending}
        >
          {submitLabel}
        </Button>
        <Button size="sm" variant="light" onPress={back} isDisabled={pending}>
          {t("ask.back")}
        </Button>
      </div>
    </form>
  );
}
