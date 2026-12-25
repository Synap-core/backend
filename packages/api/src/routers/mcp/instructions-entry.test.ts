/**
 * TRIPWIRE — an ENTRY key's MCP `instructions` (V1 D4) name only tools that
 * key lists. The tool set is DERIVED from the live `tools.list()` and
 * `entryToolNames()`; the text is read back off a real `createMCPServer`, the object
 * the `initialize` response is built from.
 *
 * What it cannot see: a tool named WITHOUT backticks, or by a synonym ("define
 * a kind"). The scan reads backticked stems only — the way the reflexes name
 * every tool today.
 */

import { describe, it, expect, vi } from "vitest";

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, db: {} };
});

import {
  composeInstructions,
  createMCPServer,
  groundingBudgetBytes,
  INSTRUCTIONS_BUDGET_BYTES,
  SYNAP_INSTRUCTIONS,
} from "./index.js";
import { ENTRY_REFLEX_PROSE } from "./entry-instructions.js";
import { formatGrounding } from "./http-handler.js";
import { ONE_SPACE_PER_DOMAIN_REFLEX } from "../../services/one-space-per-domain.js";
import { tools } from "./tools/index.js";
import { definedToolNames, entryToolNames } from "./define-tool.js";
import {
  BUILDER_REF,
  TOOL_GROUP_NAMES,
  toolGroupRef,
} from "./tool-profiles.js";

const bytes = (s: string) => Buffer.byteLength(s);

const liveInstructions = (
  profile: "entry" | "full",
  grounding?: string
): string => {
  const server = createMCPServer(
    undefined,
    "u1",
    grounding,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    profile
  ) as unknown as { _instructions?: string };
  if (typeof server._instructions !== "string") {
    throw new Error(
      "SDK Server no longer exposes _instructions — update this seam"
    );
  }
  return server._instructions;
};

/** Every backticked token in `text` that names an advertised tool, as a full `synap_*` name. */
async function toolsNamedIn(text: string): Promise<string[]> {
  const advertised = new Set((await tools.list()).map((t) => t.name));
  const named = new Set<string>();
  for (const m of text.matchAll(/`([a-z_:]+)`/g)) {
    const token = m[1]!;
    const full = token.startsWith("synap_") ? token : `synap_${token}`;
    if (advertised.has(full)) named.add(full);
  }
  return [...named];
}

describe("entry-key MCP instructions", () => {
  it("name only entry tools (derived from tools.list())", async () => {
    const named = await toolsNamedIn(liveInstructions("entry"));
    // Non-vacuity: the scan sees the tools the four lines name (R5 P3).
    expect(named).toEqual(
      expect.arrayContaining([
        "synap_ask",
        "synap_start_session",
        "synap_load_skill",
      ])
    );
    const entry = new Set<string>(entryToolNames());
    expect(named.filter((n) => !entry.has(n))).toEqual([]);
  });

  it("the same scan DOES catch a text naming non-entry tools (the guard can fire)", async () => {
    const entry = new Set<string>(entryToolNames());
    const outside = (
      await toolsNamedIn("Use `remember_fact`, then `evaluate_session`.")
    ).filter((n) => !entry.has(n));
    expect(outside).toEqual(["synap_remember_fact", "synap_evaluate_session"]);
  });

  it("the full reflexes keep the one-space rule's tools, which an entry key is not told", async () => {
    // The pinned one-space reflex (one-space-per-domain.tripwire.test.ts)
    // names `file_into_project`: a full key lists it, an entry key does not,
    // so only the full text carries the line.
    const entry = new Set<string>(entryToolNames());
    const outside = (await toolsNamedIn(SYNAP_INSTRUCTIONS)).filter(
      (n) => !entry.has(n)
    );
    expect(outside).toContain("synap_file_into_project");
    expect(liveInstructions("entry")).not.toContain(
      ONE_SPACE_PER_DOMAIN_REFLEX
    );
  });

  it("teach the way to the rest: every live group as a tools: ref", () => {
    const text = liveInstructions("entry");
    for (const g of TOOL_GROUP_NAMES) expect(text).toContain(toolGroupRef(g));
    expect(text).toContain(BUILDER_REF);
    // An unlocked tool runs at once through the dispatcher (an entry tool):
    // no client is told to reconnect.
    expect(text).toContain("`call_tool({tool, arguments})`");
    expect(text).not.toMatch(/reconnect|next conversation/i);
  });

  it("point multi-step work at `start_session`, whose reply carries the loop", () => {
    const text = liveInstructions("entry");
    expect(text).toContain("`start_session`");
    expect(text).toContain("`workLoop`");
    // The loop itself left the always-on text (it is in the reply).
    expect(text).not.toContain("`wait_for_answer`");
    expect(text).not.toContain("`relay_answer`");
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(900);
  });

  // A client that reads only this text never sees START_RULE
  // (services/playbooks/start-rule.ts): its short line must say the same.
  it.each(["entry", "full"] as const)(
    "%s: a wish names the matcher, asked work starts, a question waits, a goal needs a yes",
    (profile) => {
      const line = liveInstructions(profile)
        .split("\n")
        .find((l) => l.includes("`match_playbooks`"))!;
      expect(line).toMatch(/[Aa]sked for: start/);
      expect(line).toMatch(/question[^.]*: name it, wait\./);
      expect(line).toMatch(
        /A goal \(TRACK\), project, (or )?what runs by itself: (one|a) yes first/
      );
    }
  );

  it("legacy / builder keys keep today's reflexes; entry keys get the entry text", () => {
    expect(liveInstructions("full")).toBe(SYNAP_INSTRUCTIONS);
    expect(liveInstructions("entry")).toBe(ENTRY_REFLEX_PROSE);
    expect(ENTRY_REFLEX_PROSE).not.toBe(SYNAP_INSTRUCTIONS);
  });

  it(`fit ${INSTRUCTIONS_BUDGET_BYTES} bytes with worst-case grounding (fitted to the full budget)`, () => {
    expect(groundingBudgetBytes("entry")).toBeGreaterThanOrEqual(500);
    const pod = Array.from({ length: 40 }, (_, i) => ({
      id: `${String(i).padStart(8, "0")}-aaaa-4bbb-8ccc-dddddddddddd`,
      name: `Operations and Revenue Workspace Number ${i} — Émeraude`,
      n: 10_000 - i,
    }));
    // The HTTP door fits grounding to the FULL budget; it must fit entry too.
    const fitted = formatGrounding("", pod, groundingBudgetBytes());
    expect(fitted.length).toBeGreaterThan(0);
    const live = liveInstructions("entry", fitted);
    expect(bytes(live)).toBeLessThanOrEqual(INSTRUCTIONS_BUDGET_BYTES);
    expect(live).toContain(pod[0]!.id);
    expect(composeInstructions(fitted, "entry")).toBe(live);
  });

  // 4 Nov 2026: Grok called `pod__ask` / `pod__orient` and got "Unknown tool".
  // The example read `pod__ask`: the Synap account name, while this text is
  // served verbatim by the pod's own doors, where the tool is `synap_ask`. (The
  // Control Plane rewrites this sentence and every `synap_<x>` to `pod__<x>` for
  // its own copy: synap-control-plane-api scripts/gen-pod-tools.ts.) Names come
  // from the generated door table, never hand-typed.
  it.each(["entry", "full"] as const)(
    "%s: the prefix example names the tool as this door calls it",
    (profile) => {
      const example = liveInstructions(profile).match(
        /your door may prefix them \(([^)]*)\)\./
      )?.[1];
      expect(example).toBeDefined();
      const podNames = new Set(definedToolNames());
      const named = [...example!.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
      expect(named).toContain("synap_ask");
      expect(named.filter((n) => !podNames.has(n))).toEqual([]);
    }
  );
});
