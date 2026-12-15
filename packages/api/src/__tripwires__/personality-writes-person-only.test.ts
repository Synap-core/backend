/**
 * TRIPWIRE — a personality is a PROMPT SURFACE: in slice 1 only a person
 * writes it (design 880e6ec7; the precedent of the channel agentConfig
 * overlay, `channel-agent-config-prompt-surface.test.ts`).
 *
 * Synap AI wears a personality's instructions on every turn that picks it, so
 * durable text in `personalities` reaches a system prompt. Slice 1 has no AI
 * write door: the table is written only through `personalities.upsert` /
 * `archive`, Kratos-session tRPC procedures no API key reaches. This test
 * states it, from the code itself:
 *   1. exactly ONE source file writes the table
 *      (`services/personalities/personalities.ts`);
 *   2. its write functions are called only from `routers/personalities.ts`;
 *   3. no procedure of that router is key-reachable (none carries the API-key
 *      middleware), and the Hub tRPC router does not mount it.
 *
 * ONE OBJECT (0506): duties merged into personalities, so two more writes
 * reach the table, both a person's:
 *   4. a pod-wide personality added as a DUTY (`insertPodPersonality`) is
 *      written only by the duty door (`services/agent-duties.ts`), whose
 *      `insertPodDuty` is called only there (a person's add, signed in) and
 *      by the `agentDuty/create` executor (the person's approval of an
 *      agent's proposal);
 *   5. what an agent can also be (`agent_personalities`) is written by ONE
 *      file (`services/personalities/agent-personalities.ts`), whose write
 *      functions are called only from the person's door;
 *   6. ONE AGENT PER PROGRAM PER COMPUTER (0530): a role asked when an agent
 *      is found or made is WORN by it (`wearAgentRole`) instead of making a
 *      second agent. Only the identity door calls it
 *      (`services/agent-identity-service.ts`, `findOrCreateServiceAgentUser`),
 *      whose role-carrying callers already set the agent's DEFAULT before
 *      0530 (a new agent's `agent_role`): the person's click, an approval,
 *      or the request a person's computer files for their approval. It only
 *      links a personality the person can already wear; it writes no text.
 *
 * If this fails because an AI write door is being added: route it through
 * `checkPermissionOrPropose` with gate doors, their executors and a shared
 * proposal reading (the readings ratchet), then rewrite this test for it.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join, relative } from "path";
import { personalitiesRouter } from "../routers/personalities.js";
import { hubProtocolRouter } from "../routers/hub-protocol/index.js";
import { apiKeyMiddleware } from "../middleware/api-key-auth.js";

const SRC = join(process.cwd(), "src");
const WRITER = "services/personalities/personalities.ts";
const DOOR = "routers/personalities.ts";
const DUTY_DOOR = "services/agent-duties.ts";
const DUTY_APPROVAL = "routers/proposals/executors/agent-duty.ts";
const AGENT_WRITER = "services/personalities/agent-personalities.ts";
const IDENTITY_DOOR = "services/agent-identity-service.ts";

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const p = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(p, acc);
    else if (
      entry.name.endsWith(".ts") &&
      !entry.name.endsWith(".test.ts") &&
      !entry.name.endsWith(".d.ts")
    )
      acc.push(p);
  }
  return acc;
}

const files = sourceFiles(SRC).map((f) => ({
  rel: relative(SRC, f).split("\\").join("/"),
  text: readFileSync(f, "utf8"),
}));

describe("tripwire: personalities are written by a person only", () => {
  it("scans the real source tree (non-vacuity)", () => {
    expect(files.length).toBeGreaterThan(500);
    expect(files.some((f) => f.rel === WRITER)).toBe(true);
  });

  it("exactly one file writes the personalities table", () => {
    const writers = files
      .filter((f) =>
        /\.(insert|update|delete)\(\s*personalities\s*\)/.test(f.text)
      )
      .map((f) => f.rel)
      .sort();
    expect(writers).toEqual([WRITER]);
  });

  it("its write functions are called only from the person's door", () => {
    const callers = files
      .filter((f) => f.rel !== WRITER)
      .filter((f) => /\bapplyPersonality(Upsert|Archive)\b/.test(f.text))
      .map((f) => f.rel)
      .sort();
    expect(callers).toEqual([DOOR]);
  });

  it("a duty reaches the table only through the duty door (0506)", () => {
    const callers = (re: RegExp, except: string) =>
      files
        .filter((f) => f.rel !== except && re.test(f.text))
        .map((f) => f.rel)
        .sort();
    expect(callers(/\binsertPodPersonality\b/, WRITER)).toEqual([DUTY_DOOR]);
    expect(callers(/\binsertPodDuty\b/, DUTY_DOOR)).toEqual([DUTY_APPROVAL]);
  });

  it("exactly one file writes agent_personalities, called only from the person's door", () => {
    const writers = files
      .filter((f) =>
        /\.(insert|update|delete)\(\s*agentPersonalities\s*\)/.test(f.text)
      )
      .map((f) => f.rel)
      .sort();
    expect(writers).toEqual([AGENT_WRITER]);
    const callers = files
      .filter((f) => f.rel !== AGENT_WRITER)
      .filter((f) =>
        /\b(setAgentDefaultPersonality|addAgentPersonality|removeAgentPersonality)\b/.test(
          f.text
        )
      )
      .map((f) => f.rel)
      .sort();
    expect(callers).toEqual([DOOR]);
  });

  it("a role is worn at find-or-create only through the identity door (0530)", () => {
    const callers = files
      .filter((f) => f.rel !== AGENT_WRITER)
      .filter((f) => /\bwearAgentRole\b/.test(f.text))
      .map((f) => f.rel)
      .sort();
    expect(callers).toEqual([IDENTITY_DOOR]);
  });

  it("no personalities procedure is key-reachable, and the Hub does not mount it", () => {
    const keyMw = (apiKeyMiddleware as unknown as { _middlewares: unknown[] })
      ._middlewares;
    const procedures = Object.entries(
      (personalitiesRouter as unknown as { _def: { procedures: object } })._def
        .procedures as Record<string, { _def: { middlewares?: unknown[] } }>
    );
    expect(procedures.map(([name]) => name).sort()).toEqual([
      "addToAgent",
      "archive",
      "forAgent",
      "get",
      "list",
      "removeFromAgent",
      "setAgentDefault",
      "upsert",
      "usedBy",
    ]);
    const keyed = procedures
      .filter(([, p]) =>
        (p._def.middlewares ?? []).some((m) => keyMw.includes(m))
      )
      .map(([name]) => name);
    expect(keyed).toEqual([]);
    const hubPaths = Object.keys(
      (hubProtocolRouter as unknown as { _def: { procedures: object } })._def
        .procedures
    );
    expect(hubPaths.filter((p) => p.startsWith("personalities."))).toEqual([]);
  });
});
