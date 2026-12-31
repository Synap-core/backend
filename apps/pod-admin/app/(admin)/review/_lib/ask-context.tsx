"use client";

/**
 * The agent's why under a question, drawn ONCE for every ask card
 * (`AskAnswer`). It wraps inside the card (a long URL never runs past the
 * edge: the founder saw the curl line cut off, 3 Nov 2026) and keeps the
 * agent's line breaks. A fenced block (three backticks) is a command: it
 * draws in a selectable, wrapping monospace block.
 *
 * `clamp`: the card's why follows the question unlabelled. Closed, it shows
 * only its leading prose, at most two lines; a command and anything after it
 * show once it is open. "Read more" opens it whenever something is held back:
 * a part after the prose (always), or prose past two lines (measured, and
 * measured again whenever the box resizes).
 */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "@heroui/react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { REQUEST_CATALOGS } from "../../../_lib/request/copy";
import { openIn } from "../../../../lib/open-in";
import type { AskAboutView } from "./ask-detail";

const FENCE = /```[^\n`]*\n?([\s\S]*?)```/g;

export type ContextPart =
  { kind: "text"; text: string } | { kind: "code"; text: string };

export function contextParts(context: string): ContextPart[] {
  const parts: ContextPart[] = [];
  let at = 0;
  for (const m of context.matchAll(FENCE)) {
    const text = context.slice(at, m.index).trim();
    if (text) parts.push({ kind: "text", text });
    const code = m[1]!.trim();
    if (code) parts.push({ kind: "code", text: code });
    at = m.index + m[0].length;
  }
  const rest = context.slice(at).trim();
  if (rest) parts.push({ kind: "text", text: rest });
  return parts;
}

/**
 * What the clamped why shows closed (its leading prose) and what it holds
 * back until opened (the first command and everything after it).
 */
export function clampedWhy(context: string): {
  lead: ContextPart[];
  held: ContextPart[];
} {
  const parts = contextParts(context);
  const firstCode = parts.findIndex((p) => p.kind === "code");
  return firstCode < 0
    ? { lead: parts, held: [] }
    : { lead: parts.slice(0, firstCode), held: parts.slice(firstCode) };
}

/** "Read more" is offered when a part is held back, or the prose overflows. */
export function whyHasMore(held: ContextPart[], overflows: boolean): boolean {
  return held.length > 0 || overflows;
}

function Part({ part }: { part: ContextPart }) {
  return part.kind === "code" ? (
    <pre
      data-ask-command
      className="m-0 select-all whitespace-pre-wrap break-all rounded-md bg-foreground/[0.05] px-3 py-2 font-mono type-meta leading-relaxed text-foreground/85 ring-1 ring-inset ring-foreground/10"
    >
      {part.text}
    </pre>
  ) : (
    <p className="whitespace-pre-wrap text-pretty break-words type-caption leading-relaxed text-foreground/75">
      {part.text}
    </p>
  );
}

export function AskContext({
  context,
  clamp = false,
}: {
  context: string;
  clamp?: boolean;
}): ReactNode {
  if (!clamp) {
    return (
      <div className="flex min-w-0 flex-col gap-2">
        {contextParts(context).map((part, i) => (
          <Part key={i} part={part} />
        ))}
      </div>
    );
  }
  return <ClampedWhy context={context} />;
}

function ClampedWhy({ context }: { context: string }): ReactNode {
  const t = useT(REQUEST_CATALOGS);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const { lead, held } = clampedWhy(context);
  // Closed, the prose is measured now and again whenever its box resizes
  // (a narrower panel, a font that loads late, a rotated phone).
  useEffect(() => {
    const el = box.current;
    if (!el || open) return;
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open, context]);
  return (
    <div data-ask-why="" className="flex min-w-0 flex-col items-start gap-1">
      <div id={id} className="flex min-w-0 flex-col gap-2">
        {lead.length > 0 && (
          <div
            ref={box}
            data-ask-why-clamped={open ? undefined : ""}
            className={`min-w-0 space-y-2 ${open ? "" : "line-clamp-2"}`}
          >
            {lead.map((part, i) => (
              <Part key={i} part={part} />
            ))}
          </div>
        )}
        {open && held.map((part, i) => <Part key={`held-${i}`} part={part} />)}
      </div>
      {(open || whyHasMore(held, overflows)) && (
        <Button
          size="sm"
          variant="light"
          className="-ml-2 min-h-8 text-foreground/70"
          aria-expanded={open}
          aria-controls={id}
          onPress={() => setOpen((o) => !o)}
        >
          {open ? t("ask.whyLess") : t("ask.whyMore")}
        </Button>
      )}
    </div>
  );
}

/**
 * Where the question was asked, as one plain line under it: "On <title> ·
 * <heading>", a link to the document (or item). Pod admin has no address for a
 * passage inside a document, so the passage is named, the link opens the page.
 * Nothing when it was asked nowhere in particular.
 */
export function AskAboutLine({
  about,
}: {
  about: AskAboutView | null;
}): ReactNode {
  const t = useT(REQUEST_CATALOGS);
  if (!about) return null;
  const href = openIn({
    kind: "object",
    objectKind: about.kind,
    id: about.id,
  }).href;
  const title = about.title ?? t(`ask.about.${about.kind}`);
  return (
    <p data-ask-about="" className="min-w-0 type-caption text-foreground/75">
      <a
        href={href}
        className="rounded-sm underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        {t("ask.about", { title })}
        {about.passage ? ` · ${about.passage}` : ""}
      </a>
    </p>
  );
}
