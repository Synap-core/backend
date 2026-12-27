"use client";

/**
 * "What changes" in a text: the whole text, each change where it happens.
 * Three readings, one switch:
 *  - Changes: the text as it will read, added blocks tinted, removed blocks
 *    struck, an edited paragraph marked word by word (the desktop's view).
 *  - Side by side: before and after in two columns, row for row.
 *  - Lines: the source, line by line with line numbers, as a code review
 *    reads it. Code is only ever read this way.
 * Unchanged stretches far from a change fold into one row that opens in
 * place; nothing is dropped. Read-only; the rules are in the model.
 */

import { useMemo, useState, type ReactNode } from "react";
import { Button, Tab, Tabs } from "@heroui/react";
import { ContentBody } from "./content-block";
import { contentMarksT } from "./copy";
import {
  changeRunSpans,
  foldUnchanged,
  lineCounts,
  lineDiff,
  type ChangeLine,
  type DocumentChange,
  type Folded,
  type LineRow,
  type TextChange,
  type WordSegment,
} from "./document-changes-model";
import { prepareContent } from "./markdown-model";

/** A changed block is short; a whole rewritten body is cut like any other. */
const CHANGE_MAX_CHARS = 20_000;
/** Unchanged blocks kept on each side of a change in the rendered readings. */
const BLOCK_CONTEXT = 1;
/** Unchanged lines kept on each side of a change in the Lines reading. */
const LINE_CONTEXT = 3;

export type Reading = "changes" | "side" | "lines";

const ADD_TONE = "border-l-2 border-status-healthy bg-status-healthy/[0.06]";
const DEL_TONE = "border-l-2 border-status-down bg-status-down/[0.05]";

function Markdown({ text }: { text: string }) {
  return (
    <ContentBody
      prepared={prepareContent(text, "markdown", {
        maxChars: CHANGE_MAX_CHARS,
      })}
      measure="wide"
    />
  );
}

/** Word segments, the removed ones struck, the added ones tinted. */
function Words({ words }: { words: readonly WordSegment[] }) {
  const t = contentMarksT();
  return (
    <>
      {words.map((w, i) =>
        w.op === "same" ? (
          <span key={i}>{w.text}</span>
        ) : w.op === "del" ? (
          <del
            key={i}
            className="rounded-sm bg-status-down/15 text-foreground/70"
          >
            <span className="sr-only">{`${t("diff.removed")} `}</span>
            {w.text}
          </del>
        ) : (
          <ins
            key={i}
            className="rounded-sm bg-status-healthy/20 underline decoration-status-healthy decoration-2 underline-offset-2"
          >
            <span className="sr-only">{`${t("diff.added")} `}</span>
            {w.text}
          </ins>
        )
      )}
    </>
  );
}

function Prose({ children }: { children: ReactNode }) {
  return (
    <p className="whitespace-pre-wrap break-words type-row-title leading-relaxed text-foreground/90">
      {children}
    </p>
  );
}

/**
 * The gutter glyph of a changed block: "+" added, "−" removed, "✎" rewritten.
 * A mark is never colour alone (design fe9803a4 §2.5); the words a screen
 * reader hears are the block's own sr-only text, so the glyph is hidden.
 */
export function Gutter({ mark }: { mark: "add" | "del" | "change" }) {
  return (
    <span
      aria-hidden
      data-change-gutter={mark}
      className={`w-3 shrink-0 select-none text-center font-mono type-caption leading-relaxed ${
        mark === "add"
          ? "text-status-healthy"
          : mark === "del"
            ? "text-status-down"
            : "text-warning"
      }`}
    >
      {mark === "add" ? "+" : mark === "del" ? "−" : "✎"}
    </span>
  );
}

/** One block, added or removed, rendered. */
function Block({ tone, text }: { tone: "add" | "del"; text: string }) {
  const t = contentMarksT();
  return (
    <div
      className={`flex min-w-0 gap-1.5 rounded-r-md py-1.5 pl-1.5 pr-2 ${
        tone === "add" ? ADD_TONE : DEL_TONE
      }`}
    >
      <Gutter mark={tone} />
      <div
        className={`min-w-0 flex-1 ${
          tone === "add"
            ? ""
            : "text-foreground/65 line-through decoration-status-down/50"
        }`}
      >
        <span className="sr-only">
          {tone === "add" ? t("diff.added") : t("diff.removed")}
        </span>
        <Markdown text={text} />
      </div>
    </div>
  );
}

function Same({ text }: { text: string }) {
  return (
    <div className="min-w-0 py-1 pl-3.5 pr-2 opacity-80">
      <Markdown text={text} />
    </div>
  );
}

/** A changed block in the inline reading. */
function ChangeInline({
  line,
}: {
  line: Extract<ChangeLine, { op: "change" }>;
}) {
  if (line.words) {
    return (
      <div className="flex min-w-0 gap-1.5 rounded-r-md border-l-2 border-warning bg-warning/[0.05] py-1.5 pl-1.5 pr-2">
        <Gutter mark="change" />
        <div className="min-w-0 flex-1">
          <Prose>
            <Words words={line.words} />
          </Prose>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <Block tone="del" text={line.before} />
      <Block tone="add" text={line.after} />
    </div>
  );
}

function FoldButton({
  count,
  noun,
  onOpen,
}: {
  count: number;
  noun: "paragraph" | "line";
  onOpen: () => void;
}) {
  const t = contentMarksT();
  return (
    <Button
      size="sm"
      variant="light"
      className="h-7 self-start px-2 type-meta text-foreground/60"
      onPress={onOpen}
    >
      {t(noun === "line" ? "diff.fold.line" : "diff.fold.paragraph", {
        n: count,
      })}
    </Button>
  );
}

/** Folds opened by the reader, keyed by their first row. */
function useOpenFolds() {
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  return {
    isOpen: (from: number) => open.has(from),
    openFold: (from: number) => setOpen((s) => new Set(s).add(from)),
  };
}

type Shown<T> =
  | { kind: "row"; row: T; index: number }
  | { kind: "fold"; count: number; from: number };

/** Rows with their folds, an opened fold drawn as its rows. */
function unfold<T>(
  folded: readonly Folded<T>[],
  isOpen: (from: number) => boolean
): Shown<T>[] {
  return folded.flatMap((f): Shown<T>[] =>
    f.kind === "row"
      ? [f]
      : isOpen(f.from)
        ? f.rows.map((row, k) => ({
            kind: "row" as const,
            row,
            index: f.from + k,
          }))
        : [{ kind: "fold" as const, count: f.rows.length, from: f.from }]
  );
}

/**
 * What a host draws after each change (a run of changed blocks,
 * `changeRunSpans`), by the change's position: the per-change decision of a
 * document edit. The rendered readings only; Lines reads the source.
 */
export type ChangeAside = (change: number) => ReactNode;

function ChangesReading({
  lines,
  side,
  aside,
}: {
  lines: readonly ChangeLine[];
  side: boolean;
  aside?: ChangeAside;
}) {
  const { isOpen, openFold } = useOpenFolds();
  const items = unfold(
    foldUnchanged(lines, (l) => l.op === "same", BLOCK_CONTEXT),
    isOpen
  );
  // A changed row is never folded, so each change's last row is drawn.
  const lastOf = useMemo(
    () =>
      aside
        ? new Map(changeRunSpans(lines).map((run, k) => [run.end - 1, k]))
        : null,
    [lines, aside]
  );
  const after = (index: number, key: string, wide = false) => {
    const k = lastOf?.get(index);
    if (k === undefined || !aside) return null;
    return (
      <div
        key={`${key}aside`}
        data-change-aside={k}
        className={wide ? "col-span-2 min-w-0" : "min-w-0"}
      >
        {aside(k)}
      </div>
    );
  };
  if (!side) {
    return (
      <div className="flex flex-col gap-1.5">
        {items.flatMap((item) => {
          if (item.kind === "fold") {
            return (
              <FoldButton
                key={`f${item.from}`}
                count={item.count}
                noun="paragraph"
                onOpen={() => openFold(item.from)}
              />
            );
          }
          const line = item.row;
          const key = `r${item.index}`;
          const row =
            line.op === "same" ? (
              <Same key={key} text={line.text} />
            ) : line.op === "change" ? (
              <ChangeInline key={key} line={line} />
            ) : (
              <Block key={key} tone={line.op} text={line.text} />
            );
          return [row, after(item.index, key)];
        })}
      </div>
    );
  }
  return (
    <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
      <p className="type-label font-medium uppercase tracking-[0.04em] text-foreground/55">
        Before
      </p>
      <p className="type-label font-medium uppercase tracking-[0.04em] text-foreground/55">
        After
      </p>
      {items.flatMap((item) => {
        if (item.kind === "fold") {
          return [
            <div key={`f${item.from}`} className="col-span-2 flex">
              <FoldButton
                count={item.count}
                noun="paragraph"
                onOpen={() => openFold(item.from)}
              />
            </div>,
          ];
        }
        const line = item.row;
        const key = `r${item.index}`;
        return [...sideRow(line, key), after(item.index, key, true)];
      })}
    </div>
  );
}

/** One block in the Side by side reading: its before cell and its after cell. */
function sideRow(line: ChangeLine, key: string): ReactNode[] {
  switch (line.op) {
    case "same":
      return [
        <Same key={`${key}a`} text={line.text} />,
        <Same key={`${key}b`} text={line.text} />,
      ];
    case "add":
      return [
        <div key={`${key}a`} className="min-w-0" />,
        <Block key={`${key}b`} tone="add" text={line.text} />,
      ];
    case "del":
      return [
        <Block key={`${key}a`} tone="del" text={line.text} />,
        <div key={`${key}b`} className="min-w-0" />,
      ];
    case "change":
      if (line.words) {
        const words = line.words;
        return [
          <div
            key={`${key}a`}
            className={`min-w-0 rounded-r-md py-1.5 pl-3 pr-2 ${DEL_TONE}`}
          >
            <Prose>
              <Words words={words.filter((w) => w.op !== "add")} />
            </Prose>
          </div>,
          <div
            key={`${key}b`}
            className={`min-w-0 rounded-r-md py-1.5 pl-3 pr-2 ${ADD_TONE}`}
          >
            <Prose>
              <Words words={words.filter((w) => w.op !== "del")} />
            </Prose>
          </div>,
        ];
      }
      return [
        <Block key={`${key}a`} tone="del" text={line.before} />,
        <Block key={`${key}b`} tone="add" text={line.after} />,
      ];
  }
}

function LineText({ row }: { row: LineRow }) {
  if (row.op !== "same" && row.words) return <Words words={row.words} />;
  return <>{row.text === "" ? " " : row.text}</>;
}

function LinesReading({
  rows,
  code,
}: {
  rows: readonly LineRow[];
  code: boolean;
}) {
  const { isOpen, openFold } = useOpenFolds();
  const t = contentMarksT();
  const items = unfold(
    foldUnchanged(rows, (r) => r.op === "same", LINE_CONTEXT),
    isOpen
  );
  const wrap = code ? "whitespace-pre" : "whitespace-pre-wrap break-words";
  return (
    <div
      data-line-diff=""
      className="max-w-full overflow-x-auto rounded-md bg-foreground/[0.03] py-1 font-mono type-meta leading-[1.6] ring-1 ring-inset ring-foreground/10"
    >
      <table className="w-full border-collapse">
        <tbody>
          {items.map((item) => {
            if (item.kind === "fold") {
              return (
                <tr key={`f${item.from}`} className="bg-foreground/[0.03]">
                  <td colSpan={4} className="px-1 py-0.5">
                    <FoldButton
                      count={item.count}
                      noun="line"
                      onOpen={() => openFold(item.from)}
                    />
                  </td>
                </tr>
              );
            }
            const row = item.row;
            const tone =
              row.op === "add"
                ? "bg-status-healthy/[0.08]"
                : row.op === "del"
                  ? "bg-status-down/[0.07]"
                  : "";
            return (
              <tr key={`r${item.index}`} className={tone}>
                <td className="w-0 select-none whitespace-nowrap pl-2 pr-1 text-right align-top text-foreground/35">
                  {row.op !== "add" ? row.oldNo : ""}
                </td>
                <td className="w-0 select-none whitespace-nowrap px-1 text-right align-top text-foreground/35">
                  {row.op !== "del" ? row.newNo : ""}
                </td>
                <td
                  aria-label={
                    row.op === "add"
                      ? t("diff.addedLine")
                      : row.op === "del"
                        ? t("diff.removedLine")
                        : undefined
                  }
                  className={`w-0 select-none px-1 align-top ${
                    row.op === "add"
                      ? "text-status-healthy"
                      : row.op === "del"
                        ? "text-status-down"
                        : "text-foreground/25"
                  }`}
                >
                  {row.op === "add" ? "+" : row.op === "del" ? "−" : " "}
                </td>
                <td className={`pr-3 align-top text-foreground/90 ${wrap}`}>
                  <LineText row={row} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** "+12 −3": how many lines it adds and removes. */
function Counts({ rows }: { rows: readonly LineRow[] }) {
  const { added, removed } = lineCounts(rows);
  const t = contentMarksT();
  return (
    <span className="font-mono type-meta tabular-nums">
      <span className="text-status-healthy">+{added}</span>{" "}
      <span className="text-status-down">−{removed}</span>
      <span className="sr-only">{t("diff.counts", { added, removed })}</span>
    </span>
  );
}

/**
 * One text change, whole. `code` reads it as source only (struck or rendered
 * code would be unreadable).
 */
export function TextDiff({
  change,
  title,
  code = false,
  defaultReading = "changes",
  readingsBehindMore = false,
  aside,
}: {
  change: TextChange;
  title?: string | null;
  code?: boolean;
  /** The reading it opens in (a template update's "Side by side" tab). */
  defaultReading?: Reading;
  /**
   * The switch between readings waits behind "More" (a change drawn on its
   * object's own page: the marks are the diff). Default: the switch is shown.
   */
  readingsBehindMore?: boolean;
  /** Drawn after each change in the rendered readings (`ChangeAside`). */
  aside?: ChangeAside;
}) {
  const [reading, setReading] = useState<Reading>(
    code ? "lines" : defaultReading
  );
  const [more, setMore] = useState(false);
  const rows = useMemo(
    () => lineDiff(change.before, change.after),
    [change.before, change.after]
  );
  const t = contentMarksT();
  return (
    <section className="flex min-w-0 flex-col gap-2" data-text-diff="">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {title && (
            <h4 className="truncate type-caption font-medium text-foreground">
              {title}
            </h4>
          )}
          <Counts rows={rows} />
        </div>
        {!code && readingsBehindMore && !more && (
          <Button
            size="sm"
            variant="light"
            radius="full"
            data-more-readings=""
            onPress={() => setMore(true)}
          >
            {t("diff.more")}
          </Button>
        )}
        {!code && (!readingsBehindMore || more) && (
          <Tabs
            size="sm"
            aria-label={t("diff.reading.label")}
            selectedKey={reading}
            onSelectionChange={(key) => setReading(key as Reading)}
            classNames={{
              tabList: "bg-foreground/[0.04] rounded-lg",
              tab: "type-meta",
            }}
          >
            <Tab key="changes" title={t("diff.reading.changes")} />
            <Tab key="side" title={t("diff.reading.side")} />
            <Tab key="lines" title={t("diff.reading.lines")} />
          </Tabs>
        )}
      </div>
      {reading === "lines" ? (
        <LinesReading rows={rows} code={code} />
      ) : (
        <ChangesReading
          lines={change.lines}
          side={reading === "side"}
          aside={aside}
        />
      )}
    </section>
  );
}

export function DocumentChanges({ changes }: { changes: DocumentChange[] }) {
  return (
    <div className="flex flex-col gap-5">
      {changes.map((change) => (
        <TextDiff key={change.key} change={change} title={change.title} />
      ))}
    </div>
  );
}
