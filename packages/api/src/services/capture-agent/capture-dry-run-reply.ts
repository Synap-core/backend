/**
 * The answer of a `validate: true` capture, for BOTH capture doors (MCP
 * `synap_capture`, Hub REST `POST /capture/graph`): one verdict and one list
 * of what the dry run cannot see, over one `dryRunCaptureGraph` result. Each
 * door adds only its own fields (the MCP door: title lint, table report).
 *
 * Its own module, pure: the door tests replace `submit-capture-graph.js`.
 */

import type { dryRunCaptureGraph } from "./submit-capture-graph.js";

type DryRunResult = Awaited<ReturnType<typeof dryRunCaptureGraph>>;

/** What only the real write decides. */
export const CAPTURE_DRY_RUN_NOT_CHECKED = [
  "identity dedup against EXISTING entities: a match links instead of creating, so its properties would not be validated at write time",
  "twins: an item that repeats an open record, or one already waiting in your own proposals, is linked or answered with that one at write time",
  "workspace re-routing of a lens-less graph: slugs and profiles were checked against the lens you sent (pod-wide base layer when none), a routed workspace may accept more",
  "the call's projectId: whether you can see that project",
  "each step's own door, run on approval: a kind's fields, a lifecycle's options, one space per domain, a view's config, a cell's source, an automation's flow, a skill's slug being free, the inside of criteria, outputs and a goal's kpi",
  "a question written inside a document or an entity body: refused at write time for an agent",
  "governance: whether the write auto-applies or is proposed, and whether an agent's person is a member of the space",
] as const;

const NOT_WRITTEN =
  "NOT written — fix every problem below, then re-send without `validate`.";

/**
 * The `invalid` answer when the call itself is wrong (a key nothing reads, a
 * ref to nothing) and the dry run could not start: the same verdict fields,
 * with the sentences in `problems`.
 */
export function captureDryRunRefusal(input: {
  problems: string[];
  entityCount: number;
  relationCount: number;
}) {
  return {
    status: "invalid" as const,
    dryRun: true as const,
    message: NOT_WRITTEN,
    entityCount: input.entityCount,
    relationCount: input.relationCount,
    error: input.problems.join("; "),
    problems: input.problems,
  };
}

export function captureDryRunReply(checked: DryRunResult) {
  const invalidEntities = [
    ...checked.invalidEntities,
    ...checked.unresolvedProfiles.map((u) => ({
      label: u.label,
      profileSlug: u.profileSlug,
      errors: [
        `no profile "${u.profileSlug}" resolves for this lens — discover slugs with synap_list_profiles`,
      ],
    })),
  ];
  const { relationsFailed, planProblems, planSteps, fenceRefusal } = checked;
  const clean =
    relationsFailed.length === 0 &&
    invalidEntities.length === 0 &&
    planProblems.length === 0 &&
    !fenceRefusal;
  return {
    status: clean ? ("valid" as const) : ("invalid" as const),
    dryRun: true as const,
    message: clean
      ? "Validated — NOTHING was written. Re-send the same call without `validate` to write it."
      : NOT_WRITTEN,
    entityCount: checked.entityCount,
    relationCount: checked.relationCount,
    ...(relationsFailed.length ? { relationsFailed } : {}),
    ...(invalidEntities.length ? { invalidEntities } : {}),
    // Every key nothing would apply, every structural / ownership problem, and
    // the steps as they would be filed (a project step's evidence verdict
    // included).
    ...(planProblems.length ? { planProblems } : {}),
    ...(planSteps ? { planSteps } : {}),
    // The key's fence refused the whole graph, as filing would.
    ...(fenceRefusal ? { fenceRefusal } : {}),
    // Advisory, never part of the verdict: these keys WOULD be stored, verbatim
    // and unread. Named so a misspelled key is fixed before it lands.
    ...(checked.unmodeledProperties.length
      ? {
          unmodeledProperties: checked.unmodeledProperties,
          unmodeledHint:
            "These property keys are not modelled by their profile: they would be stored verbatim and nothing reads them. Rename each to its `didYouMean` where one is given, or to a key from `modeledFields`. A `movedTo` key is already stored under that field.",
        }
      : {}),
    // What each kind in the graph DOES model (key, type, options, limits,
    // required, lifecycle), so a limit or an enum is seen before the write.
    modeledFields: checked.modeledFields,
    notChecked: [...CAPTURE_DRY_RUN_NOT_CHECKED],
  };
}
