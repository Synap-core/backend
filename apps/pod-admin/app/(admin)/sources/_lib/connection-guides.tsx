"use client";

/**
 * The two blocks a webhook source's page shows around its URL and secret:
 * the show-once banner and a labelled, copyable snippet.
 */

import { Snippet } from "@heroui/react";
import { ShieldAlert } from "lucide-react";

// ─── Shared primitives ────────────────────────────────────────────────────────

export function SaveOnceBanner({ noun = "key" }: { noun?: string } = {}) {
  return (
    <div className="flex items-start gap-2 rounded-md border border-amber-500/20 bg-amber-500/[0.06] px-3 py-2.5">
      <ShieldAlert
        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500"
        aria-hidden
      />
      <p className="text-[11.5px] text-foreground/70">
        This {noun} will only be shown once. Copy it now before closing.
      </p>
    </div>
  );
}

export function LabeledSnippet({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <div className="flex flex-col gap-1">
      <p className="text-[11px] uppercase tracking-wider text-foreground/65">
        {label}
      </p>
      <Snippet
        symbol=""
        size="sm"
        className="overflow-hidden font-mono"
        classNames={{ base: "bg-foreground/[0.05]" }}
      >
        {value}
      </Snippet>
    </div>
  );
}
