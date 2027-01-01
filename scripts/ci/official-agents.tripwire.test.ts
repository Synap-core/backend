/**
 * official-agents.mjs writes the pod's built-in agent templates from the
 * catalog and says when the two differ. Pinned: every field of a template
 * reaches the file, a changed one changes it, a failed read is never an empty
 * catalog; a difference fails only the change that touches the copy or the
 * script, and warns on any other.
 *
 * NOT COVERED here: whether the committed copy equals app-bases main. That is
 * the check itself, in ci.yml's "Dependent repos typecheck" (the only job that
 * lays app-bases out at main; the test jobs read it at an older pin).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { COPY, MIN_TEMPLATES, render, verdict } from "./official-agents.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));

const manifests = (change: Record<string, unknown> = {}) =>
  Array.from({ length: MIN_TEMPLATES }, (_, i) => ({
    apiVersion: "synap/v1",
    kind: "agent",
    meta: { slug: `agent-${MIN_TEMPLATES - i}`, name: `Agent ${i}` },
    spec: { harness: `agent-${i}`, brandNewField: ["a"], ...change },
  }));

/** The list a written file holds. */
const listIn = (text: string) =>
  JSON.parse(text.slice(text.indexOf("= [") + 2, text.lastIndexOf(";")));

describe("the built-in agent templates are written from the catalog", () => {
  it("every template, with every field it has, in one fixed order", () => {
    const text = render(manifests());
    const list = listIn(text);
    expect(list).toHaveLength(MIN_TEMPLATES);
    expect(list[0]).toEqual({
      slug: "agent-1",
      name: `Agent ${MIN_TEMPLATES - 1}`,
      spec: { harness: `agent-${MIN_TEMPLATES - 1}`, brandNewField: ["a"] },
    });
    expect(render(manifests().reverse())).toBe(text);
    expect(render(manifests({ brandNewField: ["b"] }))).not.toBe(text);
  });

  it("a catalog that could not be read is an error, never fewer templates", () => {
    expect(() => render([])).toThrow(/a failed read/);
    const [first, ...rest] = manifests();
    expect(() =>
      render([{ ...first!, meta: { slug: "", name: "x" } }, ...rest])
    ).toThrow(/no slug, name or harness/);
  });

  it("the committed file is what the script writes, never a hand edit's shape", () => {
    const text = readFileSync(join(REPO, COPY), "utf8");
    const list = listIn(text) as Array<{
      slug: string;
      name: string;
      spec: { harness: string };
    }>;
    expect(list.length).toBeGreaterThanOrEqual(17);
    expect(
      render(
        list.map(({ slug, name, spec }) => ({ meta: { slug, name }, spec }))
      )
    ).toBe(text);
  });
});

describe("a difference with the catalog", () => {
  it("fails the change that touches the copy or the script, and warns on any other", () => {
    const other = ["packages/types/src/x.ts"];
    expect(verdict({ same: true, changed: [COPY] })).toBe("ok");
    expect(verdict({ same: false, changed: [...other, COPY] })).toBe("fail");
    expect(
      verdict({ same: false, changed: ["scripts/ci/official-agents.mjs"] })
    ).toBe("fail");
    expect(verdict({ same: false, changed: other })).toBe("warn");
  });
});
