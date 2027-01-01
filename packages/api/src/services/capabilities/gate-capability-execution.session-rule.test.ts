/**
 * EVERY CAPABILITY RUN OF AN AGENT IN A SESSION THAT ASKS FIRST IS HELD.
 *
 * Review (second pass on add1d29c, item 7): the run door handed the gate the
 * session's rule, but a message send (`external-dispatch.ts`, the person's
 * channel) and `/connectors/tool-execute` called the same gate without it,
 * so an `auto` approval row SENT from a forced run. The rule is now read in
 * the ONE door every API caller goes through (`gate-capability-execution.ts`),
 * so a fourth caller cannot forget it.
 *
 * The package gate is stubbed to what an approved tool with an `auto` row
 * answers (run), and to its session rung when it is handed the rule (that
 * rung is pinned in `capability-gate/src/asks-first-owner-bypass.test.ts`).
 * The door and the ONE session read run; the session row is what it sees.
 *
 * Second half, a tripwire: no API file reaches the package gate except
 * through the door (derived: every non-test .ts under packages/api/src).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  session: undefined as undefined | { metadata: Record<string, unknown> },
  readFails: false,
  packageInputs: [] as Array<Record<string, unknown>>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: {
      query: {
        focusSessions: {
          findFirst: async () => {
            if (h.readFails) throw new Error("db down");
            return h.session;
          },
        },
      },
    },
  };
});

vi.mock("@synap/capability-gate", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  gateCapabilityExecution: async (input: Record<string, unknown>) => {
    h.packageInputs.push(input);
    return input.sessionAsksFirst === true
      ? {
          decision: "propose",
          reasonCode: "SESSION_ASKS_FIRST",
          proposalType: "capability.run",
          data: {},
        }
      : { decision: "run" };
  },
}));

const { gateCapabilityExecution } =
  await import("./gate-capability-execution.js");

const send = (opts: { agent: boolean; readOnly?: boolean }) =>
  gateCapabilityExecution({
    capabilityKind: "tool",
    capabilityId: "messaging://telegram",
    tool: { id: "messaging://telegram", approved: true, createdBy: "owner-1" },
    actorUserId: opts.agent ? "agent-1" : "owner-1",
    agentUserId: opts.agent ? "agent-1" : null,
    workspaceId: null,
    sessionId: "s-1",
    playbookId: null,
    issuer: "messaging.external.send",
    ...(opts.readOnly ? { readOnly: true } : {}),
  });

beforeEach(() => {
  h.packageInputs.length = 0;
  h.session = undefined;
  h.readFails = false;
});

describe("the gate door reads the session rule for every caller", () => {
  it("an agent's send in a session that asks first is proposed (SESSION_ASKS_FIRST)", async () => {
    h.session = { metadata: { governance: { forceProposeWrites: true } } };
    const decision = await send({ agent: true });
    expect(h.packageInputs[0]).toMatchObject({ sessionAsksFirst: true });
    expect(decision).toMatchObject({
      decision: "propose",
      reasonCode: "SESSION_ASKS_FIRST",
    });
  });

  it("control: an open session lets the approval run", async () => {
    h.session = { metadata: {} };
    expect(await send({ agent: true })).toMatchObject({ decision: "run" });
    expect(h.packageInputs[0]).toMatchObject({ sessionAsksFirst: false });
  });

  it("control: a read, and the person's own send, are not held", async () => {
    h.session = { metadata: { governance: { forceProposeWrites: true } } };
    expect(await send({ agent: true, readOnly: true })).toMatchObject({
      decision: "run",
    });
    expect(await send({ agent: false })).toMatchObject({ decision: "run" });
  });

  it("a session that cannot be read holds the send (fail closed)", async () => {
    h.readFails = true;
    expect(await send({ agent: true })).toMatchObject({ decision: "propose" });
  });
});

describe("TRIPWIRE: no API caller reaches the package gate around the door", () => {
  const SRC = fileURLToPath(new URL("../../", import.meta.url));
  const DOOR = join(SRC, "services/capabilities/gate-capability-execution.ts");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        if (name !== "node_modules" && name !== "__fixtures__") walk(path);
      } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
        files.push(path);
      }
    }
  };
  walk(SRC);
  // `gateCapabilityExecution` / `decideCapabilityExecution` named in an
  // import from the package: both answer a run without the session rule.
  const BYPASS =
    /import\s*\{[^}]*\b(gateCapabilityExecution|decideCapabilityExecution)\b[^}]*\}\s*from\s*["']@synap\/capability-gate["']/;

  it("scans the API source (non-vacuity), and can still see a bypass", () => {
    expect(files.length).toBeGreaterThan(500);
    expect(files).toContain(DOOR);
    expect(
      BYPASS.test(
        'import { CAPABILITY_RUN_PROPOSAL, gateCapabilityExecution } from "@synap/capability-gate";'
      )
    ).toBe(true);
  });

  it("only the door imports the package gate", () => {
    const bypassing = files.filter(
      (f) => f !== DOOR && BYPASS.test(readFileSync(f, "utf8"))
    );
    expect(bypassing).toEqual([]);
  });
});
