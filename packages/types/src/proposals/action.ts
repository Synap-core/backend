/**
 * The VERB a proposal row performs — the ONE reading every request builder,
 * receipt writer and renderer shares.
 *
 * WHY THIS EXISTS. A proposal row says its verb in up to three places, and
 * the readers used to pick one and default the rest: `buildRequestFromProposal`
 * read only the envelope's `changeType` and fell back to `"update"`. An
 * auto-approved receipt is written FLAT with a dotted `proposalType`
 * (`entity.create`, `focus_session.create`, `facet.attach`) and no
 * `changeType`, so every receipt — a created entity, a started session, a
 * connected agent — read "Update". Pure.
 *
 * ORDER (first that exists wins):
 *   1. the dotted `proposalType`'s tail — `entity.create` → `create`,
 *      `capability.enable` → `enable`, `entity.transition` → `move`;
 *   2. a bare `proposalType` (the column stores the bare verb: `run`, `create`),
 *      said with the envelope's `changeType` where its own door files it with
 *      another word ({@link SAID_AS}). Any other word there is not believed:
 *      what is shown is what an approval runs, and it runs the row's type;
 *   3. the envelope's `changeType`, when the row has no type;
 *   4. `"update"` — only when the row says nothing at all.
 */

/** Stored verbs renamed to the word the vocabulary speaks. */
const ACTION_ALIASES: Readonly<Record<string, string>> = {
  // A lifecycle move is stored as `transition` (the event), said as "move".
  transition: "move",
};

/**
 * Types whose own door files its request with another word for the change:
 * retiring, merging and declaring are said as changes of the thing. A plan's
 * bare `graph` says what it makes.
 */
const SAID_AS: Readonly<Record<string, string>> = {
  retire: "update",
  merge: "update",
  declare_lifecycle: "update",
  change_lifecycle_options: "update",
  graph: "create",
};

function normalize(verb: string): string {
  const v = verb.trim();
  return ACTION_ALIASES[v] ?? v;
}

/** The verb a proposal row performs (see the file header for the order). */
export function resolveProposalAction(row: {
  proposalType?: string | null;
  /** The stored envelope (`proposals.data`); only `changeType` is read. */
  data?: unknown;
}): string {
  const proposalType =
    typeof row.proposalType === "string" ? row.proposalType.trim() : "";
  const dot = proposalType.lastIndexOf(".");
  if (dot > 0 && dot < proposalType.length - 1) {
    return normalize(proposalType.slice(dot + 1));
  }
  const envelope =
    row.data && typeof row.data === "object"
      ? (row.data as Record<string, unknown>)
      : undefined;
  const stored = envelope?.changeType;
  const said = typeof stored === "string" ? stored.trim() : "";
  if (proposalType)
    return normalize(
      said &&
        Object.hasOwn(SAID_AS, proposalType) &&
        SAID_AS[proposalType] === said
        ? said
        : proposalType
    );
  if (said) return normalize(said);
  return "update";
}
