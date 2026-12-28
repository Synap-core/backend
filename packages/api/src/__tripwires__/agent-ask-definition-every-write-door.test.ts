/**
 * TRIPWIRE — no write door stores an AGENT's question DEFINITION raw.
 *
 * THE DEFECT THIS PINS: the step that files a `:::synap-ask` definition and
 * rewrites it to a reference (`materializeAskDefinitions`) had two callers,
 * Hub `createDocument` and `applyDocumentPatch`. Every other door an agent
 * reaches (the surface door, a plan's `create_document` step, the entity-body
 * writers, the `document.create` capability) stored it raw, drawing nothing
 * and reaching nobody: document 73ea9b5d. The interim contract (decision D2
 * moves filing to approval in Wave 2): FILED at those two doors, REFUSED at
 * every other (`@synap/database` `ask-definition-guard.ts`).
 *
 * WHAT IT SCANS (derived, never hand-listed): every non-test `.ts` under every
 * `packages/<pkg>/src` (a new package joins by existing). A CALLER is a file
 * that calls one of the shared writers a markdown body reaches the store
 * through: `createDocumentWithContent(`, `materializeApprovedDocument(`, or
 * an entity body `.setBody(` in TEXT mode (its argument names `text`). Each
 * caller must either go through the step (the file calls
 * `assertNoUnfiledAskDefinition(`, `unfiledAskDefinitionRefusal(`,
 * `holdsAskDefinition(` or `materializeAskDefinitions(`, or hands the approval writer the drafting
 * agent with `draftedByAgentUserId:`), or be CLASSIFIED below with the reason
 * no agent's words reach it unguarded. A new caller nobody classified is RED;
 * a classified file that no longer calls a writer is RED (stale).
 *
 * It also pins the LAST GUARD inside the two writers themselves, before
 * anything is stored: `createDocumentWithContent` and `setBody`'s text path
 * call `assertNoUnfiledAskDefinition(` ahead of their first upload / their
 * fold-back `try`.
 *
 * WHAT IT CANNOT SEE (measured, not implied):
 *  - granularity is the FILE: a second writer call added to a file that
 *    already calls the guard for its first one passes. The behavioural rows
 *    are `unfiled-ask-definition-doors.test.ts`, `ask-definition-guard.test.ts`,
 *    `entity-body-service.test.ts` and the patch approval row in
 *    `apply-document-patch.pglite.test.ts`;
 *  - that the guard runs BEFORE the door's governance gate (the behavioural
 *    surface-door row pins that one door);
 *  - a `.setBody(` whose text is passed by shorthand (`{ text }`) or spread is
 *    seen as text mode only if the word `text` appears in its argument;
 *  - an entity's INLINE body (`properties.content`) is no writer call: the
 *    entity doors that take it from a caller, `create` and `update` (the one
 *    update door: `updateMany`, Hub and REST updates write through it), are
 *    pinned below to guard it ahead of their governance gate. Another door
 *    that wrote `properties.content` from a caller's words would not be seen.
 */
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

const BACKEND = fileURLToPath(new URL("../../../..", import.meta.url));
const PACKAGES = join(BACKEND, "packages");

const CREATE_DOOR = "packages/database/src/utils/claim-document-revision.ts";
const BODY_DOOR = "packages/database/src/services/entity-body-service.ts";

/** A call, never the definition (`function name(`). */
const WRITER_CALLS: Record<string, RegExp> = {
  createDocumentWithContent: /(?<!function\s)\bcreateDocumentWithContent\s*\(/g,
  materializeApprovedDocument:
    /(?<!function\s)\bmaterializeApprovedDocument\s*\(/g,
  // `setBodyOwingFact(` is the same door, its fact owed with the write.
  "setBody(text)": /(?:\.setBody|(?<!function\s)\bsetBodyOwingFact)\s*\(/g,
};

const GUARD_MARK =
  /\bassertNoUnfiledAskDefinition\s*\(|\bunfiledAskDefinitionRefusal\s*\(|\bholdsAskDefinition\s*\(|\bmaterializeAskDefinitions\s*\(|\bdraftedByAgentUserId\s*:/;

/**
 * Callers that need no guard of their own, each with WHY no agent's words
 * reach the store through it raw. `mustContain`: the fact the reason rests on,
 * checked in the file, so the reason cannot go stale silently.
 */
const CLASSIFIED: Record<string, { reason: string; mustContain: string }> = {
  "packages/api/src/routers/documents.ts": {
    reason:
      "the person's tRPC create (main /trpc takes no key); its one agent path, the `document.create` capability, refuses first (builtin-verbs.ts, pinned below)",
    mustContain: 'provenance: { createdByKind: "human" as const }',
  },
  "packages/api/src/services/entity-body/promote-property-to-body.ts": {
    reason: "a person's gesture: an agent caller is refused (`agent_caller`)",
    mustContain: '"agent_caller"',
  },
  "packages/api/src/services/intake/stage-intake-source.ts": {
    reason:
      "a raw intake SOURCE kept byte for byte (`verbatim`), not an agent's words; the create door's guard skips verbatim on purpose",
    mustContain: "verbatim: true",
  },
  "packages/api/src/services/session-document/session-document.ts": {
    reason: "creates the session document EMPTY",
    mustContain: 'content: "",',
  },
  "packages/database/src/utils/html-page.ts": {
    reason:
      "the HTML page door: a page is not markdown, no `:::synap-ask` renders in it",
    mustContain: 'type: "html"',
  },
  "packages/database/src/utils/template-documents.ts": {
    reason:
      "catalog template documents installed by the pod (provenance `system`), not an agent's words",
    mustContain: 'createdByKind: "system"',
  },
  "packages/api/src/routers/workspaces/template-door.ts": {
    reason:
      "template seed bodies installed by the pod (provenance `system`), not an agent's words",
    mustContain: 'createdByKind: "system"',
  },
  "packages/jobs/src/workers/materializer.ts": {
    reason:
      "an approved proposal's entity body, stamped with the proposal's agent as `provenance.agentUserId`: setBody's own guard refuses it",
    mustContain: "agentUserId: proposalAgentUserId",
  },
  "packages/jobs/src/workers/steps/output.ts": {
    reason:
      "a run step's entity body, with the run's provenance spread verbatim (the agent's id included): setBody's own guard refuses it",
    mustContain: "...provenance,",
  },
};

/** The capability that reaches the person's tRPC create must refuse first. */
const CAPABILITY = "packages/api/src/services/capabilities/builtin-verbs.ts";

/**
 * The entity doors that take an inline body (`properties.content`).
 *
 * A hand list, on purpose (not derived): the files that take a caller's
 * `properties` are many, and almost all FORWARD to these two procedures
 * (`createCaller(...).create|update`: Hub entities, the MCP entity handlers,
 * the capability verbs, the governed file entity, the decision door), write
 * a facet's properties (not the body), or already guard (`capture.ts`, its
 * CLASSIFIED row above). Telling a forwarder from a writer by text is the
 * regex this file's rules warn against. Surveyed 11 Dec 2026: 18 non-test api
 * files read `input|args|params.properties`. One is NOT covered:
 * `file-upload.ts` merges a caller's `properties` onto an uploaded file's
 * entity (`uploadEntityProperties`); its Kratos doors serve a person only
 * (no agent id ever reaches them), and the two agent doors that take
 * `properties` (the Hub `/files` buffer door and its presigned finalize)
 * refuse an agent's `content` question before storing (the test below). A
 * new door that wrote `properties.content` directly would NOT be seen here.
 */
const ENTITY_DOORS = [
  ["packages/api/src/routers/entities/create.ts", "  create: podProcedure"],
  ["packages/api/src/routers/entities/mutate.ts", "  update: podProcedure"],
] as const;

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (name.endsWith(".ts") && !name.includes(".test.")) yield full;
  }
}

/** The argument text of the call whose `(` is at `open` (balanced parens). */
function callArgs(src: string, open: number): string {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")" && --depth === 0) return src.slice(open + 1, i);
  }
  return src.slice(open + 1);
}

/** Which writers `src` calls (text-mode `setBody` only). */
export function writersCalled(src: string): string[] {
  const out: string[] = [];
  for (const [name, re] of Object.entries(WRITER_CALLS)) {
    for (const m of src.matchAll(re)) {
      if (name === "setBody(text)") {
        const args = callArgs(src, m.index! + m[0].length - 1);
        if (!/\btext\b/.test(args)) continue;
      }
      out.push(name);
      break;
    }
  }
  return out;
}

let scanned: Map<string, { writers: string[]; guarded: boolean }> | undefined;
function scan() {
  if (scanned) return scanned;
  const out = new Map<string, { writers: string[]; guarded: boolean }>();
  for (const pkg of readdirSync(PACKAGES)) {
    const src = join(PACKAGES, pkg, "src");
    if (!existsSync(src)) continue;
    for (const file of walk(src)) {
      const rel = relative(BACKEND, file);
      if (rel.includes("__tripwires__")) continue;
      const text = readFileSync(file, "utf8");
      const writers = writersCalled(text);
      if (writers.length > 0) {
        out.set(rel, { writers, guarded: GUARD_MARK.test(text) });
      }
    }
  }
  return (scanned = out);
}

/** The body of the function opened by `head`, up to the first line `close`. */
function bodyOf(src: string, head: string, close: string): string {
  const at = src.indexOf(head);
  expect(at, `\`${head}\` not found`).toBeGreaterThan(-1);
  const end = src.indexOf(close, at);
  return src.slice(at, end === -1 ? undefined : end);
}

describe("an agent's question definition is filed or refused at every write door", () => {
  it("self-check: the scanner sees a call, not a definition, and a text-mode setBody only", () => {
    expect(
      writersCalled("await createDocumentWithContent(db, ev, {})")
    ).toEqual(["createDocumentWithContent"]);
    expect(
      writersCalled("export async function createDocumentWithContent(a) {}")
    ).toEqual([]);
    expect(
      writersCalled("svc.setBody({\n  entityId,\n  text: input.content,\n})")
    ).toEqual(["setBody(text)"]);
    expect(
      writersCalled("await setBodyOwingFact(db, { entityId, text: words })")
    ).toEqual(["setBody(text)"]);
    expect(
      writersCalled("svc.setBody({ entityId, bytes: buf, mimeType })")
    ).toEqual([]);
    expect(GUARD_MARK.test("assertNoUnfiledAskDefinition([x], a)")).toBe(true);
    expect(GUARD_MARK.test("// assertNoUnfiledAskDefinition")).toBe(false);
  });

  it("non-vacuity: the scan finds the known callers of every writer", () => {
    const callers = scan();
    expect(callers.size).toBeGreaterThanOrEqual(15);
    for (const known of [
      "packages/api/src/routers/hub-protocol/documents.ts",
      "packages/api/src/services/surfaces/create.ts",
      "packages/api/src/routers/capture.ts",
      "packages/api/src/routers/entities/create.ts",
      "packages/api/src/utils/plan-callers.ts",
      BODY_DOOR,
    ]) {
      expect(callers.has(known), known).toBe(true);
    }
    const writers = new Set([...callers.values()].flatMap((c) => c.writers));
    expect([...writers].sort()).toEqual(Object.keys(WRITER_CALLS).sort());
  });

  it("every caller goes through the step or is classified with its reason", () => {
    const unguarded = [...scan()]
      .filter(([file, c]) => !c.guarded && !(file in CLASSIFIED))
      .map(([file, c]) => `${file} (${c.writers.join(", ")})`);
    expect(unguarded).toEqual([]);
  });

  it("every classification still holds (still a caller, its fact still in the file)", () => {
    const callers = scan();
    const stale: string[] = [];
    for (const [file, { mustContain }] of Object.entries(CLASSIFIED)) {
      if (!callers.has(file)) stale.push(`${file}: no longer calls a writer`);
      else if (!readFileSync(join(BACKEND, file), "utf8").includes(mustContain))
        stale.push(
          `${file}: no longer contains ${JSON.stringify(mustContain)}`
        );
    }
    expect(stale).toEqual([]);
  });

  it("the agent path into the person's create (the `document.create` capability) refuses first", () => {
    const src = readFileSync(join(BACKEND, CAPABILITY), "utf8");
    const handler = bodyOf(src, "const documentCreateHandler", "\n};\n");
    const guard = handler.search(/\bassertNoUnfiledAskDefinition\s*\(/);
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(handler.indexOf(".createCaller("));
  });

  it("the entity doors refuse an agent's inline body (`properties.content`) before their gate", () => {
    for (const [file, head] of ENTITY_DOORS) {
      const handler = bodyOf(
        readFileSync(join(BACKEND, file), "utf8"),
        head,
        "\n    }),\n"
      );
      const guard = handler.search(/\bassertNoUnfiledAskDefinition\s*\(/);
      expect(guard, file).toBeGreaterThan(-1);
      // It reads the inline body, not only the `content` argument.
      // The inline body is read ahead of the guard (mutate) or inside its call (create).
      expect(handler.slice(0, guard + 250), file).toMatch(
        /properties as \{ content\?: unknown \}|inlineBodyText\(/
      );
      const gate = handler.indexOf("checkPermissionOrPropose(");
      expect(gate, file).toBeGreaterThan(-1);
      expect(guard, file).toBeLessThan(gate);
    }
  });

  it("the agent upload doors refuse `properties.content` before they store anything", () => {
    // One row per door, not derived: which doors store a caller's
    // `properties` is not readable from text (the entity doors above are a
    // hand list for the same reason). The governed buffer door is also
    // driven behaviourally (`create-governed-file-entity.unfiled-ask.test.ts`);
    // the Hub presigned finalize is pinned only here.
    const guard = /\bassertUploadPropertiesAskFree\s*\(/;
    const governed = bodyOf(
      readFileSync(
        join(
          BACKEND,
          "packages/api/src/routers/create-governed-file-entity.ts"
        ),
        "utf8"
      ),
      "export async function createGovernedFileEntityFromBuffer(",
      "\n}\n"
    );
    expect(governed.search(guard)).toBeGreaterThan(-1);
    expect(governed.search(guard)).toBeLessThan(
      governed.indexOf("storeDocumentFromBuffer(")
    );
    // The Hub finalize: the guard stands right before its first store.
    const src = readFileSync(
      join(BACKEND, "packages/api/src/routers/hub-protocol/rest/entities.ts"),
      "utf8"
    );
    const store = src.indexOf("await storeDocumentFromPresignedUpload({");
    expect(store).toBeGreaterThan(-1);
    const before = src.slice(Math.max(0, store - 300), store);
    expect(before).toMatch(guard);
  });

  it("the shared writers hold the last guard, before anything is stored", () => {
    const create = bodyOf(
      readFileSync(join(BACKEND, CREATE_DOOR), "utf8"),
      "export async function createDocumentWithContent(",
      "\n}\n"
    );
    const g1 = create.search(/\bassertNoUnfiledAskDefinition\s*\(/);
    expect(g1).toBeGreaterThan(-1);
    expect(g1).toBeLessThan(create.indexOf("storage.upload("));

    const text = bodyOf(
      readFileSync(join(BACKEND, BODY_DOOR), "utf8"),
      "private async setBodyText(",
      "\n  }\n"
    );
    const g2 = text.search(/\bassertNoUnfiledAskDefinition\s*\(/);
    expect(g2).toBeGreaterThan(-1);
    // Outside the fold-back `try`, or its refusal would be stored inline.
    expect(g2).toBeLessThan(text.indexOf("try {"));
  });
});

/**
 * The CALLER CLASS. Who writes is derived ONCE, inside the one guard
 * (`askWriterOf` in `ask-definition-guard.ts`: an agent, an unattributed key
 * with no agent, or a person), so every door that calls it inherits every
 * class and none can be forgotten door by door. What is left to pin by
 * reachability, derived from the scan above:
 *  - the guard derives the class itself (it reads the request's grant);
 *  - a door that FILES questions (calls the materializer, which files only an
 *    agent's) also calls the guard, for the classes it does not file;
 *  - in every guarded caller, the guard runs BEFORE its governance gate and
 *    before its first write (text order in the file; a caller whose only mark
 *    is handing the approval writer the drafting agent is the writer's guard).
 * CANNOT SEE: a door that only PROPOSES a body (no writer call in its file)
 * and is approved later in a person's request; the behavioural rows
 * (Hub create, the patch door, the guard unit rows) drive the classes.
 */
describe("every caller class is judged by the one guard, before the door", () => {
  const GUARD = "packages/database/src/utils/ask-definition-guard.ts";
  const GUARD_CALL =
    /\bassertNoUnfiledAskDefinition\s*\(|\bunfiledAskDefinitionRefusal\s*\(|\bholdsAskDefinition\s*\(|\bmaterializeAskDefinitions\s*\(/;
  const MATERIALIZE =
    /(?<!function\s)\bmaterializeAskDefinitions(?:InOps)?\s*\(/;
  const DEFINES_MATERIALIZER =
    "packages/api/src/services/document-patch/materialize-asks.ts";

  it("the guard derives the class from the request itself", () => {
    const src = readFileSync(join(BACKEND, GUARD), "utf8");
    const refusal = bodyOf(
      src,
      "export function unfiledAskDefinitionRefusal(",
      "\n}\n"
    );
    expect(refusal).toMatch(/\baskWriterOf\s*\(/);
    const writer = bodyOf(src, "export function askWriterOf(", "\n}\n");
    expect(writer).toMatch(/\bgetRequestGrant\s*\(/);
    expect(writer).toMatch(/\bisAppPublicId\s*\(/);
  });

  it("a door that files questions also refuses the classes it does not file", () => {
    const filing: string[] = [];
    const missing: string[] = [];
    for (const pkg of readdirSync(PACKAGES)) {
      const src = join(PACKAGES, pkg, "src");
      if (!existsSync(src)) continue;
      for (const file of walk(src)) {
        const rel = relative(BACKEND, file);
        if (rel.includes("__tripwires__") || rel === DEFINES_MATERIALIZER)
          continue;
        const text = readFileSync(file, "utf8");
        if (!MATERIALIZE.test(text)) continue;
        filing.push(rel);
        if (!/\bassertNoUnfiledAskDefinition\s*\(/.test(text))
          missing.push(rel);
      }
    }
    expect(filing).toEqual(
      expect.arrayContaining([
        "packages/api/src/routers/hub-protocol/documents.ts",
        "packages/api/src/services/document-patch/apply-document-patch.ts",
      ])
    );
    expect(missing).toEqual([]);
  });

  it("in every guarded caller the guard runs before the gate and the first write", () => {
    const late: string[] = [];
    let judged = 0;
    for (const [file] of scan()) {
      const text = readFileSync(join(BACKEND, file), "utf8");
      const guard = text.search(GUARD_CALL);
      if (guard === -1) continue;
      judged++;
      const writes = Object.entries(WRITER_CALLS).flatMap(([name, re]) =>
        [...text.matchAll(re)]
          .filter(
            (m) =>
              name !== "setBody(text)" ||
              /\btext\b/.test(callArgs(text, m.index! + m[0].length - 1))
          )
          .map((m) => m.index!)
      );
      const gate = text.indexOf("checkPermissionOrPropose(");
      if (guard > Math.min(...writes))
        late.push(`${file}: after its first write`);
      if (gate !== -1 && guard > gate) late.push(`${file}: after its gate`);
    }
    expect(judged).toBeGreaterThanOrEqual(4);
    expect(late).toEqual([]);
  });
});
