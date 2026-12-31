"use client";

/**
 * The value readers of a proposed object (wave 7 slice 2): each value said
 * the way its type reads (a status as its pill, a link as a link, a
 * reference as a door, code whole and folded, a page as the page with no
 * bridge). They were the record card's; the proposed layer
 * (`ProposedObject.tsx`) and a tool run's arguments draw with them. The
 * rules that pick a value's reading live in `proposal-record-model.ts`.
 */

import { useState } from "react";
import { Button, Chip } from "@heroui/react";
import { kindIcon, kindLabel } from "../../_lib/object/kind-icon";
import { Pill } from "../../_lib/object/provenance-chips";
import { StatusPill } from "../../(admin)/components/status-pill";
import { statusPillFor } from "../../(admin)/components/status-tone";
import { openIn } from "../../../lib/open-in";
import { TextDiff } from "../../_lib/object/content/document-changes";
import { HtmlPagePreview } from "../../_lib/object/content/html-preview";
import { proposalPageT } from "./copy";
import type { RecordValue } from "./proposal-record-model";

/**
 * As many columns as fit, never narrower than 13rem: one in a phone or a
 * narrow drawer, two or three on a wide page. The container's width decides,
 * not the viewport's, so the same card reads right in the drawer and the page.
 */
export const RECORD_GRID_CLASS =
  "grid grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] gap-x-6 gap-y-3";

/** Lines of code shown before "Show all N lines": folded, never cut. */
export const CODE_LINES_SHOWN = 40;

export function CodeValue({ text, lines }: { text: string; lines: number }) {
  const t = proposalPageT();
  const [all, setAll] = useState(false);
  const folded = !all && lines > CODE_LINES_SHOWN;
  return (
    <span className="flex w-full min-w-0 flex-col gap-1">
      <pre
        data-record-code=""
        className="max-w-full overflow-x-auto whitespace-pre rounded-md bg-foreground/[0.04] px-3 py-2 font-mono type-meta leading-relaxed text-foreground/90 ring-1 ring-inset ring-foreground/10"
      >
        <code>
          {folded
            ? text.split("\n").slice(0, CODE_LINES_SHOWN).join("\n")
            : text}
        </code>
      </pre>
      {folded && (
        <Button
          size="sm"
          variant="light"
          className="self-start px-1 type-meta text-foreground/70"
          onPress={() => setAll(true)}
        >
          {t("record.showAllLines", { lines })}
        </Button>
      )}
    </span>
  );
}

/**
 * A text value. A long one is folded to four lines and a cut one (`full`) is
 * clipped by the model: both say so with "Show all", which opens the whole
 * text. Nothing a reviewer approves is hidden without a way to read it.
 */
function TextValue({
  value,
}: {
  value: Extract<RecordValue, { kind: "text" }>;
}) {
  const t = proposalPageT();
  const [all, setAll] = useState(false);
  // Roughly four lines at the card's width, or cut by the model.
  const hasMore =
    value.full !== undefined ||
    value.text.split("\n").length > 4 ||
    value.text.length > 280;
  return (
    <span className="flex min-w-0 flex-col items-start gap-0.5">
      <span
        className={
          value.long
            ? `${all ? "" : "line-clamp-4 "}whitespace-pre-line break-words`
            : "break-words"
        }
      >
        {all ? (value.full ?? value.text) : value.text}
      </span>
      {hasMore && !all && (
        <Button
          size="sm"
          variant="light"
          className="h-6 min-w-0 px-1 type-meta text-foreground/70"
          onPress={() => setAll(true)}
        >
          {t("record.showAll")}
        </Button>
      )}
    </span>
  );
}

/** Another object the pod did not name: said, never a bare id. */
function UnnamedValue({ closed }: { closed?: true }) {
  const t = proposalPageT();
  return (
    <span data-record-unnamed="" className="text-foreground/75">
      {t(closed ? "record.closedItem" : "record.otherItem")}
    </span>
  );
}

export function Value({
  value,
  title,
}: {
  value: RecordValue;
  title?: string;
}) {
  switch (value.kind) {
    case "page":
      return <HtmlPagePreview html={value.html} title={title ?? "Preview"} />;
    case "code":
      return <CodeValue text={value.text} lines={value.lines} />;
    case "text":
      return <TextValue value={value} />;
    case "status": {
      const pill = statusPillFor(value.raw);
      return pill ? (
        <StatusPill kind={pill.kind} label={value.label} />
      ) : (
        <span>{value.label}</span>
      );
    }
    case "link":
      return (
        <a
          href={value.href}
          target="_blank"
          rel="noreferrer noopener"
          className="break-all rq-ink underline decoration-current/40 underline-offset-2 hover:decoration-current"
        >
          {value.text}
        </a>
      );
    case "ref": {
      const Icon = kindIcon(value.objectKind);
      return (
        <Pill
          exit={openIn({
            kind: "object",
            objectKind: value.objectKind,
            id: value.id,
          })}
          title={kindLabel(value.objectKind)}
        >
          <Icon aria-hidden className="h-3.5 w-3.5 text-foreground/55" />
          <span className="truncate">{value.name}</span>
        </Pill>
      );
    }
    case "unnamed":
      return <UnnamedValue closed={value.closed} />;
    case "changes":
      return (
        <span className="flex w-full min-w-0 flex-col">
          <TextDiff change={value.change} code={value.code} />
        </span>
      );
    case "tags":
      return (
        <span className="flex flex-wrap gap-1">
          {value.items.map((item) => (
            <Chip key={item} size="sm" variant="flat" radius="sm">
              {item}
            </Chip>
          ))}
        </span>
      );
  }
}

/** One side of a code change, named: struck-through code would be unreadable. */
export function CodeSide({
  side,
  value,
  title,
}: {
  side: "before" | "after";
  value: RecordValue;
  title?: string;
}) {
  const t = proposalPageT();
  // The side that is replaced reads as source, never a second running page
  // (by the side, not its words: "Avant" is the same side).
  const shown: RecordValue =
    side === "before" && value.kind === "page"
      ? {
          kind: "code",
          text: value.html,
          lines: value.html.split("\n").length,
        }
      : value;
  return (
    <div className="flex w-full min-w-0 flex-col gap-1">
      <span className="type-label text-foreground/70">
        {t(side === "before" ? "record.before" : "record.after")}
      </span>
      <Value value={shown} title={title} />
    </div>
  );
}
