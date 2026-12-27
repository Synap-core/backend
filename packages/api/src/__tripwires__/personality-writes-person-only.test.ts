/**
 * TRIPWIRE — a personality is a PROMPT SURFACE: only a person writes it
 * (design 880e6ec7; the precedent of the channel agentConfig overlay,
 * `channel-agent-config-prompt-surface.test.ts`).
 *
 * Synap AI wears a personality's instructions on every turn that picks it, so
 * durable text in `personalities` reaches a system prompt. A person writes it
 * through `personalities.upsert` / `archive`, Kratos-session tRPC procedures
 * no API key reaches; an AGENT only proposes (decision 689e87e9), and its
 * proposal is applied by the person's approval. This test states it, from the
 * code itself:
 *   1. exactly ONE source file writes the table
 *      (`services/personalities/personalities.ts`);
 *   2. its write functions are called only from `routers/personalities.ts`
 *      and the approval of an agent's proposal
 *      (`routers/proposals/executors/personality.ts`, registered for the three
 *      `personality/*` doors only);
 *   3. no procedure of that router is key-reachable (none carries the API-key
 *      middleware), and the Hub tRPC router does not mount it;
 *   4b. an agent's door (`services/personalities/propose-personality.ts`, the
 *      MCP tools and Hub routes) files through the gate, under the three
 *      personality doors only, and each of them is on the human-gate floor
 *      (`HUMAN_GATE_EVENT_KEYS`): no grant, rule or pod setting applies one.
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
 *      second agent, and only on its PERSON's decision. `wearAgentRole` is
 *      called only inside `wearDecidedRole` (the identity service), and that
 *      only from a person's decision: pod admin's add click
 *      (`addAgentToComputer`, a signed-in tRPC door), the device flow's mint
 *      of a request the person approved (`mintForApprovedRequest`), the
 *      approval of a connection by the agent's person
 *      (`approvePendingAgentKey`; a pod admin's approval files an
 *      `agent/wear_role` request instead) or of an `agent/wear_role` request
 *      (its executor, the agent's person only), and `/setup/agent` asked by
 *      an operator credential: an issuer JWT, the provisioning token or a
 *      `setup.agent` key held for a pod admin (`wornNow`, which refuses a
 *      computer's or person's key, `api_key_surface`). The
 *      identity door itself (`findOrCreateServiceAgentUser`,
 *      `provisionSurfaceAgentKey`) wears nothing, so no key route reaches it
 *      through them. Transitively: no Hub route reaches the click, and the
 *      Hub routes that approve a connection act for a signed-in person
 *      (`resolveKratosPodUserId`). It only links a personality the person
 *      can already wear; it writes no text.
 *
 * A MARKETPLACE TEMPLATE'S personalities (founder, 26 Dec 2026, option A:
 * "The install approval covers it. One card showing each personality's full
 * words. Marketplace templates only, pod-wide. An API key install never
 * writes one."):
 *   7. `installPackagePersonalities` (in the one writer file) is called only
 *      by the template install of `services/capabilities/marketplace-install.ts`,
 *      once, under a person's presence (their click, or their approval of the
 *      request whose card showed the words); a key's install writes none
 *      (`marketplace-install.template-personalities.test.ts` proves it).
 *
 * If this fails because another AI write door is being added: route it
 * through `propose-personality.ts` (the gate, the floor, the executor), never
 * around it.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join, relative } from "path";
import { personalitiesRouter } from "../routers/personalities.js";
import { hubProtocolRouter } from "../routers/hub-protocol/index.js";
import { apiKeyMiddleware } from "../middleware/api-key-auth.js";
import { HUMAN_GATE_EVENT_KEYS } from "@synap/governance-policy";

const SRC = join(process.cwd(), "src");
const WRITER = "services/personalities/personalities.ts";
const DOOR = "routers/personalities.ts";
const DUTY_DOOR = "services/agent-duties.ts";
const DUTY_APPROVAL = "routers/proposals/executors/agent-duty.ts";
const APPROVAL = "routers/proposals/executors/personality.ts";
const AGENT_ASK = "services/personalities/propose-personality.ts";
const AGENT_WRITER = "services/personalities/agent-personalities.ts";
const IDENTITY_DOOR = "services/agent-identity-service.ts";
/** A marketplace template's install (founder, 26 Dec 2026, option A). */
const TEMPLATE_INSTALL = "services/capabilities/marketplace-install.ts";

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

  it("its write functions are called only from the person's door and the approval", () => {
    const callers = files
      .filter((f) => f.rel !== WRITER)
      .filter((f) => /\bapplyPersonality(Upsert|Archive)\b/.test(f.text))
      .map((f) => f.rel)
      .sort();
    expect(callers).toEqual([DOOR, APPROVAL].sort());
    // The approval is registered for the three personality doors, nothing else.
    const approval = fileText(APPROVAL);
    expect(
      [...approval.matchAll(/key:\s*"([^"]+)"/g)].map((m) => m[1]).sort()
    ).toEqual([
      "personality/archive",
      "personality/create",
      "personality/update",
    ]);
  });

  it("an agent only files through the gate, on doors that always wait for a person (4b)", () => {
    const ask = fileText(AGENT_ASK);
    // Every gate call names a personality door; each door is floored.
    const doors = [
      ...ask.matchAll(
        /checkPermissionOrPropose\(\{[\s\S]*?subjectType:\s*"([^"]+)",\s*action:\s*"([^"]+)"/g
      ),
    ].map((m) => `${m[1]}.${m[2]}`);
    expect(doors.sort()).toEqual([
      "personality.archive",
      "personality.create",
      "personality.update",
    ]);
    for (const key of doors) expect(HUMAN_GATE_EVENT_KEYS, key).toContain(key);
    // Who files: the MCP tools and the Hub routes, never a write of their own.
    const filers = files
      .filter((f) => f.rel !== AGENT_ASK)
      .filter((f) =>
        /\bproposePersonality(Create|Update|Archive)\(/.test(f.text)
      )
      .map((f) => f.rel)
      .sort();
    expect(filers).toEqual([
      "routers/hub-protocol/rest/personalities.ts",
      "routers/mcp/handlers/personality.ts",
    ]);
  });

  it("a template's personalities reach the table only through the marketplace template install (founder, 26 Dec 2026, option A)", () => {
    // Defined in the one writer file, nowhere else.
    expect(fileText(WRITER)).toMatch(
      /export async function installPackagePersonalities\(/
    );
    const callers = files
      .filter((f) => f.rel !== WRITER)
      .filter((f) => /\binstallPackagePersonalities\b/.test(f.text))
      .map((f) => f.rel)
      .sort();
    expect(callers).toEqual([TEMPLATE_INSTALL]);
    // One call, in the template install, under the person's presence.
    const install = fileText(TEMPLATE_INSTALL);
    expect(calls(install, "installPackagePersonalities")).toBe(1);
    expect(install).toMatch(
      /const personalityPresence: EnableOnInstall = input\.agentUserId\s*\?\s*"none"\s*:\s*\(input\.enableOnInstall \?\? "none"\);/
    );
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

  // ── 0530: a role is worn only on the person's decision ──────────────────

  /**
   * The body of the function (or arrow) `name` declares in `text`: past its
   * parameter list, the first `{` outside a type's angle brackets, to its
   * matching `}`. Empty when `name` is not declared.
   */
  const bodyOf = (text: string, name: string): string => {
    const at = text.search(
      new RegExp(`(function\\s+${name}\\s*\\(|const\\s+${name}\\s*=)`)
    );
    if (at < 0) return "";
    let i = text.indexOf("(", at);
    let depth = 0;
    for (; i < text.length; i++) {
      if (text[i] === "(") depth++;
      else if (text[i] === ")" && --depth === 0) break;
    }
    let angle = 0;
    for (i++; i < text.length; i++) {
      if (text[i] === "=" && text[i + 1] === ">") {
        i++;
        continue;
      }
      if (text[i] === "<") angle++;
      else if (text[i] === ">") angle--;
      else if (text[i] === "{" && angle === 0) break;
    }
    const open = i;
    depth = 0;
    for (; i < text.length; i++) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}" && --depth === 0) return text.slice(open, i + 1);
    }
    return "";
  };
  const fileText = (rel: string) => files.find((f) => f.rel === rel)!.text;
  const calls = (text: string, name: string) =>
    (text.match(new RegExp(`\\b${name}\\(`, "g")) ?? []).length;

  /** Every person's decision that may wear a role, and the function it is in. */
  const DECIDED = {
    "services/agent-add.ts": "addAgentToComputer",
    "services/machine-connect.ts": "mintForApprovedRequest",
    "services/agent-connect.ts": "approvePendingAgentKey",
    "routers/proposals/executors/agent.ts": "registerAgentExecutors",
    "routers/hub-protocol/rest/setup.ts": "wornNow",
  } as const;

  it("wearAgentRole is called only inside wearDecidedRole (0530)", () => {
    const callers = files
      .filter((f) => f.rel !== AGENT_WRITER)
      .filter((f) => /\bwearAgentRole\b/.test(f.text))
      .map((f) => f.rel)
      .sort();
    expect(callers).toEqual([IDENTITY_DOOR]);
    const identity = fileText(IDENTITY_DOOR);
    const body = bodyOf(identity, "wearDecidedRole");
    expect(body).not.toBe("");
    expect(calls(identity, "wearAgentRole")).toBe(calls(body, "wearAgentRole"));
    expect(calls(body, "wearAgentRole")).toBe(1);
    // The identity door itself wears nothing: a key's mint never reaches it.
    for (const door of [
      "findOrCreateServiceAgentUser",
      "provisionSurfaceAgentKey",
    ]) {
      const b = bodyOf(identity, door);
      expect(b, door).not.toBe("");
      expect(b, door).not.toMatch(/\bwear(Agent|Decided)Role\b/);
    }
  });

  it("wearDecidedRole is called only from a person's decision, each in its own function (0530)", () => {
    const callers = files
      .filter((f) => f.rel !== IDENTITY_DOOR)
      .filter((f) => /\bwearDecidedRole\(/.test(f.text))
      .map((f) => f.rel)
      .sort();
    expect(callers).toEqual(Object.keys(DECIDED).sort());
    for (const [rel, fn] of Object.entries(DECIDED)) {
      const text = fileText(rel);
      const body = bodyOf(text, fn);
      expect(body, `${rel} ${fn}`).not.toBe("");
      expect(calls(body, "wearDecidedRole"), `${rel} ${fn}`).toBe(
        calls(text, "wearDecidedRole")
      );
    }
    // The executor: inside the `agent/wear_role` approval only.
    const executors = fileText("routers/proposals/executors/agent.ts");
    const wearExecutor = executors.slice(
      executors.indexOf('key: "agent/wear_role"'),
      executors.indexOf("agent / held_writes")
    );
    expect(calls(wearExecutor, "wearDecidedRole")).toBe(1);
  });

  it("no key route reaches a role being worn outside an approval (0530, transitive)", () => {
    // /setup/agent wears only for an operator credential: `wornNow` returns
    // before wearing when the ask is a key's (`requireApproval`).
    const setup = fileText("routers/hub-protocol/rest/setup.ts");
    expect(setup).toMatch(
      /const requireApproval: boolean = authMethod === "api_key_surface";/
    );
    expect(bodyOf(setup, "wornNow")).toMatch(
      /if \(!duty \|\| requireApproval\) return undefined;/
    );
    const hub = files.filter((f) => f.rel.startsWith("routers/hub-protocol/"));
    // The click is a signed-in tRPC door: no Hub route calls it.
    expect(
      hub.filter((f) => /\baddAgentToComputer\(/.test(f.text)).map((f) => f.rel)
    ).toEqual([]);
    // A Hub route that approves a connection acts for a signed-in person.
    const approving = hub.filter((f) =>
      /\bapprovePendingAgentKey\(/.test(f.text)
    );
    expect(approving.map((f) => f.rel)).toEqual([
      "routers/hub-protocol/rest/setup.ts",
    ]);
    for (const f of approving) {
      const approvers = f.text.match(/const approverId\b[^;]*;/g) ?? [];
      expect(approvers.length).toBeGreaterThan(0);
      for (const a of approvers)
        expect(a, f.rel).toMatch(/await resolveKratosPodUserId\(c\)/);
    }
    // The device mint runs only for a request the person approved.
    const device = fileText("services/machine-connect.ts");
    expect(calls(device, "mintForApprovedRequest")).toBe(1 + 1);
    const collect = bodyOf(device, "collectDeviceToken");
    expect(collect).toMatch(/\bmintForApprovedRequest\(/);
    expect(collect).toMatch(/"approved"/);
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
