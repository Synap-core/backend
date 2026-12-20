"use client";

/**
 * Home's pill (mockup "Home D2"): the pod's ONE input, typed on the page. It
 * is the same input as the ⌘K bar: one search (`usePodSearch`, `SearchRow`)
 * and one set of routes (`useIntentRoutes`, `command-bar/routes-model.ts`).
 *
 * Under what was typed, three headed groups: Open (the first rows the pod
 * found), Start work (a process the words match strongly, then "Start work
 * on") and Keep ("Keep as a note"). Enter and the send button take the
 * highlighted row, which by default is the first DOOR (a found row, a
 * process's page or ask form): a row that writes is taken only by ArrowDown
 * then Enter, a click, or Cmd/Ctrl+Enter (`routes-model.ts`). With nothing
 * found the list says so and no row is highlighted. "Show all results" hands
 * the words to the bar itself.
 *
 * Inside the pill (`command-bar/input-extras.tsx`, shared with the bar): "+"
 * attaches ONE file, shown as a chip; with a file the list offers only the
 * routes that can carry it ("Start work on", "Keep as a note"), never find
 * rows. The microphone dictates into the pill; it is drawn only when the pod
 * can write a recording down, and while it listens a stop control takes its
 * place.
 *
 * The send button is the page's one filled control; while a process asks
 * for its inputs, that step's "Run" is, and the send button is not.
 */

import { Button, Input } from "@heroui/react";
import { ArrowUp } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, type KeyboardEvent } from "react";

import { useT } from "../../../lib/i18n/locale-provider";
import {
  SearchRow,
  usePodSearch,
  type SearchResult,
} from "../../(admin)/components/search-modal";
import { useConsoleRole } from "../../(admin)/components/side-nav-role";
import { useCommandBar } from "../command-bar/command-bar";
import {
  AttachControl,
  AttachmentChip,
  InputSaid,
  useAttachment,
  useDictation,
  VoiceControl,
  VoiceMark,
} from "../command-bar/input-extras";
import { COMMAND_BAR_CATALOGS } from "../command-bar/copy";
import {
  FindLine,
  KeyHints,
  processHref,
  RouteAsk,
  RouteFileLine,
  RouteGroupHeading,
  RouteRowView,
  RouteSaid,
  useIntentRoutes,
  useRowHighlight,
} from "../command-bar/intent-routes";
import {
  canTake,
  intentRows,
  ROUTE_MIN_CHARS,
  ROW_GROUPS,
  rowGroup,
  startRow,
  type IntentRow,
} from "../command-bar/routes-model";
import { withDictation } from "../command-bar/voice-model";
import { PROJECTS_HOME_CATALOGS } from "./copy";
import {
  PILL_RESULTS_CAP,
  PILL_RESULTS_CAP_WITH_ROUTES,
} from "./projects-home-model";

export function HomePill() {
  const t = useT(PROJECTS_HOME_CATALOGS);
  const tr = useT(COMMAND_BAR_CATALOGS);
  const router = useRouter();
  const role = useConsoleRole();
  const bar = useCommandBar();
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement | null>(null);
  const listboxId = useId();
  const optionId = (idx: number) => `${listboxId}-option-${idx}`;

  const attach = useAttachment();
  const attached = attach.file !== null;
  const voice = useDictation({
    // What was said joins the words; the person reads it, then sends.
    onText: (said) => setQuery((q) => withDictation(q, said)),
    // Asked as soon as the pill is drawn: the pill is always in view, and
    // asking only once it had the focus left Home with no microphone and no
    // setup door at rest (founder dogfood, 20 Dec 2026). One read per Home
    // visit, kept 10 min (`useVoiceDoor`); the ⌘K bar, mounted closed on
    // every page, still asks only when it opens.
  });
  const listening = voice.phase !== "idle";

  const typed = query.trim();
  // A file alone is something to act on: it can be kept.
  const active = typed.length > 0 || attached;
  // The routes follow the found rows once there are words enough for them.
  const cap =
    typed.length >= ROUTE_MIN_CHARS
      ? PILL_RESULTS_CAP_WITH_ROUTES
      : PILL_RESULTS_CAP;
  // A file has no door to a find: with one, nothing is searched.
  const search = usePodSearch({ active: active && !attached, query });
  const routes = useIntentRoutes({
    active,
    query,
    attachment: attach.file,
    onGo: (href) => router.push(href),
    // Words typed while the note was being saved are not the note: kept.
    onKept: (saved) => setQuery((q) => (q.trim() === saved ? "" : q)),
    onFileSent: attach.clear,
  });
  const rows = intentRows<SearchResult, NonNullable<typeof routes.process>>({
    typed,
    find: search.results,
    findKey: (r) => `${r.category}-${r.id}`,
    process: routes.process,
    attached,
    cap,
  });
  const more = !attached && search.results.length > cap;
  // With a file nothing is searched: only the routes can still settle.
  const settling =
    (!attached && (search.searching || search.listsPending)) || routes.settling;
  const found = rows.some((r) => r.kind === "find");
  const highlight = useRowHighlight(rows, typed);
  const activeIdx = highlight.activeIdx;

  function take(row: IntentRow<SearchResult> | undefined) {
    if (!row) {
      // Nothing is listed (no words yet): the bar itself. Rows with no door
      // among them: nothing, a route is never Enter's default.
      if (rows.length === 0 && !settling && !listening) bar?.open(typed);
      return;
    }
    // While the pill listens or writes, nothing is taken: the words that
    // are coming belong to the row chosen after them.
    if (listening || !canTake(row, settling)) return;
    if (row.kind === "find") router.push(row.result.href);
    else if (row.kind === "process" && row.how.act === "page") {
      router.push(processHref(role, row.process.id));
    } else routes.take(row);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    // A key that confirms a composition (accents, CJK) is not a command.
    if (e.nativeEvent.isComposing) return;
    if (listening) {
      // Esc while the pill listens or writes: the recording is dropped.
      if (e.key === "Escape") {
        e.preventDefault();
        voice.cancel();
      }
      return;
    }
    // While a process asks for its inputs the rows are not drawn: no key
    // moves or takes one, and Esc goes back to the list with the words kept.
    if (routes.asking) {
      if (e.key === "Escape") {
        e.preventDefault();
        routes.cancelAsk();
      }
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      highlight.move(e.key);
    } else if (e.key === "Enter") {
      e.preventDefault();
      // Enter takes the highlighted row: a door unless the person moved to
      // a route. Cmd/Ctrl+Enter is the explicit act that starts.
      take(
        rows[e.metaKey || e.ctrlKey ? startRow(rows, activeIdx) : activeIdx]
      );
    } else if (e.key === "Escape" && query) {
      e.preventDefault();
      setQuery("");
    } else if (e.key === "Backspace" && !e.repeat && !query && attached) {
      // Nothing left to erase but the file.
      attach.clear();
    }
  }

  const first = rows[activeIdx];
  const listed = active && rows.length > 0 && !routes.asking;
  return (
    <section aria-label={t("pill.label")} className="flex flex-col gap-2">
      <Input
        ref={input}
        size="lg"
        radius="full"
        variant="flat"
        placeholder={
          voice.phase === "listening"
            ? tr("voice.listeningHint")
            : voice.phase === "writing"
              ? // "Writing what you said…" is in the pill: no second line.
                ""
              : t("pill.placeholder")
        }
        isReadOnly={listening}
        aria-label={t("pill.label")}
        value={query}
        onValueChange={(next) => {
          setQuery(next);
          attach.dismiss();
          voice.dismiss();
        }}
        onKeyDown={onKeyDown}
        role="combobox"
        aria-expanded={active}
        aria-busy={active && settling}
        aria-controls={listed ? listboxId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={
          listed && activeIdx >= 0 ? optionId(activeIdx) : undefined
        }
        startContent={
          <span className="flex min-w-0 shrink-0 items-center gap-2">
            <AttachControl
              attach={attach}
              isDisabled={routes.pending || listening}
            />
            <AttachmentChip attach={attach} />
            <VoiceMark voice={voice} />
          </span>
        }
        endContent={
          <span className="flex shrink-0 items-center gap-1">
            <VoiceControl voice={voice} isDisabled={routes.pending} />
            <Button
              isIconOnly
              radius="full"
              // The filled control of the page; while a process asks for its
              // inputs that step's "Run" is, and this one steps back.
              color={routes.asking ? "default" : "primary"}
              variant={routes.asking ? "flat" : "solid"}
              aria-label={
                !first
                  ? t("pill.send.search")
                  : first.kind === "find"
                    ? t("pill.send.open")
                    : t("pill.send.take")
              }
              isDisabled={
                routes.pending ||
                listening ||
                !!routes.asking ||
                // Rows, none of them a door: nothing for Enter to take.
                (rows.length > 0 && !first)
              }
              onPress={() => take(first)}
              className="h-11 w-11 min-w-11 shrink-0"
            >
              <ArrowUp className="h-4 w-4" strokeWidth={2.25} aria-hidden />
            </Button>
          </span>
        }
        classNames={{
          inputWrapper:
            "h-14 bg-foreground/[0.04] pl-2 pr-1.5 shadow-none ring-1 ring-inset ring-foreground/10",
          input: "text-[15px]",
        }}
      />

      <InputSaid attach={attach} voice={voice} />

      {(active || routes.said) && (
        <div className="overflow-hidden rounded-2xl bg-foreground/[0.04] ring-1 ring-inset ring-foreground/10">
          {routes.asking ? (
            <RouteAsk routes={routes} onBack={() => input.current?.focus()} />
          ) : !active ? null : (
            <>
              {!attached && !found && (
                <FindLine
                  words={typed}
                  settling={settling}
                  failed={search.findFailed}
                />
              )}
              {rows.length > 0 && (
                <div
                  id={listboxId}
                  role="listbox"
                  aria-label={t("pill.results")}
                  className="p-2"
                >
                  {ROW_GROUPS.map((group) => {
                    const items = rows
                      .map((row, idx) => ({ row, idx }))
                      .filter((item) => rowGroup(item.row) === group);
                    if (items.length === 0) return null;
                    const headingId = `${listboxId}-${group}`;
                    return (
                      <div
                        key={group}
                        role="group"
                        aria-labelledby={headingId}
                        data-group={group}
                      >
                        <RouteGroupHeading id={headingId} group={group} />
                        {items.map(({ row, idx }) =>
                          row.kind === "find" ? (
                            <SearchRow
                              key={row.key}
                              id={optionId(idx)}
                              result={row.result}
                              active={idx === activeIdx}
                              onSelect={() => take(row)}
                              onHover={() => highlight.hover(row)}
                            />
                          ) : (
                            <RouteRowView
                              key={row.key}
                              id={optionId(idx)}
                              row={row}
                              typed={typed}
                              attachedName={attach.file?.name}
                              active={idx === activeIdx}
                              matchFailed={routes.matchFailed}
                              onSelect={() => take(row)}
                              onHover={() => highlight.hover(row)}
                            />
                          )
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {!routes.asking && <RouteFileLine attached={attached} />}
          <RouteSaid routes={routes} />

          {search.findFailed && (
            <div
              role="status"
              className="flex items-center justify-between gap-3 border-t border-foreground/[0.06] px-4 py-2 text-[12px] text-status-down"
            >
              <span>
                {search.findErrored
                  ? t("pill.failed")
                  : t("pill.failedSome", {
                      names: search.failedFind.join(", "),
                    })}
              </span>
              <Button
                size="sm"
                variant="flat"
                radius="md"
                onPress={search.retryFind}
              >
                {t("retry")}
              </Button>
            </div>
          )}

          {more && bar && (
            <div className="border-t border-foreground/[0.06] px-2 py-1.5">
              <Button
                size="sm"
                variant="light"
                radius="md"
                onPress={() => bar.open(typed)}
                className="text-[12.5px] text-foreground/80"
              >
                {t("pill.showAll", { query: typed })}
              </Button>
            </div>
          )}

          {listed && (
            <div className="border-t border-foreground/[0.06] px-4 py-2 text-[10.5px] text-foreground/65">
              <KeyHints esc="clear" />
            </div>
          )}
        </div>
      )}
    </section>
  );
}
