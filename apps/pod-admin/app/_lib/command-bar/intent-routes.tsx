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
import { openPath } from "../../open/open-shell";
import { COMMAND_BAR_CATALOGS } from "./copy";
import {
  alreadyFiled,
  failedOutcome,
  keepOutcome,
  leadingProcess,
  noteTitle,
  ROUTE_MIN_CHARS,
  runOutcome,
  type IntentRow,
  type KeepAnswerLike,
  type ProcessInput,
  type ProcessMatchLike,
  type RouteOutcome,
} from "./routes-model";

const MATCH_DEBOUNCE_MS = 250;
/** The kind a kept text is saved as (the capture door's own fallback kind). */
const NOTE_KIND = "note";

type Said = Extract<RouteOutcome, { kind: "said" }>;
type RouteRow = Exclude<IntentRow<never>, { kind: "find" }>;

/** Where a route's result opens: the app's own link builders. */
export function routeHref(to: { object: string; id: string }): string {
  if (to.object === "proposal") return SEARCH_DESTINATION.proposal.href(to.id);
  return openPath(to.object, to.id);
}

export function useIntentRoutes({
  active,
  query,
  onGo,
  onKept,
}: {
  active: boolean;
  query: string;
  /** Land on the page of what was started. */
  onGo: (href: string) => void;
  /** The words were saved: the input can let go of them. */
  onKept: (saved: string) => void;
}) {
  const typed = query.trim();
  const [settled, setSettled] = useState("");
  useEffect(() => {
    if (typed.length < ROUTE_MIN_CHARS) {
      setSettled("");
      return;
    }
    const t = setTimeout(() => setSettled(typed), MATCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [typed]);

  const match = trpc.playbooks.match.useQuery(
    { intentText: settled, limit: 3 },
    {
      enabled: active && settled.length >= ROUTE_MIN_CHARS,
      staleTime: 30_000,
      retry: 0,
    }
  );
  const answered = settled === typed && !match.isFetching;
  const process =
    answered && match.data ? leadingProcess(match.data.playbooks) : null;

  const run = trpc.playbooks.run.useMutation();
  const session = trpc.focusSessions.create.useMutation();
  const keep = trpc.capture.execute.useMutation();
  const [said, setSaid] = useState<Said | null>(null);
  const [asking, setAsking] = useState<{
    process: ProcessMatchLike;
    inputs: ProcessInput[];
  } | null>(null);

  /** The rows whose request waits for approval, for the words typed. */
  const [filed, setFiled] = useState<ReadonlySet<string>>(new Set());
  const justKept = useRef(false);

  // Other words, or the input closed: what was said about the last ones no
  // longer stands. Only the input a kept note emptied keeps its confirmation.
  useEffect(() => {
    if (justKept.current && !typed) justKept.current = false;
    else setSaid(null);
    setAsking(null);
    setFiled(new Set());
  }, [typed, active]);

  function land(outcome: RouteOutcome) {
    if (outcome.kind === "go") onGo(routeHref(outcome.to));
    else setSaid(outcome);
  }

  function runProcess(p: ProcessMatchLike, params?: Record<string, unknown>) {
    // No space is named: the run lands in the process's own home, by the run
    // door's rules. The space the match was asked in is a guess (the first
    // one the person is in) and is never passed on as their choice.
    run.mutate(
      {
        playbookId: p.id,
        ...(params ? { params } : {}),
        reasoning: typed,
      },
      {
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
    if (pending || alreadyFiled(row, filed)) return;
    setSaid(null);
    if (row.kind === "process") {
      if (row.how.act === "ask") {
        setAsking({ process: row.process, inputs: row.how.inputs });
      } else if (row.how.act === "run") {
        runProcess(row.process);
      }
    } else if (row.kind === "session") {
      session.mutate(
        { goal: typed },
        {
          onSuccess: (s) =>
            land({ kind: "go", to: { object: "session", id: s.id } }),
          onError: (err) => land(failedOutcome(err, "route.session.failed")),
        }
      );
    } else {
      const saved = typed;
      keep.mutate(
        {
          entities: [
            {
              tempId: "note",
              profileSlug: NOTE_KIND,
              title: noteTitle(typed, typed),
              content: typed,
            },
          ],
          relations: [],
        },
        {
          onSuccess: (answer) => {
            const outcome = keepOutcome(answer as KeepAnswerLike);
            if (outcome.kind === "said" && outcome.tone !== "fail") {
              justKept.current = true;
              onKept(saved);
            }
            if (outcome.kind === "said" && outcome.tone === "wait") {
              setFiled((f) => new Set(f).add(row.key));
            }
            land(outcome);
          },
          onError: (err) => land(failedOutcome(err, "route.keep.failed")),
        }
      );
    }
  }

  const pending = run.isPending || session.isPending || keep.isPending;

  return {
    process,
    /** The match door failed: said on the session row, never "no process". */
    matchFailed: answered && match.isError,
    /** The process row may still arrive for the words typed. */
    settling: typed.length >= ROUTE_MIN_CHARS && !answered,
    pending,
    said,
    asking,
    take,
    answerAsk: (params: Record<string, unknown>) =>
      asking && runProcess(asking.process, params),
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

// ─── Rows ───────────────────────────────────────────────────────────────────

/** A route row: an option like a find row, with the words of its act. */
export function RouteRowView({
  id,
  row,
  typed,
  active,
  matchFailed,
  onSelect,
  onHover,
}: {
  id: string;
  row: RouteRow;
  typed: string;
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
    primary = t("note.row", { text: typed });
    secondary = t("note.line");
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
  // The keys are the catalog's own (`CommandBarCopyKey` in the model).
  const say = t as (key: string, vars?: Record<string, string>) => string;
  if (routes.pending) {
    return <Line tone="ok">{t("working")}</Line>;
  }
  const said = routes.said;
  if (!said) return null;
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
      {"text" in said.message
        ? said.message.text
        : say(said.message.key, said.message.vars)}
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
export function RouteAsk({ routes }: { routes: IntentRoutes }) {
  const t = useT(COMMAND_BAR_CATALOGS);
  const asking = routes.asking;
  const [values, setValues] = useState<Record<string, unknown>>({});
  if (!asking) return null;
  const set = (name: string, value: unknown) =>
    setValues((v) => ({ ...v, [name]: value }));
  const ready = asking.inputs.every(
    (i) => i.field === "boolean" || String(values[i.name] ?? "").trim() !== ""
  );
  const submit = () => {
    const params: Record<string, unknown> = {};
    for (const i of asking.inputs) {
      const raw = values[i.name];
      params[i.name] =
        i.field === "boolean"
          ? raw === true
          : i.field === "number"
            ? Number(raw)
            : String(raw).trim();
    }
    routes.answerAsk(params);
  };
  return (
    <form
      className="flex flex-col gap-3 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !routes.pending) submit();
      }}
    >
      <p className="text-[12.5px] font-medium text-foreground">
        {t("ask.title", { name: asking.process.name })}
      </p>
      {asking.inputs.map((i, idx) =>
        i.field === "boolean" ? (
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
          variant="flat"
          isDisabled={!ready}
          isLoading={routes.pending}
        >
          {t("ask.run")}
        </Button>
        <Button
          size="sm"
          variant="light"
          onPress={routes.cancelAsk}
          isDisabled={routes.pending}
        >
          {t("ask.back")}
        </Button>
      </div>
    </form>
  );
}
