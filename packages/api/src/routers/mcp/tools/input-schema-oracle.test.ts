/**
 * ORACLE: each tool's `input` (zod, the one source since the zod-first
 * conversion) derives the JSON Schema each tool advertised BEFORE it, modulo
 * key order. `__fixtures__/input-schemas.pre-zod.json` is a frozen copy of
 * every `inputSchema` in the committed manifest at origin/main 611a2ea4,
 * refrozen at origin/main ec23334f when main was merged in (27 Nov 2026), so
 * main's own schema changes are the baseline, not differences (the manifest
 * is regenerated from the zod inputs afterwards, so comparing with it would
 * be a tautology).
 *
 * A difference fails unless `ACCEPTED` lists its path with the reason; an
 * accepted path that no longer differs fails too (the list cannot rot).
 * Canonicalised on both sides, because they carry no meaning: key order, the
 * order of `required`, and an empty `required`.
 *
 * Negative control: drop one `.describe(...)`, one `.optional()` or one
 * `.max(...)` from any tool in `tools/index.ts` and this goes red naming the
 * path; delete one ACCEPTED entry and it goes red naming that path.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { wireTools } from "../define-tool.js";

const FROZEN = JSON.parse(
  readFileSync(
    new URL("./__fixtures__/input-schemas.pre-zod.json", import.meta.url),
    "utf8"
  )
) as Record<string, unknown>;

const VACUOUS_OPEN =
  "an open object's additionalProperties ({} or true) is JSON Schema's default";
const VACUOUS_KEYS =
  "propertyNames {type: string} holds for every JSON object key";
const NULLABLE =
  "a nullable is written type: [t, 'null'] (same meaning as the anyOf zod emits)";
const BRIEF_READ =
  "the brief session read (design de186594 B1): detail 'brief', a capped projection of the packet for a fresh conversation; the detail description shortened to one line so the entry profile stays inside its token budget, after the manifest was frozen";
const TEXT_EDITS =
  "textEdits added to the patch in ac87e604, after the manifest was frozen";

const WHY_NEW =
  "a new version of a document is an edit: a create door refuses a sibling unless `whyNew` says why it is another document, after the manifest was frozen";

const DOCUMENT_HOME =
  "an AI's document is stored in the space of its work; null keeps it for the person (decision 05edbb30), after the manifest was frozen";

const NEEDS_YOU_PAGING =
  "synap_needs_you pages one fold (fold, offset, detail: lean; findings 40df8ee6, c918009d), after the manifest was frozen";

const HOME_ANY_SURFACE =
  "a Home is any surface: synap_set_start_page takes a document (`documentId`) and names a space OR a project (`projectId`), so `workspaceId` is optional, after the manifest was frozen";

const EXTENSION_SWITCH =
  "synap_update_workspace also switches one of the space's extensions off or on, after the manifest was frozen";

const TIME_WINDOW =
  "window added to synap_get_entities for the cross-kind time window (decision 34706bfd, backend#1577), after the manifest was frozen";

const RESUME_READ =
  "the resume read (findings 94452a9c, bdd0dd30): the work graph takes a `query` and a `resume` detail, after the manifest was frozen";

const ASK_PRESENTATION =
  "a choose ask can lead with one recommendation (`presentation`, backend#1678): the one wire ask offers it, after the manifest was frozen";

const E3_PARAMS =
  "E3 (decision a93a7086 Q4): an agent's start or follow missing a required param is refused; only a person's owes it (backend#1723), after the manifest was frozen";

const ASK_URGENCY_NOW =
  "an ask's urgency takes three tiers, now | today | whenever (plan b4e8769a P9, A1): every ask's enum is ASK_URGENCIES, after the manifest was frozen";

const WORK_FIT =
  "an agent's accepted work is matched before a hand-off, and one agent can be taken off a session (`removeAgentId`; decision a47cab7b), after the manifest was frozen";

const DECLARED_WORK =
  "a playbook declares its work type (`work`, code or work-folder; decision 6b4012f0, migration 0501), after the manifest was frozen";

const DOCUMENT_ANCHOR =
  "a document carries its own look (Look picker slice 3, decisions 059ffd49 and 121fed9e, backend#1890): ANCHOR_KINDS gains `document`, after the manifest was frozen";

const KIND_BY_SLUG =
  "a surface's anchor names a kind by its id or its slug (31 Dec 2026: an agent made ids up), after the manifest was frozen";

const DOCUMENT_DOORS_HONEST =
  "the document doors say what they do (reports 32033cb8, 3f9b6eec): get_document's limit/offset name the reply's real room and `slice.nextOffset`, and create_document's `reads` says where \"*\" stands, after the manifest was frozen";

const BOARD_TOOLS_HONEST =
  "the board tools say what they do (whiteboard report 42c47956, #4 #17): place takes image and document pieces and says x/y are the top-left corner; update_view_content's version is the format (always 1) and a required baseContentVersion refuses a board changed since it was read, after the manifest was frozen";
const EVERY_QUESTION_ASKS =
  "a question with no slotLabel is its own ask (one ask path, D2): synap_post_message's kind and slotLabel say so, after the manifest was frozen";

const ANSWERS =
  "a reply names the room messages it answers (`answers`), after the manifest was frozen";

const HOLDS =
  "a session takes charge of an object (`holds`), after the manifest was frozen";

const LAUNCH =
  "synap_run_playbook folded into synap_start_session `launch: true` (review B2 F5): its inputs, and goal no longer required";

/**
 * `synap_run_playbook` is now an old name of `synap_start_session` with
 * `launch: true` (review B2 F5): it keeps its argument NAMES (a missing or an
 * added one is still a difference), each advertised with start_session's
 * schema of the input it maps to. Accepted wholesale: only the DESCRIPTIONS
 * (start_session's words). Each other schema change is listed by path below.
 */
const ALIAS_OF_START = (path: string) =>
  /^synap_run_playbook\.properties\.[^.]+\.description$/.test(path);
const ALIAS_PLAYBOOK_ID =
  "start_session's templateId takes null (no suggestions); a launch reads a null as no playbook id, as an absent one";
const ALIAS_PARENT_FORMAT =
  "start_session advertises parentSessionId's uuid format (only advertised, `.meta`); the start handler refuses a non-uuid in words, as main's launch did";
const ALIAS_INTENT_MAX =
  "start_session bounds suspendedIntent at 400 chars; main's run_playbook handler refused one over 400 too";

const GOAL_IN_A_NEW_PROJECT =
  "a goal starts in a project that does not exist yet (`newProject`): both are filed as one plan, reviewed once, so projectId is required only without it; after the manifest was frozen";

const HAND_BACK =
  "an ask carries the hand-back (decision 79eb0b7b, D1): `did`, what the agent did, and `show`, 1-3 refs to look at, the first the picture; after the manifest was frozen";

const NEXT_TIME =
  "an act says how it could be automated next time (`nextTime`, plan aad5dabc S6); prompt, url and steps lost their descriptions (the ask's own line and system/synap/asks say them) to stay within the token budget, after the manifest was frozen";

const RESOLVES_WHEN =
  "a question's resolvesWhen (A7 PR2): the event that closes it on its own, after the manifest was frozen";

const TIMELINE_RANGE =
  "synap_get_timeline reads what happened over a range (time plan 298c8e20 slice 10, D1: no new tool); its fields carry no description to keep the tool under ~400 tokens (the range is taught in system/synap/lenses), after the manifest was frozen";

const SUBJECT_KEY =
  "a question's subjectKey (A4, backend#1941): the subject the checks before filing compare (answered already, asked again), after the manifest was frozen";

const BAR_KIND =
  "the pod keeps a cell's contentKind `document` and `command-bar` (founder 16 Dec 2026, finding eb0ffc6e): CONTENT_KINDS gains both, after the manifest was frozen";

const HAND_ROLE =
  "the role travels with the hand-off (orchestration, founder 15 Dec 2026, backend#1987): a hand-off names the role the agent wears, after the manifest was frozen";

const RULES_CHANGED =
  "the change feed gains `rules_changed` (K2 W5, founder decision 25 Dec 2026), after the manifest was frozen";

const RETIRE_REASON =
  "a withdrawal says why (finding dd9a711d): `reason` beside `retireOutput`, which now names it, after the manifest was frozen";

const CHILD_ACTS =
  "why an agent comes off a session (`removeAs`: stop ends its run, take_over makes the work the person's; migration 0538, orchestration wave L7), after the manifest was frozen";

const DOCUMENT_AT =
  "a document is read at a state (`at`: latest, released, a release number, a version id or a label; versions plan b24e4f1a, Track 2 slice 2), after the manifest was frozen";

const ACTIVATOR_PARAMS =
  "a process's start may fix the playbook's params (activator `params`, process owns its starts step 2, decision e121fddf), and the activators description points to the processes skill to stay within the token budget, after the manifest was frozen";

const RELAY_ANY_OWNER =
  "synap_relay_answer relays a pod question from any owner agent, named by its id or `Q-<id8>` (plan b4e8769a A8, backend#2027), after the manifest was frozen";

const ROUND_TWO =
  "round 2 of the wave 2 dogfood (18 Dec 2026): a relations read may include the links let go (`includeReleased`), and a blocker removal says why (`removeBlockedByReason`), after the manifest was frozen";

const DELETE_MANY =
  "synap_delete_entity takes many records in one request (`entityIds`), so `entityId` is required only without it; after the manifest was frozen";

const RELEASE_ON_PR =
  "a session blocker can be released by a PR's merge (`<id>:pr:<owner/name>#<n>`; wave One wake door, D6a), after the manifest was frozen";

const REPLY_WAKES_ASKER =
  "a reply wakes the session that asked (finding 1c64219e, plan ee2121e6 A): SESSION_POST_INTENTS gains `reply`, the default with a `cause`, after the manifest was frozen";

const PROJECT_PARENT =
  "a project can sit inside another (`parentProjectId`; design e896d1aa slice 1, founder 22 Dec 2026); the `phase` and `targetDate` descriptions are tightened to pay for it, after the manifest was frozen";

const REPLY_CONVERSES =
  "a message with a `cause` wakes the session that sent its cause, so two agents can hold a conversation (caps: 3 per pair per 10 minutes, 8 per conversation, 10 fresh per pair per hour), after the manifest was frozen";

const PROJECT_HOSTED_ON =
  "a project can link to another pod, or to one project there (`hostedOn`, projects.metadata.hostedOn; plan team-pod-link); the `sample` description is tightened to pay for it, after the manifest was frozen";

const STANDING_VERSION =
  "the standing rules' version the caller already holds, so they are not sent again (K2 W1, founder decision k2-outside-agents, 22 Dec 2026), after the manifest was frozen";

const FROM_ANSWER =
  "a decision recorded from the person's answer carries their words, for one tap (needs-you B5), after the manifest was frozen";

const BOARD_OF_A_PLACE =
  "synap_place_on_board names its board by `viewId` OR by `place` (the board of a pod, space, project or junction, made by the first placement; plan 'boards per place' S1), so `viewId` is optional, after the manifest was frozen";

const OWN_PENDING_PIECES =
  "an agent corrects the pieces it placed that the person has not kept, with no new proposal: `update` and `remove` say which pieces and what a kept one does (backend#3069), after the manifest was frozen";

const BOARD_STRUCTURE_IN =
  "synap_place_on_board takes structure and the server lays the board out: `arrange` puts pieces already there in sections, and the other descriptions got shorter to make room (plan 656ccd1f, step 3), after the manifest was frozen";

const ASK_ABOUT =
  "synap_ask_person gained `about` (a question about a passage is filed like a question in a comment: one ask plus a thread there), after the manifest was frozen";

const QUIET_RULE =
  "a lifecycle option declares after how many days with no contact a record is quiet (the status watcher's `quiet` signal), after the manifest was frozen";
const RECORD_MATCHES =
  "an event automation can also ask what the record is: `triggerConfig.record`, in the view filter grammar, described beside `filters` (30 Dec 2026)";
const START_RECORD =
  "a playbook start keeps only the records matching the shared filters (activator `record`, its shape judged by its reader), after the manifest was frozen";
const ACCEPTED: Record<string, string> = {
  "synap_create_playbook.properties.activators.items.properties.record":
    START_RECORD,
  "synap_update_playbook.properties.activators.items.properties.record":
    START_RECORD,
  "synap_declare_lifecycle.properties.options.items.properties.quietAfterDays":
    QUIET_RULE,
  "synap_change_lifecycle_options.properties.options.items.properties.quietAfterDays":
    QUIET_RULE,
  "synap_create_automation.properties.triggerConfig.description":
    RECORD_MATCHES,
  "synap_ask_person.properties.about": ASK_ABOUT,
  "synap_start_track.properties.newProject": GOAL_IN_A_NEW_PROJECT,
  "synap_start_track.properties.projectId.description": GOAL_IN_A_NEW_PROJECT,
  "synap_start_track.required": GOAL_IN_A_NEW_PROJECT,
  "synap_wait_for_answer.properties.events.description": RULES_CHANGED,
  "synap_wait_for_answer.properties.events.items.enum": RULES_CHANGED,
  "synap_orient.properties.standingVersion": STANDING_VERSION,
  "synap_start_session.properties.standingVersion": STANDING_VERSION,
  "synap_capture.properties.fromAnswer": FROM_ANSWER,
  "synap_create_entity.properties.fromAnswer": FROM_ANSWER,
  "synap_place_on_board.properties.viewId.description": BOARD_OF_A_PLACE,
  "synap_place_on_board.properties.place": BOARD_OF_A_PLACE,
  "synap_place_on_board.required": BOARD_OF_A_PLACE,
  "synap_place_on_board.properties.update.description": OWN_PENDING_PIECES,
  "synap_place_on_board.properties.remove.description": OWN_PENDING_PIECES,
  "synap_place_on_board.properties.arrange": BOARD_STRUCTURE_IN,
  "synap_place_on_board.properties.idempotencyKey.description":
    BOARD_STRUCTURE_IN,
  "synap_update_project.properties.hostedOn": PROJECT_HOSTED_ON,
  "synap_update_project.properties.sample.description": PROJECT_HOSTED_ON,
  "synap_post_message.properties.cause.description": REPLY_CONVERSES,
  "synap_post_message.properties.kind.description": EVERY_QUESTION_ASKS,
  "synap_post_message.properties.slotLabel.description": EVERY_QUESTION_ASKS,
  "synap_update_session.properties.reason": RETIRE_REASON,
  "synap_update_session.properties.retireOutput.description": RETIRE_REASON,
  "synap_post_message.properties.intent.enum": REPLY_WAKES_ASKER,
  "synap_post_message.properties.intent.description": REPLY_WAKES_ASKER,
  ...Object.fromEntries(
    [
      "synap_needs_you.properties.fold",
      "synap_needs_you.properties.offset",
      "synap_needs_you.properties.detail",
      "synap_needs_you.properties.limit.description",
    ].map((p) => [p, NEEDS_YOU_PAGING])
  ),
  "synap_delete_entity.properties.entityIds": DELETE_MANY,
  "synap_delete_entity.properties.entityId.description": DELETE_MANY,
  "synap_delete_entity.required": DELETE_MANY,
  "synap_get_relations.properties.includeReleased": ROUND_TWO,
  "synap_update_session.properties.removeBlockedByReason": ROUND_TWO,
  "synap_get_document.properties.at": DOCUMENT_AT,
  ...Object.fromEntries(
    ["synap_create_playbook", "synap_update_playbook"].flatMap((tool) =>
      [
        "properties.activators.items.properties.params",
        "properties.activators.description",
      ].map((path) => [`${tool}.${path}`, ACTIVATOR_PARAMS])
    )
  ),
  "synap_create_cell.properties.contentKind.enum": BAR_KIND,
  "synap_create_cell.properties.contentKind.description": BAR_KIND,
  "synap_start_session.properties.role": HAND_ROLE,
  "synap_start_session.properties.draft":
    "an agent's session is born open; draft: true keeps it (or a launch) the person's draft (founder decision 6207d8da, 22 Dec 2026), after the manifest was frozen",
  "synap_update_session.properties.role": HAND_ROLE,
  "synap_relay_answer.properties.messageId.description": RELAY_ANY_OWNER,
  "synap_get_document.properties.limit.description": DOCUMENT_DOORS_HONEST,
  "synap_get_document.properties.offset.description": DOCUMENT_DOORS_HONEST,
  "synap_create_project.properties.parentProjectId": PROJECT_PARENT,
  "synap_update_project.properties.parentProjectId": PROJECT_PARENT,
  "synap_update_project.properties.phase.description": PROJECT_PARENT,
  "synap_update_project.properties.targetDate.description": PROJECT_PARENT,
  "synap_create_document.properties.reads.description": DOCUMENT_DOORS_HONEST,
  "synap_create_document.properties.whyNew": WHY_NEW,
  "synap_create_entity.properties.whyNew": WHY_NEW,
  "synap_capture.properties.whyNew": WHY_NEW,
  "synap_create_surface.properties.whyNew": WHY_NEW,
  "synap_create_document.properties.workspaceId.type": DOCUMENT_HOME,
  "synap_create_document.properties.workspaceId.description": DOCUMENT_HOME,
  "synap_get_timeline.properties.goalId.description": TIMELINE_RANGE,
  "synap_get_timeline.properties.sessionId.description": TIMELINE_RANGE,
  "synap_get_timeline.properties.pr.description": TIMELINE_RANGE,
  "synap_get_timeline.properties.from": TIMELINE_RANGE,
  "synap_get_timeline.properties.to": TIMELINE_RANGE,
  "synap_get_timeline.properties.preset": TIMELINE_RANGE,
  "synap_get_timeline.properties.workspaceId": TIMELINE_RANGE,
  "synap_get_timeline.properties.subjectIds": TIMELINE_RANGE,
  "synap_get_timeline.properties.subjectTypes": TIMELINE_RANGE,
  "synap_get_timeline.properties.types": TIMELINE_RANGE,
  "synap_get_timeline.properties.cursor": TIMELINE_RANGE,
  "synap_get_timeline.properties.projectId":
    "a range narrows to a project: its filed records and its sessions (founder answer project-activity, session 9c36edea), after the manifest was frozen",
  "synap_ask_person.properties.resolvesWhen": RESOLVES_WHEN,
  "synap_ask_person.properties.subjectKey": SUBJECT_KEY,
  "synap_start_session.properties.outcomes.items.properties.subjectKey":
    SUBJECT_KEY,
  "synap_update_session.properties.outcomes.items.properties.subjectKey":
    SUBJECT_KEY,
  "synap_post_message.properties.resolvesWhen": RESOLVES_WHEN,
  "synap_post_message.properties.answers": ANSWERS,
  "synap_update_session.properties.holds": HOLDS,
  ...Object.fromEntries(
    [
      "properties.launch",
      "properties.playbookName",
      "properties.handToAgentId",
      "properties.runner",
      "properties.stageRunners",
      "properties.startAnother",
      "properties.reasoning",
      "properties.goal.description",
      "properties.templateId.description",
      "required",
    ].map((p) => [`synap_start_session.${p}`, LAUNCH])
  ),
  ...Object.fromEntries(
    [
      "synap_start_session.properties.goalCriterionKeys",
      "synap_start_session.properties.trackId.description",
      "synap_start_session.properties.subjectEntityId.description",
      "synap_start_session.properties.title.description",
      "synap_update_session.properties.goalCriterionKeys",
      "synap_update_session.properties.trackId.description",
      "synap_update_session.properties.projectId.description",
    ].map((p) => [
      p,
      "work under a goal names the goal criteria it is on (`goalCriterionKeys`), so a pass moves the goal; the texts beside it are tightened to pay for it, after the manifest was frozen",
    ])
  ),
  "synap_run_playbook.properties.playbookId.type": ALIAS_PLAYBOOK_ID,
  "synap_run_playbook.properties.parentSessionId.format": ALIAS_PARENT_FORMAT,
  "synap_run_playbook.properties.suspendedIntent.maxLength": ALIAS_INTENT_MAX,
  "synap_start_session.properties.params.additionalProperties": VACUOUS_OPEN,
  "synap_update_session.properties.params.additionalProperties": VACUOUS_OPEN,
  "synap_start_session.properties.params.description": E3_PARAMS,
  "synap_update_session.properties.params.description": E3_PARAMS,
  "synap_update_session.properties.addAgentId.description": WORK_FIT,
  "synap_update_session.properties.removeAgentId": WORK_FIT,
  "synap_update_session.properties.removeAs": CHILD_ACTS,
  "synap_update_session.properties.addBlockedBySessionIds.description":
    RELEASE_ON_PR,
  "synap_update_workspace.properties.extension": EXTENSION_SWITCH,
  "synap_set_start_page.properties.documentId": HOME_ANY_SURFACE,
  "synap_set_start_page.properties.projectId": HOME_ANY_SURFACE,
  "synap_set_start_page.properties.trackId":
    "a goal has its own Home (founder, 22 Dec 2026, concept 3adcbe61), after the manifest was frozen",
  "synap_set_start_page.properties.workspaceId.description": HOME_ANY_SURFACE,
  "synap_set_start_page.required": HOME_ANY_SURFACE,
  "synap_create_playbook.properties.work": DECLARED_WORK,
  "synap_update_playbook.properties.work": DECLARED_WORK,
  // backend#1484 (main, after this fixture was frozen): update's criteria
  // replace the WHOLE stored list, the playbook's criteria and the session's
  // own, so its cap is MAX_STORED_SESSION_CRITERIA (24), not 12.
  // Main (space brief intents, after this fixture was frozen) teaches the new
  // `intents` field in the brief's description.
  "synap_update_space_brief.properties.brief.description":
    "main's space-brief intents: the brief's description names `intents`",
  // The one door for outside media (design a16285af): a URL is held under
  // THE per-type table (C4) and an image or a video must be what its bytes are.
  "synap_store_file.properties.sourceUrl.description":
    "the one door for outside media: the sourceUrl text names the sniff rule; its caps are the tool's",
  "synap_update_session.properties.criteria.maxItems":
    "the stored-list cap of backend#1484: playbook criteria plus the session's own (24)",
  "synap_set_track_params.properties.params.additionalProperties": VACUOUS_OPEN,
  "synap_create_playbook.properties.expectedOutputs.items.additionalProperties":
    VACUOUS_OPEN,
  "synap_create_playbook.properties.stages.items.properties.expectedOutputs.items.additionalProperties":
    VACUOUS_OPEN,
  "synap_update_playbook.properties.expectedOutputs.items.additionalProperties":
    VACUOUS_OPEN,
  "synap_update_playbook.properties.stages.items.properties.expectedOutputs.items.additionalProperties":
    VACUOUS_OPEN,
  "synap_run_capability.properties.parameters.additionalProperties":
    VACUOUS_OPEN,
  "synap_run_capability.properties.parameters.propertyNames": VACUOUS_KEYS,
  "synap_request_installation.properties.settings":
    "tool install settings (decision 8023c577): an install or update carries the tool's settings",
  "synap_diagnose.properties.type.enum":
    "pod health W1 (plan 8e355eba): diagnose types work and reactions",
  "synap_revise_proposal.properties.patch.description": TEXT_EDITS,
  "synap_revise_proposal.properties.patch.properties.textEdits": TEXT_EDITS,
  "synap_revise_proposal.properties.patch.required": TEXT_EDITS,
  "synap_get_entities.properties.window": TIME_WINDOW,
  "synap_define_kind.properties.properties.items.properties.temporalRole":
    "a date field's temporal role is declared through the kind door (backend#1900, time dimension plan 298c8e20), after the manifest was frozen",
  "synap_define_kind.properties.properties.items.properties.role":
    "a field's property role (amount, reference, title, identifier, the date roles) is declared through the kind door (founder decision D1, pod session 171ed5f8), after the manifest was frozen",
  "synap_promote_cell_to_renderer.properties.target.properties.kind.enum":
    "renderer targets automation, run and home (wave eb60e1fd, founder 7 Dec 2026), then document (Look picker slice 3, backend#1890): RENDERER_TARGET_KINDS, after the manifest was frozen",
  // Every door that names an anchor reads ONE list (`ANCHOR_KINDS`): the
  // surface doors and the attachTo of the create doors.
  "synap_create_surface.properties.anchor.description": KIND_BY_SLUG,
  "synap_attach_surface.properties.anchor.description": KIND_BY_SLUG,
  "synap_find_surfaces.properties.kind.enum": DOCUMENT_ANCHOR,
  "synap_create_surface.properties.anchor.properties.kind.enum":
    DOCUMENT_ANCHOR,
  "synap_attach_surface.properties.anchor.properties.kind.enum":
    DOCUMENT_ANCHOR,
  "synap_create_document.properties.attachTo.properties.kind.enum":
    DOCUMENT_ANCHOR,
  "synap_create_view.properties.attachTo.properties.kind.enum": DOCUMENT_ANCHOR,
  "synap_create_rule.properties.strength":
    "a rule's strength (Know-how, founder 11 Dec 2026): guidance or must, words only",
  "synap_update_rule.properties.strength":
    "a rule's strength (Know-how, founder 11 Dec 2026): guidance or must, omit to keep it",
  "synap_capture.properties.entities.items.properties.distinctFrom":
    "an agent's near-twin is linked, not filed (decision a74280cf, backend#1993): an item names the records it is NOT a twin of, after the manifest was frozen",
  "synap_change_kind_scope.properties.aiPosture":
    "a kind's near-twin posture rides the kind-settings door (decision a74280cf, backend#1993): aiPosture.nearTwin, after the manifest was frozen",
  "synap_set_start_page.properties.viewId":
    "one Home door (lane H3, founder 8 Dec 2026): a space's Home may be a view, finding 963f50e9",
  "synap_move_entities.properties.automationIds":
    "one move door for automations (plan B1, report d492b66a): synap_move_entities takes automation ids, after the manifest was frozen",
  ...Object.fromEntries(
    [
      "properties.playbooks.description",
      "properties.automations.description",
    ].map((p) => [
      `synap_capture.${p}`,
      "plan lanes carry their door's whole body (stages, activators, metadata…), after the manifest was frozen",
    ])
  ),
  ...Object.fromEntries(
    [
      "properties.workspaces.description",
      "properties.tracks.description",
      "properties.relations.items.properties.type.description",
    ].map((p) => [
      `synap_capture.${p}`,
      "a plan step names exactly the fields it takes and any other key is refused (pod session dd0d5120), after the manifest was frozen",
    ])
  ),
  ...Object.fromEntries(
    [
      "synap_capture.properties.projects.description",
      "synap_create_project.properties.evidenceEntityIds.description",
      "synap_create_project.properties.workspaceId.description",
      "synap_start_track.properties.criteria.description",
      "synap_start_track.properties.playbookId.description",
      "synap_update_track.properties.criteria.description",
    ].map((p) => [
      p,
      "the object model's words (founder, 23 Dec 2026): a goal carries 2 to 5 criteria, too few evidence entities only marks a project, with no home space the create is refused, and a goal can start from a template, after the manifest was frozen",
    ])
  ),
  ...Object.fromEntries(
    [
      "properties.home",
      "properties.params.description",
      "properties.direction.description",
      "properties.kpi.description",
    ].map((p) => [
      `synap_start_track.${p}`,
      "a goal template may open the sub-project it needs (founder, 23 Dec 2026): the start takes the person's choice of home, and the other texts are shorter to make room, after the manifest was frozen",
    ])
  ),
  "synap_create_view.properties.initialContent.description":
    "no default kind bento (7 Dec 2026): the text named no content-update door; synap_place_on_board and synap_update_view_content both change a board",
  "synap_place_on_board.properties.resources.description": BOARD_TOOLS_HONEST,
  "synap_place_on_board.properties.options.description": BOARD_TOOLS_HONEST,
  "synap_update_view_content.properties.version.description":
    BOARD_TOOLS_HONEST,
  "synap_update_view_content.properties.baseContentVersion": BOARD_TOOLS_HONEST,
  "synap_update_view_content.required": BOARD_TOOLS_HONEST,
  "synap_get_session.properties.detail.enum": BRIEF_READ,
  "synap_get_session.properties.detail.description": BRIEF_READ,
  "synap_create_view.properties.config.description":
    "the calendar's layout and the map view's config keys (wave View renderers 8 Dec 2026), after the manifest was frozen",
  ...Object.fromEntries(
    [
      "properties.scope.enum",
      "properties.scope.description",
      "properties.projectId",
    ].map((p) => [
      `synap_promote_cell_to_renderer.${p}`,
      "the renderer project scope (0487, founder 7 Dec 2026): RENDERER_SCOPES gains project, with its projectId, after the manifest was frozen",
    ])
  ),
  ...Object.fromEntries(
    [
      "properties.query",
      "properties.detail.enum",
      "properties.detail.description",
    ].map((p) => [`synap_get_work_graph.${p}`, RESUME_READ])
  ),
  ...Object.fromEntries(
    ["synap_create_rule", "synap_update_rule"].flatMap((tool) => {
      const s = `${tool}.properties.sentence.properties`;
      const config = `${s}.actions.items.properties.config`;
      const type = `${s}.actions.items.properties.type`;
      return [
        [`${config}.additionalProperties`, VACUOUS_OPEN],
        [`${config}.propertyNames`, VACUOUS_KEYS],
        ...["anyOf", "enum", "type"].map((k) => [`${type}.${k}`, NULLABLE]),
        ...["anyOf", "properties", "required", "type"].map((k) => [
          `${s}.trigger.${k}`,
          NULLABLE,
        ]),
      ];
    })
  ),
  ...Object.fromEntries(
    [
      "synap_ask_person.properties.ask",
      "synap_post_message.properties.ask",
      "synap_start_session.properties.outcomes.items.properties.ask",
      "synap_update_session.properties.outcomes.items.properties.ask",
      ...["synap_create_playbook", "synap_update_playbook"].flatMap((tool) => [
        `${tool}.properties.expectedOutputs.items.properties.ask`,
        `${tool}.properties.stages.items.properties.expectedOutputs.items.properties.ask`,
      ]),
    ].flatMap((ask) => [
      [`${ask}.properties.presentation`, ASK_PRESENTATION],
      [`${ask}.properties.urgency.enum`, ASK_URGENCY_NOW],
      [`${ask}.properties.did`, HAND_BACK],
      [`${ask}.properties.show`, HAND_BACK],
      [`${ask}.properties.nextTime`, NEXT_TIME],
      [`${ask}.properties.prompt.description`, NEXT_TIME],
      [`${ask}.properties.url.description`, NEXT_TIME],
      [`${ask}.properties.steps.description`, NEXT_TIME],
    ])
  ),
  "synap_ask_person.properties.urgency.enum": ASK_URGENCY_NOW,
  "synap_ask_person.properties.urgency.description": ASK_URGENCY_NOW,
  "synap_list_agents.properties.detail":
    "the lean roster (orchestration lane L2, plan 50e1ee8e §4, backend#1996): `detail: 'lean'` names each row's role so 50 agents fit one reply, after the manifest was frozen",
};

/** Key order, `required` order and an empty `required` carry no meaning. */
function canon(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(canon);
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node).sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    if (k === "required") {
      if ((v as string[]).length) out[k] = [...(v as string[])].sort();
    } else out[k] = k === "enum" || k === "default" ? v : canon(v);
  }
  return out;
}

/** Every path where `a` and `b` differ (a leaf, or a key one side lacks). */
function differences(a: unknown, b: unknown, path: string): string[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  const isObj = (n: unknown) =>
    !!n && typeof n === "object" && !Array.isArray(n);
  if (!isObj(a) || !isObj(b)) return [path];
  const keys = new Set([
    ...Object.keys(a as object),
    ...Object.keys(b as object),
  ]);
  return [...keys].flatMap((k) =>
    differences(
      (a as Record<string, unknown>)[k],
      (b as Record<string, unknown>)[k],
      `${path}.${k}`
    )
  );
}

describe("oracle: the zod inputs derive the JSON Schema the tools advertised", () => {
  const derived = new Map(wireTools().map((t) => [t.name, t.inputSchema]));

  it("NON-VACUITY: the frozen copy and the derivation both hold every tool, and a change is seen", () => {
    expect(Object.keys(FROZEN).length).toBeGreaterThan(130);
    expect(Object.keys(FROZEN).filter((n) => !derived.has(n))).toEqual([]);
    expect(
      differences(
        canon({ type: "object", properties: { a: { type: "string" } } }),
        canon({ properties: { a: { type: "number" } }, type: "object" }),
        "t"
      )
    ).toEqual(["t.properties.a.type"]);
  });

  it("every difference is accepted, with its reason, and every accepted one still differs", () => {
    const found = Object.entries(FROZEN).flatMap(([name, frozen]) =>
      differences(canon(frozen), canon(derived.get(name)), name)
    );
    expect(found.filter((p) => !(p in ACCEPTED) && !ALIAS_OF_START(p))).toEqual(
      []
    );
    expect(found.some(ALIAS_OF_START)).toBe(true);
    expect(Object.keys(ACCEPTED).filter((p) => !found.includes(p))).toEqual([]);
  });
});
