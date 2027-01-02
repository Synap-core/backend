/**
 * TRIPWIRE — every built-in reaction applies through a DOOR, never a raw write
 * ("DO = one effect through the target's own door").
 *
 * A reaction moves another thing's status. The doors are what make that move
 * safe: the compare-and-set (a person's move wins, D6), the owed transition in
 * the same transaction (so history says "moved because X moved"), the hold a
 * pause records. A raw `UPDATE … SET status` inside an effect would skip all
 * three and move the thing silently — the exact defect class the door exists
 * to end (155 proposal writers and 18 run writers before the door).
 *
 * DERIVED, not listed:
 *   - the effects ← every `: ReactionEffect = {` declaration, and every
 *     explicit-target one (`: TargetedEffect<"…"> = {`, R3), in
 *     packages/jobs/src and packages/api/src (non-test), with its `key`;
 *   - the built-ins ← `BUILT_IN_REACTIONS` itself;
 *   - every effect a DECLARED rule can name (a relation's roll-up)
 *     ← the `ReactionDo` union's `effect` keys, parsed from its source.
 * Every built-in's `do.effect`, and every `ReactionDo` key, must have
 * exactly one declared effect; every
 * file that declares one, and the reactor's worker, must hold no raw
 * write (`.update(`, `.delete(`, `UPDATE …`, `DELETE FROM`) and its effect
 * must call one of the status doors. Comments are stripped first.
 *
 * NOT covered: an INSERT. Effects legitimately insert (a document section, a
 * wait, a notification), so the scan does not look for `.insert(` or
 * `INSERT INTO`: an effect that inserts a row is not flagged.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { stripComments } from "../../../../scripts/strip-comments.mjs";
import { BUILT_IN_REACTIONS } from "@synap/jobs/utils/reactions.js";

const BACKEND_ROOT = join(import.meta.dirname, "../../../..");
const ROOTS = ["packages/jobs/src", "packages/api/src"].map((r) =>
  join(BACKEND_ROOT, r)
);
const WORKER = join(BACKEND_ROOT, "packages/jobs/src/workers/reactions.ts");
const REGISTRY = join(BACKEND_ROOT, "packages/jobs/src/utils/reactions.ts");

/** The `effect` keys of the closed `ReactionDo` union, from its source. */
const DO_KEYS = (() => {
  const src = stripComments(readFileSync(REGISTRY, "utf8"), "ts");
  const from = src.indexOf("export type ReactionDo =");
  const to = src.indexOf("export type ReactionEffectKey", from);
  if (from < 0 || to < 0) {
    throw new Error(`Tripwire cannot find the ReactionDo union in ${REGISTRY}`);
  }
  return [...src.slice(from, to).matchAll(/effect:\s*"([a-z_]+)"/g)].map(
    (m) => m[1]!
  );
})();

/** The doors a reaction's effect may move a status through. */
const DOORS = [
  "applyStatusMove",
  "moveStatus",
  "setSessionStatus",
  "setRunStatus",
  "transitionStatus",
  "transitionProposal",
  // The done door of an outcome (`satisfy-expected-output.ts`), which owes
  // the slot's transition itself.
  "satisfyOutputsByRef",
  "satisfyExpectedOutputs",
  "satisfyPullRequestByMerge",
  // A stage's reached status (D2): the stage writer, which moves the subject
  // through `moveStatus` (`stage-subject-status.ts`, `writeSubjectStatusValue`).
  "writeStageReachedStatus",
  // W6: a step whose work is met moves on through THE advance door
  // (`advance-stage.ts`), or a check gate holding it is released through the
  // gate's own release (`setSessionStatus`, `evaluations/evaluate.ts`).
  "advanceSessionStage",
  "resumeCheckGateIfMet",
  // R3 `resume`: the held thing's own door, the one a hold's Wait and
  // hold-resume use (`resumeHeldThing`: `applyStatusMove`,
  // `transitionStatus`, `setSessionStatus`, `setRunStatus` by subject).
  "resumeHeldThing",
  // R3 `close_ask`: THE close of a question (`close-ask.ts`), the one a
  // question's Wait uses: the slot door under the session's lock.
  "closeAsk",
  // R3's ACTS move no status: each goes through its own one door instead.
  // A notice: THE notification door.
  "NotificationService.create",
  // A run of an automation's steps: the matcher's run-creation door.
  "fireAutomationRun",
  // A playbook started on a thing: the one run door.
  "runPlaybook",
  // A repeating thing's next item: THE next-item door (unique index 0523).
  "createNextOccurrence",
  // When you last spoke to someone: the one evidence reader, then its door
  // (`noteInteraction`), which only moves the date forward.
  "noteInteractionsFrom",
  // R5c's acts, through THE question kinds (`answer-router.ts`): a question
  // asked through its kind's own ask door (`askQuestion`), an answer handed
  // to the kind that asked it (`routeAnswer`), whose own doors act on it.
  "askQuestion",
  "routeAnswer",
  // A decision's question: the slot, session and close doors.
  "convergeDecisionAsk",
  // S4's act: the asks merged into one that ended, through the answer doors
  // (`answerSessionSlot`, `attestSessionSlot`) and the slot door.
  "settleMergedAsks",
  // ── The proposal acts ──
  // A decided proposal's bell rows: THE bell-settle door (tripwire
  // `proposal-settle-one-caller`, `mark-proposal-notifications-actioned.ts`).
  "markProposalNotificationsActioned",
  // The proposals a move made moot: THE retire rule, which expires them
  // through the proposal door (`transitionProposal`).
  "retireProposalsSatisfiedBy",
  // A declined import run: its close through the close door
  // (`completeFocusSession` → `setSessionStatus`).
  "closeDeclinedImportRun",
  // A connection kept in sync: the mint of its one standing rule.
  "applyConnectionSyncApprovalForProposal",
  // A room told: THE channel message writer, its row id derived from the fact.
  "insertChannelMessage",
  // ── The notice and access acts ──
  // The needs-you push: the producer, then THE notification door.
  "pushNeedsYouRaised",
  // THE blocks door (`session-blocks.ts`).
  "liftSessionBlocks",
  // Wake through the status door, then THE notification door.
  "unblockAfterClose",
  "unblockAfterEntityDelivered",
  "unblockAfterGoalEnded",
  // The criteria, grade-card and evidence doors (never a verdict).
  "recheckAnsweredTarget",
  // What a session's end owes. Grade an ended run: a pg-boss job send, nothing written here.
  "enqueueEndedRunGrade",
  // A goal counted again after an approval: a pg-boss job send too.
  "enqueueGoalCount",
  // A session's recap: a pg-boss job send too.
  "enqueueSessionRecap",
  // A change told in the other rooms: a pg-boss job send too.
  "enqueueTellOtherRooms",
  // An outside fact: the sweep, through the outcome doors.
  "runDevLoopObservation",
  // Wake whoever waits on a session's news: the Waits door (`createWait`).
  "bindSessionNewsWakes",
  // The closing report: the session document's section door.
  "writeClosingReport",
  // The goal loop: the session start, notification and capture-graph doors.
  "runGoalLoopFor",
  // A proposal's late session: the insert door's own second step, which
  // writes only a row still marked and unbound.
  "bindPendingProposalSession",
  // A proposal of no space: THE pod-wide fan-out, then THE notification door.
  "notifyPodWideProposal",
  // An automation turned off: its audience, then THE notification door.
  "notifyAutomationBroken",
  // The room's question cards: THE room projector, their one writer.
  "projectRoomAsks",
  // A playbook that left `active`: THE activator pass, asked only to retire
  // (each start through the rule door and its gate).
  "applyPlaybookActivators",
];

const RAW_WRITE = [
  // A hash is fed with `.update(` too: the one straight after `createHash(…)`.
  /(?<!\bcreateHash\([^()]*\)\s*)\.update\(/,
  /\.delete\(/,
  /\bUPDATE\s+[a-z_"]+\s+SET\b/i,
  /\bDELETE\s+FROM\b/i,
];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "__tests__" || name === "__tripwires__") continue;
      walk(full, out);
    } else if (name.endsWith(".ts") && !name.includes(".test.")) out.push(full);
  }
  return out;
}

const declarations = (() => {
  const out: Array<{ file: string; key: string; body: string }> = [];
  for (const root of ROOTS) {
    if (!existsSync(root)) {
      throw new Error(`Tripwire cannot read its subject: ${root}`);
    }
    for (const file of walk(root)) {
      const src = stripComments(readFileSync(file, "utf8"), "ts");
      const re =
        /:\s*(?:ReactionEffect|TargetedEffect<\s*"[a-z_]+"\s*>)\s*=\s*\{/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(src))) {
        const body = src.slice(m.index, src.indexOf("\n};", m.index) + 3);
        const key = /key:\s*"([a-z_]+)"/.exec(body)?.[1];
        if (!key) throw new Error(`An effect with no key in ${file}`);
        out.push({ file, key, body });
      }
    }
  }
  return out;
})();

describe("every built-in reaction applies through a door", () => {
  it("finds the effects it checks (an empty scan is a blind guard)", () => {
    expect(declarations.length).toBeGreaterThanOrEqual(2);
  });

  it("every built-in rule's effect is declared exactly once", () => {
    for (const r of BUILT_IN_REACTIONS) {
      const found = declarations.filter((d) => d.key === r.do.effect);
      expect(
        found.map((d) => relative(BACKEND_ROOT, d.file)),
        `${r.id} → ${r.do.effect}`
      ).toHaveLength(1);
    }
  });

  it("every effect a rule can name (ReactionDo, declared rules included) is declared exactly once", () => {
    // The union parsed to something: an empty parse is a blind guard.
    expect(DO_KEYS).toEqual(
      expect.arrayContaining(["meet_outcomes", "pause_session", "roll_up"])
    );
    for (const key of DO_KEYS) {
      const found = declarations.filter((d) => d.key === key);
      expect(
        found.map((d) => relative(BACKEND_ROOT, d.file)),
        `ReactionDo "${key}"`
      ).toHaveLength(1);
    }
  });

  it("sees the explicit-target effects too (a scan blind to one form is a blind guard)", () => {
    expect(
      declarations.filter((d) => d.key === "resume").map((d) => d.body)
    ).toEqual([expect.stringContaining("resumeHeldThing(")]);
  });

  it("every effect moves through a status door (an act: its own door), and holds no raw write", () => {
    for (const d of declarations) {
      const where = `${d.key} (${relative(BACKEND_ROOT, d.file)})`;
      expect(
        DOORS.some((door) => new RegExp(`\\b${door}\\(`).test(d.body)),
        `${where} calls none of: ${DOORS.join(", ")}`
      ).toBe(true);
      for (const raw of RAW_WRITE) {
        expect(raw.test(d.body), `${where} writes raw: ${raw}`).toBe(false);
      }
    }
  });

  it("the files that declare effects, and the reactor itself, write nothing raw", () => {
    const files = new Set([...declarations.map((d) => d.file), WORKER]);
    for (const file of files) {
      const src = stripComments(readFileSync(file, "utf8"), "ts");
      for (const raw of RAW_WRITE) {
        expect(
          raw.test(src),
          `${relative(BACKEND_ROOT, file)} writes raw: ${raw}`
        ).toBe(false);
      }
    }
  });
});
