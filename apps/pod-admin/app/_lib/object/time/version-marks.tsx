"use client";

/**
 * The marks a document's versions are drawn with, and the words that name
 * them: a numbered pill with a flag (a release), a small circle holding who
 * saved it (a draft), a pulsing ring (a change waiting on the person). The
 * history in the drawer (`version-history.tsx`) draws these, so one mark means one thing.
 * The names are the feed's too (`time-feed-row.tsx`).
 */

import type { ReactNode } from "react";
import { Button } from "@heroui/react";
import {
  ArrowRight,
  Flag,
  History,
  RotateCw,
  Sparkles,
  User,
  type LucideIcon,
} from "lucide-react";
import type { TFunction } from "@synap-core/types/i18n";
import type { en } from "./copy";
import type { TimeActor } from "./time-panel-model";
import type { VersionsModel } from "./versions-model";

type T = TFunction<typeof en>;

/** The mark of who acted: a spark, a person, the pod's checkpoint. */
export const ACTOR_ICON: Record<TimeActor["kind"], LucideIcon> = {
  agent: Sparkles,
  person: User,
  pod: History,
};

export function actorName(
  actor: TimeActor,
  t: T,
  /** After "by": "you", never "You", inside a sentence. */
  place: "subject" | "object" = "subject"
): string {
  if (actor.you) return t(place === "object" ? "actor.youObject" : "actor.you");
  if (actor.name) return actor.name;
  if (actor.kind === "agent") return t("actor.agent");
  if (actor.kind === "pod") return t("actor.pod");
  return t("actor.person");
}

export function releaseTitle(
  r: { number: number; label: string | null },
  t: T
): string {
  return r.label
    ? t("versions.release.label", { n: r.number, label: r.label })
    : t("versions.release", { n: r.number });
}

/** The circle or dot itself; the version being read wears a ring. */
function dotClass(size: string, current: boolean): string {
  return `relative inline-flex shrink-0 items-center justify-center rounded-full border ${size} ${
    current ? "ring-2 ring-primary ring-offset-1 ring-offset-background" : ""
  }`;
}

/** A release: its number, flagged. */
export function ReleaseGlyph({
  current = false,
  children,
}: {
  current?: boolean;
  children: ReactNode;
}) {
  return (
    <span
      className={`${dotClass("h-6 min-w-6 px-1", current)} border-foreground/50 type-label font-medium text-foreground`}
    >
      {children}
      <Flag
        aria-hidden
        className="absolute -right-1 -top-1.5 h-3 w-3 fill-current rq-ink"
      />
    </span>
  );
}

/** A draft: who saved it, in a small circle. */
export function DraftGlyph({
  kind,
  current = false,
}: {
  kind: TimeActor["kind"];
  current?: boolean;
}) {
  const Icon = ACTOR_ICON[kind];
  return (
    <span
      className={`${dotClass("h-4 w-4", current)} border-foreground/30 text-foreground/65`}
    >
      {kind === "agent" ? (
        // The one place AI yellow shows here: a small dot, agent-made only.
        <span
          aria-hidden
          className="h-2 w-2 rounded-full bg-[var(--synap-ai)]"
        />
      ) : (
        <Icon aria-hidden className="h-2.5 w-2.5" />
      )}
    </span>
  );
}

/** A newer release exists than the version read: a ring pointing on to it. */
export function NewerGlyph() {
  return (
    <span
      className={`${dotClass("h-4 w-4", false)} border-primary/60 text-primary`}
    >
      <ArrowRight aria-hidden className="h-2.5 w-2.5" />
    </span>
  );
}

/** A change waiting on the person: a ring that pulses (still when asked to). */
export function WaitingGlyph() {
  return (
    <span className="relative inline-flex shrink-0">
      <span
        aria-hidden
        className="absolute inset-0 rounded-full border border-primary/60 motion-safe:animate-ping"
      />
      <span aria-hidden className="rq-mark rq-mark-now" />
    </span>
  );
}

/** A read of the versions went wrong: said, with Try again. */
export function VersionsNotice({
  part,
  text,
  retry,
  t,
}: {
  part: "failed" | "stale";
  text: string;
  retry: VersionsModel["retry"];
  t: T;
}) {
  return (
    <div
      data-versions-part={part}
      role={part === "failed" ? "alert" : "status"}
      className="flex flex-wrap items-center gap-2 type-meta text-status-stale"
    >
      <span>{text}</span>
      {retry && (
        <Button
          size="sm"
          variant="light"
          radius="full"
          startContent={<RotateCw aria-hidden className="h-3.5 w-3.5" />}
          onPress={retry}
        >
          {t("retry")}
        </Button>
      )}
    </div>
  );
}
