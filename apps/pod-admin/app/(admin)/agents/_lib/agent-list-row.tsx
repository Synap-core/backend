"use client";

/**
 * One agent on the Agents list (variant A, founder 10–11 Dec 2026), drawn
 * by the console's one row (`ResourceRow`): its mark and name, where it
 * runs when that is a computer, then who it works for (an avatar and a
 * name, a door to People), its role (a door to Permissions) and its state.
 *
 * The state marks the exception, not the default (polish rule 1): a healthy
 * agent is a dot and when it was last seen; a word only for Needs your OK
 * (a door to where it is decided), Paused and Not connected. Each agent
 * wears its one mark (`AgentMark`): a person's Synap AI the AI tile.
 */

import Link from "next/link";
import type { ReactNode } from "react";
import { formatRelative } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { toneFillClass, toneTextClass } from "../../../_lib/tone";
import { AgentMark, PersonAvatar } from "../../../_lib/object/provenance-chips";
import { ResourceRow } from "../../components/resource-row";
import type { AgentListMark } from "./agent-roster";
import {
  PersonalityChip,
  type PersonalityLike,
} from "../../../_lib/object/views/agent-tabs";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

/**
 * Who an agent works for, as the row draws it: the person's avatar always
 * reads their NAME's initials; `label` is what is written beside it ("You"
 * for the viewer), never what the avatar is drawn from.
 */
export type AgentOwnerFace =
  | { kind: "pod" }
  | { kind: "person"; name: string; label?: string; href: string | null }
  | null;

export function AgentListRow({
  name,
  personality = null,
  sub,
  owner,
  role,
  mark,
  markHref,
  synapAi = false,
  onSelect,
}: {
  name: string;
  /** Its default personality, only when it has one (a door to Know-how). */
  personality?: PersonalityLike | null;
  /** Where it runs, when that says something (its computer's name). */
  sub?: string | null;
  owner: AgentOwnerFace;
  /** Its role chip (a door to Permissions); null draws nothing. */
  role: ReactNode;
  mark: AgentListMark;
  /** Where its exception is acted on (Needs your OK opens Review). */
  markHref?: string | null;
  /** A person's Synap AI: the AI tile. */
  synapAi?: boolean;
  onSelect: () => void;
}) {
  return (
    <ResourceRow
      leading={<AgentMark name={name} size="sm" ai={synapAi} />}
      primary={name}
      secondary={
        personality || sub ? (
          <span className="inline-flex min-w-0 items-center gap-2">
            {personality && <PersonalityChip p={personality} />}
            {sub && <span className="truncate">{sub}</span>}
          </span>
        ) : undefined
      }
      onSelect={onSelect}
      wrap
      actions={
        <span className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1">
          <OwnerFace owner={owner} />
          {role}
          <AgentStateMark mark={mark} href={markHref ?? null} />
        </span>
      }
    />
  );
}

/** "AN You": an avatar and a label (a door to People), or "The pod". */
export function OwnerFace({ owner }: { owner: AgentOwnerFace }) {
  const t = useT(CATALOGS);
  if (!owner) return null;
  if (owner.kind === "pod")
    return (
      <span className="text-[12px] text-foreground/65">{t("owner.pod")}</span>
    );
  const face = (
    <span className="inline-flex items-center gap-1.5 text-[12px] text-foreground/80">
      <PersonAvatar name={owner.name} />
      {owner.label ?? owner.name}
    </span>
  );
  return owner.href ? (
    <Link
      href={owner.href}
      aria-label={t("owner.open", { owner: owner.label ?? owner.name })}
      className="rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      {face}
    </Link>
  ) : (
    face
  );
}

/**
 * The state as a mark: a dot in its tone, then the exception's word in its
 * ink, or the time it was last seen, quiet. Needs your OK is a door.
 */
export function AgentStateMark({
  mark,
  href = null,
}: {
  mark: AgentListMark;
  href?: string | null;
}) {
  // With a word the word names it; a bare dot carries its name (rule §10).
  const dot = mark.word ? (
    <span
      aria-hidden
      className={`h-2 w-2 shrink-0 rounded-full ${toneFillClass(mark.tone)}`}
    />
  ) : (
    <span
      role="img"
      aria-label={mark.label}
      title={mark.label}
      className={`h-2 w-2 shrink-0 rounded-full ${toneFillClass(mark.tone)}`}
    />
  );
  const body = mark.word ? (
    <span
      className={`inline-flex items-center gap-1.5 text-[12px] font-medium ${toneTextClass(mark.tone)}`}
    >
      {dot}
      {mark.word}
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 text-[12px] tabular text-foreground/60">
      {dot}
      {mark.seenAt ? formatRelative(mark.seenAt) : null}
    </span>
  );
  return href ? (
    <Link
      href={href}
      className="rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      {body}
    </Link>
  ) : (
    body
  );
}
