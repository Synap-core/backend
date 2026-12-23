/**
 * An agent's ask to make or edit a personality (`personality/create`,
 * `personality/update`), as the record a reader approves: its instructions as
 * the object's own text (whole on a create, the changes where they happen on
 * an edit: the text a rule or a skill is drawn with), then the fields it sets
 * or changes. Built from the shared reading (`readProposal` →
 * `{ kind: "personality" }`), never from the raw payload. Skills and tools are
 * said by name, never by ref.
 */
import type {
  PersonalityFields,
  PersonalityRequestView,
} from "@synap-core/types/proposals/readings";
import { resolveToolLabel } from "@synap-core/types/vocabulary";
import { knowhowT } from "../../_lib/knowhow/copy";
import {
  personalityParts,
  tierKeyOf,
  type KnowhowSkillSource,
} from "../../_lib/knowhow/knowhow-model";
import { textPairOf } from "./document-layer-model";
import {
  proseChanges,
  type ProposedRecord,
  type RecordField,
  type RecordValue,
} from "./proposal-record-model";

/** Past this many characters a value takes the card's width. */
const LONG = 80;

const text = (s: string | null): RecordValue | null =>
  s ? { kind: "text", text: s, long: s.length > LONG } : null;

const tags = (items: string[]): RecordValue | null =>
  items.length ? { kind: "tags", items } : null;

/**
 * The skills and rules a ref list names. `known` null (still reading, or the
 * read failed): only how many, never the refs.
 */
function named(
  refs: string[],
  known: readonly KnowhowSkillSource[] | null
): { skills: string[]; rules: string[] } {
  const t = knowhowT();
  if (!known) {
    return {
      skills: refs.length
        ? [t("personality.marks.skills", { n: refs.length })]
        : [],
      rules: [],
    };
  }
  const parts = personalityParts({ skills: refs }, known);
  return {
    skills: [
      ...parts.skills.map((p) => p.name),
      ...(parts.unknown.length
        ? [t("personality.unknown", { n: parts.unknown.length })]
        : []),
    ],
    rules: parts.rules.map((p) => p.name),
  };
}

/** Each field a reader sees beside the instructions, as one value per side. */
function values(
  f: PersonalityFields,
  known: readonly KnowhowSkillSource[] | null
) {
  const t = knowhowT();
  const tier = tierKeyOf(f.modelTier);
  const lists = named(f.skills, known);
  return {
    name: text(f.name),
    icon: f.icon ? text(t("personality.iconNew")) : null,
    description: text(f.description),
    skills: tags(lists.skills),
    rules: tags(lists.rules),
    toolEmphasis: tags(
      f.toolEmphasis.map((tool) => resolveToolLabel(tool, "imperative"))
    ),
    modelTier: tier ? text(t(tier)) : null,
  };
}

export function personalityRequestRecord(
  request: PersonalityRequestView,
  known: readonly KnowhowSkillSource[] | null = null
): ProposedRecord {
  const t = knowhowT();
  const { fields: next, before, changed } = request;
  const labels = {
    name: t("create.name"),
    icon: t("personality.icon"),
    description: t("personality.purpose"),
    skills: t("personality.skills"),
    rules: t("personality.rules"),
    toolEmphasis: t("personality.prefers"),
    modelTier: t("personality.thinking"),
  };
  const field = (
    key: string,
    label: string,
    op: RecordField["op"],
    was: RecordValue | null | undefined,
    after: RecordValue | null | undefined
  ): RecordField => ({
    key,
    label,
    op,
    before: was,
    after,
    stale: false,
    wide: [was, after].some(
      (v) => v?.kind === "changes" || (v?.kind === "text" && v.long)
    ),
  });

  const after = values(next, known);
  const prior = before ? values(before, known) : null;
  const rows: RecordField[] = [];
  for (const key of Object.keys(labels) as (keyof typeof labels)[]) {
    // The name is the card's heading on a create; a create has no icon to
    // compare, so its default look is not a fact to approve.
    if (!prior) {
      if (key === "name" || key === "icon" || !after[key]) continue;
      rows.push(field(key, labels[key], "add", undefined, after[key]));
      continue;
    }
    // Rules are the other half of the `skills` list.
    if (!changed.includes(key === "rules" ? "skills" : key)) continue;
    if (key === "icon") {
      // An icon's stored name is not a word: only that it changes.
      rows.push(
        field(
          key,
          labels[key],
          after.icon ? "change" : "remove",
          null,
          after.icon
        )
      );
      continue;
    }
    if (JSON.stringify(prior[key]) === JSON.stringify(after[key])) continue;
    const prose =
      key === "description" &&
      (before!.description?.length ?? 0) + (next.description?.length ?? 0) >
        LONG
        ? proseChanges(before!.description, next.description)
        : null;
    rows.push(
      prose
        ? field(key, labels[key], "change", undefined, prose)
        : field(key, labels[key], "change", prior[key], after[key])
    );
  }

  let body: string | undefined;
  let bodyChange: ProposedRecord["bodyChange"];
  if (!before) {
    if (next.instructions.trim()) body = next.instructions;
  } else if (changed.includes("instructions")) {
    const pair = textPairOf({
      op: "update",
      before: before.instructions,
      after: next.instructions,
    });
    if (pair && "change" in pair) bodyChange = pair.change;
    else if (pair) body = pair.whole;
    else if (!next.instructions.trim()) {
      // Cleared: what it loses, struck.
      rows.unshift(
        field(
          "instructions",
          t("personality.words"),
          "remove",
          text(before.instructions),
          undefined
        )
      );
    }
  }

  return {
    ref: "single",
    title: next.name,
    kind: "personality",
    op: before ? "update" : "create",
    fields: rows,
    ...(body !== undefined ? { body } : {}),
    ...(bodyChange !== undefined ? { bodyChange } : {}),
  };
}
