"use client";

/**
 * The agent's why under a question, drawn ONCE for every ask card
 * (`AskAnswer`). It wraps inside the card (a long URL never runs past the
 * edge: the founder saw the curl line cut off, 3 Nov 2026) and keeps the
 * agent's line breaks. A fenced block (three backticks) is a command: it
 * draws in a selectable, wrapping monospace block.
 *
 * `clamp`: the card's why follows the question unlabelled, at most two lines
 * (founder, 8 Dec 2026). When it runs longer, ONE quiet "Read more" opens the
 * rest in place, so a step or a command the why carries is never lost.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@heroui/react";
import { useT } from "../../../../lib/i18n/locale-provider";
import { REQUEST_CATALOGS } from "../../../_lib/request/copy";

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

export function AskContext({
  context,
  clamp = false,
}: {
  context: string;
  clamp?: boolean;
}): ReactNode {
  const t = useT(REQUEST_CATALOGS);
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  /** The clamped why hides lines: offer the rest. Measured, never guessed. */
  const [overflows, setOverflows] = useState(false);
  const clamped = clamp && !open;
  useEffect(() => {
    const el = box.current;
    if (!clamp || !el || open) return;
    setOverflows(el.scrollHeight > el.clientHeight);
  }, [clamp, open, context]);
  const parts = contextParts(context).map((part, i) =>
    part.kind === "code" ? (
      <pre
        key={i}
        data-ask-command
        className="m-0 select-all whitespace-pre-wrap break-all rounded-md bg-foreground/[0.05] px-3 py-2 font-mono text-[12px] leading-relaxed text-foreground/85 ring-1 ring-inset ring-foreground/10"
      >
        {part.text}
      </pre>
    ) : (
      <p
        key={i}
        className="whitespace-pre-wrap text-pretty break-words text-[13px] leading-relaxed text-foreground/75"
      >
        {part.text}
      </p>
    )
  );
  if (!clamp) {
    return <div className="flex min-w-0 flex-col gap-2">{parts}</div>;
  }
  return (
    <div data-ask-why="" className="flex min-w-0 flex-col items-start gap-1">
      <div
        ref={box}
        data-ask-why-clamped={clamped ? "" : undefined}
        className={`min-w-0 space-y-2 ${clamped ? "line-clamp-2" : ""}`}
      >
        {parts}
      </div>
      {(overflows || open) && (
        <Button
          size="sm"
          variant="light"
          className="-ml-2 min-h-8 text-foreground/70"
          aria-expanded={open}
          onPress={() => setOpen((o) => !o)}
        >
          {open ? t("ask.whyLess") : t("ask.whyMore")}
        </Button>
      )}
    </div>
  );
}
