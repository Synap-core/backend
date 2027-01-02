/**
 * The reactions registry and its guards, pure: which rules match a move, in
 * which order, and what the guards make of their planned writes — chaining and
 * its depth cap, conflicts, D3's proposal into done or lost, a paused rule.
 */
import { afterEach, describe, expect, it } from "vitest";
import { causeOfAutomationChain } from "@synap-core/types/lifecycle";
import {
  ANSWER_ROUTER_REACTION_ID,
  BLOCKED_RUN_ASK_REACTION_ID,
  BUILT_IN_REACTIONS,
  ENDED_ASK_REACTION_ID,
  ENDED_SESSION_MERGED_REACTION_ID,
  CRITERIA_UNMET_REACTION_ID,
  LANE_ROLLUP_REACTION_ID,
  MAX_REACTION_DEPTH,
  OUTCOME_MET_REACTION_ID,
  REPEAT_NEXT_REACTION_ID,
  STAGE_MET_REACTION_ID,
  bornReceiptTransition,
  chainAllowsNextLink,
  decideDispatch,
  decideReactionWrites,
  declaredSubjectTypes,
  factReactionMatches,
  isFactWhen,
  isReactableFactType,
  isReactionEnabled,
  listReactions,
  nextCause,
  reactionAlwaysOnWhy,
  reactionMatches,
  reactionReason,
  registerReactionSource,
  registerReactionStateSource,
  resetReactionRegistryForTests,
  someRuleHearsFact,
  type PlannedWrite,
  type ReactionDeclaration,
} from "./reactions.js";
import {
  MOOT_PROPOSALS_REACTION_ID,
  MOOT_SLOT_PROPOSALS_REACTION_ID,
  PROPOSAL_SETTLE_REACTION_ID,
} from "./reactions/built-ins/proposals.js";
import { DECLINED_IMPORT_RUN_REACTION_ID } from "./reactions/built-ins/imports.js";

const rule = (
  id: string,
  over: Partial<ReactionDeclaration> = {}
): ReactionDeclaration => ({
  id,
  title: `Rule ${id}`,
  when: { subjectType: "entity", category: ["done"] },
  via: { link: "run_session" },
  do: { effect: "pause_session" },
  order: 50,
  source: "declared",
  enabled: true,
  ...over,
});

const write = (
  subjectId: string,
  to: string,
  toCategory: PlannedWrite["toCategory"] = "active"
): PlannedWrite => ({
  target: { subjectType: "entity", subjectId },
  to,
  toCategory,
  expectedFrom: "open",
  ownerUserId: "u1",
  detail: {},
  say: { name: `Thing ${subjectId}`, applied: `Changed Thing ${subjectId}.` },
});

const SOURCE = { transitionId: "t-1" };

afterEach(() => resetReactionRegistryForTests());

describe("the built-in rules", () => {
  it("declares defaults 3 and 4, D2's reached status and W6's step advance, with stable ids, plain titles and a fixed order", () => {
    expect(BUILT_IN_REACTIONS.map((r) => [r.id, r.title, r.order])).toEqual([
      [OUTCOME_MET_REACTION_ID, "An outcome is met wherever it was filed", 10],
      [
        "builtin:stopped-run-needs-you",
        "A run that stops early goes to Needs you",
        20,
      ],
      [
        BLOCKED_RUN_ASK_REACTION_ID,
        "A run nobody started asks you who should run it",
        25,
      ],
      [
        "builtin:proposed-decision-asks-you",
        "A decision an agent proposes asks you",
        26,
      ],
      [
        "builtin:moved-decision-asks-or-closes",
        "A decision proposed again asks you; one that is decided stops",
        27,
      ],
      [
        "builtin:approved-output-reaches-status",
        "A stage's approved work moves its thing to the stage's result",
        30,
      ],
      [
        STAGE_MET_REACTION_ID,
        "A step whose work is all met moves on to the next step",
        40,
      ],
      [
        "builtin:decided-access-lifts-block",
        "Your decision on an access request unblocks the session",
        43,
      ],
      [
        "builtin:handed-to-you-is-pushed",
        "What an agent hands you notifies you",
        44,
      ],
      [
        "builtin:closed-session-unblocks-waiting",
        "A session that closes frees what waited only on it",
        45,
      ],
      [
        "builtin:delivered-thing-unblocks-waiting",
        "A thing that is done frees the sessions waiting on it",
        46,
      ],
      [
        "builtin:answer-rechecks-what-it-named",
        "Your answer re-checks the work it unblocks",
        47,
      ],
      [
        "builtin:ended-goal-tells-waiting",
        "A goal that ends frees or warns what waited on it",
        48,
      ],
      [
        CRITERIA_UNMET_REACTION_ID,
        "A session that ends or stops on unmet criteria tells you",
        50,
      ],
      [
        "builtin:recounted-goal-told",
        "A goal tells you when a check counted as met is not",
        55,
      ],
      [
        "builtin:reopened-goal-told",
        "A goal somebody else reopens tells its person",
        55,
      ],
      [
        "builtin:run-without-its-subject-told",
        "A playbook that cannot start for its record tells you",
        55,
      ],
      [
        "builtin:approved-change-is-counted",
        "What you approve is counted in its goal",
        56,
      ],
      [
        "builtin:turned-off-automation-told",
        "An automation the pod turns off is announced",
        56,
      ],
      [
        "builtin:ended-event-gets-its-recap",
        "A session whose event is over gets its recap",
        57,
      ],
      [
        "builtin:left-out-conversation-told",
        "An automation that leaves out your conversation tells you",
        57,
      ],
      [
        "builtin:outside-fact-moves-its-work",
        "What is reported from outside moves the work it is about",
        58,
      ],
      [
        "builtin:pod-key-told",
        "A key for this pod, made or replaced, tells the owner",
        59,
      ],
      [
        REPEAT_NEXT_REACTION_ID,
        "A repeating item that is closed makes its next one",
        60,
      ],
      [
        "builtin:linked-meeting-notes-last-spoke",
        "A meeting or a talk you link updates when you last spoke to someone",
        61,
      ],
      [
        "builtin:sent-outreach-notes-last-spoke",
        "An outreach sent or answered updates when you last spoke to someone",
        62,
      ],
      [
        "builtin:edited-thing-told-in-its-rooms",
        "Something you edit is noted in the other rooms that name it",
        63,
      ],
      [
        "builtin:moved-thing-told-in-its-rooms",
        "A thing whose status changes is noted in the rooms that name it",
        64,
      ],
      [
        "builtin:left-playbook-retires-its-starts",
        "A playbook that is no longer active stops what started it",
        65,
      ],
      [
        LANE_ROLLUP_REACTION_ID,
        "A lane that delivers its output meets its parent's",
        70,
      ],
      [
        ANSWER_ROUTER_REACTION_ID,
        "Your answer reaches what asked the question",
        80,
      ],
      [
        ENDED_ASK_REACTION_ID,
        "Doing something once settles it for every session that asked",
        90,
      ],
      [
        ENDED_SESSION_MERGED_REACTION_ID,
        "A session that ends hands its shared card to the next that asked",
        91,
      ],
      [
        "builtin:asks-land-in-room",
        "A question to you shows in its session's room",
        95,
      ],
      [
        "builtin:proposal-joins-pod-care",
        "A proposal with no session joins your Pod care",
        95,
      ],
      [
        "builtin:room-follows-session",
        "A session that moves keeps its room's questions current",
        96,
      ],
      [
        "builtin:room-follows-outcome",
        "An outcome that moves keeps its room's questions current",
        97,
      ],
      [
        "builtin:pod-wide-proposal-told",
        "A proposal outside every space reaches the pod's owner and admins",
        98,
      ],
      [
        PROPOSAL_SETTLE_REACTION_ID,
        "A decided proposal leaves your bell and tells its room",
        100,
      ],
      [
        "builtin:ended-run-is-graded",
        "A run that ends is graded against its criteria",
        100,
      ],
      [
        "builtin:ended-session-gets-its-report",
        "A session that ends gets its closing report",
        101,
      ],
      [
        "builtin:session-news-wakes-who-waits",
        "A run that ends wakes the agent waiting on it",
        102,
      ],
      [
        "builtin:ended-run-moves-its-goal",
        "A run that ends moves its goal on",
        103,
      ],
      [
        "builtin:changed-goal-looks-for-next",
        "A goal that changes looks for what comes next",
        104,
      ],
      [
        MOOT_PROPOSALS_REACTION_ID,
        "A proposal a change made unnecessary is closed",
        110,
      ],
      [
        MOOT_SLOT_PROPOSALS_REACTION_ID,
        "A proposal to drop your question closes once it is answered",
        110,
      ],
      [
        DECLINED_IMPORT_RUN_REACTION_ID,
        "An import with no proposal left to decide closes",
        120,
      ],
      [
        "builtin:approved-import-keeps-syncing",
        "A connection you chose to keep in sync goes on without asking",
        121,
      ],
      [
        "builtin:reviewed-import-is-summed-up",
        "An import you reviewed is summed up in your chat",
        122,
      ],
    ]);
  });

  it("R5b: a session's close meets the parent output it was spawned for, applied, and its move chains", () => {
    const lane = BUILT_IN_REACTIONS.find(
      (r) => r.id === LANE_ROLLUP_REACTION_ID
    )!;
    expect(lane).toMatchObject({
      via: { link: "spawned_for" },
      do: { effect: "roll_up" },
      // The met output may complete the parent's step: the step rules hear it.
      chains: true,
      terminal: "apply",
    });
    expect(lane.terminalWhy).toMatch(/lane/);
    const move = (to: string, category: "done" | "lost") => ({
      subjectType: "focus_session" as const,
      to,
      category,
    });
    expect(reactionMatches(lane, move("closed", "done"))).toBe(true);
    // A lane that ended lost delivered nothing.
    expect(reactionMatches(lane, move("cancelled", "lost"))).toBe(false);
    expect(reactionMatches(lane, move("failed", "lost"))).toBe(false);
  });

  it("R5c: a run moved to blocked asks its person; every answer is routed; both are acts that hear any cause", () => {
    const ask = BUILT_IN_REACTIONS.find(
      (r) => r.id === BLOCKED_RUN_ASK_REACTION_ID
    )!;
    expect(ask).toMatchObject({
      when: { subjectType: "playbook_run", to: ["blocked"] },
      via: { link: "subject" },
      do: { effect: "ask", question: "run_blocked" },
      hearsUnchained: true,
    });
    const route = BUILT_IN_REACTIONS.find(
      (r) => r.id === ANSWER_ROUTER_REACTION_ID
    )!;
    expect(route).toMatchObject({
      when: { on: "fact", type: ["focus_session.slot_answered.completed"] },
      via: { link: "subject" },
      do: { effect: "route_answer" },
      hearsUnchained: true,
    });
    // The answer's fact is one a rule may hear, and the reactor listens to it.
    expect(isReactableFactType("focus_session.slot_answered.completed")).toBe(
      true
    );
    expect(
      factReactionMatches(route, {
        type: "focus_session.slot_answered.completed",
      })
    ).toBe(true);
    expect(
      factReactionMatches(route, { type: "focus_session.slot_asked.completed" })
    ).toBe(false);
  });

  it("recurring items: a thing's own close from an open category makes its next one, nothing else does", () => {
    const next = BUILT_IN_REACTIONS.find(
      (r) => r.id === REPEAT_NEXT_REACTION_ID
    )!;
    expect(next).toMatchObject({
      via: { link: "subject" },
      do: { effect: "create_next_occurrence" },
      hearsUnchained: true,
    });
    const close = {
      subjectType: "entity" as const,
      to: "done",
      category: "done" as const,
      fromCategory: "active" as const,
      role: null,
      profileSlug: "task",
    };
    expect(reactionMatches(next, close)).toBe(true);
    expect(
      reactionMatches(next, { ...close, to: "dropped", category: "lost" })
    ).toBe(true);
    // Any kind, and a move with no known starting category.
    expect(
      reactionMatches(next, { ...close, profileSlug: null, fromCategory: null })
    ).toBe(true);
    // A role's move on its facet is not the thing's close.
    expect(reactionMatches(next, { ...close, role: "client" })).toBe(false);
    // A move between two closed options is not a close.
    expect(
      reactionMatches(next, {
        ...close,
        to: "dropped",
        category: "lost",
        fromCategory: "done",
      })
    ).toBe(false);
    // A reopen is not a close.
    expect(
      reactionMatches(next, {
        ...close,
        to: "active",
        category: "active",
        fromCategory: "done",
      })
    ).toBe(false);
  });

  it("R5d: an ended session's unmet criteria are told through notify, never on cancel", () => {
    const told = BUILT_IN_REACTIONS.find(
      (r) => r.id === CRITERIA_UNMET_REACTION_ID
    )!;
    expect(told).toMatchObject({
      when: { subjectType: "focus_session", to: ["closed", "failed", "stale"] },
      via: { link: "subject" },
      do: { effect: "notify", notification: "session.closed.criteria_unmet" },
    });
    const move = (to: string, category: "done" | "lost" | "paused") => ({
      subjectType: "focus_session" as const,
      to,
      category,
    });
    expect(reactionMatches(told, move("closed", "done"))).toBe(true);
    expect(reactionMatches(told, move("failed", "lost"))).toBe(true);
    // A session that goes quiet on a spent check has no card (472bad3b).
    expect(reactionMatches(told, move("stale", "paused"))).toBe(true);
    expect(reactionMatches(told, move("paused", "paused"))).toBe(false);
    expect(reactionMatches(told, move("cancelled", "lost"))).toBe(false);
  });

  it("default 3 opts out of D3 and says why; default 4 never moves into done or lost", () => {
    const [met, stopped] = BUILT_IN_REACTIONS;
    expect(met!.terminal).toBe("apply");
    expect(met!.terminalWhy).toMatch(/approval/);
    expect(stopped!.terminal).toBeUndefined();
  });

  it("the built-ins listen to proposals, runs, outside facts, decisions, a run that could not start, an automation turned off, a pod key made or replaced, slots, sessions and their steps, things, edits, links, a reviewed import, a goal's start and its update only", () => {
    // A fact rule (R4) has no subjectType: a built-in that became one shows
    // here as `fact:<types>`, never silently drops out of the list.
    const heard = BUILT_IN_REACTIONS.map((r) =>
      isFactWhen(r.when) ? `fact:${r.when.type.join(",")}` : r.when.subjectType
    );
    expect([...new Set(heard)].sort()).toEqual([
      "entity",
      "fact:access_request.decided.completed",
      "fact:apiKey.create.completed,apiKey.rotate.completed",
      "fact:automation.conversation_left_out.completed",
      "fact:automation.turned_off.completed",
      "fact:automation_run.subject_refused.completed",
      "fact:dev.*,ci.*",
      "fact:entity.create.completed,entity.update.completed",
      "fact:entity.update.completed,document.update.completed",
      "fact:focus_session.closed.completed",
      "fact:focus_session.needs_you_raised.completed",
      // The wake rule hears a run's end too.
      "fact:focus_session.run_ended.completed,focus_session.closed.completed",
      "fact:focus_session.slot_answered.completed",
      "fact:focus_session.slot_answered.completed,focus_session.slot_attested.completed",
      [
        "fact:focus_session.slot_asked.completed",
        "focus_session.slot_answered.completed",
        "focus_session.slot_attested.completed",
        "focus_session.question_withdrawn.completed",
        "focus_session.slot_handed_back.completed",
        "focus_session.relay_corrected.completed",
        "focus_session.needs_you_raised.completed",
      ].join(","),
      "fact:focus_session.stage_changed.completed",
      "fact:hydration.imported.completed",
      "fact:playbook.status_changed.completed",
      "fact:proposal.approved.completed",
      "fact:proposal.created.completed",
      "fact:relation.create.completed",
      "fact:track.create.completed",
      "fact:track.update.completed",
      "focus_session",
      "playbook_run",
      "proposal",
      "slot",
    ]);
  });
});

describe("matching", () => {
  it("matches the subject type and one of its statuses or categories", () => {
    const met = BUILT_IN_REACTIONS[0]!;
    const t = { subjectType: "proposal" as const, category: "done" as const };
    expect(reactionMatches(met, { ...t, to: "approved" })).toBe(true);
    expect(reactionMatches(met, { ...t, to: "auto_approved" })).toBe(true);
    expect(
      reactionMatches(met, { ...t, to: "rejected", category: "lost" })
    ).toBe(false);
    expect(
      reactionMatches(met, {
        subjectType: "slot",
        to: "approved",
        category: "done",
      })
    ).toBe(false);
    const any = rule("any", { when: { subjectType: "entity" } });
    expect(
      reactionMatches(any, { subjectType: "entity", to: "x", category: "open" })
    ).toBe(true);
    const byCategory = rule("cat");
    expect(
      reactionMatches(byCategory, {
        subjectType: "entity",
        to: "shipped",
        category: "done",
      })
    ).toBe(true);
  });

  it("a rule naming kinds matches only those kinds' own moves, never a role's", () => {
    const posts = rule("posts", {
      when: {
        subjectType: "entity",
        category: ["done", "lost"],
        profileSlug: ["post"],
      },
    });
    const move = {
      subjectType: "entity" as const,
      to: "published",
      category: "done" as const,
    };
    expect(
      reactionMatches(posts, { ...move, profileSlug: "post", role: null })
    ).toBe(true);
    expect(
      reactionMatches(posts, { ...move, profileSlug: "campaign", role: null })
    ).toBe(false);
    // A role's status moved on its facet: not the post's own lifecycle.
    expect(
      reactionMatches(posts, { ...move, profileSlug: "post", role: "lead" })
    ).toBe(false);
    // A move that names no kind cannot be one of them.
    expect(reactionMatches(posts, move)).toBe(false);
  });
});

describe("the one list", () => {
  it("joins declared rules from a source, in order, and the person's pause", async () => {
    registerReactionSource({
      id: "lane-e",
      subjectTypes: ["entity"],
      list: async () => [
        rule("declared:b", { order: 5 }),
        rule("declared:a", { order: 5 }),
      ],
    });
    registerReactionStateSource(
      async () => new Map([[OUTCOME_MET_REACTION_ID, false]])
    );
    const all = await listReactions();
    expect(all.map((r) => r.id)).toEqual([
      "declared:a",
      "declared:b",
      OUTCOME_MET_REACTION_ID,
      "builtin:stopped-run-needs-you",
      BLOCKED_RUN_ASK_REACTION_ID,
      "builtin:proposed-decision-asks-you",
      "builtin:moved-decision-asks-or-closes",
      "builtin:approved-output-reaches-status",
      STAGE_MET_REACTION_ID,
      "builtin:decided-access-lifts-block",
      "builtin:handed-to-you-is-pushed",
      "builtin:closed-session-unblocks-waiting",
      "builtin:delivered-thing-unblocks-waiting",
      "builtin:answer-rechecks-what-it-named",
      "builtin:ended-goal-tells-waiting",
      CRITERIA_UNMET_REACTION_ID,
      "builtin:recounted-goal-told",
      "builtin:reopened-goal-told",
      "builtin:run-without-its-subject-told",
      "builtin:approved-change-is-counted",
      "builtin:turned-off-automation-told",
      "builtin:ended-event-gets-its-recap",
      "builtin:left-out-conversation-told",
      "builtin:outside-fact-moves-its-work",
      "builtin:pod-key-told",
      REPEAT_NEXT_REACTION_ID,
      "builtin:linked-meeting-notes-last-spoke",
      "builtin:sent-outreach-notes-last-spoke",
      "builtin:edited-thing-told-in-its-rooms",
      "builtin:moved-thing-told-in-its-rooms",
      "builtin:left-playbook-retires-its-starts",
      LANE_ROLLUP_REACTION_ID,
      ANSWER_ROUTER_REACTION_ID,
      ENDED_ASK_REACTION_ID,
      ENDED_SESSION_MERGED_REACTION_ID,
      "builtin:asks-land-in-room",
      "builtin:proposal-joins-pod-care",
      "builtin:room-follows-session",
      "builtin:room-follows-outcome",
      "builtin:pod-wide-proposal-told",
      PROPOSAL_SETTLE_REACTION_ID,
      "builtin:ended-run-is-graded",
      "builtin:ended-session-gets-its-report",
      "builtin:session-news-wakes-who-waits",
      "builtin:ended-run-moves-its-goal",
      "builtin:changed-goal-looks-for-next",
      MOOT_PROPOSALS_REACTION_ID,
      MOOT_SLOT_PROPOSALS_REACTION_ID,
      DECLINED_IMPORT_RUN_REACTION_ID,
      "builtin:approved-import-keeps-syncing",
      "builtin:reviewed-import-is-summed-up",
    ]);
    expect(all.find((r) => r.id === OUTCOME_MET_REACTION_ID)!.enabled).toBe(
      false
    );
    expect(await isReactionEnabled(OUTCOME_MET_REACTION_ID)).toBe(false);
    expect(await isReactionEnabled("builtin:stopped-run-needs-you")).toBe(true);
    expect(await isReactionEnabled("nope")).toBe(false);
    expect(declaredSubjectTypes().has("entity")).toBe(true);
  });

  it("the rules that carry core plumbing are always on, whatever their row says", async () => {
    // Paused rows (from before they were marked, or written past the pause
    // door's refusal) change nothing: an answer must always reach its kind.
    registerReactionStateSource(
      async () =>
        new Map([
          [ANSWER_ROUTER_REACTION_ID, false],
          [BLOCKED_RUN_ASK_REACTION_ID, false],
          [ENDED_ASK_REACTION_ID, false],
          [ENDED_SESSION_MERGED_REACTION_ID, false],
          ["builtin:proposal-joins-pod-care", false],
          ["builtin:stopped-run-needs-you", false],
        ])
    );
    expect(await isReactionEnabled(ANSWER_ROUTER_REACTION_ID)).toBe(true);
    expect(await isReactionEnabled(BLOCKED_RUN_ASK_REACTION_ID)).toBe(true);
    // Paused, the asks merged into another session's would never settle.
    expect(await isReactionEnabled(ENDED_ASK_REACTION_ID)).toBe(true);
    expect(await isReactionEnabled(ENDED_SESSION_MERGED_REACTION_ID)).toBe(
      true
    );
    // Paused, a marked proposal would never get its session.
    expect(await isReactionEnabled("builtin:proposal-joins-pod-care")).toBe(
      true
    );
    // Any other rule keeps its owner's pause.
    expect(await isReactionEnabled("builtin:stopped-run-needs-you")).toBe(
      false
    );
    // Exactly those, each with the reason a pause is refused.
    expect(
      BUILT_IN_REACTIONS.filter((r) => r.alwaysOn).map((r) => r.id)
    ).toEqual([
      BLOCKED_RUN_ASK_REACTION_ID,
      "builtin:proposed-decision-asks-you",
      "builtin:moved-decision-asks-or-closes",
      "builtin:decided-access-lifts-block",
      "builtin:handed-to-you-is-pushed",
      "builtin:closed-session-unblocks-waiting",
      "builtin:delivered-thing-unblocks-waiting",
      "builtin:answer-rechecks-what-it-named",
      "builtin:ended-goal-tells-waiting",
      "builtin:reopened-goal-told",
      "builtin:turned-off-automation-told",
      "builtin:ended-event-gets-its-recap",
      "builtin:left-out-conversation-told",
      "builtin:outside-fact-moves-its-work",
      "builtin:pod-key-told",
      "builtin:linked-meeting-notes-last-spoke",
      "builtin:sent-outreach-notes-last-spoke",
      "builtin:edited-thing-told-in-its-rooms",
      "builtin:moved-thing-told-in-its-rooms",
      "builtin:left-playbook-retires-its-starts",
      ANSWER_ROUTER_REACTION_ID,
      ENDED_ASK_REACTION_ID,
      ENDED_SESSION_MERGED_REACTION_ID,
      "builtin:asks-land-in-room",
      "builtin:proposal-joins-pod-care",
      "builtin:room-follows-session",
      "builtin:room-follows-outcome",
      "builtin:pod-wide-proposal-told",
      PROPOSAL_SETTLE_REACTION_ID,
      "builtin:ended-run-is-graded",
      "builtin:ended-session-gets-its-report",
      "builtin:session-news-wakes-who-waits",
      "builtin:ended-run-moves-its-goal",
      "builtin:changed-goal-looks-for-next",
      MOOT_PROPOSALS_REACTION_ID,
      MOOT_SLOT_PROPOSALS_REACTION_ID,
      DECLINED_IMPORT_RUN_REACTION_ID,
      "builtin:approved-import-keeps-syncing",
      "builtin:reviewed-import-is-summed-up",
    ]);
    expect(reactionAlwaysOnWhy(ANSWER_ROUTER_REACTION_ID)).toMatch(/answers/);
    expect(reactionAlwaysOnWhy("builtin:stopped-run-needs-you")).toBeNull();
  });
});

describe("the guards", () => {
  it("carries the cause one link deeper, in the chain of the move that fired it", () => {
    expect(nextCause("r", { transitionId: "t-1" })).toEqual({
      reactionId: "r",
      transitionId: "t-1",
      chainId: "t-1",
      depth: 1,
    });
    expect(
      nextCause("r", {
        transitionId: "t-2",
        cause: { reactionId: "q", transitionId: "t-1", chainId: "c", depth: 2 },
      })
    ).toEqual({ reactionId: "r", transitionId: "t-2", chainId: "c", depth: 3 });
  });

  it("applies a plain write with its cause", () => {
    const r = rule("a");
    const out = decideReactionWrites({
      source: SOURCE,
      planned: [{ reaction: r, writes: [write("e1", "next")] }],
      causedBy: null,
    });
    expect(out.skipped).toEqual([]);
    expect(out.decided).toEqual([
      expect.objectContaining({
        mode: "apply",
        cause: {
          reactionId: "a",
          transitionId: "t-1",
          chainId: "t-1",
          depth: 1,
        },
      }),
    ]);
  });

  it("runs in one fixed order: by order, then id, whatever order they were planned in", () => {
    const out = decideReactionWrites({
      source: SOURCE,
      planned: [
        { reaction: rule("z", { order: 1 }), writes: [write("e3", "x")] },
        { reaction: rule("b", { order: 2 }), writes: [write("e2", "x")] },
        { reaction: rule("a", { order: 2 }), writes: [write("e1", "x")] },
      ],
      causedBy: null,
    });
    expect(out.decided.map((d) => d.reaction.id)).toEqual(["z", "a", "b"]);
  });

  it("a paused rule is skipped with its reason", () => {
    const out = decideReactionWrites({
      source: SOURCE,
      planned: [
        { reaction: rule("a", { enabled: false }), writes: [write("e1", "x")] },
      ],
      causedBy: null,
    });
    expect(out.decided).toEqual([]);
    expect(out.skipped).toEqual([
      expect.objectContaining({
        code: "paused",
        reason:
          "Left \u201cThing e1\u201d as it was: this automation is paused.",
      }),
    ]);
  });

  it("a move a rule made fires no other rule unless that rule chains", () => {
    const made = rule("maker");
    const caused = {
      transitionId: "t-2",
      cause: {
        reactionId: "maker",
        transitionId: "t-1",
        chainId: "t-1",
        depth: 1,
      },
    };
    const planned = [{ reaction: rule("next"), writes: [write("e9", "x")] }];
    const off = decideReactionWrites({
      source: caused,
      planned,
      causedBy: made,
    });
    expect(off.decided).toEqual([]);
    expect(off.skipped[0]).toMatchObject({ code: "not_chained" });
    expect(off.skipped[0]).toMatchObject({
      reason:
        "Left \u201cThing e9\u201d as it was: another automation made the change, and automations do not set each other off.",
      detail: "caused by maker, which does not chain",
    });

    const on = decideReactionWrites({
      source: caused,
      planned,
      causedBy: { ...made, chains: true },
    });
    expect(on.skipped).toEqual([]);
    expect(on.decided[0]!.cause).toEqual({
      reactionId: "next",
      transitionId: "t-2",
      chainId: "t-1",
      depth: 2,
    });

    // The rule that made it is gone: not chained.
    expect(
      decideReactionWrites({ source: caused, planned, causedBy: null })
        .skipped[0]
    ).toMatchObject({ code: "not_chained" });
  });

  it("a rule that hears unchained moves goes on with its ACTS only; its moves, and other rules' acts, stay not_chained", () => {
    const made = rule("maker");
    const caused = {
      transitionId: "t-2",
      cause: {
        reactionId: "maker",
        transitionId: "t-1",
        chainId: "t-1",
        depth: 1,
      },
    };
    const act: PlannedWrite = { ...write("e9", "make:e9"), kind: "act" };
    const move = write("e8", "x");
    const out = decideReactionWrites({
      source: caused,
      planned: [
        {
          reaction: rule("hears", { hearsUnchained: true }),
          writes: [act, move],
        },
        { reaction: rule("deaf"), writes: [{ ...act }] },
      ],
      causedBy: made,
    });
    expect(
      out.decided.map((d) => [d.reaction.id, d.write.target.subjectId])
    ).toEqual([["hears", "e9"]]);
    expect(out.decided[0]!.cause).toMatchObject({
      reactionId: "hears",
      chainId: "t-1",
      depth: 2,
    });
    expect(
      out.skipped.map((k) => [k.reaction.id, k.write.target.subjectId, k.code])
    ).toEqual([
      ["deaf", "e9", "not_chained"],
      ["hears", "e8", "not_chained"],
    ]);

    // The depth cap still stops its act.
    const deep = decideReactionWrites({
      source: {
        transitionId: "t-9",
        cause: { ...caused.cause, depth: MAX_REACTION_DEPTH },
      },
      planned: [
        { reaction: rule("hears", { hearsUnchained: true }), writes: [act] },
      ],
      causedBy: made,
    });
    expect(deep.decided).toEqual([]);
    expect(deep.skipped[0]).toMatchObject({ code: "chain_depth" });
  });

  it("a move an automation caused fires its reactions, one link deeper in the automation's chain", () => {
    // The automation's hop as the trigger matcher reads it (reactions plan R1).
    const byAutomation = {
      transitionId: "t-2",
      cause: causeOfAutomationChain({
        automationRunId: "run-2",
        automationId: "auto-b",
        chainDepth: 1,
        rootRunId: "run-1",
      }),
    };
    const out = decideReactionWrites({
      source: byAutomation,
      planned: [{ reaction: rule("next"), writes: [write("e9", "x")] }],
      causedBy: null,
    });
    expect(out.skipped).toEqual([]);
    expect(out.decided).toHaveLength(1);
    expect(out.decided[0]!.cause).toEqual({
      reactionId: "next",
      transitionId: "t-2",
      chainId: "run-1",
      depth: 2,
    });
    // The depth cap still holds across it.
    expect(
      decideReactionWrites({
        source: {
          ...byAutomation,
          cause: { ...byAutomation.cause, depth: MAX_REACTION_DEPTH },
        },
        planned: [{ reaction: rule("next"), writes: [write("e9", "x")] }],
        causedBy: null,
      }).skipped[0]
    ).toMatchObject({ code: "chain_depth" });
  });

  it(`stops a chain deeper than ${MAX_REACTION_DEPTH}, even one that chains`, () => {
    const chaining = rule("roll", { chains: true });
    const at = (depth: number) =>
      decideReactionWrites({
        source: {
          transitionId: `t-${depth}`,
          cause: {
            reactionId: "roll",
            transitionId: "t-0",
            chainId: "c",
            depth,
          },
        },
        planned: [{ reaction: chaining, writes: [write("e1", "x")] }],
        causedBy: chaining,
      });
    expect(at(MAX_REACTION_DEPTH - 1).decided).toHaveLength(1);
    const deep = at(MAX_REACTION_DEPTH);
    expect(deep.decided).toEqual([]);
    expect(deep.skipped[0]).toMatchObject({
      code: "chain_depth",
      cause: { depth: MAX_REACTION_DEPTH + 1, chainId: "c" },
    });
  });

  it.each([
    "builtin:decided-access-lifts-block",
    "builtin:handed-to-you-is-pushed",
    "builtin:answer-rechecks-what-it-named",
    "builtin:ended-goal-tells-waiting",
    "builtin:pod-wide-proposal-told",
    "builtin:turned-off-automation-told",
    "builtin:ended-event-gets-its-recap",
    "builtin:outside-fact-moves-its-work",
    "builtin:approved-import-keeps-syncing",
    "builtin:reviewed-import-is-summed-up",
    "builtin:linked-meeting-notes-last-spoke",
    "builtin:sent-outreach-notes-last-spoke",
    "builtin:edited-thing-told-in-its-rooms",
    "builtin:moved-thing-told-in-its-rooms",
    "builtin:left-playbook-retires-its-starts",
    "builtin:proposed-decision-asks-you",
    "builtin:moved-decision-asks-or-closes",
  ])("%s still applies at and past the cap", (id) => {
    const rule = BUILT_IN_REACTIONS.find((r) => r.id === id)!;
    const act: PlannedWrite = { ...write("e1", "x"), kind: "act" };
    for (const depth of [MAX_REACTION_DEPTH, MAX_REACTION_DEPTH + 2]) {
      const out = decideReactionWrites({
        source: {
          transitionId: "t-deep",
          cause: {
            reactionId: STAGE_MET_REACTION_ID,
            transitionId: "t-0",
            chainId: "c",
            depth,
          },
        },
        planned: [{ reaction: rule, writes: [act] }],
        causedBy: BUILT_IN_REACTIONS.find(
          (r) => r.id === STAGE_MET_REACTION_ID
        )!,
      });
      expect(out.skipped).toEqual([]);
      expect(out.decided).toHaveLength(1);
    }
  });

  it("a lane whose close sits at the cap still rolls up: the roll-up is not under the chain guard", () => {
    // As #2004's stage-child settle: the system finishing a structure the
    // playbook declared, not a rule reacting. Any other rule there stops.
    const rollUp = BUILT_IN_REACTIONS.find(
      (r) => r.id === LANE_ROLLUP_REACTION_ID
    )!;
    expect(rollUp.underChainGuard).toBe(false);
    expect(
      BUILT_IN_REACTIONS.filter((r) => r.underChainGuard === false).map(
        (r) => r.id
      )
    ).toEqual([
      // Converted reactors, which ran whatever the depth. Each is one
      // finite act (a lift, a keyed push, a freeing, a re-check).
      "builtin:proposed-decision-asks-you",
      "builtin:moved-decision-asks-or-closes",
      "builtin:decided-access-lifts-block",
      "builtin:handed-to-you-is-pushed",
      "builtin:closed-session-unblocks-waiting",
      "builtin:delivered-thing-unblocks-waiting",
      "builtin:answer-rechecks-what-it-named",
      "builtin:ended-goal-tells-waiting",
      // One notice to one person.
      "builtin:reopened-goal-told",
      "builtin:run-without-its-subject-told",
      "builtin:turned-off-automation-told",
      "builtin:ended-event-gets-its-recap",
      // Tells one person, once in a while.
      "builtin:left-out-conversation-told",
      "builtin:outside-fact-moves-its-work",
      "builtin:pod-key-told",
      "builtin:linked-meeting-notes-last-spoke",
      "builtin:sent-outreach-notes-last-spoke",
      "builtin:edited-thing-told-in-its-rooms",
      "builtin:moved-thing-told-in-its-rooms",
      "builtin:left-playbook-retires-its-starts",
      LANE_ROLLUP_REACTION_ID,
      "builtin:asks-land-in-room",
      "builtin:room-follows-session",
      "builtin:room-follows-outcome",
      "builtin:pod-wide-proposal-told",
      PROPOSAL_SETTLE_REACTION_ID,
      "builtin:ended-run-is-graded",
      "builtin:ended-session-gets-its-report",
      "builtin:session-news-wakes-who-waits",
      "builtin:ended-run-moves-its-goal",
      "builtin:changed-goal-looks-for-next",
      MOOT_PROPOSALS_REACTION_ID,
      MOOT_SLOT_PROPOSALS_REACTION_ID,
      DECLINED_IMPORT_RUN_REACTION_ID,
      "builtin:approved-import-keeps-syncing",
      "builtin:reviewed-import-is-summed-up",
    ]);
    const other = rule("other", { chains: true });
    const atCap = decideReactionWrites({
      source: {
        transitionId: "t-lane-closed",
        cause: {
          reactionId: STAGE_MET_REACTION_ID,
          transitionId: "t-0",
          chainId: "c",
          depth: MAX_REACTION_DEPTH,
        },
      },
      planned: [
        { reaction: rollUp, writes: [write("parent-slot", "done", "done")] },
        { reaction: other, writes: [write("e2", "x")] },
      ],
      causedBy: BUILT_IN_REACTIONS.find((r) => r.id === STAGE_MET_REACTION_ID)!,
    });
    expect(atCap.decided.map((d) => d.reaction.id)).toEqual([
      LANE_ROLLUP_REACTION_ID,
    ]);
    expect(atCap.skipped).toEqual([
      expect.objectContaining({
        reaction: expect.objectContaining({ id: "other" }),
        code: "chain_depth",
      }),
    ]);
  });

  it("two rules writing one target with different values: a logged conflict, nothing applied there", () => {
    const out = decideReactionWrites({
      source: SOURCE,
      planned: [
        {
          reaction: rule("a"),
          writes: [write("e1", "shipped"), write("e2", "x")],
        },
        { reaction: rule("b"), writes: [write("e1", "archived")] },
      ],
      causedBy: null,
    });
    expect(out.decided.map((d) => d.write.target.subjectId)).toEqual(["e2"]);
    expect(out.skipped.map((s) => [s.reaction.id, s.code])).toEqual([
      ["a", "conflict"],
      ["b", "conflict"],
    ]);
    expect(out.skipped[0]).toMatchObject({
      reason:
        "Left \u201cThing e1\u201d as it was: \u201cRule a\u201d and \u201cRule b\u201d would change it in different ways.",
      detail: "a=shipped, b=archived",
    });
  });

  it("two rules writing the same value: applied once, the second logged", () => {
    const out = decideReactionWrites({
      source: SOURCE,
      planned: [
        { reaction: rule("a"), writes: [write("e1", "shipped")] },
        { reaction: rule("b"), writes: [write("e1", "shipped")] },
      ],
      causedBy: null,
    });
    expect(out.decided.map((d) => d.reaction.id)).toEqual(["a"]);
    expect(out.skipped).toEqual([
      expect.objectContaining({ code: "same_write" }),
    ]);
  });

  it("an act competes only with the same act: two different acts on one target both apply, the same act twice is one", () => {
    const act = (subjectId: string, to: string): PlannedWrite => ({
      ...write(subjectId, to),
      kind: "act",
      expectedFrom: null,
    });
    const out = decideReactionWrites({
      source: SOURCE,
      planned: [
        { reaction: rule("a"), writes: [act("e1", "notify:x")] },
        { reaction: rule("b"), writes: [act("e1", "run_flow:f")] },
        { reaction: rule("c"), writes: [act("e1", "notify:x")] },
        // A move on the same target is not an act's competitor either.
        { reaction: rule("d"), writes: [write("e1", "shipped")] },
      ],
      causedBy: null,
    });
    expect(out.decided.map((d) => [d.reaction.id, d.write.to])).toEqual([
      ["a", "notify:x"],
      ["b", "run_flow:f"],
      ["d", "shipped"],
    ]);
    expect(out.skipped.map((s) => [s.reaction.id, s.code])).toEqual([
      ["c", "same_write"],
    ]);
  });

  it("D3: a move into done or lost is proposed, unless the rule opts out", () => {
    const decide = (r: ReactionDeclaration, cat: PlannedWrite["toCategory"]) =>
      decideReactionWrites({
        source: SOURCE,
        planned: [{ reaction: r, writes: [write("e1", "x", cat)] }],
        causedBy: null,
      }).decided[0]!.mode;
    expect(decide(rule("a"), "done")).toBe("propose");
    expect(decide(rule("a"), "lost")).toBe("propose");
    expect(decide(rule("a"), "paused")).toBe("apply");
    expect(decide(rule("a", { terminal: "apply" }), "done")).toBe("apply");
    // An act moves no status: D3 never applies to it.
    expect(
      decideReactionWrites({
        source: SOURCE,
        planned: [
          {
            reaction: rule("a"),
            writes: [{ ...write("e1", "notify:x", "done"), kind: "act" }],
          },
        ],
        causedBy: null,
      }).decided[0]!.mode
    ).toBe("apply");
  });
});

describe("the words the person reads (the Rules list)", () => {
  it("name the thing by its own name, and never an id, a type or an internal word", () => {
    const codes = [
      "proposed",
      "paused",
      "not_chained",
      "chain_depth",
      "conflict",
      "same_write",
      "moved_meanwhile",
      "needs_proposal",
      "effect_unavailable",
      "refused",
      "failed",
    ] as const;
    for (const code of codes) {
      const words = reactionReason(code, "Brief for the launch", {
        others: ["Rule A"],
      });
      expect(words, code).not.toMatch(
        /door|transition|reaction|process|_|[0-9a-f]{8}-[0-9a-f]{4}/i
      );
      if (code !== "effect_unavailable") {
        expect(words, code).toContain("\u201cBrief for the launch\u201d");
      }
    }
  });
});

describe("a receipt born decided (pod default 3's other trigger)", () => {
  const row = {
    id: "11111111-1111-4111-8111-111111111111",
    status: "auto_approved",
    proposalType: "update",
    targetType: "playbook",
    targetId: "p-1",
    sessionId: null,
    workspaceId: "w-1",
    subjectUserId: "u1",
    createdBy: "agent-1",
    agentUserId: "agent-1",
    createdAt: "2026-11-17T10:00:00.000Z",
  };

  it("reads as the approval it stands for, its own id standing for the move", () => {
    const t = bornReceiptTransition(row)!;
    expect(t).toMatchObject({
      transitionId: row.id,
      subjectType: "proposal",
      subjectId: row.id,
      from: null,
      to: "auto_approved",
      category: "done",
      actorKind: "system",
      userId: "u1",
      targetType: "playbook",
      targetId: "p-1",
    });
    expect(reactionMatches(BUILT_IN_REACTIONS[0]!, t)).toBe(true);
    expect(nextCause(OUTCOME_MET_REACTION_ID, t)).toEqual({
      reactionId: OUTCOME_MET_REACTION_ID,
      transitionId: row.id,
      chainId: row.id,
      depth: 1,
    });
  });

  it("is nothing once it no longer stands auto_approved (its write failed, it was reverted)", () => {
    for (const status of ["approval_failed", "reverted", "pending"]) {
      expect(bornReceiptTransition({ ...row, status })).toBeNull();
    }
  });
});

describe("THE dispatcher, shared with the automation matcher (R2)", () => {
  const automation = (id: string, matches = true) => {
    const calls: string[] = [];
    return {
      calls,
      candidate: {
        id,
        match: () => {
          calls.push(id);
          return matches ? { eventType: "e" } : null;
        },
      },
    };
  };

  it("a reaction's move keeps the chain's cycle list, one link deeper", () => {
    expect(
      nextCause("r", {
        transitionId: "t-2",
        cause: causeOfAutomationChain({
          automationRunId: "run-1",
          automationId: "auto-a",
          chainDepth: 1,
          chainAutomationIds: ["auto-a"],
        }),
      })
    ).toEqual({
      reactionId: "r",
      transitionId: "t-2",
      chainId: "run-1",
      depth: 2,
      seenAutomationIds: ["auto-a"],
    });
  });

  it("one depth gate for both engines: a link may go as deep as the cap, never deeper", () => {
    expect(chainAllowsNextLink(null)).toBe(true);
    expect(chainAllowsNextLink({ depth: MAX_REACTION_DEPTH - 1 })).toBe(true);
    expect(chainAllowsNextLink({ depth: MAX_REACTION_DEPTH })).toBe(false);
  });

  it("automations, in order: chain depth, then the cycle list, then the trigger (read only past both)", () => {
    const fresh = automation("fresh");
    const seen = automation("seen");
    const nomatch = automation("nomatch", false);
    const out = decideDispatch({
      cause: {
        reactionId: "r",
        transitionId: "t",
        chainId: "c",
        depth: 1,
        seenAutomationIds: ["seen"],
      },
      automations: [fresh.candidate, seen.candidate, nomatch.candidate],
    });
    expect(out.runs.map((r) => r.candidate.id)).toEqual(["fresh"]);
    expect(out.runs[0]!.view).toEqual({ eventType: "e" });
    expect(out.skippedRuns.map((s) => [s.candidate.id, s.code])).toEqual([
      ["seen", "cycle"],
      ["nomatch", "no_match"],
    ]);
    // The cycle list is read before the trigger: a seen automation's trigger
    // is never evaluated.
    expect(seen.calls).toEqual([]);
    expect(fresh.calls).toEqual(["fresh"]);

    const deep = automation("deep");
    const atCap = decideDispatch({
      cause: {
        by: "automation",
        automationId: "x",
        transitionId: "run",
        chainId: "c",
        depth: MAX_REACTION_DEPTH,
      },
      automations: [deep.candidate],
    });
    expect(atCap.runs).toEqual([]);
    expect(atCap.skippedRuns[0]).toMatchObject({ code: "chain_depth" });
    expect(deep.calls).toEqual([]);
  });

  it("the reactions half reads the ONE cause it is given, not the source move's own", () => {
    // A caller that knows the chain another way (a session's stamp, a
    // wait's cause) hands it as `cause`; the move is not rewritten.
    const chain = causeOfAutomationChain({
      automationRunId: "run-1",
      automationId: "auto-a",
      chainDepth: 1,
      rootRunId: "run-0",
      chainAutomationIds: ["auto-a"],
    });
    const out = decideDispatch({
      cause: chain,
      reactions: {
        source: SOURCE,
        planned: [{ reaction: rule("a"), writes: [write("e1", "x")] }],
        causedBy: null,
      },
    });
    expect(out.reactions.decided).toHaveLength(1);
    expect(out.reactions.decided[0]!.cause).toEqual({
      reactionId: "a",
      transitionId: "t-1",
      chainId: "run-0",
      depth: 2,
      seenAutomationIds: ["auto-a"],
    });
    // At the cap, the given cause stops it although the move carries none.
    const atCap = decideDispatch({
      cause: { ...chain, depth: MAX_REACTION_DEPTH },
      reactions: {
        source: SOURCE,
        planned: [{ reaction: rule("a"), writes: [write("e1", "x")] }],
        causedBy: null,
      },
    });
    expect(atCap.reactions.decided).toEqual([]);
    expect(atCap.reactions.skipped[0]).toMatchObject({ code: "chain_depth" });
  });

  it("decides both engines' candidates for one event in one call", () => {
    const out = decideDispatch({
      cause: null,
      reactions: {
        source: SOURCE,
        planned: [{ reaction: rule("a"), writes: [write("e1", "x")] }],
        causedBy: null,
      },
      automations: [automation("auto").candidate],
    });
    expect(out.reactions.decided).toHaveLength(1);
    expect(out.runs).toHaveLength(1);
  });
});

describe("R4: a durable fact as a trigger", () => {
  const onFact = rule("on-closed", {
    when: { on: "fact", type: ["focus_session.closed.completed"] },
    via: { link: "subject" },
    do: { effect: "notify", notification: "n.x" },
  });

  it("only a catalogued fact that reaches the fan-out may be listened to", () => {
    expect(isReactableFactType("focus_session.closed.completed")).toBe(true);
    expect(isReactableFactType("entity.create.completed")).toBe(true);
    // Logged only: no reactor ever receives it.
    expect(isReactableFactType("message.sent")).toBe(false);
    // A projection signal is a refresh hint, never a trigger.
    expect(isReactableFactType("connection_sync.progress.completed")).toBe(
      false
    );
    // Not in the catalog at all.
    expect(isReactableFactType("made.up.completed")).toBe(false);
    // An outside fact, by its catalogued family.
    expect(isReactableFactType("dev.commit")).toBe(true);
    expect(isReactableFactType("devious.commit")).toBe(false);
  });

  it("a fact rule matches its types only, and never a move", () => {
    expect(
      factReactionMatches(onFact, { type: "focus_session.closed.completed" })
    ).toBe(true);
    expect(
      factReactionMatches(onFact, { type: "proposal.created.completed" })
    ).toBe(false);
    expect(
      reactionMatches(onFact, {
        subjectType: "focus_session",
        to: "closed",
        category: "done",
      })
    ).toBe(false);
    // A move rule never matches a fact.
    expect(
      factReactionMatches(BUILT_IN_REACTIONS[0]!, {
        type: "proposal.created.completed",
      })
    ).toBe(false);
  });

  it("the reactor listens to the fact types its sources declare", () => {
    // A reactable type no built-in hears (built-ins now hear both a session's
    // close and a proposal's creation).
    expect(someRuleHearsFact({ type: "entity.create.completed" })).toBe(false);
    registerReactionSource({
      id: "facts",
      subjectTypes: [],
      factTypes: ["entity.create.completed"],
      list: async () => [onFact],
    });
    expect(someRuleHearsFact({ type: "entity.create.completed" })).toBe(true);
  });

  it("last spoke to: only a link an interaction is read from, and only the outreach's own sent or answered move", () => {
    const link = (relationType: string) =>
      someRuleHearsFact({
        type: "relation.create.completed",
        data: { relationType, fromEntityId: "a", toEntityId: "b" },
      });
    for (const t of ["attended_by", "met_at", "discussed_with", "sent_to"]) {
      expect(link(t), t).toBe(true);
    }
    for (const t of ["mentions", "works_at"]) expect(link(t), t).toBe(false);

    const sent = BUILT_IN_REACTIONS.find(
      (r) => r.id === "builtin:sent-outreach-notes-last-spoke"
    )!;
    const move = {
      subjectType: "entity" as const,
      category: "active" as const,
      profileSlug: "outreach-touch",
      role: null,
    };
    expect(reactionMatches(sent, { ...move, to: "sent" })).toBe(true);
    expect(reactionMatches(sent, { ...move, to: "replied" })).toBe(true);
    expect(reactionMatches(sent, { ...move, to: "drafted" })).toBe(false);
    expect(
      reactionMatches(sent, { ...move, to: "sent", profileSlug: "task" })
    ).toBe(false);
    expect(reactionMatches(sent, { ...move, to: "sent", role: "lead" })).toBe(
      false
    );
  });

  it("a fact that misses a built-in's `where` queues nothing", () => {
    const type = "focus_session.stage_changed.completed";
    expect(someRuleHearsFact({ type, data: { toStage: "post" } })).toBe(true);
    expect(someRuleHearsFact({ type, data: { toStage: "during" } })).toBe(
      false
    );
  });
});
