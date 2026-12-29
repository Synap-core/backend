/**
 * An install request (`capability.install`) as a person decides it: what it
 * is and where it applies, in words, instead of the raw keys the pod files
 * ("Slug finance", "Install Reach pod"). The title already names the package.
 *
 * Only keys known to be plumbing leave the card, and the raw request keeps
 * them under Details. Anything else the pod sends (what it replaces, its
 * risks, a key added later) stays a row, so nothing new is approved unseen.
 *
 * The personalities a template adds pod-wide are said one row each, with
 * their FULL words (founder, 26 Dec 2026, option A: "One card showing each
 * personality's full words"): an approval writes only what this card showed.
 */

import {
  resolveTemplateNoun,
  resolveWholeCompanyLabel,
} from "@synap-core/types/vocabulary";
import { proposalPageT } from "./copy";
import type { ProposedRecord, RecordField } from "./proposal-record-model";

/** Said by the title or by the two rows below; whole under Details. */
const RAW_KEYS: ReadonlySet<string> = new Set([
  "slug",
  "kind",
  "version",
  "source",
  "listingSha256",
  "installReach",
  "name",
  "targetName",
  "addsTo",
  "suite",
]);

const row = (
  key: string,
  label: string,
  text: string,
  long = false
): RecordField => ({
  key,
  label,
  op: "add",
  before: undefined,
  after: { kind: "text", text, long },
  stale: false,
  wide: long,
});

/** The personalities the request carries, as the pod filed them. */
function personalitiesOf(
  value: unknown
): { slug: string; name: string; instructions: string }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((p) => {
    const item =
      p && typeof p === "object" ? (p as Record<string, unknown>) : {};
    return typeof item.slug === "string" && typeof item.name === "string"
      ? [
          {
            slug: item.slug,
            name: item.name,
            instructions:
              typeof item.instructions === "string" ? item.instructions : "",
          },
        ]
      : [];
  });
}

export function installRequestRecord(
  record: ProposedRecord,
  request: {
    data: unknown;
    /** The space the request names; none = it can only reach the pod. */
    workspaceId: string | null;
    spaceName: string | null;
  }
): ProposedRecord {
  const data =
    request.data && typeof request.data === "object"
      ? (request.data as Record<string, unknown>)
      : {};
  const t = proposalPageT();
  const template = data.kind === "template";
  const said: RecordField[] = [];
  // An add-on joins its base and a suite makes no space: the title says so.
  if (template && !data.addsTo && data.suite !== true)
    said.push(
      row("install.what", t("install.what"), resolveTemplateNoun("space"))
    );
  // As the install rung reads it (`installProposalScope`): a template, and
  // anything that names no space, reaches the pod. A reach the request does
  // not say, or a space this reader may not see named, is left out.
  const where =
    template || data.installReach === "pod" || !request.workspaceId
      ? resolveWholeCompanyLabel()
      : data.installReach === "space"
        ? request.spaceName
        : null;
  if (where) said.push(row("install.where", t("install.appliesTo"), where));
  // Each personality it adds, its words whole (never a count or a summary).
  for (const p of personalitiesOf(data.personalities))
    said.push(
      row(
        `install.personality.${p.slug}`,
        t("install.personality", { name: p.name }),
        p.instructions,
        true
      )
    );

  const kept = record.fields.filter(
    (f) => !RAW_KEYS.has(f.key) && f.key.split(".")[0] !== "personalities"
  );
  const description = kept.filter((f) => f.key === "description");
  const rest = kept.filter((f) => f.key !== "description");
  const fields = [...description, ...said, ...rest];
  // Nothing in words: the raw rows are still better than an empty card.
  return fields.length > 0 ? { ...record, op: "create", fields } : record;
}
