/**
 * The comparator must read EVERY field the applier projects.
 *
 * `reconcileCapabilitiesToTemplates` converges an installed capability to its
 * Control-Plane template by diffing the two and, when they match, stamping the
 * template's `contentHash` — after which the fast path skips the container
 * entirely. So a field the comparator cannot see is not merely "missed once":
 * the reconcile records that it converged, and never looks again. That is
 * exactly how `ToolVerbCatalogEntry.intent` shipped to the Control Plane, synced
 * into every pod's catalog cache, and reached ZERO pods — the four-field
 * comparator never read it, and every pod stamped itself up to date.
 *
 * This is a CLASS defect, not an intent defect: it recurs for any field added to
 * the capability-definition skill shape. These tests pin both projection
 * surfaces — the live `skills` row and the requiring tool's verb catalog — to
 * the applier's own code, so adding a field without teaching the comparator
 * fails HERE, by name, instead of silently never propagating.
 *
 * Pinned + counted on purpose (same idiom as
 * `capability-template-intent-coverage.test.ts`): an assertion that merely says
 * "some drift was found" passes vacuously the day the field set is widened.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { ToolVerbCatalogEntry } from "@synap/database/schema";

import {
  PROJECTED_SKILL_FIELDS,
  DRIFT_COMPARATOR_VERSION,
  projectSkillMetadata,
  declaredAllowedHosts,
  canonicalJson,
  capabilityDefinitionDrift,
  capabilityVerbCatalogDrift,
  capabilityToolMergeDrift,
  mergePreservingExisting,
  PROJECTED_TOOL_MERGE_FIELDS,
  type DefinitionSkillRow,
  type InstalledSkillRow,
} from "./capability-drift.js";
import { deriveToolVerbs } from "./create-from-definition.js";

const here = dirname(fileURLToPath(import.meta.url));

const WHY_IT_MATTERS =
  "A field the applier projects but the comparator does not read can NEVER reach " +
  "an already-installed pod: reconcile reports no drift, stamps the template's " +
  "contentHash anyway, and fast-paths past the container forever. Add the field " +
  "to PROJECTED_SKILL_FIELDS (capability-drift.ts), add its column to BOTH " +
  "`skills` selects (reconcile-capabilities-to-templates.ts and " +
  "ensure-synap-core.ts), and bump DRIFT_COMPARATOR_VERSION so already-stamped " +
  "containers are re-diffed once.";

/**
 * The definition-owned keys the applier writes onto an existing `skills` row —
 * read out of its own `.set({...})` rather than re-listed here, so the pin can
 * never quietly disagree with the code it is pinning. A key whose value
 * expression does not mention the definition skill (`s.`) is DB-owned state
 * (`updatedAt`, `approved`) and is not a projection.
 */
function applierProjectedSkillKeys(): string[] {
  const src = readFileSync(join(here, "create-from-definition.ts"), "utf8");
  const start = src.indexOf(".update(skillsTable)");
  expect(start, "applier's skills update block not found").toBeGreaterThan(-1);
  const setStart = src.indexOf(".set({", start);
  const end = src.indexOf(
    ".where(eq(skillsTable.id, existingSkill.id))",
    setStart
  );
  expect(
    end,
    "end of the applier's skills update block not found"
  ).toBeGreaterThan(setStart);
  const keys: string[] = [];
  const lines = src.slice(setStart, end).split("\n");
  // A value expression may SPAN lines (a call with arguments on their own
  // lines). Keying only off same-line text made such a key invisible to the
  // scan — and the non-vacuity floor below is what caught it, since a silently
  // dropped key shrinks `applied` rather than failing an assertion about the
  // dropped key itself. So each key's value is read from the key up to the next
  // key at the SAME indent (or the end of the block).
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s+)(\w+):\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    const [, indent, key, head] = m;
    let value = head;
    for (let j = i + 1; j < lines.length; j++) {
      const next = new RegExp(`^${indent}\\w+:`);
      if (next.test(lines[j]) || lines[j].trim() === "},") break;
      value += `\n${lines[j]}`;
    }
    // Definition-owned means the value is DERIVED FROM the definition skill `s` —
    // which has two spellings in this applier, and recognising only the first is
    // how the `intent` column arrived here invisible: it is projected as
    // `intent: resolveVerbIntent(s, knownIntents)`, a CALL that consumes `s`,
    // not a `s.` property read. Under a property-read-only predicate that key
    // looked DB-owned, the comparator's `intent` entry read as "a field the
    // applier no longer projects", and the pin failed in the direction that
    // invites the lazy fix — deleting the comparator entry instead of teaching
    // the scan. Both spellings are matched; neither is a hand-list.
    if (/\bs\./.test(value) || /\(\s*s\s*[,)]/.test(value)) keys.push(key);
  }
  return keys;
}

describe("drift comparator ↔ applier projection parity (skills row)", () => {
  it("reads EXACTLY the fields the applier projects — no more, no fewer", () => {
    const applied = applierProjectedSkillKeys().sort();
    // Guard against a vacuous pass: if the extraction stops matching, both
    // sides go empty and every assertion below succeeds on nothing.
    expect(
      applied.length,
      "extracted no projected keys from the applier — the extraction is broken, " +
        "not the code under test"
    ).toBeGreaterThanOrEqual(11);
    const compared = Object.keys(PROJECTED_SKILL_FIELDS).sort();
    const unread = applied.filter((k) => !compared.includes(k));
    expect(
      unread,
      `the applier projects ${JSON.stringify(unread)} but the drift comparator never reads it. ${WHY_IT_MATTERS}`
    ).toEqual([]);
    expect(
      compared.filter((k) => !applied.includes(k)),
      "the comparator reads a field the applier no longer projects — it can " +
        "report drift a re-apply will never converge, i.e. a re-apply every boot"
    ).toEqual([]);
  });

  it("pins the field COUNT so widening the set is a deliberate edit", () => {
    expect(
      Object.keys(PROJECTED_SKILL_FIELDS).length,
      "the projected-field set changed. " + WHY_IT_MATTERS
    ).toBe(16);
    expect(
      DRIFT_COMPARATOR_VERSION,
      "DRIFT_COMPARATOR_VERSION must be bumped (and this pin updated) whenever " +
        "the comparator's coverage changes — otherwise every container already " +
        "stamped by the OLD comparator keeps its stamp and is never re-diffed."
      // 18: the computer blocks loginItem, postInstall, settings.
      // 19: metadata.media (the outside media a verb declares it hands back).
      // 20: tool description, and each method's credentialRef and label.
      // 21: the skill-row `offer` column.
      // 22: the skill-row `url_patterns_source` column.
    ).toBe(22);
  });

  /** A value pair per field: what the template declares vs what the live row has. */
  const PERTURBATIONS: Record<
    string,
    { def: Partial<DefinitionSkillRow>; live: Partial<InstalledSkillRow> }
  > = {
    providerSpec: {
      def: { providerSpec: { path: "/v2" } },
      live: { providerSpec: { path: "/v1" } },
    },
    parameters: { def: { parameters: { to: {} } }, live: { parameters: {} } },
    code: { def: { code: "return 2;" }, live: { code: "return 1;" } },
    description: { def: { description: "new" }, live: { description: "old" } },
    kind: { def: { kind: "declarative" }, live: { kind: "code" } },
    scope: { def: { scope: "workspace" }, live: { scope: "pod" } },
    category: { def: { category: "enrichment" }, live: { category: null } },
    agentTypes: { def: { agentTypes: ["meta"] }, live: { agentTypes: null } },
    executionMode: {
      def: { executionMode: "async" },
      live: { executionMode: "sync" },
    },
    timeoutSeconds: {
      def: { timeoutSeconds: 60 },
      live: { timeoutSeconds: 30 },
    },
    // The applier writes THREE keys of this bag (`projectSkillMetadata`:
    // `allowedHosts`, `readOnly`, `writeBack`), so the perturbation moves them
    // all — a
    // `marketSource` difference is DB state and must NOT be drift (asserted
    // separately below).
    //
    // NOTE — perturbing both keys here does NOT, by itself, catch a dropped
    // key. This table is keyed by FIELD NAME and the row goes red if ANY
    // perturbed key differs, so `allowedHosts` alone keeps it red-capable and a
    // regression removing `readOnly` from the projection would still pass.
    // VERIFIED by mutation, and the nuance matters: removing `readOnly` from
    // the `expected` side ALONE leaves every test green (the two sides then
    // differ, so it still reads as drift). Only removing it from BOTH
    // `expected` and `actual` — a comparator that genuinely stops covering the
    // key — turns the test below red, and nothing else in this file.
    // The DISCRIMINATING input — the one where the two candidate rules actually
    // disagree — is a pair differing ONLY in `readOnly`, pinned in its own test
    // below ("a key the projection FORGETS is not drift"). Both are kept: this
    // one mirrors what the applier writes, that one is what fails on a drop.
    metadata: {
      def: {
        metadata: {
          allowedHosts: ["api.vendor.com"],
          readOnly: true,
          writeBack: {
            entityParam: "postEntityId",
            kind: "post",
            properties: { "postiz-post-id": "postId" },
          },
        },
      },
      live: { metadata: { allowedHosts: [], readOnly: false } },
    },
    // A REAL COLUMN now, not a `metadata` key — so the perturbation is a value
    // on the definition side against a different value on the live side. This is
    // the field whose readers were all joining THROUGH a tool, which is how a
    // `tools: []` definition lost its intent entirely.
    intent: { def: { intent: "send_message" }, live: { intent: null } },
    // A READER's declared URLs (0330): always written, so a declared list
    // against a live null is drift.
    // (A reader is a readOnly read_webpage verb: the projection's gate.)
    urlPatterns: {
      def: {
        urls: ["instagram.com/p/*"],
        intent: "read_webpage",
        metadata: { readOnly: true },
      },
      live: {
        urlPatterns: null,
        intent: "read_webpage",
        metadata: { readOnly: true },
      },
    },
    // The catalog a reader came from (0619): one with none recorded is drift.
    urlPatternsSource: {
      def: {
        urls: ["instagram.com/p/*"],
        intent: "read_webpage",
        metadata: { readOnly: true },
      },
      live: {
        urlPatterns: ["instagram.com/p/*"],
        urlPatternsSource: null,
        intent: "read_webpage",
        metadata: { readOnly: true },
      },
    },
    // An intent input map (0368): always written, so a declared map against
    // a live null is drift (the BASE declares an intent, the projection's gate).
    inputMap: {
      def: { inputMap: { params: { text: "$.text" } } },
      live: { inputMap: null },
    },
    // What the verb offers for something typed (0610): always written. Its
    // input must be a text parameter of the verb, so both sides declare one.
    offer: {
      def: {
        parameters: { to: "string" },
        offer: { text: "Write to them", input: "to", accepts: "email" },
      },
      live: { parameters: { to: "string" }, offer: null },
    },
  };

  const BASE = {
    name: "send_message",
    providerSpec: { path: "/v1" },
    parameters: {},
    code: "return 1;",
    description: "old",
    kind: "code",
    scope: "pod",
    category: null,
    agentTypes: null,
    executionMode: "sync",
    timeoutSeconds: 30,
    // Declared on the BASE so the `intent` perturbation below is a REAL
    // disagreement. Without it every definition here declares none, `expected`
    // returns `undefined` for the field, and the comparator skips it by design —
    // so the row would stay green with the column read removed entirely, i.e. a
    // vacuous control. Asserted explicitly below.
    intent: "send_message",
    metadata: { allowedHosts: [] },
  } as const;

  it("every pinned field is LIVE — a change to it alone is reported as drift", () => {
    for (const field of Object.keys(PROJECTED_SKILL_FIELDS)) {
      const p = PERTURBATIONS[field];
      expect(p, `no perturbation pinned for "${field}"`).toBeTruthy();
      const installed: InstalledSkillRow[] = [{ ...BASE, ...p.live }];
      const def = { skills: [{ ...BASE, ...p.def } as DefinitionSkillRow] };
      expect(
        capabilityDefinitionDrift(installed, def).drifted,
        `a template change touching ONLY "${field}" is invisible to the comparator. ${WHY_IT_MATTERS}`
      ).toEqual(["send_message"]);
    }
  });

  it("a reader another catalog installed is not drift for its catalog alone", () => {
    const reader = {
      ...BASE,
      intent: "read_webpage",
      metadata: { readOnly: true },
    };
    const def = { ...reader, urls: ["instagram.com/p/*"] };
    const live = { ...reader, urlPatterns: ["instagram.com/p/*"] };
    for (const urlPatternsSource of ["acme", "synap"])
      expect(
        capabilityDefinitionDrift([{ ...live, urlPatternsSource }], {
          skills: [def as DefinitionSkillRow],
        }).drifted,
        urlPatternsSource
      ).toEqual([]);
  });

  it("an identical row is not drift (the perturbations, not the base, do the work)", () => {
    expect(
      capabilityDefinitionDrift([{ ...BASE }], {
        skills: [{ ...BASE } as DefinitionSkillRow],
      }).drifted
    ).toEqual([]);
  });

  // The `metadata` entry is NARROWED to the definition-owned keys
  // (`allowedHosts`, `readOnly`, `writeBack`), so it needs its own pins: the comparator must
  // be blind to DB-owned keys (else every boot re-applies), and the applier's
  // projection must in fact write only those keys (else the marker asserts a
  // convergence nobody checked — the durable-lie shape).
  describe("metadata is narrowed to the egress declaration, honestly", () => {
    it("a DB-owned metadata key is not drift", () => {
      const live: InstalledSkillRow = {
        ...BASE,
        metadata: {
          allowedHosts: [],
          marketSource: { slug: "x", baseline: { code: "1" } },
          runCount: 7,
        },
      };
      expect(
        capabilityDefinitionDrift([live], {
          skills: [{ ...BASE } as DefinitionSkillRow],
        }).drifted
      ).toEqual([]);
    });

    it("a definition that declares NO hosts leaves a live list alone (skip, not revoke)", () => {
      const live: InstalledSkillRow = {
        ...BASE,
        metadata: { allowedHosts: ["api.vendor.com"] },
      };
      const def = { ...BASE, metadata: {} } as DefinitionSkillRow;
      expect(
        capabilityDefinitionDrift([live], { skills: [def] }).drifted
      ).toEqual([]);
      expect(projectSkillMetadata(live.metadata, def.metadata)).toBeUndefined();
    });

    it("a key the projection FORGETS is not drift — the discriminating input", () => {
      // def and live agree on `allowedHosts` and differ ONLY on `readOnly`.
      // While the projection reads both keys this is drift. Remove `readOnly`
      // from `PROJECTED_SKILL_FIELDS.metadata` and it silently stops being
      // drift — which is a template change that reaches NO pod, permanently,
      // because the reconcile then stamps the new contentHash anyway.
      //
      // This is the assertion the field-name-keyed PERTURBATIONS table cannot
      // make: there, `allowedHosts` alone keeps the row red-capable.
      const def = {
        name: "exa_search",
        metadata: { allowedHosts: ["api.exa.ai"], readOnly: true },
      };
      const live = {
        name: "exa_search",
        metadata: { allowedHosts: ["api.exa.ai"], readOnly: false },
      };
      expect(
        capabilityDefinitionDrift([live], { skills: [def] }).drifted,
        "a readOnly-only difference must be drift — if it is not, the projection has stopped reading the key and no pod will ever receive it"
      ).toEqual(["exa_search"]);
    });

    it("a writeBack-only difference is drift, and the projection installs it", () => {
      // Same discriminating shape as the readOnly pin above, for the third
      // definition-owned key. Before v11 the applier dropped `writeBack` on
      // install AND update, so `postiz_schedule_post` reached no pod with it.
      const writeBack = {
        entityParam: "postEntityId",
        kind: "post",
        properties: { "postiz-post-id": "postId" },
      };
      const def = {
        name: "postiz_schedule_post",
        metadata: { readOnly: false, writeBack },
      };
      const live = {
        name: "postiz_schedule_post",
        metadata: { readOnly: false },
      };
      expect(
        capabilityDefinitionDrift([live], { skills: [def] }).drifted,
        "a writeBack-only difference must be drift — if it is not, no installed pod ever receives the declaration"
      ).toEqual(["postiz_schedule_post"]);
      // Fresh install (the applier's create branch passes `null`) and update.
      expect(projectSkillMetadata(null, def.metadata)).toEqual({
        readOnly: false,
        writeBack,
      });
      const converged = projectSkillMetadata(
        { ...live.metadata, runCount: 3 },
        def.metadata
      );
      expect(converged).toEqual({ readOnly: false, writeBack, runCount: 3 });
      expect(
        capabilityDefinitionDrift([{ ...live, metadata: converged }], {
          skills: [def],
        }).drifted,
        "one apply converges it — no re-apply loop"
      ).toEqual([]);
      // A malformed declaration is never persisted as if it worked.
      expect(
        projectSkillMetadata(null, { writeBack: { kind: "post" } })
      ).toBeUndefined();
    });

    it("a metering-only difference is drift, and the projection installs it", () => {
      // The fourth definition-owned key (v12). Without it in the projection a
      // priced verb would install with no meter and every run would read as
      // unmetered; without it in the comparator no installed pod would ever
      // receive a meter added to its template.
      const metering = {
        provider: "exa",
        unit: "search",
        costPath: "costDollars.total",
      };
      const def = {
        name: "exa_search",
        metadata: { readOnly: true, metering },
      };
      const live = { name: "exa_search", metadata: { readOnly: true } };
      expect(
        capabilityDefinitionDrift([live], { skills: [def] }).drifted,
        "a metering-only difference must be drift — if it is not, no installed pod ever receives the declaration"
      ).toEqual(["exa_search"]);
      expect(projectSkillMetadata(null, def.metadata)).toEqual({
        readOnly: true,
        metering,
      });
      const converged = projectSkillMetadata(
        { ...live.metadata, runCount: 3 },
        def.metadata
      );
      expect(
        capabilityDefinitionDrift([{ ...live, metadata: converged }], {
          skills: [def],
        }).drifted,
        "one apply converges it — no re-apply loop"
      ).toEqual([]);
      // A malformed declaration (a negative price) is never persisted.
      expect(
        projectSkillMetadata(null, {
          metering: { provider: "exa", unit: "search", costUsd: -1 },
        })
      ).toBeUndefined();
    });

    it("a compute-declaration-only difference is drift, and the projection installs it", () => {
      // The seventh definition-owned key (v17). Without it in the projection a
      // provision verb would install with no release verb and every start
      // would be refused; without it in the comparator no installed pod would
      // ever receive a declaration added to its template.
      const compute = { releaseVerb: "hetzner_delete_server" };
      const def = { name: "hetzner_create_server", metadata: { compute } };
      const live = { name: "hetzner_create_server", metadata: {} };
      expect(
        capabilityDefinitionDrift([live], { skills: [def] }).drifted,
        "a compute-only difference must be drift — if it is not, no installed pod ever receives the declaration"
      ).toEqual(["hetzner_create_server"]);
      expect(projectSkillMetadata(null, def.metadata)).toEqual({ compute });
      const converged = projectSkillMetadata({ runCount: 3 }, def.metadata);
      expect(
        capabilityDefinitionDrift([{ ...live, metadata: converged }], {
          skills: [def],
        }).drifted,
        "one apply converges it — no re-apply loop"
      ).toEqual([]);
      // A malformed declaration (an unknown mode, an empty one) is never persisted.
      expect(
        projectSkillMetadata(null, { compute: { modes: ["pause"] } })
      ).toBeUndefined();
      expect(projectSkillMetadata(null, { compute: {} })).toBeUndefined();
    });

    it("a media-declaration-only difference is drift, installed NORMALISED, and converges", () => {
      // The eighth definition-owned key (v19). Without it in the projection a
      // verb that declares its media would install without the declaration
      // and the run seam would hold nothing; without it in the comparator no
      // installed pod would ever receive a declaration added to its template.
      // Fails with the fix reverted: drop `media` from declaredMetadataKeys and
      // the drift is [] and the projection undefined.
      const def = {
        name: "fal_generate_image",
        metadata: { media: { kinds: ["image"], hosts: ["*.FAL.media"] } },
      };
      const live = { name: "fal_generate_image", metadata: {} };
      expect(
        capabilityDefinitionDrift([live], { skills: [def] }).drifted,
        "a media-only difference must be drift — if it is not, no installed pod ever receives the declaration"
      ).toEqual(["fal_generate_image"]);
      // Stored NORMALISED (defaults applied, hosts lowercased), so the live
      // row read back through the same parser equals the template's.
      expect(projectSkillMetadata(null, def.metadata)).toEqual({
        media: {
          from: "media",
          kinds: ["image"],
          maxItems: 8,
          hosts: ["*.fal.media"],
          keepSourceUrl: "origin",
        },
      });
      const converged = projectSkillMetadata({ runCount: 3 }, def.metadata);
      expect(
        capabilityDefinitionDrift([{ ...live, metadata: converged }], {
          skills: [def],
        }).drifted,
        "one apply converges it — no re-apply loop"
      ).toEqual([]);
      // A malformed declaration (an unknown kind) is never persisted.
      expect(
        projectSkillMetadata(null, { media: { kinds: ["hologram"] } })
      ).toBeUndefined();
    });

    it("a box-declaration-only difference is drift, installed NORMALISED, and converges", () => {
      // The fifth definition-owned key (v14). The live row stores the
      // normalised declaration (entrypoint and limits defaulted), so a raw
      // template must project to it, or it would read as drift on every boot.
      const def = {
        name: "crunch",
        executionMode: "box",
        metadata: { box: { language: "python", hosts: ["API.example.com"] } },
      };
      const live = {
        name: "crunch",
        executionMode: "box",
        metadata: { readOnly: false },
      };
      expect(
        capabilityDefinitionDrift([live], { skills: [def] }).drifted,
        "a box-declaration-only difference must be drift"
      ).toEqual(["crunch"]);
      const projected = projectSkillMetadata(null, def.metadata);
      expect(projected?.box).toMatchObject({
        language: "python",
        entrypoint: "main.py",
        hosts: ["api.example.com"],
      });
      const converged = projectSkillMetadata(
        { ...live.metadata, runCount: 3 },
        def.metadata
      );
      expect(
        capabilityDefinitionDrift([{ ...live, metadata: converged }], {
          skills: [def],
        }).drifted,
        "one apply converges it — the raw template equals the stored normalised one"
      ).toEqual([]);
      // A declaration that does not parse is never persisted.
      expect(
        projectSkillMetadata(null, { box: { language: "ruby" } })
      ).toBeUndefined();
    });

    it("the applier's projection writes ONLY the definition-owned keys, preserving the rest", () => {
      const existing = {
        allowedHosts: ["old.example.com"],
        marketSource: { slug: "x" },
        runCount: 7,
      };
      const next = projectSkillMetadata(existing, {
        allowedHosts: ["api.vendor.com"],
        verbType: "ignored",
      });
      expect(next).toEqual({
        allowedHosts: ["api.vendor.com"],
        marketSource: { slug: "x" },
        runCount: 7,
      });
      // Every key the comparator does NOT read is byte-identical.
      for (const k of Object.keys(existing)) {
        if (k === "allowedHosts") continue;
        expect(canonicalJson(next?.[k])).toBe(
          canonicalJson(existing[k as keyof typeof existing])
        );
      }
    });

    it("a non-array declaration is ignored, never persisted", () => {
      expect(
        declaredAllowedHosts({ allowedHosts: "api.vendor.com" })
      ).toBeUndefined();
      expect(declaredAllowedHosts({ allowedHosts: ["a", 1, "b"] })).toEqual([
        "a",
        "b",
      ]);
    });
  });
});

/**
 * The JSONB keys the applier MERGES onto an existing tool row — read out of the
 * `.set({...})` in `applyTemplateToExistingTool` (a key whose value is a
 * `mergePreservingExisting(` call), never re-listed here. The existing-tool
 * branch must still call that helper, or the scan would watch dead code.
 */
function applierMergedToolKeys(): string[] {
  const src = readFileSync(join(here, "create-from-definition.ts"), "utf8");
  const branch = src.indexOf("if (existingTool) {");
  expect(branch, "applier's existing-tool branch not found").toBeGreaterThan(
    -1
  );
  const branchEnd = src.indexOf("continue;", branch);
  expect(
    src.slice(branch, branchEnd).includes("applyTemplateToExistingTool("),
    "the existing-tool branch no longer writes through applyTemplateToExistingTool"
  ).toBe(true);
  const helper = src.indexOf(
    "export async function applyTemplateToExistingTool("
  );
  expect(helper, "applyTemplateToExistingTool not found").toBeGreaterThan(-1);
  const start = src.indexOf(".update(toolsTable)", helper);
  const setStart = src.indexOf(".set({", start);
  const end = src.indexOf(".where(eq(toolsTable.id, toolId))", setStart);
  expect(start, "the helper's tool update not found").toBeGreaterThan(helper);
  expect(end, "end of the helper's tool update not found").toBeGreaterThan(
    setStart
  );
  const keys: string[] = [];
  for (const line of src.slice(setStart, end).split("\n")) {
    const m = /^\s+(\w+):\s*mergePreservingExisting\(/.exec(line);
    if (m) keys.push(m[1]);
  }
  return keys;
}

describe("drift comparator ↔ applier projection parity (tool row merged JSONB)", () => {
  it("reads EXACTLY the fields the applier merges onto an existing tool", () => {
    const merged = applierMergedToolKeys().sort();
    expect(
      merged.length,
      "extracted no merged tool keys from the applier — the extraction is broken"
    ).toBeGreaterThanOrEqual(2);
    expect(
      [...PROJECTED_TOOL_MERGE_FIELDS].sort(),
      `the applier merges ${JSON.stringify(merged)} onto an existing tool; the ` +
        `comparator must read exactly those. A merged field it does not read ` +
        `can never reach an installed pod. ${WHY_IT_MATTERS}`
    ).toEqual(merged);
  });

  for (const field of PROJECTED_TOOL_MERGE_FIELDS) {
    it(`a template that only ADDS a ${field} default is drift`, () => {
      expect(
        capabilityToolMergeDrift(
          [{ name: "google", [field]: { existing: 1 } }],
          [
            {
              name: "google",
              [field]: { existing: 0, sync: { enabled: true } },
            },
          ]
        ).drifted,
        `a template change touching ONLY tools[].${field} is invisible. ${WHY_IT_MATTERS}`
      ).toEqual(["google"]);
    });
  }

  const TEMPLATE_SYNC = {
    sync: {
      enabled: true,
      kinds: { event: { enabled: true, windowDays: 90, itemLimit: 200 } },
    },
  };

  it("a user override of a declared leaf is NOT drift (overrides survive)", () => {
    const live = {
      sync: {
        enabled: false,
        kinds: { event: { enabled: true, windowDays: 30, itemLimit: 200 } },
      },
    };
    expect(
      capabilityToolMergeDrift(
        [{ name: "google", metadata: live }],
        [{ name: "google", metadata: TEMPLATE_SYNC }]
      ).drifted
    ).toEqual([]);
  });

  it("a row converged by ONE apply is not drift again (no re-apply loop), runtime state included", () => {
    const partial = {
      discord: { channel: "c1" },
      sync: { kinds: { event: { connections: { c1: { cursor: "x" } } } } },
    };
    const applied = mergePreservingExisting(TEMPLATE_SYNC, partial);
    expect(
      capabilityToolMergeDrift(
        [{ name: "google", metadata: partial }],
        [{ name: "google", metadata: TEMPLATE_SYNC }]
      ).drifted
    ).toEqual(["google"]);
    expect(
      capabilityToolMergeDrift(
        [{ name: "google", metadata: applied }],
        [{ name: "google", metadata: TEMPLATE_SYNC }]
      ).drifted
    ).toEqual([]);
  });

  it("skips a templated tool name, an absent tool, and a template with no defaults", () => {
    expect(
      capabilityToolMergeDrift(
        [],
        [{ name: "google", metadata: TEMPLATE_SYNC }]
      ).drifted
    ).toEqual([]);
    expect(
      capabilityToolMergeDrift(
        [{ name: "{{p}} api", metadata: {} }],
        [{ name: "{{p}} api", metadata: TEMPLATE_SYNC }]
      ).drifted
    ).toEqual([]);
    expect(
      capabilityToolMergeDrift(
        [{ name: "google", metadata: { anything: 1 } }],
        [{ name: "google" }]
      ).drifted
    ).toEqual([]);
  });
});

describe("drift comparator ↔ applier projection parity (tool verb catalog)", () => {
  const skill = {
    name: "gmail_send",
    description: "Send an email",
    parameters: { to: {} },
    intent: "send_message" as const,
    requires: ["gmail"],
  };
  const projected = () => deriveToolVerbs("gmail", [skill], "propose");

  it("compares every key the applier's verb projection emits", () => {
    const [entry] = projected();
    expect(Object.keys(entry).sort()).toEqual(
      ["argsSchema", "govDefault", "id", "intent", "kind", "label"].sort()
    );
    for (const key of Object.keys(entry) as Array<keyof ToolVerbCatalogEntry>) {
      if (key === "id") continue; // the match key — a changed id is a MISSING verb, covered below
      const live = { ...entry, [key]: "__perturbed__" } as ToolVerbCatalogEntry;
      expect(
        capabilityVerbCatalogDrift(
          [{ name: "gmail", capabilityCatalog: [live] }],
          new Map([["gmail", projected()]])
        ).drifted,
        `the verb catalog's "${key}" is not compared, so a template change to it ` +
          `reaches no pod. ${WHY_IT_MATTERS}`
      ).toEqual(["gmail"]);
    }
  });

  it("a template that ADDS intent to an existing verb is drift (the shipped miss)", () => {
    const legacy = projected().map((v) => {
      const { intent: _dropped, ...rest } = v;
      return rest as ToolVerbCatalogEntry;
    });
    expect(
      capabilityVerbCatalogDrift(
        [{ name: "gmail", capabilityCatalog: legacy }],
        new Map([["gmail", projected()]])
      ).drifted
    ).toEqual(["gmail"]);
  });

  it("an already-converged catalog is not drift", () => {
    expect(
      capabilityVerbCatalogDrift(
        [{ name: "gmail", capabilityCatalog: projected() }],
        new Map([["gmail", projected()]])
      ).drifted
    ).toEqual([]);
  });

  it("a verb the template does not declare is NOT drift (additive contract)", () => {
    const withExtra = [
      ...projected(),
      {
        id: "custom_verb",
        label: "custom",
        kind: "read",
        govDefault: "propose",
      } as ToolVerbCatalogEntry,
    ];
    expect(
      capabilityVerbCatalogDrift(
        [{ name: "gmail", capabilityCatalog: withExtra }],
        new Map([["gmail", projected()]])
      ).drifted
    ).toEqual([]);
  });

  it("a declared verb missing from the live catalog is drift", () => {
    expect(
      capabilityVerbCatalogDrift(
        [{ name: "gmail", capabilityCatalog: [] }],
        new Map([["gmail", projected()]])
      ).drifted
    ).toEqual(["gmail"]);
  });

  it("skips a templated tool name and an unmatched tool (never a false positive)", () => {
    expect(
      capabilityVerbCatalogDrift([], new Map([["{{name}} api", projected()]]))
        .drifted
    ).toEqual([]);
    // Absent tool row = missingToolMemberships' concern, not this diff's.
    expect(
      capabilityVerbCatalogDrift([], new Map([["gmail", projected()]])).drifted
    ).toEqual([]);
  });
});
