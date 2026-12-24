/**
 * TRIPWIRE — an approval that names what it made says what KIND it is.
 *
 * `data.landed` (what Needs-you, `/open/<proposalId>`, the browser review card
 * and the agent's reply show as "what this approval made") is stamped from the
 * executor's result by `landedOfResult` (`services/proposals/stamp-landed.ts`):
 * its `primaryId`, under `primaryKind`, else under the proposal's target type.
 * When the target type is no landed kind (`surface`, `apiKey`, `share`, …) and
 * the executor says no `primaryKind`, the id is DROPPED: the approval applied,
 * and the receipt says it made nothing. Shipped: an approved `surface/create`
 * with a document body read `landed: []` while its document existed under the
 * surface id (ticket 887ed5).
 *
 * The rule: an executor whose result carries a `primaryId` the stamp cannot
 * place by its key's target type must say `primaryKind`: a landed kind, or
 * `null` (it names no object a person opens: a key, a run).
 *
 * HOW IT IS READ (nothing hand-listed):
 *   - the executors: the LIVE registry after `registerApproveExecutors()`,
 *     each with the file that registered it (the caller of `register`);
 *   - "the stamp cannot place it": the real `landedOfResult` run on the key's
 *     target and verb with a `primaryId` and no `primaryKind` (a removal lands
 *     nothing either way and is skipped; a key with no target type, or a
 *     wildcard, is placed by a row the key does not know, so it must say);
 *   - "carries a primaryId / says primaryKind": the executor's own `execute`
 *     source plus every top-level function of its module, and of the modules
 *     it imports relatively, that the code calls, transitively.
 *
 * LIMIT: a source read, so a `primaryKind` written for another branch of the
 * same executor counts; the behaviour of one executor is proven end to end by
 * its own test (`executors/surface.landed.pglite.test.ts`).
 *
 * `KNOWN_UNPLACED` only shrinks: an entry that now says its kind (or is gone)
 * fails until it is removed.
 */

import { describe, it, expect, beforeAll } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  proposalExecRegistry,
  type ProposalExecutor,
} from "../routers/proposals/execution-registry.js";
import { landedOfResult } from "../services/proposals/stamp-landed.js";
import { landedRoleOf } from "@synap-core/types/proposals/landed";

/**
 * Executors that drop their `primaryId` today, each with what it names. Fix
 * one by returning `primaryKind` (a landed kind, or null), then remove it here.
 */
const KNOWN_UNPLACED: Record<string, string> = {
  "apiKey/create": "an API key id; a key is no object a person opens: null.",
  "apiKey/update": "a rotated API key id: null.",
  "app/connect": "an app id; `app` is no landed kind.",
  "library/organize": "a library group id; `library` is no landed kind.",
  "profile/change_scope": "a kind (profile) id; `profile` is no landed kind.",
  "profile/declare_lifecycle": "a kind (profile) id.",
  "profile/grant_access": "a kind (profile) id.",
  "profile/merge": "a kind (profile) id.",
  "profile/retire": "a kind (profile) id.",
  "property_def/change_lifecycle_options":
    "a property def id; `property` is no landed kind.",
  "property_def/retire": "a property def id.",
  "share/create": "a site or share id; `share` is no landed kind.",
  "trusted_issuer/trusted_issuer.widen_scopes":
    "a trusted issuer id; no landed kind.",
  "webhook/inbound_source.connect":
    "an inbound source id; `webhook` is no landed kind.",
};

const SOME_UUID = "00000000-0000-4000-8000-000000000001";

const fileOf = new Map<ProposalExecutor, string>();

/** The first frame outside the registry: the module that registered it. */
function registeringFile(stack: string | undefined): string | null {
  for (const line of (stack ?? "").split("\n").slice(1)) {
    const m = line.replace("file://", "").match(/(\/[^\s()?]+\.ts)(?::\d+)*/);
    if (!m) continue;
    if (m[1].endsWith("/execution-registry.ts")) continue;
    if (m[1] === __filename) continue;
    return m[1];
  }
  return null;
}

const TOP_LEVEL_START =
  /^(?:export\s+)?(?:(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)|const\s+([A-Za-z_$][\w$]*)\s*[:=])/;

/** A module's top-level functions and consts, by name. */
function topLevelChunks(file: string): Map<string, string> {
  const lines = readFileSync(file, "utf8").split("\n");
  const out = new Map<string, string>();
  let name: string | null = null;
  let buf: string[] = [];
  const flush = () => {
    if (name) out.set(name, buf.join("\n"));
    name = null;
    buf = [];
  };
  for (const line of lines) {
    // Any line at column 0 that does not close a block starts the next one.
    if (/^[^\s})\]]/.test(line)) {
      flush();
      const m = line.match(TOP_LEVEL_START);
      if (m) name = m[1] ?? m[2] ?? null;
    }
    if (name) buf.push(line);
  }
  flush();
  return out;
}

/** The module's own chunks, then those of the modules it imports by path. */
function reachableChunks(file: string): Map<string, string> {
  const src = readFileSync(file, "utf8");
  const chunks = new Map<string, string>();
  for (const m of src.matchAll(
    /import\s*\{([^}]*)\}\s*from\s*"(\.{1,2}\/[^"]+)\.js"/g
  )) {
    const target = join(dirname(file), `${m[2]}.ts`);
    if (!existsSync(target)) continue;
    const names = new Set(
      m[1]
        .split(",")
        .map(
          (s) =>
            s
              .replace(/^\s*type\s+/, "")
              .trim()
              .split(/\s+as\s+/)[0]
        )
        .filter(Boolean)
    );
    for (const [name, text] of topLevelChunks(target)) {
      if (names.has(name)) chunks.set(name, text);
    }
  }
  for (const [name, text] of topLevelChunks(file)) chunks.set(name, text);
  return chunks;
}

/** `execute` plus every reachable function it calls, transitively. */
function executorSource(ex: ProposalExecutor): string {
  const file = fileOf.get(ex)!;
  const chunks = reachableChunks(file);
  const texts = [ex.execute.toString()];
  const seen = new Set<string>();
  for (let i = 0; i < texts.length; i++) {
    for (const m of texts[i].matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)) {
      const name = m[1];
      if (seen.has(name) || !chunks.has(name)) continue;
      seen.add(name);
      texts.push(chunks.get(name)!);
    }
  }
  return texts.join("\n");
}

/** The stamp drops a bare `primaryId` for this key (a removal never stamps). */
function stampCannotPlace(key: string): boolean {
  const slash = key.indexOf("/");
  const targetType = slash < 0 ? null : key.slice(0, slash);
  const proposalType = slash < 0 ? key : key.slice(slash + 1);
  if (!landedRoleOf({ proposalType })) return false;
  if (targetType === null || targetType.includes("*")) return true;
  return (
    landedOfResult({ targetType, proposalType }, { primaryId: SOME_UUID })
      .length === 0
  );
}

const carriesPrimaryId = (src: string) => /\bprimaryId\b/.test(src);
const saysPrimaryKind = (src: string) => /\bprimaryKind\b/.test(src);

let executors: ProposalExecutor[] = [];

beforeAll(async () => {
  const register = proposalExecRegistry.register.bind(proposalExecRegistry);
  proposalExecRegistry.register = (ref: ProposalExecutor) => {
    if (!fileOf.has(ref)) {
      const file = registeringFile(new Error().stack);
      if (file) fileOf.set(ref, file);
    }
    register(ref);
  };
  const { registerApproveExecutors } =
    await import("../routers/proposals/approve-executors.js");
  registerApproveExecutors();
  executors = proposalExecRegistry.getAll();
}, 120_000);

describe("approval executors name the kind of what they made", () => {
  it("reads the live registry, and knows where each executor lives", () => {
    expect(executors.length).toBeGreaterThan(100);
    const lost = executors
      .filter((ex) => !fileOf.has(ex) || !existsSync(fileOf.get(ex)!))
      .map((ex) => ex.key);
    expect(lost).toEqual([]);
    expect(
      fileOf.get(proposalExecRegistry.resolveExact("surface/create")!)
    ).toMatch(/\/routers\/proposals\/executors\/surface\.ts$/);
  });

  it("the reading follows a delegated body and asks the real stamp", () => {
    // `cell/define` returns its kind from a helper its `execute` calls.
    const cell = proposalExecRegistry.resolveExact("cell/define")!;
    expect(saysPrimaryKind(cell.execute.toString())).toBe(false);
    expect(saysPrimaryKind(executorSource(cell))).toBe(true);
    // The stamp places a document by its target; a surface it cannot.
    expect(stampCannotPlace("document/create")).toBe(false);
    expect(stampCannotPlace("surface/create")).toBe(true);
    expect(stampCannotPlace("surface/detach")).toBe(false);
  });

  it("every executor whose primaryId the stamp cannot place says primaryKind", () => {
    const atRisk = executors.filter(
      (ex) => stampCannotPlace(ex.key) && carriesPrimaryId(executorSource(ex))
    );
    // A reader that stopped matching reads as "nothing at risk".
    expect(atRisk.length).toBeGreaterThanOrEqual(10);
    const unplaced = atRisk
      .filter((ex) => !saysPrimaryKind(executorSource(ex)))
      .map((ex) => ex.key)
      .filter((key) => !(key in KNOWN_UNPLACED))
      .sort();
    expect(
      unplaced,
      "these executors return a primaryId the landed stamp drops: return primaryKind (a landed kind, or null)"
    ).toEqual([]);
  });

  it("the known list only shrinks", () => {
    const stale = Object.keys(KNOWN_UNPLACED).filter((key) => {
      const ex = proposalExecRegistry.resolveExact(key);
      if (!ex) return true;
      const src = executorSource(ex);
      return (
        !stampCannotPlace(key) || !carriesPrimaryId(src) || saysPrimaryKind(src)
      );
    });
    expect(stale, "now placed or gone: remove from KNOWN_UNPLACED").toEqual([]);
  });
});
