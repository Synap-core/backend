"use client";

/**
 * "Answer first" (founder, 30 Dec 2026, design C): the questions that stop
 * work, one line each, answered IN PLACE. On a wide screen the first is open;
 * on a phone every one is a line until it is pressed. One is open at a time.
 *
 * The answer is `AskAnswer`, the same control the drawer and a session's page
 * draw: this only arranges it. An open question that leaves the list under a
 * half-made answer stays drawn, so the control can say it moved on.
 */

import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@heroui/react";
import { ChevronDown, MessageSquare } from "lucide-react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { AskAnswer } from "./ask-answer";
import { nextRowKey } from "./ask-detail";
import { en, fr } from "./copy";
import { liveAskSlot, type ReviewRow } from "./review-rows";

const CATALOGS = { en, fr };

/** Questions listed before "Show N more"; one more than this shows them all. */
const SHOWN = 5;

export function AnswerFirst({
  questions,
  openFirst,
  focusKey = null,
  onSettled,
}: {
  questions: readonly ReviewRow[];
  /** Open the first one on arrival (a wide screen). */
  openFirst: boolean;
  /** The question a link names: open on arrival, and brought into view. */
  focusKey?: string | null;
  /** One was answered, done or handed back: the page reads again. */
  onSettled: () => void;
}) {
  const t = useT(CATALOGS);
  const [all, setAll] = useState(false);
  /** The person's own choice: a question, or null for none; undefined = none made. */
  const [chosen, setChosen] = useState<ReviewRow | null | undefined>(undefined);
  /**
   * Answered here: gone at once, before the next read says so. Held with when
   * it was asked, so the same question asked again later is listed again.
   */
  const [settled, setSettled] = useState<ReadonlyMap<string, string | null>>(
    new Map()
  );
  const isSettled = (q: ReviewRow) =>
    settled.has(q.key) && settled.get(q.key) === q.occurredAt;
  const list = useRef<HTMLUListElement>(null);

  const lineOf = (key: string) =>
    [
      ...(list.current?.querySelectorAll<HTMLElement>("[data-row-id]") ?? []),
    ].find((line) => line.dataset.rowId === key);

  const waiting = questions.filter((q) => !isSettled(q));
  const named = focusKey
    ? (waiting.find((q) => q.key === focusKey) ?? null)
    : null;
  const open =
    chosen === undefined
      ? (named ?? (openFirst ? (waiting[0] ?? null) : null))
      : chosen;
  // Withdrawn or answered elsewhere while it is open: still drawn, told so.
  const rows =
    open && !isSettled(open) && !waiting.some((q) => q.key === open.key)
      ? [open, ...waiting]
      : waiting;
  const shown =
    all || rows.length <= SHOWN + 1
      ? rows
      : rows.filter((q, i) => i < SHOWN || q.key === open?.key);

  useEffect(() => {
    if (named) lineOf(named.key)?.scrollIntoView({ block: "nearest" });
    // On arrival only: the person's own scrolling is never fought.
  }, [named?.key]);

  function settle(row: ReviewRow) {
    const next = nextRowKey(
      rows.map((r) => r.key),
      row.key
    );
    setSettled((prev) => new Map(prev).set(row.key, row.occurredAt));
    setChosen(
      openFirst ? (rows.find((r) => r.key === next) ?? undefined) : null
    );
    onSettled();
    // The keyboard goes on to the next question, never back to the page's top.
    if (next)
      window.requestAnimationFrame(() =>
        lineOf(next)?.querySelector("button")?.focus()
      );
  }

  if (rows.length === 0) return null;
  return (
    <ul
      ref={list}
      data-answer-first=""
      className="divide-y divide-foreground/10 overflow-hidden rounded-xl bg-content1 ring-1 ring-inset ring-foreground/10"
    >
      {shown.map((row) => (
        <Question
          key={row.key}
          row={row}
          open={row.key === open?.key}
          live={
            row.detail?.kind === "ask"
              ? liveAskSlot(questions, row.detail)
              : null
          }
          onToggle={() => setChosen(row.key === open?.key ? null : row)}
          onSettled={() => settle(row)}
        />
      ))}
      {shown.length < rows.length && (
        <li className="px-2 py-1.5">
          <Button
            size="sm"
            variant="light"
            radius="md"
            onPress={() => setAll(true)}
          >
            {t("list.showMore", { n: rows.length - shown.length })}
          </Button>
        </li>
      )}
    </ul>
  );
}

function Question({
  row,
  open,
  live,
  onToggle,
  onSettled,
}: {
  row: ReviewRow;
  open: boolean;
  live: Parameters<typeof AskAnswer>[0]["live"];
  onToggle: () => void;
  onSettled: () => void;
}) {
  const bodyId = useId();
  if (row.detail?.kind !== "ask") return null;
  const job = row.where ?? row.who;
  return (
    <li data-row-id={row.key} data-question-open={open || undefined}>
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? bodyId : undefined}
          onClick={onToggle}
          className="flex min-h-12 w-full items-start gap-3 px-4 py-3 text-left hover:bg-content2/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40"
        >
          <MessageSquare
            aria-hidden
            className="mt-1 h-3.5 w-3.5 shrink-0 text-foreground/55"
          />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span
              className={`break-words text-foreground ${
                open ? "type-heading font-medium" : "type-body font-medium"
              }`}
            >
              {row.title}
            </span>
            {job && (
              <span className="truncate type-meta text-foreground/65">
                {job}
              </span>
            )}
          </span>
          <ChevronDown
            aria-hidden
            className={`mt-1 h-3.5 w-3.5 shrink-0 text-foreground/55 transition-transform ${
              open ? "rotate-180" : ""
            }`}
          />
        </button>
      </h3>
      {open && (
        <div id={bodyId} className="px-4 pb-4">
          <AskAnswer
            key={`${row.detail.sessionId}:${row.detail.label}`}
            slot={row.detail.slot}
            live={live}
            onSettled={onSettled}
            onClose={onToggle}
            // The line above is the question.
            showHeading={false}
            // The page's one filled button is "Approve all".
            lead={false}
          />
        </div>
      )}
    </li>
  );
}
