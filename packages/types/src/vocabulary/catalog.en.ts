/**
 * The vocabulary's ENGLISH catalog: the source and the type of every other
 * locale's (`catalog.fr.ts`), per `@synap-core/types/i18n`.
 *
 * Two halves:
 * - the WORDS, derived from the curated tables this folder already keeps
 *   (`OBJECT_KINDS` + `OBJECT_NOUNS`, `ACTION_VERBS`, `STATUS_LABELS`,
 *   `NEEDS_YOU_ITEM_NOUNS`), so English has ONE home and each row's rationale
 *   stays beside it. Keys are today's tokens: `kind.<slug>.one|other`,
 *   `action.<token>.imperative|past|progressive|present`, `status.<token>`,
 *   `needsYou.count.<kind>`, `runner.<state>`, `waitKind.<kind>`,
 *   `stepRunner.<kind>`, `stepField.<field>`, `deviceStatus.<status>`, `need.<slug>`,
 *   `intent.<slug>`, `agentWake.state.<state>`, `agentWake.refusal.<why>`, `agentWake.fix.<why>`, `agentRunsOn.<value>`, `importStatus.<token>`. A row added to a table is a key of this
 *   catalog, and `Catalog<VocabularyEn>` then refuses every translation
 *   without it;
 * - the SENTENCES the door used to splice by hand (titles, button labels,
 *   "Private …", "Handed to …"), written here as messages. A sentence that
 *   names a kind reads the noun bundle (`obj`, `Obj`, `objs`, `objG`, `objV`)
 *   so a translation can agree with it.
 *
 * English output is byte-identical to the tables' (`vocabulary.test.ts`).
 * Pure: the tables are passed in by `index.ts`, so this module imports no
 * value from the folder it serves (no import cycle).
 */
import type { ActionVerb } from "./index.js";
import type {
  ActionVerbRows,
  NeedsYouItemNounRows,
  ObjectNounRows,
  RunnerStateLabelRows,
  StatusLabelRows,
  WaitKindLabelRows,
  StepRunnerKindLabelRows,
  StepFieldLabelRows,
  DeviceStatusLabelRows,
  CalendarPeriodLabelRows,
  NeedLabelRows,
  IntentLabelRows,
  AgentWakeStateLabelRows,
  AgentWakeRefusalLabelRows,
  AgentWakeRefusalFixRows,
  AgentRunsOnLabelRows,
  ImportStatusLabelRows,
} from "./index.js";
import type { ObjectKindRows } from "./object-kinds.js";
import type {
  ToolLabelMood,
  TOOL_LABEL_ROWS,
  TOOL_VERB_ROWS,
} from "./tool-label-rows.js";

/** Every slug the noun catalog holds: the registry's kinds and the backend-only nouns. */
export type NounSlug = (keyof ObjectKindRows | keyof ObjectNounRows) & string;

type NounKey = `kind.${NounSlug}.${"one" | "other"}`;

type ActionKey = {
  [K in keyof ActionVerbRows & string]:
    | `action.${K}.imperative`
    | `action.${K}.past`
    | (ActionVerbRows[K] extends { progressive: string }
        ? `action.${K}.progressive`
        : never)
    | (ActionVerbRows[K] extends { present: string }
        ? `action.${K}.present`
        : never);
}[keyof ActionVerbRows & string];

type StatusKey = `status.${keyof StatusLabelRows & string}`;

type NeedsYouCountKey = `needsYou.count.${keyof NeedsYouItemNounRows & string}`;

type RunnerStateKey = `runner.${keyof RunnerStateLabelRows & string}`;

type WaitKindKey = `waitKind.${keyof WaitKindLabelRows & string}`;
type StepRunnerKey = `stepRunner.${keyof StepRunnerKindLabelRows & string}`;
type StepFieldKey = `stepField.${keyof StepFieldLabelRows & string}`;
type DeviceStatusKey = `deviceStatus.${keyof DeviceStatusLabelRows & string}`;
type CalendarPeriodKey =
  `calendarPeriod.${keyof CalendarPeriodLabelRows & string}`;
type NeedKey = `need.${keyof NeedLabelRows & string}`;
type IntentKey = `intent.${keyof IntentLabelRows & string}`;
type AgentWakeRefusalKey =
  | `agentWake.state.${keyof AgentWakeStateLabelRows & string}`
  | `agentWake.refusal.${keyof AgentWakeRefusalLabelRows & string}`
  | `agentWake.fix.${keyof AgentWakeRefusalFixRows & string}`;
type AgentRunsOnKey = `agentRunsOn.${keyof AgentRunsOnLabelRows & string}`;
type ImportStatusKey = `importStatus.${keyof ImportStatusLabelRows & string}`;

/** A tool's whole-name words, per mood: `toolLabel.<tool>.<mood>`. */
type ToolLabelKey =
  `toolLabel.${keyof typeof TOOL_LABEL_ROWS & string}.${ToolLabelMood}`;
/** A tool verb's phrase over a kind's noun bundle: `toolVerb.<verb>.<mood>`. */
type ToolVerbKey =
  `toolVerb.${keyof typeof TOOL_VERB_ROWS & string}.${ToolLabelMood}`;

/**
 * The door's sentences. Each English text reproduces what the door returned
 * before it had a catalog, exactly; the comment on a group names its door.
 */
export const vocabularySentencesEn = {
  // `buildObjectActionTitle`. A title is "<verb> <Noun>", a preposition
  // between them when the verb names the part it acts within
  // (`ACTION_OBJECT_PREPOSITIONS`), and the object's name quoted after it.
  // Keyed by mood because only English can say both moods in one order.
  // With no verb, the title names the request itself (founder G1, 30 Oct):
  // "Request" is also a verb, so the noun is set apart by a colon.
  "vocabulary.title.fallbackVerb": "Request",
  "vocabulary.title.noVerb": "Request: {Obj}",
  "vocabulary.title.noVerb.named": 'Request: {Obj} "{name}"',
  "vocabulary.title.lead": "{verb}: {name}",
  // A name that alone does not say what it is ("Goal: Train twice a week").
  "vocabulary.nameWithKind": "{Obj}: {name}",
  // A capability asked for one of the person's computers
  // (`buildInstallationTitle`): what, and on which computer.
  "vocabulary.title.onComputer": '{verb} "{name}" on {computer}',
  "vocabulary.title.fromComputer": '{verb} "{name}" from {computer}',
  "vocabulary.title.addAndInstallOn":
    'Add "{name}" from the marketplace and install it on {computer}',
  "vocabulary.title.verbOnly.named": '{verb} "{name}"',
  "vocabulary.title.imperative": "{verb} {Obj}",
  "vocabulary.title.imperative.named": '{verb} {Obj} "{name}"',
  "vocabulary.title.imperative.in": "{verb} in {Obj}",
  "vocabulary.title.imperative.in.named": '{verb} in {Obj} "{name}"',
  "vocabulary.title.imperative.of": "{verb} of {Obj}",
  "vocabulary.title.imperative.of.named": '{verb} of {Obj} "{name}"',
  "vocabulary.title.imperative.for": "{verb} for {Obj}",
  "vocabulary.title.imperative.for.named": '{verb} for {Obj} "{name}"',
  "vocabulary.title.past": "{verb} {Obj}",
  "vocabulary.title.past.named": '{verb} {Obj} "{name}"',
  "vocabulary.title.past.in": "{verb} in {Obj}",
  "vocabulary.title.past.in.named": '{verb} in {Obj} "{name}"',
  "vocabulary.title.past.of": "{verb} of {Obj}",
  "vocabulary.title.past.of.named": '{verb} of {Obj} "{name}"',
  "vocabulary.title.past.for": "{verb} for {Obj}",
  "vocabulary.title.past.for.named": '{verb} for {Obj} "{name}"',
  // `buildActionLabel`: a button's words, the noun mid-sentence.
  "vocabulary.button.imperative": "{verb} {obj}",
  "vocabulary.button.imperative.in": "{verb} in {obj}",
  "vocabulary.button.imperative.of": "{verb} of {obj}",
  "vocabulary.button.imperative.for": "{verb} for {obj}",
  "vocabulary.button.past": "{verb} {obj}",
  "vocabulary.button.past.in": "{verb} in {obj}",
  "vocabulary.button.past.of": "{verb} of {obj}",
  "vocabulary.button.past.for": "{verb} for {obj}",
  // `resolveTrackMoveLabel`: a goal's plain move names where it goes.
  "vocabulary.track.moveTo": "Move to {status}",
  // `resolvePrivateObjectLabel`: an object the viewer may not read.
  "vocabulary.private": "Private {obj}",
  "vocabulary.private.unnamed": "Private item",
  // `resolveMembersDecideLabel`: who may decide a proposal the viewer sees.
  "vocabulary.membersDecide": "{Obj} members decide",
  "vocabulary.membersDecide.unnamed": "Item members decide",
  // `resolveHandedToLabel`: a slot handed to an agent (past).
  "vocabulary.handedTo": "Handed to {name}",
  // `resolveRunEndLabel`: how a session's worker run ended (status
  // `run_<result>`), with the run's own reason (0537). Without a reason the
  // status row (`status.run_<result>`) is the words.
  "vocabulary.runEnded.delivered.reason": "Ended: delivered ({reason})",
  "vocabulary.runEnded.blocked.reason": "Ended: blocked ({reason})",
  "vocabulary.runEnded.no_result.reason": "Ended: no result ({reason})",
  // `resolveChildActRoomLine`: the room line of a person's (or their
  // orchestrator's) act on a session's running agent (plan 50e1ee8e W2);
  // a reassign says `vocabulary.handedTo`.
  "vocabulary.childAct.stopped": "Stopped by {name}",
  "vocabulary.childAct.takenOver": "Taken over by {name}",
  "vocabulary.childAct.someone": "someone",
  // `resolvePlanStepOutcomeLabel`: a step of "Approve the plan" the pod
  // answered `failed` (refused; it stays pending).
  "vocabulary.planStep.failed": "Not approved",
  // `resolveDoNotContactRefusal`: why the send door sent nothing to a person
  // marked do not contact (founder, 2026-11-09). The reason, when the person
  // gave one, is said as written.
  "vocabulary.refusal.doNotContact":
    "Nothing was sent: {name} is marked do not contact.",
  "vocabulary.refusal.doNotContact.reason":
    "Nothing was sent: {name} is marked do not contact ({reason}).",
  "vocabulary.refusal.doNotContact.unnamed": "this person",
  // `resolveRouteRefusalLine`: why a NAMED agent cannot take a person's work
  // (THE route's refusal, `route.ts`), one sentence per reason; `{who}` is
  // the agent. `wrong_work`: the session's work protocol is not one the
  // agent's template accepts and its computer takes (decision a47cab7b);
  // `{work}` and `{takes}` are `vocabulary.workProtocol.*`.
  "vocabulary.refusal.route.paused":
    "{who} is paused: it takes no new work until a person resumes it.",
  "vocabulary.refusal.route.not_owned":
    "{who} does not act for the person whose work this is, so it would never pick it up.",
  "vocabulary.refusal.route.wrong_reach":
    "{who} is run by the pod: it answers in rooms when asked, it never picks work up.",
  "vocabulary.refusal.route.not_member": "{who} is not in this room.",
  "vocabulary.refusal.route.wrong_work":
    "{who} does not take {work}: it takes {takes} only.",
  "vocabulary.refusal.route.wrong_work.none":
    "{who} does not take {work}: what its program accepts and what its computer takes have nothing in common.",
  // `resolveAccessWidenTitle`: the ONE card for a missing permission (an
  // open access request, plan aad5dabc S1): what was blocked, the key, and
  // what it needs (`{needs}`: the permissions' own labels, then "and N more").
  "vocabulary.accessWiden.needs":
    '{more, plural, =0 {API key "{key}" needs: {needs}} other {API key "{key}" needs: {needs} and # more}}',
  "vocabulary.accessWiden.needsFor":
    '{more, plural, =0 {For "{work}", API key "{key}" needs: {needs}} other {For "{work}", API key "{key}" needs: {needs} and # more}}',
  // `resolveOrchestratorHandOffLine`: the person's "my orchestrator may hand
  // work without asking" switch for one space (`governanceRules.
  // orchestratorHandOff`); `{who}` is the orchestrator's name.
  "vocabulary.orchestratorHandOff.on":
    "{who} hands work to your agents in this space without asking you. Taking an agent off or swapping one still asks.",
  "vocabulary.orchestratorHandOff.off":
    "{who} asks you before it hands work to another of your agents in this space.",
  "vocabulary.orchestratorHandOff.personOnly":
    "Only you can let your orchestrator hand work without asking: an agent or an app cannot.",
  // `resolveCliUpdateRefusalLine`: why "Update now" (`machines.updateCli`)
  // was refused (`CLI_UPDATE_REFUSALS`).
  "vocabulary.refusal.cliUpdate.installs_off":
    "Turn on “Installs from the pod” for this computer, or run `synap update` on it.",
  // `resolveTrustedFolderRefusalLine`: a folder `machines.setTrustedFolders`
  // refuses (`isTrustedFolderPath`).
  "vocabulary.refusal.trustedFolder":
    "A trusted folder is a full path: it starts with / or ~/, has no .., and is never the whole disk or a home folder itself.",
  // `resolveWorkProtocolLabel`: a work protocol (`WORK_PROTOCOLS`) as the
  // work it names, mid-sentence.
  "vocabulary.workProtocol.code": "code work",
  "vocabulary.workProtocol.work-folder": "playbook runs over pod data",
  // `resolveRunnerStateLabelFor`: a runner's wait read by someone other than
  // the person it waits on (a room member): never "your".
  "vocabulary.runner.needs_permission.named": "Waiting for {name}'s permission",
  "vocabulary.runner.needs_permission.unnamed": "Waiting for permission",
  "vocabulary.runner.needs_answer.named": "Waiting for {name}'s answer",
  "vocabulary.runner.needs_answer.unnamed": "Waiting for an answer",
  // `resolveNextRungOfferLabel`: a trust offer that reaches every space.
  "vocabulary.offer.everySpace": "{offer} in every space",
  // `resolveTemplateNoun`: a template's noun, derived from its scope.
  "vocabulary.templateNoun.goal.one": "Goal process",
  "vocabulary.templateNoun.goal.other": "Goal processes",
  "vocabulary.templateNoun.work.one": "Process",
  "vocabulary.templateNoun.work.other": "Processes",
  "vocabulary.templateNoun.space.one": "Space template",
  "vocabulary.templateNoun.space.other": "Space templates",
  // `resolvePackageNoun`: what installs, named by what it holds (founder,
  // 2026-11-05): ONE object (a capability, a playbook, a cell, a kind, an
  // automation) is a template; several (a space with its kinds and views, a
  // set of workflows) are a pack.
  "vocabulary.packageNoun.template.one": "Template",
  "vocabulary.packageNoun.template.other": "Templates",
  "vocabulary.packageNoun.pack.one": "Pack",
  "vocabulary.packageNoun.pack.other": "Packs",
  // `resolveWholeCompanyLabel`: where something lands when no one space holds
  // it, in a member's word for the pod (founder G1).
  "vocabulary.place.wholeCompany": "Your whole company",
  // `resolveGrantPermissionSentence`: a permission the person reads as its
  // act, not as a verb and a subject.
  "vocabulary.grant.packageInstall": "Add packs and templates to your pod",
  "vocabulary.grant.libraryCreate": "Add to your Library",
  // `resolveNeedsYouItemCount` for a kind no table names: its words are a
  // humanized token, counted with English plural rules.
  "vocabulary.needsYou.count.uncurated":
    "{n, plural, one {# {noun}} other {# {nouns}}}",
  // `resolveProcessHealthLabel` / `resolveProcessHealthReason`: a process
  // health's words, keyed by its reason code (`PROCESS_HEALTH_REASONS`,
  // `@synap-core/types/processes`). `waiting_on_you`'s label is the status
  // label door's (`status.waiting_on_you`), so it has no row here.
  "vocabulary.processHealth.config_invalid.label": "Configuration error",
  "vocabulary.processHealth.config_invalid.reason":
    "The saved definition is invalid or cannot be activated.",
  "vocabulary.processHealth.running.label": "Running",
  "vocabulary.processHealth.running.reason":
    "At least one execution is currently in progress.",
  "vocabulary.processHealth.running_after_failure.label":
    "Running · previous run failed",
  "vocabulary.processHealth.running_after_failure.reason":
    "An execution is in progress after the previous known outcome failed.",
  "vocabulary.processHealth.waiting_on_you.reason":
    "The latest run is paused until you answer what its session asked of you.",
  "vocabulary.processHealth.blocked_by_policy.label": "Blocked by policy",
  "vocabulary.processHealth.blocked_by_policy.reason":
    "Governance refused the latest run’s effect — it needs your review.",
  "vocabulary.processHealth.latest_failed.label": "Latest run failed",
  "vocabulary.processHealth.latest_failed.reason":
    "No newer successful outcome resolves the latest failure.",
  // A record gone quiet (the status watcher's `quiet` signal).
  "vocabulary.signal.quiet.headline":
    "No contact recorded with {name} for {n, plural, one {# day} other {# days}}",
  "vocabulary.signal.quiet.last":
    "The last meeting, conversation or message on record is from {date}. Get in touch, or move it on.",
  "vocabulary.signal.quiet.never":
    "No meeting, conversation or message is on record, counting from {date}. Get in touch, or move it on.",
  "vocabulary.processHealth.draft.label": "Draft",
  "vocabulary.processHealth.draft.reason":
    "The definition still needs to be completed or activated.",
  "vocabulary.processHealth.paused.label": "Paused",
  "vocabulary.processHealth.paused.reason":
    "The definition is paused and will not start new runs.",
  "vocabulary.processHealth.archived.label": "Archived",
  "vocabulary.processHealth.archived.reason":
    "The definition is archived and will not start new runs.",
  "vocabulary.processHealth.healthy.label": "Healthy",
  "vocabulary.processHealth.healthy.reason":
    "The latest known outcome completed without failure.",
  "vocabulary.processHealth.latest_unresolved.label":
    "Latest status unresolved",
  "vocabulary.processHealth.latest_unresolved.reason":
    "The latest execution is {status}; Synap cannot classify it as healthy or failed yet.",
  "vocabulary.processHealth.never_run.label": "Never run",
  "vocabulary.processHealth.never_run.reason":
    "This saved definition has no executions yet.",
  "vocabulary.processHealth.not_enough_activity.label": "Status unknown",
  "vocabulary.processHealth.not_enough_activity.reason":
    "There is not enough loaded activity to determine current health.",
  // `resolveJobsStartedHereLabel`: a job's folded child jobs on its Activity
  // line (plan 5207fbb6: a child job is drawn as a fork, never named a
  // "branch"), counted with the Job word.
  "vocabulary.job.startedHere":
    "{n, plural, one {# job started from here} other {# jobs started from here}}",
  // `resolveAccessLevelLabel`: how much a holder may do in one area of the
  // pod (Access in pod admin P1, founder 29 Nov 2026: one set of words on
  // every access screen). Full = changing, deleting and approving there.
  "vocabulary.accessLevel.none": "None",
  "vocabulary.accessLevel.see": "See",
  "vocabulary.accessLevel.change": "Change",
  "vocabulary.accessLevel.full": "Full",
  // `resolveAndList`: names joined by "and" ("A, B and C").
  // `resolveActionRunModeLabel`: how one action runs, on every exception
  // (founder, 10–11 Dec 2026: Asks first · Goes ahead · Never).
  "vocabulary.actionRunMode.auto": "Goes ahead",
  "vocabulary.actionRunMode.ask": "Asks first",
  "vocabulary.actionRunMode.never": "Never",
  "vocabulary.matrixMark.mixed": "Mixed",
  // `resolveMemberRoleLabel`: a person's role in a space, one word everywhere.
  "vocabulary.memberRole.owner": "Owner",
  "vocabulary.memberRole.admin": "Admin",
  "vocabulary.memberRole.editor": "Editor",
  "vocabulary.memberRole.viewer": "Viewer",
  // `resolveSignInWayLabel`: the ways to make a pod account (invite page, Settings).
  "vocabulary.signInWay.passkey.noun": "Passkey",
  "vocabulary.signInWay.passkey.action": "Create a passkey",
  "vocabulary.signInWay.password.noun": "Password",
  "vocabulary.signInWay.password.action": "Create a password",
  "vocabulary.signInWay.synap_cloud.noun": "Synap Cloud",
  "vocabulary.signInWay.synap_cloud.action": "Continue with Synap Cloud",
  // The working line (`deriveTurnActivity`): what the assistant is doing
  // while a reply streams, and the words of a tool nobody named.
  "vocabulary.working.starting": "Getting ready",
  "vocabulary.working.reading": "Reading your records",
  "vocabulary.working.thinking": "Thinking",
  "vocabulary.working.writing": "Writing",
  "vocabulary.workingOnIt.progressive": "Working on it",
  "vocabulary.workingOnIt.past": "Worked on it",
  "vocabulary.workingOnIt.imperative": "Work on it",
  "vocabulary.list.and": "{head} and {last}",
  "vocabulary.list.comma": ", ",
  "vocabulary.list.semicolon": "; ",
  // The place words (`place-words.ts`): where a grant reaches, as a heading
  // or chip, and after a verb in a sentence.
  "vocabulary.place.pod.heading": "Everywhere in your pod",
  "vocabulary.place.pod.phrase": "everywhere in your pod",
  "vocabulary.place.podPlace.heading": "Your pod (outside any space)",
  "vocabulary.place.podPlace.phrase": "in your pod, outside any space",
  "vocabulary.place.unbounded.heading": "Anywhere you can reach",
  "vocabulary.place.unbounded.phrase": "anywhere you can reach",
  "vocabulary.place.in": "in {where}",
  // What a document's format is called (`document-format-words.ts`); html
  // reads the registry's noun (`kind.html`).
  "vocabulary.documentFormat.markdown": "Text",
  "vocabulary.documentFormat.text": "Plain text",
  "vocabulary.documentFormat.code": "Code",
  "vocabulary.documentFormat.pdf": "PDF",
  "vocabulary.documentFormat.docx": "Word document",
  "vocabulary.documentFormat.other": "File",
  // What a space template's heading is called (`space-heading-words.ts`).
  "vocabulary.spaceHeading.getClients": "Get clients",
  "vocabulary.spaceHeading.make": "Make",
  "vocabulary.spaceHeading.deliver": "Deliver",
  "vocabulary.spaceHeading.run": "Run",
  "vocabulary.spaceHeading.learn": "Learn",
  "vocabulary.spaceHeading.forYou": "For you",
  "vocabulary.spaceHeading.crafts": "Crafts",
  "vocabulary.place.count": "{n} {nouns}",
  "vocabulary.place.projects.someOne": "a {noun}",
  "vocabulary.place.projects.named": "{noun} {names}",
  // The ONE access sentence (`describeAccess`, `resolveHolderAccess`, Access
  // in pod admin P4): what a holder reads, changes and approves, and where.
  "vocabulary.access.noAccess": "No access yet",
  "vocabulary.access.full": "Full access, approving included",
  "vocabulary.access.fullWhere": "Full access, approving included {where}",
  "vocabulary.access.tier.read": "Reads {what}",
  "vocabulary.access.tier.change": "changes {what}",
  "vocabulary.access.tier.approve": "approves {what}",
  "vocabulary.access.everything": "everything",
  "vocabulary.access.nothing": "nothing",
  "vocabulary.access.whatWhere": "{what} {where}",
  "vocabulary.access.sentence": "{sentence}.",
  "vocabulary.access.ended": "Can touch nothing: its access ended",
  "vocabulary.access.ungranted":
    "Can touch nothing: it was never given access.",
  "vocabulary.access.lessOnProjects":
    "Less on some projects, where a role given there decides.",
  "vocabulary.access.atThePod": "At the pod: {role}, which limits {areas}.",
  "vocabulary.access.asksFirst": "Asks you first.",
  "vocabulary.access.asksFirstIn": "Asks you first in {where}.",
  "vocabulary.access.acts": "Acts without asking.",
  "vocabulary.access.actsIn": "Acts without asking in {where}.",
} as const;

export type VocabularySentencesEn = typeof vocabularySentencesEn;

/** The English vocabulary catalog's type: every derived word, then the sentences. */
export type VocabularyEn = Readonly<
  Record<
    | NounKey
    | ActionKey
    | StatusKey
    | NeedsYouCountKey
    | RunnerStateKey
    | WaitKindKey
    | StepRunnerKey
    | StepFieldKey
    | DeviceStatusKey
    | CalendarPeriodKey
    | NeedKey
    | IntentKey
    | AgentWakeRefusalKey
    | AgentRunsOnKey
    | ImportStatusKey
    | ToolLabelKey
    | ToolVerbKey,
    string
  >
> &
  VocabularySentencesEn;

/** The tables the English words are derived from (passed in by `index.ts`). */
export interface VocabularyTables {
  readonly kinds: Readonly<
    Record<string, { readonly label: string; readonly labelPlural: string }>
  >;
  readonly nouns: Readonly<Record<string, string>>;
  readonly nounPlurals: Readonly<Record<string, string>>;
  readonly verbs: Readonly<Record<string, ActionVerb>>;
  readonly statuses: Readonly<Record<string, string>>;
  readonly needsYouNouns: Readonly<Record<string, readonly [string, string]>>;
  readonly runnerStates: Readonly<Record<string, string>>;
  readonly waitKinds: Readonly<Record<string, string>>;
  readonly stepRunners: Readonly<Record<string, string>>;
  readonly stepFields: Readonly<Record<string, string>>;
  readonly deviceStatuses: Readonly<Record<string, string>>;
  readonly calendarPeriods: Readonly<Record<string, string>>;
  readonly needs: Readonly<Record<string, string>>;
  readonly intents: Readonly<Record<string, string>>;
  readonly agentWakeStates: Readonly<Record<string, string>>;
  readonly agentWakeRefusals: Readonly<Record<string, string>>;
  readonly agentWakeRefusalFixes: Readonly<Record<string, string>>;
  readonly agentRunsOn: Readonly<Record<string, string>>;
  readonly importStatuses: Readonly<Record<string, string>>;
  readonly toolLabels: Readonly<
    Record<string, Readonly<Record<ToolLabelMood, string>>>
  >;
  readonly toolVerbs: Readonly<
    Record<string, Readonly<Record<ToolLabelMood, string>>>
  >;
}

const TOOL_MOODS = ["progressive", "past", "imperative"] as const;

/**
 * The English catalog, derived from the tables. A needs-you count becomes a
 * plural message ("{n, plural, one {# decision} other {# decisions}}"), the
 * rest are words.
 */
export function buildVocabularyEn(tables: VocabularyTables): VocabularyEn {
  const words: Record<string, string> = {};
  for (const [slug, def] of Object.entries(tables.kinds)) {
    words[`kind.${slug}.one`] = def.label;
    words[`kind.${slug}.other`] = def.labelPlural;
  }
  for (const [slug, noun] of Object.entries(tables.nouns)) {
    words[`kind.${slug}.one`] = noun;
    words[`kind.${slug}.other`] = tables.nounPlurals[slug] ?? noun;
  }
  for (const [token, verb] of Object.entries(tables.verbs)) {
    words[`action.${token}.imperative`] = verb.imperative;
    words[`action.${token}.past`] = verb.past;
    if (verb.progressive !== undefined) {
      words[`action.${token}.progressive`] = verb.progressive;
    }
    if (verb.present !== undefined) {
      words[`action.${token}.present`] = verb.present;
    }
  }
  for (const [token, label] of Object.entries(tables.statuses)) {
    words[`status.${token}`] = label;
  }
  for (const [kind, [one, other]] of Object.entries(tables.needsYouNouns)) {
    words[`needsYou.count.${kind}`] =
      `{n, plural, one {# ${one}} other {# ${other}}}`;
  }
  for (const [state, label] of Object.entries(tables.runnerStates)) {
    words[`runner.${state}`] = label;
  }
  for (const [kind, label] of Object.entries(tables.waitKinds)) {
    words[`waitKind.${kind}`] = label;
  }
  for (const [kind, label] of Object.entries(tables.stepRunners)) {
    words[`stepRunner.${kind}`] = label;
  }
  for (const [field, label] of Object.entries(tables.stepFields)) {
    words[`stepField.${field}`] = label;
  }
  for (const [status, label] of Object.entries(tables.deviceStatuses)) {
    words[`deviceStatus.${status}`] = label;
  }
  for (const [period, label] of Object.entries(tables.calendarPeriods)) {
    words[`calendarPeriod.${period}`] = label;
  }
  for (const [slug, label] of Object.entries(tables.needs)) {
    words[`need.${slug}`] = label;
  }
  for (const [slug, label] of Object.entries(tables.intents)) {
    words[`intent.${slug}`] = label;
  }
  for (const [state, label] of Object.entries(tables.agentWakeStates)) {
    words[`agentWake.state.${state}`] = label;
  }
  for (const [why, label] of Object.entries(tables.agentWakeRefusals)) {
    words[`agentWake.refusal.${why}`] = label;
  }
  for (const [why, fix] of Object.entries(tables.agentWakeRefusalFixes)) {
    words[`agentWake.fix.${why}`] = fix;
  }
  for (const [value, label] of Object.entries(tables.agentRunsOn)) {
    words[`agentRunsOn.${value}`] = label;
  }
  for (const [token, label] of Object.entries(tables.importStatuses)) {
    words[`importStatus.${token}`] = label;
  }
  for (const [tool, row] of Object.entries(tables.toolLabels)) {
    for (const mood of TOOL_MOODS)
      words[`toolLabel.${tool}.${mood}`] = row[mood];
  }
  // A verb over a noun: the message reads the noun bundle (`list` takes the plural).
  for (const [verb, row] of Object.entries(tables.toolVerbs)) {
    for (const mood of TOOL_MOODS) {
      words[`toolVerb.${verb}.${mood}`] =
        `${row[mood]} ${verb === "list" ? "{objs}" : "{obj}"}`;
    }
  }
  return { ...words, ...vocabularySentencesEn } as VocabularyEn;
}
