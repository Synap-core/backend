/**
 * The grant editor's SECTIONS — how the subjects a person can grant are
 * grouped, described and counted. Pure, so any grant editor reads the same
 * sections; today that is the web selector (`@synap-core/grant-selector`).
 *
 * The rows are DERIVED, never hand-listed per surface:
 *  - one row per catalog subject (`GRANT_SUBJECT_CATALOG`, or an editor's own
 *    catalog such as `AGENT_GRANT_CATALOG`);
 *  - for a kind-qualified subject (`entity`), an "every kind" row plus one row
 *    per kind the pod has (`profiles.list`, passed in by the host), carrying
 *    the pod's own name and description for that kind.
 * A subject no group names falls into "Other", so a new catalog subject is
 * never silently missing from the editor.
 *
 * Words: section titles and row descriptions are product COPY (sentences, not
 * domain values), so they live here. Every noun and verb still comes from the
 * vocabulary door, through `grantSubjectLabel` / `grantKindLabel`.
 */

import {
  GRANT_SUBJECT_CATALOG,
  grantActionLabel,
  grantKindLabel,
  grantSubjectLabel,
  isKindQualifiedGrantSubject,
  type GrantAction,
  type GrantSubjectSpec,
} from "./catalog.js";
import { isGranted, isImpliedByAllKinds, type GrantDraft } from "./draft.js";

export interface GrantSubjectGroup {
  readonly id: string;
  readonly label: string;
  readonly subjects: readonly string[];
}

/** The section order and membership. A subject in none of them → "Other". */
export const GRANT_SUBJECT_GROUPS: readonly GrantSubjectGroup[] = [
  // A role a record wears (`facet`) is part of the record: a lead's status
  // lives on its role row, so reading records means reading their roles.
  { id: "records", label: "Records", subjects: ["entity", "facet"] },
  {
    id: "content",
    label: "Content",
    subjects: [
      "document",
      "view",
      "relation",
      "cell",
      "artifact",
      "library",
      "feed",
      // A key's checkbox families sit in a leveled family (access-levels.ts),
      // never Schema: how records link and display is read with the content.
      "relation_def",
      "renderer",
      "share",
    ],
  },
  {
    id: "work",
    label: "Work",
    subjects: [
      "project",
      "track",
      "session",
      "proposal",
      "playbook",
      "automation",
      "channel",
      "notification",
      "inbox",
      "link",
    ],
  },
  // The event log: what happened (observations, commits, builds). Its own
  // group, never under Records: `event` here is not the calendar kind.
  { id: "activity", label: "Activity", subjects: ["event"] },
  // What a machine or an agent needs to work beside the person: the agents,
  // their skills and tools, what is installed, and the person's settings
  // (Access in pod admin P0, 29 Nov 2026). Also an access family.
  {
    id: "agents",
    label: "Agents and tools",
    subjects: [
      "agent",
      "skill",
      "tool",
      "command",
      "installation",
      "source",
      "messaging",
      "role",
      "preference",
    ],
  },
  { id: "schema", label: "Schema", subjects: ["profile", "property_def"] },
];

const OTHER_GROUP = { id: "other", label: "Other" } as const;

/** The label of a kind-qualified subject's "every kind" row (copy). */
export const EVERY_KIND_ROW_LABEL = "Every kind";

/** One line per subject: what granting it reaches. */
export const GRANT_SUBJECT_DESCRIPTIONS: Readonly<Record<string, string>> = {
  entity: "Every kind of record, including kinds added later",
  document: "Pages and the written content attached to records",
  view: "Tables, boards, calendars and other saved views",
  relation: "The links between records",
  project: "Projects and what is filed into them",
  session: "Focus sessions, their outputs and progress",
  proposal: "Changes waiting for review",
  playbook: "Reusable step-by-step processes",
  automation: "Automations that run when something happens",
  channel: "Conversations and their messages",
  event: "What happened: commits, builds, observations",
  profile: "Kinds and roles: the shape of your records",
  property_def: "The fields each kind carries",
  agent: "The AI agents on the pod and how each is set up",
  skill: "Instructions agents load, and how their runs went",
  tool: "Connected services and MCP servers agents can use",
  installation: "What is installed on your computers, and the computers",
  preference: "Your settings, which agents follow to work your way",
  facet: "Roles put on records, and their fields",
  track: "Goals on your projects, and how far each has come",
  artifact: "What agents made and kept for you",
  cell: "Cells placed on pages, and the kinds of cell there are",
  library: "The groups in your Library, and adding links to it",
  feed: "Research feeds an AI keeps up to date",
  link: "How playbooks, tools, skills and sessions connect",
  notification: "Notifications sent to you",
  inbox: "Emails, events and messages that came in, before they are filed",
  command: "Your saved AI commands",
  source: "The sources that send things into the pod, and what they sent",
  messaging: "The messaging accounts you connected",
  relation_def: "The kinds of link records can have",
  renderer: "How each kind is displayed",
  role: "The access roles you saved for keys and agents",
  share: "What you shared, and with whom",
};

/** A kind the host offers as a row (its profile). */
export interface GrantSectionKind {
  readonly slug: string;
  readonly name?: string;
  readonly description?: string | null;
}

export interface GrantSectionRow {
  /** Stable key: `subject` or `subject.kind`. */
  readonly key: string;
  readonly subject: string;
  /** null = unqualified; `*` = every kind; else a kind slug. */
  readonly kind: string | null;
  readonly label: string;
  readonly description: string;
  readonly actions: readonly GrantAction[];
  /** Actions this row grants (implied ones included). */
  readonly granted: readonly GrantAction[];
}

export interface GrantSection {
  readonly id: string;
  readonly label: string;
  readonly rows: readonly GrantSectionRow[];
  /**
   * Rows granting at least one action BEYOND `alwaysAllowed` — what this
   * holder was actually given. An agent reads everything, so counting reads
   * would show every row as granted.
   */
  readonly grantedRows: number;
}

export interface BuildGrantSectionsInput {
  readonly draft: GrantDraft;
  readonly catalog?: readonly GrantSubjectSpec[];
  readonly kinds?: readonly GrantSectionKind[];
  /** Case-insensitive filter on a row's label, description and action words. */
  readonly query?: string;
  /** Actions always granted to this holder (an agent's reads). */
  readonly alwaysAllowed?: readonly GrantAction[];
}

/**
 * The sections an editor renders, in order, empty sections dropped. Counts
 * are taken over the FILTERED rows, so a search shows "how much of what I
 * am looking at is granted".
 */
export function buildGrantSections({
  draft,
  catalog = GRANT_SUBJECT_CATALOG,
  kinds = [],
  query = "",
  alwaysAllowed = [],
}: BuildGrantSectionsInput): GrantSection[] {
  const q = query.trim().toLowerCase();
  const matches = (r: GrantSectionRow) =>
    !q ||
    r.label.toLowerCase().includes(q) ||
    r.description.toLowerCase().includes(q) ||
    r.actions.some((a) => grantActionLabel(a).toLowerCase().includes(q));

  const rowFor = (
    spec: GrantSubjectSpec,
    kind: string | null,
    label: string,
    description: string
  ): GrantSectionRow => ({
    key: kind && kind !== "*" ? `${spec.subject}.${kind}` : spec.subject,
    subject: spec.subject,
    kind,
    label,
    description,
    actions: spec.actions,
    granted: spec.actions.filter(
      (action) =>
        alwaysAllowed.includes(action) ||
        isGranted(draft, { subject: spec.subject, kind, action }) ||
        isImpliedByAllKinds(draft, { subject: spec.subject, kind, action })
    ),
  });

  const rowsOf = (spec: GrantSubjectSpec): GrantSectionRow[] => {
    const own = GRANT_SUBJECT_DESCRIPTIONS[spec.subject] ?? "";
    // Only a KIND is one of the pod's profiles: activity families sit one
    // level deeper (`access-levels.ts`), never as a row per pod kind.
    if (!isKindQualifiedGrantSubject(spec.subject))
      return [rowFor(spec, null, grantSubjectLabel(spec.subject), own)];
    const kindRows = [...kinds]
      .map((k) =>
        rowFor(
          spec,
          k.slug,
          grantKindLabel(k.slug, k.name),
          k.description?.trim() ?? ""
        )
      )
      .sort((a, b) => a.label.localeCompare(b.label));
    return [rowFor(spec, "*", EVERY_KIND_ROW_LABEL, own), ...kindRows];
  };

  const grouped = new Set(GRANT_SUBJECT_GROUPS.flatMap((g) => g.subjects));
  const groups = [
    ...GRANT_SUBJECT_GROUPS,
    {
      ...OTHER_GROUP,
      subjects: catalog.map((s) => s.subject).filter((s) => !grouped.has(s)),
    },
  ];

  return groups
    .map((g) => {
      const rows = g.subjects
        .map((subject) => catalog.find((s) => s.subject === subject))
        .filter((s): s is GrantSubjectSpec => !!s)
        .flatMap(rowsOf)
        .filter(matches);
      return {
        id: g.id,
        label: g.label,
        rows,
        grantedRows: rows.filter((r) =>
          r.granted.some((a) => !alwaysAllowed.includes(a))
        ).length,
      };
    })
    .filter((s) => s.rows.length > 0);
}
