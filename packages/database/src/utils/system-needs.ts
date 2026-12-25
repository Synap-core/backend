/**
 * What Synap's own code NEEDS on a built-in type, listed ONCE and read from the
 * code (every state and field a service writes or tests on a built-in type).
 * A start puts a needed field or state back when it is missing; the normal
 * doors refuse to delete or re-key one (a label, a colour, the order stay the
 * person's). Anything not listed here is the person's to change.
 *
 * Kept free of imports so a guard can read it without loading the database.
 * The guard (`api/src/__tripwires__/system-needs-cover-services.test.ts`)
 * fails when a service writes a state or a field that is not on this list.
 */

/** Per built-in type: its lifecycle field and the state keys code relies on. */
export const NEEDED_SYSTEM_STATES: Readonly<
  Record<string, { field: string; keys: readonly string[] }>
> = {
  // decision-from-answer.ts (accepted | rejected | proposed), decision-timeout.ts
  // (accepted), cited-answer.ts (proposed), decision-ask-reactor.ts (proposed),
  // file-answer-decision.ts (rejected); `superseded` is the DecisionStatus
  // vocabulary the answer door types against.
  decision: {
    field: "decisionStatus",
    keys: ["proposed", "accepted", "superseded", "rejected"],
  },
  // propose-app-from-playbook.ts writes `live`; `draft` is the state it is born in.
  app: { field: "appStatus", keys: ["draft", "live"] },
  // The agent skills (work-flow.md) move a question open -> exploring -> answered
  // and a research ongoing -> concluded.
  question: {
    field: "questionStatus",
    keys: ["open", "exploring", "answered"],
  },
  research: { field: "researchStatus", keys: ["ongoing", "concluded"] },
};

/**
 * Fields a service WRITES or reads on a built-in type. NOT fields that must
 * exist: a value written to a field the type does not link is stored all the
 * same (an unmodeled property is advisory, never refused) and read back from
 * the record, so a person may take such a field off the type. Only the title,
 * the url of a link kind, the lifecycle field and a field the seed marks
 * required must exist (`neededSystemFields`). This list is what the guard
 * (`api/src/__tripwires__/system-needs-cover-services.test.ts`) checks the
 * decision answer services against, so a field a service starts to write is
 * seen in review.
 */
export const WRITTEN_SYSTEM_FIELDS_BY_CODE: Readonly<
  Record<string, readonly string[]>
> = {
  decision: [
    "summary",
    "decidedAt",
    "decisionOptions",
    "sourceSessionId",
    "rationale",
    "alternatives",
    "chosenOption",
    "recommendedOption",
    "followedRecommendation",
    "askedByAgent",
    "answeredVia",
    "relayedBy",
    "relayQuote",
    // The timeout reactor (decision-timeout.ts) reads these.
    "answerBy",
    "defaultOption",
    "projectId",
  ],
};

/**
 * Choices (options of a select) on a built-in type's field that code writes:
 * keyed `<kind>.<field>`. Kept when missing (their label stays free). The
 * app record's own values (`app-record.ts`) are named by the playbook app
 * bundle (`propose-app-from-playbook.ts`) and `made-on-pod.ts`.
 */
export const NEEDED_SYSTEM_CHOICES: Readonly<
  Record<string, readonly string[]>
> = {
  "app.appType": ["private-app"],
  "app.madeBy": ["playbook"],
  // The entity door normalises every write to one of these three
  // (`knowledge-contract.ts`; `insight` is aliased to `fact`), so an old pod
  // whose list is still insight/caution must hold them or its writes are refused.
  "knowledge.knowledgeForm": ["fact", "caution", "convention"],
};

export const neededSystemChoiceKeys = (
  profileSlug: string,
  field: string
): readonly string[] => NEEDED_SYSTEM_CHOICES[`${profileSlug}.${field}`] ?? [];

/** The state keys code needs on `field` of `profileSlug` (empty when none). */
export function neededSystemStateKeys(
  profileSlug: string,
  field: string
): readonly string[] {
  const n = NEEDED_SYSTEM_STATES[profileSlug];
  return n && n.field === field ? n.keys : [];
}

/**
 * The needed state keys a proposed list of options would lose, across the
 * kinds that carry the field: the lifecycle door refuses a list that drops or
 * re-keys one (a label, colour or place change keeps the key).
 */
export function lostNeededStates(
  profileSlugs: readonly string[],
  field: string,
  keptKeys: ReadonlySet<string>
): string[] {
  return [
    ...new Set(
      profileSlugs.flatMap((slug) =>
        neededSystemStateKeys(slug, field).filter((k) => !keptKeys.has(k))
      )
    ),
  ];
}

/**
 * `ui_hints` keys on a built-in lifecycle field's def (server-owned, carried
 * through a settings save).
 *   - `systemStatesGiven`: what Synap gave each state part, `{"state.part":
 *     value}`, written when the field is created and after every start. It is
 *     the proof a part was never touched: equal to it, Synap's change arrives;
 *     different, the person's stays. A field with no record (an older pod) is
 *     "not known": every difference stays.
 *   - `systemStatesLogged`: the differences the start's log last named, so it
 *     speaks again only when that set changes.
 */
export const SYSTEM_STATES_GIVEN_KEY = "systemStatesGiven";
export const SYSTEM_STATES_LOGGED_KEY = "systemStatesLogged";
