"use client";

/**
 * Home's pill (mockup "Home D2"): the pod's ONE input, typed on the page. It
 * is the same input as the ⌘K bar: one search (`usePodSearch`, `SearchRow`)
 * and one set of routes (`useIntentRoutes`, `command-bar/routes-model.ts`).
 *
 * Under what was typed: a process the words match strongly, the first rows
 * the pod found, then "Start work on" and "Keep as a note". Enter takes the
 * highlighted row (the first by default), once the list has settled for the
 * words typed; "Show all results" hands them to the bar itself.
 *
 * Inside the pill (`command-bar/input-extras.tsx`, shared with the bar): "+"
 * attaches ONE file, shown as a chip; with a file the list offers only the
 * routes that can carry it ("Start work on", "Keep as a note"), never find
 * rows. The microphone dictates into the pill; it is drawn only when the pod
 * can write a recording down, and while it listens a stop control takes its
 * place.
 *
 * The send button is the page's one filled control.
 */

import { Button, Input } from "@heroui/react";
import { ArrowUp } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, type KeyboardEvent } from "react";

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
  processHref,
  RouteAsk,
  RouteFileLine,
  RouteRowView,
  RouteSaid,
  useIntentRoutes,
} from "../command-bar/intent-routes";
import {
  canTake,
  intentRows,
  moveHighlight,
  type IntentRow,
} from "../command-bar/routes-model";
import { withDictation } from "../command-bar/voice-model";
import { PROJECTS_HOME_CATALOGS } from "./copy";
import { PILL_RESULTS_CAP } from "./projects-home-model";

export function HomePill() {
  const t = useT(PROJECTS_HOME_CATALOGS);
  const tr = useT(COMMAND_BAR_CATALOGS);
  const router = useRouter();
  const role = useConsoleRole();
  const bar = useCommandBar();
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const listboxId = useId();
  const optionId = (idx: number) => `${listboxId}-option-${idx}`;

  const attach = useAttachment();
  const attached = attach.file !== null;
  const voice = useDictation({
    // What was said joins the words; the person reads it, then sends.
    onText: (said) => {
      setQuery((q) => withDictation(q, said));
      setActiveIdx(0);
    },
  });
  const listening = voice.phase !== "idle";

  const typed = query.trim();
  // A file alone is something to act on: it can be kept.
  const active = typed.length > 0 || attached;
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
    cap: PILL_RESULTS_CAP,
  });
  const more = !attached && search.results.length > PILL_RESULTS_CAP;
  // With a file nothing is searched: only the routes can still settle.
  const settling = (!attached && search.searching) || routes.settling;

  useEffect(() => {
    if (activeIdx >= rows.length) setActiveIdx(0);
  }, [rows.length, activeIdx]);

  function take(row: IntentRow<SearchResult> | undefined) {
    if (!row) {
      if (!settling && !listening) bar?.open(typed);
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
    // While a process asks for its inputs the rows are not drawn: no key
    // moves or takes one.
    if (routes.asking && e.key !== "Escape") return;
    if (listening) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => moveHighlight(i, e.key as "ArrowDown", rows.length));
    } else if (e.key === "Enter") {
      e.preventDefault();
      take(rows[activeIdx]);
    } else if (e.key === "Escape" && query) {
      e.preventDefault();
      setQuery("");
    } else if (e.key === "Backspace" && !e.repeat && !query && attached) {
      // Nothing left to erase but the file.
      attach.clear();
    }
  }

  const first = rows[activeIdx];
  return (
    <section aria-label={t("pill.label")} className="flex flex-col gap-2">
      <Input
        size="lg"
        radius="full"
        variant="flat"
        placeholder={
          voice.phase === "listening"
            ? tr("voice.listeningHint")
            : t("pill.placeholder")
        }
        isReadOnly={listening}
        aria-label={t("pill.label")}
        value={query}
        onValueChange={(next) => {
          setQuery(next);
          // New words, new rows: Enter takes the first again.
          setActiveIdx(0);
          attach.dismiss();
          voice.dismiss();
        }}
        onKeyDown={onKeyDown}
        role="combobox"
        aria-expanded={active}
        aria-busy={active && settling}
        aria-controls={
          active && rows.length > 0 && !routes.asking ? listboxId : undefined
        }
        aria-autocomplete="list"
        aria-activedescendant={
          active && rows.length > 0 && !routes.asking
            ? optionId(activeIdx)
            : undefined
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
              color="primary"
              aria-label={
                !first
                  ? t("pill.send.search")
                  : first.kind === "find"
                    ? t("pill.send.open")
                    : t("pill.send.take")
              }
              isDisabled={routes.pending || listening}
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
            <RouteAsk routes={routes} />
          ) : !active ? null : rows.length === 0 ? (
            <p
              role="status"
              className="px-4 py-5 text-[12.5px] text-foreground/65"
            >
              {search.searching ? t("pill.searching") : t("pill.none")}
            </p>
          ) : (
            <div
              id={listboxId}
              role="listbox"
              aria-label={t("pill.results")}
              className="p-2"
            >
              {rows.map((row, idx) =>
                row.kind === "find" ? (
                  <SearchRow
                    key={row.key}
                    id={optionId(idx)}
                    result={row.result}
                    active={idx === activeIdx}
                    onSelect={() => take(row)}
                    onHover={() => setActiveIdx(idx)}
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
                    onHover={() => setActiveIdx(idx)}
                  />
                )
              )}
            </div>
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
        </div>
      )}
    </section>
  );
}
