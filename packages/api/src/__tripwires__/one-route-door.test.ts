import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join, relative } from "path";

/**
 * TRIPWIRE — "which agent takes this work" has ONE door: `route()`
 * (`services/agent-dispatch/route.ts`).
 *
 * Before it, three doors each had their own picker and they disagreed: the run
 * executor's `chooseRunAgent`, give-to-agent's reach/ownership branches, and
 * the chat room's IS `routeTeammate` (an AI choosing who answers — retired by
 * founder decision 2026-10-13: when several agents fit, the PERSON chooses).
 *
 * What this pins, over every non-test `.ts` file in api/src (the set is
 * globbed, so a new file joins the scan by existing):
 *   1. The pick floors — `listDispatchableAgentIds(` (the owner's pool) and
 *      `ownedAgentIds(` (the dispatch ownership floor) — are CALLED only in
 *      route.ts. A door that calls them is re-deriving the pick.
 *   2. Nothing calls `.routeTeammate(` — the AI picker stays gone.
 *
 *   3. An AI handing a SESSION to another agent asks the route first: the
 *      hand-off gate (`agent-hand-off.ts`) calls `route()` with
 *      `HAND_OFF_ACCEPT` BEFORE governance, the approval executor re-asks it
 *      before the roster write, and the roster an AI reads to choose
 *      (`agents-for-handoff.ts`) answers with the same accept through
 *      `namedVerdicts` (the selector rung `route()` itself uses).
 *   4. The same for a GOAL (W3): the `track/assign_agent` executor writes
 *      through `applyTrackParticipantChange`, which plans (asking the route
 *      for an agent principal) before its insert. Granularity is the function
 *      body: it does not see WHICH branch of `planChange` asks the route.
 *
 * What it does NOT see: a door that re-implements a pick from raw SQL without
 * these helpers, and pickers outside api/src. `agentsOperatedBy` is not pinned:
 * it also answers "who can see this roster" for display (give-to-agent's line,
 * the agent-users router, the answer loop), which is not a pick. For (3): a
 * staffing door that writes the roster without `gateAgentHandOff` — the
 * person's own door (tRPC `attachAgent`, relay's and pod admin's) skips the
 * governance gate on purpose, and asks the route through
 * `sessionHandOffRefusal` instead.
 */

const ROUTE = "services/agent-dispatch/route.ts";
/** Where the floors are DEFINED (the definition line is not a call). */
const DEFINITIONS = "services/agent-dispatch/agent-binding.ts";

const HAND_OFF_GATE = "services/focus-sessions/agent-hand-off.ts";
const HAND_OFF_ROSTER = "services/agent-dispatch/agents-for-handoff.ts";
/** The goal hand-off's one write path (W3). */
const TRACK_PARTICIPANTS_DOOR = "services/tracks/track-participants.ts";

const PICK_CALL = /\b(listDispatchableAgentIds|ownedAgentIds)\s*\(/g;
const DEFINITION =
  /\bfunction\s+(listDispatchableAgentIds|ownedAgentIds)\s*\(/g;
const AI_PICKER = /\.routeTeammate\s*\(/;

function tsFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const p = join(dir, entry.name);
    if (entry.isDirectory()) tsFiles(p, acc);
    else if (
      entry.name.endsWith(".ts") &&
      !entry.name.endsWith(".test.ts") &&
      !entry.name.endsWith(".d.ts")
    ) {
      acc.push(p);
    }
  }
  return acc;
}

/** Calls, not definitions: count matches minus the `function name(` lines. */
function pickCalls(src: string): number {
  return (
    (src.match(PICK_CALL)?.length ?? 0) - (src.match(DEFINITION)?.length ?? 0)
  );
}

const srcRoot = join(process.cwd(), "src");
const files = tsFiles(srcRoot).map((f) => ({
  rel: relative(srcRoot, f),
  src: readFileSync(f, "utf8"),
}));

describe("tripwire: one route door", () => {
  it("the scan is real (non-vacuity)", () => {
    expect(files.length).toBeGreaterThan(500);
    // The patterns still see what they hunt.
    expect(pickCalls("await ownedAgentIds(owner, ids)")).toBe(1);
    expect(pickCalls("export async function ownedAgentIds(\n")).toBe(0);
    expect(AI_PICKER.test("client.routeTeammate({")).toBe(true);
    // The door itself is seen calling both floors.
    const route = files.find((f) => f.rel === ROUTE);
    expect(route).toBeDefined();
    expect(route!.src).toMatch(/listDispatchableAgentIds\s*\(/);
    expect(route!.src).toMatch(/ownedAgentIds\s*\(/);
    expect(files.some((f) => f.rel === DEFINITIONS)).toBe(true);
  });

  it("only route() calls the pick floors", () => {
    const offenders = files
      .filter((f) => f.rel !== ROUTE && pickCalls(f.src) > 0)
      .map((f) => f.rel);
    expect(offenders).toEqual([]);
  });

  it("no door asks an AI to pick the agent", () => {
    const offenders = files
      .filter((f) => AI_PICKER.test(f.src))
      .map((f) => f.rel);
    expect(offenders).toEqual([]);
  });
});

describe("tripwire: handing a session to an agent asks the route", () => {
  const src = (rel: string) => {
    const f = files.find((x) => x.rel === rel);
    expect(f, `${rel} is missing`).toBeDefined();
    return f!.src;
  };

  /** One exported function's source: its header up to the next top-level `export`. */
  const fnOf = (file: string, header: string) => {
    const start = file.indexOf(header);
    expect(start, `${header} is missing`).toBeGreaterThan(-1);
    const end = file.indexOf("\nexport ", start + header.length);
    return file.slice(start, end === -1 ? undefined : end);
  };

  it("the gate asks route() with the hand-off reaches, before governance", () => {
    const gate = src(HAND_OFF_GATE);
    const refusal = fnOf(gate, "export async function handOffRefusalOf(");
    expect(refusal).toMatch(/await route\(\{[^}]*accept: HAND_OFF_ACCEPT/);
    // The gate asks the session's refusal, which is `handOffRefusalOf`
    // (the route above) with the session's work shape: one rule per door.
    const session = fnOf(gate, "export async function sessionHandOffRefusal(");
    expect(session.indexOf("handOffRefusalOf(")).toBeGreaterThan(-1);
    const body = fnOf(gate, "export async function gateAgentHandOff(");
    // Bounded: the slice stops before the next door (the removal gate also
    // calls checkPermissionOrPropose).
    expect(body).not.toMatch(/export async function gateAgentRemoval/);
    const asked = body.indexOf("sessionHandOffRefusal(");
    const governed = body.indexOf("checkPermissionOrPropose(");
    expect(asked).toBeGreaterThan(-1);
    expect(governed).toBeGreaterThan(-1);
    expect(asked).toBeLessThan(governed);
  });

  it("approving a hand-off re-asks it before the roster write", () => {
    // Derived: every executor registered for the hand-off proposal.
    const approvers = files.filter((f) =>
      /key:\s*"focus_session\/assign_agent"/.test(f.src)
    );
    expect(approvers.map((f) => f.rel)).toHaveLength(1);
    const body = approvers[0]!.src.slice(
      approvers[0]!.src.search(/key:\s*"focus_session\/assign_agent"/)
    );
    const asked = body.indexOf("handOffRefusal(");
    expect(asked).toBeGreaterThan(-1);
    expect(asked).toBeLessThan(body.indexOf("attachSessionAgent("));
  });

  it("handing a GOAL to an agent re-asks the route before the participant row is written (W3)", () => {
    // Derived: every executor registered for the goal hand-off.
    const approvers = files.filter((f) =>
      /key:\s*"track\/assign_agent"/.test(f.src)
    );
    expect(approvers.map((f) => f.rel)).toHaveLength(1);
    const executor = approvers[0]!.src.slice(
      approvers[0]!.src.search(/key:\s*"track\/assign_agent"/)
    );
    expect(executor.indexOf("applyTrackParticipantChange(")).toBeGreaterThan(
      -1
    );
    // The one write path plans (route included) BEFORE it writes.
    const door = src(TRACK_PARTICIPANTS_DOOR);
    const plan = door.slice(door.indexOf("async function planChange("));
    expect(plan).toMatch(/^async function planChange\(/);
    expect(plan.indexOf("handOffRefusal(")).toBeGreaterThan(-1);
    const apply = door.slice(
      door.indexOf("export async function applyTrackParticipantChange(")
    );
    expect(apply).toMatch(
      /^export async function applyTrackParticipantChange\(/
    );
    const planned = apply.indexOf("planChange(");
    expect(planned).toBeGreaterThan(-1);
    expect(planned).toBeLessThan(apply.indexOf(".insert(trackParticipants)"));
    // And the direct door's agent→agent add goes through THE gate.
    const gate = door.slice(
      door.indexOf("export async function changeTrackParticipants(")
    );
    expect(gate.indexOf("gateAgentHandOff(")).toBeGreaterThan(-1);
  });

  it("the roster an AI chooses from answers with the same accept and rung", () => {
    expect(src(HAND_OFF_ROSTER)).toMatch(
      /namedVerdicts\(\s*\{[^}]*accept: HAND_OFF_ACCEPT/
    );
    // The selector rung of route() IS namedVerdicts.
    expect(src(ROUTE)).toMatch(
      /await namedVerdicts\(work, \[id\], roomMembers\)/
    );
  });
});
