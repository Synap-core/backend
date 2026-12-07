"use client";

/**
 * A document's change, ON the document's own page, as ONE slim bar (founder,
 * 7 Dec 2026, designs D1 v2 122dd982 and D2 v2 0ef5780d: "make it similar to
 * the Markdown page, more like the main view"). The document is the main
 * view; above it, one line says who asks and when, "What changed" stays
 * folded, and the request's verbs close the line. While it waits it holds
 * the verbs; once decided, the decided line (who decided, Undo, Open)
 * takes their place. Never the request's head, its story, Advanced, or the
 * Before / After / Lines tabs: the request page keeps those, one door away
 * ("Request details").
 *
 * It draws; it decides nothing. The verbs are the ONE decision bar
 * (`DecisionBar`), mounted by the request body and handed in here
 * (tripwire `one-decision-bar`).
 */

import { useId, useState, type ReactNode } from "react";
import NextLink from "next/link";
import { Button } from "@heroui/react";
import { ChevronDown, ChevronRight, Sparkles } from "lucide-react";
import { formatRelative } from "@synap-core/types/value-format";
import { useConsoleLocale } from "../../../lib/i18n/locale-provider";
import { proposalPageT } from "./copy";

export interface DocumentChangeBarProps {
  proposalId: string;
  /** Who asks, as the request head names them; null when the pod does not say. */
  requester: { name: string; role: string } | null;
  /** When it was asked (ISO), or null. */
  at: string | null;
  /** The request replaces a whole HTML page: it reads as a new version. */
  page: boolean;
  /** While it waits: the decision bar's verbs. */
  verbs?: ReactNode;
  /** Once decided: the decided line (who, when, Undo). */
  decided?: ReactNode;
  /** One line under the bar while it waits (an unapproved page reads nothing). */
  note?: string | null;
  /** What "What changed" unfolds: the request's reason, the change folded. */
  whatChanged: ReactNode;
}

export function DocumentChangeBar({
  proposalId,
  requester,
  at,
  page,
  verbs,
  decided,
  note,
  whatChanged,
}: DocumentChangeBarProps) {
  const t = proposalPageT();
  const locale = useConsoleLocale();
  const [open, setOpen] = useState(false);
  const foldId = useId();
  const who = requester?.name ?? null;
  const agent = requester?.role === "agent";
  const line = who
    ? page
      ? t("slim.proposesPage", { who })
      : t("slim.proposesText", { who })
    : t("slim.someone");
  return (
    <section
      aria-label={t("slim.label")}
      data-document-change-bar={decided ? "decided" : "waiting"}
      className="flex min-w-0 flex-col gap-1.5"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-dashed border-primary/60 pb-2 text-[12.5px]">
        {decided ?? (
          <span className="flex min-w-0 items-center gap-1.5 font-medium">
            {agent && (
              <Sparkles
                aria-hidden
                className="h-3.5 w-3.5 shrink-0"
                // AI provenance wears the AI colour, nothing else does.
                style={{ color: "var(--synap-ai)" }}
              />
            )}
            <span className="truncate">{line}</span>
          </span>
        )}
        {!decided && at && (
          <span className="text-foreground/65">
            {formatRelative(at, Date.now(), { locale })}
          </span>
        )}
        <Button
          size="sm"
          variant="light"
          radius="full"
          aria-expanded={open}
          aria-controls={foldId}
          data-what-changed=""
          className="h-7 px-2 text-[12.5px] text-foreground/75"
          startContent={
            open ? (
              <ChevronDown aria-hidden className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight aria-hidden className="h-3.5 w-3.5" />
            )
          }
          onPress={() => setOpen((o) => !o)}
        >
          {t("slim.whatChanged")}
        </Button>
        {verbs && <div className="ml-auto flex items-center">{verbs}</div>}
      </div>
      {note && !decided && (
        <p data-slim-note="" className="text-[12px] text-foreground/60">
          {note}
        </p>
      )}
      <div
        id={foldId}
        hidden={!open}
        data-what-changed-fold=""
        className="flex min-w-0 flex-col gap-3 pt-1"
      >
        {whatChanged}
        <NextLink
          href={`/proposal/${encodeURIComponent(proposalId)}?details=1`}
          className="self-start text-[12.5px] font-medium text-primary underline underline-offset-2"
        >
          {t("slim.details")}
        </NextLink>
      </div>
    </section>
  );
}
