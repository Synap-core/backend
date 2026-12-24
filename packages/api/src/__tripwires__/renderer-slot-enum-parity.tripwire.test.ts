/**
 * TRIPWIRE — the renderer `slot` / `scope` wire enums must be DERIVED, never
 * hand-mirrored.
 *
 * THE DEFECT THIS EXISTS FOR. The backend has had FOUR renderer slots since
 * `entity-card` landed (`RENDERER_SLOTS`, `PROFILE_CONTENT_KIND_TO_SLOT`), but
 * the two external doors each hand-wrote `["list", "detail", "dashboard"]` —
 * three members. `card` was therefore unreachable from the Hub route and from
 * MCP `synap_promote_cell_to_renderer`: not an error, just a slot no external
 * caller could ever name. Same class as the hand-mirrored status enums that let
 * a deployed expiry job expire nothing while the tests pinned the same lie, and
 * the reason the vocabulary rule says NEVER hand-write a second table.
 *
 * Reading the SOURCE rather than importing the modules is deliberate. Importing
 * `hub-protocol/profiles.ts` proves the enum's VALUES agree today; it cannot
 * prove they agree because one is derived from the other, so a future literal
 * that happens to match would pass and then drift on the next slot. The scan
 * asserts the DERIVATION.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import {
  RENDERER_SCOPES,
  RENDERER_SLOTS,
} from "../services/profiles/renderer-slots.js";
import { wireTools } from "../routers/mcp/define-tool.js";

const here = dirname(fileURLToPath(import.meta.url));
const src = (rel: string) => readFileSync(resolve(here, "..", rel), "utf8");

/**
 * Literal arrays sitting where a `slot:` or `scope:` enum is declared — a
 * Zod `z.enum([...])` or a JSON-schema `enum: [...]`. Deliberately position-
 * anchored rather than "any string array in the file": a bare
 * `["pod", "workspace"]` elsewhere in these routers is an unrelated
 * entity-scope vocabulary, and flagging it would make the tripwire noise
 * someone silences instead of a floor someone trusts.
 */
function handListedEnums(source: string): string[][] {
  const out: string[][] = [];
  const re = /\b(?:slot|scope)\s*:\s*(?:z\.enum\(|)\[((?:\s*"[^"]*"\s*,?)+)\]/g;
  for (const m of source.matchAll(re)) {
    out.push([...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]));
  }
  return out;
}

describe("renderer slot/scope enum parity", () => {
  it("keeps `card` in the ONE constant (the member the wire doors were missing)", () => {
    expect([...RENDERER_SLOTS]).toEqual([
      "list",
      "detail",
      "card",
      "dashboard",
    ]);
    expect([...RENDERER_SCOPES]).toEqual([
      "workspace",
      "pod",
      "user",
      "project",
    ]);
  });

  it("the Hub setRenderer route derives both enums instead of listing members", () => {
    const source = src("routers/hub-protocol/profiles.ts");
    expect(source).toContain("slot: z.enum(RENDERER_SLOTS)");
    expect(source).toContain("scope: z.enum(RENDERER_SCOPES)");
  });

  it("the tRPC override route derives the scope enum", () => {
    const source = src("routers/profiles.ts");
    expect(source).toContain("scope: z.enum(RENDERER_SCOPES)");
  });

  it("no clean wire door re-lists the slot or scope members as a literal", () => {
    for (const rel of [
      "routers/hub-protocol/profiles.ts",
      "routers/profiles.ts",
      "routers/mcp/tools/index.ts",
    ]) {
      expect(
        handListedEnums(src(rel)),
        `${rel} hand-lists renderer enum members instead of spreading the constant`
      ).toEqual([]);
    }
  });

  it("the MCP tool schema derives both enums instead of listing members (previously HONEST UNDER-CONVERGENCE — see git blame)", () => {
    // The derivation, in the zod input (`defineTool`, whitespace-tolerant:
    // prettier breaks `z\n.enum(`)…
    const source = src("routers/mcp/tools/index.ts");
    expect(source).toMatch(/\bslot:\s*z\s*\.enum\(\s*RENDERER_SLOTS\s*\)/);
    expect(source).toMatch(/\bscope:\s*z\s*\.enum\(\s*RENDERER_SCOPES\s*\)/);
    // …and what it serves: the advertised values ARE the constants.
    const props = wireTools().find(
      (t) => t.name === "synap_promote_cell_to_renderer"
    )?.inputSchema.properties as
      Record<string, { enum?: unknown[] }> | undefined;
    expect(props?.slot?.enum).toEqual([...RENDERER_SLOTS]);
    expect(props?.scope?.enum).toEqual([...RENDERER_SCOPES]);
  });

  it("the MCP build handler takes slot/scope as the input types them: no member literal, no cast", () => {
    const source = src("routers/mcp/handlers/build.ts");
    expect(source).not.toContain('"list" | "detail" | "dashboard"');
    expect(source).not.toMatch(/as Renderer(Slot|Scope)\b/);
    expect(source).toMatch(/const slot = args\.slot;/);
  });
});
