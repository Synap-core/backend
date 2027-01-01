/**
 * A space update's preview as stored on its proposal (`data.updatePreview`,
 * read by `space-update-preview.ts`) and the card rows drawn from it
 * (`routers/proposals/changes.ts`). Pure: no database, so the review
 * projection imports it without the reader's graph.
 */

import type { ProposalReviewChange } from "@synap-core/types";
import type {
  UpdateFieldLabel,
  UpdateRequirementWait,
} from "@synap-core/types/package-updates";
import {
  humanizeToken,
  resolvePackageFieldLabel,
} from "@synap-core/types/vocabulary";
import type {
  HeldForAdmin,
  TemplateNameChange,
  WorkspaceDefinitionInput,
} from "@synap/database";

/** One template automation the update overwrites on this space. */
export interface ReplacedAutomation {
  name: string;
  /** The parts of the space's copy that differ from the template's now. */
  differs: string[];
  /** Its status, which the update keeps. */
  status: string;
}

export interface SpaceUpdateChanges {
  kindsAdded: string[];
  /** `Field (Kind)`, by the names the template gives them. */
  fieldsAdded: string[];
  /** `kind.field` whose type differs from the template's: left as it is. */
  fieldsLeft: string[];
  viewsAdded: string[];
  linksAdded: string[];
  documentsAdded: string[];
  /**
   * Pages the template ships whose body nobody changed here: brought to the
   * template's, by their titles. Absent on a preview stored before it was read.
   */
  documentsUpdated?: string[];
  automationsAdded: string[];
  automationsReplaced: ReplacedAutomation[];
  /** The space has its own of this name: the template's is not added. */
  automationsTheirs?: string[];
  /** Each runs a playbook that is not the template's: left out. */
  automationsRunTheirs?: string[];
  /** Synap's defaults only: automations nobody changed, brought up to date. */
  automationsUpdated?: string[];
  /** Synap's defaults only. */
  commandsAdded?: string[];
  capabilitiesRemoved: string[];
  playbooksAdded: string[];
  /** Fields the template changed that the update writes. */
  playbooksUpdated: Array<{
    name: string;
    fields: string[];
    /** What it may use from then on, each by its name. */
    toolsAdded?: string[];
  }>;
  /** Fields edited on this space: kept, never overwritten. */
  playbooksKept: Array<{ name: string; fields: string[] }>;
  /** The template's playbooks whose name one here already has: left as it is. */
  playbooksYours?: string[];
  /** Names the template changed. Absent on a preview stored before it was read. */
  names?: TemplateNameChange[];
  /** Removed here, or widening who reaches a type: only a person's own tick. */
  leftForThem?: string[];
  /** Items taken over from another template. */
  itemsMoved?: Array<{
    what: "playbook" | "view";
    name: string;
    from: string;
    /** Why the pod would refuse it: said, never offered. */
    refused?: string;
  }>;
  /** Views the update makes again here: the first cannot be moved. */
  secondCopies?: Array<{ name: string; from: string }>;
  /** Items the template removed, all kept unless the person archives one. */
  itemsRemoved?: Array<{
    what: "playbook" | "view";
    name: string;
    state: "offer" | "edited" | "no-archive";
  }>;
  /** `kind.field` whose list of choices the update changes. */
  choicesChanged?: string[];
  /**
   * Steps that gain a requirement, with the records it makes wait
   * (`requirement-waits.ts`). Absent on a preview stored before it was read.
   */
  requirementsAdded?: UpdateRequirementWait[];
  /** Field names the template changed. Absent on an older preview. */
  labelsChanged?: UpdateFieldLabel[];
  /** Kinds that get their path (the field that says where a record stands). */
  pathsAdded?: Array<{ kind: string; field: string }>;
  /** The rest of what the update writes on the space, one line each. */
  alsoChanged?: string[];
  /** Left out with no choice to make, one line each with why. */
  notAdded?: string[];
  /** What the space opens on after the update: the template's Home, given or offered. */
  home?: string;
  /** The pages the template gives (or drops) for its kinds, one line each. */
  kindPages?: string[];
  /** Tools, skills, rules, loops, cells and actions (`layer-two-lines.ts`). */
  layerTwo?: {
    applied: string[];
    replaced: string[];
    leftOut?: string[];
    kept?: string[];
  };
}

export interface SpaceUpdatePreview {
  /** The version the space holds now. */
  installedVersion: string | null;
  /** The catalog version filed: approval applies it, or is refused. */
  targetVersion: string;
  changes?: SpaceUpdateChanges;
  /** Read for the space's owner: what waits for a pod admin, one line each. */
  forAdmin?: string[];
  /** Why `changes` could not be read. */
  unread?: string;
}

const NAME_NOUN: Record<TemplateNameChange["what"], string> = {
  space: "Space",
  kind: "Kind",
  view: "View",
  playbook: "Playbook",
};

/**
 * What the template itself calls its kinds and fields, for a list a person
 * reads. One it does not name falls to the vocabulary's own reading of a slug.
 */
export function templateWords(definition: WorkspaceDefinitionInput) {
  const kinds = new Map(
    (definition.profiles ?? []).map((p) => [
      p.slug,
      {
        name: p.displayName,
        fields: new Map([
          ...(p.propertyDefs ?? []).map(
            (d) => [d.slug, d.uiHints?.label] as const
          ),
          ...(p.properties ?? []).map((d) => [d.slug, d.label] as const),
        ]),
      },
    ])
  );
  const kind = (slug: string): string =>
    kinds.get(slug)?.name || humanizeToken(slug);
  const property = (profile: string, slug: string): string =>
    kinds.get(profile)?.fields.get(slug) || humanizeToken(slug);
  return {
    kind,
    property,
    field: (f: { profile: string; slug: string }): string =>
      `${property(f.profile, f.slug)} (${kind(f.profile)})`,
  };
}

/** What a pass within one space left for a pod admin, one line each. */
export function heldForAdminLines(
  held: readonly HeldForAdmin[] | undefined,
  definition: WorkspaceDefinitionInput
): string[] {
  const name = templateWords(definition);
  const line = (h: HeldForAdmin): string => {
    switch (h.what) {
      case "kind":
        return `Kind "${name.kind(h.profile)}", which every space can use`;
      case "field":
        return `Field ${name.field({ profile: h.profile, slug: h.slug! })}, on a kind other spaces use`;
      case "value":
        return `${h.line}, a kind other spaces use`;
      case "choices":
        return `Choices of ${name.field({ profile: h.profile, slug: h.slug! })}, a kind other spaces use`;
      case "path":
        return `Path of "${name.kind(h.profile)}", a kind other spaces use`;
      case "link":
        return `Link from "${name.kind(h.profile)}" to "${name.kind(h.slug!)}", which every space reads`;
    }
  };
  return [...new Set((held ?? []).map(line))];
}

const list = (items: string[]): string => items.join(", ");

/** One gained requirement and the records it makes wait, as a card line. */
export function requirementWaitLine(w: UpdateRequirementWait): string {
  const step = `"${w.state}" (${w.kind}) now requires "${w.requirement}"`;
  if (w.unread !== undefined)
    return `${step}: the records that would wait could not be counted (${w.unread})`;
  if (!w.waiting) return `${step}: no record waits on it`;
  const n = w.atLeast ? `more than ${w.waiting}` : String(w.waiting);
  return `${step}: ${n} ${w.waiting === 1 && !w.atLeast ? "record waits" : "records wait"} on it from then on`;
}

/** A playbook's fields, as a person reads them. */
export const fieldList = (fields: string[]): string =>
  list(fields.map(resolvePackageFieldLabel));

/**
 * The card's rows for a stored preview. Read defensively: the stored payload
 * is data, and a preview that is not one reads as no rows (the generic rows
 * then show, as before this preview existed).
 */
export function spaceUpdatePreviewRows(
  raw: unknown
): ProposalReviewChange[] | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const preview = raw as Partial<SpaceUpdatePreview>;
  if (typeof preview.targetVersion !== "string") return null;
  const rows: ProposalReviewChange[] = [
    {
      path: "updatePreview.version",
      label: "Template version",
      operation: "update",
      before: preview.installedVersion ?? undefined,
      after: `${preview.targetVersion} (if the catalog moves before you approve, approving is refused and nothing is applied)`,
      valueType: "string",
    },
  ];
  const row = (path: string, label: string, after: unknown) =>
    rows.push({
      path: `updatePreview.${path}`,
      label,
      operation: "update",
      after,
      valueType: Array.isArray(after) ? "array" : "string",
    });
  const c = preview.changes;
  if (!c) {
    row(
      "unread",
      "What changes on this space",
      `Could not be read (${preview.unread ?? "no reason recorded"}). Approving applies the template as the catalog holds it.`
    );
    return rows;
  }
  const added: Array<[string, string, string[]]> = [
    ["kindsAdded", "Kinds added", c.kindsAdded],
    ["fieldsAdded", "Fields added", c.fieldsAdded],
    ["viewsAdded", "Views added", c.viewsAdded],
    ["linksAdded", "Links added", c.linksAdded],
    ["documentsAdded", "Documents added", c.documentsAdded],
    [
      "documentsUpdated",
      "Pages updated (nobody changed them here)",
      c.documentsUpdated ?? [],
    ],
    ["automationsAdded", "Automations added", c.automationsAdded],
    ["playbooksAdded", "Playbooks added", c.playbooksAdded],
    ["commandsAdded", "Commands added", c.commandsAdded ?? []],
    [
      "automationsUpdated",
      "Automations updated (nobody changed them here)",
      c.automationsUpdated ?? [],
    ],
  ];
  let changed = false;
  const names = c.names ?? [];
  const nameLine = (n: TemplateNameChange) =>
    `${NAME_NOUN[n.what]} "${n.from}" becomes "${n.to}"`;
  const renamed = names.filter((n) => n.outcome === "offered");
  if (renamed.length > 0) {
    changed = true;
    row(
      "names",
      "Names the template changed (a person takes each on the update's page)",
      renamed.map(nameLine)
    );
  }
  const keptNames = names.filter((n) => n.outcome !== "offered");
  if (keptNames.length > 0) {
    changed = true;
    row(
      "namesKept",
      "Names kept",
      keptNames.map((n) =>
        n.outcome === "taken"
          ? `${NAME_NOUN[n.what]} "${n.from}": "${n.to}" is already used here`
          : `${NAME_NOUN[n.what]} "${n.from}": you chose this name (the template says "${n.to}")`
      )
    );
  }
  if (c.leftForThem?.length) {
    changed = true;
    row(
      "leftForThem",
      "Not brought by this update (a person takes each on the update's page)",
      c.leftForThem
    );
  }
  for (const [path, label, items] of added) {
    if (items.length === 0) continue;
    changed = true;
    row(path, label, items);
  }
  const item = (i: { what: "playbook" | "view"; name: string }) =>
    `${NAME_NOUN[i.what]} "${i.name}"`;
  const some = (path: string, label: string, lines: string[]) => {
    if (lines.length === 0) return;
    changed = true;
    row(path, label, lines);
  };
  some(
    "itemsMoved",
    "Now part of this template (a person brings each over on the update's page)",
    (c.itemsMoved ?? [])
      .filter((m) => !m.refused)
      .map((m) => `${item(m)}, from ${m.from}`)
  );
  some(
    "itemsRefused",
    "Now part of this template, but cannot come here",
    (c.itemsMoved ?? []).flatMap((m) =>
      m.refused ? [`${item(m)}, from ${m.from}: ${m.refused}`] : []
    )
  );
  some(
    "secondCopies",
    "A second copy will be added here",
    (c.secondCopies ?? []).map(
      (d) =>
        `View "${d.name}": the one in ${d.from} does not say who made it, so it stays there`
    )
  );
  some(
    "itemsArchivable",
    "No longer in the template (a person may archive each on the update's page)",
    (c.itemsRemoved ?? []).filter((i) => i.state === "offer").map(item)
  );
  some(
    "itemsRemoved",
    "No longer in the template (kept, and no longer updated)",
    (c.itemsRemoved ?? [])
      .filter((i) => i.state !== "offer")
      .map((i) => `${item(i)}${i.state === "edited" ? ": you changed it" : ""}`)
  );
  if (c.pathsAdded?.length) {
    changed = true;
    row(
      "pathsAdded",
      "Kinds that get a path",
      c.pathsAdded.map((p) => `${p.kind} (${p.field})`)
    );
  }
  if (c.choicesChanged?.length) {
    changed = true;
    row(
      "choicesChanged",
      "Lists of choices updated (yours are kept, labels follow the template)",
      c.choicesChanged
    );
  }
  if (c.requirementsAdded?.length) {
    changed = true;
    row(
      "requirementsAdded",
      "Steps that now require something (no record is edited)",
      c.requirementsAdded.map(requirementWaitLine)
    );
  }
  some(
    "labelsChanged",
    "Field names updated from the template",
    (c.labelsChanged ?? [])
      .filter((l) => l.outcome === "follows")
      .map((l) => `"${l.from}" (${l.kind}) becomes "${l.to}"`)
  );
  some(
    "labelsKept",
    "Field names kept (you named them)",
    (c.labelsChanged ?? [])
      .filter((l) => l.outcome === "kept")
      .map((l) => `"${l.from}" (${l.kind}): the template now says "${l.to}"`)
  );
  if (c.alsoChanged?.length) {
    changed = true;
    row("alsoChanged", "Also added or changed", c.alsoChanged);
  }
  if (c.home) {
    changed = true;
    row("home", "Home", c.home);
  }
  if (c.kindPages?.length) {
    changed = true;
    row("kindPages", "Pages of its kinds", c.kindPages);
  }
  if (c.notAdded?.length) {
    changed = true;
    row("notAdded", "Not added", c.notAdded);
  }
  if (c.layerTwo?.applied.length) {
    changed = true;
    row("layerTwo", "Also set up from the template", c.layerTwo.applied);
  }
  if (c.layerTwo?.replaced.length) {
    changed = true;
    row(
      "layerTwoReplaced",
      "Replaced by the template's copy (this space's differs)",
      c.layerTwo.replaced
    );
  }
  if (c.layerTwo?.leftOut?.length) {
    changed = true;
    row("layerTwoLeftOut", "Left out", c.layerTwo.leftOut);
  }
  if (c.layerTwo?.kept?.length) {
    changed = true;
    row(
      "layerTwoKept",
      "Already installed, left as they are (a new version has its own update)",
      c.layerTwo.kept
    );
  }
  if (c.fieldsLeft.length > 0) {
    changed = true;
    row(
      "fieldsLeft",
      "Fields left as they are (their type differs from the template's)",
      c.fieldsLeft
    );
  }
  if (c.automationsTheirs?.length) {
    changed = true;
    row(
      "automationsTheirs",
      "Automations not added: you already have one of this name",
      c.automationsTheirs
    );
  }
  if (c.automationsRunTheirs?.length) {
    changed = true;
    row(
      "automationsRunTheirs",
      "Automations left out: each runs a playbook you made yourself",
      c.automationsRunTheirs
    );
  }
  if (c.automationsReplaced.length > 0) {
    changed = true;
    row(
      "automationsReplaced",
      "Automations replaced by the template's copy",
      c.automationsReplaced.map((a) => {
        const status = `; it stays ${a.status}`;
        return a.differs.length > 0
          ? `${a.name}: this space's copy differs from the template (${list(a.differs)}) and is overwritten${status}`
          : `${a.name}: same as the template${status}`;
      })
    );
  }
  if (c.capabilitiesRemoved.length > 0) {
    changed = true;
    row(
      "capabilitiesRemoved",
      "Space capabilities removed",
      c.capabilitiesRemoved
    );
  }
  if (c.playbooksUpdated.length > 0) {
    changed = true;
    row(
      "playbooksUpdated",
      "Playbooks updated from the template",
      c.playbooksUpdated.map((p) => {
        const line = `${p.name} (${fieldList(p.fields)})`;
        return p.toolsAdded?.length
          ? `${line}. It may also use: ${list(p.toolsAdded)}`
          : line;
      })
    );
  }
  if (c.playbooksKept.length > 0) {
    changed = true;
    row(
      "playbooksKept",
      "Playbook edits kept",
      c.playbooksKept.map((p) => `${p.name} (${fieldList(p.fields)})`)
    );
  }
  if (c.playbooksYours?.length) {
    changed = true;
    row(
      "playbooksYours",
      "Playbooks not added: you already have one of this name",
      c.playbooksYours
    );
  }
  if (!changed)
    row(
      "nothing",
      "What changes on this space",
      "Nothing: this space already matches the template"
    );
  row(
    "records",
    "Existing records",
    c.requirementsAdded?.length
      ? "None edited or deleted. Some may wait on what a step now requires (listed above)"
      : "None changed: no existing record is edited or deleted"
  );
  return rows;
}
